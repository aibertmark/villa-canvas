import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { hubOf } from '../clients.js'

const allowedFields = [
  'modalEndpointUrl',
  'modalApiToken',
  'runpodEndpointId',
  'runpodApiKey',
  'colabGpu',
  'colabAuth',
  'colabDrivePath',
  'visionProvider',
  'visionApiKey',
  'visionModel',
  'visionBaseUrl'
]

const secretFields = new Set(['modalApiToken', 'runpodApiKey', 'visionApiKey'])
const allowedGpus = new Set(['T4', 'L4', 'G4', 'A100', 'H100', 'CPU'])
const allowedAuth = new Set(['oauth2', 'adc'])
const allowedVisionProviders = new Set(['gemini', 'openai'])

async function ensureDir(dir) {
  try {
    const s = await lstat(dir)
    if (!s.isDirectory()) throw new Error('private 目录不能是符号链接')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    await mkdir(dir, { recursive: true })
  }
}

export async function loadCloudConfig({ root }) {
  // 账号属于使用者，不属于某位客户，因此只存一份。
  const file = path.join(hubOf(root), 'private', 'cloud-config.json')
  let stored = {}
  try {
    const s = await lstat(file)
    if (s.isFile() && s.size <= 64 * 1024) {
      stored = JSON.parse(await readFile(file, 'utf8')) || {}
    }
  } catch {
    stored = {}
  }
  return {
    modalEndpointUrl: String(stored.modalEndpointUrl || process.env.MODAL_RENDER_URL || '').trim(),
    modalApiToken: String(stored.modalApiToken || process.env.MODAL_API_TOKEN || '').trim(),
    runpodEndpointId: String(stored.runpodEndpointId || process.env.RUNPOD_ENDPOINT_ID || '').trim(),
    runpodApiKey: String(stored.runpodApiKey || process.env.RUNPOD_API_KEY || '').trim(),
    colabGpu: allowedGpus.has(stored.colabGpu || process.env.COLAB_GPU)
      ? (stored.colabGpu || process.env.COLAB_GPU) : 'T4',
    colabAuth: allowedAuth.has(stored.colabAuth || process.env.COLAB_AUTH)
      ? (stored.colabAuth || process.env.COLAB_AUTH) : 'oauth2',
    colabDrivePath: String(stored.colabDrivePath || process.env.COLAB_DRIVE_PATH || '').trim(),
    visionProvider: allowedVisionProviders.has(stored.visionProvider || process.env.RC_VISION_PROVIDER)
      ? (stored.visionProvider || process.env.RC_VISION_PROVIDER) : 'gemini',
    visionApiKey: String(stored.visionApiKey || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || '').trim(),
    visionModel: String(stored.visionModel || process.env.RC_VISION_MODEL || '').trim(),
    visionBaseUrl: String(stored.visionBaseUrl || process.env.RC_VISION_BASE_URL || '').trim()
  }
}

/** 对前端返回脱敏后的配置，绝不回传明文 Token/API Key。 */
export async function getPublicCloudConfig({ root }) {
  const cfg = await loadCloudConfig({ root })
  return {
    modalEndpointUrl: cfg.modalEndpointUrl,
    hasModalApiToken: Boolean(cfg.modalApiToken),
    runpodEndpointId: cfg.runpodEndpointId,
    hasRunpodApiKey: Boolean(cfg.runpodApiKey),
    colabGpu: cfg.colabGpu,
    colabAuth: cfg.colabAuth,
    colabDrivePath: cfg.colabDrivePath,
    visionProvider: cfg.visionProvider,
    hasVisionApiKey: Boolean(cfg.visionApiKey),
    visionModel: cfg.visionModel || (cfg.visionProvider === 'openai' ? 'gpt-4o' : 'gemini-2.5-flash'),
    visionBaseUrl: cfg.visionBaseUrl
  }
}

export async function saveCloudConfig(patch, { root }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('配置应为 JSON 对象。'), { status: 400 })
  }
  const current = await loadCloudConfig({ root })
  const next = { ...current }
  for (const key of Object.keys(patch)) {
    if (!allowedFields.includes(key)) throw Object.assign(new Error('包含未定义的云端配置字段。'), { status: 400 })
    const val = typeof patch[key] === 'string' ? patch[key].trim() : ''
    // 密钥留空时保留旧值，传入 "__CLEAR__" 时显式清空
    if (secretFields.has(key)) {
      if (val === '__CLEAR__') next[key] = ''
      else if (val) next[key] = val
      continue
    }
    if (key === 'modalEndpointUrl' && val && !/^https:\/\/[^\s]+$/i.test(val)) {
      throw Object.assign(new Error('Modal Endpoint 须为 https:// 网址。'), { status: 400 })
    }
    if (key === 'runpodEndpointId' && val && !/^[a-z0-9_-]{4,64}$/i.test(val)) {
      throw Object.assign(new Error('RunPod Endpoint ID 格式不合法。'), { status: 400 })
    }
    if (key === 'colabGpu' && val && !allowedGpus.has(val)) {
      throw Object.assign(new Error('Colab GPU 仅支持 T4、L4、G4、A100、H100 或 CPU。'), { status: 400 })
    }
    if (key === 'colabAuth' && val && !allowedAuth.has(val)) {
      throw Object.assign(new Error('Colab 认证方式仅支持 oauth2 或 adc。'), { status: 400 })
    }
    if (key === 'colabDrivePath' && val.includes('\0')) {
      throw Object.assign(new Error('Google Drive 目录路径不合法。'), { status: 400 })
    }
    if (key === 'visionProvider' && val && !allowedVisionProviders.has(val)) {
      throw Object.assign(new Error('视觉识图接口仅支持 gemini 或 openai。'), { status: 400 })
    }
    if (key === 'visionBaseUrl' && val && !/^https:\/\/[^\s]+$/i.test(val)) {
      throw Object.assign(new Error('自定义视觉接口 Base URL 须为 https:// 网址。'), { status: 400 })
    }
    if (key === 'visionModel' && val.length > 80) {
      throw Object.assign(new Error('模型名称过长。'), { status: 400 })
    }
    next[key] = val
  }

  const privateDir = path.join(hubOf(root), 'private')
  await ensureDir(privateDir)
  const target = path.join(privateDir, 'cloud-config.json')
  try {
    const s = await lstat(target)
    if (!s.isFile()) throw new Error('private/cloud-config.json 不能是符号链接。')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const tmp = path.join(privateDir, '.cloud-config-' + process.pid + '-' + Date.now() + '.tmp')
  await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await rename(tmp, target)
  return getPublicCloudConfig({ root })
}
