// Pre-bake asset QA. A fast file check runs in Node; the scene check builds the
// scene in Blender exactly as the bake does and inspects meshes and textures.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { findBlenderBinary } from '../blender.js'
import { visualModel } from '../visual.js'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const heavyFile = 60 * 1024 * 1024

export const qaKinds = {
  missing_asset: '模型文件缺失（烘焙时会换成简易占位家具）',
  broken_asset: '模型文件损坏或格式不对',
  heavy_asset: '模型文件过大，会拖慢烘焙和网页加载',
  missing_file: '引用的贴图或环境图文件缺失',
  broken_file: '贴图文件损坏或格式不对',
  missing_texture: '场景里的贴图找不到',
  broken_texture: '场景里的贴图无法读取',
  no_uv: '用了图片贴图却没有 UV，贴图会糊成一片',
  no_material: '没有材质，会渲染成默认灰色',
  inverted_normals: '封闭模型法线朝里，光照会发黑或发亮',
  z_fighting: '两个面重叠在同一平面，画面会闪烁成条纹',
  heavy_mesh: '面数过高，会拖慢烘焙'
}

const magic = {
  '.glb': b => b.subarray(0, 4).toString('latin1') === 'glTF',
  '.png': b => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  '.jpg': b => b[0] === 0xff && b[1] === 0xd8,
  '.jpeg': b => b[0] === 0xff && b[1] === 0xd8,
  '.webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  '.hdr': b => b.subarray(0, 10).toString('latin1').startsWith('#?'),
  '.exr': b => b.readUInt32LE(0) === 20000630
}

async function head(file) {
  let fh
  try {
    const s = await lstat(file)
    if (!s.isFile()) return { exists: false }
    fh = await open(file, 'r')
    const buf = Buffer.alloc(16)
    await fh.read(buf, 0, 16, 0)
    return { exists: true, size: s.size, buf }
  } catch {
    return { exists: false }
  } finally {
    await fh?.close()
  }
}

function fileOk(name, info) {
  if (!info.size) return false
  const test = magic[path.extname(name).toLowerCase()]
  return test ? test(info.buf) : true
}

/** Fast checks on the files the bake reads: furniture models, material textures, HDRIs. */
export async function fileChecks(project, assetsDir) {
  const issues = []
  const seen = new Map()
  const probe = name => {
    if (!seen.has(name)) seen.set(name, head(path.join(assetsDir, name)))
    return seen.get(name)
  }
  for (const item of project.items || []) {
    if (!item.asset) continue
    const info = await probe(item.asset)
    const base = { file: item.asset, items: [item.id], room: item.room }
    if (!info.exists) issues.push({ kind: 'missing_asset', severity: 'error', ...base })
    else if (!fileOk(item.asset, info)) issues.push({ kind: 'broken_asset', severity: 'error', ...base })
    else if (info.size > heavyFile) issues.push({ kind: 'heavy_asset', severity: 'warn', sizeMb: Math.round(info.size / 1048576), ...base })
  }
  const textures = []
  for (const m of project.materials || []) {
    for (const key of ['texture', 'normalMap', 'roughnessMap']) if (m[key]) textures.push({ file: m[key], material: m.id })
  }
  for (const key of ['hdri', 'walkSky']) if (project.render?.[key]) textures.push({ file: project.render[key] })
  for (const t of textures) {
    const info = await probe(t.file)
    if (!info.exists) issues.push({ kind: 'missing_file', severity: 'error', ...t })
    else if (!fileOk(t.file, info)) issues.push({ kind: 'broken_file', severity: 'error', ...t })
  }
  return issues
}

function parseMarked(stdout, marker) {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    const at = line.indexOf(marker)
    if (at !== -1) return JSON.parse(line.slice(at + marker.length))
  }
  return null
}

/** Build the scene in Blender as the bake does and inspect it. Takes about as long as a scene build. */
export async function sceneChecks(root, project, { signal, timeout = 600000 } = {}) {
  const info = await findBlenderBinary()
  if (!info.available) throw Object.assign(new Error('未检测到本机 Blender，无法做场景体检。'), { status: 503 })
  const dir = path.join(root, 'private')
  await mkdir(dir, { recursive: true })
  const base = path.join(dir, '.qa-' + randomUUID())
  await writeFile(base + '.json', JSON.stringify(visualModel(project)), { flag: 'wx', mode: 0o600 })
  try {
    const { stdout } = await execFileAsync(info.binary, ['-b', '--factory-startup', '--python-exit-code', '1',
      '-P', path.join(repoRoot, 'blender', 'asset_qa.py'), '--', base + '.json'],
    { timeout, signal, maxBuffer: 32 * 1024 * 1024 })
    const result = parseMarked(stdout, 'RC_QA_RESULT:')
    if (!result) throw new Error('Blender 体检没有返回结果。')
    return result
  } catch (error) {
    if (error.status) throw error
    throw new Error('场景体检失败：' + (error.stdout?.slice(-400) || error.message))
  } finally {
    await Promise.allSettled(['.json', '.blend', '.blend1'].map(ext => unlink(base + ext)))
  }
}

/** Human-readable labels for issues, using names from the project. */
export function describeIssues(project, issues) {
  const rooms = new Map((project.rooms || []).map(r => [r.id, r.name]))
  const items = new Map((project.items || []).map(i => [i.id, i]))
  return issues.map(issue => {
    const named = (issue.items || []).map(id => items.get(id)?.name || id)
    const room = issue.room || items.get(issue.items?.[0])?.room
    return {
      ...issue,
      ...(room ? { room, roomName: rooms.get(room) || room } : {}),
      ...(named.length ? { itemNames: named } : {}),
      title: qaKinds[issue.kind] || issue.kind
    }
  })
}

/**
 * Run the pre-bake QA. scene=false skips Blender and checks files only.
 * Returns { ok, errors, warnings, issues, scene }.
 */
export async function assetQa({ root, project, scene = true, signal } = {}) {
  const started = Date.now()
  const issues = await fileChecks(project, path.join(root, 'private', 'assets'))
  let sceneInfo = null
  if (scene) {
    const result = await sceneChecks(root, project, { signal })
    // The file check already names missing models; skip the duplicate texture rows they cause.
    issues.push(...result.issues)
    const { issues: _drop, ...rest } = result
    sceneInfo = rest
  }
  const described = describeIssues(project, issues)
  const errors = described.filter(i => i.severity === 'error').length
  return {
    ok: errors === 0,
    errors,
    warnings: described.length - errors,
    issues: described,
    scene: sceneInfo,
    durationMs: Date.now() - started
  }
}
