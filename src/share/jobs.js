// 客户链接的打包、上传和撤销任务，供 MCP 调用。每次只跑一个，在独立进程里执行，调用方断开也不会中断。
// 目的地、链接记录和进度都存在 private/share/，不含登录信息。
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { photoStatus } from '../render/photo-jobs.js'
import { clientProject, packShare } from './pack.js'
import { createPreview } from './preview.js'
import { pushShare, revokeShare } from './publish.js'

const home = root => path.join(root, 'private', 'share')
const at = (root, name) => path.join(home(root), name)
const readJson = (file, fallback) => readFile(file, 'utf8').then(JSON.parse).catch(e => { if (e.code === 'ENOENT') return fallback; throw e })
const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' } }
const now = () => new Date().toISOString()
const mb = bytes => Math.round(bytes / 1e6)
async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(data, null, 1), { mode: 0o600 })
  await rename(temp, file)
}
const ID = /^[\w-]{22}$/
const linkOf = (settings, id) => settings.site ? `${settings.site}/s/${id}/` : null

// 桌面软件启动的 MCP 常常没有终端里的 PATH，补上 node 所在目录和常见安装位置。
const toolEnv = () => ({ ...process.env, NODE_USE_ENV_PROXY: '1', WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false',
  PATH: [...new Set([...(process.env.PATH || '').split(path.delimiter), path.dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])])].filter(Boolean).join(path.delimiter) })

