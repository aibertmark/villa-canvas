// 装修预算：工程量从设计直接量取，单价取参考价，两者都可以逐项改。网页、MCP 和 Excel 导出共用这一份计算。
import { AI_NOTE, budgetDefaults, budgetItem, budgetItems, budgetSections, tiers } from './budget-items.js'
import { furnishings, resolveWalls } from './design.js'
import { formatLevel, partitionLength, pointInPolygon, roomArea, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { identify } from './interactions.js'
import { routeTerminals } from './mep.js'
import { stairCore } from './stair.js'

const outdoor = r => ['courtyard', 'terrace'].includes(r.kind)
const round = (v, n = 2) => Math.round((v + Number.EPSILON) * 10 ** n) / 10 ** n
const sum = (list, value = v => v) => list.reduce((n, v) => n + value(v), 0)
const words = m => [m?.name, m?.spec].join(' ')

/** 地面按材质归类。名称里写明的优先，其次看示意纹理。 */
function floorKind(m) {
  if (/人字|鱼骨|herringbone|chevron/i.test(words(m))) return 'floorHerringbone'
  if (/大板|岩板|1200\s*[×x*]\s*2400|slab/i.test(words(m))) return 'floorSlab'
  if (/洞石|大理石|奢石|石材|花岗|莱姆|marble|travertine/i.test(words(m)) || ['marble', 'travertine'].includes(m?.pattern)) return 'floorStone'
  if (/木|橡|柚|oak|wood|teak|walnut/i.test(words(m)) || ['oak', 'walnut'].includes(m?.pattern)) return 'floorWood'
  return 'floorTile'
}
function wallKind(m) {
  if (m?.surface === 'wood') return 'panel'
  if (/洞石|大理石|奢石|石材|岩板|marble|travertine/i.test(words(m)) || ['marble', 'travertine'].includes(m?.pattern)) return 'wallStone'
  if (/墙布|墙纸|壁纸|壁布|wallpaper/i.test(words(m))) return 'wallPaper'
  if (/木饰面|护墙|胡桃|橡木/i.test(words(m)) || ['oak', 'walnut'].includes(m?.pattern)) return 'panel'
  return /微水泥|艺术漆|灰泥|硅藻|microcement|plaster/i.test(words(m)) ? 'wallArt' : 'wallPaint'
}

// 家具按名称归类，先匹配的优先。panel 与 cabinet 另算面积。
const kinds = [
  [null, /踏步|平台|铺装|门廊|玻璃顶|天窗|雨棚|花池|花带|挂箱|石柱|盆栽|树|微景观|造景|干景|壁泉|外机|出风口|回风口|排风口|设备箱|镜$|canopy|sunroof|steps/i],
  ['panel', /护墙|背景墙|投影墙|电视墙|吸音墙|软包墙|木饰面|墙板|wall.?panel/i],
  ['sideTable', /茶几|边几|圆凳|床尾凳|换鞋凳|脚凳|长凳|coffee.?table|ottoman/i],
  ['smallJoinery', /床头柜|书桌|梳妆台|night.?stand|\bdesk\b/i],
  ['cabinet', /柜|橱|书架|中岛|岛台|吧台|洗手台|台盆|设备墙|cabinet|wardrobe|bookcase|vanity|island/i],
  ['stool', /吧椅|bar.?stool/i], ['sofa', /沙发|双人位|双人座|三人位|sofa|couch/i], ['armchair', /单椅|休闲椅|躺椅|扶手椅|armchair|lounge.?chair/i],
  ['table', /餐桌|圆桌|茶桌|dining.?table/i], ['chair', /椅|chair/i], ['bed', /床(?!头|尾|品)|\bbed\b/i], ['rug', /地毯|\brug\b/i],
  ['lamp', /壁灯|吊灯|落地灯|台灯|柱灯|lamp|pendant|chandelier/i]
]
const kindOf = name => kinds.find(([, pattern]) => pattern.test(name))?.[0] ?? null
/** 石材侧板、台面板是柜子的零件，不再单算一组柜子。 */
const isPart = name => /(台面|侧板|层板)( ?[东南西北左右])?$/.test(name)

function countItems(project) {
  const count = {}, area = { cabinet: 0, panel: 0, counter: 0 }, covered = new Map()
  const add = (key, n = 1) => { count[key] = (count[key] || 0) + n }
  for (const room of project.rooms) for (const item of furnishings(project, room)) {
    const name = String(item.name || '')
    const [w, h, d] = (item.size || [.9, .8, .9]).map((v, i) => v * Math.abs(item.scale?.[i] ?? 1))
    let kind = kindOf(name)
    if (kind === 'smallJoinery') kind = /定制|悬浮/.test(name) ? 'cabinet' : 'small'
    const type = identify(item)
    if (kind === 'panel') area.panel += w * h
    else if (kind === 'cabinet' && !isPart(name) && type !== 'fridge') {
      area.cabinet += w * h
      if (h >= .7 && h <= 1.15 || /洗手台|台盆/.test(name)) area.counter += w * d
    } else if (kind && kind !== 'cabinet') add(outdoor(room) && kind !== 'lamp' ? 'outdoorFurniture' : kind)
    if (kind === 'panel' || kind === 'cabinet' && h >= 2.3) covered.set(room.id, (covered.get(room.id) || 0) + w * h)
    if (/餐桌椅组/.test(name)) add('chair', 6)
    for (const [key, hit] of [['fridge', type === 'fridge'], ['wine', type === 'bar'], ['dishwasher', type === 'dishwasher'], ['oven', type === 'oven' || /蒸烤|烤箱/.test(name)], ['laundry', type === 'washer'],
      ['toilet', type === 'toilet'], ['shower', type === 'shower'], ['tub', /浴缸|bathtub/i.test(name)], ['basin', /洗手台|台盆|vanity/i.test(name)], ['hob', type === 'hob' || type === 'hood' || /水槽/.test(name)],
      ['tv', /电视(?!墙|背景|柜)|television|\btv\b/i.test(name) || /电视.*(墙|柜)|投影墙/.test(name)], ['robot', /机器人|robot/i.test(name)]]) if (hit) add(key)
    if (/双台盆|双盆/.test(name)) add('basin')
  }
  return { count, area, covered }
}

/** 外墙长度：墙外侧没有同层的其他房间。每 10 厘米取一点。 */
function outsideLength(room, peers) {
  return sum(roomWalls(room), w => {
    const steps = Math.max(1, Math.round(w.length / .1))
    let out = 0
    for (let i = 0; i < steps; i++) {
      const t = (i + .5) / steps * w.length, p = w.a.map((v, k) => v + w.dir[k] * t - w.inward[k] * .06)
      if (!peers.some(r => r !== room && pointInPolygon(p[0], p[1], roomContour(r)))) out++
    }
    return out / steps * w.length
  })
}

/** 从设计量取工程量。estimated 为 true 的是按面积或经验推算，没有从图上直接数到。 */
export function takeoff(project) {
  const model = resolveWalls(project), materials = new Map(project.materials.map(m => [m.id, m]))
  const q = {}, notes = {}
  const add = (key, n) => { q[key] = (q[key] || 0) + n }
  const { count, area, covered } = countItems(project)
  const inside = model.rooms.filter(r => !outdoor(r)), baths = inside.filter(r => r.kind === 'bath')
  const levels = new Set(inside.map(roomLevel))
  const rooms = []

  for (const room of model.rooms) {
    const floor = roomArea(room), walls = roomWalls(room).filter(w => !room.openWalls?.includes(w.index)), perimeter = sum(walls, w => w.length)
    const openings = room.openings.filter(o => !room.openWalls?.includes(o.wall)), holes = sum(openings, o => o.width * o.height)
    const kind = floorKind(materials.get(room.finishes.floor)), wet = room.kind === 'bath', out = outdoor(room)
    rooms.push({ id: room.id, level: formatLevel(roomLevel(room)), name: room.name, use: out ? '户外' : wet ? '卫生间' : '室内', floor: materials.get(room.finishes.floor)?.name || '',
      area: round(floor), perimeter: round(perimeter), height: room.height, openings: round(holes), wall: round(Math.max(0, perimeter * room.height - holes)) })
    if (out) {
      add(room.kind === 'terrace' ? 'terrace' : 'yard', floor)
      if (room.kind === 'terrace' || roomLevel(room) < 0) add('proofOpen', floor + sum(roomWalls(room), w => w.length) * .3)
      continue
    }
    add(kind, floor)
    if (wet) {
      add('bathWall', Math.max(0, perimeter * Math.min(room.height, 2.7) - holes))
      add('proofBath', floor + perimeter * 1.8)
      continue
    }
    // 柜子和护墙板挡住的墙不再刷漆，按各面墙的面积分摊。
    const faces = walls.map(w => ({ kind: wallKind(materials.get(room.wallFinishes?.[w.index] || room.finishes.wall)), area: Math.max(0, w.length * room.height - sum(openings.filter(o => o.wall === w.index), o => o.width * o.height)) }))
    const total = sum(faces.filter(f => f.kind !== 'panel'), f => f.area), left = total ? Math.max(0, total - (covered.get(room.id) || 0)) / total : 0
    for (const f of faces) add(f.kind, f.area * (f.kind === 'panel' ? 1 : left))
  }

  const cellar = model.rooms.filter(r => roomLevel(r) < 0)
  for (const room of cellar.filter(r => !outdoor(r))) add('damp', roomArea(room) + outsideLength(room, cellar) * room.height)

  // 门窗：共墙洞口只算一次。洞口外侧没有室内房间的算外门。
  const doors = []
  for (const room of model.rooms) {
    const walls = roomWalls(room)
    for (const o of room.openings) if (!o.mirror && walls[o.wall]) {
      const w = walls[o.wall], p = w.a.map((v, k) => v + w.dir[k] * (o.offset + o.width / 2) - w.inward[k] * .06)
      const next = model.rooms.find(r => r !== room && roomLevel(r) === roomLevel(room) && pointInPolygon(p[0], p[1], roomContour(r)))
      doors.push({ ...o, exterior: outdoor(room) || !next || outdoor(next), yard: outdoor(room) && (!next || outdoor(next)) })
    }
  }
  for (const w of project.walls || []) for (const o of w.openings || []) doors.push({ ...o, inGlass: w.material === 'glass' })
  for (const o of doors) {
    if (o.inGlass || o.kind === 'archway') continue
    if (o.kind === 'window' || o.leaf === 'glass' || !o.leaf && o.width >= 1.55) { add('window', o.width * o.height); if (o.exterior && o.width >= 1.2) add('curtain', 1) }
    else add(o.yard ? 'gate' : o.exterior ? 'entryDoor' : 'door', 1)
  }

  for (const w of project.walls || []) {
    const face = Math.max(0, partitionLength(w) * w.height - sum(w.openings || [], o => o.width * o.height))
    if (/栏杆|护栏|railing/i.test(w.name) || w.material === 'glass' && w.height <= 1.4) add('balustrade', partitionLength(w))
    else if (w.material === 'glass') add('glassWall', face)
    else { add('partition', face); add(wallKind(materials.get(w.material)), face * 2) }
  }

  const core = stairCore(project)
  if (core?.flights.length) {
    const steps = sum(core.flights, f => f.risers)
    add('stairCurved', steps)
    add('stairRail', steps * .29)
    if (core.style.elevator !== 'none') { add('liftStop', core.floors.length); add('lift', 1) }
  }

  const indoor = sum(inside, roomArea), kitchen = inside.some(r => r.kind === 'kitchen' || r.kind === 'open_hall') || count.hob ? 1 : 0
  const points = { water: 0, power: 0, light: 0, network: 0 }
  for (const t of routeTerminals(project)) points[t.kind]++
  points.water += project.rooms.filter(r => r.services?.drain).length
  // 图上只画了个别线路时，点位数不能代表全屋，改按面积和用水房间估。
  const guess = { power: indoor * .45, light: indoor * .32, network: indoor * .1, water: baths.length * 9 + kitchen * 6 }
  for (const [kind, key] of [['power', 'pointPower'], ['light', 'pointLight'], ['network', 'pointNetwork'], ['water', 'pointWater']]) {
    if (points[kind] >= guess[kind] * .4 && points[kind]) q[key] = points[kind]
    else { q[key] = Math.round(guess[kind]); notes[key] = `图上只有 ${points[kind]} 个点位，先按面积和用水房间估` }
  }
  // 卫生间没有摆洁具时，每间按一套基本配置算。
  for (const key of ['toilet', 'basin']) { q[key] = Math.max(count[key] || 0, baths.length); if ((count[key] || 0) < baths.length) notes[key] = '有卫生间还没摆洁具，先按每间一套算' }
  q.shower = count.shower || Math.max(0, baths.length - (count.tub || 0))
  for (const key of ['tub', 'dishwasher', 'oven', 'wine', 'laundry', 'tv', 'robot', 'lamp', 'sofa', 'armchair', 'table', 'chair', 'stool', 'bed', 'small', 'sideTable', 'rug']) q[key] = count[key] || 0
  q.fridge = Math.max(count.fridge || 0, kitchen)
  add('panel', area.panel)
  Object.assign(q, { indoor, one: 1, levels: levels.size, bath: baths.length, kitchen, wetUnits: baths.length + kitchen, cabinet: area.cabinet, counter: area.counter,
    basement: cellar.some(r => !outdoor(r)) ? 1 : 0, basementBath: cellar.some(r => r.kind === 'bath') ? 1 : 0 })
  notes.stairRail = '按每步 0.29 米估'
  notes.counter = '按矮柜和洗手台的占地估'
  const estimated = new Set(Object.keys(notes))
  return { rooms, quantities: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, round(v)])), notes, estimated }
}

