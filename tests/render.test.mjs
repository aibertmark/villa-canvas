import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { PNG, tempDir } from './support.mjs'
import { createRenderManager } from '../src/render/manager.js'

test('RenderManager 默认注册 5 种可插拔算力后端并校验非法参数', async t => {
  const root = await tempDir(t)
  const mgr = createRenderManager({ root })
  const backends = await mgr.listBackends()
  assert.deepEqual(backends.map(b => b.id), ['local-metal', 'modal', 'runpod', 'colab-cli', 'colab-drive'])

  await assert.rejects(() => mgr.submitJob({ backend: 'unknown' }), /不支持的渲染后端/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', samples: 99999 }), /采样数/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', width: 50, height: 50 }), /分辨率/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', camera: '../bad' }), /相机/)
})

test('RenderManager 可执行自定义后端任务、持久化记录并拦截非法文件名', async t => {
  const root = await tempDir(t)
  await mkdir(join(root, 'private'), { recursive: true })
  await writeFile(join(root, 'private', 'scene.blend'), Buffer.from('BLENDER'))

  const mockBackend = {
    id: 'mock-gpu',
    name: 'Mock GPU',
    kind: 'local',
    description: 'test',
    async detect() { return { available: true, reason: 'ok' } },
    async run(job, ctx) {
      ctx.onProgress({ progress: 50, stage: 'halfway', device: 'MOCK:GPU' })
      await writeFile(ctx.outputPath, PNG)
      return { device: 'MOCK:GPU' }
    }
  }

  const mgr = createRenderManager({ root, backends: [mockBackend] })
  const job = await mgr.submitJob({ backend: 'mock-gpu', engine: 'cycles', samples: 16, width: 640, height: 360 })
  for (let i = 0; i < 40 && (job.status === 'queued' || job.status === 'running'); i++) {
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(job.status, 'completed')
  assert.equal(job.device, 'MOCK:GPU')
  assert.ok(job.outputFile?.endsWith('.png'))

  const resolved = await mgr.resolveRenderFile(job.outputFile)
  assert.ok(resolved)
  assert.equal(await mgr.resolveRenderFile('../scene.blend'), null)
  assert.equal(await mgr.resolveRenderFile('jobs.json'), null)

  // 重新实例化后可从 jobs.json 恢复画廊历史
  const mgr2 = createRenderManager({ root, backends: [mockBackend] })
  const history = await mgr2.listJobs()
  assert.equal(history.length, 1)
  assert.equal(history[0].id, job.id)
  assert.equal(history[0].status, 'completed')
})


import { getPublicCloudConfig, loadCloudConfig, saveCloudConfig } from '../src/render/config.js'
import { colabDriveBackend } from '../src/render/colab-drive.js'

test('cloud-config 安全存储云端凭据且对外脱敏，留空保留原密钥', async t => {
  const root = await tempDir(t)
  const saved = await saveCloudConfig({
    modalEndpointUrl: 'https://demo--render.modal.run',
    modalApiToken: 'secret-token-123',
    runpodEndpointId: 'ep_abc12345',
    runpodApiKey: 'rp_secret_456',
    colabGpu: 'L4',
    colabAuth: 'adc'
  }, { root })

  assert.equal(saved.modalEndpointUrl, 'https://demo--render.modal.run')
  assert.equal(saved.hasModalApiToken, true)
  assert.equal(saved.hasRunpodApiKey, true)
  assert.equal('modalApiToken' in saved, false)
  assert.equal('runpodApiKey' in saved, false)

  // 更新其他字段时留空密钥不覆盖
  await saveCloudConfig({ colabGpu: 'A100', modalApiToken: '' }, { root })
  const full = await loadCloudConfig({ root })
  assert.equal(full.modalApiToken, 'secret-token-123')
  assert.equal(full.colabGpu, 'A100')

  await assert.rejects(() => saveCloudConfig({ modalEndpointUrl: 'http://insecure.local' }, { root }), /https/)
  await assert.rejects(() => saveCloudConfig({ colabGpu: 'RTX9999' }, { root }), /Colab GPU/)
  const pub = await getPublicCloudConfig({ root })
  assert.equal(pub.colabGpu, 'A100')
})

test('colab-drive 后端可将任务入队并在检测回传 PNG 后完成渲染', async t => {
  const root = await tempDir(t)
  const driveDir = join(root, 'fake-drive')
  await mkdir(driveDir, { recursive: true })
  await mkdir(join(root, 'private'), { recursive: true })
  await writeFile(join(root, 'private', 'scene.blend'), Buffer.from('BLENDER'))
  await saveCloudConfig({ colabDrivePath: driveDir }, { root })

  const det = await colabDriveBackend.detect({ root })
  assert.equal(det.available, true)

  const mgr = createRenderManager({ root, backends: [colabDriveBackend] })
  const job = await mgr.submitJob({ backend: 'colab-drive', engine: 'cycles', samples: 32, width: 640, height: 360 })

  // 模拟 Colab Runner 处理完并写回 done/
  await new Promise(r => setTimeout(r, 80))
  await mkdir(join(driveDir, 'done'), { recursive: true })
  await writeFile(join(driveDir, 'done', `render_${job.id}.png`), PNG)
  await writeFile(join(driveDir, 'done', `${job.id}.json`), JSON.stringify({
    id: job.id,
    device: 'CUDA:Tesla T4',
    elapsedSec: 6.5
  }))

  for (let i = 0; i < 40 && (job.status === 'queued' || job.status === 'running'); i++) {
    await new Promise(r => setTimeout(r, 150))
  }
  assert.equal(job.status, 'completed')
  assert.equal(job.device, 'CUDA:Tesla T4')
  assert.ok(await mgr.resolveRenderFile(job.outputFile))
})
