import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findBlenderBinary } from './blender.js'
import { boundsSize, centreGlb, glbBounds, readGlb } from './glb.js'

const USER_AGENT = 'RoomCanvas/2.0 (local-first architectural viewer)'
const PH_CACHE_TTL = 10 * 60 * 1000
const phCatalogCache = new Map()

// 常用室内设计中文关键词自动映射为英文检索词，方便直接输中文搜索 Poly Haven / BlenderKit
const zhMap = [
  ['大理石', 'marble'],
  ['奢石', 'marble'],
  ['洞石', 'travertine'],
  ['石灰岩', 'limestone'],
  ['胡桃木', 'walnut'],
  ['橡木', 'oak'],
  ['木纹', 'wood'],
  ['木地板', 'wood floor'],
  ['微水泥', 'plaster'],
  ['艺术漆', 'plaster'],
  ['混凝土', 'concrete'],
  ['水磨石', 'terrazzo'],
  ['地毯', 'carpet'],
  ['瓷砖', 'tile'],
  ['石材', 'stone'],
  ['砖墙', 'brick'],
  ['沙发', 'sofa'],
  ['茶几', 'coffee table'],
  ['餐桌', 'dining table'],
  ['餐椅', 'chair'],
  ['椅子', 'chair'],
  ['扶手椅', 'armchair'],
  ['吊灯', 'pendant lamp'],
  ['落地灯', 'floor lamp'],
  ['台灯', 'table lamp'],
  ['灯具', 'lamp'],
  ['双人床', 'bed'],
  ['床', 'bed'],
  ['衣柜', 'wardrobe'],
  ['电视柜', 'tv stand'],
  ['书桌', 'desk'],
  ['浴缸', 'bathtub'],
  ['橄榄树', 'olive tree'],
  ['绿植', 'plant'],
  ['盆栽', 'potted plant'],
  ['花瓶', 'vase'],
  ['黄昏', 'sunset'],
  ['日落', 'sunset'],
  ['室内', 'interior'],
  ['棚拍', 'studio'],
  ['晴天', 'clear sky'],
  ['自然光', 'daylight'],
  ['夜景', 'night']
]

export function translateInteriorQuery(raw) {
  let q = String(raw || '').trim()
  if (!q) return ''
  for (const [zh, en] of zhMap) {
    if (q.includes(zh)) q = q.replaceAll(zh, ' ' + en + ' ')
  }
  return q.replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function safeSlug(raw, maxLen = 48) {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z0-9]+/, '').slice(0, maxLen)
  return s || 'asset'
}

async function fetchWithRetry(url, headers = {}, retries = 2) {
  let lastErr
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers } })
      if (res.ok) return res
      lastErr = Object.assign(new Error(`上游素材库请求失败（HTTP ${res.status}）`), { status: 502 })
      if (res.status < 500) break
    } catch (err) {
      lastErr = Object.assign(new Error(`网络请求失败：${err.message}`), { status: 502 })
    }
    await new Promise(r => setTimeout(r, 400 * (i + 1)))
  }
  throw lastErr
}

async function fetchJson(url, headers = {}) {
  const res = await fetchWithRetry(url, headers)
  return res.json()
}

async function downloadToFile(url, destPath) {
  const res = await fetchWithRetry(url)
  const buf = Buffer.from(await res.arrayBuffer())
  await mkdir(path.dirname(destPath), { recursive: true })
  await writeFile(destPath, buf)
  return { path: destPath, size: buf.length }
}

async function getPolyHavenCatalog(type) {
  const cached = phCatalogCache.get(type)
  if (cached && Date.now() - cached.at < PH_CACHE_TTL) return cached.data
  const data = await fetchJson(`https://api.polyhaven.com/assets?t=${encodeURIComponent(type)}`)
  phCatalogCache.set(type, { at: Date.now(), data })
  return data
}

