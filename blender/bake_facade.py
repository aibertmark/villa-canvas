"""Bake the exterior shell of a packed scene: walls, trim, roof, yards, terraces and railings.

Arguments: code directory, output directory, atlas size, samples, gpu|cpu.
facade-light.png and facade-map.glb feed the viewer. facade-baked.glb is a standalone model.
"""
import json, math, sys, time
from pathlib import Path
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
args = sys.argv[sys.argv.index("--")+1:]
code, out, size, samples, gpu = args[0], Path(args[1]), int(args[2]), int(args[3]), args[4] == "gpu"
sys.path.insert(0, code)
from render_scene import configure_cycles_device
scene = bpy.context.scene
scene.render.engine = "CYCLES"
device = configure_cycles_device(scene, "auto") if gpu else "CPU"
if gpu and device == "CPU":
    raise RuntimeError("GPU unavailable")
if not gpu:
    scene.cycles.device = "CPU"
out.mkdir(parents=True, exist_ok=True)
begun = time.time()
deps = bpy.context.evaluated_depsgraph_get()
rooms = json.loads(scene["rc_rooms"])
outdoor = {k for k, r in rooms.items() if r["kind"] in ("courtyard", "terrace")}
def members(c):
    yield from c.objects
    for child in c.children:
        yield from members(child)
arch = {o.name for n in ("RC_Architecture", "RC_Openings") if n in bpy.data.collections for o in members(bpy.data.collections[n])}
named = {o.name for o in scene.objects if o.name.startswith(("RC_Facade_", "RC_Roof_"))}
pts = [o.matrix_world @ Vector(v) for o in scene.objects if o.name in named or o.name.startswith(("RC_Wall", "RC_Floor_")) for v in o.bound_box]
lo = Vector([min(p[i] for p in pts) for i in range(3)]); hi = Vector([max(p[i] for p in pts) for i in range(3)])
mid = (lo+hi)/2; radius = (hi-lo).length/2+1
# Structure seen from outside: first hit of parallel rays from 24 directions. One tree over
# the building alone is far quicker than scene rays, which visit every furniture model.
owners, points, faces = [], [], []
for o in scene.objects:
    if o.type != "MESH" or o.hide_render or not (o.name in arch or o.name in named): continue
    mesh, base = o.evaluated_get(deps).data, len(points)
    points.extend(o.matrix_world @ v.co for v in mesh.vertices)
    for p in mesh.polygons:
        faces.append([base+i for i in p.vertices]); owners.append(o.name)
tree = BVHTree.FromPolygons(points, faces)
seen = set()
for a in range(8):
    for el in (.05, .5, 1.2):
        d = Vector((math.cos(a*math.pi/4)*math.cos(el), math.sin(a*math.pi/4)*math.cos(el), math.sin(el)))
        q = d.to_track_quat("Z", "Y"); u, v = q @ Vector((1, 0, 0)), q @ Vector((0, 1, 0))
        for i in range(-100, 101):
            for j in range(-100, 101):
                face = tree.ray_cast(mid+d*radius*1.5+u*radius*i/100+v*radius*j/100, -d)[2]
                if face is not None: seen.add(owners[face])
def exterior(o):
    if o.type != "MESH" or not o.data.polygons or o.hide_render: return False
    if o.name in named: return True
    if o.name not in seen or o.name not in arch or o.name.startswith("RC_Ceiling_"): return False
    if o.name.startswith("RC_Floor_") and o.name[9:] not in outdoor: return False
    return not any(m.material and "Glass" in m.material.name for m in o.material_slots)
shell = [o for o in scene.objects if exterior(o)]
walls = sum(o.name.startswith("RC_Facade_") for o in shell)
roofs = sum(o.name.startswith("RC_Roof_") for o in shell)
other = len(shell)-walls-roofs
if not walls or not roofs:
    raise ValueError(f"Incomplete shell: {walls} wall parts, {roofs} roof parts")