/** 项目里保存的预算设置，缺省时用默认值。 */
export const budgetOptions = project => ({ ...budgetDefaults, ...Object.fromEntries(Object.keys(budgetDefaults).filter(k => project.budget?.[k] !== undefined).map(k => [k, project.budget[k]])) })

/** 算出三档预算。所有金额为人民币元，单价由 project.budget 覆盖参考价。 */
export function renovationBudget(project) {
  const measured = takeoff(project), options = budgetOptions(project), saved = project.budget?.lines || {}
  const line = (base, change) => {
    const include = change.include ?? base.include, quantity = change.quantity ?? base.auto, rates = change.rates ?? base.rates
    const local = base.local ? options.region : 1
    return { ...base, include, quantity, rates, changed: Object.keys(change).length > 0, note: change.note ?? base.note, amounts: rates.map(r => include ? round(quantity * r * local) : 0) }
  }
  const rows = budgetItems.map(item => line({ id: item.id, section: item.section, name: item.name, unit: item.unit, key: item.quantity, factor: item.factor, local: item.local, basis: item.basis, include: !item.off, rates: item.rates,
    auto: round((measured.quantities[item.quantity] || 0) * item.factor),
    note: [saved[item.id]?.quantity === undefined && measured.notes[item.quantity], item.note].filter(Boolean).join('。') }, saved[item.id] || {}))
  for (const x of project.budget?.extra || []) rows.push({ ...line({ id: x.id, section: x.section, name: x.name, unit: x.unit, local: x.local === true, basis: '自填', include: x.include !== false, rates: x.rates, auto: x.quantity, note: x.note || '' }, {}), custom: true })
  const three = pick => [0, 1, 2].map(i => round(pick(i)))
  const sections = budgetSections.map(s => {
    const own = rows.filter(r => r.section === s.id)
    return { ...s, rows: own, amounts: three(i => sum(own, r => r.amounts[i])) }
  })
  const subtotal = three(i => sum(sections, s => s.amounts[i])), base = three(i => sum(sections.filter(s => s.fee), s => s.amounts[i]))
  const management = three(i => base[i] * options.management), contingency = three(i => (subtotal[i] + management[i]) * options.contingency)
  const total = [0, 1, 2].map(i => Math.round((subtotal[i] + management[i] + contingency[i]) / 1000) * 1000)
  return { options, sections, subtotal, management, contingency, total, indoorArea: measured.quantities.indoor, perSquare: total.map(v => measured.quantities.indoor ? Math.round(v / measured.quantities.indoor) : null), ...measured }
}

