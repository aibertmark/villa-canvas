import { interactionTools } from './interaction.mjs'
import { photoStatus, startPhoto, stopPhoto } from '../src/render/photo-jobs.js'
import { cloudStatus, planCloud, startCloud, stopCloud, undoCloud, useCloud } from '../src/render/photo-cloud-jobs.js'
import { budgetTools } from './budget.mjs'
import { libraryTools } from './library.mjs'
import { clientTools } from './clients.mjs'
import { shareTools } from './share.mjs'
import { validateProject } from '../src/validate.js'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { drive } from '../src/render/drive.js'
import { flow } from '../src/render/flow.js'
import { walkJobs } from '../src/render/walk-jobs.js'
import { assetQa } from '../src/render/asset-qa.js'
import { walkSignature } from '../src/geometry.js'
import { bakeWalk, buildBlenderScene, exportBlenderGlb, getBlenderStatus, openInBlender } from '../src/blender.js'
import { generateBoqCsv, generateCadDxf, generateCadSvg, sheetTitles } from '../src/cad.js'
import { calibrateProjectDimensions } from '../src/calibrate.js'
import { cameraSet, estimate, furnishings, inspectDesign, optimizePlacement, resolveWalls, routeInside } from '../src/design.js'
import { activities, stairFields, fireFields, accessibleRoute, buildingReport, fabrication, holePattern, linkFields, linkIssues, linkKeys, machiningFields, signature } from '../src/detail.js'
import { planFurnitureWithAI } from '../src/furniture-ai.js'
import { decomposeDefaultFurniture, furniturePresets } from '../src/furnish.js'
import { arcPoint, formatLevel, roomBounds, roomContour, roomElevation, roomLevel, roomWalls } from '../src/geometry.js'
import { planMepWithAI } from '../src/mep-ai.js'
import { buildBreakerSchedule } from '../src/mep.js'
import { cabinetDefaults, cabinetReview, checks, circulation, defaults as reviewDefaults, nodeSchedule } from '../src/review.js'
import { ceilingDefaults } from '../src/ceiling.js'
import { facadeDefaults, roofClusters } from '../src/facade.js'
import { cities } from '../src/sunlight.js'
import { visualModel } from '../src/visual.js'
import { isFlat } from '../src/models.js'
import { itemOutline, neighborGaps, sideLabels, snapPoint, wallGaps, wallTargets } from '../src/plan-tools.js'
import { navigation, routeTo } from '../src/walk.js'
import { placeStair, removeStair, stairCore, stairOptions, suggestStair } from '../src/stair.js'
import { alignShared, arrange, auditProject, moveRoom, serviceReport } from '../src/studio.js'
import { styleMaterials, styleThemes } from '../src/visual.js'
import { modelId, useModel } from '../src/model-library.js'
import { deleteProject, listBackups, listProjects, loadBaseline, restoreBackup, savePrivateAsset, saveProjectAs, switchProject } from '../server.mjs'
import { ENHANCE_STYLE_PRESETS, enhanceRenderWithAI } from '../src/render/enhance.js'
import { describeItem, describeRoom, describeStair, find, findRoom, kelvinOf, round, summarize } from './describe.mjs'

// ---- 参数积木。保持为扁平对象，兼容只支持 JSON Schema 子集的客户端。 ----
const number = (min, max, text) => z.number().min(min).max(max).describe(text)
const int = (min, max, text) => z.number().int().min(min).max(max).describe(text)
const text = (max, note) => z.string().min(1).max(max).describe(note)
const choice = (values, note) => z.enum(values).describe(note)
const flag = note => z.boolean().describe(note)
const hexColor = note => z.string().regex(/^#[0-9a-fA-F]{6}$/).describe(note + '，#rrggbb')
const coord = note => number(-1000, 1000, note)
const point = note => z.array(z.number()).length(2).describe(note + '，[x, z]，全局坐标，米')
const point3 = note => z.array(z.number().min(-1000).max(1000)).length(3).describe(note + '，[x, y, z]，全局坐标，米，y 为标高')
const triple = note => z.array(z.number()).length(3).describe(note)
const many = (item, note, max = 128) => z.array(item).min(1).max(max).describe(note)
const roomKey = text(80, '房间 ID，或唯一的房间名')
const levelKey = int(-5, 50, '楼层编号，B1 为 -1，首层为 1，不含 0')
const mm = (note, min = 0, max = 100000) => number(min, max, note + '，毫米')
const swing = choice(['in', 'out', 'out-right', 'left', 'right', 'none'], '开启方式')
const openingKind = choice(['door', 'window', 'archway'], '门、窗或无扇门洞')
const themeIds = styleThemes.map(t => t.id)
const theme = choice(themeIds, styleThemes.map(t => t.id + ' ' + t.label).join('，'))
const status = choice(['proposed', 'design', 'verified'], '建议、设计、已核实。verified 会计入工程量，仅在用户确认现场核实后使用')
const scheme = choice(['A', 'B'], '目标方案，省略为当前启用方案')
const dryRun = flag('true 时只校验并返回影响，不写盘')
const clear = (keys, note = '要清除的可选字段') => z.array(z.enum(keys)).max(keys.length).describe(note)

const newId = prefix => prefix + '_' + randomUUID().slice(0, 8)
const idFor = (list, wanted, prefix) => {
  if (wanted && (list || []).some(x => x.id === wanted)) throw Error('ID「' + wanted + '」已存在。')
  return wanted || newId(prefix)
}
function assign(target, args, keys) {
  for (const key of keys) if (args[key] !== undefined) target[key] = args[key]
  return target
}
function unset(target, args) {
  for (const key of args.clear || []) delete target[key]
  return target
}
const present = (args, keys) => keys.some(k => args[k] !== undefined)
const pickRooms = (p, keys) => keys?.length ? keys.map(k => findRoom(p, k)) : p.rooms
const requireAll = (args, keys, label) => {
  const missing = keys.filter(k => args[k] === undefined)
  if (missing.length) throw Error(label + '缺少参数：' + missing.join('、'))
}

function applyStyle(p, id, rooms) {
  for (const spec of styleMaterials(styleThemes.find(t => t.id === id))) {
    const existing = p.materials.find(m => m.id === spec.id)
    if (existing) Object.assign(existing, spec)
    else p.materials.push(spec)
    for (const r of rooms) r.finishes[spec.surface] = spec.id
  }
  for (const r of rooms) r.stylePreset = id
}

const wallFinish = z.strictObject({ wall: int(0, 63, '墙下标'), material: text(48, '墙面或木饰面材质 ID，"default" 恢复为整间墙面材质') })
const voidShape = z.strictObject({ id: text(48, '洞口 ID').optional(), name: text(80, '名称').optional(), x: number(0, 100, '距包围框左侧'), z: number(0, 100, '距包围框上侧'), width: number(.001, 100, '宽'), depth: number(.001, 100, '深') })
const housingShape = z.strictObject({ use: choice(Object.keys(checks), Object.entries(checks).map(([k, v]) => k + ' ' + v[0]).join('，')),
  area: number(0, 100000, '使用面积，平方米').optional(), width: mm('净宽').optional(), sill: mm('门槛高').optional(), delta: mm('内外高差').optional(), source: text(100, '测量依据').optional() })

/** 每个房间只有一个默认进房视角。 */
function setEntry(p, cam, on) {
  if (!on) { delete cam.entry; return }
  if (!cam.room) throw Error('默认进房视角须指定所属房间 room。')
  for (const c of p.cameras) if (c !== cam && c.room === cam.room) delete c.entry
  cam.entry = true
}

const geometryKeys = ['contour', 'width', 'depth', 'height', 'elevation', 'level']

function reshape(p, room, args) {
  const rect = ['x', 'z', 'width', 'depth']
  if (args.contour && present(args, rect)) throw Error('contour 与 x/z/width/depth 不能同时提供。')
  if (args.contour) {
    const walls = roomContour(room).length, old = roomBounds(room)
    const indexed = room.openings?.length || room.openWalls?.length || Object.keys(room.wallFinishes || {}).length
    if (indexed && args.contour.length !== walls && !args.wallMap) throw Error('顶点数由 ' + walls + ' 变为 ' + args.contour.length + '，原有门窗、去墙和单墙饰面按墙下标记录，请提供 wallMap 说明新旧对应关系。')
    if (args.wallMap) {
      if (args.wallMap.length !== walls) throw Error('wallMap 长度须等于原墙数 ' + walls + '。')
      const at = i => args.wallMap[i]
      if (room.openings) room.openings = room.openings.filter(o => at(o.wall) >= 0).map(o => ({ ...o, wall: at(o.wall) }))
      if (room.openWalls) room.openWalls = [...new Set(room.openWalls.map(at).filter(i => i >= 0))]
      if (room.ceiling?.bare) room.ceiling.bare = [...new Set(room.ceiling.bare.map(at).filter(i => i >= 0))]
      if (room.wallFinishes) room.wallFinishes = Object.fromEntries(Object.entries(room.wallFinishes).filter(([k]) => at(k) >= 0).map(([k, m]) => [at(k), m]))
    }
    room.contour = args.contour
    for (const k of rect) delete room[k]
    // Contents are stored relative to the bounding box. Keep them at the same place in the building.
    const now = roomBounds(room), dx = old.x - now.x, dz = old.z - now.z
    if (dx || dz) {
      for (const item of (p.items || []).filter(i => i.room === room.id)) { item.position[0] = round(item.position[0] + dx, 6); item.position[2] = round(item.position[2] + dz, 6) }
      for (const v of args.voids ? [] : room.voids || []) { v.x = round(v.x + dx, 6); v.z = round(v.z + dz, 6) }
      for (const s of Object.values(room.services || {})) for (const [k, d] of [['x', dx], ['z', dz], ['vx', dx], ['vz', dz]]) if (k in s) s[k] = round(s[k] + d * 1000, 3)
    }
  } else if (room.contour && present(args, rect)) {
    throw Error('该房间使用多边形轮廓。请改 contour，或用 rc_batch_geometry 的 calibrate 按实测宽深联动，平移请用 move。')
  } else {
    const dx = (args.x ?? room.x) - room.x, dz = (args.z ?? room.z) - room.z
    if (dx || dz) moveRoom(p, room, dx, dz)
    assign(room, args, ['width', 'depth'])
  }
  assign(room, args, ['height', 'elevation', 'level'])
  if (present(args, geometryKeys)) for (const l of p.links || []) if (l.a === room.id || l.b === room.id) l.verified = false
}

function roomDetails(p, room, args) {
  assign(room, args, ['name', 'kind', 'measurementSource', 'housing'])
  if (args.voids) room.voids = args.voids.map((v, i) => ({ ...v, id: v.id || newId('void'), name: v.name || '楼板洞口 ' + (i + 1) }))
  if (args.openWalls) {
    const blocked = (room.openings || []).filter(o => args.openWalls.includes(o.wall))
    if (blocked.length && !args.removeOpenings) throw Error('要去除的墙上有门窗 ' + blocked.map(o => o.id).join('、') + '。确认一并删除请设 removeOpenings=true。')
    if (blocked.length) room.openings = room.openings.filter(o => !blocked.includes(o))
    if (args.openWalls.length) room.openWalls = [...new Set(args.openWalls)].sort((a, b) => a - b)
    else delete room.openWalls
  }
  for (const { wall, material } of args.wallFinishes || []) {
    room.wallFinishes ??= {}
    if (material === 'default') delete room.wallFinishes[wall]
    else room.wallFinishes[wall] = material
  }
  if (room.wallFinishes && !Object.keys(room.wallFinishes).length) delete room.wallFinishes
  if (args.stylePreset) applyStyle(p, args.stylePreset, [room])
  unset(room, args)
  if (args.locked !== undefined) {
    if (args.locked && !room.measurementSource) throw Error('锁定实测尺寸前请提供 measurementSource（测量日期、图纸版本或记录编号）。')
    if (args.locked) room.geometryLocked = true
    else delete room.geometryLocked
  }
}

function openingHost(p, args) {
  if (Boolean(args.room) === Boolean(args.partition)) throw Error('请在 room 与 partition 中指定一个。')
  return args.room ? findRoom(p, args.room) : find(p.walls, args.partition, '独立隔墙')
}
function findOpening(p, args, host) {
  const hit = (host.openings || []).find(o => o.id === args.opening)
  if (hit) return hit
  const mirror = args.room && resolveWalls(p).rooms.find(r => r.id === host.id).openings.find(o => o.id === args.opening && o.mirror)
  const owner = mirror && p.rooms.find(r => r.id !== host.id && r.openings?.some(o => o.id === args.opening))
  if (owner) throw Error('门窗「' + args.opening + '」记录在邻室 ' + owner.id + '（' + owner.name + '），请在该房间修改。')
  return find(host.openings, args.opening, '门窗')
}
const openingKeys = ['kind', 'wall', 'offset', 'width', 'height', 'sill', 'swing', 'glass', 'leaf', 'top']
const checkWall = (args, wall) => {
  if (args.partition && wall !== undefined) throw Error('独立隔墙的门窗不使用 wall 参数。')
}

function buildArc(wall, args) {
  const arc = wall.arc || {}
  wall.arc = { center: args.center ?? arc.center, radius: args.radius ?? arc.radius, start: args.startDeg ?? arc.start, sweep: args.sweepDeg ?? arc.sweep }
  if (Object.values(wall.arc).some(v => v === undefined)) throw Error('弧墙需要 center、radius、startDeg、sweepDeg。')
  wall.a = arcPoint(wall.arc, 0)
  wall.b = arcPoint(wall.arc, 1)
}

function itemOf(p, id) {
  const item = (p.items || []).find(i => i.id === id)
  if (item) return item
  const host = p.rooms.find(r => !r.customFurnished && decomposeDefaultFurniture(r, new Set((p.items || []).map(i => i.id))).some(i => i.id === id))
  if (host) throw Error('「' + id + '」是房间 ' + host.id + ' 的默认软装，请先执行 unpack_defaults。')
  return find(p.items, id, '独立家具')
}
const itemArgs = (item, args) => {
  assign(item, args, ['name', 'position', 'scale', 'size', 'asset', 'unitPrice', 'spec'])
  if (args.rotationDeg !== undefined) item.rotation = [item.rotation?.[0] || 0, round(args.rotationDeg * Math.PI / 180, 6), item.rotation?.[2] || 0]
  if (args.asset) item.source = 'local'
  return unset(item, args)
}
function shopRecord(item) {
  if (!item.cabinet) throw Error('请先用 set_cabinet 设置柜体。')
  const now = signature(item)
  if (item.shop && item.shop.signature !== now) throw Error('柜体尺寸或参数已变化，旧加工记录失效。请先 clear_shop 再重新配置。')
  return structuredClone(item.shop || { edge: 1, gap: 0, side: 0, bottom: 0, depth: 0, height: 0, holes: [], edges: {}, signature: now })
}
function commitShop(item, record) {
  const report = fabrication(item, record)
  if (report.errors.length) throw Error('加工记录未通过：' + [...new Set(report.errors)].join('；'))
  item.shop = record
  return { parts: report.parts.map(q => ({ id: q.id, x: q.x, y: q.y, t: q.t, edges: q.mask })), holes: report.holes.length, edgeBandMm: round(report.tape) }
}

const airShape = z.strictObject(Object.fromEntries([['x', '室内机 X'], ['z', '室内机 Z'], ['vx', '风口 X'], ['vz', '风口 Z'], ['drop', '吊顶下返'], ['unit', '机身高'], ['clearance', '检修预留'], ['duct', '风管高'], ['insulation', '单侧保温'], ['vent', '风口箱高']].map(([k, t]) => [k, mm(t).optional()])))
const drainShape = z.strictObject({ ...Object.fromEntries([['x', '地漏 X'], ['z', '地漏 Z'], ['length', '水平管长'], ['diameter', '管外径'], ['recess', '沉箱深']].map(([k, t]) => [k, mm(t).optional()])),
  slope: number(.01, 100, '设计坡度，百分数').optional(), ...Object.fromEntries([['start', '起点管顶'], ['outlet', '接驳管顶'], ['grate', '篦面']].map(([k, t]) => [k, mm(t + '，相对完成面，向下为负', -10000).optional()])) })

const cabinetShape = z.strictObject({ type: choice(['left', 'right', 'double', 'drawer'], '左铰、右铰、对开、单抽屉').optional(), travel: int(1, 2000, '抽屉行程，毫米').optional(), board: int(1, 100, '板厚，毫米').optional(),
  back: int(1, 100, '背板厚，毫米').optional(), plinth: int(0, 500, '踢脚高，毫米').optional(), shelves: int(0, 40, '固定层板数').optional(), gap: int(0, 30, '门缝，毫米').optional() })
const shopShape = z.strictObject({ ...Object.fromEntries(Object.entries(machiningFields).map(([k, t]) => [k, number(0, 10000, t).optional()])), source: text(100, '厂家型号及孔位图版本，有孔位时必填').optional(),
  edges: z.array(z.strictObject({ part: text(40, '板件编号，如 侧板1'), mask: z.string().regex(/^[01]{4}$/).describe('左右上下四位，1 为封边') })).max(400).describe('逐件封边').optional() })
const patternShape = z.strictObject({ kind: choice(['system', 'hinge', 'cam'], '32 系统孔、35 铰链杯、三合一'), part: text(40, '板件编号'), face: choice(['A', 'B'], '钻孔面，均用 A 面投影坐标'), x: mm('首孔 X'), y: mm('首孔 Y'),
  count: int(1, 128, '组数'), axis: choice(['x', 'y'], '排列方向'), d: mm('孔径（铰链固定为 35）', .01).optional(), depth: mm('孔深', .01), pitch: mm('组距，system 固定为 32', .1, 10000).optional(),
  spacing: mm('铰链固定孔间距', .01).optional(), offset: mm('铰链固定孔垂直偏移', -500, 500).optional(), pilot: mm('固定孔或配合孔径', .01).optional(), pilotDepth: mm('固定孔或配合孔深', .01).optional(),
  mate: text(40, '三合一配合板').optional(), mateX: mm('配合孔 X').optional(), mateY: mm('配合孔 Y').optional(), edge: choice(['左', '右', '上', '下'], '横孔进刀边').optional(),
  boreD: mm('横孔径', .01).optional(), boreDepth: mm('横孔深', .01).optional(), boreZ: mm('横孔轴距 A 面', .01).optional() })

const linkShape = Object.fromEntries(Object.entries(linkFields).map(([k, t]) => [k, number(0, 100000, t).optional()]))

function measuredTotals(p, level) {
  const { rows, total, missing } = estimate(p, level)
  return { total, missing, note: '单位为元。饰面含 5% 损耗，不含人工与默认软装，missing 为未录单价的项数。',
    rows: rows.map(r => {
      const price = r.price ?? r.object.unitPrice ?? null
      return { id: r.object.id, name: r.label || r.object.name, quantity: r.quantity, unit: r.unit, unitPrice: price, subtotal: price == null ? null : round(price * r.quantity, 2), ...(r.object.spec ? { spec: r.object.spec } : {}) }
    }) }
}

// Keep turns only. Grid paths can contain thousands of collinear samples.
function simplify(points) {
  return points.filter((p, i) => {
    if (!i || i === points.length - 1) return true
    const [a, b] = [points[i - 1], points[i + 1]]
    return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 1e-9
  }).map(p => p.map(v => round(v, 2)))
}

async function writeExport(root, name, content) {
  let directory = root
  for (const part of ['private', 'exports']) {
    directory = path.join(directory, part)
    await mkdir(directory).catch(e => { if (e.code !== 'EEXIST') throw e })
    if (!(await lstat(directory)).isDirectory()) throw Error('导出目录不能是文件或符号链接。')
  }
  await writeFile(path.join(directory, name), content, { flag: 'wx' })
  return 'private/exports/' + name
}

const readOnlyHint = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const writeHint = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }

