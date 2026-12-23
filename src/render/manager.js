import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildBlenderScene } from '../blender.js'
import { colabCliBackend } from './colab-cli.js'
import { colabDriveBackend } from './colab-drive.js'
import { localMetalBackend } from './local-metal.js'
import { modalBackend } from './modal.js'
import { runpodBackend } from './runpod.js'

const safeRenderPng = /^[a-z0-9][a-z0-9_-]{0,95}\.png$/i
const maxJobs = 50

async function ensureOrdinaryDir(dir) {
  try {
    const s = await lstat(dir)
    if (!s.isDirectory()) throw new Error('渲染目录不能是文件或符号链接')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    await mkdir(dir, { recursive: true })
  }
}

async function fileExists(filePath) {
  try {
    const s = await lstat(filePath)
    return s.isFile()
  } catch {
    return false
  }
}

/** 局部试渲区域：[x0, y0, x1, y1]，0–1，左上为原点；全图返回 null。 */
export function normalizeRegion(region) {
  if (region == null || region === '') return null
  const bad = () => Object.assign(new Error('局部区域须为 [x0, y0, x1, y1]，取 0–1，且宽高不小于 0.02。'), { status: 400 })
  if (!Array.isArray(region) || region.length !== 4) throw bad()
  const r = region.map(Number)
  if (r.some(v => !Number.isFinite(v))) throw bad()
  const [x0, y0, x1, y1] = r.map(v => Math.round(v * 10000) / 10000)
  if (!(x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1 && x1 - x0 >= 0.02 && y1 - y0 >= 0.02)) throw bad()
  if (x0 === 0 && y0 === 0 && x1 === 1 && y1 === 1) return null
  return [x0, y0, x1, y1]
}

