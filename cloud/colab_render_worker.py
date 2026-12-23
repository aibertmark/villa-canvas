"""
在 Google Colab VM 内执行的 Blender 渲染脚本（由 `colab exec -s <name> -f cloud/colab_render_worker.py` 远程执行）。

依赖上传到 VM 的两个文件：
  - /content/scene.blend
  - /content/render_scene.py
参数通过 `colab exec --env RC_*=...` 安全注入。
"""

import os
import subprocess
import sys
import urllib.request

BLENDER_VERSION = os.environ.get("RC_BLENDER_VERSION", "5.2.1")
BLENDER_MINOR = ".".join(BLENDER_VERSION.split(".")[:2])
BLENDER_DIR = f"/content/blender-{BLENDER_VERSION}"
BLENDER_BIN = os.path.join(BLENDER_DIR, "blender")
BLENDER_URL = f"https://download.blender.org/release/Blender{BLENDER_MINOR}/blender-{BLENDER_VERSION}-linux-x64.tar.xz"


def ensure_blender():
    if os.path.isfile(BLENDER_BIN):
        return BLENDER_BIN
    tar_path = "/tmp/blender.tar.xz"
    print(f"[RoomCanvas] Downloading Blender {BLENDER_VERSION}...", flush=True)
    urllib.request.urlretrieve(BLENDER_URL, tar_path)
    os.makedirs(BLENDER_DIR, exist_ok=True)
    subprocess.run(["tar", "-xf", tar_path, "-C", BLENDER_DIR, "--strip-components=1"], check=True)
    os.remove(tar_path)
    return BLENDER_BIN


def main():
    blender = ensure_blender()
    if os.environ.get("RC_ROOM"):
        import hashlib
        checksum = hashlib.sha256()
        with open("/content/scene.blend", "wb") as scene:
            for index in range(int(os.environ["RC_COUNT"])):
                part = f"/content/part-{index}"
                with open(part, "rb") as src:
                    chunk = src.read()
                checksum.update(chunk)
                scene.write(chunk)
                os.remove(part)
        if checksum.hexdigest() != os.environ["RC_DIGEST"]:
            raise RuntimeError("Scene checksum mismatch")
        subprocess.run([blender, "-b", "--factory-startup", "--disable-autoexec", "/content/scene.blend",
                        "--python-exit-code", "1", "-P", "/content/bake_walk.py", "--",
                        "worker", os.environ["RC_ROOM"], "/content/result.json"],
                       timeout=int(os.environ["RC_SECONDS"]), check=True)
        import json
        with open("/content/result.json") as f:
            meta = json.load(f)
        for name, ext in [('light', '.png'), ('probe', '.hdr'), ('field', '.field.png')]:
            if name == 'field' and meta['size'] == 256:
                continue
            with open('/content/result'+ext, 'rb') as f:
                content = f.read()
            meta[name] = hashlib.sha256(content).hexdigest()
            for i in range(0, len(content), 4*1024*1024):
                with open('/content/'+name+'-'+str(i//4194304), 'wb') as f:
                    f.write(content[i:i+4194304])
            meta[name+'Bytes'] = len(content)
        with open("/content/result.json", "w") as f:
            json.dump(meta, f)
        return
    cmd = [
        blender, "-b", "/content/scene.blend",
        "--python-exit-code", "1",
        "--python", "/content/render_scene.py", "--",
        "--output", "/content/render_out.png",
        "--engine", os.environ.get("RC_ENGINE", "cycles"),
        "--samples", os.environ.get("RC_SAMPLES", "128"),
        "--width", os.environ.get("RC_WIDTH", "1920"),
        "--height", os.environ.get("RC_HEIGHT", "1080"),
        "--denoise", os.environ.get("RC_DENOISE", "true"),
        "--device", "auto",
    ]
    cam = os.environ.get("RC_CAMERA", "").strip()
    if cam:
        cmd.extend(["--camera", cam])
    if os.environ.get("RC_PROJECTION") == "panorama":
        cmd.extend(["--projection", "panorama"])
    if os.environ.get("RC_REGION", "").strip():
        cmd.extend(["--region", os.environ["RC_REGION"].strip()])

    proc = subprocess.run(cmd, check=False)
    if proc.returncode != 0:
        sys.exit(proc.returncode)


if __name__ == "__main__":
    main()
