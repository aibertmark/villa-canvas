"""Bake static surface lighting, soft shadows and HDR probes in a disposable scene."""
import json
import math
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).parent))
from build_scene import build_from_project, room_bounds, room_contour, point_in_polygon_rc



def receivers(room):
    """Select static triangles in world coordinates. Include custom partitions."""
    from mathutils import Vector
    b = room_bounds(room)
    y = room.get("elevation", 0)
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or obj.hide_render or not obj.data.polygons:
            continue
        anchor = obj
        while anchor.parent:
            anchor = anchor.parent
        if anchor.get("rc_room_id"):
            if anchor["rc_room_id"] == room["id"]:
                yield obj
            continue
        points = [obj.matrix_world @ Vector(v) for v in obj.bound_box]
        # Reject floors and ceilings belonging to another storey.
        if obj.name.startswith(("RC_Floor_", "RC_Ceiling_")):
            if obj.name in ("RC_Floor_"+room["id"], "RC_Ceiling_"+room["id"]):
                yield obj
            continue
        if (max(p.z for p in points) <= y+.002 or min(p.z for p in points) >= y+room["height"]-.002
                or max(p.x for p in points) < b["x"]-.12 or min(p.x for p in points) > b["x"]+b["width"]+.12
                or max(-p.y for p in points) < b["z"]-.12 or min(-p.y for p in points) > b["z"]+b["depth"]+.12):
            continue
        yield obj


def denoise_field(values, mask, spacing, reach=.12, light=.3, contact=.2):
    """Average sampling noise over equal distances in every direction.

    Only cells with similar light and similar contact shadow are averaged. That keeps shadow
    edges and stops a hidden surface from tinting the wall in front of it. A bright or dark speck
    has hardly any similar neighbours, so it takes the average of the surface around it.
    """
    import numpy as np
    def spread(a):
        for axis, cell in enumerate(spacing):
            # Three box filters approximate a Gaussian with a standard deviation of reach metres.
            length = a.shape[axis]
            half = min(int(round(reach/cell)), length-1)
            i = np.arange(length)
            for _ in range(3 if half else 0):
                total = np.concatenate((np.zeros_like(a.take([0], axis), dtype=np.float64), np.cumsum(a, axis, dtype=np.float64)), axis)
                a = ((total.take(np.minimum(i+half+1, length), axis)-total.take(np.maximum(i-half, 0), axis))/(2*half+1)).astype(np.float32)
        return a
    # Compare in the encoded range, where equal steps look alike.
    flat = np.where(mask[..., None], values, 0).astype(np.float32)
    flat[..., :3] = np.sqrt(np.clip(flat[..., :3]*.25, 0, 1))
    out = np.zeros_like(flat)
    tone = flat[..., :3].mean(-1)
    for b in range(int(np.ceil(1/contact))+1):
        surface = np.clip(1-np.abs(flat[..., 3]/contact-b), 0, 1)*mask
        if not surface.any():
            continue
        around = np.maximum(spread(surface), 1e-9)
        plain = np.stack([spread(surface*flat[..., k])/around for k in range(4)], -1)
        for a in range(int(np.ceil(1/light))+1):
            near = surface*np.clip(1-np.abs(tone/light-a), 0, 1)
            if not near.any():
                continue
            total = np.maximum(spread(near), 1e-9)
            trust = np.clip((total/around-.1)/.15, 0, 1)
            for k in range(4):
                out[..., k] += near*(trust*spread(near*flat[..., k])/total+(1-trust)*plain[..., k])
    out[..., :3] = 4*out[..., :3]**2
    return out


