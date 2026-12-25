// 共用模型库：所有项目用过的家具模型都在主项目的 private/library/ 留一份，新客户可以直接用。
// 目录里有各项目的使用次数，只用于排序；界面和 MCP 只给出总数，不说来自哪位客户。
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MODEL_LIMIT, cloneFiles, ensureFolder, requireFile } from '../server/files.mjs'
import { OWN, allProjects, hubOf } from './clients.js'
import { unpackDesign } from './design.js'
import { boundsSize, glbBounds, readGlb } from './glb.js'
import { importBlenderKitModel, importPolyHavenModel, translateInteriorQuery } from './library.js'
import { wallGaps, wallTargets } from './plan-tools.js'
import { roomLevel } from './geometry.js'
import { readJson, writeJson } from './render/background.js'

const fail = (message, status = 400) => Object.assign(Error(message), { status })
const home = root => path.join(hubOf(root), 'private', 'library')
const indexFile = root => path.join(home(root), 'models.json')
const modelFile = (root, id) => path.join(home(root), id + '.glb')
export const modelId = /^[a-f0-9]{12}$/

// 从名称判断类型，靠前的优先。
const TYPES = [
  ['custom', '定制与铺装', /铺装|侧板|石面|踏步|护墙板|吸音|玻璃顶|背景墙|投影墙|平台(?!.*床)|花带|花池|挂箱|造景|\bpanel\b/i],
  ['bath', '卫浴', /马桶|洗手台|台盆|淋浴|浴缸|花洒|龙头|toilet|bath|shower|\bsink\b|basin/i],
  ['device', '电器设备', /冰箱|洗碗|烤箱|油烟|灶|洗衣|洗烘|空调|出风|回风|排风|投影|电视(?!柜)|fridge|oven|washer|television|\btv\b(?! stand)/i],
  ['light', '灯具', /灯|\b(?:\w*lamp|chandelier|light|pendant|sconce)\b/i],
  ['sofa', '沙发', /沙发|sofa|couch/i],
  ['seat', '椅凳', /椅|凳|chair|stool|bench|ottoman/i],
  ['storage', '柜架', /柜|架|抽箱|wardrobe|cabinet|shelf|bookcase|dresser|nightstand|sideboard|\btv stand/i],
  ['bed', '床', /床|\bbed\b/i],
  ['table', '桌几', /桌|几|吧台|梳妆台|table|desk/i],
  ['rug', '地毯布艺', /毯|抱枕|窗帘|rug|carpet|pillow|curtain/i],
  ['plant', '绿植花艺', /树|花|植|盆|草|plant|tree|flower|vase/i],
  ['decor', '装饰摆件', /画|雕|摆件|镜|书|泉|art|painting|sculpture|mirror|decor/i],
  ['other', '其他', /(?:)/]
]
export const modelTypes = Object.fromEntries(TYPES.map(([key, label]) => [key, label]))
const typeOf = name => TYPES.find(([, , test]) => test.test(name))[0]
// 这几类有明确的背面，靠墙摆过就能确认模型的朝向。
const BACKED = new Set(['sofa', 'bed', 'storage', 'bath', 'device'])

