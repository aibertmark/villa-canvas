"""
Villa Canvas -> Blender 5.2+ 意式轻奢确定性建筑与室内建模脚本。

用法（无头模式）：
  /Applications/Blender.app/Contents/MacOS/Blender -b --python blender/build_scene.py -- \
    --project private/project.json --output private/scene.blend [--export-glb private/assets/blender_preview.glb]

坐标系约定（右手系无镜像转换）：
  Villa Canvas (X 向右, Y 向上, Z 向下) -> Blender (X 向右, Y 向北 = -Z, Z 向上 = Y)
  导出的 glTF/GLB (export_yup=True) 可无损还原回 Villa Canvas Three.js 坐标系。
"""

import argparse
import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
from mathutils.geometry import tessellate_polygon


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_rgba(hex_color: str, alpha: float = 1.0):
    h = hex_color.lstrip("#")
    r = srgb_to_linear(int(h[0:2], 16) / 255.0)
    g = srgb_to_linear(int(h[2:4], 16) / 255.0)
    b = srgb_to_linear(int(h[4:6], 16) / 255.0)
    return (r, g, b, alpha)


def scale_rgba(rgba, factor: float):
    return (
        max(0.0, min(1.0, rgba[0] * factor)),
        max(0.0, min(1.0, rgba[1] * factor)),
        max(0.0, min(1.0, rgba[2] * factor)),
        rgba[3],
    )


def rc_to_bl(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


def room_contour(room: dict):
    contour = room.get("contour")
    if isinstance(contour, list) and len(contour) >= 3:
        return [(float(p[0]), float(p[1])) for p in contour]
    x, z, w, d = float(room["x"]), float(room["z"]), float(room["width"]), float(room["depth"])
    return [(x, z), (x + w, z), (x + w, z + d), (x, z + d)]


def signed_area_rc(contour) -> float:
    total = 0.0
    n = len(contour)
    for i in range(n):
        x1, z1 = contour[i]
        x2, z2 = contour[(i + 1) % n]
        total += x1 * z2 - x2 * z1
    return total * 0.5


def room_bounds(room: dict):
    pts = room_contour(room)
    xs = [p[0] for p in pts]
    zs = [p[1] for p in pts]
    return {
        "x": min(xs),
        "z": min(zs),
        "max_x": max(xs),
        "max_z": max(zs),
        "width": max(xs) - min(xs),
        "depth": max(zs) - min(zs),
    }


def point_in_polygon_rc(px: float, pz: float, contour) -> bool:
    inside = False
    n = len(contour)
    j = n - 1
    for i in range(n):
        xi, zi = contour[i]
        xj, zj = contour[j]
        if ((zi > pz) != (zj > pz)) and (px < (xj - xi) * (pz - zi) / (zj - zi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def room_centroid_rc(room: dict):
    contour = room_contour(room)
    b = room_bounds(room)
    area2 = signed_area_rc(contour) * 6.0
    if abs(area2) > 1e-6:
        cx, cz = 0.0, 0.0
        n = len(contour)
        for i in range(n):
            x1, z1 = contour[i]
            x2, z2 = contour[(i + 1) % n]
            c = x1 * z2 - x2 * z1
            cx += (x1 + x2) * c
            cz += (z1 + z2) * c
        cx /= area2
        cz /= area2
        if point_in_polygon_rc(cx, cz, contour):
            return cx, cz
    return (b["x"] + b["max_x"]) * 0.5, (b["z"] + b["max_z"]) * 0.5


def room_walls(room: dict):
    pts = room_contour(room)
    orient = 1.0 if signed_area_rc(pts) >= 0 else -1.0
    walls = []
    n = len(pts)
    for i in range(n):
        a = pts[i]
        b = pts[(i + 1) % n]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        length = math.hypot(dx, dz)
        if length <= 1e-8:
            walls.append({"index": i, "a": a, "b": b, "length": 0.0, "dir": (0.0, 0.0), "inward": (0.0, 0.0)})
        else:
            ux, uz = dx / length, dz / length
            nx, nz = -orient * uz, orient * ux
            walls.append({"index": i, "a": a, "b": b, "length": length, "dir": (ux, uz), "inward": (nx, nz)})
    return walls


def ensure_collection(name: str, parent=None):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def link_obj(obj, collection):
    for existing in list(obj.users_collection):
        existing.objects.unlink(obj)
    collection.objects.link(obj)
    return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_bsdf_input(bsdf, names, value):
    for name in (names if isinstance(names, (list, tuple)) else [names]):
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def build_procedural_pbr(mat, hex_color: str, surface: str, pattern: str):
    """构建意式轻奢程序化 Cycles PBR 节点（大理石 / 洞石 / 烟熏胡桃木 / 橡木 / 艺术漆）。"""
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")

    base_rgba = hex_to_rgba(hex_color)
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])

    if pattern == "marble":
        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.wave_type = "BANDS"
        wave.bands_direction = "DIAGONAL"
        wave.inputs["Scale"].default_value = 1.4
        wave.inputs["Distortion"].default_value = 7.5
        wave.inputs["Detail"].default_value = 6.0
        wave.inputs["Detail Roughness"].default_value = 0.65
        nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])

        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.12
        ramp.color_ramp.elements[0].color = scale_rgba(base_rgba, 0.56)
        ramp.color_ramp.elements[1].position = 0.58
        ramp.color_ramp.elements[1].color = base_rgba
        nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
        set_bsdf_input(bsdf, "Roughness", 0.14)
        set_bsdf_input(bsdf, ("Coat Weight", "Clearcoat"), 0.35)
        set_bsdf_input(bsdf, ("Coat Roughness", "Clearcoat Roughness"), 0.08)

    elif pattern == "travertine":
        mapping.inputs["Scale"].default_value = (0.4, 2.2, 2.2)
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 7.5
        noise.inputs["Detail"].default_value = 8.0
        noise.inputs["Roughness"].default_value = 0.65
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.25
        ramp.color_ramp.elements[0].color = scale_rgba(base_rgba, 0.78)
        ramp.color_ramp.elements[1].position = 0.78
        ramp.color_ramp.elements[1].color = base_rgba
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.12
        bump.inputs["Distance"].default_value = 0.008
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        set_bsdf_input(bsdf, "Roughness", 0.48 if surface == "floor" else 0.64)

    elif pattern in ("walnut", "oak"):
        mapping.inputs["Scale"].default_value = (12.0, 12.0, 1.1)
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 3.2
        noise.inputs["Detail"].default_value = 8.0
        noise.inputs["Distortion"].default_value = 0.65
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.28
        ramp.color_ramp.elements[0].color = scale_rgba(base_rgba, 0.52 if pattern == "walnut" else 0.72)
        ramp.color_ramp.elements[1].position = 0.74
        ramp.color_ramp.elements[1].color = base_rgba
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.06
        bump.inputs["Distance"].default_value = 0.004
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        set_bsdf_input(bsdf, "Roughness", 0.32)
        set_bsdf_input(bsdf, ("Coat Weight", "Clearcoat"), 0.18)

    elif pattern == "stone":
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 12.0
        noise.inputs["Detail"].default_value = 9.0
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].color = scale_rgba(base_rgba, 0.82)
        ramp.color_ramp.elements[1].color = base_rgba
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.1
        bump.inputs["Distance"].default_value = 0.006
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        set_bsdf_input(bsdf, "Roughness", 0.56)

    else:
        # 意式微水泥 / 蛋壳光艺术漆墙面，带极细腻微颗粒质感
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 28.0
        noise.inputs["Detail"].default_value = 5.0
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.03
        bump.inputs["Distance"].default_value = 0.003
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        set_bsdf_input(bsdf, "Base Color", base_rgba)
        set_bsdf_input(bsdf, "Roughness", 0.68 if surface == "wall" else 0.45)


def build_materials(project: dict, assets_dir: str):
    mats = {}
    for item in project.get("materials", []):
        mat = bpy.data.materials.new(name=f"RC_Mat_{item['id']}")
        if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
            mat.use_nodes = True
        tex_name = item.get("texture")
        tex_path = os.path.join(assets_dir, tex_name) if tex_name else None
        if tex_path and os.path.isfile(tex_path):
            nt = mat.node_tree
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            tc = nt.nodes.new("ShaderNodeTexCoord")
            mapping = nt.nodes.new("ShaderNodeMapping")
            mapping.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
            nt.links.new(tc.outputs["UV"], mapping.inputs["Vector"])

            img = bpy.data.images.load(tex_path, check_existing=True)
            tex_node = nt.nodes.new("ShaderNodeTexImage")
            tex_node.image = img
            nt.links.new(mapping.outputs["Vector"], tex_node.inputs["Vector"])
            nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])

            # 自动挂载 Poly Haven 同名 PBR Roughness / Normal 通道贴图（*_diff.jpg -> *_rough.jpg / *_nor.jpg）
            stem = tex_name.rsplit("_diff.", 1)[0] if "_diff." in tex_name else None
            rough_found = False
            if stem or item.get("normalMap") or item.get("roughnessMap"):
                for ext in (".jpg", ".png"):
                    rp = os.path.join(assets_dir, item.get("roughnessMap") or f"{stem}_rough{ext}")
                    if os.path.isfile(rp):
                        r_node = nt.nodes.new("ShaderNodeTexImage")
                        r_node.image = bpy.data.images.load(rp, check_existing=True)
                        r_node.image.colorspace_settings.name = "Non-Color"
                        nt.links.new(mapping.outputs["Vector"], r_node.inputs["Vector"])
                        nt.links.new(r_node.outputs["Color"], bsdf.inputs["Roughness"])
                        rough_found = True
                        break
                for ext in (".jpg", ".png"):
                    np_path = os.path.join(assets_dir, item.get("normalMap") or f"{stem}_nor{ext}")
                    if os.path.isfile(np_path):
                        n_node = nt.nodes.new("ShaderNodeTexImage")
                        n_node.image = bpy.data.images.load(np_path, check_existing=True)
                        n_node.image.colorspace_settings.name = "Non-Color"
                        nt.links.new(mapping.outputs["Vector"], n_node.inputs["Vector"])
                        nmap = nt.nodes.new("ShaderNodeNormalMap")
                        nmap.inputs["Strength"].default_value = 0.75
                        nt.links.new(n_node.outputs["Color"], nmap.inputs["Color"])
                        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
                        break
            if not rough_found:
                set_bsdf_input(bsdf, "Roughness", 0.42 if item.get("surface") == "floor" else 0.72)
        else:
            build_procedural_pbr(mat, item["color"], item.get("surface", "wall"), item.get("pattern", "plain"))
        for node in mat.node_tree.nodes:
            if node.type == "MAPPING":
                scale = 2.0 / float(item.get("tileMeters", 2.0))
                node.inputs["Scale"].default_value = tuple(v * scale for v in node.inputs["Scale"].default_value)
                node.inputs["Rotation"].default_value[2] = -math.radians(float(item.get("grainAngle", 0)))
            if node.type == "BSDF_PRINCIPLED" and "metalness" in item:
                set_bsdf_input(node, "Metallic", item["metalness"])
            if node.type == "BSDF_PRINCIPLED" and "roughness" in item:
                if not node.inputs["Roughness"].is_linked:
                    set_bsdf_input(node, "Roughness", float(item["roughness"]))
        mats[item["id"]] = mat

    def simple_mat(name, hex_color, roughness=0.55, metallic=0.0, transmission=0.0, alpha=1.0, coat=0.0, sheen=0.0):
        mat = bpy.data.materials.new(name=name)
        if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
            mat.use_nodes = True
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        set_bsdf_input(bsdf, "Base Color", hex_to_rgba(hex_color, alpha))
        set_bsdf_input(bsdf, "Roughness", roughness)
        set_bsdf_input(bsdf, "Metallic", metallic)
        if coat > 0:
            set_bsdf_input(bsdf, ("Coat Weight", "Clearcoat"), coat)
        if sheen > 0:
            set_bsdf_input(bsdf, ("Sheen Weight", "Sheen"), sheen)
            set_bsdf_input(bsdf, "Sheen Roughness", 0.55)
        if transmission > 0:
            set_bsdf_input(bsdf, ("Transmission Weight", "Transmission"), transmission)
            set_bsdf_input(bsdf, "IOR", 1.45)
        if alpha < 1.0:
            set_bsdf_input(bsdf, "Alpha", alpha)
        return mat

    def emissive_mat(name, rgba, strength):
        mat = bpy.data.materials.new(name=name)
        if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
            mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = rgba
        em.inputs["Strength"].default_value = strength
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return mat

    marble_accent = bpy.data.materials.new("RC_Lux_Marble")
    if bpy.app.version < (5, 0, 0) and hasattr(marble_accent, "use_nodes"):
        marble_accent.use_nodes = True
    build_procedural_pbr(marble_accent, "#efeae2", "floor", "marble")

    walnut_accent = bpy.data.materials.new("RC_Lux_Walnut")
    if bpy.app.version < (5, 0, 0) and hasattr(walnut_accent, "use_nodes"):
        walnut_accent.use_nodes = True
    build_procedural_pbr(walnut_accent, "#4b382b", "wood", "walnut")

    travertine_accent = bpy.data.materials.new("RC_Lux_Travertine")
    if bpy.app.version < (5, 0, 0) and hasattr(travertine_accent, "use_nodes"):
        travertine_accent.use_nodes = True
    build_procedural_pbr(travertine_accent, "#d9cab4", "wall", "travertine")

    palette = {
        "trim": simple_mat("RC_Trim", "#f2ece3", roughness=0.58),
        "slab": simple_mat("RC_Slab", "#9e968c", roughness=0.82),
        "frame": simple_mat("RC_BronzeFrame", "#2f2924", roughness=0.28, metallic=0.78),
        "brass": simple_mat("RC_ChampagneBrass", "#c9a66b", roughness=0.22, metallic=0.94),
        "glass": simple_mat("RC_Glass", "#e2f0f5", roughness=0.03, transmission=0.94, alpha=0.28),
        "frosted": simple_mat("RC_FrostedGlass", "#eef2f3", roughness=0.55, transmission=0.9),
        "slot": simple_mat("RC_Slot", "#8da69c", roughness=0.75, alpha=0.42),
        "boucle": simple_mat("RC_Boucle", "#ebe4d8", roughness=0.90, sheen=0.55),
        "taupe": simple_mat("RC_TaupeFabric", "#cfc5b7", roughness=0.88, sheen=0.45),
        "cashmere": simple_mat("RC_CashmereTerracotta", "#b06a4a", roughness=0.94, sheen=0.72),
        "leather": simple_mat("RC_SaddleLeather", "#9a5d3b", roughness=0.52, coat=0.06),
        "dark_groove": simple_mat("RC_DarkGroove", "#251b14", roughness=0.72),
        "rug": simple_mat("RC_WoolRug", "#ddd6ca", roughness=0.96, sheen=0.35),
        "marble": marble_accent,
        "walnut": walnut_accent,
        "foliage": simple_mat("RC_OliveLeaf", "#53684a", roughness=0.72),
        "model_linen": simple_mat("RC_Linen", "#f4efe7", roughness=0.92, sheen=0.4),
        "model_travertine": travertine_accent,
        "model_plaster": simple_mat("RC_StepPlaster", "#f1ece4", roughness=0.8),
        "model_foliage": simple_mat("RC_GardenLeaf", "#5d7347", roughness=0.8),
        "model_maple": simple_mat("RC_Maple", "#a4552f", roughness=0.8),
        "model_moss": simple_mat("RC_Moss", "#6f7f48", roughness=0.98, sheen=0.4),
        "model_stone": simple_mat("RC_Stone", "#8d867b", roughness=0.9),
        "model_gravel": simple_mat("RC_Gravel", "#d8d0c2", roughness=0.98),
        "model_steel": simple_mat("RC_Steel", "#b9b4ac", roughness=0.3, metallic=0.85),
        "model_white": simple_mat("RC_Ceramic", "#f8f6f1", roughness=0.12, coat=0.5),
        "model_mirror": simple_mat("RC_Mirror", "#e8eceb", roughness=0.02, metallic=1.0),
        "model_screen": simple_mat("RC_Screen", "#0d0f12", roughness=0.12),
        "cove_led": emissive_mat("RC_CoveLED", (1.0, 0.78, 0.52, 1.0), 6.5),
    }
    return mats, palette


