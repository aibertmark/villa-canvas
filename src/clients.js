// 客户档案：每位客户一个独立文件夹 private/clients/<编号>/，里面是一套完整的项目。
// 设计、素材、照片级画面和链接都在客户自己的文件夹里，互不相通。整个文件夹可以直接复制备份。
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { requireFile, requireFolder } from '../server/files.mjs'
import { readJson, writeJson } from './render/background.js'
import { validateProject } from './validate.js'
import { REVISIONS, revisionsOf } from './share/review.js'

export const OWN = 'own'
export const STAGES = { active: '进行中', delivered: '已交付', archived: '已归档' }
export const clientId = /^[a-z0-9][a-z0-9-]{0,31}$/
const fail = (message, status = 400) => Object.assign(Error(message), { status })

/** 主项目的文件夹。账号类设置（云端服务、上传目的地）只存在那里，所有客户共用。 */
export function hubOf(root) {
  const up = path.dirname(root), above = path.dirname(up)
  return path.basename(up) === 'clients' && path.basename(above) === 'private' ? path.dirname(above) : root
}
const home = root => path.join(hubOf(root), 'private', 'clients')

async function read(root, id) {
  const folder = path.join(home(root), id)
  await requireFolder(folder)
  await requireFile(path.join(folder, 'client.json'), 65536)
  const { name, note = '', stage, created, revisions } = JSON.parse(await readFile(path.join(folder, 'client.json'), 'utf8'))
  if (typeof name !== 'string' || !name) throw Error('缺少客户名')
  return { id, name, note, stage: Object.hasOwn(STAGES, stage) ? stage : 'active', created, revisions: revisions ?? REVISIONS }
}

/** 全部客户，新建的在前。资料读不出来的也列出，不悄悄漏掉。 */
export async function listClients(root) {
  const names = await readdir(home(root), { withFileTypes: true }).catch(e => { if (e.code === 'ENOENT') return []; throw e })
  const rows = await Promise.all(names.filter(e => e.isDirectory() && clientId.test(e.name) && e.name !== OWN)
    .map(e => read(root, e.name).catch(() => ({ id: e.name, name: e.name, note: '', stage: 'active', created: '', broken: 'client.json 缺失或损坏' }))))
  return rows.sort((a, b) => String(b.created).localeCompare(String(a.created)) || b.id.localeCompare(a.id))
}

/** 编号对应的项目文件夹。own 是主项目。 */
export async function clientRoot(root, id) {
  if (id === OWN) return hubOf(root)
  if (!clientId.test(id || '')) throw fail('客户编号无效。')
  const folder = path.join(home(root), id)
  await requireFolder(folder).catch(() => { throw fail('没有编号为 ' + id + ' 的客户。', 404) })
  return folder
}

/** 这个文件夹属于哪位客户。主项目返回 null。 */
export const clientOf = async root => hubOf(root) === root ? null : read(root, path.basename(root)).catch(() => ({ id: path.basename(root), name: path.basename(root) }))

const words = (value, limit, what) => {
  const text = String(value ?? '').trim()
  if (text.length > limit) throw fail(`${what}最多 ${limit} 个字。`)
  return text
}
const nameOf = value => words(value, 60, '客户名') || (() => { throw fail('请填写客户名。') })()

// 新客户从一间空房开始，不带主项目或示例的任何设计。
const blank = title => ({
  version: 1, title,
  rooms: [{ id: 'room_1', name: '客厅', kind: 'empty', x: 0, z: 0, width: 5, depth: 4, height: 2.8, finishes: { floor: 'floor_oak', wall: 'wall_white', wood: 'wood_oak' } }],
  materials: [
    { id: 'floor_oak', name: '浅橡木地板', surface: 'floor', color: '#cdb491', pattern: 'oak' },
    { id: 'wall_white', name: '暖白乳胶漆', surface: 'wall', color: '#f3efe7', pattern: 'plain' },
    { id: 'wood_oak', name: '橡木木皮', surface: 'wood', color: '#c2a27a', pattern: 'oak' }
  ],
  routes: []
})

export async function createClient(root, { name, note, id, revisions = REVISIONS }) {
  name = nameOf(name)
  revisionsOf(revisions)
  note = words(note, 500, '备注')
  if (id !== undefined && (!clientId.test(id) || id === OWN)) throw fail('编号只能用小写字母、数字和连字符，最多 32 个，不能用 own。')
  const all = home(root), now = new Date().toISOString(), temp = path.join(all, '.new-' + randomUUID())
  const project = validateProject(blank(name))
  await mkdir(all, { recursive: true })
  await requireFolder(all)
  try {
    for (const folder of ['private/assets', '资料', '交付']) await mkdir(path.join(temp, folder), { recursive: true })
    await writeFile(path.join(temp, 'private', 'project.json'), JSON.stringify(project, null, 2) + '\n')
    await writeJson(path.join(temp, 'client.json'), { version: 1, name, note, stage: 'active', created: now, revisions })
    const day = new Date().toLocaleDateString('sv').replaceAll('-', '')
    // 改名到已有的文件夹会失败，因此同时新建也不会互相覆盖。
    for (let n = 1; ; n++) {
      const slug = id || day + '-' + n
      try { await rename(temp, path.join(all, slug)); return await read(root, slug) } catch (e) {
        if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(e.code) || n > 200) throw e
        if (id) throw fail('编号 ' + id + ' 已被使用。', 409)
      }
    }
  } finally { await rm(temp, { recursive: true, force: true }) }
}

export async function updateClient(root, id, { name, note, stage, revisions }) {
  if (id === OWN) throw fail('自己的项目没有客户资料。')
  const file = path.join(await clientRoot(root, id), 'client.json')
  if (stage !== undefined && !Object.hasOwn(STAGES, stage)) throw fail('阶段只能是 ' + Object.keys(STAGES).join('、') + '。')
  const old = await readJson(file, {}).catch(() => ({}))
  await writeJson(file, { version: 1, created: new Date().toISOString(), stage: 'active', ...old,
    name: name === undefined ? old.name || id : nameOf(name), ...(note !== undefined && { note: words(note, 500, '备注') }), ...(stage && { stage }), ...(revisions !== undefined && { revisions: revisionsOf(revisions) }) })
  return read(root, id)
}

/** 主项目和全部客户的文件夹。 */
export async function allProjects(root) {
  const hub = hubOf(root)
  return [{ id: OWN, name: '自己的项目', stage: 'active', root: hub }, ...(await listClients(hub)).map(c => ({ ...c, root: path.join(home(hub), c.id) }))]
}