def fill_field(values, mask, reach=12):
    """Close the gaps between samples without changing them. Cells far from any surface stay empty."""
    import numpy as np
    def blur(a):
        for axis in (0, 1, 2):
            edge = np.zeros_like(a.take([0], axis))
            pad = np.concatenate((edge, a, edge), axis)
            n = pad.shape[axis]
            a = (pad.take(range(0, n-2), axis)+2*pad.take(range(1, n-1), axis)+pad.take(range(2, n), axis))*.25
        return a
    mask = mask.copy()
    out = np.where(mask[..., None], values, 0)
    for _ in range(reach):
        near = blur(mask.astype(np.float32))
        fresh = ~mask & (near > 0)
        if not fresh.any():
            break
        total = blur(out)
        out[fresh] = total[fresh]/near[fresh][:, None]
        mask |= fresh
    return out, mask


def pack_field(filename, values, mask, size):
    """Encode 64 x n x n x (RGB irradiance, AO) as the tiled PNG the viewer reads."""
    import numpy as np
    import struct
    import zlib
    n = size // 8
    grid = np.empty((64, n, n, 4), dtype=np.float32)
    grid[..., :3] = np.sqrt(np.clip(values[..., :3]*.25, 0, 1))
    grid[..., 3] = np.where(mask, np.clip(values[..., 3], 0, 1)*.75+.25, 0)
    rgba = (grid*255+.5).astype('uint8').reshape(8, 8, n, n, 4)
    rows = rgba.transpose(0, 2, 1, 3, 4).reshape(size, size*4)
    def chunk(tag, data):
        return struct.pack(">I", len(data))+tag+data+struct.pack(">I", zlib.crc32(tag+data))
    raw = b"".join(b"\0"+row.tobytes() for row in rows)
    filename.write_bytes(b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
                         +chunk(b"IDAT", zlib.compress(raw, 3))+chunk(b"IEND", b""))


def write_field(filename, positions, diffuse, ambient, box, room, size):
    """Splat UV samples into 64 height slices. RGB encodes sqrt(irradiance/4), A encodes AO."""
    import numpy as np
    n = size // 8
    sums = np.zeros((64*n*n, 5), dtype=np.float32)
    for i in range(0, len(positions), 262144):
        sl = slice(i, i+262144)
        p = positions[sl]
        coords = np.stack(((p[:, 0]-box["x"])/box["width"],
                           (-p[:, 1]-box["z"])/box["depth"],
                           (p[:, 2]-room.get("elevation", 0))/room["height"]), axis=1)
        # Unbaked texels stay at the origin with full alpha. Buried faces have neither light nor AO;
        # AO alone is no test, since it is zero throughout small enclosed rooms.
        seen = (ambient[sl] > 0) | (diffuse[sl, :3] > 0).any(axis=1)
        valid = (p[:, 3] > .5) & (p[:, :3] != 0).any(axis=1) & seen & (coords >= -.001).all(axis=1) & (coords <= 1.001).all(axis=1)
        x, z, h = np.rint(coords[valid].clip(0, 1)*[n-1, n-1, 63]).astype(np.int32).T
        ix = (h*n+z)*n+x
        np.add.at(sums[:, :3], ix, diffuse[sl][valid, :3])
        np.add.at(sums[:, 3], ix, ambient[sl][valid])
        np.add.at(sums[:, 4], ix, 1)
    if not sums[:, 4].any():
        raise ValueError("Empty irradiance field")
    sums[:, :4] /= np.maximum(sums[:, 4:], 1)
    grid = sums.reshape(64, n, n, 5)
    spacing = (room["height"]/63, box["depth"]/(n-1), box["width"]/(n-1))
    mask = grid[..., 4] > 0
    values, mask = fill_field(denoise_field(grid[..., :4], mask, spacing), mask)
    pack_field(filename, values, mask, size)