def create_polygon_mesh(name, contour, z_elevation, flip_down, material, collection, extrude_down=0.0, holes=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    pts = list(contour)
    if signed_area_rc(pts) < 0:
        pts.reverse()
    if holes:
        loops = [[Vector((px, -pz, z_elevation)) for px, pz in pts]]
        for x, z, w, d in holes:
            loops.append([Vector((u, -v, z_elevation)) for u, v in
                          [(x, z), (x, z+d), (x+w, z+d), (x+w, z)]])
        vertices = [bm.verts.new(v) for loop in loops for v in loop]
        faces = [bm.faces.new([vertices[i] for i in tri]) for tri in tessellate_polygon(loops)]
    else:
        faces = [bm.faces.new([bm.verts.new((px, -pz, z_elevation)) for px, pz in pts])]
    for face in faces:
        face.normal_update()
        if (face.normal.z > 0) == flip_down:
            face.normal_flip()
    if extrude_down > 0.0:
        ret = bmesh.ops.extrude_face_region(bm, geom=faces)
        extruded_verts = [e for e in ret["geom"] if isinstance(e, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, vec=(0.0, 0.0, -extrude_down), verts=extruded_verts)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (co.x * 0.5, -co.y * 0.5)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    if material is not None:
        obj.data.materials.append(material)
    return link_obj(obj, collection)


def create_box(name, cx, cy, cz, sx, sy, sz, angle_z, material, collection, bevel=0.0, smooth=False):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((sx, sy, sz, 1.0)))
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        for loop in f.loops:
            co = loop.vert.co
            if abs(n.z) > 0.5:
                loop[uv_layer].uv = (co.x * 0.5, co.y * 0.5)
            elif abs(n.y) > 0.5:
                loop[uv_layer].uv = (co.x * 0.5, co.z * 0.5)
            else:
                loop[uv_layer].uv = (co.y * 0.5, co.z * 0.5)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, cz)
    obj.rotation_euler = Euler((0.0, 0.0, angle_z), "XYZ")
    if material is not None:
        obj.data.materials.append(material)
    link_obj(obj, collection)
    if bevel > 0.0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = min(bevel, sx * 0.32, sy * 0.32, sz * 0.32)
        mod.segments = 4
        mod.use_clamp_overlap = True
    if smooth or bevel >= 0.025:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    return obj


def create_sphere(name, cx, cy, cz, radius, material, collection, scale=(1.0, 1.0, 1.0)):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=28, v_segments=16, radius=radius)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, cz)
    obj.scale = scale
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if material is not None:
        obj.data.materials.append(material)
    return link_obj(obj, collection)


def create_cylinder(name, cx, cy, cz, radius, height, material, collection, segments=32):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=height)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, cz)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if material is not None:
        obj.data.materials.append(material)
    return link_obj(obj, collection)


def create_fluted_wall(prefix, cx, cy, cz, width, height, wood_mat, brass_mat, led_mat, collection, angle_z=0.0, groove_mat=None):
    """意式轻奢竖向胡桃木格栅护墙板 + 暗缝阴影底板 + 香槟金细条 + 背发光暖光灯带。"""
    create_box(f"{prefix}_Back", cx, cy, cz, width, 0.024, height, angle_z, groove_mat or wood_mat, collection)
    cos_a, sin_a = math.cos(angle_z), math.sin(angle_z)
    slat_count = max(14, int(width / 0.10))
    pitch = width / slat_count
    for i in range(slat_count):
        u = (i + 0.5 - slat_count * 0.5) * pitch
        sx = cx + u * cos_a - 0.026 * sin_a
        sy = cy + u * sin_a + 0.026 * cos_a
        mat = brass_mat if i in (2, slat_count - 3) else wood_mat
        create_box(f"{prefix}_Slat_{i}", sx, sy, cz, pitch * 0.54, 0.032, height - 0.04, angle_z, mat, collection, bevel=0.004)
    # 两侧暗藏竖向洗墙暖光灯槽
    for s in (-1, 1):
        u = s * (width * 0.5 + 0.015)
        lx = cx + u * cos_a - 0.01 * sin_a
        ly = cy + u * sin_a + 0.01 * cos_a
        create_box(f"{prefix}_LED_{s}", lx, ly, cz, 0.016, 0.016, height - 0.14, angle_z, led_mat, collection)


def pick_feature_wall(room):
    """挑选房间内无门窗洞口的最长实墙，用于贴墙安装意式格栅背景墙与家具朝向定位。"""
    walls = room_walls(room)
    used = {int(o["wall"]) for o in room.get("openings", [])}
    candidates = [w for w in walls if w["index"] not in used and w["length"] >= 2.2]
    if not candidates:
        candidates = sorted(walls, key=lambda w: w["length"], reverse=True)
    else:
        candidates.sort(key=lambda w: w["length"], reverse=True)
    w = candidates[0]
    ax, az = w["a"]
    bx, bz = w["b"]
    mx, mz = (ax + bx) * 0.5, (az + bz) * 0.5
    # 转换为 Blender XY：x = rc_x, y = -rc_z
    nx, ny = w["inward"][0], -w["inward"][1]
    ux, uy = w["dir"][0], -w["dir"][1]
    # 保持局部坐标系 (u, n) 为右手系：当 cross(u, n) < 0 时翻转 u
    if ux * ny - uy * nx < 0:
        ux, uy = -ux, -uy
    angle_z = math.atan2(uy, ux)
    return {
        "mx": mx,
        "my": -mz,
        "ux": ux,
        "uy": uy,
        "nx": nx,
        "ny": ny,
        "angle_z": angle_z,
        "length": w["length"],
    }


def build_stair_core(core, mats, palette, project, collection):
    """贯通各层的楼梯与电梯。三角面由 src/stair.js 计算，与浏览器三维视图一致。"""
    if not core:
        return
    hall = next((r for r in project["rooms"] if r.get("kind") == "open_hall"), project["rooms"][0])
    stair_wood = mats.get(hall["finishes"].get("wood")) or palette["walnut"]
    build_mesh_parts([(f"RC_Stair_{g['level']}", part) for g in core["groups"] for part in g["parts"]], stair_wood, palette, collection)


def build_mesh_parts(named_parts, wood, palette, collection):
    """把 JS 端给出的三角面转为网格。wash 只用于实时预览，离线渲染由灯带真实照明。"""
    materials = {
        "wood": wood, "plaster": palette["trim"], "marble": palette["marble"], "metal": palette["brass"],
        "dark": palette["frame"], "glass": palette["glass"], "led": palette["cove_led"],
        "bronze": palette["brass"], "amber": palette["brass"], "liftdoor": palette["brass"],
    }
    for prefix, part in named_parts:
        if part["material"] != "wash":
            values = part["positions"]
            verts = [rc_to_bl(*values[i:i + 3]) for i in range(0, len(values), 3)]
            mesh = bpy.data.meshes.new(f"{prefix}_{part['material']}")
            mesh.from_pydata(verts, [], [(i, i + 1, i + 2) for i in range(0, len(verts), 3)])
            bm = bmesh.new()
            bm.from_mesh(mesh)
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
            bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            mesh.materials.append(materials[part["material"]])
            link_obj(bpy.data.objects.new(mesh.name, mesh), collection)


def arch_parts(u0, u1, top, bar, n=32):
    """半圆拱顶：返回拱脚标高、拱上补墙与沿弧门框条，与浏览器 archParts 一致。每段为 (u0, u1, y0, y1, 四角)。"""
    r, c = (u1 - u0) * 0.5, (u0 + u1) * 0.5
    spring = top - r

    def at(i, k):
        a = math.pi * (1 - i / n)
        return c + k * math.cos(a), spring + k * math.sin(a)

    def part(*quad):
        us, ys = [q[0] for q in quad], [q[1] for q in quad]
        return min(us), max(us), min(ys), max(ys), quad

    fill, frame = [], []
    for i in range(n):
        a, b = at(i, r), at(i + 1, r)
        fill.append(part(a, b, (b[0], top), (a[0], top)))
        frame.append(part(at(i, r - bar), at(i + 1, r - bar), b, a))
    return spring, fill, frame


def bend_box(obj, u0, u1, y0, y1, quad):
    """把盒体的四条边移到四角位置：左下、右下、右上、左上。"""
    if obj is None or not quad:
        return
    for v in obj.data.vertices:
        u, y = quad[int(v.co.x > 0)] if v.co.z < 0 else quad[2 if v.co.x > 0 else 3]
        v.co.x, v.co.z = u - (u0 + u1) * 0.5, y - (y0 + y1) * 0.5
    obj.data.update()


def door_leaves(o, u0, u1, y0, y1):
    """关闭状态的门扇，规则与浏览器 scene.js 的 doorLeaves 一致。
    返回 (材质键, u0, u1, y0, y1, 厚度, 相对墙中线偏移)。"""
    if u1 - u0 < 0.2 or y1 - y0 < 0.5:
        return []
    leaf = o.get("leaf")
    if leaf == "iron":
        # 铁艺对开门：立梃、上中下横档与竖向栅条。
        out, mid = [], (u0 + u1) * 0.5
        for a, b in ((u0, mid - 0.005), (mid + 0.005, u1)):
            out += [("frame", a, a + 0.045, y0, y1, 0.03, 0.0), ("frame", b - 0.045, b, y0, y1, 0.03, 0.0)]
            for y in (y0 + 0.06, (y0 + y1) * 0.5, y1 - 0.05):
                out.append(("frame", a + 0.045, b - 0.045, y - 0.025, y + 0.025, 0.03, 0.0))
            n = max(2, round((b - a) / 0.12))
            for i in range(1, n):
                x = a + (b - a) * i / n
                out.append(("frame", x - 0.009, x + 0.009, y0 + 0.06, y1 - 0.05, 0.02, 0.0))
        return out
    if leaf == "glass" or (leaf not in ("wood", "iron") and (o.get("swing") == "none" or float(o["width"]) >= 1.55)):
        mid, stile, out = (u0 + u1) * 0.5, 0.03, []
        for a, b, off in ((u0, mid + 0.03, -0.016), (mid - 0.03, u1, 0.016)):
            out += [("glass", a + stile, b - stile, y0 + stile, y1 - stile, 0.012, off),
                    ("frame", a, a + stile, y0, y1, 0.03, off),
                    ("frame", b - stile, b, y0, y1, 0.03, off),
                    ("frame", a + stile, b - stile, y0, y0 + stile, 0.03, off),
                    ("frame", a + stile, b - stile, y1 - stile, y1, 0.03, off)]
        return out
    at = u0 + 0.09 if o.get("swing") in ("right", "out-right") else u1 - 0.09
    return [("walnut", u0, u1, y0 + 0.008, y1, 0.04, 0.0),
            ("brass", at - 0.07, at + 0.07, 0.98, 1.015, 0.12, 0.0)]


FACADE_DEFAULTS = {"wall": "#d8b98f", "stone": "#b9a283", "trim": "#e8dcc6", "tile": "#b4643a", "rafter": "#5b3d29", "rail": "glass"}


def facade_materials(project):
    """外立面材质，颜色取自 project.facade，与浏览器 facadeDefaults 一致。"""
    if not project.get("facade"):
        return None
    cfg = {**FACADE_DEFAULTS, **project["facade"]}

    def mat(name, color, roughness):
        m = bpy.data.materials.new(name=name)
        if bpy.app.version < (5, 0, 0) and hasattr(m, "use_nodes"):
            m.use_nodes = True
        bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        set_bsdf_input(bsdf, "Base Color", hex_to_rgba(color))
        set_bsdf_input(bsdf, "Roughness", roughness)
        return m

    return {"stucco": mat("RC_FacadeStucco", cfg["wall"], 0.93), "stone": mat("RC_FacadeStone", cfg["stone"], 0.9),
            "trim": mat("RC_FacadeTrim", cfg["trim"], 0.78), "tile": mat("RC_RoofTile", cfg["tile"], 0.62),
            "rafter": mat("RC_Rafter", cfg["rafter"], 0.6), "rail": cfg["rail"]}