/** “羊毛地毯 客厅”“高脚吧椅 1”里后半截是位置或序号，共用时去掉。英文名原样保留。 */
export const plainName = name => (/\p{Script=Han}/u.test(name) ? name.trim().split(/[\s（(·]/)[0] || name : name).trim().slice(0, 60)

async function locked(root, task) {
  const dir = home(root), lock = path.join(dir, '.lock'), until = Date.now() + 8000
  await ensureFolder(path.dirname(dir))
  await ensureFolder(dir)
  for (;;) {
    try { await mkdir(lock); break } catch (e) {
      if (e.code !== 'EEXIST') throw e
      const held = await lstat(lock).catch(() => null)
      if (held && Date.now() - held.mtimeMs > 60000) { await rm(lock, { recursive: true, force: true }); continue }
      if (Date.now() > until) throw fail('模型库正在更新，请稍后重试。', 423)
      await new Promise(done => setTimeout(done, 40))
    }
  }
  try { return await task() } finally { await rm(lock, { recursive: true, force: true }) }
}
const blank = () => ({ version: 1, models: {}, origins: {}, seen: {}, skipped: {} })
const load = async root => ({ ...blank(), ...await readJson(indexFile(root), {}) })

/** 自动核对。能共用返回 {size}，不能返回 {reason}。 */
export function inspectModel(bytes) {
  let json
  try { ({ json } = readGlb(bytes)) } catch (e) { return { reason: e.message } }
  const box = glbBounds(json)
  if (!box) return { reason: '模型里没有可显示的网格' }
  const size = boundsSize(box)
  if ([...json.buffers || [], ...json.images || []].some(f => f.uri && !f.uri.startsWith('data:'))) return { reason: '贴图不在模型文件里，换到别的项目会丢失' }
  if ((json.meshes || []).some(m => m.primitives.some(p => p.material === undefined))) return { reason: '有的部分没有材质，会显示成灰色' }
  // 壁挂的模型底边悬空，高度从地面算起。
  if (box.min[1] > .01) size[1] = Math.round(box.max[1] * 1000) / 1000
  // 项目里家具尺寸最小 5 厘米，地毯这类薄的按 5 厘米登记。
  return { size: size.map(v => Math.max(.05, v)) }
}

/** 背面（约定朝 -Z）贴着墙，说明模型的朝向是对的。 */
export const backToWall = (room, item, walls) => wallGaps(room, item, walls).some(g => g.side === 'back' && g.dist < .12)

/** 吊灯、出风口从吊顶往下量，挂画、壁挂件从地面往上量。落地的不记。 */
function mountOf(room, item) {
  const y = item.position[1], top = y + (item.size?.[1] || 0) * (item.scale?.[1] || 1)
  if (!room || y < .05) return undefined
  return room.height - top < .25 ? { ceiling: Math.round((room.height - y) * 1000) / 1000 } : { floor: y }
}

const stable = config => {
  if (!config) return undefined
  const { type, sound, sliding, bindings } = config
  return { ...(type && { type }), ...(sound && { sound }), ...(sliding !== undefined && { sliding }), ...(bindings?.length && { bindings }) }
}

async function gather(root, index, { key, folder, project }) {
  const design = unpackDesign(project), uses = new Map(), counted = new Set()
  for (const p of [design.project, ...(project.comparison ? [design.other] : [])]) {
    const rooms = new Map(p.rooms.map(r => [r.id, r])), walls = new Map()
    for (const item of p.items || []) {
      // 定制柜按尺寸生成，留下来也没有第二家能用。
      if (!item.asset || !/\.glb$/i.test(item.asset) || item.cabinet || counted.has(item.id)) continue
      counted.add(item.id)
      const room = rooms.get(item.room), level = room && roomLevel(room)
      if (room && !walls.has(level)) walls.set(level, wallTargets(p, level).segments)
      if (!uses.has(item.asset)) uses.set(item.asset, [])
      uses.get(item.asset).push({ item, room, backed: Boolean(room) && BACKED.has(typeOf(item.name)) && backToWall(room, item, walls.get(level)) })
    }
  }
  const mine = new Set()
  for (const [asset, rows] of uses) {
    const from = path.join(folder, 'private', 'assets', asset)
    try {
      await requireFile(from, MODEL_LIMIT)
      const { size: bytes, mtimeMs } = await lstat(from), mark = `${key}/${asset}`, stamp = `${bytes}:${mtimeMs}`
      let id = index.seen[mark]?.stamp === stamp ? index.seen[mark].id : null, found = null
      if (!id || !index.models[id] && !index.skipped[id]) {
        const data = await readFile(from)
        id = createHash('sha256').update(data).digest('hex').slice(0, 12)
        index.seen[mark] = { stamp, id }
        if (!index.models[id]) found = inspectModel(data)
      }
      if (found?.reason) { index.skipped[id] = { name: plainName(rows[0].item.name), reason: found.reason }; continue }
      if (found) {
        const temp = path.join(home(root), `.new-${process.pid}-${id}`)
        await rm(temp, { force: true })
        await cloneFiles(from, temp)
        await rename(temp, modelFile(root, id))
        const name = plainName(rows.map(r => r.item.name).sort((a, b) => plainName(a).length - plainName(b).length)[0]), first = rows[0].item
        // 统一放大缩小多半是在纠正单位，跟着模型走。只拉长一边是迁就某个房间，不带走。
        const even = rows.map(r => r.item.scale || [1, 1, 1]).find(s => s.every(v => Math.abs(v - s[0]) < .001))
        delete index.skipped[id]
        const type = typeOf(name), mount = mountOf(rows[0].room, first)
        // 树按树干登记占地，人能从树冠下走过，沿用原来的。
        index.models[id] = { name, type, size: type === 'plant' && first.size || found.size, scale: even?.[0] ?? 1, bytes, ...(mount && { mount }), source: ['blenderkit', 'polyhaven'].includes(first.source) ? first.source : 'local',
          ...(first.sourceId && { sourceId: first.sourceId }), ...(stable(first.interaction) && { interaction: stable(first.interaction) }), ...index.origins[id], added: new Date().toISOString(), used: {} }
        delete index.origins[id]
      }
      const model = index.models[id]
      if (!model) continue
      // 同一个项目里可能有两份内容相同的文件，次数要加在一起。
      model.used[key] = (mine.has(id) ? model.used[key] : 0) + rows.length
      mine.add(id)
      if (rows.some(r => r.backed)) model.backed = true
    } catch { /* 这个文件读不了就跳过，不影响保存项目 */ }
  }
  for (const [id, model] of Object.entries(index.models)) if (!mine.has(id)) delete model.used[key]
}

/** 把项目里用到的模型收进库。不给 project 时检查主项目和全部客户。 */
export async function collectModels(root, project) {
  const hub = hubOf(root)
  if (project && !(project.items || []).some(i => i.asset) && !project.comparison) return
  const rows = project ? [{ key: hub === root ? OWN : path.basename(root), folder: root, project }] : [], ids = new Set()
  if (!project) for (const p of await allProjects(hub)) {
    ids.add(p.id)
    const data = await readJson(path.join(p.root, 'private', 'project.json'), null).catch(() => null)
    if (data?.items?.some(i => i.asset) || data?.comparison) rows.push({ key: p.id, folder: p.root, project: data })
  }
  if (!rows.length) return
  await locked(hub, async () => {
    const index = await load(hub), before = JSON.stringify(index)
    for (const row of rows) await gather(hub, index, row)
    // 项目删掉后不再计入使用次数，模型仍然留着。
    if (!project) for (const m of Object.values(index.models)) for (const key of Object.keys(m.used)) if (!ids.has(key)) delete m.used[key]
    if (JSON.stringify(index) !== before) await writeJson(indexFile(hub), index)
  })
}

const LICENSES = { cc_zero: 'CC0，可商用', royalty_free: '免版税，可用于作品，不能单独转卖模型' }
const base = id => String(id || '').replace(/^fx-v\d+:/, '')
// checked 靠墙用过，朝向正确；unsure 有背面但没核实过；any 不分正反。
const facingOf = m => m.backed ? 'checked' : BACKED.has(m.type) && !m.mount?.ceiling ? 'unsure' : 'any'
const shown = (id, m) => ({ id, name: m.name, type: m.type, typeName: modelTypes[m.type], size: m.size.map(v => Math.round(v * m.scale * 1000) / 1000), facing: facingOf(m), mb: Math.round(m.bytes / 1e5) / 10,
  uses: Object.values(m.used).reduce((a, b) => a + b, 0), projects: Object.keys(m.used).length, source: m.source, license: LICENSES[m.license] || m.license || (m.source === 'polyhaven' ? LICENSES.cc_zero : '未记录'),
  ...(m.author && { author: m.author }), ...(m.source !== 'local' && m.sourceId && { page: m.source === 'blenderkit' ? `https://www.blenderkit.com/asset-gallery-detail/${base(m.sourceId)}/` : `https://polyhaven.com/a/${m.sourceId}` }), ...(m.hidden && { hidden: true }) })

/** 查找共用模型。同一个模型的不同尺寸合成一条，其余尺寸列在 sizes 里。 */
export async function findModels(root, { query = '', type, limit = 24, hidden = false, refresh = true } = {}) {
  if (refresh) await collectModels(root).catch(e => { if (e.status !== 423) throw e })
  const index = await load(root), words = String(query).toLowerCase().split(/\s+/).filter(Boolean), groups = new Map()
  for (const [id, m] of Object.entries(index.models)) {
    if (Boolean(m.hidden) !== hidden || type && m.type !== type) continue
    const hay = [m.name, modelTypes[m.type], translateInteriorQuery(m.name), translateInteriorQuery(modelTypes[m.type])].join(' ').toLowerCase()
    if (!words.every(w => hay.includes(w) || translateInteriorQuery(w) && translateInteriorQuery(w).split(' ').every(t => hay.includes(t)))) continue
    const row = shown(id, m), key = m.sourceId ? m.name + '|' + base(m.sourceId) : id
    groups.set(key, [...(groups.get(key) || []), row])
  }
  // 搜“床”时，床排在床头柜和床尾凳前面。
  const fits = m => words.some(w => m.typeName === w || translateInteriorQuery(m.typeName) === w)
  const order = Object.keys(modelTypes).filter(k => k !== 'custom').concat('custom')
  const items = [...groups.values()].map(rows => {
    const [first, ...rest] = rows.sort((a, b) => b.uses - a.uses)
    return { ...first, ...(rest.length && { sizes: rows.map(r => ({ id: r.id, size: r.size })) }) }
  }).sort((a, b) => fits(b) - fits(a) || (a.type === 'custom') - (b.type === 'custom') || b.projects - a.projects || b.uses - a.uses || order.indexOf(a.type) - order.indexOf(b.type))
  const types = {}
  for (const m of Object.values(index.models)) if (!m.hidden) types[m.type] = (types[m.type] || 0) + 1
  return { provider: 'library', query, total: items.length, items: items.slice(0, limit), types, skipped: Object.values(index.skipped) }
}

async function modelOf(root, id) {
  if (!modelId.test(id || '')) throw fail('模型编号无效。')
  const model = (await load(root)).models[id]
  if (!model) throw fail('共用模型库里没有这个模型。', 404)
  return model
}

/** 把模型放进当前项目的素材，返回摆放时要写的字段。plan 为真时只查不复制。 */
export async function useModel(root, id, { plan = false } = {}) {
  const m = await modelOf(root, id), asset = `lib_${id}.glb`
  if (!plan) {
    const folder = path.join(root, 'private', 'assets'), to = path.join(folder, asset), from = modelFile(root, id)
    await requireFile(from, MODEL_LIMIT).catch(() => { throw fail('模型库里的文件不见了，请重新下载这个模型。', 404) })
    await ensureFolder(path.join(root, 'private'))
    await ensureFolder(folder)
    if (!await requireFile(to, MODEL_LIMIT).then(() => true, () => false)) {
      const temp = path.join(folder, `.lib-${process.pid}-${Date.now()}-${id}`)
      await cloneFiles(from, temp)
      await rename(temp, to)
    }
  }
  return { file: asset, name: m.name, facing: facingOf(m), ...(m.mount && { mount: m.mount }),
    item: { asset, size: m.size, scale: [m.scale, m.scale, m.scale], source: m.source, ...(m.sourceId && { sourceId: m.sourceId }), ...(m.interaction && Object.keys(m.interaction).length && { interaction: structuredClone(m.interaction) }) } }
}

export async function editModel(root, id, { name, hidden }) {
  await modelOf(root, id)
  await locked(root, async () => {
    const index = await load(root), m = index.models[id]
    if (name !== undefined) {
      const text = String(name).trim()
      if (!text || text.length > 60) throw fail('名称须为 1 到 60 个字。')
      m.name = text; m.type = typeOf(text)
    }
    if (hidden === true) m.hidden = true
    if (hidden === false) delete m.hidden
    await writeJson(indexFile(root), index)
  })
  return shown(id, await modelOf(root, id))
}

/** 从网上下载模型，并记下许可和作者。放进房间并保存后，会自动收进共用模型库。 */
export async function downloadModel(root, source, { license, author, ...args }) {
  const result = await (source === 'blenderkit' ? importBlenderKitModel : importPolyHavenModel)({ root, ...args })
  const id = createHash('sha256').update(await readFile(path.join(root, 'private', 'assets', result.file))).digest('hex').slice(0, 12)
  const origin = { license: source === 'polyhaven' ? 'cc_zero' : String(license || '').slice(0, 40), author: String(author || '').trim().slice(0, 80), original: result.name }
  await locked(root, async () => {
    const index = await load(root), kept = Object.fromEntries(Object.entries(origin).filter(([, v]) => v))
    if (index.models[id]) Object.assign(index.models[id], kept); else index.origins[id] = kept
    await writeJson(indexFile(root), index)
  }).catch(() => {})
  return result
}

/** 模型或缩略图的文件路径，供网页读取。 */
export async function modelAsset(root, name) {
  const [, id, ext] = /^([a-f0-9]{12})\.(glb|jpg)$/.exec(name) || []
  if (!id) throw fail('没有这个文件。', 404)
  const file = path.join(home(root), name)
  await requireFile(file, ext === 'glb' ? MODEL_LIMIT : 2 ** 19).catch(() => { throw fail('没有这个文件。', 404) })
  return file
}
export async function saveThumb(root, id, bytes) {
  await modelOf(root, id)
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8) || bytes.length > 2 ** 19) throw fail('缩略图须是 512 KB 以内的 JPEG。')
  const file = path.join(home(root), id + '.jpg'), temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, bytes)
  await rename(temp, file)
}
