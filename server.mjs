import http from 'node:http'
import {drive,driveView,storage} from './src/render/drive.js'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ASSET_LIMIT as maxAssetBytes, MODEL_LIMIT as maxModelBytes, PROJECT_LIMIT as maxProjectBytes,
  assetPath, ensureFolder, hasPrivateProject, requireFile, requireFolder
} from './server/files.mjs'
import { HOST, contentType, fromThisPage, isRead, programFiles, securityHeaders } from './server/web.mjs'
import { buildBlenderScene, exportBlenderGlb, getBlenderStatus, openInBlender } from './src/blender.js'
import { photoStatus, startPhoto, stopPhoto } from './src/render/photo-jobs.js'
import { clientOf, clientRoot, createClient, hubOf, listClients, updateClient, OWN } from './src/clients.js'
import { evidence, ledger, setRevisions, startShare } from './src/share/jobs.js'
import { generateBoqCsv, generateCadDxf, generateCadSvg } from './src/cad.js'
import { calibrateProjectDimensions } from './src/calibrate.js'
import { parseDxf } from './src/dxf-rooms.js'
import { askBudgetAI } from './src/budget-ai.js'
import { planFurnitureWithAI } from './src/furniture-ai.js'
import {
  importPolyHavenHdri, importPolyHavenTexture, searchBlenderKit, searchPolyHaven
} from './src/library.js'
import { collectModels, downloadModel, editModel, findModels, modelAsset, saveThumb, useModel } from './src/model-library.js'
import { planMepWithAI } from './src/mep-ai.js'
import { getPublicCloudConfig, saveCloudConfig } from './src/render/config.js'
import { enhanceRenderWithAI } from './src/render/enhance.js'
import { createRenderManager } from './src/render/manager.js'
import { collectProjectAssets, validateProject } from './src/validate.js'
import { analyzeFloorplanImage, auditFloorplanData } from './src/vision.js'

const appRoot = import.meta.dirname
const maxBackups = 20
const safeAssetName = /^[a-z0-9][a-z0-9_-]{0,95}\.(?:png|jpe?g|webp|pdf|dxf|glb|gltf|hdr|exr)$/i
const reservedAssetName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i

/** 读取并校验项目。有个人项目时优先用它，坏了就报错，不会悄悄换成示例。 */
export async function loadProject({ root = appRoot, example = false } = {}) {
  const source = example || !(await hasPrivateProject(root)) ? 'example' : 'private'
  const filename = example === 'tour' ? 'tour.json' : 'project.json'
  const folder = path.join(root, source)
  let raw, parsed
  try {
    await requireFolder(folder)
    await requireFile(path.join(folder, filename), maxProjectBytes)
    raw = await readFile(path.join(folder, filename), 'utf8')
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`无法读取 ${source}/${filename}：须是 4 MiB 以内、格式正确的 JSON 普通文件。`)
  }
  const project = validateProject(parsed, { repair: source === 'private' })
  const assets = collectProjectAssets(project)
  const checked = await Promise.allSettled(Array.from(assets, name => assetPath(folder, name)))
  if (checked.some(one => one.status === 'rejected')) {
    throw new Error(`${source}/assets 缺少项目引用的图纸、贴图或模型，或其中有文件过大、不是普通文件。`)
  }
  return { source, project, assets, revision: revisionOf(source, raw) }
}

/** 内容版本号。浏览器与 MCP 用它判断磁盘项目是否已被另一方更新。 */
const revisionOf = (source, raw) => source + '-' + createHash('sha256').update(raw).digest('hex').slice(0, 16)

// mkdir is atomic across processes, so the viewer and any number of MCP servers share one writer at a time.
async function withProjectLock(privateDir, task) {
  const lock = path.join(privateDir, '.project.lock')
  const deadline = Date.now() + 8000
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      const stat = await lstat(lock).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs > 30000) {
        await rm(lock, { recursive: true, force: true })
        continue
      }
      if (Date.now() > deadline) throw Object.assign(new Error('项目正被另一进程写入，请稍后重试。'), { status: 423 })
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try {
    return await task()
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}

/**
 * 校验、备份并原子替换个人项目。
 * expectedRevision 为读取时的版本号，磁盘内容已变化时以 409 拒绝，避免覆盖他人的更新。
 */
export async function savePrivateProject(input, { root = appRoot, expectedRevision = null } = {}) {
  const project = validateProject(input)
  const serialized = JSON.stringify(project, null, 2) + '\n'
  if (Buffer.byteLength(serialized) > maxProjectBytes) throw Error('格式化后的项目超过 4 MiB，请精简数据后再保存。')
  const privateDir = path.join(root, 'private')
  const assets = collectProjectAssets(project)
  if (assets.size > 0) {
    try {
      await Promise.all([...assets].map(name => assetPath(privateDir, name)))
    } catch {
      throw Error('检查 private/assets 中的图纸、贴图和模型，须存在且为合规大小的普通文件。')
    }
  }
  await ensureFolder(privateDir)
  const target = path.join(privateDir, 'project.json')
  await withProjectLock(privateDir, async () => {
    let existing = null
    try {
      await requireFile(target, maxProjectBytes)
      existing = await readFile(target, 'utf8')
    } catch (e) {
      if (e.code !== 'ENOENT') throw Error('private/project.json 须为普通文件，不能使用符号链接。')
    }
    if (expectedRevision) {
      const unchanged = existing === null
        ? expectedRevision.startsWith('example-')
        : expectedRevision === revisionOf('private', existing)
      if (!unchanged) throw Object.assign(new Error('项目已被其他程序更新，本次未写入。请载入最新版本后再保存。'), { status: 409, code: 'REVISION_CONFLICT' })
    }
    if (existing !== null) {
      const backupDir = path.join(privateDir, '.backups')
      await ensureFolder(backupDir)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      await copyFile(target, path.join(backupDir, 'project-' + stamp + '-' + randomUUID() + '.json'))
      const backups = (await readdir(backupDir))
        .filter(name => /^project-.*\.json$/.test(name))
        .sort()
      for (const stale of backups.slice(0, Math.max(0, backups.length - maxBackups))) {
        await rm(path.join(backupDir, stale), { force: true })
      }
    }
    await replaceFile(target, serialized)
  })
  // 用过的模型收进共用模型库。收不进去不影响保存。
  await collectModels(root, project).catch(() => {})
  return { source: 'private', project, assets, revision: revisionOf('private', serialized) }
}