/** 查询 Poly Haven CC0 免费素材（textures / hdris / models）。 */
export async function searchPolyHaven({ type = 'textures', query = '', limit = 18 } = {}) {
  if (!['textures', 'hdris', 'models'].includes(type)) {
    throw Object.assign(new Error('type 仅支持 textures、hdris 或 models。'), { status: 400 })
  }
  const catalog = await getPolyHavenCatalog(type)
  const translated = translateInteriorQuery(query)
  const tokens = translated.toLowerCase().split(/\s+/).filter(Boolean)
  const items = []
  for (const [id, meta] of Object.entries(catalog)) {
    const hay = [
      id,
      meta?.name || '',
      ...(meta?.tags || []),
      ...(meta?.categories || [])
    ].join(' ').toLowerCase()
    if (tokens.length && !tokens.every(tok => hay.includes(tok))) continue
    items.push({
      id,
      name: meta?.name || id,
      type,
      thumb: `https://cdn.polyhaven.com/asset_img/thumbs/${encodeURIComponent(id)}.png?height=180`,
      categories: (meta?.categories || []).slice(0, 4),
      tags: (meta?.tags || []).slice(0, 6),
      downloadCount: meta?.download_count || 0
    })
  }
  items.sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0))
  return {
    provider: 'polyhaven',
    type,
    query: translated || query,
    total: items.length,
    items: items.slice(0, Math.min(48, Math.max(1, Number(limit) || 18)))
  }
}

function guessPattern(assetId, surface) {
  const s = String(assetId || '').toLowerCase()
  if (s.includes('marble')) return 'marble'
  if (s.includes('travertine') || s.includes('limestone')) return 'travertine'
  if (s.includes('walnut') || s.includes('dark_wood')) return 'walnut'
  if (s.includes('wood') || s.includes('oak') || s.includes('plank') || s.includes('parquet') || surface === 'wood') return 'oak'
  if (s.includes('plaster') || s.includes('stucco') || s.includes('concrete')) return 'plain'
  return 'stone'
}

/** 下载 Poly Haven CC0 1K PBR 三通道贴图（Diffuse + Roughness + Normal）到 private/assets/。 */
export async function importPolyHavenTexture({ root, assetId, surface = 'wall', name = '' }) {
  const cleanId = String(assetId || '').trim()
  if (!/^[a-z0-9_-]{1,80}$/i.test(cleanId)) {
    throw Object.assign(new Error('Poly Haven 材质 ID 不合法。'), { status: 400 })
  }
  if (!['floor', 'wall', 'wood'].includes(surface)) {
    throw Object.assign(new Error('surface 仅支持 floor、wall 或 wood。'), { status: 400 })
  }
  const files = await fetchJson(`https://api.polyhaven.com/files/${encodeURIComponent(cleanId)}`)
  const assetsDir = path.join(root, 'private', 'assets')
  const slug = safeSlug(cleanId, 40)

  const pickChannel = (keys) => {
    for (const k of keys) {
      const resMap = files?.[k]?.['1k'] || files?.[k]?.['2k']
      const entry = resMap?.jpg || resMap?.png
      if (entry?.url) return { url: entry.url, ext: resMap.jpg ? '.jpg' : '.png' }
    }
    return null
  }

  const diffInfo = pickChannel(['Diffuse', 'diff', 'albedo'])
  if (!diffInfo) throw Object.assign(new Error(`未找到 ${cleanId} 的 1K 漫反射贴图。`), { status: 404 })
  const roughInfo = pickChannel(['Rough', 'rough'])
  const norInfo = pickChannel(['nor_gl', 'Normal'])

  const diffFile = `ph_${slug}_diff${diffInfo.ext}`
  await downloadToFile(diffInfo.url, path.join(assetsDir, diffFile))

  let roughFile = null
  if (roughInfo) {
    roughFile = `ph_${slug}_rough${roughInfo.ext}`
    await downloadToFile(roughInfo.url, path.join(assetsDir, roughFile)).catch(() => { roughFile = null })
  }
  let norFile = null
  if (norInfo) {
    norFile = `ph_${slug}_nor${norInfo.ext}`
    await downloadToFile(norInfo.url, path.join(assetsDir, norFile)).catch(() => { norFile = null })
  }

  const matId = safeSlug(`ph_${surface}_${slug}`, 42)
  const label = (String(name || cleanId).trim().slice(0, 68) + ' (PH)').slice(0, 80)
  return {
    ok: true,
    material: {
      id: matId,
      name: label,
      surface,
      color: surface === 'wood' ? '#7b5b42' : surface === 'floor' ? '#cfc6b8' : '#e4ddd2',
      pattern: guessPattern(cleanId, surface),
      texture: diffFile,
      ...(roughFile ? {roughnessMap:roughFile} : {}),
      ...(norFile ? {normalMap:norFile} : {})
    },
    maps: { diffuse: diffFile, roughness: roughFile, normal: norFile }
  }
}

