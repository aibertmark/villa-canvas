import { execFile } from 'node:child_process'
import { cp, lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const MB = 2 ** 20
export const PROJECT_LIMIT = 4 * MB
export const ASSET_LIMIT = 32 * MB
export const MODEL_LIMIT = 64 * MB
const BAKED_LIMIT = 96 * MB
const bakedName = /^(?:cloud\d+|walk|field)-[a-f0-9-]+(?:-field)?\.(png|hdr)$/

// lstat 不跟随符号链接，因此链接在这里既不是文件也不是目录，会被挡下。
export async function requireFile(target, limit) {
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('此处需要普通文件')
  if (info.size > limit) throw new Error('文件超过大小上限')
}

export async function requireFolder(target) {
  if (!(await lstat(target)).isDirectory()) throw new Error('此处需要普通目录')
}

export async function ensureFolder(target) {
  try {
    await requireFolder(target)
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('目录类型不合法，不能使用符号链接')
    // 可能有另一个进程抢先建好，之后再确认一次类型。
    await mkdir(target).catch(late => { if (late.code !== 'EEXIST') throw late })
    await requireFolder(target)
  }
}

/** 是否已有个人项目。没有 private 或其中没有 project.json 都算没有，其他异常一律上报。 */
export async function hasPrivateProject(root) {
  const personal = path.join(root, 'private')
  const missing = error => { if (error.code === 'ENOENT') return true; throw new Error('private 须是普通目录，且可以读取') }
  if (await requireFolder(personal).catch(missing)) return false
  return !(await lstat(path.join(personal, 'project.json')).then(() => false, missing))
}

/** 返回素材的完整路径。文件名已由校验规则限定，不含目录成分。 */
export async function assetPath(projectFolder, name) {
  const folder = path.join(projectFolder, 'assets')
  await requireFolder(folder)
  const limit = bakedName.test(name) ? BAKED_LIMIT : /\.gl(?:b|tf)$/i.test(name) ? MODEL_LIMIT : ASSET_LIMIT
  const target = path.join(folder, name)
  await requireFile(target, limit)
  return target
}

/** 复制文件或文件夹，磁盘支持时与原件共用空间。Node 自带的复制在 macOS 上总会多占一份。 */
export async function cloneFiles(from, to) {
  const flags = { darwin: ['-Rc'], linux: ['-R', '--reflink=auto'] }[process.platform]
  if (flags) await promisify(execFile)('/bin/cp', [...flags, from, to])
  else await cp(from, to, { recursive: true })
}