/**
 * 工具表。actions 同时用于生成说明与拦截参数：need 为必填，may 为可选，其余参数一律拒绝而不是静默忽略。
 */
export function createTools(store) {
  const tools = []
  const edit = (args, fn) => store.transact(draft => fn(draft.project, draft), args)
  const common = { scheme: scheme.optional(), dryRun: dryRun.optional() }

  function define(name, { title, description, shape, actions, shared = [], annotations = writeHint, run }) {
    const schema = actions ? { action: choice(Object.keys(actions), '要执行的动作'), ...shape } : shape
    const usage = actions ? '\n' + Object.entries(actions).map(([key, a]) =>
      '- ' + key + '：' + a.about + (a.need?.length ? ' 必填 ' + a.need.join(', ') : '') + (a.may?.length ? '；可选 ' + a.may.join(', ') : '')).join('\n') : ''
    tools.push({ name, config: { title, description: description + usage, inputSchema: z.strictObject(schema), annotations }, run: async args => {
      if (!actions) return run(args)
      const { action, ...rest } = args
      const rule = actions[action]
      const given = Object.keys(rest).filter(k => rest[k] !== undefined)
      const allowed = [...rule.need || [], ...rule.may || [], ...(rule.read ? ['scheme'] : shared)]
      requireAll(rest, rule.need || [], '动作 ' + action + ' ')
      const extra = given.filter(k => !allowed.includes(k))
      if (extra.length) throw Error('动作 ' + action + ' 不接受参数 ' + extra.join('、') + '。可用参数：' + (allowed.join('、') || '无'))
      return rule.run(rest)
    } })
  }

  // ---- 1. 空间观测 ----
  define('rc_get_summary', {
    title: '全屋摘要', annotations: readOnlyHint,
    description: '读取楼层、房间、墙段方位与长度、面积、门窗数量、材质、色温与 A/B 方案摘要。操作项目前先调用，取得房间与材质 ID。',
    shape: { level: levelKey.optional(), scheme: scheme.optional() },
    run: async ({ level, scheme }) => summarize(await store.view(scheme), { level, readOnly: Boolean(store.example) })
  })
  define('rc_get_room_detail', {
    title: '房间详情', annotations: readOnlyHint,
    description: '读取单间的轮廓、逐面墙（下标、方位、邻室、门窗）、家具、线路、暖通排水、机位与体检结论。修改房间前调用。',
    shape: { room: roomKey, scheme: scheme.optional() },
    run: async ({ room, scheme }) => describeRoom((await store.view(scheme)).project, room)
  })

  // ---- 2. 户型与墙体 ----
  const roomProps = ['name', 'kind', 'voids', 'openWalls', 'wallFinishes', 'stylePreset', 'measurementSource', 'housing', 'locked']
  define('rc_edit_room', {
    title: '编辑房间', shared: Object.keys(common),
    description: '新增、修改、平移或删除房间。长度为米，坐标为全局坐标。墙下标从 0 开始，第 i 面墙连接第 i 与 i+1 个顶点。已锁定房间需先单独解锁。',
    shape: {
      room: roomKey.optional(), id: text(48, '新房间 ID').optional(), name: text(80, '名称').optional(),
      kind: choice(['lounge', 'sleep', 'work', 'dining', 'empty', 'kitchen', 'bath', 'stair', 'courtyard', 'terrace', 'open_hall'], '用途，决定默认软装').optional(),
      contour: z.array(z.array(z.number()).length(2)).min(3).max(64).describe('多边形顶点 [[x, z], …]').optional(),
      wallMap: z.array(int(-1, 63, '新墙下标，-1 为丢弃')).max(64).describe('轮廓顶点数变化时，原每面墙对应的新下标').optional(),
      x: coord('左上角 X').optional(), z: coord('左上角 Z').optional(), width: number(.5, 100, '宽').optional(), depth: number(.5, 100, '深').optional(),
      height: number(1, 20, '层高').optional(), elevation: number(-30, 200, '底面标高').optional(), level: levelKey.optional(),
      dx: coord('X 位移').optional(), dz: coord('Z 位移').optional(),
      openWalls: z.array(int(0, 63, '墙下标')).max(64).describe('完整的已去墙列表，空数组恢复全部实墙').optional(),
      removeOpenings: flag('去墙时一并删除该墙门窗').optional(),
      voids: z.array(voidShape).max(32).describe('完整的楼板洞口列表，坐标相对房间包围框左上角').optional(),
      wallFinishes: many(wallFinish, '单面墙饰面，未列出的墙保持不变', 64).optional(), stylePreset: theme.optional(),
      measurementSource: text(100, '尺寸依据').optional(), locked: flag('锁定或解锁实测尺寸').optional(), housing: housingShape.optional(),
      clear: clear(['measurementSource', 'stylePreset', 'housing', 'voids', 'openWalls', 'wallFinishes', 'drawing']).optional(), ...common
    },
    actions: {
      create: { about: '新建，需 contour 或 x/z/width/depth，材质沿用首个房间。', need: ['name', 'height'], may: ['id', 'contour', 'x', 'z', 'width', 'depth', 'elevation', 'level', ...roomProps.slice(1)], run: args => edit(args, p => {
        if (!args.contour) requireAll(args, ['x', 'z', 'width', 'depth'], '矩形房间')
        else if (present(args, ['x', 'z', 'width', 'depth'])) throw Error('contour 与 x/z/width/depth 不能同时提供。')
        const room = assign({ id: idFor(p.rooms, args.id, 'room'), name: args.name, kind: args.kind || 'empty', finishes: { ...p.rooms[0].finishes } }, args, ['contour', 'x', 'z', 'width', 'depth', 'height', 'elevation', 'level'])
        p.rooms.push(room)
        roomDetails(p, room, args)
        return { room: room.id }
      }) },
      update: { about: '修改属性、轮廓、去墙、洞口、饰面或锁定状态。', need: ['room'], may: ['contour', 'wallMap', 'x', 'z', 'width', 'depth', 'height', 'elevation', 'level', 'removeOpenings', ...roomProps, 'clear'], run: args => edit(args, p => {
        const room = findRoom(p, args.room)
        if (args.wallMap && !args.contour) throw Error('wallMap 只与 contour 一起使用。')
        reshape(p, room, args)
        roomDetails(p, room, args)
        return { room: room.id }
      }) },
      move: { about: '平移房间，连带线路、机位与跨层停靠点。', need: ['room', 'dx', 'dz'], run: args => edit(args, p => {
        const room = findRoom(p, args.room)
        moveRoom(p, room, args.dx, args.dz)
        return { room: room.id, bounds: roomBounds(room) }
      }) },
      delete: { about: '删除房间及其家具、线路、机位和跨层连接。', need: ['room'], run: args => edit(args, p => {
        const { id } = findRoom(p, args.room)
        if (p.rooms.length < 2) throw Error('项目至少保留一个房间。')
        const removed = { items: (p.items || []).filter(i => i.room === id).length, routes: p.routes.filter(r => r.room === id).length }
        p.rooms = p.rooms.filter(r => r.id !== id)
        p.routes = p.routes.filter(r => r.room !== id)
        for (const key of ['items', 'cameras']) if (p[key]) p[key] = p[key].filter(i => i.room !== id)
        if (p.links) p.links = p.links.filter(l => l.a !== id && l.b !== id)
        return { deleted: id, removed }
      }) }
    }
  })

  define('rc_edit_opening', {
    title: '编辑门窗', shared: Object.keys(common),
    description: '增删移改房间墙或独立隔墙上的门窗。长度为米，offset 从墙段起点 a 量到洞口近端。共墙门窗只在一侧记录，另一侧自动映射。弧墙不支持门窗。',
    shape: {
      room: roomKey.optional(), partition: text(48, '独立隔墙 ID，与 room 二选一').optional(), opening: text(48, '门窗 ID').optional(), id: text(48, '新门窗 ID').optional(),
      kind: openingKind.optional(), wall: int(0, 63, '房间墙下标').optional(), offset: number(0, 1000, '距墙段起点').optional(), width: number(.2, 20, '洞宽').optional(), height: number(.2, 20, '洞高').optional(),
      sill: number(0, 20, '离地高，窗默认 0.9，其余为 0').optional(), swing: swing.optional(), glass: choice(['clear', 'frosted'], '窗玻璃，透明或磨砂').optional(),
      leaf: choice(['wood', 'iron', 'glass', 'hidden'], '门扇样式：木门、铁艺、玻璃推拉门或隐形门（无框无拉手，饰面同所在墙面并与记录该门的一侧齐平）；省略时宽门与推拉门为玻璃，其余为木门').optional(), top: choice(['flat', 'arch'], '洞口顶部：平顶或半圆拱（半径为洞宽一半）').optional(), clear: clear(['sill', 'swing', 'glass', 'leaf', 'top']).optional(), ...common
    },
    actions: {
      add: { about: '新增。', need: ['kind', 'offset', 'width', 'height'], may: ['room', 'partition', 'wall', 'sill', 'swing', 'glass', 'leaf', 'top', 'id'], run: args => edit(args, p => {
        const host = openingHost(p, args)
        checkWall(args, args.wall)
        if (args.room) requireAll(args, ['wall'], '房间门窗')
        host.openings ??= []
        const opening = assign({ id: idFor(host.openings, args.id, args.kind) }, args, openingKeys)
        host.openings.push(opening)
        return { host: host.id, opening }
      }) },
      update: { about: '修改种类、尺寸、位置或开启方式。', need: ['opening'], may: ['room', 'partition', ...openingKeys, 'clear'], run: args => edit(args, p => {
        const host = openingHost(p, args)
        checkWall(args, args.wall)
        const opening = unset(assign(findOpening(p, args, host), args, openingKeys), args)
        return { host: host.id, opening }
      }) },
      move: { about: '沿墙或换墙移动。', need: ['opening', 'offset'], may: ['room', 'partition', 'wall'], run: args => edit(args, p => {
        const host = openingHost(p, args)
        checkWall(args, args.wall)
        return { host: host.id, opening: assign(findOpening(p, args, host), args, ['offset', 'wall']) }
      }) },
      copy: { about: '复制到同一房间或隔墙的新位置。', need: ['opening', 'offset'], may: ['room', 'partition', 'wall', 'id'], run: args => edit(args, p => {
        const host = openingHost(p, args)
        checkWall(args, args.wall)
        const source = findOpening(p, args, host)
        const opening = assign({ ...source, id: idFor(host.openings, args.id, source.kind) }, args, ['offset', 'wall'])
        host.openings.push(opening)
        return { host: host.id, opening }
      }) },
      delete: { about: '删除。', need: ['opening'], may: ['room', 'partition'], run: args => edit(args, p => {
        const host = openingHost(p, args), opening = findOpening(p, args, host)
        host.openings = host.openings.filter(o => o !== opening)
        return { host: host.id, deleted: opening.id }
      }) }
    }
  })

  const wallProps = ['name', 'height', 'thickness', 'material', 'level', 'elevation', 'unitPrice', 'spec']
  const arcProps = ['center', 'radius', 'startDeg', 'sweepDeg']
  define('rc_edit_wall', {
    title: '编辑独立墙', shared: Object.keys(common),
    description: '增删改房间轮廓之外的独立隔墙、圆弧墙与弧形落地窗。坐标为全局米制。角度从 +X 朝 +Z 为正。房间自身的墙请用 rc_edit_room。',
    shape: {
      wall: text(48, '独立墙 ID').optional(), id: text(48, '新墙 ID').optional(), type: choice(['straight', 'arc', 'arc_window'], '直线隔墙、圆弧墙、弧形落地窗').optional(),
      name: text(80, '名称').optional(), room: roomKey.describe('沿用该房间的楼层、标高和层高').optional(), a: point('起点').optional(), b: point('终点').optional(),
      center: point('圆心').optional(), radius: number(.15, 100, '半径').optional(), startDeg: number(-360, 360, '起始角，度').optional(), sweepDeg: number(-359.99, 359.99, '扫角，度，可为负').optional(),
      height: number(.2, 20, '墙高').optional(), thickness: number(.02, 1.5, '墙厚').optional(), material: text(48, '墙面或木饰面材质 ID，或 glass').optional(),
      level: levelKey.optional(), elevation: number(-30, 200, '底面标高').optional(), unitPrice: number(0, 1e9, '每平方米单价').optional(), spec: text(100, '规格').optional(),
      clear: clear(['unitPrice', 'spec']).optional(), ...common
    },
    actions: {
      add: { about: '新增。straight 需 a, b；弧形需 center, radius, startDeg, sweepDeg；未给 room 时需 height。', need: ['type'], may: ['id', 'room', 'a', 'b', ...arcProps, ...wallProps], run: args => edit(args, p => {
        const host = args.room && findRoom(p, args.room)
        const curved = args.type !== 'straight'
        if (!host) requireAll(args, ['height'], '独立墙')
        const wall = { id: idFor(p.walls, args.id, 'wall'), name: ({ straight: '隔墙', arc: '圆弧墙', arc_window: '弧形落地窗' })[args.type] }
        if (curved) {
          if (present(args, ['a', 'b'])) throw Error('弧形构件的端点由圆心和角度计算，不接受 a、b。')
          buildArc(wall, args)
        } else {
          if (present(args, arcProps)) throw Error('直线隔墙不接受圆弧参数。')
          requireAll(args, ['a', 'b'], '直线隔墙')
          Object.assign(wall, { a: args.a, b: args.b })
        }
        const glass = args.type === 'arc_window'
        Object.assign(wall, { height: host?.height, thickness: glass ? .024 : .12, material: glass ? 'glass' : (host || p.rooms[0]).finishes.wall, level: host ? roomLevel(host) : 1, elevation: host ? roomElevation(host) : 0 })
        assign(wall, args, wallProps)
        ;(p.walls ??= []).push(wall)
        return { wall }
      }) },
      update: { about: '修改位置、弧形或属性。', need: ['wall'], may: ['a', 'b', ...arcProps, ...wallProps, 'clear'], run: args => edit(args, p => {
        const wall = find(p.walls, args.wall, '独立隔墙')
        if (wall.arc && present(args, ['a', 'b'])) throw Error('弧墙请修改 center、radius、startDeg 或 sweepDeg。')
        if (!wall.arc && present(args, arcProps)) throw Error('这是直线隔墙，请修改 a、b。')
        if (wall.arc && present(args, arcProps)) buildArc(wall, args)
        assign(wall, args, ['a', 'b', ...wallProps])
        return { wall: unset(wall, args) }
      }) },
      delete: { about: '删除。', need: ['wall'], run: args => edit(args, p => {
        find(p.walls, args.wall, '独立隔墙')
        p.walls = p.walls.filter(w => w.id !== args.wall)
        return { deleted: args.wall }
      }) }
    }
  })

  const span = number(.2, 1000, '实测值')
  define('rc_batch_geometry', {
    title: '批量几何与校尺', shared: Object.keys(common),
    description: '批量排布房间、合并共墙门窗、按实测尺寸联动校正，维护跨层连接和项目级几何参数，以及摆放贯通各层的楼梯与电梯。',
    shape: {
      rooms: many(roomKey, '参与排布的同层房间').optional(),
      mode: choice(['copy', 'startX', 'centerX', 'endX', 'gapX', 'startZ', 'centerZ', 'endZ', 'gapZ'], '复制、按包围框对齐、等距').optional(),
      dx: coord('副本 X 偏移').optional(), dz: coord('副本 Z 偏移').optional(), preferRoom: roomKey.describe('冲突时优先保留的房间').optional(),
      bothSchemes: flag('同时修复 A、B 两案').optional(),
      building: z.strictObject({
        ...Object.fromEntries(Object.entries({ ...activities, ...stairFields }).map(([k, t]) => [k, choice(['yes', 'no', 'unknown'], t).optional()])),
        ...Object.fromEntries(Object.entries(fireFields).map(([k, t]) => [k, (k === 'exits' ? int(0, 1000, t) : number(0, 1e7, t)).optional()])),
        source: text(100, '资料依据，如原设计图号或物业证明').optional()
      }).describe('住宅装修条文、疏散楼梯与消防复核资料。只填已核实的信息，未知填 unknown').optional(),
      overall: z.strictObject({ width: span.optional(), depth: span.optional() }).describe('整体实测').optional(),
      floorTargets: many(z.strictObject({ level: levelKey, width: span.optional(), depth: span.optional(), height: span.optional() }), '楼层实测', 55).optional(),
      roomTargets: many(z.strictObject({ room: roomKey, width: span.optional(), depth: span.optional(), height: span.optional() }), '房间实测').optional(),
      syncGlobalAxes: flag('各层轴线同步，默认 true').optional(), recomputeMep: flag('重算水电，默认 false').optional(),
      conflictPolicy: choice(['strict', 'prefer-local', 'prefer-overall'], '尺寸矛盾时的处理，默认 strict 停止').optional(),
      link: text(48, '跨层连接 ID').optional(), name: text(80, '连接名称').optional(), type: choice(['lift', 'retrofit', 'ramp'], '新建电梯、既有改建电梯、单段坡道').optional(),
      from: roomKey.optional(), to: roomKey.optional(), start: point('起点停靠点').optional(), end: point('终点停靠点').optional(), verified: flag('现场条件已由用户核实').optional(), source: text(100, '核实依据').optional(), ...linkShape,
      well: z.strictObject({ x: coord('左侧 X').optional(), z: coord('上侧 Z').optional(), width: number(1.4, 12, '东西宽').optional(), depth: number(1.4, 12, '南北深').optional(),
        facing: choice(['east', 'south', 'west', 'north'], '出入口朝向，默认 east').optional() }).describe('梯井矩形，全局坐标。移动时只给要改的字段').optional(),
      upSide: choice(['north', 'south', 'east', 'west'], '每层上楼的一侧，另一侧下楼').optional(),
      ...Object.fromEntries(Object.entries(stairOptions).map(([key, [title, options]]) => [key, choice(options.map(o => o[0]), title + '：' + options.map(o => o.join(' ')).join('，')).optional()])),
      ledTreads: flag('踏步灯带').optional(),
      title: text(100, '项目标题').optional(), wallThicknessMm: int(80, 360, '墙厚，毫米').optional(),
      review: z.strictObject({ width: int(100, 5000, '目标净宽'), height: int(100, 5000, '目标净高'), sill: int(0, 500, '最大门槛') }).describe('通行目标，毫米').optional(),
      site: z.strictObject({ place: text(40, '地点名称').optional(), latitude: number(-66, 66, '纬度，北纬为正').optional(), longitude: number(-180, 180, '经度，东经为正').optional(),
        timezone: number(-12, 14, '与世界时相差的小时数，中国为 8').optional(), bearing: number(0, 359.99, '平面上方的实际朝向，从真北起顺时针，度，默认 0').optional() })
        .describe('日照模拟用的位置与朝向。中国主要城市只给 place 即可，其他地点另给经纬度与时区。按项合并').optional(), ...common
    },
    actions: {
      arrange: { about: '复制需 dx/dz，对齐至少两间，等距至少三间。', need: ['rooms', 'mode'], may: ['dx', 'dz'], run: args => edit(args, p => {
        if (args.mode !== 'copy' && present(args, ['dx', 'dz'])) throw Error('dx、dz 仅用于 copy。')
        const ids = [...new Set(args.rooms.map(k => findRoom(p, k).id))], before = new Set(p.rooms.map(r => r.id))
        p.items ??= []
        arrange(p, ids, args.mode, args.dx, args.dz)
        return { rooms: p.rooms.filter(r => ids.includes(r.id) || !before.has(r.id)).map(r => ({ id: r.id, name: r.name, created: !before.has(r.id), bounds: roomBounds(r) })) }
      }) },
      align_shared: { about: '对齐并合并共墙两侧冲突的门窗记录。', may: ['preferRoom', 'bothSchemes'], run: args => edit(args, (p, draft) => {
        const prefer = args.preferRoom && findRoom(p, args.preferRoom).id
        const changes = alignShared(p, prefer)
        if (args.bothSchemes && draft.compare) changes.push(...alignShared(draft.design[p === draft.design.project ? 'other' : 'project'], prefer).map(t => '另一方案：' + t))
        return { changes }
      }) },
      calibrate: { about: '按实测联动轴线、门窗、家具与线路，至少提供一组实测值。', may: ['overall', 'floorTargets', 'roomTargets', 'syncGlobalAxes', 'recomputeMep', 'conflictPolicy'], run: args => {
        if (!present(args, ['overall', 'floorTargets', 'roomTargets'])) throw Error('请提供 overall、floorTargets 或 roomTargets。')
        return edit(args, (p, draft) => {
          if (args.recomputeMep && p.routes.some(r => r.status === 'verified')) throw Error('存在已核实线路，重算会覆盖它们。请关闭 recomputeMep。')
          const result = calibrateProjectDimensions(p, {
            overall: args.overall, floors: Object.fromEntries((args.floorTargets || []).map(({ level, ...t }) => [level, t])),
            rooms: Object.fromEntries((args.roomTargets || []).map(({ room, ...t }) => [findRoom(p, room).id, t])),
            syncGlobalAxes: args.syncGlobalAxes, recomputeMep: args.recomputeMep, conflictPolicy: args.conflictPolicy
          })
          if (!result.ok) throw Error([result.validationError, ...result.conflicts].filter(Boolean).join('；') || '尺寸校正存在冲突。')
          draft.project = result.project
          return { overall: result.after.overall, conflicts: result.conflicts, changes: result.diffs.filter(d => d.changed) }
        })
      } },
      set_link: { about: '新增或修改跨层连接。新增需 type, from, to, start, end, width, height, sill，电梯另需 turn, carW, carD，坡道另需 run, cross, landing, platform。', may: ['link', 'name', 'type', 'from', 'to', 'start', 'end', 'verified', 'source', ...Object.keys(linkFields)], run: args => edit(args, p => {
        p.links ??= []
        let link = p.links.find(l => l.id === args.link)
        if (!link) {
          requireAll(args, ['type', 'from', 'to', 'start', 'end'], '新增连接')
          link = { id: args.link || newId('link'), name: '跨层连接', verified: false }
          p.links.push(link)
        } else if (args.verified === undefined) link.verified = false
        assign(link, args, ['name', 'type', 'start', 'end', 'verified', 'source', ...Object.keys(linkFields)])
        if (args.from) link.a = findRoom(p, args.from).id
        if (args.to) link.b = findRoom(p, args.to).id
        requireAll(link, linkKeys(link.type), '连接')
        if (link.verified && !link.source) throw Error('标记已核实需提供 source。')
        return { link, issues: linkIssues(p, link) }
      }) },
      delete_link: { about: '删除跨层连接。', need: ['link'], run: args => edit(args, p => {
        find(p.links, args.link, '跨层连接')
        p.links = p.links.filter(l => l.id !== args.link)
        return { deleted: args.link }
      }) },
      set_stair: { about: '放置、移动、旋转贯通各层的楼梯与电梯，或更换款式。楼板洞口自动更新，压墙时报错。首次未给 well 时自动选址。', may: ['well', 'upSide', ...Object.keys(stairOptions), 'ledTreads'], run: args => edit(args, p => {
        const well = args.well || p.render?.layout?.stairWell ? args.well : suggestStair(p)
        if (well === null) throw Error('没有找到各层都能容纳的位置，请给出 well 或先调整户型。')
        const { opened } = placeStair(p, { ...args, well })
        return { opened, stair: describeStair(p) }
      }) },
      remove_stair: { about: '删除贯通楼梯与电梯，并补回楼板。', run: args => edit(args, p => {
        if (!p.render?.layout?.stairWell) throw Error('当前没有贯通楼梯。')
        removeStair(p)
        return {}
      }) },
      set_building: { about: '录入住宅装修条文、疏散楼梯与消防复核资料（查看器「住宅条文复核」「结构消防复核」中的各项），返回复核结论。按项合并，不要把推测写成已核实。', need: ['building'], run: args => edit(args, p => {
        p.building = { ...p.building, ...args.building }
        return { building: p.building, report: buildingReport(p.building).map(r => r.join(' · ')) }
      }) },
      set_project: { about: '修改标题、墙厚、通行目标，或日照模拟用的城市与房屋朝向。', may: ['title', 'wallThicknessMm', 'review', 'site'], run: args => edit(args, p => {
        assign(p, args, ['title', 'wallThicknessMm', 'review'])
        if (args.site) {
          const city = cities.find(c => c[0] === args.site.place)
          const site = { ...p.site, ...(city ? { latitude: city[1], longitude: city[2], timezone: 8 } : {}), ...args.site }
          if (['latitude', 'longitude', 'timezone'].some(k => site[k] === undefined)) throw Error('这个地点不在城市列表中，请同时给出 latitude、longitude 和 timezone。')
          p.site = site
        }
        return { title: p.title, wallThicknessMm: p.wallThicknessMm ?? 180, review: p.review || reviewDefaults, site: p.site || null }
      }) }
    }
  })

  // ---- 3. 材质、软装与光影 ----
  const materialProps = ['name', 'surface', 'color', 'pattern', 'texture', 'normalMap', 'roughnessMap', 'roughness', 'metalness', 'bumpScale', 'tileMeters', 'grainAngle', 'unitPrice', 'spec']
  define('rc_set_style_and_lighting', {
    title: '材质、风格与灯光', shared: Object.keys(common),
    description: '设置风格预设、材质、昼夜与 2000K–6500K 连续色温、A/B 方案以及单价规格。单面墙饰面请用 rc_edit_room。',
    shape: {
      rooms: many(roomKey, '目标房间，省略为全屋').optional(), stylePreset: theme.optional(), keepLighting: flag('套用风格时保留当前灯光').optional(),
      floor: text(48, '地面材质 ID').optional(), wall: text(48, '墙面材质 ID').optional(), wood: text(48, '木饰面材质 ID').optional(),
      material: text(48, '材质 ID').optional(), name: text(80, '名称').optional(), surface: choice(['floor', 'wall', 'wood'], '用途').optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('颜色 #rrggbb').optional(), pattern: choice(['oak', 'stone', 'plain', 'marble', 'travertine', 'walnut'], '纹理').optional(),
      normalMap: text(100,'法线贴图文件名').optional(), roughnessMap: text(100,'粗糙度贴图文件名').optional(),
      texture: text(120, 'private/assets 内已有的图片文件名').optional(), roughness: number(0, 1, '粗糙度').optional(), metalness: number(0, 1, '金属度').optional(), bumpScale: number(0, .2, '凹凸').optional(),
      tileMeters: number(.05, 20, '纹理重复周期，米').optional(), grainAngle: number(-360, 360, '纹理方向，度').optional(),
      ceiling: choice(['floating', 'flat'], '悬浮边吊（藏光，见光不见灯）或平顶').optional(), edgeWidth: number(.15, 1.5, '边吊宽，米，默认 ' + ceilingDefaults.width).optional(), drop: number(.12, .8, '下挂高度，米，默认 ' + ceilingDefaults.drop).optional(),
      bareWalls: z.array(int(0, 63, '墙下标')).max(64).describe('不做边吊的墙，完整列表，空数组恢复全部。边吊在这些墙的墙面处齐平收口，须只指定一个房间').optional(), slot: number(0, 2, '凹进去的窄段，两条边吊之间的空当窄于此值时做整块平吊，米，默认 0.3').optional(),
      lighting: choice(['day', 'night'], '昼夜').optional(), kelvin: int(2000, 6500, '色温 K').optional(), to: choice(['A', 'B'], '目标方案').optional(),
      facade: choice(['on', 'off'], '外立面开关：on 生成外墙面层、勒脚、门窗套与坡屋顶，off 移除').optional(),
      facadeWall: hexColor('外墙涂料色').optional(), facadeStone: hexColor('毛石勒脚色').optional(), facadeTrim: hexColor('门窗套色').optional(),
      facadeTile: hexColor('陶土瓦色').optional(), facadeRafter: hexColor('木椽与檐下望板色').optional(),
      roof: choice(['gable', 'none'], '坡屋顶：gable 双坡（屋脊沿长边），none 不加').optional(), rail: choice(['glass', 'iron'], '露台栏杆：玻璃或铁艺').optional(),
      plinth: number(0, 1.5, '一层勒脚高，米，0 为不做').optional(), pitch: number(10, 45, '屋面坡度，度').optional(), overhang: number(0, 1.2, '出檐，米').optional(),
      target: choice(['material', 'item', 'wall'], '计价对象类型').optional(), id: text(48, '计价对象 ID').optional(), unitPrice: number(0, 1e9, '人民币单价').optional(), spec: text(100, '品牌、型号或规格').optional(),
      clear: clear(['pattern', 'texture', 'normalMap', 'roughnessMap', 'roughness', 'metalness', 'bumpScale', 'tileMeters', 'grainAngle', 'unitPrice', 'spec']).optional(), ...common
    },
    actions: {
      apply_style: { about: '套用风格材质、软装造型，默认同步推荐灯光。', need: ['stylePreset'], may: ['rooms', 'keepLighting'], run: args => edit(args, p => {
        const rooms = pickRooms(p, args.rooms)
        applyStyle(p, args.stylePreset, rooms)
        if (!args.keepLighting) Object.assign(p, { lighting: 'day', kelvin: styleThemes.find(t => t.id === args.stylePreset).kelvin })
        return { rooms: rooms.map(r => r.id), kelvin: kelvinOf(p) }
      }) },
      set_finishes: { about: '更换地面、墙面或木饰面，至少一项。', may: ['rooms', 'floor', 'wall', 'wood'], run: args => {
        if (!present(args, ['floor', 'wall', 'wood'])) throw Error('请提供 floor、wall 或 wood。')
        return edit(args, p => {
          const rooms = pickRooms(p, args.rooms)
          for (const key of ['floor', 'wall', 'wood']) if (args[key]) find(p.materials, args[key], '材质')
          for (const r of rooms) assign(r.finishes, args, ['floor', 'wall', 'wood'])
          return { rooms: rooms.map(r => r.id) }
        })
      } },
      upsert_material: { about: '新增或修改材质，新增需 name, surface, color。', may: ['material', ...materialProps, 'clear'], run: args => edit(args, p => {
        let material = p.materials.find(m => m.id === args.material)
        if (!material) {
          requireAll(args, ['name', 'surface', 'color'], '新增材质')
          material = { id: args.material || newId('mat') }
          p.materials.push(material)
        }
        return { material: unset(assign(material, args, materialProps), args) }
      }) },
      delete_material: { about: '删除未被引用的材质。', need: ['material'], run: args => edit(args, p => {
        find(p.materials, args.material, '材质')
        p.materials = p.materials.filter(m => m.id !== args.material)
        return { deleted: args.material }
      }) },
      set_lighting: { about: '设置昼夜或色温，至少一项。', may: ['lighting', 'kelvin'], run: args => {
        if (!present(args, ['lighting', 'kelvin'])) throw Error('请提供 lighting 或 kelvin。')
        return edit(args, p => {
          const kelvin = args.kelvin ?? kelvinOf(p)
          Object.assign(p, { lighting: args.lighting ?? (p.lighting === 'night' ? 'night' : 'day'), kelvin })
          return { lighting: p.lighting, kelvin }
        })
      } },
      set_ceiling: { about: '设置吊顶。悬浮边吊把灯带藏在翻边内，不显示灯具。庭院与露台不受影响。', need: ['ceiling'], may: ['rooms', 'edgeWidth', 'drop', 'bareWalls', 'slot'], run: args => edit(args, p => {
        const rooms = pickRooms(p, args.rooms).filter(r => !['courtyard', 'terrace'].includes(r.kind))
        if (args.bareWalls) {
          if (args.rooms?.length !== 1) throw Error('bareWalls 按墙下标记录，请用 rooms 只指定一个房间。')
          if (args.bareWalls.some(i => i >= roomContour(rooms[0]).length)) throw Error('墙下标超出范围。')
        }
        for (const r of rooms) {
          if (args.ceiling === 'flat') delete r.ceiling
          else r.ceiling = { ...ceilingDefaults, ...r.ceiling, ...(args.edgeWidth ? { width: args.edgeWidth } : {}), ...(args.drop ? { drop: args.drop } : {}), ...(args.slot !== undefined ? { slot: args.slot } : {}), ...(args.bareWalls ? { bare: args.bareWalls } : {}) }
          if (r.ceiling?.bare && !r.ceiling.bare.length) delete r.ceiling.bare
        }
        return { rooms: rooms.map(r => r.id), clearHeights: Object.fromEntries(rooms.map(r => [r.id, round(r.height - (r.ceiling?.drop || 0), 2)])) }
      }) },
      set_facade: { about: '设置外立面：外墙涂料、一层毛石勒脚、门窗套与窗台、双坡陶土瓦屋顶与露台栏杆。只覆盖地上楼层室内房间朝外的墙，随门窗自动开洞。', need: ['facade'], may: ['facadeWall', 'facadeStone', 'facadeTrim', 'facadeTile', 'facadeRafter', 'roof', 'rail', 'plinth', 'pitch', 'overhang'], run: args => edit(args, p => {
        if (args.facade === 'off') { delete p.facade; return { facade: null } }
        const map = { facadeWall: 'wall', facadeStone: 'stone', facadeTrim: 'trim', facadeTile: 'tile', facadeRafter: 'rafter', roof: 'roof', rail: 'rail', plinth: 'plinth', pitch: 'pitch', overhang: 'overhang' }
        p.facade = { ...p.facade }
        for (const [k, v] of Object.entries(map)) if (args[k] !== undefined) p.facade[v] = args[k]
        const roofs = roofClusters(p)
        return { facade: { ...facadeDefaults, ...p.facade }, roofs: roofs.map(r => ({ level: r.level, rooms: r.rooms, eave: round(r.top, 2), ridge: round(r.top + (r.alongZ ? r.x1 - r.x0 : r.z1 - r.z0) / 2 * Math.tan(r.pitch), 2), ridgeAlong: r.alongZ ? '南北' : '东西' })) }
      }) },
      set_price: { about: '录入材质、独立家具或独立墙的单价与规格。', need: ['target', 'id'], may: ['unitPrice', 'spec', 'clear'], run: args => edit(args, p => {
        const key = ({ material: 'materials', item: 'items', wall: 'walls' })[args.target]
        const row = args.target === 'item' ? itemOf(p, args.id) : find(p[key], args.id, '计价对象')
        unset(assign(row, args, ['unitPrice', 'spec']), { clear: (args.clear || []).filter(k => ['unitPrice', 'spec'].includes(k)) })
        return { id: row.id, name: row.name, unitPrice: row.unitPrice ?? null, spec: row.spec ?? null }
      }) },
      switch_scheme: { about: '切换启用方案，尚无对比时以当前方案创建。', need: ['to'], run: ({ to, dryRun, scheme }) => {
        if (scheme) throw Error('switch_scheme 只使用 to。')
        return store.transact(draft => {
          draft.whole = draft.compare = true
          const { design } = draft
          if (to !== design.scheme) Object.assign(design, { project: design.other, other: design.project, scheme: to })
          draft.scheme = to
          return { active: to }
        }, { dryRun })
      } },
      copy_scheme: { about: '用另一案的内容覆盖目标方案。', need: ['to'], run: ({ to, dryRun, scheme }) => {
        if (scheme) throw Error('copy_scheme 只使用 to。')
        return store.transact(draft => {
          draft.whole = draft.compare = true
          const { design } = draft
          if (to === design.scheme) design.project = structuredClone(design.other)
          else design.other = structuredClone(design.project)
          draft.scheme = to
          return { copiedTo: to }
        }, { dryRun })
      } }
    }
  })

  const itemProps = ['name', 'position', 'rotationDeg', 'scale', 'size', 'asset', 'unitPrice', 'spec']
  // rows 里写了 model 的，先从共用模型库取来，再改项目。
  const editWithModels = async (args, rows, change) => {
    const models = new Map()
    for (const row of rows.filter(r => r.model)) {
      if (store.example) throw Error('只读示例不能使用共用模型库。')
      if (row.asset || row.preset) throw Error('model 不能和 asset、preset 一起写。')
      if (row.size) throw Error('用 model 时尺寸取自模型本身。要放大缩小请写 scale。')
      if (!models.has(row.model)) models.set(row.model, await useModel(store.root, row.model, { plan: args.dryRun === true }))
    }
    const result = await edit(args, p => change(p, models)), check = [...models.values()].filter(m => m.facing === 'unsure').map(m => m.name)
    return { ...result, ...(check.length && { checkFacing: [...new Set(check)], hint: '这些模型的朝向还没核实过，请看一眼正面对不对。' }) }
  }
  /** 换上共用模型：尺寸、出处和开合动作一起带来。没写高度的，吊装和壁挂件自动定高。 */
  const wear = (item, model, room, args) => {
    if (!model) return item
    for (const key of ['interaction', 'sourceId', 'cabinet', 'cabinetState', 'shop']) delete item[key]
    Object.assign(item, structuredClone(model.item))
    item.name = args.name ?? model.name
    if (args.scale) item.scale = args.scale.map((v, k) => round(v * model.item.scale[k], 4))
    if (!args.position && model.mount) item.position = [item.position[0], round(Math.max(0, model.mount.floor ?? room.height - model.mount.ceiling)), item.position[2]]
    return item
  }
  define('rc_edit_furniture', {
    title: '软装与定制柜', shared: Object.keys(common), annotations: { ...writeHint, openWorldHint: true },
    description: '编辑独立家具、布局与定制柜。position 为 [x, y, z] 米，相对房间包围框左上角，指向家具中心。rotationDeg 为绕竖轴角度，0 朝南，90 朝东。default 软装需先 unpack_defaults。',
    shape: {
      room: roomKey.optional(), toRoom: roomKey.describe('移动或复制到的房间').optional(), item: text(48, '家具 ID').optional(), items: many(text(48, '家具 ID'), '家具 ID 列表', 512).optional(), id: text(48, '新家具 ID').optional(),
      preset: choice(furniturePresets.map(f => f.key), furniturePresets.map(f => f.key + ' ' + f.name).join('，')).optional(), name: text(80, '名称').optional(),
      position: triple('房间局部坐标 [x, y, z]，米').optional(), rotationDeg: number(-360, 360, '水平转角，度').optional(), scale: triple('缩放倍数').optional(), size: triple('宽、高、深，米').optional(),
      asset: text(120, 'private/assets 内已有的 GLB/GLTF 文件名').optional(), model: z.string().regex(modelId).describe('共用模型的 id，取自 rc_asset_library 的 search（source=library）。尺寸、出处和开合动作一并带上').optional(), unitPrice: number(0, 1e9, '单件价格').optional(), spec: text(100, '规格').optional(), clear: clear(['asset', 'unitPrice', 'spec']).optional(),
      clearance: number(0, 3, '门前预留，米，默认 0.8').optional(), brief: text(1000, '布局需求，如“床靠东墙，增加书桌”').optional(), replaceExisting: flag('允许替换该房间已有独立家具').optional(),
      allowCloudAI: flag('允许把房间尺寸与需求发给已配置的云端模型，默认 false，仅用本地规则。须先征得用户同意').optional(),
      layout: z.array(z.strictObject({ preset: choice(furniturePresets.map(f => f.key), '款式').optional(), model: z.string().regex(modelId).describe('共用模型的 id').optional(), id: text(48, '家具 ID').optional(), name: text(80, '名称，决定造型').optional(),
        position: triple('[x, y, z]，米'), rotationDeg: number(-360, 360, '水平转角，度').optional(), size: triple('宽、高、深，米').optional() })).min(1).max(80).describe('整间家具清单').optional(),
      cabinet: cabinetShape.optional(), shop: shopShape.optional(), pattern: patternShape.optional(), ...common,
      sourcePath: text(1000, '本机文件的绝对路径（GLB/GLTF 模型、PNG/JPG/WebP 图片、HDR/EXR 环境光、DXF、PDF）').optional(), assetName: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,90}$/i).describe('保存为的文件名（不含扩展名），默认取原文件名').optional(),
    },
    actions: {
      add: { about: '新增，需 model、preset，或 name 与 size。默认放在房间中心，model 吊装、壁挂的自动定高。', need: ['room'], may: ['model', 'preset', 'id', ...itemProps], run: args => editWithModels(args, [args], (p, models) => {
        const room = findRoom(p, args.room), b = roomBounds(room), preset = furniturePresets.find(f => f.key === args.preset)
        const model = models.get(args.model)
        if (!preset && !model) requireAll(args, ['name', 'size'], '未使用 preset 或 model 时')
        p.items ??= []
        const item = wear(itemArgs({ id: idFor(p.items, args.id, 'item'), name: model?.name || preset?.name, room: room.id, position: [round(b.width / 2), 0, round(b.depth / 2)], rotation: [0, 0, 0], scale: [1, 1, 1], size: preset && [...preset.size], source: 'procedural' }, args), model, room, args)
        if(preset?.key.startsWith('device_')) item.interaction={type:preset.key.slice(7)}
        if(preset?.key==='device_ac'&& !args.position) item.position[1]=Math.max(0,room.height-item.size[1]-.12)
        p.items.push(item)
        return { item: describeItem(item), ...(room.customFurnished || room.kind === 'empty' ? {} : { hint: '该房间仍显示默认软装，如需逐件控制请执行 unpack_defaults。' }) }
      }) },
      update: { about: '移动、旋转、缩放、修改属性，或用 model 换成共用模型（位置、朝向和高度不变，名称跟着模型改）。', need: ['item'], may: ['toRoom', 'model', ...itemProps, 'clear'], run: args => editWithModels(args, [args], (p, models) => {
        const item = itemOf(p, args.item)
        if (args.toRoom) {
          requireAll(args, ['position'], '换房间时')
          item.room = findRoom(p, args.toRoom).id
        }
        if(item.interaction?.bindings&&((args.asset&&args.asset!==item.asset)||args.clear?.includes('asset'))) delete item.interaction.bindings
        itemArgs(item, args)
        wear(item, models.get(args.model), null, { position: item.position, ...args })
        return { item: describeItem(item), ...(item.shop && item.shop.signature !== signature(item) ? { hint: '柜体尺寸已变，孔位与封边记录失效，请 clear_shop 后重配。' } : {}) }
      }) },
      copy: { about: '复制一件。', need: ['item', 'position'], may: ['toRoom', 'id', 'rotationDeg'], run: args => edit(args, p => {
        const item = itemArgs({ ...structuredClone(itemOf(p, args.item)), id: idFor(p.items, args.id, 'item') }, args)
        if (args.toRoom) item.room = findRoom(p, args.toRoom).id
        p.items.push(item)
        return { item: describeItem(item) }
      }) },
      delete: { about: '删除一件或多件。', need: ['items'], run: args => edit(args, p => {
        const ids = args.items.map(id => itemOf(p, id).id)
        p.items = p.items.filter(i => !ids.includes(i.id))
        return { deleted: ids }
      }) },
      furnish_room: { about: '按清单一次摆好整间，替换该房间全部独立家具。每项需 model、preset，或 name 与 size。有碰撞、挡门或越界时整体拒绝并列出问题。', need: ['room', 'layout'], may: ['replaceExisting'], run: args => editWithModels(args, args.layout, (p, models) => {
        const room = findRoom(p, args.room), existing = (p.items || []).filter(i => i.room === room.id)
        if (existing.length && !args.replaceExisting) throw Error('该房间已有 ' + existing.length + ' 件独立家具。确认替换请设 replaceExisting=true。')
        p.items = (p.items || []).filter(i => i.room !== room.id)
        const added = args.layout.map((row, i) => {
          const preset = furniturePresets.find(f => f.key === row.preset)
          const model = models.get(row.model)
          if (!preset && !model) requireAll(row, ['name', 'size'], '第 ' + (i + 1) + ' 项')
          const item = wear(itemArgs({ id: idFor(p.items, row.id, 'item'), name: model?.name || preset?.name, room: room.id, position: row.position, rotation: [0, 0, 0], scale: [1, 1, 1], size: preset && [...preset.size], source: 'procedural' }, row), model, room, row)
          p.items.push(item)
          return item
        })
        room.customFurnished = true
        const clashes = inspectDesign(p).filter(i => i.room === room.id && added.some(a => i.text.includes(a.name)))
        if (clashes.length) throw Error('布局有冲突，未写入：' + [...new Set(clashes.map(i => i.text))].slice(0, 20).join('；'))
        return { replaced: existing.length, items: added.map(i => ({ id: i.id, name: i.name })) }
      }) },
      import_asset: { about: '把本机文件导入为项目素材（private/assets），相当于查看器的上传。模型可再用 add 或 update 的 asset 摆放，图片可用于识图与 AI 精修参考，HDR 用于环境光。', need: ['sourcePath'], may: ['assetName'], run: async ({ sourcePath, assetName }) => {
        store.writable()
        if (!path.isAbsolute(sourcePath)) throw Error('sourcePath 须为绝对路径。')
        const ext = path.extname(sourcePath).toLowerCase()
        if (ext === '.dwg') throw Error('读不了 DWG。请在 CAD 软件里另存为 DXF（ASCII 格式）再导入。')
        if (!/^\.(?:png|jpe?g|webp|pdf|dxf|glb|gltf|hdr|exr)$/.test(ext)) throw Error('仅支持 GLB、GLTF、PNG、JPG、WebP、HDR、EXR、DXF、PDF。')
        const info = await lstat(sourcePath).catch(() => null)
        if (!info?.isFile()) throw Error('找不到该文件，或路径不是普通文件。')
        const base = (assetName || path.basename(sourcePath, ext)).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 90) || 'asset'
        const saved = await savePrivateAsset(base + ext, await readFile(sourcePath), { root: store.root })
        return { file: saved.file, size: saved.size, ...(saved.dxf ? { dxf: { rooms: saved.dxf.rooms.length, plans: saved.dxf.plans.length } } : {}) }
      } },
      unpack_defaults: { about: '把默认软装拆为独立家具。', need: ['room'], run: args => edit(args, p => {
        const room = findRoom(p, args.room)
        if (room.customFurnished) throw Error('该房间已是独立家具模式。')
        p.items ??= []
        const items = decomposeDefaultFurniture(room, new Set(p.items.map(i => i.id)))
        if (!items.length) throw Error('该房间没有可拆解的默认软装。')
        p.items.push(...items)
        room.customFurnished = true
        return { items: items.map(describeItem) }
      }) },
      restore_defaults: { about: '恢复默认软装，独立家具保留。', need: ['room'], run: args => edit(args, p => {
        delete findRoom(p, args.room).customFurnished
        return {}
      }) },
      optimize: { about: '避开门扇、门前区与其他家具，尺寸不变。', need: ['room'], may: ['clearance'], run: args => edit(args, p => {
        const room = findRoom(p, args.room), items = (p.items || []).filter(i => i.room === room.id)
        if (!items.length) throw Error('该房间没有独立家具，请先 unpack_defaults。')
        const result = optimizePlacement(resolveWalls(p).rooms.find(r => r.id === room.id), items, args.clearance ?? .8)
        if (result.items.length !== items.length) throw Error('无法完整放下，已保留原布局：' + result.notes.filter(n => n.includes('未找到')).join('；'))
        p.items = p.items.map(i => result.items.find(x => x.id === i.id) || i)
        return { notes: result.notes, items: result.items.map(describeItem) }
      }) },
      plan: { about: '按文字需求重排整间软装。', need: ['room'], may: ['brief', 'replaceExisting', 'allowCloudAI'], run: args => edit(args, async (p, draft) => {
        const room = findRoom(p, args.room), existing = (p.items || []).filter(i => i.room === room.id)
        if (existing.length && !args.replaceExisting) throw Error('该房间已有 ' + existing.length + ' 件独立家具，重新规划会全部替换。确认请设 replaceExisting=true。')
        const { items, notes, source, warning } = await planFurnitureWithAI({ root: store.root, project: p, roomId: room.id, brief: args.brief, preferAI: args.allowCloudAI === true })
        draft.project.items = [...(p.items || []).filter(i => i.room !== room.id), ...items]
        room.customFurnished = true
        return { engine: source, warning, notes, items: items.map(describeItem) }
      }) },
      set_cabinet: { about: '设置柜体开启方式与板件，未给出的沿用现值或默认值。', need: ['item', 'cabinet'], run: args => edit(args, p => {
        const item = itemOf(p, args.item)
        if (!item.size) throw Error('请先录入柜体 size。')
        item.cabinet = { ...cabinetDefaults, ...item.cabinet, ...args.cabinet }
        if (item.cabinet.type === 'drawer' && args.cabinet.shelves === undefined) item.cabinet.shelves = 0
        const { errors, rows } = nodeSchedule(item)
        if (errors.length) throw Error(errors.join('；'))
        const model = resolveWalls(p)
        return { cabinet: item.cabinet, parts: rows.map(([name, x, y, t, count]) => ({ name, x, y, t, count })), openingIssues: cabinetReview(model, model.rooms.find(r => r.id === item.room), item).issues,
          ...(item.shop && item.shop.signature !== signature(item) ? { hint: '柜体参数已变，请 clear_shop 后重配加工记录。' } : {}) }
      }) },
      remove_cabinet: { about: '移除柜体设置及加工记录。', need: ['item'], run: args => edit(args, p => {
        const item = itemOf(p, args.item)
        delete item.cabinet
        delete item.cabinetState
        delete item.shop
        return {}
      }) },
      set_shop: { about: '设置封边、抽箱与五金依据。', need: ['item', 'shop'], run: args => edit(args, p => {
        const item = itemOf(p, args.item), record = shopRecord(item), { edges, ...rest } = args.shop
        Object.assign(record, rest)
        for (const { part, mask } of edges || []) record.edges[part] = mask
        return commitShop(item, record)
      }) },
      add_holes: { about: '按模板批量添加孔位。坐标以 A 面左上为原点。', need: ['item', 'pattern'], run: args => edit(args, p => {
        const item = itemOf(p, args.item), record = shopRecord(item), t = args.pattern
        requireAll(t, ({ system: ['d'], hinge: ['pitch', 'spacing', 'offset', 'pilot', 'pilotDepth'], cam: ['d', 'pitch', 'mate', 'mateX', 'mateY', 'pilot', 'pilotDepth'] })[t.kind], t.kind + ' 模板')
        if (t.edge) requireAll(t, ['boreD', 'boreDepth', 'boreZ'], '横孔')
        const added = holePattern(t)
        record.holes.push(...added)
        return { added: added.length, ...commitShop(item, record) }
      }) },
      clear_shop: { about: '清除加工记录。', need: ['item'], run: args => edit(args, p => {
        delete itemOf(p, args.item).shop
        return {}
      }) }
    }
  })

  // ---- 4. 机电 ----
  define('rc_plan_mep', {
    title: '机电规划', shared: Object.keys(common), annotations: { ...writeHint, openWorldHint: true },
    description: '生成正交水电建议、按需求增补点位、维护线路与复核状态，并录入暖通吊顶和地漏沉箱。生成结果是布点建议，不代表真实走线，施工前需专业复核。',
    shape: {
      brief: text(2000, '个性化需求，如“厨房加洗碗机独立回路”').optional(), allowCloudAI: flag('允许把房间清单与需求发给已配置的云端模型，默认 false，仅用本地规则。须先征得用户同意').optional(),
      replaceVerified: flag('允许覆盖已核实线路').optional(), route: text(48, '线路 ID').optional(), routes: many(text(48, '线路 ID'), '线路 ID 列表', 512).optional(),
      kind: choice(['water', 'power', 'light', 'network'], '给水、强电、照明、弱电').optional(), room: roomKey.optional(), name: text(80, '名称').optional(), detail: text(300, '说明').optional(),
      points: z.array(triple('[x, y, z]')).min(2).max(256).describe('全局坐标折线，Y 为绝对标高，米').optional(), status: status.optional(),
      air: airShape.describe('中央空调与吊顶，毫米，点位相对房间左上角。首次需全部字段').optional(), drain: drainShape.describe('地漏与沉箱，毫米。首次需全部字段').optional(),
      clear: clear(['air', 'drain'], '移除暖通或排水记录').optional(), ...common
    },
    actions: {
      generate: { about: '重新生成全屋线路并替换现有线路。', may: ['brief', 'allowCloudAI', 'replaceVerified'], run: args => edit(args, async p => {
        const verified = p.routes.filter(r => r.status === 'verified').length
        if (verified && !args.replaceVerified) throw Error('现有 ' + verified + ' 条已核实线路，重新生成会覆盖。确认请设 replaceVerified=true。')
        const result = await planMepWithAI({ root: store.root, project: p, brief: args.brief, preferAI: args.allowCloudAI === true })
        if (!result.routes.length) throw Error('当前空间不足以生成水电回路。')
        const replaced = p.routes.length
        p.routes = result.routes
        const { rows, ...load } = result.breakerSchedule
        return { engine: result.source, warning: result.warning, replaced, generated: result.routes.length, added: result.extraEndpoints, notes: result.notes, load, routes: result.routes.map(({ id, name, kind, room }) => ({ id, name, kind, room })) }
      }) },
      upsert_route: { about: '新增或修改一条线路，新增需 kind, room, name, detail, points。', may: ['route', 'kind', 'room', 'name', 'detail', 'points'], run: args => edit(args, p => {
        let route = p.routes.find(r => r.id === args.route)
        if (!route) {
          requireAll(args, ['kind', 'room', 'name', 'detail', 'points'], '新增线路')
          route = { id: args.route || newId('route') }
          p.routes.push(route)
        }
        assign(route, args, ['kind', 'name', 'detail', 'points'])
        if (args.room) route.room = findRoom(p, args.room).id
        route.status = 'design'
        return { route, insideRooms: routeInside(p, route) }
      }) },
      delete_routes: { about: '删除线路。', need: ['routes'], run: args => edit(args, p => {
        for (const id of args.routes) find(p.routes, id, '线路')
        p.routes = p.routes.filter(r => !args.routes.includes(r.id))
        return { deleted: args.routes }
      }) },
      set_status: { about: '设置复核状态。', need: ['routes', 'status'], run: args => edit(args, p => {
        for (const id of args.routes) {
          const route = find(p.routes, id, '线路')
          if (args.status === 'verified' && !routeInside(p, route)) throw Error('线路 ' + id + ' 有线段离开房间，不能标记为已核实。')
          route.status = args.status
        }
        return { updated: args.routes.length }
      }) },
      set_services: { about: '录入暖通或排水，已有记录时可只改部分字段。', need: ['room'], may: ['air', 'drain', 'clear'], run: args => {
        if (!present(args, ['air', 'drain', 'clear'])) throw Error('请提供 air、drain 或 clear。')
        return edit(args, p => {
          const room = findRoom(p, args.room), services = { ...room.services }
          for (const key of ['air', 'drain']) if (args[key]) services[key] = { ...services[key], ...args[key] }
          unset(services, args)
          if (Object.keys(services).length) room.services = services
          else delete room.services
          for (const [key, shape] of [['air', airShape], ['drain', drainShape]]) if (services[key]) requireAll(services[key], Object.keys(shape.shape), key + ' ')
          return { services, report: serviceReport(room) }
        })
      } },
      schedule: { about: '只读查询回路、线径、空开与负荷表。', read: true, run: async ({ scheme }) => buildBreakerSchedule((await store.view(scheme)).project) }
    }
  })

  // ---- 5. 体检与验算 ----
  define('rc_run_audit', {
    title: '设计体检与造价', annotations: readOnlyHint,
    description: '汇总碰撞与尺寸风险（critical）、待补资料（info）和材料造价。完成一组修改后调用。结果只覆盖部分条件，不替代专业审查。',
    shape: { room: roomKey.optional(), level: levelKey.optional(), clearance: number(0, 3, '门前预留，米，默认 0.8').optional(), infoLimit: int(0, 1000, '待补资料返回条数，默认 60').optional(), includeEstimate: flag('返回造价明细，默认 true').optional(), scheme: scheme.optional() },
    run: async ({ room, level, clearance = .8, infoLimit = 60, includeEstimate = true, scheme }) => {
      const { project, scheme: target } = await store.view(scheme)
      const only = room && findRoom(project, room).id
      const rooms = new Map(project.rooms.map(r => [r.id, r]))
      const audit = auditProject(project, clearance)
      const keep = list => list.filter(i => (!only || i.room === only) && (level == null || (rooms.has(i.room) && roomLevel(rooms.get(i.room)) === level)))
        .map(i => ({ room: i.room || null, name: rooms.get(i.room)?.name || '全屋', text: i.text }))
      const critical = keep(audit.critical), info = keep(audit.info)
      return { scheme: target, counts: { critical: critical.length, info: info.length }, critical, info: info.slice(0, infoLimit), ...(info.length > infoLimit ? { infoOmitted: info.length - infoLimit } : {}),
        ...(project.building && !only ? { building: buildingReport(project.building).map(r => r.join(' · ')) } : {}),
        ...(includeEstimate ? { estimate: measuredTotals(project, level ?? null), ...(only ? { estimateScope: '造价按楼层统计，不按房间拆分。' } : {}) } : {}) }
    }
  })
  define('rc_measure', {
    title: '平面测距', annotations: readOnlyHint,
    description: '平面测距，单位毫米。给 from、to 两点时返回距离及横纵分量，默认吸附到墙角、墙面、门窗边和家具边（需 level）。给 item 时返回该家具四边离墙距离和最近几件家具的净距。墙面为房间轮廓或隔墙表面，属设计图数据，不等于现场实测。',
    shape: { from: point('起点').optional(), to: point('终点').optional(), level: levelKey.optional(), snap: flag('吸附到墙角、墙面和家具边，默认 true').optional(),
      item: text(80, '家具 ID，来自 rc_get_room_detail 的 items').optional(), scheme: scheme.optional() },
    run: async ({ from, to, level, snap = true, item, scheme }) => {
      const { project } = await store.view(scheme)
      const mm = v => Math.round(v * 1000)
      if (item) {
        if (from || to) throw Error('item 与 from/to 不能同时使用。')
        const it = find(project.items, item, '家具'), room = findRoom(project, it.room)
        const { segments } = wallTargets(project, roomLevel(room))
        const others = furnishings(project, room).filter(o => !isFlat(o))
        return {
          item: it.id, name: it.name, room: room.id,
          walls: wallGaps(room, it, segments).map(g => ({ side: sideLabels[g.side], gapMm: mm(g.dist), at: g.to })),
          neighbors: neighborGaps(room, it, others, 2).slice(0, 5).map(g => ({ item: g.id, name: g.name, gapMm: mm(g.gap) })),
          note: '离墙距离沿家具各边外法线量到最近墙面；净距为占地矩形之间的最短距离，0 表示紧贴或重叠。'
        }
      }
      if (!from || !to) throw Error('请同时提供 from 和 to，或改用 item。')
      let a = { point: from, kind: 'free' }, b = { point: to, kind: 'free' }
      if (snap) {
        if (level == null) throw Error('吸附需要 level；不吸附请传 snap=false。')
        if (!project.rooms.some(r => roomLevel(r) === level)) throw Error('没有楼层 ' + level + '。')
        const t = wallTargets(project, level)
        const outlines = project.rooms.filter(r => roomLevel(r) === level).flatMap(r => furnishings(project, r).filter(o => !isFlat(o)).flatMap(o => itemOutline(r, o)))
        const targets = { segments: [...t.segments, ...outlines], corners: [...t.corners, ...outlines.map(s => ({ point: s.a, kind: 'item' }))], radius: .15 }
        a = snapPoint(...from, targets)
        b = snapPoint(...to, targets)
      }
      const dx = b.point[0] - a.point[0], dz = b.point[1] - a.point[1]
      return { distanceMm: mm(Math.hypot(dx, dz)), dxMm: Math.abs(mm(dx)), dzMm: Math.abs(mm(dz)), from: a, to: b }
    }
  })
  define('rc_check_circulation', {
    title: '通行验算', annotations: readOnlyHint,
    description: '估算两点间连续通行的最窄净宽。同层同标高按平面路径；同层不同标高（入户台阶、错层踏步）按沉浸体验的行走规则找路线，结果不是无障碍通行；跨层经已核实的电梯或坡道连接。属保守筛查，不可用作消防疏散或无障碍验收。',
    shape: { from: roomKey, to: roomKey, mode: choice(['auto', 'same_floor', 'steps', 'accessible'], '默认 auto：同标高用平面路径，同层不同标高经台阶步行，跨层用无障碍路径').optional(), fromPoint: point('起点，仅同层').optional(), toPoint: point('终点，仅同层').optional(),
      cabinetsOpen: flag('按柜门全开计算').optional(), width: int(100, 5000, '目标净宽，毫米').optional(), height: int(100, 5000, '目标净高，毫米').optional(), sill: int(0, 500, '最大门槛，毫米').optional(), scheme: scheme.optional() },
    run: async args => {
      const { project } = await store.view(args.scheme)
      const from = findRoom(project, args.from), to = findRoom(project, args.to)
      const rules = assign({ ...reviewDefaults, ...project.review }, args, ['width', 'height', 'sill'])
      const flat = roomLevel(from) === roomLevel(to) && Math.abs(roomElevation(from) - roomElevation(to)) < 1e-8
      const mode = args.mode && args.mode !== 'auto' ? args.mode : flat ? 'same_floor' : roomLevel(from) === roomLevel(to) ? 'steps' : 'accessible'
      if (mode === 'steps') {
        // 与沉浸体验同一套行走规则：门按全开，台阶脚下标高连续变化，护栏与挡墙按高度阻挡。
        if (roomLevel(from) !== roomLevel(to)) throw Error('steps 仅用于同层房间。')
        const model = visualModel(project), nav = navigation(model)
        for (const d of nav.doors) d.progress = 1
        const start = nav.spawn(model.rooms.find(r => r.id === from.id)), path = start && routeTo(nav, start, model.rooms.find(r => r.id === to.id))
        const via = [...new Set((path || []).flatMap(q => nav.ramps.filter(v => Math.abs(nav.floor(q, v.level) - v.low) > .01 && Math.abs(nav.floor(q, v.level) - v.low - v.rise) > .01 &&
          Math.hypot(q[0] - v.center[0], q[1] - v.center[1]) < Math.max(v.width, v.depth)).map(v => v.name)))]
        return { mode, passes: Boolean(path), accessible: false, rules, ...(path ? { lengthM: round(path.reduce((n, q, i) => i ? n + Math.hypot(q[0] - path[i - 1][0], q[1] - path[i - 1][1]) : 0, 0), 2), via, path: simplify(path) } : { reason: '找不到经台阶的步行路线，请检查门洞与台阶位置。' }),
          note: '按人体半宽 0.19 m 找路，门按全开；经台阶的路线不满足无障碍要求，需要无障碍时用 mode=accessible。' }
      }
      if (mode === 'same_floor') {
        if (Boolean(args.fromPoint) !== Boolean(args.toPoint)) throw Error('fromPoint 与 toPoint 需同时提供。')
        const route = circulation(project, from.id, to.id, rules, args.cabinetsOpen, args.fromPoint ? [args.fromPoint, args.toPoint] : [], from === to)
        if (route.error) return { mode, passes: false, rules, reason: route.error }
        const ends = Math.min(route.width, ...route.clearances)
        return { mode, passes: ends >= rules.width, rules, narrowestMm: route.width, endClearancesMm: route.clearances, narrowestAt: route.narrow.map(v => round(v, 2)), lengthM: round(route.length, 2), gridStepM: round(route.step), path: simplify(route.path) }
      }
      if (args.fromPoint || args.toPoint) throw Error('跨层验算使用房间中心与已录停靠点，不接受自定义点。')
      const route = accessibleRoute({ ...project, review: rules }, from.id, to.id, args.cabinetsOpen)
      return { mode, passes: route.steps.length > 0 || from === to, rules, steps: route.steps.map(s => ({ label: s.label, widthMm: s.width, ...(s.route ? { path: simplify(s.route.path) } : {}) })), reasons: route.reasons }
    }
  })

  // ---- 6. 出图、渲染与回滚 ----
  const inlineLimit = 200000
  define('rc_export_cad', {
    title: '导出施工图', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: '导出 AutoCAD 2007 DXF、矢量 SVG 或工程量 CSV，写入 private/exports/ 并返回路径。只读模式直接返回内容。图纸为设计草案，现场复核后使用。',
    shape: {
      format: choice(['dxf', 'svg', 'csv'], '文件格式'), sheet: choice(['all', 'demolition', 'arch', 'furn', 'ceiling', 'switch', 'mep', 'elevation'], '图种，默认 all。demolition 需先锁定原始结构基准').optional(), level: levelKey.optional(),
      room: roomKey.describe('立面图房间').optional(), page: int(0, 999, 'SVG 单页下标').optional(), paperScale: int(10, 500, '打印比例分母，默认 50').optional(), theme: choice(['light', 'blueprint'], 'SVG 配色').optional(),
      inline: flag('直接返回文件内容而不写盘，上限 200000 字符').optional(), scheme: scheme.optional()
    },
    run: async ({ format, sheet = 'all', level = null, room, page, paperScale = 50, theme = 'light', inline, scheme }) => {
      const { project } = await store.view(scheme)
      if (level != null && !project.rooms.some(r => roomLevel(r) === level)) throw Error('没有楼层 ' + level + '。')
      if (format === 'csv' && (sheet !== 'all' || room || page !== undefined)) throw Error('CSV 为工程量清单，只接受 level。')
      if (page !== undefined && format !== 'svg') throw Error('page 仅用于 SVG。')
      if (room && sheet !== 'elevation') throw Error('room 仅用于 elevation。')
      const baseline = store.example ? null : await loadBaseline({ root: store.root })
      if (sheet === 'demolition' && !baseline) throw Error('尚未锁定原始结构基准，请先在查看器的施工图面板锁定。')
      const options = { sheet, level, page, paperScale, theme, baseline, elevationRoomId: room && findRoom(project, room).id }
      const sheets = format === 'csv' ? ['工程量清单'] : sheetTitles(project, options)
      if (page !== undefined && page >= sheets.length) throw Error('页码超出范围，共 ' + sheets.length + ' 页。')
      const content = format === 'csv' ? generateBoqCsv(project, { level }) : format === 'svg' ? generateCadSvg(project, options) : generateCadDxf(project, options)
      const info = { format, ...(format === 'dxf' ? { version: 'AC1021 (AutoCAD 2007)', units: 'mm' } : {}), sheets, bytes: Buffer.byteLength(content) }
      if (inline || store.example) {
        if (content.length > inlineLimit) throw Error('内容 ' + content.length + ' 字符，超过直接返回上限。请用 sheet、level 或 page 缩小范围' + (store.example ? '。' : '，或去掉 inline 写入文件。'))
        return { ...info, content }
      }
      const tag = [sheet, level == null ? 'all' : formatLevel(level), room && 'room', page !== undefined && 'p' + page].filter(Boolean).join('-')
      return { ...info, file: await writeExport(store.root, 'villa-canvas-' + tag + '-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + randomUUID().slice(0, 4) + '.' + format, content) }
    }
  })

  const driveAction=action=>args=>{
    store.writable()
    return drive(store.root,{...args,action},async()=>{
      const {source,full}=await store.view()
      return {source,project:full}
    })
  }
  define('rc_blender_and_render', {
    title: 'Blender 与渲染', annotations: { ...writeHint, openWorldHint: true },
    description: '由当前启用方案生成 Blender 场景或 GLB，并调度本机 Metal、Modal、RunPod、Colab 渲染。渲染异步执行，用 jobs 查询。渲染期间需保持本 MCP Server 运行。',
    shape: {
      parallel:int(1,8,'并行房间数').optional(), retries:int(0,3,'自动重试次数').optional(),
      bakeSize:int(256,4096,'256 地面预览、2048 默认、4096 超清').refine(n=>[256,2048,4096].includes(n)).optional(),
      purpose:choice(['art','reference','refine'],'装饰画、设计参考、效果图精修').optional(),
      driveId:text(36,'Drive 快照 ID').optional(), resumeId:text(36,'上传中断的快照 ID，只补传缺少的文件').optional(),
      flowProject:text(120,'Google Flow 项目 ID').optional(),
      seconds:int(30,3600,'单房间最长秒数').optional(), force:flag('重算已有结果').optional(),
      rate:int(1,1000000,'每 GPU 小时估算美分').optional(), budget:int(1,100000000,'累计预算美分').optional(),
      zones: z.array(z.string().regex(/^[a-z0-9]{1,16}$/)).min(1).max(12).describe('照片级楼层 ID，见 photo_status').optional(),
      gpu: choice(['T4','L4','A100','H100'],'photo_cloud 的显卡，省略时用渲染设置里的型号，没有空余时换成 T4').optional(),
      account: flag('photo_cloud_status 是否查询 Colab 余额和会话数').optional(),
      quality: choice(['standard','balanced','high'],'普通、均衡或高画质漫游').optional(),
      exportGlb: flag('同时导出 GLB').optional(), collection: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).describe('只导出指定集合').optional(), room: roomKey.optional(), scheme: scheme.optional(), dryRun: dryRun.optional(),
      backend: choice(['local-metal', 'modal', 'runpod', 'colab-cli', 'colab-drive'], '默认 local-metal').optional(), engine: choice(['cycles', 'eevee'], '引擎').optional(), samples: int(1, 4096, '采样').optional(),
      width: int(128, 7680, '像素宽').optional(), height: int(128, 7680, '像素高').optional(), denoise: flag('降噪').optional(), camera: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).describe('机位 ID').optional(), rebuild: flag('渲染前重建场景，默认 true').optional(),
      projection: choice(['perspective', 'panorama'], 'perspective 普通透视，panorama 输出 2:1 等距柱状 360° 全景（仅 Cycles，宽须为高的 2 倍）').optional(),
      region: z.array(z.number().min(0).max(1)).length(4).describe('局部试渲 [x0, y0, x1, y1]，0–1，左上为原点，只渲染并输出这部分画面').optional(),
      baseJob: text(64, '局部试渲对应的整图任务 ID，便于对照').optional(),
      sceneCheck: flag('asset_qa 是否用 Blender 检查场景，默认 true；false 只查文件').optional(),
      confirmCloud: flag('云端后端与 AI 精修必填。确认用户同意上传场景或图片并可能产生费用').optional(), job: text(64, '任务 ID').optional(), waitSeconds: int(0, 45, '等待任务结束的秒数').optional(),
      position: point3('机位位置').optional(), target: point3('机位看向的点').optional(), name: text(80, '机位名称').optional(), fov: number(15, 120, '视角，度').optional(), entry: flag('设为该房间的默认进房视角：漫游进入房间时站在机位处，朝看向点。每间一个，false 取消').optional(),
      hdri: text(100, 'private/assets 内的 .hdr/.exr 文件名，none 为清除').optional(), hdriStrength: number(.05, 10, '环境光强度').optional(),
      sourceFile: text(160, 'private/renders 内的渲染图文件名').optional(),
      referenceAssets: z.array(text(100, 'private/assets 内的参考图文件名')).min(1).max(3).describe('风格参考图，最多 3 张，可先用 import_asset 导入实景照片').optional(),
      style: choice(Object.keys(ENHANCE_STYLE_PRESETS), 'AI 精修风格。有参考图时默认 from-reference（从参考图识别材质、配色与光线），否则默认 italian-luxury').optional(), prompt: text(1000, '补充提示词').optional()
    },
    actions: {
      status: { about: '查询 Blender 与全部渲染后端。', run: async () => ({ blender: await getBlenderStatus({ root: store.root }).then(({ binary, ...s }) => s), backends: (await store.renders.listBackends()).map(({ id, name, kind, available, reason }) => ({ id, name, kind, available, reason })) }) },
      drive_status:{about:'只读检查 Drive 授权。',run:driveAction('drive_status')},
      drive_list:{about:'列出快照及只读预览路径。',run:driveAction('drive_list')},
      drive_save:{about:'保存当前项目和引用素材到新 Drive 快照。先 dryRun，上传需 confirmCloud。中断后传 resumeId 续传。',may:['resumeId','dryRun','confirmCloud'],run:driveAction('drive_save')},
      drive_files:{about:'列出快照内可供 Flow 使用的图片。',need:['driveId'],run:driveAction('drive_files')},
      drive_add_image:{about:'上传指定渲染底图到 Drive 快照。',need:['driveId','sourceFile'],may:['dryRun','confirmCloud'],run:driveAction('drive_add_image')},
      drive_flow:{about:'用 Drive 中的图片调用 Flow，结果写回 Drive。',need:['driveId','flowProject','purpose','prompt'],may:['sourceFile','referenceAssets','dryRun','confirmCloud'],run:driveAction('drive_flow')},
      drive_queue:{about:'将烘焙任务写入 Drive，在 Colab 执行 drive_walk.py。',need:['driveId'],may:['room','samples','bakeSize','dryRun','confirmCloud'],run:driveAction('drive_queue')},
      drive_jobs:{about:'列出快照中的 Colab 任务。',need:['driveId'],run:driveAction('drive_jobs')},
      drive_status_job:{about:'查询 Drive 烘焙任务。',need:['driveId','job'],run:driveAction('drive_status_job')},
      flow_status:{about:'只读查询 Google Flow 登录、生成能力和项目列表。',run:()=>{store.writable();return flow(store.root,{action:'flow_status'})}},
      flow_gallery:{about:'查看已导入的 Flow 图片。',run:()=>{store.writable();return flow(store.root,{action:'flow_gallery'})}},
      flow_image:{about:'Google Flow 生成一张图片并导入本地。精修需要 sourceFile。先 dryRun，用户明确同意可能计费后传 confirmCloud。',need:['flowProject','purpose','prompt'],may:['sourceFile','referenceAssets','dryRun','confirmCloud'],run:a=>{store.writable();return flow(store.root,{...a,action:'flow_image'})}},
      cloud_check:{about:'检查本地配置，Colab 只读查询会话。不会申请 GPU。',may:['backend'],run:a=>walkJobs(store)({...a,action:'check'})},
      cloud_bake:{about:'云端全表面间接光、接触阴影与 HDR 探针。默认 Colab CLI，可选 modal/runpod。会上传整栋场景。先 dryRun，提交须 confirmCloud。',need:['rate','budget'],may:['bakeSize','room','backend','parallel','retries','seconds','samples','force','scheme','confirmCloud','dryRun'],run:a=>walkJobs(store)({...a,action:'start'})},
      cloud_jobs:{about:'查询进度。',may:['job'],run:a=>walkJobs(store)({...a,action:a.job?'status':'list'})},
      cloud_cancel:{about:'停止派发并尝试取消在途任务。',need:['job'],run:a=>walkJobs(store)({...a,action:'cancel'})},
      cloud_resume:{about:'续跑未完成房间。',need:['job'],may:['budget','confirmCloud','dryRun'],run:a=>walkJobs(store)({...a,action:'resume'})},
      photo_guide: {about:'照片级漫游的完整做法：流程、材质与灯光思路、踩过的坑、验收标准。做照片级之前先读。',run:async()=>({guide:await readFile(new URL('../skills/photoreal/SKILL.md',import.meta.url),'utf8')})},
      photo_status: {about:'照片级画面每个楼层是否最新，以及后台更新进度。auto 为 true 表示配置按户型自动生成。',run:async()=>{store.writable();return photoStatus(store.root)}},
      photo_update: {about:'在本机后台重新计算照片级画面，每层约 25–55 分钟。zones 省略时只更新过期的楼层。先 dryRun 看范围与时间。',may:['zones','dryRun'],run:async a=>{
        store.writable()
        const s=await photoStatus(store.root)
        if(a.dryRun){const z=s.zones.filter(z=>a.zones?a.zones.includes(z.id):z.state!=='ready');return {ready:s.ready,reason:s.reason,zones:z.map(z=>z.id),minutes:z.reduce((t,z)=>t+z.minutes,0)}}
        return {job:await startPhoto(store.root,a.zones)}
      }},
      photo_stop: {about:'停止照片级更新。做完的步骤会保留，原画面不受影响。',run:async()=>{store.writable();return {job:await stopPhoto(store.root)}}},
      photo_cloud: {about:'在 Colab GPU 上计算照片级楼层，每层约 40 分钟，后台执行。先读 rc_share_link 的 guide，再 dryRun 查看余额、时间和上传内容，征得用户同意后传 confirmCloud=true。',need:['zones'],may:['gpu','dryRun','confirmCloud'],run:async a=>{
        store.writable()
        const plan=await planCloud(store.root,a)
        if(a.dryRun)return {dryRun:true,...plan}
        if(a.confirmCloud!==true)throw Error('云端烘焙会上传场景并消耗计算单元，须先征得用户同意并传 confirmCloud=true。')
        return {...plan,job:await startCloud(store.root,a)}
      }},
      photo_cloud_status: {about:'云端烘焙的进度、各楼层的云端成品，以及有没有未关闭的会话。结束后传 account=true 核对会话数。',may:['waitSeconds','account'],run:async a=>{store.writable();return cloudStatus(store.root,{seconds:a.waitSeconds,account:a.account})}},
      photo_cloud_stop: {about:'停止云端烘焙并关闭会话，不再计费。状态里有 warning 时也用它。',run:async()=>{store.writable();return stopCloud(store.root)}},
      photo_cloud_use: {about:'用云端成品换下现有画面，原画面留着可退回。先征得用户同意，换上后按 photo_guide 验收。',need:['zones'],run:async a=>{store.writable();const zones=[];for(const z of a.zones)zones.push(await useCloud(store.root,z));return {zones}}},
      photo_cloud_undo: {about:'退回换上云端成品之前的画面。',need:['zones'],run:async a=>{store.writable();const zones=[];for(const z of a.zones)zones.push(await undoCloud(store.root,z));return {zones}}},
      walk_status: {about:'查询漫游默认画质、各房间烘焙状态和材质贴图。照片级画面另查 photo_status。',may:['scheme'],run:async ({scheme})=>{
        const {project:p}=await store.view(scheme)
        return {quality:p.render?.walkQuality||'standard',sky:p.render?.walkSky||null,rooms:p.rooms.map(r=>{
          const row=p.render?.walkMaps?.find(v=>v.room===r.id)
          return {room:r.id,bakeSize:row?.bakeSize??(row?256:null),surfaces:!!row?.field,state:!row?'missing':row.signature===walkSignature(p,r,row.bakeSize)?'ready':'stale'}
        }),materials:p.materials.filter(m=>m.normalMap||m.roughnessMap).map(m=>m.id)}
      }},
      set_walk_sky: {about:'设置写实漫游窗外和立面全景背景，none 清除。',need:['hdri'],may:['scheme','dryRun'],run:args=>edit(args,p=>{
        p.render??={}
        if(args.hdri==='none') delete p.render.walkSky
        else p.render.walkSky=args.hdri
        return {sky:p.render.walkSky||null}
      })},
      set_walk_quality: {about:'设置沉浸体验默认画质。',need:['quality'],may:['scheme','dryRun'],run:args=>edit(args,p=>{
        p.render??={}
        p.render.walkQuality=args.quality
        return {quality:args.quality}
      })},
      bake_walk: {about:'本机 Cycles 烘焙高画质模式的全表面光照和 HDR 反射探针，不更新照片级画面（用 photo_update）。可指定房间，默认全屋。同步执行，建议分房间。',may:['bakeSize','room','scheme','samples','dryRun'],run:args=>edit(args,async p=>{
        const rooms=args.room?[findRoom(p,args.room)]:p.rooms
        const samples=args.samples??12
        if(samples>128) throw Error('漫游采样上限为 128')
        const ids=new Set(rooms.map(r=>r.id))
        if(!args.dryRun){
          store.writable()
          const entries=await bakeWalk(store.root,p,rooms,samples,args.bakeSize)
          p.render??={}
          const keep=(p.render.walkMaps||[]).filter(e=>!ids.has(e.room)&&p.rooms.some(r=>r.id===e.room))
          p.render.walkMaps=keep.concat(entries.map((e,i)=>({...e,signature:walkSignature(p,rooms[i],e.bakeSize)})))
        }
        return {rooms:[...ids],samples,bakeSize:args.bakeSize??2048,baked:!args.dryRun}
      })},
      list_cameras: { about: '列出全部渲染机位。', may: ['scheme'], run: async ({ scheme }) => ({ cameras: ((await store.view(scheme)).project.cameras || []).map(c => ({ id: c.id, name: c.name, room: c.room, position: c.position, target: c.target, fov: c.fov })) }) },
      add_camera: { about: '按指定位置与看向点新建机位，相当于在查看器中保存当前视角。', need: ['position', 'target'], may: ['name', 'room', 'fov', 'camera', 'entry', 'scheme', 'dryRun'], run: args => edit(args, p => {
        p.cameras ??= []
        const id = args.camera || 'cam_custom_' + randomUUID().slice(0, 6)
        if (p.cameras.some(c => c.id === id)) throw Error('机位 ID 已存在：' + id)
        const cam = { id, name: args.name || '自定义视角 ' + (p.cameras.length + 1), position: args.position, target: args.target, ...(args.fov ? { fov: args.fov } : {}), ...(args.room ? { room: findRoom(p, args.room).id } : {}) }
        p.cameras.push(cam)
        setEntry(p, cam, args.entry)
        return { camera: cam }
      }) },
      update_camera: { about: '修改机位名称、位置、看向点、视角或所属房间。', need: ['camera'], may: ['name', 'position', 'target', 'fov', 'room', 'entry', 'scheme', 'dryRun'], run: args => edit(args, p => {
        const cam = find(p.cameras || [], args.camera, '机位')
        assign(cam, args, ['name', 'position', 'target', 'fov'])
        if (args.room) cam.room = findRoom(p, args.room).id
        setEntry(p, cam, args.entry ?? cam.entry)
        return { camera: cam }
      }) },
      delete_camera: { about: '删除机位。', need: ['camera'], may: ['scheme', 'dryRun'], run: args => edit(args, p => {
        const cam = find(p.cameras || [], args.camera, '机位')
        p.cameras = p.cameras.filter(c => c !== cam)
        return { deleted: cam.id }
      }) },
      set_environment: { about: '设置渲染环境光 HDRI 与强度。hdri 为 none 时恢复默认日光。HDRI 文件可用 rc_asset_library 下载或 rc_edit_furniture 的 import_asset 导入。', may: ['hdri', 'hdriStrength', 'scheme', 'dryRun'], run: args => edit(args, p => {
        p.render ??= {}
        if (args.hdri === 'none') { delete p.render.hdri; delete p.render.hdriStrength }
        else assign(p.render, args, ['hdri', 'hdriStrength'])
        return { render: { hdri: p.render.hdri || null, hdriStrength: p.render.hdriStrength ?? null } }
      }) },
      enhance: { about: '把已完成的渲染图交给云端 AI（Gemini）做照片级写实精修。可附最多 3 张风格参考图，AI 从参考图识别材质、配色与光线，只学风格不改布局。会上传渲染图与参考图并可能产生费用，必须 confirmCloud=true，且须先征得用户同意。', need: ['sourceFile', 'confirmCloud'], may: ['referenceAssets', 'style', 'prompt'], run: async args => {
        if (args.confirmCloud !== true) throw Error('AI 精修会上传图片到云端，须先征得用户同意并传 confirmCloud=true。')
        store.writable()
        const result = await enhanceRenderWithAI({ root: store.root, sourceRenderFile: args.sourceFile, referenceAssetFiles: args.referenceAssets || [], style: args.style, customPrompt: args.prompt || '' })
        const now = new Date().toISOString()
        const job = await store.renders.recordExternalJob({ id: result.id, backend: 'ai-enhance', backendName: 'AI 照片级写实精修 (' + result.model + ')', engine: 'photo', samples: 1, width: 1280, height: 720, denoise: true,
          camera: result.sourceRenderFile, status: 'completed', progress: 100, stage: 'AI 精修完成', device: result.styleLabel, outputFile: result.outputFile, outputUrl: result.outputUrl, error: null, createdAt: now, finishedAt: now, durationMs: result.durationMs })
        return { job: publicJob(job) }
      } },
      add_cameras: { about: '为房间添加三个推荐机位。', need: ['room'], may: ['scheme', 'dryRun'], run: args => edit(args, p => {
        const room = findRoom(p, args.room), taken = new Set((p.cameras ??= []).map(c => c.id))
        const added = cameraSet(resolveWalls(p).rooms.find(r => r.id === room.id)).map(c => ({ ...c, id: taken.has(c.id) ? newId('view') : c.id }))
        p.cameras.push(...added)
        return { cameras: added }
      }) },
      build: { about: '生成 private/scene.blend，覆盖上一次构建。', may: ['exportGlb'], run: ({ exportGlb }) => {
        store.writable()
        return store.exclusive(async () => {
          const { summary, ...result } = await buildBlenderScene({ root: store.root, exportGlb: Boolean(exportGlb) })
          // Absolute local paths stay on this machine.
          const { blendPath, glbPath, ...counts } = summary || {}
          return { ...result, summary: counts }
        })
      } },
      export_glb: { about: '从已有场景导出 GLB。', may: ['collection'], run: ({ collection }) => {
        store.writable()
        return store.exclusive(() => exportBlenderGlb({ root: store.root, collection }))
      } },
      open: { about: '在本机打开 Blender 界面。', run: () => {
        store.writable()
        return openInBlender({ root: store.root })
      } },
      asset_qa: { about: '烘焙或出图前的素材体检：模型和贴图文件缺失或损坏、贴图没有 UV、没有材质、法线朝里、面重叠闪烁、面数过高。按烘焙同样的方式在 Blender 中建场景，约 30 秒，只读。', may: ['scheme', 'sceneCheck'], run: async ({ scheme, sceneCheck = true }) => {
        if (store.example) throw Error('只读示例没有素材可查。')
        const { project } = await store.view(scheme)
        const result = await assetQa({ root: store.root, project, scene: sceneCheck })
        return { ...result, issues: result.issues.slice(0, 40), ...(result.issues.length > 40 ? { more: result.issues.length - 40 } : {}) }
      } },
      submit: { about: '提交渲染任务。projection=panorama 出 360° 全景；region 只渲染局部用于快速试渲。', may: ['backend', 'engine', 'samples', 'width', 'height', 'denoise', 'camera', 'rebuild', 'confirmCloud', 'projection', 'region', 'baseJob'], run: async ({ confirmCloud, rebuild = true, ...params }) => {
        store.writable()
        if (params.backend && params.backend !== 'local-metal' && !confirmCloud) throw Error('云端渲染会上传场景，并可能产生费用。请先征得用户同意，再以 confirmCloud=true 提交。')
        if (params.camera) find((await store.view()).design.project.cameras, params.camera, '机位')
        return { job: publicJob(await store.renders.submitJob({ ...params, autoBuild: rebuild })) }
      } },
      jobs: { about: '查询任务，可等待指定任务结束。', may: ['job', 'waitSeconds'], run: async ({ job, waitSeconds = 0 }) => {
        if (store.example) return { jobs: [] }
        if (!job) return { jobs: (await store.renders.listJobs()).slice(0, 20).map(publicJob) }
        const deadline = Date.now() + waitSeconds * 1000
        for (;;) {
          const row = find(await store.renders.listJobs(), job, '渲染任务')
          if (!['queued', 'running'].includes(row.status) || Date.now() >= deadline) return { job: publicJob(row) }
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      } },
      cancel: { about: '取消由本 Server 提交的任务。', need: ['job'], run: async ({ job }) => {
        store.writable()
        const result = await store.renders.cancelJob(job)
        if (!result.ok) throw Error(result.reason)
        return result
      } }
    }
  })

  define('rc_manage_snapshots', {
    title: '方案库与回滚', annotations: writeHint,
    description: '管理 private/projects/ 方案库，并从历史备份恢复。每次写入自动备份，轮转保留 20 份。本会话首次写入前另存一份 session- 备份。恢复或载入会替换整个项目（含 A/B 两案），当前版本先行备份。',
    shape: { file: text(160, '备份文件名').optional(), slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/).describe('方案标识').optional(), title: text(80, '方案标题').optional(), overwrite: flag('允许覆盖同名方案').optional(), confirm: flag('确认永久删除，须先征得用户同意').optional(), replaceBaseline: flag('覆盖已有原始结构基准，须先征得用户同意').optional() },
    actions: {
      list: { about: '列出方案库与历史备份。', run: async () => store.example ? { projects: [], backups: [], note: '只读示例没有方案库。' } : { projects: await listProjects({ root: store.root }), backups: await listBackups({ root: store.root }), sessionBackup: store.sessionBackup } },
      save_as: { about: '把当前项目另存到方案库。', need: ['title'], may: ['slug', 'overwrite'], run: async args => {
        store.writable()
        return store.exclusive(async () => saveProjectAs((await store.view()).full, { root: store.root, title: args.title, slug: args.slug, overwrite: args.overwrite === true }))
      } },
      baseline_status: { about: '查询原始结构基准（拆改图对比用）是否已锁定。', run: async () => {
        const b = store.example ? null : await loadBaseline({ root: store.root })
        return b ? { exists: true, title: b.title, rooms: b.rooms.length } : { exists: false, note: '尚未锁定。用 lock_baseline 锁定当前户型。' }
      } },
      lock_baseline: { about: '把当前启用方案锁定为原始结构基准，供 rc_export_cad 的 demolition 拆改图对比。已有基准时需 replaceBaseline=true，须先征得用户同意。', may: ['replaceBaseline'], run: async args => {
        store.writable()
        return store.exclusive(async () => {
          const old = await loadBaseline({ root: store.root })
          if (old && args.replaceBaseline !== true) throw Error('已有原始结构基准（' + old.rooms.length + ' 个房间）。覆盖前请征得用户同意，并传 replaceBaseline=true。')
          const valid = validateProject((await store.view()).project)
          const dir = path.join(store.root, 'private'), temp = path.join(dir, '.baseline-' + randomUUID() + '.json')
          await mkdir(dir, { recursive: true })
          await writeFile(temp, JSON.stringify(valid, null, 2) + '\n')
          await rename(temp, path.join(dir, 'baseline.json'))
          return { saved: true, rooms: valid.rooms.length, replaced: Boolean(old) }
        })
      } },
      load: { about: '载入方案替换当前项目。', need: ['slug'], run: ({ slug }) => store.replace(o => switchProject(slug, o)).then(r => ({ saved: true, loaded: slug, title: r.project.title, revision: r.revision })) },
      undo: { about: '恢复到最近一次写入之前。再次执行等于重做。', run: () => store.replace(async o => {
        const latest = (await listBackups({ root: store.root })).find(b => b.file.startsWith('project-'))
        if (!latest) throw Error('暂无历史备份。')
        const r = await restoreBackup(latest.file, o)
        return { saved: true, restored: latest.file, title: r.project.title, revision: r.revision }
      }) },
      restore: { about: '恢复指定备份。', need: ['file'], run: ({ file }) => store.replace(o => restoreBackup(file, o)).then(r => ({ saved: true, restored: file, title: r.project.title, revision: r.revision })) },
      delete: { about: '永久删除方案库中的方案，需 confirm=true。', need: ['slug'], may: ['confirm'], run: async ({ slug, confirm }) => {
        store.writable()
        if (!confirm) throw Error('删除不可恢复。请先征得用户同意，再以 confirm=true 执行。')
        await deleteProject(slug, { root: store.root })
        return { deleted: slug }
      } }
    }
  })

  interactionTools(store,{define,edit,common,readOnlyHint,itemOf})
  libraryTools(store, { define, edit })
  budgetTools(store, { define, edit, common, writeExport })
  shareTools(store, { define })
  clientTools(store, { define })
  return tools
}

function publicJob({ pid, ...job }) {
  return { ...job, ...(job.outputFile ? { file: 'private/renders/' + job.outputFile } : {}) }
}