/** 改一项。patch 里为 null 的字段恢复自动值，全部恢复后这一项不再保存。 */
export function setBudgetLine(project, id, patch) {
  const extra = project.budget?.extra?.find(x => x.id === id)
  if (!extra && !budgetItem.has(id)) throw Error('没有编号为 ' + id + ' 的预算项目。')
  project.budget ??= {}
  // 价改了，原来的 AI 依据就不再适用。
  if (patch.rates !== undefined && patch.note === undefined && (extra || project.budget.lines?.[id])?.note?.startsWith(AI_NOTE)) patch = { ...patch, note: null }
  if (extra) {
    for (const [k, v] of Object.entries(patch)) {
      if (v !== null && v !== '') extra[k] = v
      else if (['note', 'include', 'local'].includes(k)) delete extra[k]
      else throw Error('自己添加的项目没有自动值，' + k + ' 不能清空。')
    }
    return
  }
  const lines = project.budget.lines ??= {}, next = { ...lines[id] }
  for (const [k, v] of Object.entries(patch)) if (v === null || v === '') delete next[k]; else next[k] = v
  if (Object.keys(next).length) lines[id] = next
  else delete lines[id]
  tidyBudget(project)
}

export function setBudgetOptions(project, patch) {
  project.budget ??= {}
  for (const k of Object.keys(budgetDefaults)) if (patch[k] !== undefined) { if (patch[k] === budgetDefaults[k]) delete project.budget[k]; else project.budget[k] = patch[k] }
  tidyBudget(project)
}

export function removeBudgetLine(project, id) {
  const extra = project.budget?.extra || [], at = extra.findIndex(x => x.id === id)
  if (at < 0) throw Error('只能删除自己添加的项目。系统自带的项目请设为不计入。')
  extra.splice(at, 1)
  tidyBudget(project)
}

/** 没有内容的设置不写进项目文件。 */
function tidyBudget(project) {
  const b = project.budget
  if (b.lines && !Object.keys(b.lines).length) delete b.lines
  if (b.extra && !b.extra.length) delete b.extra
  if (!Object.keys(b).length) delete project.budget
}

export const money = v => '¥' + Math.round(v).toLocaleString('en-US')
export const tierText = values => values.map((v, i) => `${tiers[i]} ${round(v / 10000, 1)} 万`).join('，')
