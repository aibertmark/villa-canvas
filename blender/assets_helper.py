"""
Villa Canvas Blender 资产标准化与素材库助手（兼容 Blender 5.2+）。

既可在 Blender MCP (`execute_blender_code`) 中直接 import 调用：
    import sys; sys.path.append('/path/to/villa-canvas/blender')
    import assets_helper as ah
    ah.check_blenderkit()
    ah.normalize_object('MySofa', target_width=2.2)
    ah.export_object_glb('MySofa', 'private/assets/my_sofa.glb')

也可通过无头 CLI 从现有 .blend 导出家具集合 GLB：
    Blender -b private/scene.blend --python blender/assets_helper.py -- \
      --export-collection RC_Furniture --output private/assets/furniture_sync.glb
"""

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request
import bpy
from mathutils import Vector

USER_AGENT = "RoomCanvas-BlenderHelper/1.0"


def _fetch_json(url: str, timeout: int = 20):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download_file(url: str, dest_path: str, timeout: int = 60):
    os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp, open(dest_path, "wb") as out:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            out.write(chunk)
    return os.path.abspath(dest_path)


def _resolve_root_and_meshes(target):
    root = bpy.data.objects.get(target) if isinstance(target, str) else target
    if root is None:
        raise ValueError(f"未找到对象：{target}")
    meshes = []
    stack = [root]
    while stack:
        obj = stack.pop()
        if obj.type == "MESH":
            meshes.append(obj)
        stack.extend(list(obj.children))
    return root, meshes


def world_bounds(target):
    """计算对象及其全部子网格的世界坐标包围盒 (min_vec, max_vec, size_vec)。"""
    _, meshes = _resolve_root_and_meshes(target)
    if not meshes:
        raise ValueError("目标对象下不包含网格（MESH）")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    min_co = Vector((float("inf"), float("inf"), float("inf")))
    max_co = Vector((float("-inf"), float("-inf"), float("-inf")))
    for obj in meshes:
        eval_obj = obj.evaluated_get(depsgraph)
        for corner in eval_obj.bound_box:
            wc = eval_obj.matrix_world @ Vector(corner)
            min_co.x = min(min_co.x, wc.x)
            min_co.y = min(min_co.y, wc.y)
            min_co.z = min(min_co.z, wc.z)
            max_co.x = max(max_co.x, wc.x)
            max_co.y = max(max_co.y, wc.y)
            max_co.z = max(max_co.z, wc.z)
    return min_co, max_co, max_co - min_co


def normalize_object(target, target_width=None, target_height=None, target_depth=None, place_at=None):
    """
    标准化外部导入资产（适用于 BlenderKit / Poly Haven / 本地模型）：
    1. 按可选目标米制尺寸等比缩放，修正毫米/厘米导入比例错误；
    2. 将底面中心对齐到 (0, 0, 0) 或指定的 place_at=(x, y, z) 世界坐标；
    3. 标记 rc_normalized=True 自定义属性，返回标准化后的尺寸报告。
    """
    root, _ = _resolve_root_and_meshes(target)
    bpy.context.view_layer.update()
    min_co, max_co, size = world_bounds(root)

    scale_factor = None
    if target_width and size.x > 1e-6:
        scale_factor = float(target_width) / size.x
    elif target_height and size.z > 1e-6:
        scale_factor = float(target_height) / size.z
    elif target_depth and size.y > 1e-6:
        scale_factor = float(target_depth) / size.y

    if scale_factor is not None:
        root.scale = (root.scale.x * scale_factor, root.scale.y * scale_factor, root.scale.z * scale_factor)
        bpy.context.view_layer.update()
        min_co, max_co, size = world_bounds(root)

    bottom_center = Vector(((min_co.x + max_co.x) * 0.5, (min_co.y + max_co.y) * 0.5, min_co.z))
    desired = Vector(place_at) if place_at is not None else Vector((0.0, 0.0, 0.0))
    root.location = root.location + (desired - bottom_center)
    root["rc_normalized"] = True
    bpy.context.view_layer.update()
    final_min, final_max, final_size = world_bounds(root)
    return {
        "name": root.name,
        "size": [round(final_size.x, 4), round(final_size.y, 4), round(final_size.z, 4)],
        "min": [round(final_min.x, 4), round(final_min.y, 4), round(final_min.z, 4)],
        "max": [round(final_max.x, 4), round(final_max.y, 4), round(final_max.z, 4)],
    }


def replace_slot_with_object(slot_name: str, asset_obj_name: str, fit_width: bool = True):
    """用已导入的资产对象替换 RC_Slot_<id> 占位盒，自动对齐地面与中心并删除占位盒。"""
    slot = bpy.data.objects.get(slot_name)
    if slot is None:
        raise ValueError(f"未找到占位盒：{slot_name}")
    s_min, s_max, s_size = world_bounds(slot)
    target_pos = ((s_min.x + s_max.x) * 0.5, (s_min.y + s_max.y) * 0.5, s_min.z)
    report = normalize_object(asset_obj_name, target_width=s_size.x if fit_width else None, place_at=target_pos)
    asset = bpy.data.objects[asset_obj_name]
    asset.rotation_euler.z += slot.rotation_euler.z
    if "rc_item_id" in slot:
        asset["rc_item_id"] = slot["rc_item_id"]
    if "rc_room_id" in slot:
        asset["rc_room_id"] = slot["rc_room_id"]
    bpy.data.objects.remove(slot, do_unlink=True)
    return report