async function replaceFile(target, text) {
  const temp = target + '.tmp-' + randomUUID()
  try {
    await writeFile(temp, text, { encoding: 'utf8', flag: 'wx', flush: true })
    await rename(temp, target)
  } finally {
    await rm(temp, { force: true })
  }
}

// ---- 方案库、历史备份与原始结构基准。HTTP 接口与 MCP 共用。 ----
const badRequest = message => Object.assign(new Error(message), { status: 400 })
const safeSlug = /^[a-z0-9][a-z0-9_-]{0,47}$/i
const safeBackup = /^(?:project|session)-[a-z0-9_.-]+\.json$/i

async function readStored(file, missing) {
  try {
    await requireFile(file, maxProjectBytes)
  } catch (e) {
    throw e.code === 'ENOENT' ? Object.assign(new Error(missing), { status: 404 }) : e
  }
  return JSON.parse(await readFile(file, 'utf8'))
}

async function describeStored(directory, names) {
  const rows = []
  for (const name of names) {
    const file = path.join(directory, name)
    const stat = await lstat(file).catch(() => null)
    if (!stat || !stat.isFile() || stat.size > maxProjectBytes) continue
    let title = '', roomCount = 0
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      title = String(parsed.title || '')
      roomCount = Array.isArray(parsed.rooms) ? parsed.rooms.length : 0
    } catch { /* keep the entry visible even if unreadable */ }
    rows.push({ file: name, size: stat.size, mtime: stat.mtime.toISOString(), title, roomCount })
  }
  return rows
}

export async function listBackups({ root = appRoot } = {}) {
  const directory = path.join(root, 'private', '.backups')
  const names = (await readdir(directory).catch(() => [])).filter(name => safeBackup.test(name)).sort().reverse()
  const recent = names.filter(name => name.startsWith('project-')).slice(0, maxBackups)
  return describeStored(directory, [...recent, ...names.filter(name => name.startsWith('session-'))])
}

export async function restoreBackup(file, options = {}) {
  if (typeof file !== 'string' || !safeBackup.test(file)) throw badRequest('备份文件名不合法。')
  const { root = appRoot } = options
  const parsed = await readStored(path.join(root, 'private', '.backups', file), '未找到该历史备份。')
  return savePrivateProject(parsed, options)
}

