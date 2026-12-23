"""Serverless bridge. The private bucket is selected by the operator."""
import os
import json
import hashlib
import tempfile
import re
import subprocess
from pathlib import Path


def handle(data):
    import boto3
    room = data['room']
    key = data['walkKey']
    if not re.fullmatch(r'rc-walk/[a-f0-9-]{36}\.blend', key) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,48}', room):
        raise ValueError('Invalid request')
    with tempfile.TemporaryDirectory() as folder:
        scene = Path(folder) / 'scene.blend'
        result = Path(folder) / 'result.json'
        boto3.client('s3').download_file(os.environ['RC_BAKE_BUCKET'], key, str(scene))
        digest = hashlib.sha256()
        with scene.open('rb') as f:
            for chunk in iter(lambda: f.read(1024*1024), b''):
                digest.update(chunk)
        if digest.hexdigest() != data['digest']:
            raise ValueError('Checksum mismatch')
        subprocess.run(['/opt/blender/blender', '-b', '--factory-startup', '--disable-autoexec',
                        str(scene), '--python-exit-code', '1', '-P', '/opt/rc/bake_walk.py',
                        '--', 'worker', room, str(result)], check=True,
                       timeout=min(3600, max(1, int(data['seconds']))))
        meta = json.loads(result.read_text())
        prefix = data['resultKey']
        if not re.fullmatch(r'rc-walk/[a-f0-9-]{36}', prefix):
            raise ValueError('Invalid result key')
        s3 = boto3.client('s3')
        for name, ext in [('light', '.png'), ('probe', '.hdr'), ('field', '.field.png')]:
            if name == 'field' and meta['size'] == 256:
                continue
            content = result.with_suffix(ext).read_bytes()
            meta[name] = hashlib.sha256(content).hexdigest()
            s3.put_object(Bucket=os.environ['RC_BAKE_BUCKET'], Key=prefix+'/'+name,
                          Body=content, ServerSideEncryption='AES256')
        return meta