def check_blenderkit():
    """检查当前 Blender 会话是否已启用 BlenderKit 插件及登录状态。"""
    enabled = [m for m in bpy.context.preferences.addons.keys() if "blenderkit" in m.lower()]
    if not enabled:
        return {"installed": False, "loggedIn": False, "addons": []}
    addon = bpy.context.preferences.addons[enabled[0]]
    prefs = getattr(addon, "preferences", None)
    api_key = getattr(prefs, "api_key", "") if prefs else ""
    return {"installed": True, "loggedIn": bool(api_key), "addons": enabled}


def search_polyhaven(query: str, asset_type: str = "textures", limit: int = 8):
    """查询 Poly Haven CC0 免费素材库（textures / hdris / models）。"""
    if asset_type not in ("textures", "hdris", "models"):
        raise ValueError("asset_type 仅支持 textures、hdris 或 models")
    catalog = _fetch_json(f"https://api.polyhaven.com/assets?t={urllib.parse.quote(asset_type)}")
    tokens = [t.lower() for t in query.split() if t.strip()]
    matches = []
    for asset_id, meta in catalog.items():
        haystack = " ".join([
            asset_id,
            str(meta.get("name", "")),
            " ".join(meta.get("tags", [])),
            " ".join(meta.get("categories", [])),
        ]).lower()
        if all(tok in haystack for tok in tokens):
            matches.append({
                "id": asset_id,
                "name": meta.get("name", asset_id),
                "categories": meta.get("categories", []),
                "tags": meta.get("tags", [])[:8],
            })
        if len(matches) >= limit:
            break
    return matches


def apply_polyhaven_hdri(asset_id: str, cache_dir: str, resolution: str = "2k", strength: float = 1.0):
    """下载并应用 Poly Haven CC0 HDRI 作为当前场景的世界环境光。"""
    files = _fetch_json(f"https://api.polyhaven.com/files/{urllib.parse.quote(asset_id)}")
    hdri_map = files.get("hdri", {}).get(resolution, {})
    fmt = hdri_map.get("exr") or hdri_map.get("hdr")
    if not fmt or "url" not in fmt:
        raise ValueError(f"未找到 {asset_id} 的 {resolution} HDRI 文件")
    ext = ".exr" if "exr" in hdri_map else ".hdr"
    local_path = _download_file(fmt["url"], os.path.join(cache_dir, f"{asset_id}_{resolution}{ext}"))
    scene = bpy.context.scene
    if scene.world is None:
        scene.world = bpy.data.worlds.new("RC_World")
    world = scene.world
    if bpy.app.version < (5, 0, 0) and hasattr(world, "use_nodes"):
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = float(strength)
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(local_path, check_existing=True)
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return {"id": asset_id, "path": local_path, "strength": strength}


def apply_polyhaven_material(asset_id: str, material_name: str, cache_dir: str, resolution: str = "1k"):
    """下载 Poly Haven CC0 PBR 贴图（Diffuse / Roughness / Normal）并写入指定材质槽。"""
    files = _fetch_json(f"https://api.polyhaven.com/files/{urllib.parse.quote(asset_id)}")
    mat = bpy.data.materials.get(material_name) or bpy.data.materials.new(material_name)
    if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def grab(channel_keys, suffix):
        for key in channel_keys:
            res_map = files.get(key, {}).get(resolution, {})
            entry = res_map.get("jpg") or res_map.get("png")
            if entry and "url" in entry:
                ext = ".jpg" if "jpg" in res_map else ".png"
                return _download_file(entry["url"], os.path.join(cache_dir, f"{asset_id}_{suffix}_{resolution}{ext}"))
        return None

    diff = grab(("Diffuse", "diff", "albedo"), "diff")
    rough = grab(("Rough", "rough"), "rough")
    nor = grab(("nor_gl", "Normal"), "nor")

    if diff:
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(diff, check_existing=True)
        nt.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    if rough:
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(rough, check_existing=True)
        node.image.colorspace_settings.name = "Non-Color"
        nt.links.new(node.outputs["Color"], bsdf.inputs["Roughness"])
    if nor:
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(nor, check_existing=True)
        node.image.colorspace_settings.name = "Non-Color"
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(node.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return {"id": asset_id, "material": mat.name, "maps": {"diffuse": diff, "roughness": rough, "normal": nor}}


def export_object_glb(target, output_glb: str):
    """仅导出单个对象（含子级）为局部归零后的 GLB，供 Villa Canvas items[].asset 引用。"""
    root, meshes = _resolve_root_and_meshes(target)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in [root] + meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root
    os.makedirs(os.path.dirname(os.path.abspath(output_glb)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(output_glb),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
    )
    return os.path.abspath(output_glb)


def export_collection_glb(collection_name: str, output_glb: str):
    """导出指定集合（或全部场景）为 GLB 供网页 Three.js 同步预览。"""
    bpy.ops.object.select_all(action="DESELECT")
    use_selection = False
    if collection_name:
        col = bpy.data.collections.get(collection_name)
        if col is None:
            raise ValueError(f"未找到集合：{collection_name}")
        for obj in col.all_objects:
            if obj.type in ("MESH", "EMPTY"):
                obj.select_set(True)
        use_selection = True
    os.makedirs(os.path.dirname(os.path.abspath(output_glb)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(output_glb),
        export_format="GLB",
        use_selection=use_selection,
        export_yup=True,
        export_apply=True,
    )
    return os.path.abspath(output_glb)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Villa Canvas Blender asset helper CLI")
    parser.add_argument("--export-collection", default="", help="Collection name to export (empty = full scene)")
    parser.add_argument("--output", required=True, help="Output .glb path")
    args = parser.parse_args(argv)
    out = export_collection_glb(args.export_collection, args.output)
    print("RC_EXPORT_RESULT:" + json.dumps({"glbPath": out, "size": os.path.getsize(out)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
