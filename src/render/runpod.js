import { readFile, writeFile } from 'node:fs/promises'
import { loadCloudConfig } from './config.js'

const RUNPOD_BASE = 'https://api.runpod.ai/v2'

export const runpodBackend = {
  id: 'runpod',
  name: 'RunPod Serverless GPU API',
  kind: 'cloud',
  description: '通过 RunPod Serverless REST API 异步提交、轮询并拉回 4K Cycles 光追效果图。',

  async detect({ root }) {
    const cfg = await loadCloudConfig({ root })
    if (!cfg.runpodEndpointId || !cfg.runpodApiKey) {
      return { available: false, reason: '请先在下方填写 RunPod Endpoint ID 与 API Key（部署 cloud/Dockerfile.runpod）' }
    }
    return { available: true, reason: `已配置 RunPod Endpoint (${cfg.runpodEndpointId})` }
  },

  async run(job, ctx) {
    const cfg = await loadCloudConfig({ root: ctx.root })
    if (!cfg.runpodEndpointId || !cfg.runpodApiKey) throw new Error('尚未配置 RunPod Endpoint ID 或 API Key。')
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + cfg.runpodApiKey
    }
    ctx.onProgress({ progress: 10, stage: '正在上传 scene.blend 到 RunPod…' })
    const blendBuf = await readFile(ctx.blendPath)
    const submitRes = await fetch(`${RUNPOD_BASE}/${cfg.runpodEndpointId}/run`, {
      method: 'POST',
      headers,
      signal: ctx.signal,
      body: JSON.stringify({
        input: {
          blendBase64: blendBuf.toString('base64'),
          camera: job.camera || '',
          engine: job.engine,
          samples: job.samples,
          width: job.width,
          height: job.height,
          denoise: job.denoise,
          projection: job.projection || 'perspective',
          region: job.region || null
        }
      })
    })
    const submitted = await submitRes.json().catch(() => ({}))
    if (!submitRes.ok || !submitted.id) {
      throw new Error(submitted.error || `RunPod 提交失败（HTTP ${submitRes.status}）`)
    }

    const remoteId = submitted.id
    const onAbort = () => {
      fetch(`${RUNPOD_BASE}/${cfg.runpodEndpointId}/cancel/${remoteId}`, { method: 'POST', headers }).catch(() => {})
    }
    ctx.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      let pct = 22
      for (let attempt = 0; attempt < 300; attempt++) {
        if (ctx.signal?.aborted) throw Object.assign(new Error('渲染任务已取消。'), { cancelled: true })
        await new Promise(r => setTimeout(r, 2000))
        const pollRes = await fetch(`${RUNPOD_BASE}/${cfg.runpodEndpointId}/status/${remoteId}`, {
          headers,
          signal: ctx.signal
        })
        const poll = await pollRes.json().catch(() => ({}))
        if (!pollRes.ok) throw new Error(poll.error || `RunPod 轮询失败（HTTP ${pollRes.status}）`)
        if (poll.status === 'IN_QUEUE') {
          ctx.onProgress({ progress: 25, stage: 'RunPod 正在拉起 GPU Worker…' })
          continue
        }
        if (poll.status === 'IN_PROGRESS') {
          pct = Math.min(88, pct + 4)
          ctx.onProgress({ progress: pct, stage: 'RunPod 云端 GPU 渲染中…' })
          continue
        }
        if (poll.status === 'COMPLETED') {
          const out = poll.output || {}
          if (!out.pngBase64) throw new Error('RunPod 返回结果缺少 pngBase64。')
          ctx.onProgress({ progress: 95, stage: '正在保存云端效果图…', device: out.device || 'RunPod GPU' })
          await writeFile(ctx.outputPath, Buffer.from(out.pngBase64, 'base64'))
          return { device: out.device || 'RunPod GPU', elapsedSec: out.elapsedSec }
        }
        throw new Error(poll.error || `RunPod 任务异常结束：${poll.status}`)
      }
      throw new Error('RunPod 渲染轮询超时。')
    } finally {
      ctx.signal?.removeEventListener('abort', onAbort)
    }
  }
}