/** 上传目的地与客户看到的网址。只存在本机。 */
export async function setupShare(root, { bucket, site }) {
  const old = await readJson(at(root, 'settings.json'), {})
  if (bucket !== undefined && !/^[\w-]{1,64}:[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw Error('目的地须写成 wrangler:<桶名> 或 <rclone 远端>:<桶名>。')
  if (site !== undefined) {
    const url = URL.canParse(site) && new URL(site)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('网址只写 https 域名，例如 https://view.example.com。')
    site = url.origin
  }
  const settings = { ...old, ...(bucket && { bucket }), ...(site && { site }) }
  await writeJson(at(root, 'settings.json'), settings)
  return settings
}

/** 上传工具是否装好并登录。不返回账户信息。 */
export async function checkShare(root) {
  const { bucket, site } = await readJson(at(root, 'settings.json'), {})
  if (!bucket) return { ready: false, reason: '还没有设置目的地，请先用 setup 填写 bucket 和 site。' }
  const direct = bucket.startsWith('wrangler:'), name = direct ? 'wrangler' : 'rclone'
  const args = direct ? ['whoami'] : ['listremotes']
  const { error, text } = await new Promise(done => execFile(direct ? process.env.WRANGLER || name : name, args, { env: toolEnv(), cwd: tmpdir(), timeout: 40000 }, (error, out, err) => done({ error, text: `${out}${err}` })))
  if (error?.code === 'ENOENT') return { ready: false, tool: name, reason: direct ? '没有找到 wrangler。请用户安装：npm install -g wrangler，再运行 wrangler login。' : '没有找到 rclone，请用户先安装。' }
  if (error?.killed) return { ready: false, tool: name, reason: name + ' 没有及时回应，请检查网络后重试。' }
  if (direct && (error || /not authenticated|not logged in/i.test(text))) return { ready: false, tool: name, reason: 'wrangler 没有登录。请用户自己在终端运行 wrangler login。' }
  if (!direct && (error || !text.split('\n').includes(bucket.split(':')[0] + ':'))) return { ready: false, tool: name, reason: `rclone 里没有名为 ${bucket.split(':')[0]} 的远端。` }
  return { ready: Boolean(site), tool: name, bucket, site: site || null, ...(!site && { reason: '还没有设置客户网址 site。' }) }
}

async function jobOf(root) {
  const job = await readJson(at(root, 'job.json'), null)
  if (job?.state === 'running' && !alive(job.pid)) Object.assign(job, { state: 'interrupted', error: '任务中途停止。上传和撤销可以直接重新执行，打包请重新开始。' })
  return job && (({ pid, input, ...shown }) => shown)(job)
}

/** 等正在进行的任务，最多 seconds 秒。 */
export async function shareJob(root, seconds = 0) {
  const until = Date.now() + seconds * 1000
  for (;;) {
    const job = await jobOf(root)
    if (job?.state !== 'running' || Date.now() >= until) return job
    await new Promise(r => setTimeout(r, 500))
  }
}

export async function shareStatus(root) {
  const [settings, records, manifest, photo, names] = await Promise.all([readJson(at(root, 'settings.json'), {}), readJson(at(root, 'links.json'), {}),
    readJson(path.join(root, 'private', 'photo-walk', 'manifest.json'), { sets: [] }), photoStatus(root).catch(() => ({ zones: [] })), readdir(home(root)).catch(() => [])])
  const links = []
  for (const id of names.filter(n => ID.test(n))) {
    const card = await readJson(at(root, id + '/share.json'), null)
    if (!card) continue
    const { title = null, zones = [], packed = '', pushed = '', revoked = '', liveExpires } = records[id] || {}
    const online = pushed && !(revoked > pushed), ends = online ? liveExpires || card.expires : card.expires
    const state = !records[id] ? 'unknown' : revoked > pushed && !(packed > revoked) ? 'revoked' : !(Date.parse(ends) > Date.now()) ? 'expired' : !online ? 'packed' : packed > pushed ? 'update_ready' : 'live'
    links.push({ id, title, zones, state, url: linkOf(settings, id), expires: ends, packed: packed || null, pushed: pushed || null, revoked: revoked || null })
  }
  return { settings: { bucket: settings.bucket || null, site: settings.site || null }, links,
    zones: manifest.sets.map(s => ({ id: s.id, rooms: Object.keys(s.rooms), photo: photo.zones.find(z => z.id === s.id)?.state || 'unknown' })), job: await jobOf(root) }
}

const cardOf = async (root, id) => {
  if (!ID.test(id || '')) throw Error('分享编号无效，请从 status 的 links 里取。')
  const card = await readJson(at(root, id + '/share.json'), null)
  if (!card) throw Error('本机没有这个分享包。')
  return card
}

/** 打包前先看客户会看到什么。 */
export async function planPack(root, { zones, title = '设计方案', days, sun = false, id }) {
  if (id !== undefined) await cardOf(root, id)
  if (days !== undefined && !(days > 0 && days <= 365)) throw Error('有效天数须在 1 到 365 之间。')
  const { zones: known } = await shareStatus(root)
  const picked = zones.map(z => known.find(k => k.id === z) || (() => { throw Error(`${z} 还没有照片级画面。可分享的楼层：${known.map(k => k.id).join('、') || '无'}。`) })())
  const project = await readJson(path.join(root, 'private', 'project.json'), null)
  if (!project) throw Error('还没有个人项目。')
  const client = clientProject(project, new Set(picked.flatMap(z => z.rooms)), { title, sun })
  const old = picked.filter(z => z.photo !== 'ready').map(z => z.id)
  return { title, zones, clientSees: client.rooms.map(r => r.name), startRoom: client.rooms.find(r => r.id === client.share.start).name, sun,
    ...(old.length && { warning: `${old.join('、')} 的照片级画面不是最新或无法确认，客户看到的可能与当前设计不同。` }) }
}

export async function planPush(root, id) {
  const card = await cardOf(root, id), settings = await readJson(at(root, 'settings.json'), {})
  if (!settings.bucket || !settings.site) throw Error('还没有设置目的地，请先用 setup 填写 bucket 和 site。')
  let bytes = 0
  for (const name of Object.keys(card.files)) bytes += (await stat(at(root, `${id}/${name}`)).catch(() => { throw Error('本机这个分享包的文件不全，请带上原编号 id 重新 pack 后再上传。') })).size
  return { id, bucket: settings.bucket, url: linkOf(settings, id), expires: card.expires, files: Object.keys(card.files).length, mb: mb(bytes), note: '没有密码，拿到链接的人都能看。' }
}

export async function planRevoke(root, id) {
  await cardOf(root, id)
  const settings = await readJson(at(root, 'settings.json'), {})
  if (!settings.bucket) throw Error('还没有设置目的地，请先用 setup 填写 bucket。')
  return { id, bucket: settings.bucket, url: linkOf(settings, id), note: '撤销后链接立即失效，并删除线上文件。已经下载到客户浏览器里的画面无法收回。' }
}

async function lock(root) {
  const file = at(root, 'job.lock')
  await mkdir(home(root), { recursive: true })
  for (let i = 0; i < 2; i++) {
    try { return await writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    const holder = Number(await readFile(file, 'utf8').catch(() => ''))
    if (holder && alive(holder)) break
    await rm(file, { force: true })
  }
  throw Error('已有一个打包、上传或撤销任务在进行，请用 status 查看，完成后再试。')
}

/** action 为 pack、push 或 revoke。立即返回，进度用 shareJob 查询。 */
export async function startShare(root, action, input) {
  await ({ pack: () => planPack(root, input), push: () => planPush(root, input.id), revoke: () => planRevoke(root, input.id) })[action]()
  await lock(root)
  const file = at(root, 'job.json'), job = { job: randomUUID(), action, state: 'running', step: '正在启动', started: now(), pid: process.pid, input }
  const failed = async () => {
    const last = await readJson(file, null)
    if (last?.job === job.job && last.state === 'running') await writeJson(file, { ...last, state: 'failed', error: '任务意外退出，原因见 private/share/job.log。' })
  }
  try {
    await writeJson(file, job)
    const log = await open(at(root, 'job.log'), 'w', 0o600)
    try {
      const child = spawn(process.execPath, [import.meta.filename, 'run', root], { detached: true, cwd: tmpdir(), env: toolEnv(), stdio: ['ignore', log.fd, log.fd] })
      child.on('error', () => failed().catch(() => {}))
      child.on('exit', () => failed().catch(() => {}))
      await once(child, 'spawn')
      await writeFile(at(root, 'job.lock'), String(child.pid))
      child.unref()
    } finally { await log.close() }
  } catch (e) { await rm(at(root, 'job.lock'), { force: true }); throw e }
  return jobOf(root)
}

/** 真正打开一次链接，确认线上状态。网络不通时只说明没查到。 */
async function online(url, wanted) {
  for (let i = 0; i < 3; i++) {
    const status = await fetch(url, { signal: AbortSignal.timeout(10000) }).then(async r => { await r.body?.cancel(); return r.status }, () => 0)
    if (status === wanted) return true
    if (!status) return null
    if (i === 2) return false
    await new Promise(r => setTimeout(r, 2000))
  }
}

async function run(root) {
  const file = at(root, 'job.json'), job = { ...await readJson(file), pid: process.pid }
  const { action, input } = job, settings = await readJson(at(root, 'settings.json'), {})
  let writing = Promise.resolve()
  const save = () => (writing = writing.then(() => writeJson(file, job)))
  const say = step => { job.step = step; save() }
  const record = async (id, fields) => { const all = await readJson(at(root, 'links.json'), {}); all[id] = { ...all[id], ...fields }; await writeJson(at(root, 'links.json'), all) }
  await save()
  try {
    if (action === 'pack') {
      say('正在打包和压缩')
      const { zones, title, days, sun, id: update } = input, made = await packShare(root, { zones, title, days, sun, update, say })
      await record(made.id, { title: title || '设计方案', zones, packed: now() })
      job.result = { id: made.id, expires: made.expires, firstMb: mb(made.first), totalMb: mb(made.bytes), url: linkOf(settings, made.id), online: false, next: '先用 preview 在本机查看，用户同意后再 publish。' }
    } else {
      const { id } = input, url = linkOf(settings, id)
      if (action === 'push') {
        await pushShare(root, id, settings.bucket, say)
        await record(id, { pushed: now(), liveExpires: (await cardOf(root, id)).expires })
      } else { say('正在撤销'); await revokeShare(root, id, settings.bucket); await record(id, { revoked: now() }) }
      say('正在检查链接')
      const ok = url && await online(url, action === 'push' ? 200 : 404)
      job.result = { id, url, checked: ok ? (action === 'push' ? '链接已能打开。' : '链接已失效。') : ok === false ? '链接状态与预期不符，请在浏览器里核对。' : '没能从这台电脑访问链接，请在浏览器里核对。' }
    }
    Object.assign(job, { state: 'done', step: '已完成' })
  } catch (e) { Object.assign(job, { state: 'failed', error: e.message }) }
  job.ended = now()
  await save()
  await rm(at(root, 'job.lock'), { force: true })
}

const previews = new Map()
/** 在本机打开分享包，访问检查与线上相同。随调用它的程序一起关闭。 */
export async function previewShare(root, id) {
  await cardOf(root, id)
  if (!previews.has(root)) {
    const server = createPreview(root).listen(0, '127.0.0.1')
    await once(server, 'listening')
    server.unref()
    previews.set(root, server.address().port)
  }
  return { id, url: `http://127.0.0.1:${previews.get(root)}/s/${id}/`, note: '只有这台电脑能打开，MCP 断开后失效。' }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename && process.argv[2] === 'run') await run(process.argv[3])