/** 下载 Poly Haven CC0 2K HDRI 环境光到 private/assets/，供 Blender Cycles 世界光照直接使用。 */
export async function importPolyHavenHdri({ root, assetId, resolution = '2k' }) {
  const cleanId = String(assetId || '').trim()
  if (!/^[a-z0-9_-]{1,80}$/i.test(cleanId)) {
    throw Object.assign(new Error('Poly Haven HDRI ID 不合法。'), { status: 400 })
  }
  const files = await fetchJson(`https://api.polyhaven.com/files/${encodeURIComponent(cleanId)}`)
  const resMap = files?.hdri?.[resolution] || files?.hdri?.['2k'] || files?.hdri?.['1k']
  const entry = resMap?.hdr || resMap?.exr
  if (!entry?.url) throw Object.assign(new Error(`未找到 ${cleanId} 的 HDRI 文件。`), { status: 404 })
  const ext = resMap.hdr ? '.hdr' : '.exr'
  const file = `ph_hdri_${safeSlug(cleanId, 44)}${ext}`
  const dest = path.join(root, 'private', 'assets', file)
  const dl = await downloadToFile(entry.url, dest)
  return { ok: true, assetId: cleanId, file, size: dl.size }
}

function runProcess(bin, args, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message))
      else resolve({ stdout, stderr })
    })
  })
}

/** 模型摆到原点，并量出真实尺寸。素材站登记的尺寸不一定准，画面按文件本身显示。 */
async function settle(file, fallback) {
  const raw = await readFile(file), bytes = centreGlb(raw), box = glbBounds(readGlb(bytes).json)
  if (bytes !== raw) await writeFile(file, bytes)
  return { size: bytes.length, dimensions: box ? boundsSize(box).map(v => Math.max(.05, v)) : fallback }
}

