"""
Google Colab + Google Drive 队列批量渲染脚本。

使用方式（粘贴到 Google Colab Notebook 一个代码格中运行即可）：
  1. 在 Colab 运行时选择 GPU（T4 / L4 / A100）
  2. 修改下方 DRIVE_QUEUE_DIR 为你的 Google Drive 队列目录（与 Villa Canvas 里配置的目录一致）
  3. 运行即可自动监听 queue/*.json，调用 Blender 5.2 GPU 渲染并将成品 PNG 写回 done/
"""

import json
import os
import subprocess
import time
import urllib.request

DRIVE_QUEUE_DIR = os.environ.get("RC_DRIVE_DIR", "/content/drive/MyDrive/RoomCanvas")
BLENDER_VERSION = os.environ.get("RC_BLENDER_VERSION", "5.2.1")
BLENDER_MINOR = ".".join(BLENDER_VERSION.split(".")[:2])
BLENDER_DIR = f"/content/blender-{BLENDER_VERSION}"
BLENDER_BIN = os.path.join(BLENDER_DIR, "blender")
BLENDER_URL = f"https://download.blender.org/release/Blender{BLENDER_MINOR}/blender-{BLENDER_VERSION}-linux-x64.tar.xz"


def mount_drive_if_colab():
    if os.path.isdir("/content/drive/MyDrive"):
        return
    try:
        from google.colab import drive
        drive.mount("/content/drive")
    except ImportError:
        pass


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


def process_one(blender, manifest_path):
    with open(manifest_path, "r", encoding="utf-8") as f:
        job = json.load(f)

    blend_path = os.path.join(DRIVE_QUEUE_DIR, job["blendFile"])
    out_path = os.path.join(DRIVE_QUEUE_DIR, job["outputFile"])
    script_path = os.path.join(DRIVE_QUEUE_DIR, "render_scene.py")
    done_meta = os.path.join(DRIVE_QUEUE_DIR, "done", f"{job['id']}.json")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    cmd = [
        blender, "-b", blend_path,
        "--python-exit-code", "1",
        "--python", script_path, "--",
        "--output", out_path,
        "--engine", str(job.get("engine", "cycles")),
        "--samples", str(int(job.get("samples", 128))),
        "--width", str(int(job.get("width", 1920))),
        "--height", str(int(job.get("height", 1080))),
        "--denoise", "true" if job.get("denoise", True) else "false",
        "--device", "auto",
    ]
    if job.get("camera"):
        cmd.extend(["--camera", str(job["camera"])])
    if job.get("projection") == "panorama":
        cmd.extend(["--projection", "panorama"])
    region = job.get("region")
    if isinstance(region, list) and len(region) == 4:
        cmd.extend(["--region", ",".join(str(float(r)) for r in region)])

    print(f"[RoomCanvas] Rendering {job['id']} ({job['width']}x{job['height']} @ {job['samples']} spp)...", flush=True)
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    result = {"id": job["id"], "outputFile": job["outputFile"]}
    if proc.returncode != 0 or not os.path.isfile(out_path):
        result["error"] = (proc.stderr or proc.stdout)[-1200:]
    else:
        for line in reversed(proc.stdout.splitlines()):
            if "RC_RENDER_RESULT:" in line:
                result.update(json.loads(line.split("RC_RENDER_RESULT:", 1)[1]))
                break

    with open(done_meta, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    os.remove(manifest_path)
    print(f"[RoomCanvas] Finished {job['id']}: {result.get('device', result.get('error'))}", flush=True)


def watch_queue(poll_sec: int = 5):
    mount_drive_if_colab()
    blender = ensure_blender()
    queue_dir = os.path.join(DRIVE_QUEUE_DIR, "queue")
    os.makedirs(queue_dir, exist_ok=True)
    print(f"[RoomCanvas] Watching {queue_dir} ...", flush=True)
    while True:
        entries = sorted(n for n in os.listdir(queue_dir) if n.endswith(".json") and not n.startswith("."))
        for name in entries:
            process_one(blender, os.path.join(queue_dir, name))
        time.sleep(poll_sec)


if __name__ == "__main__":
    watch_queue()
