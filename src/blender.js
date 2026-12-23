import { execFile, spawn } from 'node:child_process'
import { visualModel } from './visual.js'
import { randomUUID } from 'node:crypto'
import { mkdir, lstat, readFile, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(import.meta.dirname, '..')

async function statFile(filePath) {
  try {
    const s = await lstat(filePath)
    if (!s.isFile()) return null
    return { size: s.size, updatedAt: s.mtime.toISOString() }
  } catch {
    return null
  }
}

export async function findBlenderBinary() {
  const candidates = [
    process.env.BLENDER_BIN,
    process.platform === 'darwin' ? '/Applications/Blender.app/Contents/MacOS/Blender' : null,
    'blender'
  ].filter(Boolean)

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 8000 })
      const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'Blender'
      return { available: true, binary: bin, version: firstLine }
    } catch {
      // 尝试下一个候选路径
    }
  }
  return { available: false, binary: null, version: null }
}

export async function getBlenderStatus({ root = repoRoot } = {}) {
  const [info, projectStat, blendStat, glbStat] = await Promise.all([
    findBlenderBinary(),
    statFile(path.join(root, 'private', 'project.json')),
    statFile(path.join(root, 'private', 'scene.blend')),
    statFile(path.join(root, 'private', 'assets', 'blender_preview.glb'))
  ])
  return {
    ...info,
    hasPrivateProject: Boolean(projectStat),
    hasBlend: Boolean(blendStat),
    blendSize: blendStat?.size || 0,
    blendUpdatedAt: blendStat?.updatedAt || null,
    hasPreviewGlb: Boolean(glbStat),
    previewGlbSize: glbStat?.size || 0
  }
}

function parseMarkedJson(stdout, marker) {
  const lines = stdout.split(/\r?\n/).reverse()
  for (const line of lines) {
    const idx = line.indexOf(marker)
    if (idx !== -1) return JSON.parse(line.slice(idx + marker.length))
  }
  return null
}