export function createRenderManager({ root, backends = null } = {}) {
  const registry = new Map()
  const defaults = backends || [
    localMetalBackend,
    modalBackend,
    runpodBackend,
    colabCliBackend,
    colabDriveBackend
  ]
  for (const b of defaults) registry.set(b.id, b)

  const rendersDir = path.join(root, 'private', 'renders')
  const jobsFile = path.join(rendersDir, 'jobs.json')
  const activeControllers = new Map()
  // The viewer and MCP servers share jobs.json. Each process owns the jobs it started and keeps the rest as stored.
  const own = new Map()
  let jobs = []

  function ownerAlive(job) {
    if (!Number.isInteger(job.pid) || job.pid === process.pid) return false
    try {
      process.kill(job.pid, 0)
      return true
    } catch (e) {
      return e.code === 'EPERM'
    }
  }

  async function loadJobs() {
    let stored = []
    try {
      const s = await lstat(jobsFile)
      const parsed = s.isFile() ? JSON.parse(await readFile(jobsFile, 'utf8')) : []
      if (Array.isArray(parsed)) stored = parsed
    } catch { /* no history yet */ }
    const known = new Set(stored.map(j => j.id))
    jobs = [...[...own.values()].filter(j => !known.has(j.id)).reverse(), ...stored.map(j => own.get(j.id) ||
      ((j.status === 'running' || j.status === 'queued') && !ownerAlive(j)
        ? { ...j, status: 'failed', error: '服务重启中断了未完成的渲染任务。' }
        : j))]
    return jobs
  }

  let writing = Promise.resolve()
  function saveJobs() {
    writing = writing.catch(() => {}).then(writeJobs)
    return writing
  }

  async function writeJobs() {
    await ensureOrdinaryDir(path.join(root, 'private'))
    await ensureOrdinaryDir(rendersDir)
    const trimmed = (await loadJobs()).slice(0, maxJobs)
    const tmp = path.join(rendersDir, '.jobs-' + process.pid + '-' + Date.now() + '.tmp')
    await writeFile(tmp, JSON.stringify(trimmed, null, 2) + '\n', 'utf8')
    await rename(tmp, jobsFile)
  }

  function registerBackend(backend) {
    registry.set(backend.id, backend)
  }

  async function listBackends() {
    const out = []
    for (const backend of registry.values()) {
      const status = await backend.detect({ root }).catch(err => ({
        available: false,
        reason: err.message || '检测失败'
      }))
      out.push({
        id: backend.id,
        name: backend.name,
        kind: backend.kind,
        description: backend.description,
        ...status
      })
    }
    return out
  }

  async function listJobs() {
    await loadJobs()
    return jobs
  }

  function normalizeParams(raw = {}) {
    const backendId = String(raw.backend || 'local-metal')
    if (!registry.has(backendId)) throw Object.assign(new Error('不支持的渲染后端。'), { status: 400 })
    const engine = raw.engine === 'eevee' ? 'eevee' : 'cycles'
    const samples = Number.isInteger(raw.samples) ? raw.samples : Number(raw.samples || 64)
    if (!Number.isInteger(samples) || samples < 1 || samples > 4096) {
      throw Object.assign(new Error('采样数须为 1 至 4096 之间的整数。'), { status: 400 })
    }
    const width = Number.isInteger(raw.width) ? raw.width : Number(raw.width || 1280)
    const height = Number.isInteger(raw.height) ? raw.height : Number(raw.height || 720)
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 128 || width > 7680 || height < 128 || height > 7680) {
      throw Object.assign(new Error('分辨率须在 128 至 7680 像素之间。'), { status: 400 })
    }
    const camera = raw.camera ? String(raw.camera).trim() : ''
    if (camera && !/^[a-z0-9_-]{1,64}$/i.test(camera)) {
      throw Object.assign(new Error('相机 ID 格式不合法。'), { status: 400 })
    }
    if (raw.projection && !['panorama', 'perspective'].includes(raw.projection)) {
      throw Object.assign(new Error('画面类型只能是 perspective 或 panorama。'), { status: 400 })
    }
    const projection = raw.projection === 'panorama' ? 'panorama' : 'perspective'
    if (projection === 'panorama') {
      if (engine !== 'cycles') throw Object.assign(new Error('360° 全景只支持 Cycles。'), { status: 400 })
      if (width !== height * 2) throw Object.assign(new Error('360° 全景的宽须为高的 2 倍，例如 4096×2048。'), { status: 400 })
    }
    const region = normalizeRegion(raw.region)
    const baseJob = raw.baseJob ? String(raw.baseJob) : ''
    if (baseJob && !/^job_[a-z0-9_]{1,40}$/i.test(baseJob)) throw Object.assign(new Error('原图任务 ID 不合法。'), { status: 400 })
    return {
      ...(region ? { region } : {}),
      ...(region && baseJob ? { baseJob } : {}),
      projection,
      backend: backendId,
      engine,
      samples,
      width,
      height,
      denoise: raw.denoise !== false,
      camera,
      autoBuild: Boolean(raw.autoBuild)
    }
  }

  async function submitJob(rawParams) {
    const params = normalizeParams(rawParams)
    const backend = registry.get(params.backend)
    const detection = await backend.detect({ root })
    if (!detection.available) {
      throw Object.assign(new Error(detection.reason || `后端 ${backend.name} 当前不可用。`), { status: 501 })
    }

    const id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
    const outputFile = 'render_' + id + '.png'
    const job = {
      id,
      backend: params.backend,
      backendName: backend.name,
      engine: params.engine,
      samples: params.samples,
      width: params.width,
      height: params.height,
      denoise: params.denoise,
      camera: params.camera || '',
      projection: params.projection,
      ...(params.region ? { region: params.region } : {}),
      ...(params.baseJob ? { baseJob: params.baseJob } : {}),
      status: 'queued',
      progress: 0,
      stage: '排队中…',
      device: '',
      outputFile: null,
      outputUrl: null,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: 0,
      pid: process.pid
    }
    own.set(id, job)
    await saveJobs()

    const controller = new AbortController()
    activeControllers.set(id, controller)
    const startedAt = Date.now()

    ;(async () => {
      try {
        job.status = 'running'
        let savedAt = 0
        const blendPath = path.join(root, 'private', 'scene.blend')
        if (params.autoBuild || !(await fileExists(blendPath))) {
          job.stage = '正在自动同步生成 scene.blend…'
          job.progress = 3
          await buildBlenderScene({ root, exportGlb: false })
        }
        await ensureOrdinaryDir(rendersDir)
        const outputPath = path.join(rendersDir, outputFile)
        const result = await backend.run(job, {
          root,
          blendPath,
          outputPath,
          signal: controller.signal,
          onProgress(patch) {
            if (typeof patch.progress === 'number') job.progress = patch.progress
            if (patch.stage) job.stage = patch.stage
            if (patch.device) job.device = patch.device
            if (Date.now() - savedAt > 2000) {
              savedAt = Date.now()
              saveJobs().catch(() => {})
            }
          }
        })
        if (result?.device) job.device = result.device
        job.status = 'completed'
        job.progress = 100
        job.stage = '渲染完成'
        job.outputFile = outputFile
        job.outputUrl = '/renders/' + encodeURIComponent(outputFile)
        job.durationMs = Date.now() - startedAt
        job.finishedAt = new Date().toISOString()
      } catch (err) {
        job.status = err?.cancelled ? 'cancelled' : 'failed'
        job.stage = err?.cancelled ? '已取消' : '渲染失败'
        job.error = err?.message || '未知错误'
        job.durationMs = Date.now() - startedAt
        job.finishedAt = new Date().toISOString()
      } finally {
        activeControllers.delete(id)
        await saveJobs().catch(() => {})
      }
    })()

    return job
  }

  async function cancelJob(id) {
    const controller = activeControllers.get(id)
    if (!controller) {
      const other = (await loadJobs()).find(j => j.id === id && (j.status === 'running' || j.status === 'queued'))
      return { ok: false, reason: other ? '任务由另一进程提交，请在发起端取消。' : '任务不存在或已结束。' }
    }
    controller.abort()
    return { ok: true, id }
  }

  async function resolveRenderFile(filename) {
    if (typeof filename !== 'string' || !safeRenderPng.test(filename)) return null
    const filePath = path.join(rendersDir, filename)
    try {
      const s = await lstat(filePath)
      if (!s.isFile() || s.size > 64 * 1024 * 1024) return null
      return filePath
    } catch {
      return null
    }
  }

  async function recordExternalJob(entry) {
    own.set(entry.id, entry)
    await saveJobs().catch(() => {})
    return entry
  }

  return { registerBackend, listBackends, listJobs, submitJob, cancelJob, resolveRenderFile, recordExternalJob }
}
