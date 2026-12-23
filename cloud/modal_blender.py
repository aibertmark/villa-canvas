"""
Villa Canvas Modal Serverless GPU Worker（Blender 5.x + Cycles CUDA/OptiX）。

一键部署步骤：
  1. pip install modal && modal setup
  2. modal secret create room-canvas-render RC_RENDER_TOKEN=<自定义随机密钥>
  3. modal deploy cloud/modal_blender.py
  4. 将部署输出的 https://...modal.run URL 和密钥填入 Villa Canvas 渲染面板即可全自动调用。
"""

import base64
import json
import os
import subprocess
import tempfile
import modal
from fastapi import Header, HTTPException

BLENDER_VERSION = "5.2.1"
BLENDER_URL = f"https://download.blender.org/release/Blender5.2/blender-{BLENDER_VERSION}-linux-x64.tar.xz"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("curl", "xz-utils", "libx11-6", "libxi6", "libxxf86vm1", "libxfixes3", "libxrender1", "libgl1", "libegl1", "libsm6", "libxkbcommon0")
    .run_commands(
        f"curl -fsSL {BLENDER_URL} -o /tmp/blender.tar.xz",
        "mkdir -p /opt/blender && tar -xf /tmp/blender.tar.xz -C /opt/blender --strip-components=1",
        "rm /tmp/blender.tar.xz",
    )
    .pip_install("fastapi[standard]", "boto3")
    .add_local_file("cloud/walk_worker.py", remote_path="/opt/rc/walk_worker.py")
    .add_local_file("blender/build_scene.py", remote_path="/opt/rc/build_scene.py")
    .add_local_file("blender/bake_walk.py", remote_path="/opt/rc/bake_walk.py")
    .add_local_file("blender/render_scene.py", remote_path="/opt/rc/render_scene.py")
)

app = modal.App("room-canvas-blender-render", image=image)


@app.function(
    gpu="L4",
    timeout=3800,
    secrets=[modal.Secret.from_name("room-canvas-render")],
)
@modal.fastapi_endpoint(method="POST")
def render(payload: dict, authorization: str = Header(default="")):
    expected = os.environ.get("RC_RENDER_TOKEN", "")
    if not expected or authorization != f"Bearer {expected}":
        raise HTTPException(status_code=401, detail="Unauthorized")
    if 'walkKey' in payload:
        import sys
        sys.path.insert(0, '/opt/rc')
        from walk_worker import handle
        return handle(payload)

    blend_b64 = payload.get("blendBase64")
    if not blend_b64:
        return {"error": "Missing blendBase64"}, 400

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
            "--engine", str(payload.get("engine", "cycles")),
            "--samples", str(int(payload.get("samples", 128))),
            "--width", str(int(payload.get("width", 1920))),
            "--height", str(int(payload.get("height", 1080))),
            "--denoise", "true" if payload.get("denoise", True) else "false",
            "--device", "auto",
        ]
        if payload.get("camera"):
            cmd.extend(["--camera", str(payload["camera"])])
        if payload.get("projection") == "panorama":
            cmd.extend(["--projection", "panorama"])
        region = payload.get("region")
        if isinstance(region, list) and len(region) == 4:
            cmd.extend(["--region", ",".join(str(float(r)) for r in region)])

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0 or not os.path.isfile(out_path):
            return {"error": "Blender render failed", "log": (proc.stderr or proc.stdout)[-1500:]}, 500

        meta = {}
        for line in reversed(proc.stdout.splitlines()):
            if "RC_RENDER_RESULT:" in line:
                meta = json.loads(line.split("RC_RENDER_RESULT:", 1)[1])
                break

        with open(out_path, "rb") as f:
            png_b64 = base64.b64encode(f.read()).decode("ascii")

        return {
            "pngBase64": png_b64,
            "device": meta.get("device", "Modal L4 GPU"),
            "elapsedSec": meta.get("elapsedSec"),
        }
