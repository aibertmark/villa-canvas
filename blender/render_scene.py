"""
Villa Canvas 跨平台无头渲染脚本（兼容 Blender 5.2+，同时用于本机 Metal 与云端 Modal/RunPod/Colab）。

用法：
  Blender -b private/scene.blend --python-exit-code 1 --python blender/render_scene.py -- \
    --output private/renders/render-001.png --engine cycles --samples 64 --width 1280 --height 720 --denoise true --device auto

可选：--projection panorama 输出 2:1 等距柱状 360° 全景（仅 Cycles）；
      --region x0,y0,x1,y1 只渲染画面的一部分（0–1，左上为原点），输出裁剪后的局部。
"""

import argparse
import json
import os
import sys
import time
import bpy


def configure_cycles_device(scene, requested_device: str):
    """按平台与参数自动激活 GPU（macOS METAL / 云端 OPTIX 或 CUDA），无 GPU 时回退 CPU。"""
    req = (requested_device or "auto").lower()
    if req == "cpu":
        scene.cycles.device = "CPU"
        return "CPU"

    order = []
    if req == "metal":
        order = ["METAL"]
    elif req == "optix":
        order = ["OPTIX", "CUDA"]
    elif req == "cuda":
        order = ["CUDA"]
    else:
        order = ["METAL"] if sys.platform == "darwin" else ["OPTIX", "CUDA", "HIP", "ONEAPI"]

    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for dev_type in order:
            try:
                prefs.compute_device_type = dev_type
                prefs.get_devices()
                enabled = []
                for dev in prefs.devices:
                    if dev.type == dev_type:
                        dev.use = True
                        enabled.append(dev.name)
                    else:
                        dev.use = False
                if enabled:
                    scene.cycles.device = "GPU"
                    return f"{dev_type}:{enabled[0]}"
            except Exception:
                continue
    except Exception:
        pass

    scene.cycles.device = "CPU"
    return "CPU"


def select_camera(scene, camera_id: str):
    if camera_id:
        for candidate in (f"RC_Cam_{camera_id}", camera_id):
            obj = bpy.data.objects.get(candidate)
            if obj and obj.type == "CAMERA":
                scene.camera = obj
                return obj.name
    if scene.camera and scene.camera.type == "CAMERA":
        return scene.camera.name
    for obj in bpy.data.objects:
        if obj.type == "CAMERA":
            scene.camera = obj
            return obj.name
    raise RuntimeError("场景中没有可用的相机对象，请先重新生成 scene.blend。")


def parse_region(text):
    """'x0,y0,x1,y1' in 0..1 with a top-left origin. Returns None for the full frame."""
    if not text:
        return None
    parts = [float(v) for v in str(text).split(",")]
    if len(parts) != 4:
        raise ValueError("region 需要 4 个数")
    x0, y0, x1, y1 = parts
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1) or x1 - x0 < 0.02 or y1 - y0 < 0.02:
        raise ValueError("region 超出范围或过小")
    if x0 == 0 and y0 == 0 and x1 == 1 and y1 == 1:
        return None
    return x0, y0, x1, y1


def make_panorama(scene):
    """Turn the active camera into a level equirectangular camera that keeps its heading."""
    import math
    from mathutils import Euler, Vector
    cam = scene.camera
    data = cam.data
    data.type = "PANO"
    # Blender 4+ keeps the panorama type on the camera; older builds kept it on cycles.
    if hasattr(data, "panorama_type"):
        data.panorama_type = "EQUIRECTANGULAR"
    elif hasattr(data, "cycles"):
        data.cycles.panorama_type = "EQUIRECTANGULAR"
    forward = cam.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))
    yaw = math.atan2(forward.y, forward.x) - math.pi / 2 if forward.xy.length > 1e-6 else cam.rotation_euler.z
    cam.rotation_mode = "XYZ"
    cam.rotation_euler = Euler((math.pi / 2, 0.0, yaw), "XYZ")
    data.clip_start = min(data.clip_start, 0.03)


def render_scene(args):
    scene = bpy.context.scene
    cam_name = select_camera(scene, args.camera)
    region = parse_region(args.region)
    panorama = args.projection == "panorama"
    if panorama and args.engine == "eevee":
        raise RuntimeError("360° 全景只支持 Cycles。")

    available_engines = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}
    engine_used = "CYCLES"
    device_used = "CPU"

    if args.engine == "eevee":
        for candidate in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
            if candidate in available_engines:
                scene.render.engine = candidate
                engine_used = candidate
                device_used = "GPU/EEVEE"
                break
        if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = max(1, min(args.samples, 512))
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = max(1, min(args.samples, 4096))
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.use_denoising = args.denoise
        if args.denoise and hasattr(scene.cycles, "denoiser"):
            try:
                scene.cycles.denoiser = "OPENIMAGEDENOISE"
            except Exception:
                pass
        device_used = configure_cycles_device(scene, args.device)

    scene.render.resolution_x = max(128, min(args.width, 7680))
    scene.render.resolution_y = max(128, min(args.height, 7680))
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB" if panorama else "RGBA"
    if panorama:
        make_panorama(scene)
    scene.render.use_border = bool(region)
    scene.render.use_crop_to_border = bool(region)
    if region:
        x0, y0, x1, y1 = region
        scene.render.border_min_x, scene.render.border_max_x = x0, x1
        # Blender measures the border from the bottom edge.
        scene.render.border_min_y, scene.render.border_max_y = 1 - y1, 1 - y0

    out_path = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    scene.render.filepath = out_path

    print("RC_RENDER_START:" + json.dumps({
        "blenderVersion": bpy.app.version_string,
        "engine": engine_used,
        "device": device_used,
        "camera": cam_name,
        "samples": args.samples,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "projection": args.projection,
        "region": list(region) if region else None,
    }, ensure_ascii=False), flush=True)

    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    elapsed = round(time.time() - t0, 2)

    if not os.path.isfile(out_path):
        raise RuntimeError("渲染已结束，但未找到输出图片文件。")

    result = {
        "blenderVersion": bpy.app.version_string,
        "engine": engine_used,
        "device": device_used,
        "camera": cam_name,
        "samples": args.samples,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "projection": args.projection,
        "region": list(region) if region else None,
        "elapsedSec": elapsed,
        "outputPath": out_path,
        "size": os.path.getsize(out_path),
    }
    print("RC_RENDER_RESULT:" + json.dumps(result, ensure_ascii=False), flush=True)
    return result


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Headless Blender renderer for Villa Canvas")
    parser.add_argument("--output", required=True, help="Output PNG path")
    parser.add_argument("--camera", default="", help="Camera ID or object name")
    parser.add_argument("--engine", default="cycles", choices=["cycles", "eevee"])
    parser.add_argument("--samples", type=int, default=64)
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=720)
    parser.add_argument("--denoise", default="true", help="true/false")
    parser.add_argument("--device", default="auto", choices=["auto", "metal", "optix", "cuda", "cpu"])
    parser.add_argument("--projection", default="perspective", choices=["perspective", "panorama"])
    parser.add_argument("--region", default="", help="x0,y0,x1,y1 in 0..1, top-left origin")
    args = parser.parse_args(argv)
    args.denoise = str(args.denoise).lower() not in ("false", "0", "no")
    render_scene(args)


if __name__ == "__main__":
    main()