def build_facade(room, fmats, collection):
    """按 JS facadeBoxes 的盒体与 roofParts 的三角面生成外立面与坡屋顶。"""
    if not fmats:
        return
    walls = room_walls(room)
    elev = float(room.get("elevation", 0.0))
    for i, b in enumerate(room.get("_facade") or []):
        w = walls[b["wall"]]
        (ax, az), (ux, uz), (nx, nz) = w["a"], w["dir"], w["inward"]
        um = (b["u0"] + b["u1"]) * 0.5
        wx, wz = ax + ux * um - nx * b["off"], az + uz * um - nz * b["off"]
        box = create_box(f"RC_Facade_{room['id']}_{i}", wx, -wz, elev + (b["y0"] + b["y1"]) * 0.5, b["u1"] - b["u0"], b["th"], b["y1"] - b["y0"],
                         math.atan2(-uz, ux), fmats[b["material"]], collection)
        bend_box(box, b["u0"], b["u1"], b["y0"], b["y1"], b.get("quad"))
    for part in room.get("_roof") or []:
        values = part["positions"]
        verts = [rc_to_bl(*values[i:i + 3]) for i in range(0, len(values), 3)]
        mesh = bpy.data.meshes.new(f"RC_Roof_{room['id']}_{part['material']}")
        mesh.from_pydata(verts, [], [(i, i + 1, i + 2) for i in range(0, len(verts), 3)])
        mesh.materials.append(fmats[part["material"]])
        link_obj(bpy.data.objects.new(mesh.name, mesh), collection)


