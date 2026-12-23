import { readFile, writeFile } from 'node:fs/promises'
import { loadCloudConfig } from './config.js'

export const modalBackend = {
  id: 'modal',
  name: 'Modal Serverless GPU API',
  kind: 'cloud',
  description: '通过 Modal 无服务器 GPU 接口全自动渲染（空闲 0 费用、按秒计费，支持 L4/A10G/A100）。',

  async detect({ root }) {
    const cfg = await loadCloudConfig({ root })
    if (!cfg.modalEndpointUrl) {
      return { available: false, reason: '请先在下方填写 Modal Endpoint URL（部署 cloud/modal_blender.py 获取）' }
    }
    return { available: true, reason: '已配置 Modal API · ' + new URL(cfg.modalEndpointUrl).host }
  },

  async run(job, ctx) {
    const cfg = await loadCloudConfig({ root: ctx.root })
    if (!cfg.modalEndpointUrl) throw new Error('尚未配置 Modal Endpoint URL。')
    ctx.onProgress({ progress: 10, stage: '正在打包并上传 scene.blend 到 Modal…' })
    const blendBuf = await readFile(ctx.blendPath)
    const headers = { 'Content-Type': 'application/json' }
    if (cfg.modalApiToken) headers.Authorization = 'Bearer ' + cfg.modalApiToken

    ctx.onProgress({ progress: 28, stage: 'Modal 云端 GPU 渲染中…' })
    const res = await fetch(cfg.modalEndpointUrl, {
      method: 'POST',
      headers,
      signal: ctx.signal,
      body: JSON.stringify({
        blendBase64: blendBuf.toString('base64'),
        camera: job.camera || '',
        engine: job.engine,
        samples: job.samples,
        width: job.width,
        height: job.height,
        denoise: job.denoise,
        projection: job.projection || 'perspective',
        region: job.region || null
      })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Modal API 返回 HTTP ${res.status}`)
    if (!data.pngBase64) throw new Error('Modal 响应中缺少 pngBase64 渲染结果。')

    ctx.onProgress({ progress: 92, stage: '正在保存云端效果图…', device: data.device || 'Modal GPU' })
    await writeFile(ctx.outputPath, Buffer.from(data.pngBase64, 'base64'))
    return { device: data.device || 'Modal GPU', elapsedSec: data.elapsedSec }
  }
}