def orient(mesh, name):
    """Roof sheets are single sided and some wind inwards; baking needs outward normals."""
    n = 0
    for p in mesh.polygons:
        if name.endswith("_tile"): bad = p.normal.z < 0
        elif name.endswith("_rafter"): bad = p.normal.z > .1
        elif name.endswith("_stucco"): bad = p.normal.dot(p.center-mid) < 0
        else: continue
        if bad: p.flip(); n += 1
    mesh.update()
    return n
# An even daylight sky keeps every side readable. Room or sunrise panoramas light one side only.
world = scene.world.node_tree
world.nodes.clear()
sky = world.nodes.new("ShaderNodeBackground")
sky.inputs["Color"].default_value = (.8, .9, 1, 1)
sky.inputs["Strength"].default_value = .9
world.links.new(sky.outputs[0], world.nodes.new("ShaderNodeOutputWorld").inputs["Surface"])
flipped = 0
bpy.ops.object.select_all(action="DESELECT")
copies, targets = [], {}
for obj in shell:
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(deps), depsgraph=deps)
    mesh.transform(obj.matrix_world)
    if obj.matrix_world.to_3x3().determinant() < 0: mesh.flip_normals()
    if obj.name.startswith("RC_Roof_"): flipped += orient(mesh, obj.name)
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    mesh.uv_layers[0].name = "UVMap"
    mesh.uv_layers.new(name="RC_Light", do_init=False)
    mesh.uv_layers.active = mesh.uv_layers["RC_Light"]
    for i, original in enumerate(list(mesh.materials)):
        if original not in targets:
            targets[original] = original.copy()
        mesh.materials[i] = targets[original]
    temp = bpy.data.objects.new("RC_FacadeBaked", mesh)
    scene.collection.objects.link(temp)
    temp.select_set(True)
    copies.append(temp)
bpy.context.view_layer.objects.active = copies[0]
bpy.ops.object.join()
baked = bpy.context.object
baked.name = "RC_FacadeBaked"
baked.data.uv_layers.active = baked.data.uv_layers["RC_Light"]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(65), island_margin=.002, scale_to_bounds=False)
bpy.ops.mesh.edge_split(type="EDGE")
bpy.ops.object.mode_set(mode="OBJECT")
# Coincident faces at wall corners would shadow each other. Receive light 2 mm in front of
# the original shell, on a copy that no ray can hit, then restore the exact positions.
exact = np.empty(len(baked.data.vertices)*3, dtype=np.float32)
baked.data.vertices.foreach_get("co", exact)
for p in baked.data.polygons:
    shift = p.normal*.002
    for i in p.vertices: baked.data.vertices[i].co += shift
baked.data.update()
rays = ("visible_diffuse", "visible_glossy", "visible_transmission", "visible_volume_scatter", "visible_shadow")
for key in rays: setattr(baked, key, False)
image = bpy.data.images.new("facade", width=size, height=size, float_buffer=True, alpha=True)
image.colorspace_settings.name = "Non-Color"
for mat in targets.values():
    mat.use_nodes = True
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    mat.node_tree.nodes.active = node
scene.cycles.samples = samples
def run(kind, filters):
    bpy.ops.object.bake(type=kind, pass_filter=filters, margin=8, use_clear=True, uv_layer="RC_Light")
    v = np.empty(size*size*4, dtype=np.float32)
    image.pixels.foreach_get(v)
    return v.reshape(-1, 4)
def refine(values, mask, passes=2, tint=.5):
    """Average noise over covered neighbours, then mute the sky's colour so finishes keep their own."""
    grid, cover = values.reshape(size, size, 4)[..., :3].copy(), mask.reshape(size, size).astype(np.float32)
    def box(a):
        for axis in (0, 1):
            pad = np.pad(a, [(1, 1) if i == axis else (0, 0) for i in range(a.ndim)])
            a = sum(np.take(pad, range(k, k+size), axis=axis) for k in range(3))
        return a
    for _ in range(passes):
        total = box(cover)
        for c in range(3):
            grid[..., c] = np.where(cover > 0, box(grid[..., c]*cover)/np.maximum(total, 1), 0)
    luma = grid @ np.array([.2126, .7152, .0722], dtype=np.float32)
    grid = luma[..., None] + (grid-luma[..., None])*tint
    out_values = values.copy(); out_values[:, :3] = np.maximum(grid, 0).reshape(-1, 3)
    return out_values