def build_room_geometry(room, mats, palette, col_arch, col_openings):
    contour = room_contour(room)
    bounds = room_bounds(room)
    h = float(room["height"])
    elev = float(room.get("elevation", 0.0))
    level = int(room.get("level", 1))
    kind = room.get("kind", "empty")
    is_outdoor = kind in ("courtyard", "terrace")
    is_terrace = kind == "terrace"

    level_tag = f"B{abs(level)}" if level < 0 else f"{level}F"
    col_level = ensure_collection(f"RC_Level_{level_tag}", col_arch)
    rid = room["id"]
    finishes = room["finishes"]
    floor_mat = mats.get(finishes["floor"])
    wall_mat = mats.get(finishes["wall"])

    holes = [(bounds["x"]+v["x"], bounds["z"]+v["z"], v["width"], v["depth"]) for v in room.get("voids", [])]
    create_polygon_mesh(f"RC_Floor_{rid}", contour, elev, False, floor_mat, col_level, holes=holes)
    create_polygon_mesh(f"RC_Slab_{rid}", contour, elev - 0.005, False, palette["slab"], col_level, extrude_down=0.13, holes=holes)
    if not is_outdoor:
        openings_above = [(v["x"], v["z"], v["width"], v["depth"]) for v in room.get("_ceilingHoles", [])]
        create_polygon_mesh(f"RC_Ceiling_{rid}", contour, elev + h, True, palette["trim"], col_level, holes=openings_above)

    t = room.get("_wallThicknessMm", 180) / 2000.0
    openings_by_wall = {}
    for o in room.get("openings", []):
        openings_by_wall.setdefault(int(o["wall"]), []).append(o)
    for lst in openings_by_wall.values():
        lst.sort(key=lambda o: float(o["offset"]))

    wall_count = 0
    opening_count = 0
    open_wall_set = set(room.get("openWalls") or [])
    walls = room_walls(room)
    for wall in walls:
        if wall["index"] in open_wall_set:
            continue
        ux, uz = wall["dir"]
        nx, nz = wall["inward"]
        ax, az = wall["a"]
        length = wall["length"]
        if length <= 1e-4:
            continue
        angle_z = math.atan2(-uz, ux)

        def put_segment(prefix, mat, u0, u1, y0, y1, thickness, offset_inward, target_col):
            seg_w = u1 - u0
            seg_h = y1 - y0
            if seg_w <= 1e-4 or seg_h <= 1e-4:
                return None
            um = (u0 + u1) * 0.5
            wx = ax + ux * um + nx * offset_inward
            wz = az + uz * um + nz * offset_inward
            return create_box(prefix, wx, -wz, elev + (y0 + y1) * 0.5, seg_w, thickness, seg_h, angle_z, mat, target_col)

        # 室内顶棚 3000K 暗藏式悬浮灯带（意式轻奢标志性氛围光）
        if not is_outdoor and length > 0.6:
            if not room.get("_ceiling"):
                put_segment(f"RC_CoveLED_{rid}_{wall['index']}", palette["cove_led"], 0.12, length - 0.12, h - 0.055, h - 0.035, 0.025, t + 0.05, col_level)
                put_segment(f"RC_CoveLip_{rid}_{wall['index']}", palette["trim"], 0.06, length - 0.06, h - 0.09, h - 0.055, 0.08, t + 0.04, col_level)

        widx = wall["index"]
        wf_id = (room.get("wallFinishes") or {}).get(str(widx))
        seg_wall_mat = mats.get(wf_id) if wf_id else wall_mat
        wall_openings = openings_by_wall.get(widx, [])
        # 转角处两面墙的端头会完全重叠，光照算不准：这一段起点让出前一面墙的厚度。
        prev = walls[(widx - 1) % len(walls)]
        before = openings_by_wall.get(prev["index"], [])
        joined = prev["index"] not in open_wall_set and ux * prev["inward"][0] + uz * prev["inward"][1] > 0.99
        solid = all(float(o["offset"]) + float(o["width"]) <= prev["length"] - t for o in before) and not (is_terrace and room.get("_rail") == "iron")
        inset = min(t, float(wall_openings[0]["offset"]) if wall_openings else length) if joined and solid else 0.0
        if is_terrace and not wall_openings and room.get("_rail") == "iron":
            # 露台铁艺栏杆：底座、竖向栅条与扶手。
            rail_h = min(h, 1.1)
            put_segment(f"RC_RailBase_{rid}_{widx}", palette["frame"], 0.0, length, 0.0, 0.06, t, t * 0.5, col_openings)
            u, k = 0.06, 0
            while u < length - 0.03:
                put_segment(f"RC_RailBar_{rid}_{widx}_{k}", palette["frame"], u - 0.01, u + 0.01, 0.06, rail_h - 0.04, 0.02, t * 0.5, col_openings)
                u, k = u + 0.12, k + 1
            put_segment(f"RC_RailTop_{rid}_{widx}", palette["frame"], 0.0, length, rail_h - 0.04, rail_h, 0.05, t * 0.5, col_openings)
            wall_count += 1
            continue
        if is_terrace and not wall_openings:
            rail_h = min(h, 1.15)
            put_segment(f"RC_RailBase_{rid}_{widx}", palette["frame"], 0.0, length, 0.0, 0.06, t, t * 0.5, col_openings)
            put_segment(f"RC_RailGlass_{rid}_{widx}", palette["glass"], 0.02, length - 0.02, 0.06, rail_h - 0.04, 0.016, t * 0.5, col_openings)
            put_segment(f"RC_RailTop_{rid}_{widx}", palette["frame"], 0.0, length, rail_h - 0.04, rail_h, t * 1.1, t * 0.5, col_openings)
            wall_count += 1
            continue

        cursor = inset
        for o in wall_openings:
            off = float(o["offset"])
            ow = float(o["width"])
            oh = float(o["height"])
            kind_o = o["kind"]
            sill = float(o["sill"]) if "sill" in o else (0.9 if kind_o == "window" else 0.0)
            top = min(h, sill + oh)
            end = min(length, off + ow)

            if off > cursor + 1e-4:
                put_segment(f"RC_Wall_{rid}_{widx}_{wall_count}", seg_wall_mat, cursor, off, 0.0, h, t, t * 0.5, col_level)
                if not is_outdoor:
                    put_segment(f"RC_Base_{rid}_{widx}_{wall_count}", palette["brass"], cursor, off, 0.0, 0.055, 0.012, t + 0.006, col_level)
                wall_count += 1

            if sill > 1e-4:
                put_segment(f"RC_Sill_{rid}_{o['id']}", seg_wall_mat, off, end, 0.0, sill, t, t * 0.5, col_level)
                if not is_outdoor:
                    put_segment(f"RC_BaseSill_{rid}_{o['id']}", palette["brass"], off, end, 0.0, 0.055, 0.012, t + 0.006, col_level)

            if top < h - 1e-4:
                put_segment(f"RC_Lintel_{rid}_{o['id']}", seg_wall_mat, off, end, top, h, t, t * 0.5, col_level)

            frame_t = t * 1.18
            bar = min(0.036, (end - off) * 0.1, (top - sill) * 0.1)
            arch = arch_parts(off, end, top, bar) if o.get("top") == "arch" and kind_o != "archway" else None
            if arch:
                for ai, p in enumerate(arch[1]):
                    bend_box(put_segment(f"RC_ArchFill_{rid}_{o['id']}_{ai}", seg_wall_mat, *p[:4], t, t * 0.5, col_level), *p)
                for ai, p in enumerate(arch[2]):
                    bend_box(put_segment(f"RC_ArchFrame_{rid}_{o['id']}_{ai}", palette["frame"], *p[:4], frame_t, t * 0.5, col_openings), *p)
            side = arch[0] if arch else top - bar
            if kind_o == "window":
                put_segment(f"RC_WinBot_{rid}_{o['id']}", palette["frame"], off, end, sill, sill + bar, frame_t, t * 0.5, col_openings)
                if not arch:
                    put_segment(f"RC_WinTop_{rid}_{o['id']}", palette["frame"], off, end, top - bar, top, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_WinL_{rid}_{o['id']}", palette["frame"], off, off + bar, sill + bar, side, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_WinR_{rid}_{o['id']}", palette["frame"], end - bar, end, sill + bar, side, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_Glass_{rid}_{o['id']}", palette["frosted" if o.get("glass") == "frosted" else "glass"], off + bar, end - bar, sill + bar, top - bar, 0.012, t * 0.5, col_openings)
                opening_count += int(not o.get("mirror"))
            elif kind_o == "door" and o.get("leaf") == "hidden":
                # 隐形门：无框无拉手，饰面同墙面，与记录它的一侧齐平。
                if not o.get("mirror"):
                    th, gap = min(0.04, t), 0.003
                    put_segment(f"RC_DoorLeaf_{rid}_{o['id']}_0", seg_wall_mat, off + gap, end - gap, sill + gap, top - gap, th, t - th * 0.5, col_openings)
                opening_count += int(not o.get("mirror"))
            elif kind_o == "door":
                put_segment(f"RC_DoorL_{rid}_{o['id']}", palette["frame"], off, off + bar, sill, side if arch else top, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_DoorR_{rid}_{o['id']}", palette["frame"], end - bar, end, sill, side if arch else top, frame_t, t * 0.5, col_openings)
                if not arch:
                    put_segment(f"RC_DoorTop_{rid}_{o['id']}", palette["frame"], off + bar, end - bar, top - bar, top, frame_t, t * 0.5, col_openings)
                # 门扇：木门扇加拉手，宽门或推拉门为两扇错位玻璃推拉门。共墙门只画记录一侧。
                if not o.get("mirror"):
                    for li, (key, a, b, y0, y1, th, shift) in enumerate(door_leaves(o, off + bar, end - bar, sill, top - bar)):
                        put_segment(f"RC_DoorLeaf_{rid}_{o['id']}_{li}", palette[key], a, b, y0, y1, th, t * 0.5 + shift, col_openings)
                opening_count += int(not o.get("mirror"))
            else:
                opening_count += int(not o.get("mirror"))
            cursor = end

        if cursor < length - 1e-4:
            put_segment(f"RC_Wall_{rid}_{widx}_{wall_count}", seg_wall_mat, cursor, length, 0.0, h, t, t * 0.5, col_level)
            if not is_outdoor:
                put_segment(f"RC_Base_{rid}_{widx}_{wall_count}", palette["brass"], cursor, length, 0.0, 0.055, 0.012, t + 0.006, col_level)
            wall_count += 1

    return wall_count, opening_count


def furnish_luxury_room(room, mats, palette, col_furniture, layout_cfg=None):
    """为房间生成意式轻奢程序化家具，并响应 project.render.layout 中的构图与楼梯/电梯方向参数。"""
    kind = room.get("kind", "empty")
    if kind == "empty":
        return 0
    custom_only = bool(room.get("customFurnished"))
    if custom_only and kind != "open_hall":
        return 0
    lay = layout_cfg or {}
    cx, cz = room_centroid_rc(room)
    b = room_bounds(room)
    elev = float(room.get("elevation", 0.0))
    h = float(room["height"])
    rid = room["id"]
    wood_mat = mats.get(room["finishes"].get("wood")) or palette["walnut"]
    cy = -cz
    span = min(b["width"], b["depth"])
    scale = max(0.55, min(1.0, (span - 0.5) / 3.2))

    if kind == "open_hall":
        # 一层开放式一体化客餐厨 + 中心圆柱古铜玻璃电梯 + 双跑弧形楼梯（严格对齐原平面图与东向西主轴构图）
        bx0, bz0 = b["x"], b["z"]
        bw, bd = b["width"], b["depth"]
        # 1. 西北开放厨房：北侧洗菜台 + 鱼肚白瀑布岛台 + 靠客卫胡桃木高柜（customFurnished 时交由独立家具项接管）
        if not custom_only:
            create_box(f"RC_Lux_KitSink_{rid}", bx0 + 1.12, -(bz0 + 0.36), elev + 0.44, 1.92, 0.58, 0.84, 0.0, wood_mat, col_furniture, bevel=0.01)
            create_box(f"RC_Lux_KitSinkTop_{rid}", bx0 + 1.12, -(bz0 + 0.36), elev + 0.88, 1.95, 0.60, 0.04, 0.0, palette["marble"], col_furniture, bevel=0.008)
            create_box(f"RC_Lux_Island_{rid}", bx0 + 1.72, -(bz0 + 1.48), elev + 0.45, 0.82, 1.48, 0.86, 0.0, wood_mat, col_furniture, bevel=0.01)
            create_box(f"RC_Lux_IslandTop_{rid}", bx0 + 1.72, -(bz0 + 1.48), elev + 0.90, 0.86, 1.54, 0.05, 0.0, palette["marble"], col_furniture, bevel=0.01)
            create_box(f"RC_Lux_IslandToe_{rid}", bx0 + 1.72, -(bz0 + 1.48), elev + 0.04, 0.76, 1.42, 0.08, 0.0, palette["brass"], col_furniture)
            create_box(f"RC_Lux_KitTall_{rid}", bx0 + 0.92, -(bz0 + 2.18), elev + 1.15, 1.58, 0.56, 2.30, 0.0, wood_mat, col_furniture, bevel=0.01)
        # 客卫东侧整幅美国黑胡桃木连纹护墙板（含隐形门视觉，位于电梯右侧/北侧）；只铺到客卫墙角，不伸进厨房
        create_box(f"RC_Lux_BathWalnut_{rid}", bx0 + 1.88, -(bz0 + 3.845), elev + h * 0.5, 0.04, 1.49, h - 0.06, 0.0, wood_mat, col_furniture, bevel=0.004)
        # 2. 中轴西侧：正中电梯 + 上/下双跑弧形楼梯（支持 render.layout 实时调整位置、方向与造型）
        ex = bx0 + float(lay.get("elevatorX", 1.62))
        ez = bz0 + float(lay.get("elevatorZ", 6.27))
        ey = -ez
        stair_dir = lay.get("stairDirection", "north-up")  # north-up: 右(北)上二楼 / 左(南)下地库
        up_sign = 1.0 if stair_dir == "north-up" else -1.0
        elev_style = lay.get("elevatorStyle", "bronze-cylinder")
        # 未设置贯通梯井的项目沿用单层示意楼梯
        if not lay.get("stairWell"):
            # 电梯背后连续胡桃木护墙背板
            create_box(f"RC_Lux_StairWalnutN_{rid}", ex - 0.22, ey + 1.32, elev + h * 0.5, 0.04, 0.90, h - 0.06, 0.0, wood_mat, col_furniture)
            create_box(f"RC_Lux_StairWalnutS_{rid}", ex - 0.22, ey - 1.38, elev + h * 0.5, 0.04, 1.45, h - 0.06, 0.0, wood_mat, col_furniture)
            elev_frame_mat = palette["frame"] if elev_style == "black-cylinder" else palette["brass"]
            if elev_style == "none":
                pass
            elif elev_style == "square-glass":
                create_box(f"RC_Lux_ElevGlass_{rid}", ex, ey, elev + h * 0.5, 1.06, 1.06, h - 0.14, 0.0, palette["glass"], col_furniture)
                for px_s in (-0.53, 0.53):
                    for py_s in (-0.53, 0.53):
                        create_box(f"RC_Lux_ElevPost_{rid}_{px_s:.2f}_{py_s:.2f}", ex + px_s, ey + py_s, elev + h * 0.5, 0.045, 0.045, h - 0.08, 0.0, palette["frame"], col_furniture)
                create_box(f"RC_Lux_ElevCrown_{rid}", ex, ey, elev + h - 0.12, 1.10, 1.10, 0.16, 0.0, palette["brass"], col_furniture)
            else:
                create_cylinder(f"RC_Lux_ElevGlass_{rid}", ex, ey, elev + h * 0.5, 0.56, h - 0.14, palette["glass"], col_furniture, segments=36)
                create_cylinder(f"RC_Lux_ElevCrown_{rid}", ex, ey, elev + h - 0.14, 0.59, 0.24, elev_frame_mat, col_furniture, segments=36)
                create_cylinder(f"RC_Lux_ElevBase_{rid}", ex, ey, elev + 0.04, 0.59, 0.08, elev_frame_mat, col_furniture, segments=36)
                create_cylinder(f"RC_Lux_ElevGlow_{rid}", ex, ey, elev + h - 0.30, 0.32, 0.02, palette["cove_led"], col_furniture, segments=24)
                for a_p in (-0.42, 0.42, 2.55, -2.55):
                    create_cylinder(f"RC_Lux_ElevPost_{rid}_{a_p:.2f}", ex + math.cos(a_p) * 0.57, ey + math.sin(a_p) * 0.57, elev + h * 0.5, 0.024, h - 0.14, elev_frame_mat, col_furniture, segments=14)
            # 上二楼弧形实木踏步 + 平滑底面承托 + 每级踏步暗藏 2700K 暖光灯带
            led_treads = lay.get("ledTreads", True)
            for i in range(13):
                frac = i / 12.0
                ang_s = up_sign * (0.22 + frac * 1.45)
                rad_s = 0.98
                sx_s = ex - 0.05 + math.cos(ang_s) * rad_s
                sy_s = ey + up_sign * 0.18 + math.sin(ang_s) * rad_s
                sz_s = elev + 0.16 + i * 0.215
                create_box(f"RC_Lux_StepUp_{rid}_{i}", sx_s, sy_s, sz_s, 0.78, 0.28, 0.052, ang_s, wood_mat, col_furniture, bevel=0.008)
                if lay.get("stairStyle", "curved_smooth") == "curved_smooth":
                    create_box(f"RC_Lux_StepSoffit_{rid}_{i}", sx_s, sy_s, sz_s - 0.11, 0.78, 0.36, 0.18, ang_s, palette["trim"], col_furniture, bevel=0.012, smooth=True)
                if led_treads:
                    create_box(f"RC_Lux_StepUpLED_{rid}_{i}", sx_s, sy_s, sz_s - 0.032, 0.72, 0.024, 0.012, ang_s, palette["cove_led"], col_furniture)
            # 下地库护栏 + 古铜球顶立柱 + 玻璃栏板与扶手暗藏灯带
            for idx_p, (px_p, py_p) in enumerate(((ex + 0.56, ey - up_sign * 0.58), (ex + 0.56, ey - up_sign * 1.55), (ex + 0.56, ey + up_sign * 0.58))):
                create_cylinder(f"RC_Lux_Newel_{rid}_{idx_p}", px_p, py_p, elev + 0.50, 0.042, 0.98, palette["brass"], col_furniture, segments=20)
                create_sphere(f"RC_Lux_Finial_{rid}_{idx_p}", px_p, py_p, elev + 1.03, 0.068, palette["brass"], col_furniture)
            create_box(f"RC_Lux_DownGlass_{rid}", ex + 0.56, ey - up_sign * 1.06, elev + 0.52, 0.016, 0.96, 0.86, 0.0, palette["glass"], col_furniture)
            create_box(f"RC_Lux_DownRail_{rid}", ex + 0.56, ey - up_sign * 1.06, elev + 0.98, 0.055, 0.98, 0.045, 0.0, wood_mat, col_furniture, bevel=0.012)
            create_box(f"RC_Lux_DownRailLED_{rid}", ex + 0.56, ey - up_sign * 1.06, elev + 0.94, 0.018, 0.92, 0.014, 0.0, palette["cove_led"], col_furniture)
        if custom_only:
            return 1
        # 3. 餐区：支持正对电梯主轴 (west-facing) 或贴北院推拉门 (north-facing)
        dining_axis = lay.get("diningAxis", "west-facing")
        if dining_axis == "north-facing":
            dx, dy = bx0 + bw - 1.78, -(bz0 + 2.48)
            create_box(f"RC_Lux_DinTop_{rid}", dx, dy, elev + 0.75, 2.05, 0.98, 0.05, 0.0, wood_mat, col_furniture, bevel=0.04, smooth=True)
            create_box(f"RC_Lux_DinLeg1_{rid}", dx - 0.56, dy, elev + 0.37, 0.14, 0.56, 0.72, 0.0, wood_mat, col_furniture, bevel=0.015)
            create_box(f"RC_Lux_DinLeg2_{rid}", dx + 0.56, dy, elev + 0.37, 0.14, 0.56, 0.72, 0.0, wood_mat, col_furniture, bevel=0.015)
            for sx in (-0.60, 0.0, 0.60):
                for sy in (-0.66, 0.66):
                    create_box(f"RC_Lux_Chair_{rid}_{sx:.1f}_{sy:.1f}", dx + sx, dy + sy, elev + 0.44, 0.44, 0.42, 0.08, 0.0, palette["boucle"], col_furniture, bevel=0.025, smooth=True)
                    create_box(f"RC_Lux_ChairB_{rid}_{sx:.1f}_{sy:.1f}", dx + sx, dy + sy * 1.28, elev + 0.66, 0.44, 0.075, 0.38, 0.0, palette["boucle"], col_furniture, bevel=0.025, smooth=True)
                    create_cylinder(f"RC_Lux_ChairL_{rid}_{sx:.1f}_{sy:.1f}", dx + sx, dy + sy, elev + 0.21, 0.026, 0.42, palette["frame"], col_furniture)
            pend_z = elev + min(h - 0.85, 2.24)
            pend = create_cylinder(f"RC_Lux_Alabaster_{rid}", dx, dy, pend_z, 0.055, 1.85, palette["cove_led"], col_furniture, segments=28)
            pend.rotation_euler = Euler((0.0, math.pi * 0.5, 0.0), "XYZ")
            for s in (-0.66, 0.66):
                rod_len = max(0.2, elev + h - pend_z)
                create_cylinder(f"RC_Lux_PendRod_{rid}_{s:.1f}", dx + s, dy, pend_z + rod_len * 0.5, 0.006, rod_len, palette["frame"], col_furniture, segments=10)
        else:
            dx, dy = bx0 + 3.85, ey
            create_box(f"RC_Lux_DinTop_{rid}", dx, dy, elev + 0.75, 0.96, 2.30, 0.052, 0.0, wood_mat, col_furniture, bevel=0.045, smooth=True)
            create_box(f"RC_Lux_DinLeg1_{rid}", dx, dy - 0.64, elev + 0.37, 0.56, 0.16, 0.72, 0.0, wood_mat, col_furniture, bevel=0.015)
            create_box(f"RC_Lux_DinLeg2_{rid}", dx, dy + 0.64, elev + 0.37, 0.56, 0.16, 0.72, 0.0, wood_mat, col_furniture, bevel=0.015)
            for sy in (-0.70, 0.0, 0.70):
                for sx in (-0.64, 0.64):
                    create_box(f"RC_Lux_Chair_{rid}_{sx:.1f}_{sy:.1f}", dx + sx, dy + sy, elev + 0.44, 0.42, 0.44, 0.08, 0.0, palette["boucle"], col_furniture, bevel=0.028, smooth=True)
                    create_box(f"RC_Lux_ChairB_{rid}_{sx:.1f}_{sy:.1f}", dx + sx * 1.28, dy + sy, elev + 0.68, 0.075, 0.44, 0.42, 0.0, palette["boucle"], col_furniture, bevel=0.028, smooth=True)
                    create_cylinder(f"RC_Lux_ChairL_{rid}_{sx:.1f}_{sy:.1f}", dx + sx, dy + sy, elev + 0.21, 0.026, 0.42, palette["frame"], col_furniture)
            pend_z = elev + min(h - 0.85, 2.24)
            pend = create_cylinder(f"RC_Lux_Alabaster_{rid}", dx, dy, pend_z, 0.055, 2.15, palette["cove_led"], col_furniture, segments=28)
            pend.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), "XYZ")
            for s in (-0.78, 0.78):
                rod_len = max(0.2, elev + h - pend_z)
                create_cylinder(f"RC_Lux_PendRod_{rid}_{s:.1f}", dx, dy + s, pend_z + rod_len * 0.5, 0.006, rod_len, palette["frame"], col_furniture, segments=10)
        create_sphere(f"RC_Lux_Vase_{rid}", dx, dy, elev + 0.85, 0.13, palette["brass"], col_furniture, scale=(1.15, 1.15, 0.68))
        create_sphere(f"RC_Lux_Bloom_{rid}", dx, dy, elev + 1.00, 0.19, palette["foliage"], col_furniture, scale=(1.18, 1.18, 0.76))
        # 东北角水吧柜（近北院推拉门）
        create_box(f"RC_Lux_WaterBar_{rid}", bx0 + bw - 0.30, -(bz0 + 1.85), elev + 0.46, 0.46, 1.85, 0.88, 0.0, wood_mat, col_furniture, bevel=0.01)
        create_box(f"RC_Lux_WaterBarTop_{rid}", bx0 + bw - 0.30, -(bz0 + 1.85), elev + 0.92, 0.48, 1.88, 0.04, 0.0, palette["marble"], col_furniture, bevel=0.008)
        # 4. 南侧意式轻奢客厅：支持西墙洞石电视墙 (west，对标原图) 或东墙胡桃木电视墙 (east)
        tv_side = lay.get("tvWallSide", "west")
        wy = -(bz0 + 9.65)
        if tv_side == "east":
            wx = bx0 + bw - 0.09
            ang = math.pi * 0.5
            def loc(u_off, n_off):
                return wx - n_off, wy + u_off
            create_fluted_wall(f"RC_Lux_TVFlute_{rid}", wx, wy, elev + h * 0.48, 3.40, h - 0.24, wood_mat, palette["brass"], palette["cove_led"], col_furniture, angle_z=ang, groove_mat=palette["dark_groove"])
            create_box(f"RC_Lux_TVTravertine_{rid}", wx - 0.065, wy, elev + 1.38, 0.045, 2.25, 1.38, 0.0, palette["marble"], col_furniture, bevel=0.008)
            create_box(f"RC_Lux_TVCab_{rid}", wx - 0.24, wy, elev + 0.32, 0.42, 2.55, 0.26, 0.0, wood_mat, col_furniture, bevel=0.012)
            create_box(f"RC_Lux_TVScreen_{rid}", wx - 0.10, wy, elev + 1.36, 0.03, 1.56, 0.88, 0.0, palette["frame"], col_furniture, bevel=0.006)
        else:
            wx = bx0 + 0.10
            ang = -math.pi * 0.5
            def loc(u_off, n_off):
                return wx + n_off, wy - u_off
            create_box(f"RC_Lux_TVTravertine_{rid}", wx + 0.04, wy, elev + h * 0.5, 0.06, 2.75, h - 0.14, 0.0, palette["marble"], col_furniture, bevel=0.008)
            create_box(f"RC_Lux_TVCoveLED_{rid}", wx + 0.06, wy, elev + h - 0.10, 0.025, 2.70, 0.025, 0.0, palette["cove_led"], col_furniture)
            create_box(f"RC_Lux_TVCab_{rid}", wx + 0.24, wy, elev + 0.34, 0.42, 2.45, 0.26, 0.0, wood_mat, col_furniture, bevel=0.012)
            create_box(f"RC_Lux_TVCabLED_{rid}", wx + 0.22, wy, elev + 0.20, 0.04, 2.38, 0.015, 0.0, palette["cove_led"], col_furniture)
            create_box(f"RC_Lux_TVScreen_{rid}", wx + 0.09, wy, elev + 1.38, 0.03, 1.56, 0.88, 0.0, palette["frame"], col_furniture, bevel=0.006)
        rx, ry = loc(0.0, 2.65)
        create_box(f"RC_Lux_Rug_{rid}", rx, ry, elev + 0.008, 3.35, 2.55, 0.015, ang, palette["rug"], col_furniture)
        t1x, t1y = loc(-0.26, 2.35)
        create_cylinder(f"RC_Lux_TableTop1_{rid}", t1x, t1y, elev + 0.34, 0.48, 0.045, palette["marble"], col_furniture)
        create_cylinder(f"RC_Lux_TableLeg1_{rid}", t1x, t1y, elev + 0.16, 0.24, 0.32, palette["frame"], col_furniture)
        t2x, t2y = loc(0.30, 2.15)
        create_cylinder(f"RC_Lux_TableTop2_{rid}", t2x, t2y, elev + 0.27, 0.36, 0.04, wood_mat, col_furniture)
        create_cylinder(f"RC_Lux_TableLeg2_{rid}", t2x, t2y, elev + 0.13, 0.17, 0.25, palette["brass"], col_furniture)
        sofa_n = 3.65
        px0, py0 = loc(0.0, sofa_n)
        create_box(f"RC_Lux_SofaPlinth_{rid}", px0, py0, elev + 0.09, 2.75, 0.96, 0.14, ang, wood_mat, col_furniture, bevel=0.015)
        for ix, du in enumerate((-0.86, 0.0, 0.86)):
            ax, ay = loc(du, sofa_n - 0.02)
            create_box(f"RC_Lux_SofaSeat_{rid}_{ix}", ax, ay, elev + 0.28, 0.84, 0.94, 0.24, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
            bx, by = loc(du, sofa_n + 0.35)
            create_box(f"RC_Lux_SofaBack_{rid}_{ix}", bx, by, elev + 0.56, 0.84, 0.24, 0.42, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
        for s in (-1, 1):
            ax, ay = loc(s * 1.35, sofa_n)
            create_box(f"RC_Lux_SofaArm_{rid}_{s}", ax, ay, elev + 0.40, 0.18, 0.96, 0.46, ang, palette["boucle"], col_furniture, bevel=0.05, smooth=True)
        chx, chy = loc(-0.86, sofa_n - 0.66)
        create_box(f"RC_Lux_SofaChaise_{rid}", chx, chy, elev + 0.28, 0.84, 0.72, 0.24, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
        for idx, (du, mat_p) in enumerate(((-0.92, palette["cashmere"]), (-0.42, palette["taupe"]), (0.55, palette["taupe"]), (0.95, palette["cashmere"]))):
            plx, ply = loc(du, sofa_n + 0.14)
            create_sphere(f"RC_Lux_Pillow_{rid}_{idx}", plx, ply, elev + 0.54, 0.24, mat_p, col_furniture, scale=(0.95, 0.95, 0.85))
        # 顶棚极窄防眩暖光射灯阵列
        for gx in (2.2, 4.4):
            for gz in (1.8, 4.2, 6.3, 8.6, 11.2):
                create_cylinder(f"RC_Lux_Spot_{rid}_{gx:.1f}_{gz:.1f}", bx0 + gx, -(bz0 + gz), elev + h - 0.015, 0.032, 0.02, palette["cove_led"], col_furniture, segments=16)
        return 1

    if kind == "lounge":
        fw = pick_feature_wall(room)
        ux, uy, nx, ny, ang = fw["ux"], fw["uy"], fw["nx"], fw["ny"], fw["angle_z"]
        # 基准锚点：沿实墙居中，紧贴墙面内侧 0.09m
        wx = fw["mx"] + nx * 0.09
        wy = fw["my"] + ny * 0.09

        def loc(u_off, n_off):
            return wx + ux * u_off + nx * n_off, wy + uy * u_off + ny * n_off

        wall_span = min(fw["length"] - 0.5, 3.4 * scale)
        # 意式烟熏胡桃木格栅 + bookmatched 奢石电视背景墙 + 悬浮地台（紧贴无洞口实墙）
        create_fluted_wall(f"RC_Lux_TVFlute_{rid}", wx, wy, elev + h * 0.48, wall_span, h - 0.24, wood_mat, palette["brass"], palette["cove_led"], col_furniture, angle_z=ang, groove_mat=palette["dark_groove"])
        tx, ty = loc(0.0, 0.065)
        create_box(f"RC_Lux_TVMarble_{rid}", tx, ty, elev + 1.38, min(wall_span * 0.68, 2.2 * scale), 0.045, 1.38, ang, palette["marble"], col_furniture, bevel=0.008)
        cx0, cy0 = loc(0.0, 0.24)
        create_box(f"RC_Lux_TVCab_{rid}", cx0, cy0, elev + 0.30, min(wall_span * 0.82, 2.55 * scale), 0.42, 0.28, ang, wood_mat, col_furniture, bevel=0.012)
        create_box(f"RC_Lux_TVTop_{rid}", cx0, cy0, elev + 0.455, min(wall_span * 0.83, 2.58 * scale), 0.44, 0.03, ang, palette["marble"], col_furniture, bevel=0.008)
        sx0, sy0 = loc(0.0, 0.105)
        create_box(f"RC_Lux_TVScreen_{rid}", sx0, sy0, elev + 1.36, min(wall_span * 0.48, 1.54 * scale), 0.03, 0.86, ang, palette["frame"], col_furniture, bevel=0.006)

        # 大尺寸意式羊毛地毯 + 鱼肚白/胡桃木双拼圆形茶几
        rx, ry = loc(0.0, 1.85 * scale)
        create_box(f"RC_Lux_Rug_{rid}", rx, ry, elev + 0.008, 3.2 * scale, 2.4 * scale, 0.015, ang, palette["rug"], col_furniture)
        t1x, t1y = loc(-0.28 * scale, 1.55 * scale)
        create_cylinder(f"RC_Lux_TableTop1_{rid}", t1x, t1y, elev + 0.34, 0.48 * scale, 0.045, palette["marble"], col_furniture)
        create_cylinder(f"RC_Lux_TableLeg1_{rid}", t1x, t1y, elev + 0.16, 0.24 * scale, 0.32, palette["frame"], col_furniture)
        t2x, t2y = loc(0.30 * scale, 1.38 * scale)
        create_cylinder(f"RC_Lux_TableTop2_{rid}", t2x, t2y, elev + 0.27, 0.36 * scale, 0.04, wood_mat, col_furniture)
        create_cylinder(f"RC_Lux_TableLeg2_{rid}", t2x, t2y, elev + 0.13, 0.17 * scale, 0.25, palette["brass"], col_furniture)

        # 意式低矮模块化米白羊羔绒主沙发（面向电视背景墙，含圆润坐垫与贵妃榻）
        sofa_n = 2.55 * scale
        px0, py0 = loc(0.0, sofa_n)
        create_box(f"RC_Lux_SofaPlinth_{rid}", px0, py0, elev + 0.09, 2.72 * scale, 0.96 * scale, 0.14, ang, wood_mat, col_furniture, bevel=0.015)
        for ix, du in enumerate((-0.85, 0.0, 0.85)):
            ax, ay = loc(du * scale, sofa_n - 0.02 * scale)
            create_box(f"RC_Lux_SofaSeat_{rid}_{ix}", ax, ay, elev + 0.28, 0.84 * scale, 0.94 * scale, 0.24, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
            bx, by = loc(du * scale, sofa_n + 0.35 * scale)
            create_box(f"RC_Lux_SofaBack_{rid}_{ix}", bx, by, elev + 0.56, 0.84 * scale, 0.24 * scale, 0.42, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
        for s in (-1, 1):
            ax, ay = loc(s * 1.34 * scale, sofa_n)
            create_box(f"RC_Lux_SofaArm_{rid}_{s}", ax, ay, elev + 0.40, 0.18 * scale, 0.96 * scale, 0.46, ang, palette["boucle"], col_furniture, bevel=0.05, smooth=True)
        chx, chy = loc(0.85 * scale, sofa_n - 0.66 * scale)
        create_box(f"RC_Lux_SofaChaise_{rid}", chx, chy, elev + 0.28, 0.84 * scale, 0.72 * scale, 0.24, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
        for idx, (du, mat_p) in enumerate(((-0.92, palette["cashmere"]), (-0.42, palette["taupe"]), (0.55, palette["taupe"]), (0.95, palette["cashmere"]))):
            plx, ply = loc(du * scale, sofa_n + 0.14 * scale)
            create_sphere(f"RC_Lux_Pillow_{rid}_{idx}", plx, ply, elev + 0.54, 0.24 * scale, mat_p, col_furniture, scale=(0.95, 0.95, 0.85))
        # 拉丝香槟金球形落地灯
        lx, ly = loc(-1.62 * scale, sofa_n + 0.12 * scale)
        create_cylinder(f"RC_Lux_LampBase_{rid}", lx, ly, elev + 0.02, 0.15, 0.03, palette["marble"], col_furniture)
        create_cylinder(f"RC_Lux_LampStem_{rid}", lx, ly, elev + 0.82, 0.012, 1.58, palette["brass"], col_furniture)
        create_sphere(f"RC_Lux_LampGlow_{rid}", lx, ly, elev + 1.66, 0.13, palette["cove_led"], col_furniture)
        return 1

    if kind == "dining":
        # 奢石六人餐桌 + 金属线性吊灯
        create_box(f"RC_Lux_DinTop_{rid}", cx, cy, elev + 0.75, 2.1 * scale, 0.98 * scale, 0.045, 0.0, palette["marble"], col_furniture, bevel=0.012)
        create_box(f"RC_Lux_DinLeg1_{rid}", cx - 0.58 * scale, cy, elev + 0.37, 0.12, 0.58 * scale, 0.72, 0.0, palette["frame"], col_furniture)
        create_box(f"RC_Lux_DinLeg2_{rid}", cx + 0.58 * scale, cy, elev + 0.37, 0.12, 0.58 * scale, 0.72, 0.0, palette["frame"], col_furniture)
        for sx in (-0.62, 0.0, 0.62):
            for sy in (-0.68, 0.68):
                create_box(f"RC_Lux_Chair_{rid}_{sx:.1f}_{sy:.1f}", cx + sx * scale, cy + sy * scale, elev + 0.44, 0.46 * scale, 0.44 * scale, 0.08, 0.0, palette["leather"], col_furniture, bevel=0.02)
                create_box(f"RC_Lux_ChairB_{rid}_{sx:.1f}_{sy:.1f}", cx + sx * scale, cy + (sy * 1.28) * scale, elev + 0.66, 0.44 * scale, 0.07, 0.38, 0.0, palette["leather"], col_furniture, bevel=0.02)
                create_cylinder(f"RC_Lux_ChairL_{rid}_{sx:.1f}_{sy:.1f}", cx + sx * scale, cy + sy * scale, elev + 0.21, 0.03, 0.42, palette["frame"], col_furniture)
        # 线性香槟金餐吊灯
        create_box(f"RC_Lux_Pendant_{rid}", cx, cy, elev + min(h - 0.7, 2.05), 1.45 * scale, 0.045, 0.035, 0.0, palette["brass"], col_furniture)
        create_box(f"RC_Lux_PendantGlow_{rid}", cx, cy, elev + min(h - 0.73, 2.02), 1.38 * scale, 0.025, 0.018, 0.0, palette["cove_led"], col_furniture)
        return 1

    if kind == "kitchen":
        # 烟熏胡桃木高柜 + 鱼肚白瀑布中岛台
        create_box(f"RC_Lux_KitCab_{rid}", cx, cy + 0.62 * scale, elev + 1.15, 2.2 * scale, 0.58, 2.3, 0.0, wood_mat, col_furniture, bevel=0.01)
        create_box(f"RC_Lux_Island_{rid}", cx, cy - 0.32 * scale, elev + 0.45, 1.85 * scale, 0.85 * scale, 0.86, 0.0, wood_mat, col_furniture, bevel=0.01)
        create_box(f"RC_Lux_IslandTop_{rid}", cx, cy - 0.32 * scale, elev + 0.90, 1.9 * scale, 0.9 * scale, 0.05, 0.0, palette["marble"], col_furniture, bevel=0.01)
        create_box(f"RC_Lux_IslandToe_{rid}", cx, cy - 0.32 * scale, elev + 0.04, 1.78 * scale, 0.78 * scale, 0.08, 0.0, palette["brass"], col_furniture)
        return 1

    if kind == "sleep":
        fw = pick_feature_wall(room)
        ux, uy, nx, ny, ang = fw["ux"], fw["uy"], fw["nx"], fw["ny"], fw["angle_z"]
        wx = fw["mx"] + nx * 0.09
        wy = fw["my"] + ny * 0.09

        def loc(u_off, n_off):
            return wx + ux * u_off + nx * n_off, wy + uy * u_off + ny * n_off

        wall_span = min(fw["length"] - 0.4, 3.25 * scale)
        # 意式软包低床 + 紧贴实墙的烟熏胡桃木格栅护墙背板 + 垂吊香槟金球形吊灯（永不挡窗）
        create_fluted_wall(f"RC_Lux_HeadWall_{rid}", wx, wy, elev + h * 0.48, wall_span, h - 0.24, wood_mat, palette["brass"], palette["cove_led"], col_furniture, angle_z=ang, groove_mat=palette["dark_groove"])
        rx, ry = loc(0.0, 1.25 * scale)
        create_box(f"RC_Lux_BedRug_{rid}", rx, ry, elev + 0.008, 2.95 * scale, 2.55 * scale, 0.015, ang, palette["rug"], col_furniture)
        hx, hy = loc(0.0, 0.15)
        create_box(f"RC_Lux_BedHead_{rid}", hx, hy, elev + 0.64, 2.18 * scale, 0.16, 1.04, ang, palette["taupe"], col_furniture, bevel=0.055, smooth=True)
        bx, by = loc(0.0, 1.15 * scale)
        create_box(f"RC_Lux_BedFrame_{rid}", bx, by, elev + 0.18, 2.02 * scale, 2.14 * scale, 0.28, ang, palette["taupe"], col_furniture, bevel=0.035, smooth=True)
        create_box(f"RC_Lux_Mattress_{rid}", bx, by, elev + 0.42, 1.88 * scale, 2.02 * scale, 0.24, ang, palette["boucle"], col_furniture, bevel=0.06, smooth=True)
        tx, ty = loc(0.0, 1.76 * scale)
        create_box(f"RC_Lux_Throw_{rid}", tx, ty, elev + 0.555, 1.94 * scale, 0.68 * scale, 0.042, ang, palette["cashmere"], col_furniture, bevel=0.02, smooth=True)
        for s in (-1, 1):
            px, py = loc(s * 0.44 * scale, 0.46 * scale)
            p_obj = create_sphere(f"RC_Lux_BedPillow_{rid}_{s}", px, py, elev + 0.61, 0.28 * scale, palette["boucle"], col_furniture, scale=(1.32, 0.58, 0.46))
            p_obj.rotation_euler = Euler((0.0, 0.0, ang), "XYZ")
            nx0, ny0 = loc(s * 1.28 * scale, 0.36 * scale)
            create_box(f"RC_Lux_Night_{rid}_{s}", nx0, ny0, elev + 0.40, 0.54 * scale, 0.44 * scale, 0.24, ang, wood_mat, col_furniture, bevel=0.015)
            create_box(f"RC_Lux_NightTop_{rid}_{s}", nx0, ny0, elev + 0.535, 0.55 * scale, 0.45 * scale, 0.025, ang, palette["marble"], col_furniture, bevel=0.008)
            cord_len = max(0.3, h - 1.26)
            create_cylinder(f"RC_Lux_Cord_{rid}_{s}", nx0, ny0, elev + 1.26 + cord_len * 0.5, 0.007, cord_len, palette["brass"], col_furniture, segments=12)
            create_sphere(f"RC_Lux_Orb_{rid}_{s}", nx0, ny0, elev + 1.18, 0.095, palette["cove_led"], col_furniture)
        return 1

    if kind == "work":
        if b["width"] >= 4.5:
            # 开放式书房休闲厅 + 西侧弧梯电梯一体化（如三层）
            st_x, st_y = b["x"] + 1.15, -(b["z"] + b["depth"] * 0.5)
            create_box(f"RC_Lux_Elev_{rid}", st_x + 0.65, st_y, elev + h * 0.5, 0.92, 0.92, h - 0.08, 0.0, palette["glass"], col_furniture)
            create_box(f"RC_Lux_ElevFrame_{rid}", st_x + 0.65, st_y - 0.46, elev + h * 0.5, 0.94, 0.045, h - 0.08, 0.0, palette["frame"], col_furniture)
            for i in range(13):
                a = -0.45 + i * 0.25
                r = 0.72
                create_box(f"RC_Lux_Step_{rid}_{i}", st_x - 0.12 + math.cos(a) * r, st_y + math.sin(a) * r, elev + 0.14 + i * (h / 14.0), 0.72, 0.26, 0.05, a, wood_mat, col_furniture, bevel=0.008)
            ex, ey = b["x"] + b["width"] - 1.45, -(b["z"] + b["depth"] * 0.52)
            create_box(f"RC_Lux_Desk_{rid}", ex, ey + 0.55, elev + 0.74, 1.75, 0.72, 0.05, 0.0, wood_mat, col_furniture, bevel=0.012)
            create_box(f"RC_Lux_DeskL_{rid}", ex - 0.68, ey + 0.55, elev + 0.36, 0.06, 0.62, 0.72, 0.0, palette["frame"], col_furniture)
            create_box(f"RC_Lux_DeskR_{rid}", ex + 0.68, ey + 0.55, elev + 0.36, 0.06, 0.62, 0.72, 0.0, palette["frame"], col_furniture)
            create_box(f"RC_Lux_LoungeSofa_{rid}", ex + 0.15, ey - 0.62, elev + 0.34, 1.65, 0.78, 0.34, 0.0, palette["boucle"], col_furniture, bevel=0.05, smooth=True)
            return 1
        create_box(f"RC_Lux_Desk_{rid}", cx, cy, elev + 0.74, 1.85 * scale, 0.78 * scale, 0.055, 0.0, wood_mat, col_furniture, bevel=0.012)
        create_box(f"RC_Lux_DeskL_{rid}", cx - 0.72 * scale, cy, elev + 0.36, 0.07, 0.68 * scale, 0.72, 0.0, palette["frame"], col_furniture)
        create_box(f"RC_Lux_DeskR_{rid}", cx + 0.72 * scale, cy, elev + 0.36, 0.07, 0.68 * scale, 0.72, 0.0, palette["frame"], col_furniture)
        create_box(f"RC_Lux_BookWall_{rid}", cx, cy + 0.85 * scale, elev + 1.15, 2.2 * scale, 0.36, 2.3, 0.0, wood_mat, col_furniture)
        return 1

    if kind == "bath":
        create_box(f"RC_Lux_Vanity_{rid}", cx - 0.35 * scale, cy + 0.55 * scale, elev + 0.72, 1.2 * scale, 0.52, 0.26, 0.0, palette["marble"], col_furniture, bevel=0.01)
        create_cylinder(f"RC_Lux_Mirror_{rid}", cx - 0.35 * scale, cy + 0.78 * scale, elev + 1.42, 0.36 * scale, 0.02, palette["brass"], col_furniture)
        create_cylinder(f"RC_Lux_Tub_{rid}", cx + 0.35 * scale, cy - 0.42 * scale, elev + 0.29, 0.46 * scale, 0.56, palette["trim"], col_furniture)
        return 1

    if kind == "stair":
        st_x = b["x"] + 1.15 if b["width"] >= 3.8 else cx
        st_y = -(b["z"] + min(b["depth"] * 0.5, 1.65)) if b["width"] >= 3.8 else cy
        create_box(f"RC_Lux_Elev_{rid}", st_x + 0.62 * scale, st_y, elev + h * 0.5, 0.92 * scale, 0.92 * scale, h - 0.08, 0.0, palette["glass"], col_furniture)
        create_box(f"RC_Lux_ElevFrame_{rid}", st_x + 0.62 * scale, st_y - 0.46 * scale, elev + h * 0.5, 0.94 * scale, 0.05, h - 0.08, 0.0, palette["frame"], col_furniture)
        for i in range(12):
            a = -0.35 + i * 0.26
            r = 0.65 * scale
            create_box(f"RC_Lux_Step_{rid}_{i}", st_x - 0.22 * scale + math.cos(a) * r, st_y + math.sin(a) * r, elev + 0.14 + i * (h / 13.0), 0.72 * scale, 0.28 * scale, 0.055, a, wood_mat, col_furniture, bevel=0.008)
        if b["width"] >= 4.2:
            # 家庭厅廊水吧台
            create_box(f"RC_Lux_HallBar_{rid}", b["x"] + b["width"] - 0.95, -(b["z"] + b["depth"] - 0.45), elev + 0.46, 1.35, 0.48, 0.88, 0.0, wood_mat, col_furniture, bevel=0.01)
            create_box(f"RC_Lux_HallBarTop_{rid}", b["x"] + b["width"] - 0.95, -(b["z"] + b["depth"] - 0.45), elev + 0.92, 1.38, 0.50, 0.04, 0.0, palette["marble"], col_furniture, bevel=0.008)
        return 1

    if kind in ("courtyard", "terrace"):
        create_cylinder(f"RC_Lux_PatioTbl_{rid}", cx, cy, elev + 0.68, 0.58 * scale, 0.045, palette["marble"], col_furniture)
        create_cylinder(f"RC_Lux_PatioLeg_{rid}", cx, cy, elev + 0.34, 0.08, 0.66, palette["frame"], col_furniture)
        for a in (0.0, 2.1, 4.2):
            create_box(f"RC_Lux_PatioCh_{rid}_{a:.1f}", cx + math.cos(a) * 0.92 * scale, cy + math.sin(a) * 0.92 * scale, elev + 0.42, 0.52 * scale, 0.52 * scale, 0.44, a, palette["taupe"], col_furniture, bevel=0.05)
        # 景树（石质花盆 + 树干 + 橄榄绿有机球状树冠）
        tx, ty = cx - 1.15 * scale, cy + 0.55 * scale
        create_cylinder(f"RC_Lux_Pot_{rid}", tx, ty, elev + 0.24, 0.28 * scale, 0.46, palette["slab"], col_furniture)
        create_cylinder(f"RC_Lux_Trunk_{rid}", tx, ty, elev + 0.92, 0.048, 1.32, wood_mat, col_furniture)
        create_sphere(f"RC_Lux_Canopy1_{rid}", tx, ty, elev + 1.72, 0.52 * scale, palette["foliage"], col_furniture, scale=(1.15, 1.05, 0.88))
        create_sphere(f"RC_Lux_Canopy2_{rid}", tx + 0.26 * scale, ty - 0.14 * scale, elev + 1.56, 0.36 * scale, palette["foliage"], col_furniture, scale=(1.05, 1.0, 0.85))
        create_sphere(f"RC_Lux_Canopy3_{rid}", tx - 0.24 * scale, ty + 0.16 * scale, elev + 1.88, 0.34 * scale, palette["foliage"], col_furniture, scale=(1.0, 1.05, 0.82))
        return 1

    return 0


def build_procedural_item_bl(item, world_loc, euler, scale, wood_mat, palette, col_furniture):
    """为无外部 GLB 的独立家具项生成意式轻奢程序化实体模型，绑定在可变换锚点下。"""
    sw, sh, sd = [float(v) for v in (item.get("size") or [0.9, 0.8, 0.9])]
    iid = item["id"]
    label = f"{item.get('name') or iid}".lower()
    anchor = bpy.data.objects.new(f"RC_Item_{iid}", None)
    anchor.location = world_loc
    anchor.rotation_euler = euler
    anchor.scale = scale
    anchor["rc_item_id"] = iid
    anchor["rc_item_name"] = item.get("name", iid)
    anchor["rc_room_id"] = item["room"]
    anchor["rc_source"] = item.get("source", "procedural")
    link_obj(anchor, col_furniture)

    part_idx = 0

    def pbox(lx, ly, lz, dx, dy, dz, mat, bevel=0.01, smooth=False):
        nonlocal part_idx
        part_idx += 1
        obj = create_box(f"RC_Part_{iid}_{part_idx}", lx, ly, lz, dx, dy, dz, 0.0, mat, col_furniture, bevel=bevel, smooth=smooth)
        obj.parent = anchor
        return obj

    def pcyl(lx, ly, lz, r, h_c, mat, segs=24):
        nonlocal part_idx
        part_idx += 1
        obj = create_cylinder(f"RC_Part_{iid}_{part_idx}", lx, ly, lz, r, h_c, mat, col_furniture, segments=segs)
        obj.parent = anchor
        return obj

    def psph(lx, ly, lz, r, mat, sc=(1.0, 1.0, 1.0)):
        nonlocal part_idx
        part_idx += 1
        obj = create_sphere(f"RC_Part_{iid}_{part_idx}", lx, ly, lz, r, mat, col_furniture, scale=sc)
        obj.parent = anchor
        return obj

    if item.get("_parts"):
        anchor.scale = (1, 1, 1)
        anchor["rc_open"] = 0.0
        anchor.id_properties_ui("rc_open").update(min=0.0, max=1.0)
        pivots = {}
        for part in item["_parts"]:
            key = part["move"]
            x, y, z = part["center"]
            u, v, w = part["size"]
            obj = pbox(x, -z, y, u, w, v, palette["brass"] if part["hardware"] else wood_mat, bevel=0.001)
            obj.name = f"RC_{iid}_{part['name']}"
            if key == "fixed":
                continue
            if key not in pivots:
                pivot = bpy.data.objects.new(f"RC_{iid}_{key}", None)
                link_obj(pivot, col_furniture)
                pivot.parent = anchor
                if key == "drawer":
                    driver = pivot.driver_add("location", 1).driver
                    ratio = -item["cabinet"]["travel"]/1000
                else:
                    pivot.location = (part["pivot"], -sd*scale[2]/2, 0)
                    driver = pivot.driver_add("rotation_euler", 2).driver
                    ratio = -math.pi/2 if key == "left" else math.pi/2
                var = driver.variables.new()
                var.name = "amount"
                var.targets[0].id = anchor
                var.targets[0].data_path = '["rc_open"]'
                driver.expression = f"amount*{ratio}"
                pivots[key] = pivot
            obj.parent = pivots[key]
            obj.location -= pivots[key].location
        return

    # 注：Three.js 局部 (x, y, z) 映射到 Blender 局部 (x, -z, y)
    if item.get("_model"):
        shared = {"wood": wood_mat, "fabric": palette["boucle"], "accent": palette["leather"], "rug": palette["rug"], "marble": palette["marble"],
                  "metal": palette["brass"], "dark": palette["frame"], "glass": palette["glass"], "glow": palette["cove_led"], "taupe": palette["taupe"]}
        for part in item["_model"]:
            w, h, d = part["size"]
            x, y, z = part["center"]
            mat = shared.get(part["material"]) or palette[f"model_{part['material']}"]
            if part["shape"] == "box":
                pbox(x, -z, y, w, d, h, mat, bevel=part["round"], smooth=part["round"] > 0.03)
            elif part["shape"] == "sphere":
                psph(x, -z, y, 0.5, mat, (w, d, h))
            else:
                axis = part["axis"]
                length = w if axis == "x" else d if axis == "z" else h
                obj = pcyl(x, -z, y, (d if axis == "x" else w) * 0.5, length, mat)
                if axis == "x":
                    obj.rotation_euler = Euler((0.0, math.pi * 0.5, 0.0), "XYZ")
                elif axis == "z":
                    obj.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), "XYZ")
        return anchor
    if any(k in label for k in ("nightstand", "床头柜")):
        pbox(0, 0, (sh - 0.14) * 0.5 + 0.10, sw, sd, max(0.1, sh - 0.14), wood_mat, bevel=0.01)
        pbox(0, 0, sh - 0.02, sw * 1.02, sd * 1.02, 0.035, palette["marble"], bevel=0.008)
        pbox(0, -sd * 0.5 - 0.012, sh * 0.62, 0.08, 0.02, 0.018, palette["brass"], bevel=0.0)
    elif any(k in label for k in ("sofa", "沙发")):
        pbox(0, 0, 0.06, sw, sd * 0.94, 0.12, wood_mat, bevel=0.012)
        pbox(0, -0.02, 0.25, sw * 0.96, sd * 0.88, 0.26, palette["boucle"], bevel=0.055, smooth=True)
        pbox(0, sd * 0.34, 0.56, sw * 0.96, sd * 0.24, 0.44, palette["boucle"], bevel=0.055, smooth=True)
        pbox(-sw * 0.5 + 0.08, 0, 0.34, 0.16, sd * 0.92, 0.44, palette["boucle"], bevel=0.045, smooth=True)
        pbox(sw * 0.5 - 0.08, 0, 0.34, 0.16, sd * 0.92, 0.44, palette["boucle"], bevel=0.045, smooth=True)
        psph(-sw * 0.26, sd * 0.15, 0.52, 0.18, palette["cashmere"], (1.0, 0.55, 0.9))
        psph(sw * 0.26, sd * 0.15, 0.52, 0.18, palette["taupe"], (1.0, 0.55, 0.9))
    elif any(k in label for k in ("bed", "床")):
        pbox(0, 0, 0.14, sw, sd, 0.28, palette["taupe"], bevel=0.03, smooth=True)
        pbox(0, sd * 0.5 - 0.07, sh * 0.5, sw * 1.04, 0.14, sh, palette["taupe"], bevel=0.04, smooth=True)
        pbox(0, -0.02, 0.40, sw * 0.92, sd * 0.92, 0.24, palette["boucle"], bevel=0.055, smooth=True)
        pbox(0, -sd * 0.28, 0.54, sw * 0.94, sd * 0.32, 0.05, palette["cashmere"], bevel=0.015, smooth=True)
        psph(-sw * 0.22, sd * 0.28, 0.58, 0.24, palette["boucle"], (1.25, 0.65, 0.45))
        psph(sw * 0.22, sd * 0.28, 0.58, 0.24, palette["boucle"], (1.25, 0.65, 0.45))
    elif any(k in label for k in ("coffee", "茶几")):
        r1 = min(sw, sd) * 0.42
        pcyl(-r1 * 0.28, 0, sh - 0.02, r1, 0.045, palette["marble"])
        pcyl(-r1 * 0.28, 0, (sh - 0.04) * 0.5, r1 * 0.45, max(0.05, sh - 0.04), palette["frame"])
        pcyl(r1 * 0.55, -r1 * 0.28, sh * 0.76, r1 * 0.72, 0.04, wood_mat)
        pcyl(r1 * 0.55, -r1 * 0.28, sh * 0.37, r1 * 0.34, max(0.05, sh * 0.74), palette["brass"])
    elif any(k in label for k in ("dining", "餐桌")):
        pbox(0, 0, sh - 0.025, sw, sd, 0.05, palette["marble"], bevel=0.015)
        pbox(-sw * 0.3, 0, (sh - 0.05) * 0.5, 0.10, sd * 0.56, max(0.1, sh - 0.05), palette["frame"])
        pbox(sw * 0.3, 0, (sh - 0.05) * 0.5, 0.10, sd * 0.56, max(0.1, sh - 0.05), palette["frame"])
        for sx in (-sw * 0.3, 0.0, sw * 0.3):
            for sy in (-sd * 0.68, sd * 0.68):
                pbox(sx, sy, 0.44, 0.42, 0.40, 0.07, palette["leather"], bevel=0.02)
                pbox(sx, sy * 1.24, 0.65, 0.40, 0.07, 0.36, palette["leather"], bevel=0.02)
                pcyl(sx, sy, 0.21, 0.025, 0.42, palette["frame"], segs=12)
    elif any(k in label for k in ("lamp", "灯")):
        pcyl(0, 0, 0.018, min(sw, sd) * 0.45, 0.035, palette["marble"])
        pcyl(0, 0, (sh - 0.22) * 0.5 + 0.03, 0.014, max(0.2, sh - 0.22), palette["brass"], segs=14)
        psph(0, 0, sh - 0.11, 0.13, palette["cove_led"])
    elif any(k in label for k in ("plant", "tree", "橄榄", "绿植", "盆栽")):
        r = min(sw, sd) * 0.32
        pcyl(0, 0, 0.21, r, 0.42, palette["slab"])
        pcyl(0, 0, sh * 0.35 + 0.15, 0.045, max(0.3, sh * 0.65), wood_mat, segs=14)
        psph(0, 0, sh * 0.78, r * 1.45, palette["foliage"], (1.1, 1.05, 0.9))
        psph(r * 0.55, r * 0.25, sh * 0.68, r * 1.0, palette["foliage"], (1.0, 1.0, 0.85))
    elif any(k in label for k in ("island", "中岛", "岛台")):
        pbox(0, 0, (sh - 0.13) * 0.5 + 0.08, sw * 0.96, sd * 0.96, max(0.1, sh - 0.13), wood_mat, bevel=0.01)
        pbox(0, 0, sh - 0.028, sw, sd, 0.055, palette["marble"], bevel=0.01)
        pbox(0, 0, 0.04, sw * 0.90, sd * 0.90, 0.08, palette["brass"], bevel=0.0)
    elif any(k in label for k in ("vanity", "台盆", "洗手")):
        pbox(0, 0, sh * 0.66, sw * 0.95, sd * 0.92, sh * 0.36, wood_mat, bevel=0.01)
        pbox(0, 0, sh * 0.90, sw, sd, 0.08, palette["marble"], bevel=0.01)
        pcyl(0, sd * 0.44, sh + 0.56, min(sw, 0.72) * 0.36, 0.025, palette["brass"])
    elif any(k in label for k in ("tub", "浴缸")):
        r = min(sw, sd) * 0.48
        tub = pcyl(0, 0, sh * 0.5, r, sh, palette["trim"], segs=32)
        tub.scale = (sw / (2 * r), sd / (2 * r), 1.0)
        pcyl(sw * 0.44, sd * 0.25, (sh + 0.28) * 0.5, 0.02, sh + 0.28, palette["brass"], segs=12)
    elif any(k in label for k in ("tv", "电视")):
        pbox(0, 0, sh * 0.42, sw, sd, sh * 0.62, wood_mat, bevel=0.012)
        pbox(0, 0, sh * 0.75, sw * 1.01, sd * 1.02, 0.035, palette["marble"], bevel=0.008)
        pbox(0, sd * 0.25, sh + 0.65, sw * 0.65, 0.04, 0.82, palette["frame"], bevel=0.006)
    elif any(k in label for k in ("desk", "书桌")):
        pbox(0, 0, sh - 0.028, sw, sd, 0.055, wood_mat, bevel=0.012)
        pbox(-sw * 0.42, 0, (sh - 0.05) * 0.5, 0.06, sd * 0.85, max(0.1, sh - 0.05), palette["frame"])
        pbox(sw * 0.42, 0, (sh - 0.05) * 0.5, 0.06, sd * 0.85, max(0.1, sh - 0.05), palette["frame"])
    elif any(k in label for k in ("wardrobe", "衣柜", "高柜", "书柜")) or (any(k in label for k in ("cabinet", "柜")) and sh > 1.2):
        pbox(0, 0, sh * 0.5, sw, sd, sh, wood_mat, bevel=0.01)
        pbox(-0.05, -sd * 0.5 - 0.01, sh * 0.5, 0.025, 0.02, sh * 0.45, palette["brass"], bevel=0.0)
        pbox(0.05, -sd * 0.5 - 0.01, sh * 0.5, 0.025, 0.02, sh * 0.45, palette["brass"], bevel=0.0)
    elif any(k in label for k in ("nightstand", "cabinet", "边柜", "床头柜", "水吧", "柜")):
        pbox(0, 0, (sh - 0.14) * 0.5 + 0.10, sw, sd, max(0.1, sh - 0.14), wood_mat, bevel=0.01)
        pbox(0, 0, sh - 0.02, sw * 1.02, sd * 1.02, 0.035, palette["marble"], bevel=0.008)
        pbox(0, -sd * 0.5 - 0.012, sh * 0.62, 0.08, 0.02, 0.018, palette["brass"], bevel=0.0)
    else:
        pbox(0, 0, sh * 0.5, sw, sd, sh, wood_mat, bevel=0.01)
    return anchor


def build_items(project, assets_dir, mats, palette, col_furniture):
    rooms_by_id = {r["id"]: r for r in project.get("rooms", [])}
    rooms_with_items = set()
    imported = 0
    slots = 0
    for item in project.get("items", []):
        room = rooms_by_id.get(item["room"])
        if room is None:
            continue
        rooms_with_items.add(room["id"])
        b = room_bounds(room)
        elev = float(room.get("elevation", 0.0))
        px, py, pz = [float(v) for v in item["position"]]
        world_loc = rc_to_bl(b["x"] + px, elev + py, b["z"] + pz)
        rot = item.get("rotation") or [0.0, 0.0, 0.0]
        euler = Euler((float(rot[0]), -float(rot[2]), float(rot[1])), "XYZ")
        scale = tuple(float(v) for v in (item.get("scale") or [1.0, 1.0, 1.0]))

        asset = item.get("asset")
        asset_path = os.path.join(assets_dir, asset) if asset else None
        if asset_path and os.path.isfile(asset_path) and (not item.get("_parts") or item.get("_cabAsset")):
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=asset_path)
            added = [o for o in bpy.data.objects if o not in before]
            anchor = bpy.data.objects.new(f"RC_Item_{item['id']}", None)
            anchor.location = world_loc
            anchor.rotation_euler = euler
            anchor.scale = scale
            anchor["rc_item_id"] = item["id"]
            anchor["rc_room_id"] = item["room"]
            if item.get("source"):
                anchor["rc_source"] = item["source"]
            link_obj(anchor, col_furniture)
            for obj in added:
                link_obj(obj, col_furniture)
                if obj.parent is None:
                    obj.parent = anchor
            imported += 1
        else:
            wood_mat = mats.get(room["finishes"].get("wood")) or palette["walnut"]
            styled = dict(palette)
            style = room.get("_style", {})
            for key, color in [("boucle", "fabric"), ("cashmere", "accent"), ("brass", "trim")]:
                if color in style:
                    styled[key] = palette[key].copy()
                    for node in styled[key].node_tree.nodes:
                        if node.type == "BSDF_PRINCIPLED":
                            set_bsdf_input(node, "Base Color", hex_to_rgba(style[color]))
            build_procedural_item_bl(item, world_loc, euler, scale, wood_mat, styled, col_furniture)
            slots += 1

    # 未配置外部 GLB 占位盒的房间，自动布置意式轻奢家具组合
    layout_cfg = (project.get("render") or {}).get("layout") or {}
    furnished = 0
    for room in project.get("rooms", []):
        furnished += furnish_luxury_room(room, mats, palette, col_furniture, layout_cfg)

    return imported, slots, furnished


def setup_world_and_lights(project, col_lights, assets_dir=""):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("RC_World")
    scene.world = world
    if bpy.app.version < (5, 0, 0) and hasattr(world, "use_nodes"):
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    render_cfg = project.get("render") or {}
    hdri_file = render_cfg.get("hdri") or ""
    hdri_path = os.path.join(assets_dir, hdri_file) if (assets_dir and hdri_file) else ""
    if hdri_path and os.path.isfile(hdri_path):
        bg.inputs["Strength"].default_value = float(render_cfg.get("hdriStrength", 1.0))
        env = nt.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(hdri_path, check_existing=True)
        nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Strength"].default_value = 0.72
        sky = nt.nodes.new("ShaderNodeTexSky")
        for st in ("NISHITA", "PREETHAM"):
            try:
                sky.sky_type = st
                break
            except Exception:
                pass
        if hasattr(sky, "sun_elevation"):
            sky.sun_elevation = math.radians(24.0)
        if hasattr(sky, "sun_rotation"):
            sky.sun_rotation = math.radians(42.0)
        nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # 黄金时刻暖色低角度日光，拉出高级建筑光影层次
    sun_data = bpy.data.lights.new(name="RC_Sun", type="SUN")
    sun_data.energy = 3.8
    sun_data.color = (1.0, 0.93, 0.84)
    sun_data.angle = math.radians(1.2)
    sun_obj = bpy.data.objects.new(name="RC_Sun", object_data=sun_data)
    sun_obj.rotation_euler = Euler((math.radians(64.0), 0.0, math.radians(-38.0)), "XYZ")
    link_obj(sun_obj, col_lights)

    for room in project.get("rooms", []):
        if room.get("kind") in ("courtyard", "terrace"):
            continue
        cx, cz = room_centroid_rc(room)
        b = room_bounds(room)
        h = float(room["height"])
        elev = float(room.get("elevation", 0.0))
        area_data = bpy.data.lights.new(name=f"RC_Light_{room['id']}", type="AREA")
        area_data.shape = "RECTANGLE"
        area_data.size = min(1.8, b["width"] * 0.42)
        area_data.size_y = min(1.8, b["depth"] * 0.42)
        area_data.energy = 85.0
        color = {"warm2700": (1.0, .65, .35), "cool4000": (1.0, .86, .7)}.get(project.get("lighting"), (1.0, .91, .78))
        area_data.color = color
        for i, lamp in enumerate(room.get("_lights", [])):
            if lamp["kind"] == "sun":
                continue
            strip = lamp["kind"] == "cove"
            data = bpy.data.lights.new(f"RC_{lamp['kind']}_{room['id']}_{i}", "AREA" if strip else "POINT")
            if strip:
                data.shape = "RECTANGLE"
                data.size = lamp["length"]
                data.size_y = .035
            else:
                data.shadow_soft_size = .065
            data.color = color
            data.energy = 9.0 if strip else 5.0
            source = bpy.data.objects.new(data.name, data)
            x, y, z = lamp["at"]
            source.location = rc_to_bl(b["x"]+x, elev+y-.03, b["z"]+z)
            link_obj(source, col_lights)
        area_obj = bpy.data.objects.new(name=f"RC_Light_{room['id']}", object_data=area_data)
        area_obj.location = rc_to_bl(cx, elev + h - 0.1, cz)
        link_obj(area_obj, col_lights)


def setup_cameras(project, col_cameras):
    scene = bpy.context.scene
    cams = list(project.get("cameras", []))
    if not cams:
        for room in project.get("rooms", []):
            b = room_bounds(room)
            h = float(room["height"])
            elev = float(room.get("elevation", 0.0))
            cams.append({
                "id": f"auto_{room['id']}",
                "name": f"{room['name']}默认机位",
                "position": [b["x"] + b["width"] * 0.5, elev + min(1.5, h * 0.52), b["max_z"] - min(0.45, b["depth"] * 0.15)],
                "target": [b["x"] + b["width"] * 0.5, elev + min(1.15, h * 0.42), b["z"] + b["depth"] * 0.3],
                "fov": 52,
            })

    first_cam = None
    for cam in cams:
        cam_data = bpy.data.cameras.new(name=f"RC_Cam_{cam['id']}")
        cam_data.lens_unit = "FOV"
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(float(cam.get("fov", 50.0)))
        cam_data.clip_start = 0.05
        cam_data.clip_end = 200.0
        cam_obj = bpy.data.objects.new(name=f"RC_Cam_{cam['id']}", object_data=cam_data)
        pos = rc_to_bl(*[float(v) for v in cam["position"]])
        tgt = rc_to_bl(*[float(v) for v in cam["target"]])
        cam_obj.location = pos
        cam_obj.rotation_euler = (tgt - pos).to_track_quat("-Z", "Y").to_euler()
        cam_obj["rc_camera_id"] = cam["id"]
        cam_obj["rc_camera_name"] = cam.get("name", cam["id"])
        link_obj(cam_obj, col_cameras)
        if first_cam is None:
            first_cam = cam_obj

    if first_cam is not None:
        scene.camera = first_cam
    return len(cams)


def configure_render(project):
    scene = bpy.context.scene
    cfg = project.get("render") or {}
    want_engine = cfg.get("engine", "cycles")
    available_engines = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}

    # AgX 电影级色调映射，避免高光死白并强化材质纵深感
    try:
        scene.view_settings.view_transform = "AgX"
        for look in ("AgX - Medium High Contrast", "AgX - Base Contrast", "None"):
            try:
                scene.view_settings.look = look
                break
            except Exception:
                pass
        scene.view_settings.exposure = 0.15
    except Exception:
        pass

    if want_engine == "eevee":
        for candidate in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
            if candidate in available_engines:
                scene.render.engine = candidate
                break
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = int(cfg.get("samples", 128))
        scene.cycles.use_denoising = bool(cfg.get("denoise", True))
        if sys.platform == "darwin":
            try:
                prefs = bpy.context.preferences.addons["cycles"].preferences
                prefs.compute_device_type = "METAL"
                prefs.get_devices()
                has_gpu = False
                for dev in prefs.devices:
                    if dev.type == "METAL":
                        dev.use = True
                        has_gpu = True
                if has_gpu:
                    scene.cycles.device = "GPU"
            except Exception:
                pass

    res = cfg.get("resolution") or [1920, 1080]
    scene.render.resolution_x = int(res[0])
    scene.render.resolution_y = int(res[1])
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"


def build_from_project(project_path: str, output_blend: str, export_glb: str = None):
    project_abs = os.path.abspath(project_path)
    with open(project_abs, "r", encoding="utf-8") as f:
        project = json.load(f)
    assets_dir = os.path.join(os.path.dirname(project_abs), "assets")

    clear_scene()
    col_arch = ensure_collection("RC_Architecture")
    col_openings = ensure_collection("RC_Openings")
    col_furniture = ensure_collection("RC_Furniture")
    col_lights = ensure_collection("RC_Lights")
    col_cameras = ensure_collection("RC_Cameras")

    mats, palette = build_materials(project, assets_dir)
    fmats = facade_materials(project)
    col_facade = ensure_collection("RC_Facade", col_arch)
    total_walls = 0
    total_openings = 0
    for room in project.get("rooms", []):
        room["_wallThicknessMm"] = project.get("wallThicknessMm", 180)
        if fmats:
            room["_rail"] = fmats["rail"]
        wc, oc = build_room_geometry(room, mats, palette, col_arch, col_openings)
        build_facade(room, fmats, col_facade)
        total_walls += wc
        total_openings += oc

    for cw in project.get("walls", []):
        ax, az = float(cw["a"][0]), float(cw["a"][1])
        bx, bz = float(cw["b"][0]), float(cw["b"][1])
        length = math.hypot(bx - ax, bz - az)
        if length <= 0.0001:
            continue
        wh = float(cw.get("height", 2.8))
        wt = float(cw.get("thickness", 0.12))
        welev = float(cw.get("elevation", 0.0))
        wlv = int(cw.get("level", 1))
        # 门头墙悬在半空，下沿不加踢脚线。
        hanging = all(abs(welev - float(r.get("elevation", 0.0))) > 0.05 for r in project["rooms"] if int(r.get("level", 1)) == wlv)
        lv_tag = f"B{abs(wlv)}" if wlv < 0 else f"{wlv}F"
        col_lv = ensure_collection(f"RC_Level_{lv_tag}", col_arch)
        ux, uz = (bx - ax) / length, (bz - az) / length
        angle_z = math.atan2(-(bz - az), bx - ax)
        wmat_id = cw.get("material")
        is_glass = wmat_id == "glass"
        eff_t = 0.025 if is_glass else wt
        wmat = palette["glass"] if is_glass else (mats.get(wmat_id) or palette["trim"])

        def cw_box(tag, u0, u1, z0, z1, th, mat_use, target_col=col_lv, shift=0.0):
            sw, sh = u1 - u0, z1 - z0
            if sw <= 1e-4 or sh <= 1e-4:
                return
            um = (u0 + u1) * 0.5
            px, pz = ax + ux * um - uz * shift, az + uz * um + ux * shift
            return create_box(f"RC_CustomWall_{cw['id']}_{tag}", px, -pz, welev + z0 + sh * 0.5, sw, th, sh, angle_z, mat_use, target_col)
        if not cw.get("openings") and cw.get("name", "").startswith("铁艺栏杆"):
            cw_box("base", 0, length, 0, .06, wt, wmat)
            count = max(1, math.ceil(length / .12))
            for i in range(count):
                u = (i + .5) * length / count
                cw_box(f"bar{i}", u - .01, u + .01, .06, wh - .04, .02, palette["frame"])
            cw_box("rail", 0, length, wh - .04, wh, .05, palette["frame"])
            continue


        cw_ops = sorted(cw.get("openings", []), key=lambda x: float(x.get("offset", 0.0)))
        cursor = 0.0
        for oi, op in enumerate(cw_ops):
            s = max(cursor, min(length, float(op.get("offset", 0.0))))
            e = max(s, min(length, float(op.get("offset", 0.0)) + float(op.get("width", 0.9))))
            if s > cursor + 1e-4:
                cw_box(f"seg{oi}", cursor, s, 0.0, wh, eff_t, wmat)
                if not is_glass:
                    hanging or cw_box(f"base{oi}", cursor, s, 0.0, 0.06, wt + 0.012, palette["brass"])
            sill = float(op.get("sill", 0.85 if op.get("kind") == "window" else 0.0))
            top = min(wh, sill + float(op.get("height", 2.2)))
            if sill > 1e-4:
                cw_box(f"sill{oi}", s, e, 0.0, sill, eff_t, wmat)
                if not is_glass:
                    hanging or cw_box(f"sbase{oi}", s, e, 0.0, 0.06, wt + 0.012, palette["brass"])
            if top < wh - 1e-4:
                cw_box(f"lintel{oi}", s, e, top, wh, eff_t, wmat)
            ft = max(0.04, eff_t * 1.12)
            bar = min(0.036, (e - s) * 0.12, (top - sill) * 0.12)
            arch = arch_parts(s, e, top, bar) if op.get("top") == "arch" and op.get("kind") != "archway" else None
            if arch:
                for ai, p in enumerate(arch[1]):
                    bend_box(cw_box(f"archfill{oi}_{ai}", *p[:4], eff_t, wmat), *p)
                for ai, p in enumerate(arch[2]):
                    bend_box(cw_box(f"archframe{oi}_{ai}", *p[:4], ft, palette["frame"], col_openings), *p)
            side = arch[0] if arch else top - bar
            if op.get("kind") == "window":
                cw_box(f"wf_b{oi}", s, e, sill, sill + bar, ft, palette["frame"], col_openings)
                if not arch:
                    cw_box(f"wf_t{oi}", s, e, top - bar, top, ft, palette["frame"], col_openings)
                cw_box(f"wf_l{oi}", s, s + bar, sill + bar, side, ft, palette["frame"], col_openings)
                cw_box(f"wf_r{oi}", e - bar, e, sill + bar, side, ft, palette["frame"], col_openings)
                cw_box(f"wg{oi}", s + bar, e - bar, sill + bar, top - bar, 0.014, palette["frosted" if op.get("glass") == "frosted" else "glass"], col_openings)
            elif op.get("kind") == "door" and op.get("leaf") == "hidden":
                cw_box(f"leaf{oi}_0", s + 0.003, e - 0.003, sill + 0.003, top - 0.003, eff_t, wmat, col_openings)
            elif op.get("kind") == "door":
                cw_box(f"df_l{oi}", s, s + bar, sill, side if arch else top, ft, palette["frame"], col_openings)
                cw_box(f"df_r{oi}", e - bar, e, sill, side if arch else top, ft, palette["frame"], col_openings)
                if not arch:
                    cw_box(f"df_t{oi}", s + bar, e - bar, top - bar, top, ft, palette["frame"], col_openings)
                for li, (key, a, b, y0, y1, th, shift) in enumerate(door_leaves(op, s + bar, e - bar, sill, top - bar)):
                    cw_box(f"leaf{oi}_{li}", a, b, y0, y1, th, palette[key], col_openings, shift)
            total_openings += 1
            cursor = e
        # 1.3 m 以内的玻璃墙按护栏处理，顶部加古铜扶手，与浏览器一致。
        if is_glass and wh <= 1.3:
            cw_box("handrail", 0.0, length, wh, wh + 0.045, max(0.05, wt + 0.02), palette["brass"], col_openings)
        if cursor < length - 1e-4:
            cw_box("tail", cursor, length, 0.0, wh, eff_t, wmat)
            if not is_glass:
                hanging or cw_box("base_tail", cursor, length, 0.0, 0.06, wt + 0.012, palette["brass"])
        total_walls += 1

    imported_items, slot_items, furnished_rooms = build_items(project, assets_dir, mats, palette, col_furniture)
    build_stair_core(project.get("_stair"), mats, palette, project, col_furniture)
    for room in project.get("rooms", []):
        build_mesh_parts([(f"RC_FloatingCeiling_{room['id']}", part) for part in room.get("_ceiling") or []], palette["walnut"], palette, col_furniture)
    setup_world_and_lights(project, col_lights, assets_dir)
    cam_count = setup_cameras(project, col_cameras)
    configure_render(project)

    os.makedirs(os.path.dirname(os.path.abspath(output_blend)), exist_ok=True)
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(output_blend))

    glb_written = None
    if export_glb:
        os.makedirs(os.path.dirname(os.path.abspath(export_glb)), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=os.path.abspath(export_glb),
            export_format="GLB",
            export_yup=True,
            export_apply=True,
        )
        glb_written = os.path.abspath(export_glb)

    summary = {
        "blenderVersion": bpy.app.version_string,
        "rooms": len(project.get("rooms", [])),
        "walls": total_walls,
        "openings": total_openings,
        "importedItems": imported_items,
        "slotItems": slot_items,
        "furnishedRooms": furnished_rooms,
        "cameras": cam_count,
        "blendPath": os.path.abspath(output_blend),
        "glbPath": glb_written,
    }
    print("RC_BUILD_RESULT:" + json.dumps(summary, ensure_ascii=False))
    return summary


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Italian Quiet Luxury Blender scene from Villa Canvas project.json")
    parser.add_argument("--project", required=True, help="Path to project.json")
    parser.add_argument("--output", required=True, help="Output .blend path")
    parser.add_argument("--export-glb", default=None, help="Optional preview .glb export path")
    args = parser.parse_args(argv)
    build_from_project(args.project, args.output, args.export_glb)


if __name__ == "__main__":
    main()
