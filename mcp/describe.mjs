import { deviceInfo } from '../src/interactions.js'
import { facadeDefaults, roofClusters } from '../src/facade.js'
import { furnishings, estimate, resolveWalls, sharedEdges } from '../src/design.js'
import { formatLevel, openingSill, partitionLength, roomArea, roomBounds, roomContour, roomElevation, roomLevel, roomWalls } from '../src/geometry.js'
import { housingReport } from '../src/review.js'
import { stairCore, stairOptions } from '../src/stair.js'
import { auditProject, serviceReport } from '../src/studio.js'

export const round = (n, digits = 3) => Number(Number(n).toFixed(digits))
const degrees = radians => round((radians || 0) * 180 / Math.PI, 1)

/** 墙段朝向。平面上方（-Z）为北，右侧（+X）为东，取墙体外法线方向。 */
export function facing(wall) {
  const [x, z] = wall.inward.map(v => -v)
  const ns = z < -.38 ? '北' : z > .38 ? '南' : '', ew = x > .38 ? '东' : x < -.38 ? '西' : ''
  return ew + ns
}

export function kelvinOf(project) {
  return project.kelvin ?? ({ warm2700: 2700, cool4000: 4000 })[project.lighting] ?? 3500
}

export function findRoom(project, key) {
  const exact = project.rooms.find(r => r.id === key)
  if (exact) return exact
  const named = project.rooms.filter(r => r.name === key)
  if (named.length === 1) return named[0]
  throw Error((named.length ? '有多个房间名为「' + key + '」，请改用 ID。' : '未找到房间「' + key + '」。') +
    '可用房间：' + project.rooms.map(r => r.id + '(' + r.name + ')').join('、'))
}

export function find(list, id, label) {
  const row = (list || []).find(x => x.id === id)
  if (row) return row
  const ids = (list || []).map(x => x.id)
  throw Error('未找到' + label + '「' + id + '」。' + (ids.length ? '现有：' + ids.slice(0, 40).join('、') + (ids.length > 40 ? ' 等' : '') : '当前列表为空。'))
}

/** 贯通楼梯与电梯的位置、款式和各段级数。 */
export function describeStair(project) {
  const core = stairCore(project)
  if (!core) return null
  const layout = project.render.layout
  return { well: layout.stairWell, facing: core.facing, upSide: core.upSide, elevatorCenter: core.center.map(v => round(v)),
    style: Object.fromEntries(Object.entries(stairOptions).map(([key, [, , initial]]) => [key, layout[key] || initial])), ledTreads: layout.ledTreads !== false,
    flights: core.flights.map(f => ({ from: f.from, to: f.to, rise: round(f.rise), risers: f.risers, riserMm: Math.round(f.riser * 1000) })) }
}

function describeFacade(project) {
  if (!project.facade) return { enabled: false, note: '未开启外立面，可用 rc_set_style_and_lighting 的 set_facade 开启' }
  return { enabled: true, ...facadeDefaults, ...project.facade, roofs: roofClusters(project).map(c => ({ level: c.level, rooms: c.rooms,
    bounds: { x: round(c.x0), z: round(c.z0), width: round(c.x1 - c.x0), depth: round(c.z1 - c.z0) }, eave: round(c.top, 2),
    ridge: round(c.top + (c.alongZ ? c.x1 - c.x0 : c.z1 - c.z0) / 2 * Math.tan(c.pitch), 2), ridgeAlong: c.alongZ ? '南北' : '东西' })) }
}

function describeOpening(o) {
  return { id: o.id, kind: o.kind, wall: o.wall, offset: round(o.offset), width: round(o.width), height: o.height, sill: openingSill(o),
    ...(o.swing ? { swing: o.swing } : {}), ...(o.glass ? { glass: o.glass } : {}), ...(o.leaf ? { leaf: o.leaf } : {}), ...(o.top ? { top: o.top } : {}), ...(o.mirror ? { mirrored: true } : {}) }
}

function counts(openings) {
  const n = kind => openings.filter(o => o.kind === kind).length
  return { doors: n('door'), windows: n('window'), archways: n('archway') }
}