/** 智能体连续写入会挤掉轮转备份，因此会话首次写入前另存一份，保留最近 10 份。 */
export async function keepSessionBackup({ root = appRoot } = {}) {
  const privateDir = path.join(root, 'private')
  const source = path.join(privateDir, 'project.json')
  try {
    await requireFile(source, maxProjectBytes)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
  const directory = path.join(privateDir, '.backups')
  await ensureFolder(directory)
  const name = 'session-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8) + '.json'
  await copyFile(source, path.join(directory, name))
  const names = (await readdir(directory)).filter(n => /^session-.*\.json$/.test(n)).sort()
  for (const stale of names.slice(0, Math.max(0, names.length - 10))) await rm(path.join(directory, stale), { force: true })
  return name
}

export async function listProjects({ root = appRoot } = {}) {
  const directory = path.join(root, 'private', 'projects')
  const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.json') && safeSlug.test(name.slice(0, -5))).sort()
  return (await describeStored(directory, names)).map(row => {
    const slug = row.file.replace(/\.json$/i, '')
    return { slug, ...row, title: row.title || slug }
  })
}

export async function saveProjectAs(project, { root = appRoot, title, slug, overwrite = true } = {}) {
  title = String(title || project?.title || '未命名方案').trim().slice(0, 80)
  const normalized = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_')
  slug = safeSlug.test(normalized) ? normalized : 'plan_' + Date.now().toString(36)
  const valid = validateProject({ ...project, title })
  const directory = path.join(root, 'private', 'projects')
  await ensureFolder(path.join(root, 'private'))
  await ensureFolder(directory)
  const target = path.join(directory, slug + '.json')
  if (!overwrite && await lstat(target).catch(() => null)) throw Object.assign(new Error('方案 ' + slug + ' 已存在，请换标识或明确允许覆盖。'), { status: 409 })
  await replaceFile(target, JSON.stringify(valid, null, 2) + '\n')
  return { slug, title, roomCount: valid.rooms.length }
}

function projectFile(root, slug) {
  if (typeof slug !== 'string' || !safeSlug.test(slug)) throw badRequest('方案标识不合法。')
  return path.join(root, 'private', 'projects', slug + '.json')
}

export async function switchProject(slug, options = {}) {
  const parsed = await readStored(projectFile(options.root || appRoot, slug), '未找到该方案。')
  return savePrivateProject(parsed, options)
}

export async function deleteProject(slug, { root = appRoot } = {}) {
  const file = projectFile(root, slug)
  await requireFile(file, maxProjectBytes)
  await rm(file)
}

export async function loadBaseline({ root = appRoot } = {}) {
  try {
    return await readStored(path.join(root, 'private', 'baseline.json'), '')
  } catch {
    return null
  }
}

function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > limit) {
        reject(Object.assign(new Error('上传内容超过大小限制'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export async function savePrivateAsset(name, buffer, { root = appRoot } = {}) {
  if (typeof name !== 'string' || !safeAssetName.test(name) || reservedAssetName.test(name)) {
    throw Object.assign(new Error('素材文件名不合法，请使用英数字、短横线或下划线，并采用受支持的扩展名。'), { status: 400 })
  }
  const ext = path.extname(name).toLowerCase()
  const limit = ext === '.glb' || ext === '.gltf' ? maxModelBytes : maxAssetBytes
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > limit) {
    throw Object.assign(new Error('素材文件为空或超出大小限制。'), { status: 400 })
  }
  // 图纸先读一遍，读不了的不存。
  const dxf = ext === '.dxf' && parseDxf(buffer)
  const privateDir = path.join(root, 'private')
  const assetsDir = path.join(privateDir, 'assets')
  await ensureFolder(privateDir)
  await ensureFolder(assetsDir)
  const target = path.join(assetsDir, name)
  try {
    await requireFile(target, limit)
  } catch (e) {
    if (e.code !== 'ENOENT') throw Object.assign(new Error('目标路径不能是目录或符号链接。'), { status: 400 })
  }
  const temp = path.join(assetsDir, '.upload-' + process.pid + '-' + Date.now() + '-' + name)
  await writeFile(temp, buffer)
  await rename(temp, target)
  return { ok: true, file: name, size: buffer.length, url: '/assets/' + encodeURIComponent(name), ...(dxf && { dxf }) }
}

// 正在运行的项目窗口，按文件夹登记。同一位客户重复打开时用同一个。
const windows = new Map()

export async function createViewer({ root = appRoot, example = false, driveId, driveIO=storage() } = {}) {
  if(driveId)example=true
  const load=()=>driveId?driveView(driveId,driveIO):loadProject({root,example})
  let current = await load()
  const viewers=new Map()
  let idle
  function refreshIdle(){
    clearTimeout(idle)
    idle=setTimeout(()=>server.close(),30*60*1000)
    idle.unref()
  }
  const uploaded = new Set()
  const renderManager = createRenderManager({ root })
  let qaRunning = null
  const headers = securityHeaders(await readFile(path.join(appRoot, 'index.html'), 'utf8'))

  // External writers (MCP, editors) replace the file directly. Reload before any handler that reads `current`.
  const projectPath = path.join(root, 'private', 'project.json')
  const signature = async () => {
    const s = await lstat(projectPath).catch(() => null)
    return s ? [s.ino, s.size, s.mtimeMs].join(':') : 'none'
  }
  let seen = null
  async function syncCurrent() {
    if (example) return
    const now = await signature()
    if (now === seen) return
    current = await loadProject({ root })
    seen = now
  }

  const clients = new Set()
  let announced = null, watchTimer = null, polling = false, beat = 0
  const emit = (res, event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  async function watchProject() {
    if (polling) return
    polling = true
    try {
      const now = await signature()
      if (now !== announced) {
        announced = now
        try {
          await syncCurrent()
          for (const c of clients) emit(c, 'project', { revision: current.revision, source: current.source })
        } catch (err) {
          for (const c of clients) emit(c, 'invalid', { error: err.message })
        }
      }
      if (++beat % 40 === 0) for (const c of clients) c.write(': keep-alive\n\n')
    } finally {
      polling = false
    }
  }
  // Poll one stat while a page is connected. Unlike fs.watch this survives atomic renames on every platform.
  async function subscribe(req, res) {
    if (clients.size >= 16) {
      res.writeHead(503)
      return res.end()
    }
    const now = await signature()
    await syncCurrent().catch(() => {})
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' })
    res.write('retry: 2000\n')
    emit(res, 'project', { revision: current.revision, source: current.source })
    if (!clients.size) announced = now
    clients.add(res)
    watchTimer ??= setInterval(() => watchProject().catch(() => {}), 600)
    res.on('close', () => {
      clients.delete(res)
      if (!clients.size) {
        clearInterval(watchTimer)
        watchTimer = null
      }
    })
  }
  const readsCurrent = new Set(['/api/project/calibrate', '/api/cad/export', '/api/baseline', '/api/projects/save-as',
    '/api/mep/plan', '/api/furniture/plan'])

  const server = http.createServer(async (req, res) => {
    for (const name in headers) res.setHeader(name, headers[name])
    const send = (status, body, type = '.txt') => {
      res.statusCode = status
      res.setHeader('Content-Type', contentType(type) || contentType('.txt'))
      res.end(body)
    }
    if (!fromThisPage(req)) return send(403, '仅限本机页面访问')
    const [url] = req.url.split('?', 1)

    if(driveId){
      refreshIdle()
      if (!isRead(req.method)) return send(405, '只读')
      if(!programFiles.has(url)&&!['/','/api/project','/api/events'].includes(url)&&!url.startsWith('/assets/'))return send(404,'Not found')
      if(url.startsWith('/assets/')){
        const name=url.slice(8)
        if(!current.assets.has(name))return send(404,'Not found')
        res.setHeader('Content-Type',contentType(name)||'application/octet-stream')
        if(req.method==='HEAD')return res.end()
        try{return await current.stream(name,res)}catch{if(!res.headersSent&&!res.destroyed)return send(502,'Drive unavailable');res.destroy();return}
      }
    }
    if (!example && req.method === 'GET' && url.startsWith('/client/')) {
      try {
        const target = await clientRoot(root, url.slice(8))
        if (!windows.has(target)) {
          const opening = createViewer({ root: target }).then(async child => {
            await new Promise((resolve, reject) => child.once('error', reject).listen(0, HOST, resolve))
            server.once('close', () => { child.close(); child.closeAllConnections() })
            return child
          })
          windows.set(target, opening)
          opening.catch(() => windows.delete(target))
        }
        res.writeHead(302, { Location: `http://${HOST}:${(await windows.get(target)).address().port}/` })
        return res.end()
      } catch (err) { return send(err.status || 500, '无法打开这位客户的项目：' + err.message) }
    }
    if (url === '/api/clients' && ['GET', 'POST', 'PUT'].includes(req.method)) {
      const reply = (status, data) => send(status, JSON.stringify(data), '.json')
      if (example) return req.method === 'GET' ? reply(200, { here: null, clients: [], links: [], jobs: [], reminders: [] }) : reply(405, { error: '示例只读。' })
      try {
        if (req.method === 'GET') return reply(200, { here: root === hubOf(root) ? OWN : path.basename(root), clients: await listClients(root), ...await ledger(root) })
        if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) return reply(415, { error: '需要 JSON' })
        const input = JSON.parse((await readBuffer(req, 8192)).toString('utf8')) || {}
        if (req.method === 'PUT') return reply(200, await updateClient(root, input.id, input))
        if (input.action === 'create') return reply(201, await createClient(root, { name: input.name, note: input.note, revisions: input.revisions }))
        if (!['extend', 'revoke', 'clean', 'sync', 'evidence', 'revisions'].includes(input.action)) return reply(400, { error: '没有这个操作。' })
        const target = await clientRoot(root, input.client)
        if (input.action === 'revisions') return reply(200, await setRevisions(target, { id: input.id, revisions: input.revisions }))
        if (input.action === 'evidence') return reply(200, await evidence(target, input.id))
        if (input.action === 'sync') return reply(202, { job: await startShare(target, 'sync', {}) })
        return reply(202, { job: await startShare(target, input.action, input.action === 'clean' ? { ids: [String(input.id)] } : { id: String(input.id), ...(input.action === 'extend' && { days: input.days }) }) })
      } catch (err) { return reply(err.status || 400, { error: err.message || '操作失败。' }) }
    }
    if(!example&&req.method==='GET'&&url.startsWith('/drive/')){
      try{
        const id=url.slice(7)
        if(!/^[a-f0-9-]{36}$/.test(id))throw Error('无效快照')
        if(!viewers.has(id)){
          if(viewers.size>=8)throw Error('请关闭闲置查看器')
          const child=await createViewer({root,driveId:id,driveIO})
          await new Promise((resolve,reject)=>child.once('error',reject).listen(0,HOST,resolve))
          child.once('close',()=>viewers.delete(id))
          viewers.set(id,child)
        }
        res.writeHead(302,{Location:'http://'+HOST+':'+viewers.get(id).address().port+'/'})
        return res.end()
      }catch{return send(502,'无法打开 Drive 项目，请检查授权、项目和素材清单')}
    }
    if(!example&&req.method==='GET'&&url.startsWith('/drive-image/')){
      const [, ,id,name]=url.split('/')
      try{
        const rows=await drive(root,{action:'drive_files',driveId:id},load,driveIO)
        if(!rows.some(r=>r.file===name))return send(404,'Not found')
        res.setHeader('Content-Type',contentType(name))
        return await driveIO.stream(rows.find(r=>r.file===name).path,res)
      }catch{if(!res.headersSent&&!res.destroyed)return send(502,'Drive unavailable');res.destroy();return}
    }
    if(!example&&req.method==='POST'&&url==='/api/drive'){
      try{
        if(req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('需要 JSON')
        const a=JSON.parse((await readBuffer(req,16384)).toString('utf8'))
        const result=await drive(root,a,load,driveIO)
        return send(200,JSON.stringify({result}),'.json')
      }catch(err){return send(400,JSON.stringify({error:err.message}),'.json')}
    }

    if (req.method === 'GET' && url === '/api/events') {
      // 204 tells EventSource to stop reconnecting. The fictional samples never change.
      return example ? send(204, '') : subscribe(req, res)
    }
    if (readsCurrent.has(url)) {
      try {
        await syncCurrent()
      } catch (err) {
        return send(409, JSON.stringify({ error: err.message }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/assets') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法上传素材。' }), '.json')
      const rawName = String(req.headers['x-asset-name'] || '').trim()
      const ext = path.extname(rawName).toLowerCase()
      const limit = ext === '.glb' || ext === '.gltf' ? maxModelBytes : maxAssetBytes
      try {
        const buffer = await readBuffer(req, limit)
        const saved = await savePrivateAsset(rawName, buffer, { root })
        uploaded.add(saved.file)
        return send(200, JSON.stringify(saved), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '上传素材失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/floorplan/analyze') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法执行自动识图。' }), '.json')
      try {
        const raw = (await readBuffer(req, 256 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await analyzeFloorplanImage({
          root,
          file: String(opts.file || ''),
          materials: current.project?.materials || null
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '自动识图失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/floorplan/audit') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const audited = auditFloorplanData(payload, { materials: payload.materials || current.project?.materials || null })
        return send(200, JSON.stringify({ ok: true, ...audited }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '尺寸核验失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/library/polyhaven') {
      try {
        const qs = new URL(req.url, 'http://127.0.0.1').searchParams
        const result = await searchPolyHaven({
          type: qs.get('type') || 'textures',
          query: qs.get('q') || '',
          limit: Number(qs.get('limit') || 18)
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 502, JSON.stringify({ error: err.message || 'Poly Haven 查询失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/library/polyhaven/apply') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法下载在线素材。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const type = String(opts.type || 'textures')
        let result
        if (type === 'textures') {
          result = await importPolyHavenTexture({
            root,
            assetId: opts.assetId,
            surface: opts.surface || 'wall',
            name: opts.name || ''
          })
          if (result.maps?.diffuse) uploaded.add(result.maps.diffuse)
        } else if (type === 'hdris') {
          result = await importPolyHavenHdri({ root, assetId: opts.assetId, resolution: opts.resolution || '2k' })
          if (result.file) uploaded.add(result.file)
        } else if (type === 'models') {
          result = await downloadModel(root, 'polyhaven', { assetId: opts.assetId, name: opts.name || '' })
          if (result.file) uploaded.add(result.file)
        } else {
          return send(400, JSON.stringify({ error: '不支持的 Poly Haven 素材类型。' }), '.json')
        }
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '下载 Poly Haven 素材失败。' }), '.json')
      }
    }

    if (url.startsWith('/api/library/models')) {
      // 示例模式不显示个人内容。
      if (example) return isRead(req.method) ? send(200, JSON.stringify({ provider: 'library', total: 0, items: [], types: {}, skipped: [] }), '.json') : send(405, JSON.stringify({ error: '示例模式为只读，无法使用共用模型库。' }), '.json')
      try {
        const name = url.slice('/api/library/models/'.length)
        if (req.method === 'GET' && url === '/api/library/models') {
          const qs = new URL(req.url, 'http://127.0.0.1').searchParams
          return send(200, JSON.stringify(await findModels(root, { query: qs.get('q') || '', type: qs.get('type') || undefined, hidden: qs.get('hidden') === 'true', limit: 200 })), '.json')
        }
        if (req.method === 'GET') return send(200, await readFile(await modelAsset(root, name)), path.extname(name))
        if (req.method === 'POST' && name.endsWith('.jpg')) {
          await saveThumb(root, name.slice(0, -4), await readBuffer(req, 2 ** 19))
          return send(200, '{"ok":true}', '.json')
        }
        const opts = JSON.parse((await readBuffer(req, 64 * 1024)).toString('utf8') || '{}')
        if (req.method === 'POST' && name === 'use') {
          const result = await useModel(root, opts.id)
          uploaded.add(result.file)
          return send(200, JSON.stringify(result), '.json')
        }
        if (req.method === 'POST' && name === 'edit') return send(200, JSON.stringify(await editModel(root, opts.id, { name: opts.name, hidden: opts.hidden })), '.json')
        return send(404, JSON.stringify({ error: '没有这个接口。' }), '.json')
      } catch (err) { return send(err.status || 400, JSON.stringify({ error: err.message || '共用模型库出错。' }), '.json') }
    }

    if (req.method === 'GET' && url === '/api/library/blenderkit') {
      try {
        const qs = new URL(req.url, 'http://127.0.0.1').searchParams
        const result = await searchBlenderKit({
          query: qs.get('q') || 'sofa',
          assetType: qs.get('type') || 'model',
          freeOnly: qs.get('free') !== 'false',
          limit: Number(qs.get('limit') || 16)
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 502, JSON.stringify({ error: err.message || 'BlenderKit 查询失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/library/blenderkit/import') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法下载 BlenderKit 模型。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await downloadModel(root, 'blenderkit', {
          license: opts.license,
          author: opts.author,
          assetId: opts.assetId,
          downloadUrl: opts.downloadUrl,
          name: opts.name || '',
          dimensions: opts.dimensions
        })
        if (result.file) uploaded.add(result.file)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '导入 BlenderKit 模型失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/blender/status') {
      const status = await getBlenderStatus({ root })
      return send(200, JSON.stringify(status), '.json')
    }

    if (req.method === 'POST' && url === '/api/blender/build') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，请先保存为个人项目再调用 Blender。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await buildBlenderScene({ root, exportGlb: Boolean(opts.exportGlb) })
        if (result.glbFile) uploaded.add(result.glbFile)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || 'Blender 建模失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/blender/export-glb') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await exportBlenderGlb({ root, collection: String(opts.collection || '') })
        if (result.file) uploaded.add(result.file)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '导出 GLB 失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/blender/open') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const result = await openInBlender({ root })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '打开 Blender 失败。' }), '.json')
      }
    }

    if (url === '/api/photo' && ['GET', 'POST', 'DELETE'].includes(req.method)) {
      if (example) return send(req.method === 'GET' ? 200 : 405, JSON.stringify({ ready: false, reason: '示例只读。', error: '示例只读。', zones: [], job: null }), '.json')
      try {
        if (req.method === 'GET') return send(200, JSON.stringify(await photoStatus(root)), '.json')
        if (req.method === 'DELETE') return send(200, JSON.stringify({ job: await stopPhoto(root) }), '.json')
        if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) throw Object.assign(Error('需要 JSON'), { status: 415 })
        const { zones } = JSON.parse((await readBuffer(req, 4096)).toString('utf8') || '{}')
        if (zones !== undefined && !(Array.isArray(zones) && zones.every(z => typeof z === 'string'))) throw Object.assign(Error('楼层无效。'), { status: 400 })
        return send(202, JSON.stringify({ job: await startPhoto(root, zones) }), '.json')
      } catch (err) { return send(err.status || 500, JSON.stringify({ error: err.message || '照片级更新失败。' }), '.json') }
    }

    if (req.method === 'GET' && url === '/api/render/backends') {
      const backends = await renderManager.listBackends()
      return send(200, JSON.stringify({ backends }), '.json')
    }

    if (req.method === 'GET' && url === '/api/render/config') {
      if (example) return send(200, JSON.stringify({ config: {} }), '.json')
      const config = await getPublicCloudConfig({ root })
      return send(200, JSON.stringify({ config }), '.json')
    }

    if (req.method === 'PUT' && url === '/api/render/config') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法保存云端配置。' }), '.json')
      if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        return send(415, JSON.stringify({ error: '仅接收 application/json 内容。' }), '.json')
      }
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8')
        const patch = JSON.parse(raw)
        const config = await saveCloudConfig(patch, { root })
        const backends = await renderManager.listBackends()
        return send(200, JSON.stringify({ ok: true, config, backends }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '保存云端配置失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/render/flow') {
      if (example) return send(405, JSON.stringify({error:'示例只读'}), '.json')
      try {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error('需要 JSON')
        const input=JSON.parse((await readBuffer(req,16384)).toString('utf8'))
        const {flow}=await import('./src/render/flow.js')
        const result=await flow(root,input)
        for(const entry of Array.isArray(result)?result:[result])if(entry.file)uploaded.add(entry.file)
        return send(200,JSON.stringify({result}),'.json')
      } catch(err) { return send(400,JSON.stringify({error:err.message}),'.json') }
    }

    if (req.method === 'POST' && url === '/api/render/walk') {
      if (example) return send(405, JSON.stringify({error:'示例只读'}), '.json')
      try {
        if (!req.headers['content-type']?.startsWith('application/json')) throw Error('需要 JSON')
        const opts = JSON.parse((await readBuffer(req, 8192)).toString('utf8'))
        const { createStore } = await import('./mcp/store.mjs')
        const { walkJobs } = await import('./src/render/walk-jobs.js')
        const result = await walkJobs(createStore({root}))(opts)
        return send(200, JSON.stringify({result}), '.json')
      } catch (err) { return send(400, JSON.stringify({error:err.message}), '.json') }
    }

    if (req.method === 'POST' && url === '/api/render/qa') {
      if (example) return send(405, JSON.stringify({ error: '示例只读' }), '.json')
      try {
        if (!req.headers['content-type']?.startsWith('application/json')) throw Error('需要 JSON')
        const opts = JSON.parse((await readBuffer(req, 4096)).toString('utf8') || '{}')
        if (qaRunning) throw Object.assign(Error('上一次体检还没结束，请稍候。'), { status: 409 })
        const { createStore } = await import('./mcp/store.mjs')
        const { assetQa } = await import('./src/render/asset-qa.js')
        const { project } = await createStore({ root }).view(['A', 'B'].includes(opts.scheme) ? opts.scheme : undefined)
        qaRunning = assetQa({ root, project, scene: opts.scene !== false })
        const result = await qaRunning.finally(() => { qaRunning = null })
        return send(200, JSON.stringify({ result }), '.json')
      } catch (err) { return send(err.status || 400, JSON.stringify({ error: err.message }), '.json') }
    }

    if (req.method === 'GET' && url === '/api/render/jobs') {
      if (example) return send(200, JSON.stringify({ jobs: [] }), '.json')
      const jobs = await renderManager.listJobs()
      return send(200, JSON.stringify({ jobs }), '.json')
    }

    if (req.method === 'POST' && url === '/api/render/jobs') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法提交渲染任务。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const job = await renderManager.submitJob(opts)
        return send(202, JSON.stringify({ ok: true, job }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '提交渲染任务失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/render/enhance') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法执行 AI 写实精修。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await enhanceRenderWithAI({
          root,
          sourceRenderFile: String(opts.sourceRenderFile || ''),
          referenceAssetFile: String(opts.referenceAssetFile || ''),
          referenceAssetFiles: Array.isArray(opts.referenceAssetFiles) ? opts.referenceAssetFiles.slice(0, 3).map(String) : [],
          style: opts.style ? String(opts.style) : undefined,
          customPrompt: String(opts.customPrompt || '')
        })
        const nowIso = new Date().toISOString()
        const job = await renderManager.recordExternalJob({
          id: result.id,
          backend: 'ai-enhance',
          backendName: 'AI 照片级写实精修 (' + result.model + ')',
          engine: 'photo',
          samples: 1,
          width: 1280,
          height: 720,
          denoise: true,
          camera: opts.camera || result.sourceRenderFile,
          status: 'completed',
          progress: 100,
          stage: 'AI 精修完成',
          device: result.styleLabel,
          outputFile: result.outputFile,
          outputUrl: result.outputUrl,
          error: null,
          createdAt: nowIso,
          finishedAt: nowIso,
          durationMs: result.durationMs
        })
        return send(200, JSON.stringify({ ok: true, job, result }), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || 'AI 照片级写实精修失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/render/cancel') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const resObj = await renderManager.cancelJob(String(opts.id || ''))
        return send(resObj.ok ? 200 : 404, JSON.stringify(resObj), '.json')
      } catch (err) {
        return send(400, JSON.stringify({ error: err.message || '取消任务失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/mep/plan') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const targetProj = payload.project && Array.isArray(payload.project.rooms) ? payload.project : current.project
        const result = await planMepWithAI({
          root,
          project: targetProj,
          brief: String(payload.brief || ''),
          preferAI: payload.preferAI !== false
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || 'AI 水电规划失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/budget/ai') {
      if (example) return send(405, JSON.stringify({ error: '示例项目不调用 AI。' }), '.json')
      try {
        const { project, city, brief } = JSON.parse((await readBuffer(req, maxProjectBytes)).toString('utf8'))
        return send(200, JSON.stringify(await askBudgetAI({ root, project: validateProject(project), city, brief })), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || 'AI 核算没有完成。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/furniture/plan') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const targetProj = payload.project && Array.isArray(payload.project.rooms) ? payload.project : current.project
        const result = await planFurnitureWithAI({
          root,
          project: targetProj,
          roomId: String(payload.roomId || ''),
          brief: String(payload.brief || ''),
          preferAI: payload.preferAI !== false
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || 'AI 家具布局规划失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/project/calibrate') {
      try {
        const raw = (await readBuffer(req, 512 * 1024)).toString('utf8').trim()
        const spec = raw ? JSON.parse(raw) : {}
        const result = calibrateProjectDimensions(current.project, spec)
        if (spec.apply) {
          if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法写入本地项目。' }), '.json')
          if (!result.ok) {
            return send(400, JSON.stringify({ error: result.validationError || result.conflicts[0] || '尺寸校正存在冲突。', result }), '.json')
          }
          current = await savePrivateProject(result.project, { root, expectedRevision: current.revision })
          return send(200, JSON.stringify({ ok: true, saved: true, project: current.project, result }), '.json')
        }
        return send(200, JSON.stringify({ ok: result.ok, saved: false, result }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '尺寸联动校正失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/cad/export') {
      try {
        const query = new URL(req.url, 'http://localhost').searchParams
        const format = (query.get('format') || 'dxf').toLowerCase()
        const sheet = query.get('sheet') || 'all'
        const lvParam = query.get('level')
        const level = lvParam !== null && lvParam !== '' && Number.isFinite(Number(lvParam)) ? Number(lvParam) : null
        const paperScale = Number(query.get('scale') || 50)
        const wallThicknessMm = Number(query.get('wall') || 180)
        const theme = query.get('theme') === 'blueprint' ? 'blueprint' : 'light'
        const elevationRoomId = query.get('room') || null
        const baseline = example ? null : await loadBaseline({ root })
        const opts = { sheet, level, paperScale, wallThicknessMm, theme, elevationRoomId, baseline }
        const tag = `${sheet}${level == null ? '_all' : '_L' + level}`
        if (format === 'svg') {
          const svg = generateCadSvg(current.project, opts)
          res.setHeader('Content-Disposition', `attachment; filename="villa-canvas-${tag}.svg"`)
          return send(200, svg, '.svg')
        }
        if (format === 'csv' || format === 'boq') {
          const csv = generateBoqCsv(current.project, { level })
          res.setHeader('Content-Disposition', `attachment; filename="villa-canvas-boq-${level == null ? 'all' : 'L' + level}.csv"`)
          return send(200, csv, '.csv')
        }
        const dxf = generateCadDxf(current.project, opts)
        res.setHeader('Content-Disposition', `attachment; filename="villa-canvas-${tag}.dxf"`)
        return send(200, dxf, '.dxf')
      } catch (err) {
        return send(400, JSON.stringify({ error: err.message || '生成 CAD 施工图失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/baseline') {
      if (example) return send(200, JSON.stringify({ exists: false, baseline: null }), '.json')
      const baseline = await loadBaseline({ root })
      return send(200, JSON.stringify({ exists: Boolean(baseline), baseline }), '.json')
    }

    if (req.method === 'POST' && url === '/api/baseline') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法锁定原始结构基准。' }), '.json')
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : current.project
        const valid = validateProject(payload)
        const privateDir = path.join(root, 'private')
        await ensureFolder(privateDir)
        await replaceFile(path.join(privateDir, 'baseline.json'), JSON.stringify(valid, null, 2) + '\n')
        return send(200, JSON.stringify({ ok: true, roomCount: valid.rooms.length }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '锁定原始结构失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/projects') {
      if (example) return send(200, JSON.stringify({ projects: [] }), '.json')
      try {
        return send(200, JSON.stringify({ projects: await listProjects({ root }) }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '读取方案库失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/save-as') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法另存方案。' }), '.json')
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const saved = await saveProjectAs(body.project || current.project, { root, title: body.title, slug: body.slug })
        return send(200, JSON.stringify({ ok: true, ...saved }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '另存方案失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/switch') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法切换方案。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const slug = String(body.slug || '')
        current = await switchProject(slug, { root })
        res.setHeader('X-Room-Revision', current.revision)
        return send(200, JSON.stringify({ ok: true, project: current.project, slug }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '切换方案失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/delete') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const slug = String(body.slug || '')
        await deleteProject(slug, { root })
        return send(200, JSON.stringify({ ok: true, deleted: slug }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '删除方案失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/backups') {
      if (example) return send(200, JSON.stringify({ backups: [] }), '.json')
      try {
        return send(200, JSON.stringify({ backups: await listBackups({ root }) }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '读取历史备份失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/backups/restore') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法恢复备份。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const file = String(body.file || '')
        current = await restoreBackup(file, { root })
        res.setHeader('X-Room-Revision', current.revision)
        return send(200, JSON.stringify({ ok: true, project: current.project, restored: file }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '恢复历史备份失败。' }), '.json')
      }
    }

    if (req.method === 'PUT' && url === '/api/project') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法写入本地项目。' }), '.json')
      if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        return send(415, JSON.stringify({ error: '仅接收 application/json 内容。' }), '.json')
      }
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8')
        let parsed
        try { parsed = JSON.parse(raw) } catch { return send(400, JSON.stringify({ error: 'JSON 格式无效。' }), '.json') }
        current = await savePrivateProject(parsed, { root, expectedRevision: String(req.headers['if-match'] || '') || null })
        res.setHeader('X-Room-Revision', current.revision)
        return send(200, JSON.stringify({ ok: true, source: current.source, project: current.project }), '.json')
      } catch (err) {
        const status = err.status || 400
        if (status === 409) {
          const latest = await loadProject({ root }).catch(() => null)
          if (latest) res.setHeader('X-Room-Revision', latest.revision)
        }
        return send(status, JSON.stringify({ error: err.message || '保存失败。' }), '.json')
      }
    }

    if (!isRead(req.method)) return send(405, '只读')
    if (url === '/') return send(200, await readFile(path.join(appRoot, 'index.html')), '.html')
    if (url === '/api/project') {
        if (example) res.setHeader('X-Room-Read-Only','1')
      try {
        current = await load()
        const client = example ? null : await clientOf(root)
        res.setHeader('X-Room-Revision', current.revision)
        return send(200, JSON.stringify({ project: current.project, source: current.source, ...(client && { client }) }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '加载本地项目失败。' }), '.json')
      }
    }
    // 程序文件、项目清单里的素材、照片级数据与效果图，除此之外都当作不存在。
    async function locate() {
      if (programFiles.has(url)) return path.join(appRoot, programFiles.get(url))
      const [, area, name, extra] = url.split('/')
      if (!name || extra !== undefined) return null
      if (area === 'assets') {
        const owner = current.assets.has(name) ? current.source : !example && uploaded.has(name) ? 'private' : null
        if (!owner) return null
        const folder = path.join(root, owner)
        await requireFolder(folder)
        return assetPath(folder, name)
      }
      if (example) return null
      if (area === 'photo' && /^[a-z0-9_]{1,40}\.(json|glb|bin)$/i.test(name)) {
        const folder = path.join(root, 'private', 'photo-walk')
        await requireFolder(folder)
        await requireFile(path.join(folder, name), 512 * 1024 * 1024)
        return path.join(folder, name)
      }
      if (area === 'narration' && (name === 'index.json' || /^[a-f0-9]{20}\.m4a$/.test(name))) {
        const folder = path.join(root, 'private', 'narration')
        await requireFolder(folder)
        await requireFile(path.join(folder, name), 8 * 1024 * 1024)
        return path.join(folder, name)
      }
      return area === 'renders' ? renderManager.resolveRenderFile(name) : null
    }
    // 失败原因可能含本机路径，对外只说没有找到。
    const found = await locate().then(async file => file && { file, body: await readFile(file) }).catch(() => null)
    return found ? send(200, found.body, found.file) : send(404, '没有这个文件')
  })
  if (driveId) refreshIdle()
  if (!example) {
    server.once('listening', () => { if (!windows.has(root)) windows.set(root, Promise.resolve(server)) })
    server.once('close', async () => { if (await windows.get(root)?.catch(() => null) === server) windows.delete(root) })
  }
  server.once('close', () => {
    clearTimeout(idle)
    for (const child of viewers.values()) child.close()
  })
  return server
}

async function runFromTerminal(flags) {
  const example = flags.has('--tour') ? 'tour' : flags.has('--example')
  if (flags.has('--check')) {
    const { project, source } = await loadProject({ example })
    const parts = [source, `${project.rooms.length} 个房间`, `${project.materials.length} 种材质`, `${project.routes.length} 条线路`]
    if (project.items?.length) parts.push(`${project.items.length} 件模型`)
    return console.log(parts.join(' · '))
  }
  const port = +(process.env.PORT || 4178)
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error('PORT 须是 1–65535 的整数')
  const server = await createViewer({ example })
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject).listen(port, HOST))
    .catch(() => { throw new Error(`端口 ${port} 无法使用，可换一个 PORT 再启动。`) })
  console.log(`Villa Canvas 已启动：http://${HOST}:${port}`)
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  await runFromTerminal(new Set(process.argv.slice(2))).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
