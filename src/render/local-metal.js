import { spawn } from 'node:child_process'
import path from 'node:path'
import { findBlenderBinary } from '../blender.js'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

export const localMetalBackend = {
  id: 'local-metal',
  name: '本机 Metal GPU (Blender)',
  kind: 'local',
  description: '调用本机 Blender Cycles Metal GPU / EEVEE 离线渲染，零上传、秒级出草图。',

  async detect() {
    const info = await findBlenderBinary()
    if (!info.available) {
      return { available: false, reason: '未检测到本机 Blender，请安装或设置 BLENDER_BIN。' }
    }
    const label = process.platform === 'darwin' ? 'Metal GPU' : '本机 GPU/CPU'
    return { available: true, reason: `${info.version} · ${label}`, version: info.version }
  },

  async run(job, ctx) {
    const info = await findBlenderBinary()
    if (!info.available) throw new Error('未检测到本机 Blender。')
    const scriptPath = path.join(repoRoot, 'blender', 'render_scene.py')
    const args = [
      '-b', ctx.blendPath,
      '--python-exit-code', '1',
      '--python', scriptPath,
      '--',
      '--output', ctx.outputPath,
      '--engine', job.engine,
      '--samples', String(job.samples),
      '--width', String(job.width),
      '--height', String(job.height),
      '--denoise', String(job.denoise),
      '--device', 'auto'
    ]
    if (job.camera) args.push('--camera', job.camera)
    if (job.projection === 'panorama') args.push('--projection', 'panorama')
    if (job.region) args.push('--region', job.region.join(','))

    ctx.onProgress({ progress: 5, stage: '正在启动 Blender 渲染…' })

    return new Promise((resolve, reject) => {
      const child = spawn(info.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let resultData = null
      let stderrTail = ''
      let buffer = ''

      const onAbort = () => {
        child.kill('SIGTERM')
        setTimeout(() => child.kill('SIGKILL'), 2000).unref()
      }
      ctx.signal?.addEventListener('abort', onAbort, { once: true })

      function handleLine(line) {
        const startIdx = line.indexOf('RC_RENDER_START:')
        if (startIdx !== -1) {
          try {
            const infoObj = JSON.parse(line.slice(startIdx + 16))
            ctx.onProgress({ progress: 12, stage: `渲染中（${infoObj.device}）`, device: infoObj.device })
          } catch { /* ignore */ }
          return
        }
        const resIdx = line.indexOf('RC_RENDER_RESULT:')
        if (resIdx !== -1) {
          try {
            resultData = JSON.parse(line.slice(resIdx + 17))
          } catch { /* ignore */ }
          return
        }
        const sampleMatch = /Sample\s+(\d+)\/(\d+)/i.exec(line)
        if (sampleMatch) {
          const cur = Number(sampleMatch[1])
          const total = Math.max(1, Number(sampleMatch[2]))
          const pct = Math.min(94, Math.max(12, Math.round(12 + (cur / total) * 82)))
          ctx.onProgress({ progress: pct, stage: `采样 ${cur}/${total}` })
          return
        }
        if (/Denoising/i.test(line)) {
          ctx.onProgress({ progress: 96, stage: 'AI 降噪处理中…' })
        }
      }

      child.stdout.on('data', chunk => {
        buffer += chunk.toString('utf8')
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''
        for (const line of lines) handleLine(line)
      })
      child.stderr.on('data', chunk => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000)
      })
      child.on('error', err => {
        ctx.signal?.removeEventListener('abort', onAbort)
        reject(err)
      })
      child.on('close', code => {
        ctx.signal?.removeEventListener('abort', onAbort)
        if (buffer) handleLine(buffer)
        if (ctx.signal?.aborted) return reject(Object.assign(new Error('渲染任务已取消。'), { cancelled: true }))
        if (code !== 0) {
          return reject(new Error('Blender 渲染失败（退出码 ' + code + '）' + (stderrTail ? '：' + stderrTail.trim().slice(-240) : '')))
        }
        resolve(resultData || { outputPath: ctx.outputPath })
      })
    })
  }
}