def bake_surfaces(room, filename, size):
    """Unwrap evaluated static geometry, keeping active render UVs and original materials."""
    import numpy as np
    scene = bpy.context.scene
    deps = bpy.context.evaluated_depsgraph_get()
    originals = list(receivers(room))
    copies, targets = [], {}
    bpy.ops.object.select_all(action="DESELECT")
    try:
        for obj in originals:
            mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(deps), depsgraph=deps)
            mesh.transform(obj.matrix_world)
            if obj.matrix_world.to_3x3().determinant() < 0:
                mesh.flip_normals()
            if not mesh.uv_layers:
                mesh.uv_layers.new(name="UVMap")
            mesh.uv_layers.new(name="RC_Light", do_init=False)
            mesh.uv_layers.active = mesh.uv_layers["RC_Light"]
            if not mesh.materials:
                mesh.materials.append(None)
            for i, original in enumerate(list(mesh.materials)):
                if original not in targets:
                    mat = original.copy() if original else bpy.data.materials.new("RC receiver")
                    mat.use_nodes = True
                    targets[original] = mat
                mesh.materials[i] = targets[original]
            temp = bpy.data.objects.new("RC_receiver", mesh)
            scene.collection.objects.link(temp)
            copies.append(temp)
            temp.select_set(True)
            obj.hide_render = True
        bpy.context.view_layer.objects.active = copies[0]
        if len(copies) > 1:
            bpy.ops.object.join()
        obj = bpy.context.object
        obj.data.uv_layers.active = obj.data.uv_layers["RC_Light"]
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(65), island_margin=.001, scale_to_bounds=True)
        bpy.ops.object.mode_set(mode="OBJECT")
        image = bpy.data.images.new("RC atlas", width=size, height=size, float_buffer=True, alpha=True)
        image.colorspace_settings.name = "Non-Color"
        for mat in targets.values():
            nodes = mat.node_tree.nodes
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = image
            nodes.active = tex

        def render_pass(kind, **kwargs):
            bpy.ops.object.bake(type=kind, margin=0, use_clear=True, uv_layer="RC_Light", **kwargs)
            values = np.empty(size*size*4, dtype=np.float32)
            image.pixels.foreach_get(values)
            return values.reshape(-1, 4)

        diffuse = render_pass("DIFFUSE", pass_filter={"INDIRECT"})
        # Leave part of the direct light to the live sun and switchable fixtures.
        diffuse[:, :3] += .45 * render_pass("DIFFUSE", pass_filter={"DIRECT"})[:, :3]
        ambient = render_pass("AO")[:, 0].copy()
        # Blender sums the position pass over samples, so more than one moves every point.
        samples, scene.cycles.samples = scene.cycles.samples, 1
        try:
            positions = render_pass("POSITION")
        finally:
            scene.cycles.samples = samples
        write_field(filename, positions, diffuse, ambient, room_bounds(room), room, size)
        bpy.data.images.remove(image)
    finally:
        if bpy.context.mode == "EDIT_MESH":
            bpy.ops.object.mode_set(mode="OBJECT")
        for obj in originals:
            obj.hide_render = False
        if copies:
            mesh = copies[0].data
            bpy.data.objects.remove(copies[0], do_unlink=True)
            bpy.data.meshes.remove(mesh)
        for mat in targets.values():
            bpy.data.materials.remove(mat)


def bake_floor(obj, box, filename, size):
    mesh = obj.data
    uv = mesh.uv_layers.new(name="WalkLight")
    mesh.uv_layers.active = uv
    for loop in mesh.loops:
        pt = obj.matrix_world @ mesh.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = ((pt.x - box["x"]) / box["width"],
                                  (-pt.y - box["z"]) / box["depth"])
    original = mesh.materials[0]
    white = bpy.data.materials.new("Bake diffuse receiver")
    white.use_nodes = True
    mesh.materials[0] = white
    image = bpy.data.images.new("Indirect", width=size, height=size, float_buffer=True)
    node = white.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    white.node_tree.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"INDIRECT"}, margin=4, uv_layer=uv.name)
    if size > 256:
        import numpy as np
        indirect = np.empty(size*size*4, dtype=np.float32)
        image.pixels.foreach_get(indirect)
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT"}, margin=4, uv_layer=uv.name)
        direct = np.empty_like(indirect)
        image.pixels.foreach_get(direct)
        indirect.reshape(-1, 4)[:, :3] += .45 * direct.reshape(-1, 4)[:, :3]
        image.pixels.foreach_set(indirect)
        image.update()
    image.filepath_raw = str(filename)
    image.file_format = "PNG"
    image.save()
    mesh.materials[0] = original
    mesh.uv_layers.remove(uv)
    bpy.data.materials.remove(white)
    bpy.data.images.remove(image)