def save(name, values, data):
    """data images store sqrt(light/range); colour images are sRGB."""
    img = bpy.data.images.new(name, width=size, height=size, alpha=False)
    img.colorspace_settings.name = "Non-Color" if data else "sRGB"
    values = values.copy(); values[:, 3] = 1
    c = np.clip(values[:, :3], 0, 1)
    values[:, :3] = np.sqrt(c) if data else np.where(c <= .0031308, c*12.92, 1.055*np.power(c, 1/2.4)-.055)
    img.pixels.foreach_set(values.ravel()); img.update()
    img.filepath_raw = str(out/name); img.file_format = "PNG"; img.save()
    return img
light = run("DIFFUSE", {"DIRECT", "INDIRECT"})
lit = light[:, 3] > 0
if not lit.any() or not np.isfinite(light).all():
    raise ValueError("Empty facade light")
light = refine(light, lit)
limit = float(max(np.percentile(light[lit, :3].max(axis=1), 99.9), 1e-4))
light[:, :3] /= limit
save("facade-light.png", light, True)
del light
color = run("DIFFUSE", {"DIRECT", "INDIRECT", "COLOR"})
used = color[:, 3] > 0
if not used.any() or not np.isfinite(color).all() or color[used, :3].max() <= 0:
    raise ValueError("Empty facade bake")
# Keep highlights: scale so the 99.5th percentile lands at 1.
white = float(max(np.percentile(color[used, :3].max(axis=1), 99.5), 1e-4))
scaled = color.copy(); scaled[:, :3] /= white
atlas = save("facade-baked.png", scaled, False)
baked.data.vertices.foreach_set("co", exact); baked.data.update()
for key in rays: setattr(baked, key, True)
for obj in shell: obj.hide_render = True
mat = bpy.data.materials.new("RC_FacadeBaked"); mat.use_nodes = True
nodes, links = mat.node_tree.nodes, mat.node_tree.links
nodes.clear()
tex = nodes.new("ShaderNodeTexImage"); tex.image = atlas
emit = nodes.new("ShaderNodeEmission"); end = nodes.new("ShaderNodeOutputMaterial")
links.new(tex.outputs["Color"], emit.inputs["Color"]); links.new(emit.outputs[0], end.inputs["Surface"])
baked.data.materials.clear(); baked.data.materials.append(mat)
for p in baked.data.polygons: p.material_index = 0
baked.data.uv_layers.remove(baked.data.uv_layers["UVMap"])
bpy.ops.object.select_all(action="DESELECT"); baked.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(out/"facade-baked.glb"), use_selection=True, export_format="GLB", export_yup=True)
bpy.ops.export_scene.gltf(filepath=str(out/"facade-map.glb"), use_selection=True, export_format="GLB", export_yup=True,
                          export_materials="NONE", export_normals=False)
emit.inputs["Strength"].default_value = white
# Previews show the baked shell in place, so they verify the atlas itself.
cam = bpy.data.objects.new("FacadeView", bpy.data.cameras.new("FacadeView")); scene.collection.objects.link(cam)
cam.data.lens = 35; scene.camera = cam
w = 1920 if size > 1024 else 480
scene.render.resolution_x, scene.render.resolution_y = w, w*9//16
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.cycles.samples = min(samples, 64)
for name, dx, dy in [("southeast", 1, -1), ("southwest", -1, -1), ("northeast", 1, 1), ("northwest", -1, 1)]:
    cam.location = mid + Vector((dx, dy, .55)).normalized()*radius*2.3
    cam.rotation_euler = (mid-cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = str(out/("preview-"+name+".png"))
    bpy.ops.render.render(write_still=True)
(out/"facade.json").write_text(json.dumps(dict(size=size, samples=samples, range=limit, device=str(device), wallParts=walls, roofParts=roofs, otherParts=other, flippedRoofFaces=flipped,
    triangles=len(baked.data.loop_triangles) or len(baked.data.polygons), colorScale=white, coverage=float(used.mean()), seconds=round(time.time()-begun))))
print("FACADE_DONE", (out/"facade.json").read_text(), flush=True)
