"""照片级烘焙的云端执行程序，在 Colab 虚拟机里运行，只用标准库。
工作目录由 PHOTO_DIR 指定，里面有 job.json（步骤清单）、house.json、scene/final.blend 和 tools/（blender/photo_*.py）。
用法：python3 photo_worker.py start | status | run。每完成一步就记入 progress.json，重新 start 会接着做。"""
import hashlib, json, os, pathlib, shutil, signal, subprocess, sys, tarfile, time, traceback, urllib.request

HERE = pathlib.Path(os.environ.get('PHOTO_DIR', '/content/photo'))
VERSION = '5.2.1'
SOFT = HERE.parent / ('blender-' + VERSION)
VENV = HERE.parent / 'photo-venv'
STATE, LOG = HERE / 'progress.json', HERE / 'worker.log'


def load():
    try:
        return json.loads(STATE.read_text())
    except (FileNotFoundError, ValueError):
        return {'state': 'new', 'seconds': {}, 'notes': {}}


def save(state):
    state['beat'] = time.time()
    temp = STATE.with_suffix('.tmp')
    temp.write_text(json.dumps(state, ensure_ascii=False))
    temp.replace(STATE)


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except (OSError, TypeError):
        return False


def call(args, env=None, cwd=HERE):
    with open(HERE / 'step.log', 'w') as log:
        code = subprocess.run([str(a) for a in args], cwd=cwd, env={**os.environ, **(env or {})}, stdout=log, stderr=log).returncode
    text = (HERE / 'step.log').read_text(errors='replace')
    with open(LOG, 'a') as f:
        f.write(text[-20000:] if code else '\n'.join(l for l in text.splitlines() if l.startswith('##')) + '\n')
    if code:
        raise RuntimeError((next((l for l in reversed(text.splitlines()) if 'Error' in l), '') or text[-300:]).strip()[:400])
    return [l for l in text.splitlines() if l.startswith('##')]


def install():
    if not (SOFT / 'blender').exists():
        tar = HERE.parent / 'blender.tar.xz'
        urllib.request.urlretrieve(f'https://download.blender.org/release/Blender{VERSION[:3]}/blender-{VERSION}-linux-x64.tar.xz', tar)
        SOFT.mkdir(exist_ok=True)
        call(['tar', '-xf', tar, '-C', SOFT, '--strip-components=1'])
        tar.unlink()
    libs = 'libxi6 libxxf86vm1 libxfixes3 libxrender1 libgl1 libegl1 libsm6 libxkbcommon0'.split()
    if subprocess.run(['dpkg', '-s', *libs], capture_output=True).returncode:
        call(['apt-get', 'update', '-qq'])
        call(['apt-get', 'install', '-y', '-qq', *libs])
    if not (VENV / 'ok').exists():
        call([sys.executable, '-m', 'pip', 'install', '-q', 'uv'])
        call([sys.executable, '-m', 'uv', 'venv', '--clear', '--python', '3.13', VENV])
        call([sys.executable, '-m', 'uv', 'pip', 'install', '--python', VENV / 'bin/python', '-r', HERE / 'tools/photo_requirements.txt'])
        (VENV / 'ok').touch()


def command(zone, step):
    kind, *rest = step
    at, tools = HERE / 'zones' / zone, HERE / 'tools'
    env = {'SET': zone, 'RC_ROOT': str(HERE), 'RC_TOOLS': str(tools),
           'RC_OCIO': str(SOFT / VERSION[:3] / 'datafiles/colormanagement/config.ocio')}

    def blender(blend, script, args):
        gpu = ['--python', tools / 'photo_gpu.py'] if os.environ.get('PHOTO_DEVICE') != 'CPU' else []
        return call([SOFT / 'blender', '-b', *([blend] if blend else []), '--factory-startup', '--python-exit-code', '1',
                     *gpu, '--python', tools / script, '--', *args], env)
    if kind == 'dn':
        raw = [f'zones/{zone}/{n}.exr' for n in rest if (at / f'{n}.exr').exists()]
        if not raw:
            return []
        notes = blender(None, 'photo_denoise.py', raw)
        for f in raw:
            (HERE / f).unlink()
        return notes
    script, args, *own = rest
    env.update(own[0] if own else {})
    if kind == 'python':
        return call([VENV / 'bin/python', tools / script, *args], env)
    return blender(HERE / 'scene/final.blend' if kind == 'final' else at / 'walk.blend', script, args)


def pack(zone):
    """Everything the browser needs, split so that a broken download only repeats one part."""
    result = HERE / 'result.tar.gz'
    with tarfile.open(result, 'w:gz', compresslevel=6) as tar:
        for f in sorted((HERE / f'out-{zone}').iterdir()):
            tar.add(f, f.name)
    whole, parts, size = hashlib.sha256(), [], 4 << 20
    shutil.rmtree(HERE / 'parts', ignore_errors=True)
    (HERE / 'parts').mkdir()
    with open(result, 'rb') as f:
        while chunk := f.read(size):
            whole.update(chunk)
            (HERE / 'parts' / str(len(parts))).write_bytes(chunk)
            parts.append(hashlib.sha256(chunk).hexdigest())
    result.unlink()
    return {'sha256': whole.hexdigest(), 'parts': parts}


def run():
    job, state = json.loads((HERE / 'job.json').read_text()), load()
    zone = job['zone']
    if state.get('job') != job['id']:
        shutil.rmtree(HERE / 'zones', ignore_errors=True)
        shutil.rmtree(HERE / f'out-{zone}', ignore_errors=True)
        state = {'job': job['id'], 'seconds': {}, 'notes': {}}
    state.update(state='running', pid=os.getpid(), total=len(job['steps']), error=None)
    try:
        state['step'] = 'install'
        save(state)
        t = time.time()
        install()
        state['seconds'].setdefault('install', round(time.time() - t, 1))
        (HERE / 'zones' / zone / 'web').mkdir(parents=True, exist_ok=True)
        for s in job['steps']:
            if s['id'] in state['seconds']:
                continue
            state['step'] = s['id']
            save(state)
            t = time.time()
            notes = [n for c in s['run'] for n in command(zone, c)]
            state['seconds'][s['id']] = round(time.time() - t, 1)
            state['notes'][s['id']] = notes[-6:]
            save(state)
        state.update(result=pack(zone), state='done', step=None)
    except Exception as e:
        with open(LOG, 'a') as f:
            traceback.print_exc(file=f)
        state.update(state='failed', error=str(e))
    save(state)


if __name__ == '__main__':
    action = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if action == 'run':
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        run()
    else:
        s = load()
        if s.get('state') == 'running' and not alive(s.get('pid')):
            s['state'] = 'interrupted'
        if action == 'start' and s.get('state') != 'running':
            with open(HERE / 'boot.log', 'a') as log:
                subprocess.Popen([sys.executable, os.path.abspath(__file__), 'run'], stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
            s = {'state': 'started'}
        print('PHOTO:' + json.dumps(s, ensure_ascii=False))