export async function buildBlenderScene({ root = repoRoot, exportGlb = false } = {}) {
  const info = await findBlenderBinary()
  if (!info.available) throw Object.assign(new Error('未在本机检测到 Blender，请安装 Blender 或设置环境变量 BLENDER_BIN。'), { status: 503 })
  const projectPath = path.join(root, 'private', 'project.json')
  if (!(await statFile(projectPath))) {
    throw Object.assign(new Error('请先保存本地项目（private/project.json），再生成 Blender 场景。'), { status: 400 })
  }
  const blendPath = path.join(root, 'private', 'scene.blend')
  const glbPath = path.join(root, 'private', 'assets', 'blender_preview.glb')
  const scriptPath = path.join(repoRoot, 'blender', 'build_scene.py')
  const snapshot = path.join(root, 'private', '.build-' + randomUUID() + '.json')
  const model = visualModel(JSON.parse(await readFile(projectPath, 'utf8')))
  const args = ['-b', '--python-exit-code', '1', '--python', scriptPath, '--', '--project', snapshot, '--output', blendPath]
  if (exportGlb) args.push('--export-glb', glbPath)

  const started = Date.now()
  await writeFile(snapshot, JSON.stringify(model), { mode: 0o600, flag: 'wx' })
  const { stdout } = await execFileAsync(info.binary, args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
    .finally(() => unlink(snapshot))
  const summary = parseMarkedJson(stdout, 'RC_BUILD_RESULT:')
  const blendStat = await statFile(blendPath)
  if (!blendStat) throw new Error('Blender 执行结束，但未生成 private/scene.blend。')
  return {
    ok: true,
    durationMs: Date.now() - started,
    blendFile: 'private/scene.blend',
    blendSize: blendStat.size,
    glbFile: exportGlb ? 'blender_preview.glb' : null,
    summary
  }
}

export async function exportBlenderGlb({ root = repoRoot, collection = '' } = {}) {
  const info = await findBlenderBinary()
  if (!info.available) throw Object.assign(new Error('未在本机检测到 Blender。'), { status: 503 })
  const blendPath = path.join(root, 'private', 'scene.blend')
  if (!(await statFile(blendPath))) {
    throw Object.assign(new Error('尚未生成 private/scene.blend，请先执行一次建模。'), { status: 400 })
  }
  if (collection && !/^[a-zA-Z0-9_-]{1,64}$/.test(collection)) {
    throw Object.assign(new Error('集合名称不合法。'), { status: 400 })
  }
  const glbPath = path.join(root, 'private', 'assets', 'blender_preview.glb')
  const scriptPath = path.join(repoRoot, 'blender', 'assets_helper.py')
  const args = ['-b', blendPath, '--python-exit-code', '1', '--python', scriptPath, '--', '--output', glbPath]
  if (collection) args.push('--export-collection', collection)

  const started = Date.now()
  const { stdout } = await execFileAsync(info.binary, args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
  const parsed = parseMarkedJson(stdout, 'RC_EXPORT_RESULT:')
  const glbStat = await statFile(glbPath)
  if (!glbStat) throw new Error('导出 GLB 失败。')
  return {
    ok: true,
    durationMs: Date.now() - started,
    file: 'blender_preview.glb',
    url: '/assets/blender_preview.glb',
    size: parsed?.size || glbStat.size
  }
}

export async function openInBlender({ root = repoRoot } = {}) {
  const info = await findBlenderBinary()
  if (!info.available) throw Object.assign(new Error('未在本机检测到 Blender。'), { status: 503 })
  const blendPath = path.join(root, 'private', 'scene.blend')
  if (!(await statFile(blendPath))) {
    throw Object.assign(new Error('尚未生成 private/scene.blend，请先点击生成场景。'), { status: 400 })
  }
  const cmd = process.platform === 'darwin' ? 'open' : info.binary
  const args = process.platform === 'darwin' ? ['-a', 'Blender', blendPath] : [blendPath]
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
  child.unref()
  return { ok: true, opened: 'private/scene.blend' }
}

// Keep the working .blend and any previous bake intact. Project transactions
// register the new files only after both passes have succeeded.
export async function bakeWalk(root, project, rooms, samples, bakeSize=2048) {
  if(![256,2048,4096].includes(bakeSize)) throw Error('无效光照尺寸')
  const info = await findBlenderBinary()
  if (!info.available) throw Error('未检测到 Blender')
  const dir = path.join(root, 'private')
  const assets = path.join(dir, 'assets')
  await mkdir(assets, {recursive:true})
  if (!(await lstat(assets)).isDirectory()) throw Error('素材目录必须为普通目录')
  const token = randomUUID()
  const base = path.join(dir, '.walk-' + token)
  const entries = rooms.map((r,i) => ({
    room:r.id, ...(bakeSize>256?{bakeSize,field:'field-'+token+'-'+i+'.png'}:{}), light:'walk-'+token+'-'+i+'.png', probe:'walk-'+token+'-'+i+'.hdr'
  }))
  const data = {...visualModel(project), _size:bakeSize, _walk:entries, _samples:samples}
  await writeFile(base+'.json', JSON.stringify(data), {flag:'wx',mode:0o600})
  try {
    await execFileAsync(info.binary, ['-b','--factory-startup','--python-exit-code','1',
      '-P',path.join(repoRoot,'blender','bake_walk.py'),'--',base+'.json'],
      {timeout:Math.min(86400000,3600000*rooms.length),maxBuffer:32*1024*1024})
    for (const e of entries) for (const name of [e.light,e.probe,e.field].filter(Boolean)) {
      if (!(await statFile(path.join(assets,name)))?.size) throw Error('光照烘焙输出不完整')
    }
    return entries
  } catch (error) {
    await Promise.allSettled(entries.flatMap(e=>[e.light,e.probe,e.field].filter(Boolean)).map(f=>unlink(path.join(assets,f))))
    throw Error('烘焙失败 '+(error.stdout?.slice(-650)||error.message))
  } finally {
    await Promise.allSettled(['.json','.blend','.blend1'].map(ext=>unlink(base+ext)))
  }
}