/** 下载 Poly Haven CC0 3D 模型并借助本机 Blender 打包成单个归零米制 .glb 到 private/assets/。 */
export async function importPolyHavenModel({ root, assetId, name = '' }) {
  const cleanId = String(assetId || '').trim()
  if (!/^[a-z0-9_-]{1,80}$/i.test(cleanId)) {
    throw Object.assign(new Error('Poly Haven 模型 ID 不合法。'), { status: 400 })
  }
  const files = await fetchJson(`https://api.polyhaven.com/files/${encodeURIComponent(cleanId)}`)
  const gltfEntry = files?.gltf?.['1k']?.gltf || files?.gltf?.['2k']?.gltf
  if (!gltfEntry?.url) throw Object.assign(new Error(`未找到 ${cleanId} 的 glTF 模型文件。`), { status: 404 })

  const blender = await findBlenderBinary()
  if (!blender.available) {
    throw Object.assign(new Error('打包 Poly Haven glTF 模型需要本机 Blender 5.x，请先确认 Blender 已安装。'), { status: 400 })
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'rc-ph-'))
  try {
    const mainGltf = path.join(tmpDir, `${cleanId}.gltf`)
    await downloadToFile(gltfEntry.url, mainGltf)
    const includes = gltfEntry.include || {}
    await Promise.all(Object.entries(includes).map(([rel, info]) => {
      if (!info?.url || rel.includes('..') || path.isAbsolute(rel)) return Promise.resolve()
      return downloadToFile(info.url, path.join(tmpDir, rel))
    }))

    const outFile = `ph_model_${safeSlug(cleanId, 42)}.glb`
    const outPath = path.join(root, 'private', 'assets', outFile)
    const pyCode = [
      'import bpy, sys, os',
      `sys.path.append(${JSON.stringify(path.resolve(import.meta.dirname, '../blender'))})`,
      'import assets_helper as ah',
      'bpy.ops.wm.read_factory_settings(use_empty=True)',
      `bpy.ops.import_scene.gltf(filepath=${JSON.stringify(mainGltf)})`,
      'roots = [o for o in bpy.context.scene.objects if o.parent is None]',
      'anchor = bpy.data.objects.new("RC_ImportRoot", None)',
      'bpy.context.scene.collection.objects.link(anchor)',
      'for r in roots: r.parent = anchor',
      'ah.normalize_object(anchor)',
      `ah.export_object_glb(anchor, ${JSON.stringify(outPath)})`
    ].join('\n')
    await runProcess(blender.binary, ['-b', '--python-exit-code', '1', '--python-expr', pyCode])
    return {
      ok: true,
      file: outFile,
      ...await settle(outPath, [1.2, .9, 1]),
      name: String(name || cleanId).trim().slice(0, 60),
      source: 'polyhaven',
      sourceId: cleanId
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 读取本机 BlenderKit 配置文件中的 API Token（若用户已在 Blender 5.2 登录，可解锁其个人库权限）。 */
async function readLocalBlenderKitToken() {
  const candidates = [
    path.join(os.homedir(), 'blenderkit_data', 'config.json'),
    path.join(os.homedir(), '.config', 'blenderkit', 'config.json')
  ]
  for (const p of candidates) {
    try {
      const txt = await readFile(p, 'utf8')
      const obj = JSON.parse(txt)
      if (obj?.api_key && typeof obj.api_key === 'string') return obj.api_key
    } catch { /* ignore */ }
  }
  return ''
}

/** 查询 BlenderKit 在线素材库（默认优先筛选带 .glb 直链的免费高质量家具/灯具/饰品）。 */
export async function searchBlenderKit({ query = 'sofa', assetType = 'model', freeOnly = true, limit = 16 } = {}) {
  const translated = translateInteriorQuery(query) || 'italian sofa'
  const parts = [translated, `asset_type:${assetType === 'material' ? 'material' : 'model'}`]
  if (freeOnly) parts.push('is_free:true')
  const url = `https://www.blenderkit.com/api/v1/search/?query=${encodeURIComponent(parts.join(' '))}&page_size=${Math.min(30, Math.max(1, Number(limit) || 16))}`
  const token = await readLocalBlenderKitToken()
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const data = await fetchJson(url, headers)
  const items = []
  for (const r of data?.results || []) {
    const gltf = (r.files || []).find(f => f.fileType === 'gltf' && f.downloadUrl)
    if (!gltf && assetType === 'model') continue
    const dim = r.dictParameters || {}
    const w = Number(dim.dimensionX) || 1.2
    const h = Number(dim.dimensionZ) || 0.9
    const d = Number(dim.dimensionY) || 1.0
    items.push({
      id: r.assetBaseId || r.id,
      name: r.name || 'BlenderKit 资产',
      free: Boolean(r.isFree),
      thumb: r.thumbnailSmallUrl || r.thumbnailLargeUrl || '',
      license: r.license || '',
      author: r.author?.fullName?.trim() || '',
      assetType: r.assetType || 'model',
      downloadUrl: gltf?.downloadUrl || '',
      sizeBytes: gltf?.fileUploadSize || 0,
      dimensions: [Number(w.toFixed(2)), Number(h.toFixed(2)), Number(d.toFixed(2))]
    })
  }
  return {
    provider: 'blenderkit',
    loggedInToken: Boolean(token),
    query: translated,
    total: data?.count || items.length,
    items
  }
}

/** 直接下载 BlenderKit 模型的标准 .glb 文件到 private/assets/（网页 3D 与 Blender 5.2 双向即用）。 */
export async function importBlenderKitModel({ root, assetId, downloadUrl, name = '', dimensions = null }) {
  const urlStr = String(downloadUrl || '').trim()
  if (!/^https:\/\/www\.blenderkit\.com\/api\/v1\/downloads\/[a-z0-9-]+\/?$/i.test(urlStr)) {
    throw Object.assign(new Error('BlenderKit 下载链接无效。'), { status: 400 })
  }
  const token = await readLocalBlenderKitToken()
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const meta = await fetchJson(urlStr + '?scene_uuid=00000000-0000-0000-0000-000000000001', headers)
  const filePath = meta?.filePath
  if (!filePath || !/^https:\/\//i.test(filePath)) {
    throw Object.assign(new Error('该 BlenderKit 资产需要 Pro 授权或暂未提供 GLB 直链，请换选带「免费」标识的模型或在 Blender 应用内下载。'), { status: 403 })
  }
  const shortId = safeSlug(String(assetId || Date.now().toString(36)).slice(0, 16), 24)
  const file = `bk_${shortId}.glb`
  const dest = path.join(root, 'private', 'assets', file)
  await downloadToFile(filePath, dest)
  const dims = Array.isArray(dimensions) && dimensions.length === 3 ? dimensions : [1.4, 0.9, 1.0]
  return {
    ok: true,
    file,
    ...await settle(dest, dims),
    name: String(name || 'BlenderKit 家具').trim().slice(0, 60),
    source: 'blenderkit',
    sourceId: String(assetId || shortId).slice(0, 100)
  }
}
