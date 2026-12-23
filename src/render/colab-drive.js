import { copyFile, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadCloudConfig } from './config.js'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

async function isDirectory(p) {
  try {
    const s = await lstat(p)
    return s.isDirectory()
  } catch {
    return false
  }
}

export const colabDriveBackend = {
  id: 'colab-drive',
  name: 'Colab + Google Drive 队列',
  kind: 'cloud',
  description: '将 .blend 与任务 JSON 写入本地 Google Drive 同步文件夹，在浏览器 Colab 运行 cloud/colab_drive_runner.py 自动批量出图回传。',

  async detect({ root }) {
    const cfg = await loadCloudConfig({ root })
    if (!cfg.colabDrivePath) {
      return { available: false, reason: '请先在下方配置本地 Google Drive 同步目录路径' }
    }
    if (!(await isDirectory(cfg.colabDrivePath))) {
      return { available: false, reason: '配置的 Google Drive 同步目录不存在或不是普通文件夹' }
    }
    return { available: true, reason: 'Google Drive 队列目录已就绪' }
  },

  async run(job, ctx) {
    const cfg = await loadCloudConfig({ root: ctx.root })
    const driveRoot = cfg.colabDrivePath
    if (!driveRoot || !(await isDirectory(driveRoot))) {
      throw new Error('Google Drive 队列目录不可用，请检查云端配置。')
    }

    const queueDir = path.join(driveRoot, 'queue')
    const scenesDir = path.join(driveRoot, 'scenes')
    const doneDir = path.join(driveRoot, 'done')
    await Promise.all([
      mkdir(queueDir, { recursive: true }),
      mkdir(scenesDir, { recursive: true }),
      mkdir(doneDir, { recursive: true })
    ])

    ctx.onProgress({ progress: 12, stage: '正在将 scene.blend 与任务写入 Google Drive 队列…' })
    const blendName = job.id + '.blend'
    await copyFile(ctx.blendPath, path.join(scenesDir, blendName))
    await copyFile(path.join(repoRoot, 'blender', 'render_scene.py'), path.join(driveRoot, 'render_scene.py'))

    const manifest = {
      id: job.id,
      blendFile: 'scenes/' + blendName,
      outputFile: 'done/render_' + job.id + '.png',
      camera: job.camera || '',
      engine: job.engine,
      samples: job.samples,
      width: job.width,
      height: job.height,
      denoise: job.denoise,
      projection: job.projection || 'perspective',
      region: job.region || null,
      createdAt: job.createdAt
    }
    const tmpManifest = path.join(queueDir, '.' + job.id + '.json.tmp')
    await writeFile(tmpManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    await rename(tmpManifest, path.join(queueDir, job.id + '.json'))

    ctx.onProgress({ progress: 25, stage: '已入队！请在 Colab 运行 cloud/colab_drive_runner.py，等待回传…' })
    const donePng = path.join(doneDir, 'render_' + job.id + '.png')
    const doneMeta = path.join(doneDir, job.id + '.json')

    for (let i = 0; i < 600; i++) {
      if (ctx.signal?.aborted) throw Object.assign(new Error('已停止等待 Google Drive 回传。'), { cancelled: true })
      await new Promise(r => setTimeout(r, 3000))
      try {
        const s = await lstat(doneMeta)
        if (s.isFile()) {
          const info = JSON.parse(await readFile(doneMeta, 'utf8'))
          if (info.error) throw new Error('Colab Drive Runner 报错：' + info.error)
          const pngStat = await lstat(donePng)
          if (pngStat.isFile() && pngStat.size > 0) {
            ctx.onProgress({ progress: 95, stage: '检测到 Drive 成图，正在复制到本地画廊…' })
            await copyFile(donePng, ctx.outputPath)
            return { device: info.device || 'Colab Drive GPU', elapsedSec: info.elapsedSec }
          }
        }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
    }
    throw new Error('等待 Google Drive 渲染结果超时（30 分钟），请确认 Colab Notebook 已启动。')
  }
}