def capture(scene, room, box, filename):
    # Choose an interior point even for concave footprints.
    pts = room_contour(room)
    candidates = [(box["x"] + box["width"]*i/12, box["z"] + box["depth"]*j/12)
                  for i in range(1, 12) for j in range(1, 12)]
    x, z = min((v for v in candidates if point_in_polygon_rc(*v, pts)),
               key=lambda v: math.dist(v, candidates[len(candidates)//2]))
    camera = scene.camera
    camera.location = (x, -z, room.get("elevation", 0) + min(1.55, room["height"]*.6))
    camera.rotation_euler = (math.pi/2, 0, 0)
    camera.data.type = "PANO"
    camera.data.panorama_type = "EQUIRECTANGULAR"
    scene.render.image_settings.file_format = "HDR"
    scene.render.filepath = str(filename)
    bpy.ops.render.render(write_still=True)


def main(source, pack=False):
    data = json.loads(source.read_text())
    build_from_project(str(source), str(source.with_suffix(".blend")))
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = data["_samples"]
    size = data.get("_size", 256)
    if size not in (256, 2048, 4096):
        raise ValueError("Invalid bake size")
    scene["rc_size"] = size
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.use_denoising = True
    if size > 256:
        for lamp in scene.objects:
            if lamp.type == "LIGHT" and lamp.data.type == "SUN":
                lamp.data.angle = max(lamp.data.angle, math.radians(2))
    scene.render.resolution_x, scene.render.resolution_y = max(512, size), max(256, size//2)
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    if not scene.camera:
        scene.camera = bpy.data.objects.new("Probe", bpy.data.cameras.new("Probe"))
        scene.collection.objects.link(scene.camera)
    if pack:
        scene["rc_rooms"] = json.dumps({r["id"]: r for r in data["rooms"] if r["id"] in data["_walk"]})
        bpy.ops.file.pack_all()
        if any(i.source == 'FILE' and i.users and not i.packed_file for i in bpy.data.images):
            raise ValueError("Missing packed texture")
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(source.with_suffix(".blend")), compress=True)
        return
    for entry in data["_walk"]:
        room = next(r for r in data["rooms"] if r["id"] == entry["room"])
        box = room_bounds(room)
        floor = bpy.data.objects["RC_Floor_" + room["id"]]
        bake_floor(floor, box, source.parent / "assets" / entry["light"], size)
        if size > 256:
            bake_surfaces(room, source.parent / "assets" / entry["field"], size)
        capture(scene, room, box, source.parent / "assets" / entry["probe"])


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--")+1:]
    if args[0] == "worker":
        from render_scene import configure_cycles_device
        _, key, output = args
        scene = bpy.context.scene
        device = configure_cycles_device(scene, "optix")
        if device == "CPU":
            raise RuntimeError("GPU unavailable")
        room = json.loads(scene["rc_rooms"])[key]
        target = Path(output)
        light, probe = target.with_suffix(".png"), target.with_suffix(".hdr")
        box = room_bounds(room)
        bake_floor(bpy.data.objects["RC_Floor_" + key], box, light, scene["rc_size"])
        if scene["rc_size"] > 256:
            bake_surfaces(room, target.with_suffix(".field.png"), scene["rc_size"])
        capture(scene, room, box, probe)
        target.write_text(json.dumps(dict(room=key, device=device, size=scene["rc_size"])))
    else:
        main(Path(args[0]), "pack" in args)
