// 后台任务：在独立进程里执行，进度写进文件夹里的 job.json。调用方断开、AI 客户端退出都不会中断。
// 每个文件夹同时只跑一个。云端烘焙（photo-cloud-jobs.js）和客户链接（share/jobs.js）共用。
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const readJson = (file, fallback) => readFile(file, 'utf8').then(JSON.parse).catch(e => { if (e.code === 'ENOENT') return fallback; throw e })
export async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(data, null, 1), { mode: 0o600 })
  await rename(temp, file)
}
const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' } }

/** 从 `scutil --proxy` 的输出里取 HTTPS 代理。 */
export function systemProxy(text) {
  const at = name => text.match(new RegExp(`^\\s*${name} : (\\S+)$`, 'm'))?.[1]
  return at('HTTPSEnable') === '1' && at('HTTPSProxy') ? `http://${at('HTTPSProxy')}:${at('HTTPSPort') || 80}` : null
}

/** 桌面软件启动的 MCP 没有终端里的 PATH 和代理设置，命令行工具会找不到或连不上，这里补齐。 */
export async function toolEnv() {
  const env = { ...process.env, NODE_USE_ENV_PROXY: '1', WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' }
  const usual = process.platform === 'win32' ? [] : [path.join(process.env.HOME || '/', '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  env.PATH = [...new Set([...(process.env.PATH || '').split(path.delimiter), path.dirname(process.execPath), ...usual])].filter(Boolean).join(path.delimiter)
  if (process.platform === 'darwin' && !['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'].some(k => env[k])) {
    const proxy = systemProxy(await new Promise(done => execFile('/usr/sbin/scutil', ['--proxy'], { timeout: 5000 }, (e, out) => done(out || ''))))
    if (proxy) Object.assign(env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: env.NO_PROXY || 'localhost,127.0.0.1,::1' })
  }
  return env
}

export async function currentJob(dir) {
  const job = await readJson(path.join(dir, 'job.json'), null)
  if (job?.state === 'running' && !alive(job.pid)) Object.assign(job, { state: 'interrupted', error: '任务中途停止，可以重新执行。' })
  return job
}
export const publicJob = job => job && (({ pid, input, ...shown }) => shown)(job)

/** 等正在进行的任务，最多 seconds 秒。 */
export async function waitJob(dir, seconds = 0) {
  const until = Date.now() + seconds * 1000
  for (;;) {
    const job = await currentJob(dir)
    if (job?.state !== 'running' || Date.now() >= until) return publicJob(job)
    await new Promise(r => setTimeout(r, 500))
  }
}

async function lock(dir) {
  const file = path.join(dir, 'job.lock')
  await mkdir(dir, { recursive: true })
  for (let i = 0; i < 2; i++) {
    try { return await writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    const holder = Number(await readFile(file, 'utf8').catch(() => ''))
    if (holder && alive(holder)) break
    await rm(file, { force: true })
  }
  throw Error('已有一个同类任务在进行，请先查询进度，完成后再试。')
}

/** 用 `node script run <dir> <root>` 启动任务，立即返回。script 里调用 runJob。 */
export async function startJob(dir, script, root, action, input) {
  await lock(dir)
  const file = path.join(dir, 'job.json'), job = { job: randomUUID(), action, state: 'running', step: '正在启动', started: new Date().toISOString(), pid: process.pid, input }
  const failed = async () => {
    const last = await readJson(file, null)
    if (last?.job === job.job && last.state === 'running') await writeJson(file, { ...last, state: 'failed', error: '任务意外退出，原因见同一文件夹的 job.log。' })
  }
  try {
    await writeJson(file, job)
    const log = await open(path.join(dir, 'job.log'), 'w', 0o600)
    try {
      const child = spawn(process.execPath, [script, 'run', dir, root], { detached: true, cwd: tmpdir(), env: await toolEnv(), stdio: ['ignore', log.fd, log.fd] })
      child.on('error', () => failed().catch(() => {}))
      child.on('exit', () => failed().catch(() => {}))
      await once(child, 'spawn')
      await writeFile(path.join(dir, 'job.lock'), String(child.pid))
      child.unref()
    } finally { await log.close() }
  } catch (e) { await rm(path.join(dir, 'job.lock'), { force: true }); throw e }
  return publicJob(await currentJob(dir))
}

/** 请任务停下来并收尾，最多等 seconds 秒。 */
export async function stopJob(dir, seconds = 45) {
  const job = await currentJob(dir)
  if (job?.state !== 'running') return publicJob(job)
  process.kill(job.pid, 'SIGTERM')
  return waitJob(dir, seconds)
}

/** 任务进程的主体。work 拿到停止信号后须自己收尾。 */
export async function runJob(dir, work) {
  const file = path.join(dir, 'job.json'), job = { ...await readJson(file), pid: process.pid }, halt = new AbortController()
  let writing = Promise.resolve()
  const save = () => (writing = writing.then(() => writeJson(file, job)))
  const say = step => { console.log(new Date().toTimeString().slice(0, 8), step); job.step = step.trim(); save() }
  process.on('SIGTERM', () => { if (!halt.signal.aborted) { say('正在停止'); halt.abort() } })
  if (process.platform === 'darwin') spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref()
  await save()
  try {
    job.result = await work(job, say, halt.signal)
    Object.assign(job, { state: 'done', step: '已完成' })
  } catch (e) { Object.assign(job, halt.signal.aborted ? { state: 'stopped', step: '已停止' } : { state: 'failed', error: e.message }) }
  job.ended = new Date().toISOString()
  await save()
  await rm(path.join(dir, 'job.lock'), { force: true })
}
