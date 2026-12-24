#!/usr/bin/env node
// 为自动导览预先生成配音，写入 private/narration/。只补缺少的句子，并删去不再用到的旧配音。
// 用法：node scripts/narrate.mjs --python <装有 mlx-audio 的 Python> --model <Qwen3-TTS CustomVoice 目录> [--voice serena] [--list]
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { allSentences, readAloud } from '../src/narration.js'

const { values: opts } = parseArgs({ options: { python: { type: 'string' }, model: { type: 'string' }, voice: { type: 'string', default: 'serena' }, list: { type: 'boolean' } } })
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const folder = path.join(root, 'private', 'narration')
const project = JSON.parse(await readFile(path.join(root, 'private', 'project.json'), 'utf8'))
const jobs = allSentences(project).map(text => {
  const spoken = readAloud(text)
  return { text, spoken, file: createHash('sha256').update(opts.voice + '\n' + spoken).digest('hex').slice(0, 20) + '.m4a' }
})
if (opts.list) { for (const j of jobs) console.log(j.spoken); process.exit() }
if (!opts.python || !opts.model) { console.error('请给出 --python 和 --model。'); process.exit(1) }

const run = (cmd, args) => new Promise((resolve, reject) => spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  .once('error', reject).once('close', code => code ? reject(Error(path.basename(cmd) + ' 失败，退出码 ' + code)) : resolve()))

// 逐句合成，限制内存；磁盘不足 2 GB 时停止，避免交换文件写满磁盘。
const SYNTH = `
import gc, json, os, shutil, sys, threading, time
from pathlib import Path
import numpy as np, soundfile as sf, mlx.core as mx
from mlx_audio.tts.utils import load_model
jobs, model, voice, out = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3], sys.argv[4]
mx.set_cache_limit(64 << 20); mx.set_memory_limit(3 << 30)
def guard():
    while True:
        if shutil.disk_usage(out).free < 2e9: print('磁盘不足 2 GB，已停止', flush=True); os._exit(3)
        time.sleep(1)
threading.Thread(target=guard, daemon=True).start()
tts = load_model(Path(model)); rate = tts.sample_rate
def trim(a):
    loud = np.flatnonzero(np.abs(a) > .012 * np.abs(a).max() + .002)
    return a[max(0, loud[0] - rate // 20): loud[-1] + rate // 8]
for n, job in enumerate(jobs):
    best = None
    for seed in (7, 11, 23):
        mx.random.seed(seed)
        a = trim(np.concatenate([np.array(r.audio) for r in tts.generate(text=job['spoken'], voice=voice, lang_code='chinese')]).squeeze())
        pace = len(a) / rate / len(job['spoken'])
        # 正常语速每字约 0.15 至 0.36 秒，超出多半是漏字或拖音，换种子重来。
        miss = max(0, .15 - pace, pace - .36)
        if best is None or miss < best[0]: best = (miss, a, pace)
        if not miss: break
    a = best[1]; voiced = a[np.abs(a) > .02]
    a = a * min(.1 / np.sqrt((voiced ** 2).mean()), .9 / np.abs(a).max())
    done = os.path.join(out, job['file'][:-4])
    sf.write(done + '.part', a, rate, format='WAV'); os.replace(done + '.part', done + '.wav')
    print(f"{n + 1}/{len(jobs)} {len(a) / rate:.1f}s {best[2]:.2f}{' 语速异常' if best[0] else ''} {job['spoken']}", flush=True)
    gc.collect(); mx.clear_cache()
`

await mkdir(folder, { recursive: true })
const have = new Set(await readdir(folder)), missing = jobs.filter(j => !have.has(j.file))
console.log(`共 ${jobs.length} 句，需要生成 ${missing.length} 句。`)
if (missing.length) {
  const temp = await mkdtemp(path.join(folder, '.work-'))
  try {
    await writeFile(path.join(temp, 'jobs.json'), JSON.stringify(missing))
    const failed = await run(opts.python, ['-c', SYNTH, path.join(temp, 'jobs.json'), path.resolve(opts.model), opts.voice, temp]).then(() => null, error => error)
    // 中途停止时先收下已完成的句子，下次只补剩余部分。
    const ready = new Set(await readdir(temp))
    for (const { file } of missing) {
      const made = path.join(temp, file), wav = made.replace(/m4a$/, 'wav')
      if (!ready.has(path.basename(wav))) continue
      await run('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '48000', wav, made])
      await rename(made, path.join(folder, file))
    }
    if (failed) throw failed
  } finally { await rm(temp, { recursive: true, force: true }) }
}
const index = path.join(folder, 'index.json')
await writeFile(index + '.tmp', JSON.stringify({ voice: opts.voice, clips: Object.fromEntries(jobs.map(j => [j.text, j.file])) }, null, 1))
await rename(index + '.tmp', index)
const used = new Set(jobs.map(j => j.file))
for (const name of await readdir(folder)) if (/^[a-f0-9]{20}\.m4a$/.test(name) && !used.has(name)) await rm(path.join(folder, name))
console.log('配音已更新。')
