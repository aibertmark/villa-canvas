"""
Villa Canvas RunPod Serverless Worker（搭配 cloud/Dockerfile.runpod 部署）。
"""

import base64
import json
import os
import subprocess
import tempfile
import runpod


def handler(event):
    inp = event.get("input") or {}
    if 'walkKey' in inp:
        from walk_worker import handle
        return handle(inp)
    blend_b64 = inp.get("blendBase64")
    if not blend_b64:
        return {"error": "Missing blendBase64"}

    with tempfile.TemporaryDirectory() as tmp:
        blend_path = os.path.join(tmp, "scene.blend")
        out_path = os.path.join(tmp, "out.png")
        with open(blend_path, "wb") as f:
            f.write(base64.b64decode(blend_b64))

        cmd = [
            "/opt/blender/blender", "-b", blend_path,
            "--python-exit-code", "1",
            "--python", "/opt/rc/render_scene.py", "--",
            "--output", out_path,
            "--engine", str(inp.get("engine", "cycles")),
            "--samples", str(int(inp.get("samples", 128))),
            "--width", str(int(inp.get("width", 1920))),
            "--height", str(int(inp.get("height", 1080))),
            "--denoise", "true" if inp.get("denoise", True) else "false",
            "--device", "auto",
        ]
        if inp.get("camera"):
            cmd.extend(["--camera", str(inp["camera"])])
        if inp.get("projection") == "panorama":
            cmd.extend(["--projection", "panorama"])
        region = inp.get("region")
        if isinstance(region, list) and len(region) == 4:
            cmd.extend(["--region", ",".join(str(float(r)) for r in region)])

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0 or not os.path.isfile(out_path):
            return {"error": "Blender render failed", "log": (proc.stderr or proc.stdout)[-1500:]}

        meta = {}
        for line in reversed(proc.stdout.splitlines()):
            if "RC_RENDER_RESULT:" in line:
                meta = json.loads(line.split("RC_RENDER_RESULT:", 1)[1])
                break

        with open(out_path, "rb") as f:
            png_b64 = base64.b64encode(f.read()).decode("ascii")

        return {
            "pngBase64": png_b64,
            "device": meta.get("device", "RunPod GPU"),
            "elapsedSec": meta.get("elapsedSec"),
        }


runpod.serverless.start({"handler": handler})
