import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { loadCloudConfig } from './config.js'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(import.meta.dirname, '..', '..')

export async function findColabBinary() {
  const candidates = [
    process.env.COLAB_BIN,
    path.join(os.homedir(), '.local', 'bin', 'colab'),
    'colab'
  ].filter(Boolean)

  for (const bin of candidates) {
    try {
      if (path.isAbsolute(bin)) {
        const s = await lstat(bin)
        if (!s.isFile() && !s.isSymbolicLink()) continue
      }
      const { stdout } = await execFileAsync(bin, ['version'], { timeout: 6000 })
      const ver = stdout.split(/\r?\n/)[0]?.trim() || 'google-colab-cli'
      return { available: true, binary: bin, version: ver }
    } catch {
      // 尝试下一个路径
    }
  }
  return { available: false, binary: null, version: null }
}

function runColab(binary, args, { signal, timeout = 900000 } = {}) {
  return execFileAsync(binary, args, { signal, timeout, maxBuffer: 8 * 1024 * 1024 })
}

export const colabCliBackend = {
  id: 'colab-cli',
  name: 'Colab (google-colab-cli / 大模型调度)',
  kind: 'cloud',
  description: '通过官方 google-colab-cli 自动申请 Colab GPU、上传 .blend、运行 Blender 并回传效果图；亦支持复制指令交由 Antigravity / Codex / Claude 自主调度。',

  async detect({ root }) {
    const info = await findColabBinary()
    if (!info.available) {
      return { available: false, reason: '未检测到 colab CLI，请运行 uv tool install google-colab-cli' }
    }
    const cfg = await loadCloudConfig({ root })
    return {
      available: true,
      reason: `${info.version} · 目标算力 ${cfg.colabGpu} · 认证 ${cfg.colabAuth}`,
      version: info.version
    }
  },

  async run(job, ctx) {
    const info = await findColabBinary()
    if (!info.available) throw new Error('未检测到官方 google-colab-cli（colab）。')
    const cfg = await loadCloudConfig({ root: ctx.root })
    const authFlag = `--auth=${cfg.colabAuth}`
    const session = 'rc_' + job.id.replace(/[^a-z0-9]/gi, '').slice(-10)
    const workerScript = path.join(repoRoot, 'cloud', 'colab_render_worker.py')
    const renderScript = path.join(repoRoot, 'blender', 'render_scene.py')
    let created = false
    let gpuUsed = cfg.colabGpu

    try {
      ctx.onProgress({ progress: 8, stage: `正在通过 colab CLI 申请 ${gpuUsed} 会话…` })
      const newArgs = [authFlag, 'new', '-s', session]
      if (gpuUsed !== 'CPU') newArgs.push('--gpu', gpuUsed)
      try {
        await runColab(info.binary, newArgs, { signal: ctx.signal, timeout: 180000 })
      } catch (err) {
        if (gpuUsed !== 'T4' && gpuUsed !== 'CPU') {
          gpuUsed = 'T4'
          ctx.onProgress({ progress: 12, stage: '高配 GPU 暂不可用，正在降级申请 T4…' })
          await runColab(info.binary, [authFlag, 'new', '-s', session, '--gpu', 'T4'], { signal: ctx.signal, timeout: 180000 })
        } else {
          throw err
        }
      }
      created = true

      ctx.onProgress({ progress: 22, stage: '正在上传 scene.blend 与渲染脚本到 Colab…', device: `Colab ${gpuUsed}` })
      await runColab(info.binary, [authFlag, 'upload', '-s', session, ctx.blendPath, '/content/scene.blend'], { signal: ctx.signal })
      await runColab(info.binary, [authFlag, 'upload', '-s', session, renderScript, '/content/render_scene.py'], { signal: ctx.signal })

      ctx.onProgress({ progress: 40, stage: `Colab ${gpuUsed} 正在准备 Blender 并渲染…` })
      const execArgs = [
        authFlag, 'exec', '-s', session,
        '--env', 'RC_ENGINE=' + job.engine,
        '--env', 'RC_SAMPLES=' + String(job.samples),
        '--env', 'RC_WIDTH=' + String(job.width),
        '--env', 'RC_HEIGHT=' + String(job.height),
        '--env', 'RC_DENOISE=' + String(job.denoise),
        '--env', 'RC_CAMERA=' + (job.camera || ''),
        '--env', 'RC_PROJECTION=' + (job.projection || 'perspective'),
        '--env', 'RC_REGION=' + (job.region ? job.region.join(',') : ''),
        '-f', workerScript
      ]
      const { stdout } = await runColab(info.binary, execArgs, { signal: ctx.signal, timeout: 900000 })

      let meta = {}
      for (const line of stdout.split(/\r?\n/).reverse()) {
        const idx = line.indexOf('RC_RENDER_RESULT:')
        if (idx !== -1) {
          try { meta = JSON.parse(line.slice(idx + 17)) } catch { /* ignore */ }
          break
        }
      }

      ctx.onProgress({ progress: 88, stage: '正在从 Colab 下载渲染成品图…' })
      await runColab(info.binary, [authFlag, 'download', '-s', session, '/content/render_out.png', ctx.outputPath], { signal: ctx.signal })
      return { device: meta.device || `Colab ${gpuUsed}`, elapsedSec: meta.elapsedSec }
    } finally {
      if (created) {
        // 务必释放 Colab VM，避免空转消耗 Compute Units
        await execFileAsync(info.binary, [authFlag, 'stop', '-s', session], { timeout: 30000 }).catch(() => {})
      }
    }
  }
}