export function summarize({ design, project, scheme, source, revision }, { level = null, readOnly = false } = {}) {
  const model = resolveWalls(project)
  const levels = [...new Set(project.rooms.map(roomLevel))].sort((a, b) => a - b)
  if (level != null && !levels.includes(level)) throw Error('没有楼层 ' + level + '。可用楼层：' + levels.join('、'))
  const brief = p => ({ title: p.title, rooms: p.rooms.length, lighting: p.lighting === 'night' ? 'night' : 'day', kelvin: kelvinOf(p), knownCost: estimate(p).total, unpriced: estimate(p).missing })
  return {
    title: project.title, source, readOnly, revision, scheme, units: '米；平面上北下南，X 向东，Z 向南，墙下标从 0 开始',
    lighting: { mode: project.lighting === 'night' ? 'night' : 'day', kelvin: kelvinOf(project) },
    schemes: { active: design.scheme, [design.scheme]: brief(design.project), ...(design.compared ? { [design.scheme === 'A' ? 'B' : 'A']: brief(design.other) } : { note: '尚未另存对比方案' }) },
    levels: levels.filter(l => level == null || l === level).map(l => {
      const rooms = model.rooms.filter(r => roomLevel(r) === l)
      return {
        level: l, label: formatLevel(l), area: round(rooms.reduce((n, r) => n + roomArea(r), 0), 2),
        rooms: rooms.map(r => {
          const b = roomBounds(r)
          return {
            id: r.id, name: r.name, kind: r.kind, area: round(roomArea(r), 2), height: r.height, elevation: roomElevation(r),
            bounds: { x: round(b.x), z: round(b.z), width: round(b.width), depth: round(b.depth) },
            walls: roomWalls(r).map(w => w.index + facing(w) + ' ' + round(w.length, 2) + 'm' + (r.openWalls?.includes(w.index) ? ' 已去墙' : '')),
            ...counts(r.openings), finishes: r.finishes, items: (project.items || []).filter(i => i.room === r.id).length,
            ...(r.stylePreset ? { stylePreset: r.stylePreset } : {}), ...(r.geometryLocked ? { locked: true } : {})
          }
        })
      }
    }),
    stair: describeStair(project),
    site: project.site || null,
    facade: describeFacade(project),
    partitions: (project.walls || []).filter(w => level == null || roomLevel(w) === level)
      .map(w => ({ id: w.id, name: w.name, type: w.arc ? 'arc' : 'straight', material: w.material, length: round(partitionLength(w)), level: roomLevel(w), openings: (w.openings || []).length })),
    materials: project.materials.map(m => ({ id: m.id, name: m.name, surface: m.surface, color: m.color, ...(m.unitPrice != null ? { unitPrice: m.unitPrice } : {}) })),
    counts: { items: (project.items || []).length, routes: project.routes.length, cameras: (project.cameras || []).length, links: (project.links || []).length }
  }
}

export function describeItem(item) {
  return { interaction:deviceInfo(item), id: item.id, name: item.name, position: item.position, rotationDeg: degrees(item.rotation?.[1]), size: item.size, scale: item.scale || [1, 1, 1],
    ...(item.preview ? { default: true } : {}), ...Object.fromEntries(['asset', 'cabinet', 'unitPrice', 'spec'].filter(k => item[k] !== undefined).map(k => [k, item[k]])),
    ...(item.shop ? { shop: { holes: item.shop.holes.length, source: item.shop.source } } : {}) }
}

export function describeRoom(project, key) {
  const raw = findRoom(project, key)
  const model = resolveWalls(project)
  const room = model.rooms.find(r => r.id === raw.id)
  const edges = sharedEdges(model.rooms).filter(e => e.room === room)
  const audit = auditProject(project)
  const own = list => list.filter(i => i.room === room.id).map(i => i.text)
  const b = roomBounds(room)
  return {
    experience:room.experience, id: room.id, name: room.name, kind: room.kind, level: roomLevel(room), elevation: roomElevation(room), height: room.height,
    area: round(roomArea(room), 3), shape: raw.contour ? 'contour' : 'rect', bounds: { x: b.x, z: b.z, width: round(b.width), depth: round(b.depth) }, contour: roomContour(room),
    locked: Boolean(room.geometryLocked), measurementSource: room.measurementSource || null,
    walls: roomWalls(room).map(w => ({
      index: w.index, facing: facing(w), a: w.a, b: w.b, length: round(w.length), open: Boolean(room.openWalls?.includes(w.index)),
      finish: room.wallFinishes?.[w.index] || room.finishes.wall,
      neighbors: edges.filter(e => e.w.index === w.index).map(e => ({ room: e.other.id, wall: e.v.index, from: round(e.lo), to: round(e.hi) })),
      openings: room.openings.filter(o => o.wall === w.index).map(describeOpening)
    })),
    finishes: room.finishes, ceiling: room.ceiling || null, stylePreset: room.stylePreset || null, voids: room.voids || [], drawing: room.drawing || null,
    furnitureMode: room.customFurnished || room.kind === 'empty' ? 'independent' : 'defaults',
    furniture: furnishings(project, room).map(describeItem),
    routes: project.routes.filter(r => r.room === room.id).map(({ id, name, kind, status, detail, points }) => ({ id, name, kind, status: status || 'design', detail, points })),
    services: room.services || null, serviceReport: serviceReport(room),
    housing: housingReport(room.housing), cameras: (project.cameras || []).filter(c => c.room === room.id),
    issues: { critical: own(audit.critical), info: own(audit.info) },
    note: 'mirrored 门窗来自邻室，请在邻室修改。default 家具需先拆解才能单独编辑。家具坐标相对 bounds 左上角。'
  }
}
