import {hingeAtEnd, opensOut} from './geometry.js'
import { DxfWriter,point3d,HatchBoundaryPaths,HatchPolylineBoundary,vertex,pattern } from '@tarikjabiri/dxf'
import {serviceReport} from './studio.js'
import { estimate, furnishings, resolveWalls } from './design.js'
import { slabHoles,wallPieces,contourBounds,formatLevel, roomArea, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls, pointInPolygon } from './geometry.js'
import { buildBreakerSchedule, routeOnLevel, routeSymbols, routeTerminals } from './mep.js'
import { ceilingSize } from './ceiling.js'
import { isFlat } from './models.js'
import { visualModel } from './visual.js'

const mm = v => Number((v * 1000).toFixed(1))
const round2 = v => Number(Number(v).toFixed(2))
const escXml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** 将中文等非 ASCII 字符转为 AutoCAD 通用 \\U+XXXX 编码，彻底杜绝天正/各版本 AutoCAD 乱码。 */
const encodeDxfText = s => Array.from(String(s ?? '').replace(/[\r\n]+/g, ' ')).map(ch => {
  const cp = ch.codePointAt(0)
  return cp > 127 && cp <= 0xffff ? '\\U+' + cp.toString(16).toUpperCase().padStart(4, '0') : ch
}).join('')

const SHEET_LABELS = {
  all: '全套专业施工图合集（建施+布置+吊顶+灯控+水电排水+立面）',
  demolition: '00 墙体拆改图（红虚线拆除 / 黄双线新砌）',
  arch: '01 建筑平面尺寸与墙体定位图',
  furn: '02 平面家具布置图',
  ceiling: '03 天花吊顶布置图（含灯槽与风口）',
  switch: '04 开关与灯具点位图',
  mep: '05 给排水与强弱电综合水电施工图（排水待核实）',
  elevation: '06 室内主要墙面展开立面图',
  combined: '建筑+家具+水电排水综合总图'
}

const MEP_META = {
  water: { layer: 'M-WATER', label: '给排水(蓝)', aci: 5, ltype: 'DASHED', colorLight: '#1565c0', colorBlue: '#60b5ff' },
  power: { layer: 'E-POWER', label: '强电(橙)', aci: 30, ltype: 'CONTINUOUS', colorLight: '#d85b0a', colorBlue: '#ff9d4d' },
  light: { layer: 'E-LIGHT', label: '照明与开关(黄)', aci: 2, ltype: 'DASHED', colorLight: '#c48a00', colorBlue: '#ffd95a' },
  network: { layer: 'E-NET', label: '弱电(绿)', aci: 3, ltype: 'CONTINUOUS', colorLight: '#1c8a4e', colorBlue: '#6ce5a3' }
}

const DXF_LAYERS = [
  ['A-VOID',1,'CONTINUOUS'],['M-HVAC',4,'CONTINUOUS'],
  ['A-HATCH', 8, 'CONTINUOUS'],
  ['A-WALL', 7, 'CONTINUOUS'],
  ['A-WALL-IN', 8, 'CONTINUOUS'],
  ['A-DEMO', 1, 'DASHED'],
  ['A-NEW-WALL', 2, 'CONTINUOUS'],
  ['A-DOOR', 3, 'CONTINUOUS'],
  ['A-WIND', 4, 'CONTINUOUS'],
  ['A-FURN', 8, 'CONTINUOUS'],
  ['A-CEIL', 6, 'CONTINUOUS'],
  ['A-CEIL-COVE', 4, 'DASHED'],
  ['A-ELEV', 7, 'CONTINUOUS'],
  ['A-GRID', 8, 'CENTER'],
  ['A-DIMS', 2, 'CONTINUOUS'],
  ['A-ANNO-TEXT', 7, 'CONTINUOUS'],
  ['M-WATER', 5, 'DASHED'],
  ['M-DRAIN', 6, 'DASHED'],
  ['E-POWER', 30, 'CONTINUOUS'],
  ['E-LIGHT', 2, 'DASHED'],
  ['E-SW-LINK', 1, 'DASHED'],
  ['E-NET', 3, 'CONTINUOUS'],
  ['A-TITLE', 7, 'CONTINUOUS']
]

function clusterCoords(vals, eps = 0.06) {
  const sorted = [...vals].sort((a, b) => a - b)
  const out = []
  for (const v of sorted) {
    if (!out.length || v - out[out.length - 1] > eps) out.push(v)
    else if (v === sorted.at(-1)) out[out.length - 1] = v
  }
  return out
}

function axisLetter(idx) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  return idx < letters.length ? letters[idx] : 'A' + (idx + 1)
}

function getEffectiveRoutes(project) {
  if (Array.isArray(project?.routes) && project.routes.length > 0) return project.routes
  return []
}

/** 汇总全屋施工明细表（房间面积、门窗表、水电回路表），供 DXF/SVG 图表与前端预览共用。 */
export function collectCadSchedules(project, { level = null } = {}) {
  project = resolveWalls(project)
  const allRooms = project?.rooms || []
  const rooms = level == null ? allRooms : allRooms.filter(r => roomLevel(r) === level)
  const routes = getEffectiveRoutes(project)

  const roomRows = rooms.map((r, i) => {
    const b = roomBounds(r)
    const lv = roomLevel(r)
    const elev = roomElevation(r)
    return {
      index: i + 1,
      id: r.id,
      level: lv,
      levelLabel: formatLevel(lv),
      name: r.name,
      widthMm: Math.round(b.width * 1000),
      depthMm: Math.round(b.depth * 1000),
      heightMm: Math.round(r.height * 1000),
      elevStr: (elev >= 0 ? '+' : '') + elev.toFixed(3),
      area: round2(roomArea(r))
    }
  })

  const openingMap = new Map()
  for (const r of rooms) {
    for (const o of r.openings || []) {
      if (o.mirror || r.openWalls?.includes(o.wall)) continue
      const codePrefix = o.kind === 'door' ? 'M' : o.kind === 'window' ? 'C' : 'DK'
      const wMm = Math.round(o.width * 1000)
      const hMm = Math.round(o.height * 1000)
      const sillMm = Math.round((o.sill || 0) * 1000)
      const key = `${codePrefix}-${wMm}x${hMm}-${sillMm}`
      if (!openingMap.has(key)) {
        openingMap.set(key, {
          kind: o.kind,
          kindLabel: o.kind === 'door' ? '室内/入户门' : o.kind === 'window' ? '建筑外窗' : '敞开门洞',
          code: `${codePrefix}${String(wMm).slice(0, 2)}${String(hMm).slice(0, 2)}`,
          widthMm: wMm,
          heightMm: hMm,
          sillMm,
          count: 0,
          rooms: new Set()
        })
      }
      const entry = openingMap.get(key)
      entry.count++
      entry.rooms.add(r.name)
    }
  }
  const openingRows = [...openingMap.values()].map(o => ({ ...o, rooms: [...o.rooms].join('、') }))

  const mepRows = routes
    .filter(rt => level == null || routeOnLevel(project, rt, level))
    .map((rt, idx) => {
      const pts = rt.points || []
      let len = 0
      for (let i = 0; i < pts.length - 1; i++) {
        len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2])
      }
      return {
        index: idx + 1,
        id: rt.id,
        kind: rt.kind,
        kindLabel: MEP_META[rt.kind]?.label || rt.kind,
        name: (rt.status === 'verified' ? '已核 ' : rt.status === 'proposed' ? '建议 ' : '待核 ') + rt.name,
        lengthM: round2(len),
        pointCount: pts.length,
        detail: rt.detail || ''
      }
    })

  const totalArea = round2(roomRows.reduce((s, r) => s + r.area, 0))
  const breakerSchedule = buildBreakerSchedule({ ...project, routes: routes.filter(rt => mepRows.some(row => row.id === rt.id)) })
  return { rooms: roomRows, openings: openingRows, mep: mepRows, breakerSchedule, totalArea }
}

/** 辅助：在两点之间画一条优雅的圆弧虚线（用于开关-灯具控制连线），兼容 DXF ARC 与 SVG Path。 */
function makeControlArc(layer, x1, y1, x2, y2, bulge = 0.24) {
  const dx = x2 - x1, dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (dist < 80) return null
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2
  const nx = -dy / dist, ny = dx / dist
  const sag = dist * bulge
  const r = (dist * dist) / (8 * sag) + sag / 2
  const h = r - sag
  const cx = mx - nx * h
  const cy = my - ny * h
  const norm = a => ((a % 360) + 360) % 360
  const a1 = norm(Math.atan2(y1 - cy, x1 - cx) * 180 / Math.PI)
  const a2 = norm(Math.atan2(y2 - cy, x2 - cx) * 180 / Math.PI)
  const diff = norm(a2 - a1)
  return diff <= 180
    ? { layer, cx, cy, r, a1, a2, dash: true }
    : { layer, cx, cy, r, a1: a2, a2: a1, dash: true }
}

/** 估算文字宽度：汉字按一个字高，其余按 0.56。 */
const textWidth = (text, h) => [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : .56), 0) * h
/** 放不下时缩小字高。 */
const fitText = (text, h, width) => Math.min(h, Math.floor(h * width / textWidth(text, h) * 10) / 10)
const textBox = t => { const w = textWidth(t.text, t.h * 1.05), h = t.h * 1.25; return [t.align === 'center' ? t.x - w / 2 : t.x, t.y - h / 2, w, h] }
const boxesHit = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]

/** 点位旁写编号，挑不压字的位置，挪远时补一条引线。kept 为已占用的矩形。 */
function labelPoints(marks, kept, { texts, addLine }, [left, right]) {
  for (const m of marks) kept.push([m.x - m.r, m.y - m.r, m.r * 2, m.r * 2])
  for (const m of [...marks].sort((a, b) => b.y - a.y || a.x - b.x)) {
    let best
    for (const dy of [0, 130, -130, 260, -260, 390, -390, 520, -520]) for (const side of [1, -1]) {
      const w = textWidth(m.text, m.h * 1.05), t = { layer: m.layer, h: m.h, text: m.text, align: 'left', x: m.x + (side > 0 ? m.r + 28 : -m.r - 28 - w), y: m.y + dy }
      const cost = Math.abs(dy) + (side < 0 ? 20 : 0) + (t.x < left || t.x + w > right ? 900 : 0) + kept.filter(k => boxesHit(k, textBox(t))).length * 2000
      if (!best || cost < best.cost) best = { cost, t, dy, end: side > 0 ? t.x : t.x + w }
    }
    texts.push(best.t)
    kept.push(textBox(best.t))
    if (best.dy) addLine(m.layer, m.x, m.y, best.end, best.t.y)
  }
}

/** 房间里实墙或被隔墙封住的墙。 */
const solidWalls = room => roomWalls(room).filter(w => !room.openWalls?.includes(w.index) || w.index in (room._backedWalls || {}))
const wallDistance = (w, x, z) => (x - w.a[0]) * w.inward[0] + (z - w.a[1]) * w.inward[1]

/** 一间房的灯位：照明回路上的灯、家具里的灯具，以及三维画面的默认筒灯。回路已有顶棚灯位时不再画默认筒灯。 */
function roomLamps(project, room, data, terminals) {
  if (['courtyard', 'terrace'].includes(room.kind)) return { lamps: terminals.filter(t => t.room === room.id && t.role === 'lamp'), downs: [] }
  const b = roomBounds(room), lamps = terminals.filter(t => t.room === room.id && t.role === 'lamp')
  const half = (project.wallThicknessMm || 180) / 2000
  const downs = lamps.some(t => t.height > room.height - .5) ? [] : (data._lights || []).filter(l => l.kind === 'down').map(l => ({ x: b.x + l.at[0], z: b.z + l.at[2] }))
    .filter(q => !room.ceiling || solidWalls(data).every(w => wallDistance(w, q.x, q.z) > ceilingSize(room, half).width + half + .06))
    .filter(q => !(data._ceilingHoles || []).some(h => q.x > h.x - .1 && q.x < h.x + h.width + .1 && q.z > h.z - .1 && q.z < h.z + h.depth + .1))
  const items = furnishings(project, room).filter(i => /吊灯|吸顶灯|顶灯|壁灯/.test(i.name)).map(i => ({ x: b.x + i.position[0], z: b.z + i.position[2] }))
  return { lamps: [...lamps, ...items.filter(q => !lamps.some(t => Math.hypot(t.x - q.x, t.z - q.z) < .8))], downs }
}

/** 三角面的外轮廓：只出现一次的边。level 给定时只取该高度的面。 */
function outlineEdges(positions, level = null) {
  const edges = new Map(), key = v => v.map(n => Math.round(n * 500)).join()
  for (let i = 0; i < positions.length; i += 9) {
    const tri = [0, 3, 6].map(k => positions.slice(i + k, i + k + 3))
    if (level != null && tri.some(v => Math.abs(v[1] - level) > .002)) continue
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3], id = [key(a), key(b)].sort().join('|')
      edges.set(id, edges.has(id) ? null : [a, b])
    }
  }
  return [...edges.values()].filter(Boolean)
}

/** 构造单张图纸所需的建筑、门窗、轴网、尺寸、家具、天花吊顶、开关灯控与水电图元（坐标单位：毫米）。 */
function buildSheetPrimitives(project, floorRooms, allRoutes, sheetKind, options = {}) {
  if (sheetKind === 'demolition') return buildDemolitionSheet(project, floorRooms, options)
  const lv = roomLevel(floorRooms[0])
  const wallT = Math.max(80, Math.min(360, Number(project.wallThicknessMm ?? options.wallThicknessMm ?? 180)))
  const showArch = true
  const showDims = sheetKind === 'arch' || sheetKind === 'combined' || sheetKind === 'ceiling'
  const showFurn = sheetKind === 'furn' || sheetKind === 'combined'
  const showCeiling = sheetKind === 'ceiling'
  const showSwitch = sheetKind === 'switch'
  const showMep = sheetKind === 'mep' || sheetKind === 'combined'

  const boxes = floorRooms.map(roomBounds)
  for(const w of project.walls||[]) if(roomLevel(w)===lv) boxes.push(contourBounds(wallPieces(w).flatMap(q=>[q.a,q.b])))
  const minX = Math.min(...boxes.map(b => b.x))
  const maxX = Math.max(...boxes.map(b => b.maxX))
  const minZ = Math.min(...boxes.map(b => b.z))
  const maxZ = Math.max(...boxes.map(b => b.maxZ))

  // 将 Villa Canvas 世界坐标 (wx, wz) 转换为标准 CAD 局部坐标（毫米，原点在楼层西南角，+X向东，+Y向北）
  const toCad = (wx, wz) => [mm(wx - minX), mm(maxZ - wz)]
  const modelW = mm(maxX - minX)
  const modelH = mm(maxZ - minZ)

  const hatches=[]
  const lines = []    // { layer, x1, y1, x2, y2, dash? }
  const arcs = []     // { layer, cx, cy, r, a1, a2 } (degrees, CCW in CAD)
  const circles = []  // { layer, cx, cy, r, fill? }
  const texts = []    // { layer, x, y, h, text, rot?, align? }

  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash)
    addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash)
    addLine(layer, x, y + h, x, y, dash)
  }

  // 1. 建筑轴网（①②③... / A B C...）
  const rawX = []
  const rawZ = []
  for (const r of floorRooms) {
    for (const [px, pz] of roomContour(r)) {
      rawX.push(px)
      rawZ.push(pz)
    }
  }
  const xAxes = clusterCoords(rawX, 0.08)
  const zAxes = clusterCoords(rawZ, 0.08) // minZ (北) -> maxZ (南)
  const gridExt = 1550
  const bubbleR = 260

  if (showDims) {
    xAxes.forEach((ax, i) => {
      const cx = mm(ax - minX)
      addLine('A-GRID', cx, -gridExt + bubbleR, cx, modelH + gridExt - bubbleR, true)
      for (const cy of [-gridExt, modelH + gridExt]) {
        circles.push({ layer: 'A-GRID', cx, cy, r: bubbleR })
        texts.push({ layer: 'A-GRID', x: cx, y: cy, h: 200, text: String(i + 1), align: 'center' })
      }
    })
    // Z 轴从南向北标 A, B, C...（符合国标建筑制图习惯）
    const zSouthToNorth = [...zAxes].reverse()
    zSouthToNorth.forEach((az, i) => {
      const cy = mm(maxZ - az)
      addLine('A-GRID', -gridExt + bubbleR, cy, modelW + gridExt - bubbleR, cy, true)
      for (const cx of [-gridExt, modelW + gridExt]) {
        circles.push({ layer: 'A-GRID', cx, cy, r: bubbleR })
        texts.push({ layer: 'A-GRID', x: cx, y: cy, h: 200, text: axisLetter(i), align: 'center' })
      }
    })

    // 外部两道标准尺寸链（第一道：轴间尺寸；第二道：总宽/总深）
    const drawDimH = (x1, x2, y, label) => {
      if (Math.abs(x2 - x1) < 120) return
      addLine('A-DIMS', x1, y, x2, y)
      for (const x of [x1, x2]) {
        addLine('A-DIMS', x, y - 160, x, y + 160)
        addLine('A-DIMS', x - 85, y - 85, x + 85, y + 85)
      }
      texts.push({ layer: 'A-DIMS', dim:[x1,y<0?0:modelH,x2,y<0?0:modelH,0,y<0?y:y-modelH], x: (x1 + x2) / 2, y: y + 130, h: 170, text: label, align: 'center' })
    }
    const drawDimV = (y1, y2, x, label) => {
      if (Math.abs(y2 - y1) < 120) return
      addLine('A-DIMS', x, y1, x, y2)
      for (const y of [y1, y2]) {
        addLine('A-DIMS', x - 160, y, x + 160, y)
        addLine('A-DIMS', x - 85, y - 85, x + 85, y + 85)
      }
      texts.push({ layer: 'A-DIMS', dim:[x<0?0:modelW,y1,x<0?0:modelW,y2,x<0?x:x-modelW,0], x: x - 150, y: (y1 + y2) / 2, h: 170, text: label, rot: 90, align: 'center' })
    }
    for (let i = 0; i < xAxes.length - 1; i++) {
      const x1 = mm(xAxes[i] - minX), x2 = mm(xAxes[i + 1] - minX)
      drawDimH(x1, x2, -620, String(Math.round(x2 - x1)))
      drawDimH(x1, x2, modelH + 620, String(Math.round(x2 - x1)))
    }
    drawDimH(0, modelW, -1060, `总宽 ${Math.round(modelW)}`)
    drawDimH(0, modelW, modelH + 1060, `总宽 ${Math.round(modelW)}`)

    for (let i = 0; i < zSouthToNorth.length - 1; i++) {
      const y1 = mm(maxZ - zSouthToNorth[i]), y2 = mm(maxZ - zSouthToNorth[i + 1])
      drawDimV(y1, y2, -620, String(Math.round(y2 - y1)))
      drawDimV(y1, y2, modelW + 620, String(Math.round(y2 - y1)))
    }
    drawDimV(0, modelH, -1060, `总深 ${Math.round(modelH)}`)
    drawDimV(0, modelH, modelW + 1060, `总深 ${Math.round(modelH)}`)
  }

  // 2. 双线建筑墙体 + 门窗开口符号 + 房间标注
  if (showArch) {
    for (const room of floorRooms) {
      const walls = roomWalls(room)
      const openingsByWall = new Map()
      for (const o of room.openings || []) {
        const sameWall = openingsByWall.get(o.wall) || []
        openingsByWall.set(o.wall, [...sameWall, o].sort((a, b) => a.offset - b.offset))
      }

      const openWallSet = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
      for (const wall of walls) {
        const [ux, uz] = wall.dir
        const [nx, nz] = wall.inward
        // CAD 单位向量
        const cux = ux, cuy = -uz
        const cnx = nx, cny = -nz
        const [ax, ay] = toCad(wall.a[0], wall.a[1])
        const lenMm = mm(wall.length)
        const halfT = wallT * 0.5
        if (openWallSet.has(wall.index)) {
          // 去掉的敞开墙边：仅画虚线分区界线，不画实体墙
          addLine('A-WALL-IN', ax, ay, ax + cux * lenMm, ay + cuy * lenMm)
          continue
        }

        const drawWallSeg = (u0, u1) => {
          if (u1 - u0 < 10) return
          const sx = ax + cux * u0, sy = ay + cuy * u0
          const ex = ax + cux * u1, ey = ay + cuy * u1
          hatches.push([[sx,sy],[ex,ey],[ex+cnx*halfT,ey+cny*halfT],[sx+cnx*halfT,sy+cny*halfT]])
          addLine('A-WALL', sx, sy, ex, ey)
          addLine('A-WALL-IN', sx + cnx * halfT, sy + cny * halfT, ex + cnx * halfT, ey + cny * halfT)
          addLine('A-WALL', sx, sy, sx + cnx * halfT, sy + cny * halfT)
          addLine('A-WALL', ex, ey, ex + cnx * halfT, ey + cny * halfT)
        }

        let cursor = 0
        for (const o of openingsByWall.get(wall.index) || []) {
          const o0 = mm(o.offset)
          const o1 = mm(o.offset + o.width)
          drawWallSeg(cursor, o0)
          if (o.mirror) { cursor = o1; continue }
          const p1x = ax + cux * o0, p1y = ay + cuy * o0
          const p2x = ax + cux * o1, p2y = ay + cuy * o1
          const ow = o1 - o0

          if (o.kind === 'window') {
            addLine('A-WIND', p1x, p1y, p2x, p2y)
            addLine('A-WIND', p1x + cnx * halfT, p1y + cny * halfT, p2x + cnx * halfT, p2y + cny * halfT)
            addLine('A-WIND', p1x + cnx * halfT * 0.5, p1y + cny * halfT * 0.5, p2x + cnx * halfT * 0.5, p2y + cny * halfT * 0.5)
          } else if (o.kind === 'door') {
            const sign = opensOut(o) ? -1 : 1
            const [hx,hy,tx,ty] = hingeAtEnd(o) ? [p2x,p2y,p1x,p1y] : [p1x,p1y,p2x,p2y]
            const lx = hx + cnx * sign * ow
            const ly = hy + cny * sign * ow
            if (o.swing === 'none') addLine('A-DOOR', hx, hy, tx, ty)
            else addLine('A-DOOR', hx, hy, lx, ly)
            if (o.swing !== 'none') {
              let aWall = Math.atan2(ty - hy, tx - hx) * 180 / Math.PI
              let aLeaf = Math.atan2(ly - hy, lx - hx) * 180 / Math.PI
              const norm = a => ((a % 360) + 360) % 360
              aWall = norm(aWall)
              aLeaf = norm(aLeaf)
              const diff = norm(aLeaf - aWall)
              if (diff <= 180) arcs.push({ layer: 'A-DOOR', cx: hx, cy: hy, r: ow, a1: aWall, a2: aLeaf })
              else arcs.push({ layer: 'A-DOOR', cx: hx, cy: hy, r: ow, a1: aLeaf, a2: aWall })
            }
          } else {
            addLine('A-DOOR', p1x, p1y, p2x, p2y, true)
          }
          cursor = o1
        }
        drawWallSeg(cursor, lenMm)

        // 单段墙体内部毫米标注
        if (showDims && lenMm >= 900) {
          const mx = ax + cux * (lenMm * 0.5) + cnx * 240
          const my = ay + cuy * (lenMm * 0.5) + cny * 240
          let rot = Math.atan2(cuy, cux) * 180 / Math.PI
          if (rot > 90) rot -= 180
          if (rot < -90) rot += 180
          texts.push({ layer: 'A-DIMS', dim:[ax,ay,ax+cux*lenMm,ay+cuy*lenMm,cnx*160,cny*160], x: mx, y: my, h: 130, text: String(Math.round(lenMm)), rot, align: 'center' })
        }
      }

      // 房间名称 + 面积 + 层高/标高注释
      const [rcx, rcz] = roomCentroid(room)
      const [tx, ty] = toCad(rcx, rcz)
      for (const hole of slabHoles(room)) {
        const [a,b,c,d]=hole.map(q=>toCad(...q))
        addRect('A-VOID',a[0],c[1],c[0]-a[0],a[1]-c[1])
        addLine('A-VOID',...a,...c,true)
        addLine('A-VOID',...b,...d,true)
        texts.push({layer:'A-VOID',x:(a[0]+c[0])/2,y:(a[1]+c[1])/2,h:120,text:'挑空 VOID',align:'center'})
      }
      const bounds=roomBounds(room)
      const {air,drain}=room.services||{}
      function mark(layer,x,z,text) {
        const [u,v]=toCad(bounds.x+x/1000,bounds.z+z/1000)
        addRect(layer,u-75,v-75,150,150)
        texts.push({layer,x:u+105,y:v,h:100,text})
      }
      if(air && (showCeiling || showMep)) {
        mark('M-HVAC',air.x,air.z,'内机 H'+air.unit+' 下返 '+air.drop)
        mark('M-HVAC',air.vx,air.vz,'风口箱 H'+air.vent)
      }
      if(drain && showMep) mark('M-DRAIN',drain.x,drain.z,'地漏 '+drain.grate+' 设计坡度 '+drain.slope+'% 沉箱 '+drain.recess)
      const elev = roomElevation(room)
      const area = roomArea(room).toFixed(2)
      const elevTag = (elev >= 0 ? '+' : '') + elev.toFixed(2)
      texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty + 140, h: 210, text: room.name, align: 'center' })
      texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty - 110, h: 145, text: `${area}m²  H=${Math.round(room.height * 1000)}  标高${elevTag}`, align: 'center' })
    }
    // 用户自定义室内隔墙（project.walls，含门窗开口）同步绘制到 CAD A-WALL / A-DOOR / A-WIND 图层
    for (const cw of (project.walls || []).filter(w => (Number.isInteger(w.level) ? w.level : 1) === lv)) {
      if (cw.arc) {
        const {center,radius,start,sweep}=cw.arc
        const [cx,cy]=toCad(...center)
        const layer=cw.material==='glass'?'A-WIND':'A-WALL'
        for (const sign of [-1,1]) arcs.push({cx,cy,layer,r:mm(radius+sign*(cw.thickness||.12)/2),
          a1:-start-Math.max(0,sweep),a2:-start-Math.min(0,sweep),solid:true})
        continue
      }
      const [ax, ay] = toCad(cw.a[0], cw.a[1])
      const [bx, by] = toCad(cw.b[0], cw.b[1])
      const dx = bx - ax, dy = by - ay
      const lenMm = Math.hypot(dx, dy)
      if (lenMm < 50) continue
      const ux = dx / lenMm, uy = dy / lenMm
      const nx = -uy, ny = ux
      const halfT = mm(cw.thickness || 0.12) * 0.5
      const lay = cw.material === 'glass' ? 'A-WIND' : 'A-WALL'
      const drawWallSeg = (u0, u1) => {
        if (u1 - u0 < 10) return
        const p0x = ax + ux * u0, p0y = ay + uy * u0
        const p1x = ax + ux * u1, p1y = ay + uy * u1
        if (cw.material!=='glass') hatches.push([[p0x+nx*halfT,p0y+ny*halfT],[p1x+nx*halfT,p1y+ny*halfT],[p1x-nx*halfT,p1y-ny*halfT],[p0x-nx*halfT,p0y-ny*halfT]])
        addLine(lay, p0x + nx * halfT, p0y + ny * halfT, p1x + nx * halfT, p1y + ny * halfT)
        addLine(lay, p0x - nx * halfT, p0y - ny * halfT, p1x - nx * halfT, p1y - ny * halfT)
        addLine(lay, p0x + nx * halfT, p0y + ny * halfT, p0x - nx * halfT, p0y - ny * halfT)
        addLine(lay, p1x + nx * halfT, p1y + ny * halfT, p1x - nx * halfT, p1y - ny * halfT)
      }
      const ops = [...(cw.openings || [])].sort((a, b) => a.offset - b.offset)
      let cur = 0
      for (const o of ops) {
        const s = Math.max(cur, Math.min(lenMm, mm(o.offset)))
        const e = Math.max(s, Math.min(lenMm, mm(o.offset + o.width)))
        drawWallSeg(cur, s)
        const sx = ax + ux * s, sy = ay + uy * s
        const ex = ax + ux * e, ey = ay + uy * e
        if (o.kind === 'window') {
          addLine('A-WIND', sx + nx * halfT, sy + ny * halfT, ex + nx * halfT, ey + ny * halfT)
          addLine('A-WIND', sx - nx * halfT, sy - ny * halfT, ex - nx * halfT, ey - ny * halfT)
          addLine('A-WIND', sx, sy, ex, ey)
        } else if (o.kind === 'door') {
          const wMm = e - s
          const sign = opensOut(o) ? -1 : 1
          const [hx,hy,tx,ty] = hingeAtEnd(o) ? [ex,ey,sx,sy] : [sx,sy,ex,ey]
          if (o.swing === 'none') addLine('A-DOOR', hx, hy, tx, ty)
          else addLine('A-DOOR', hx, hy, hx + nx * sign * wMm, hy + ny * sign * wMm)
          if (o.swing !== 'none') {
            const a0 = Math.atan2(ty - hy, tx - hx) * 180 / Math.PI
            const a1 = Math.atan2(ny * sign, nx * sign) * 180 / Math.PI
            const diff = ((a1 - a0 + 540) % 360) - 180
            arcs.push({ layer: 'A-DOOR', cx: hx, cy: hy, r: wMm, a1: diff >= 0 ? a0 : a1, a2: diff >= 0 ? a1 : a0 })
          }
        }
        cur = e
      }
      drawWallSeg(cur, lenMm)
      if (showDims && lenMm >= 400) {
        let rot = Math.atan2(uy, ux) * 180 / Math.PI
        if (rot > 90) rot -= 180
        if (rot < -90) rot += 180
        texts.push({ layer: 'A-DIMS', dim:[ax,ay,bx,by,nx*halfT,ny*halfT], x: (ax + bx) * 0.5 + nx * (halfT + 180), y: (ay + by) * 0.5 + ny * (halfT + 180), h: 120, text: String(Math.round(lenMm)), rot, align: 'center' })
      }
    }
  }

  // 3. 平面家具布置图元
  if (showFurn) {
    for (const room of floorRooms) {
      const b = roomBounds(room)
      const items = furnishings(project, room)
      for (const item of items) {
        const [sw, , sd] = item.size || [0.9, 0.8, 0.9]
        const [sx, , sz] = item.scale || [1, 1, 1]
        const fw = mm(sw * sx), fd = mm(sd * sz)
        const [cx, cy] = toCad(b.x + item.position[0], b.z + item.position[2])
        const ry = item.rotation?.[1] || 0
        // Three.js +Y 旋转在 CAD (+X东, +Y北) 中对应逆时针旋转 +ry
        const cos = Math.cos(ry), sin = Math.sin(ry)
        const rotPt = (lx, ly) => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]
        const corners = [
          rotPt(-fw / 2, -fd / 2),
          rotPt(fw / 2, -fd / 2),
          rotPt(fw / 2, fd / 2),
          rotPt(-fw / 2, fd / 2)
        ]
        for (let i = 0; i < 4; i++) {
          const p = corners[i], q = corners[(i + 1) % 4]
          addLine('A-FURN', p[0], p[1], q[0], q[1])
        }
        // 正面指示线（Three.js +Z 对应 CAD -Y）
        const f1 = rotPt(-fw * 0.35, -fd * 0.5 + Math.min(90, fd * 0.16))
        const f2 = rotPt(fw * 0.35, -fd * 0.5 + Math.min(90, fd * 0.16))
        addLine('A-FURN', f1[0], f1[1], f2[0], f2[1])
        const shortLbl = item.name.length > 8 ? item.name.slice(0, 7) + '…' : item.name
        texts.push({ layer: 'A-FURN', x: cx, y: cy, h: Math.min(130, Math.max(85, Math.min(fw, fd) * 0.22)), text: shortLbl, align: 'center' })
      }
    }
  }

  // 3.5 天花吊顶与开关图：边吊、灯槽、风口、灯位和开关都取自设计模型与照明回路，没有数据就不画
  const switches = []
  let defaultDowns = 0
  if (showCeiling || showSwitch) {
    const { model, terminals } = options.source
    const lampSymbol = (x, z) => {
      const [cx, cy] = toCad(x, z)
      circles.push({ layer: 'E-LIGHT', cx, cy, r: 110 })
      addLine('E-LIGHT', cx - 78, cy - 78, cx + 78, cy + 78)
      addLine('E-LIGHT', cx - 78, cy + 78, cx + 78, cy - 78)
    }
    for (const room of floorRooms) {
      const data = model.rooms.find(r => r.id === room.id), b = roomBounds(room)
      const { lamps, downs } = roomLamps(project, room, data, terminals)
      defaultDowns += downs.length
      for (const q of lamps) lampSymbol(q.x, q.z)
      for (const q of downs) {
        const [cx, cy] = toCad(q.x, q.z)
        circles.push({ layer: 'E-LIGHT', cx, cy, r: 60 }, { layer: 'E-LIGHT', cx, cy, r: 20, fill: true })
      }
      if (!showCeiling) continue
      if (data._ceiling?.length) {
        const { width, drop } = ceilingSize(room, (project.wallThicknessMm || 180) / 2000), bottom = roomElevation(room) + room.height - drop
        for (const part of data._ceiling) {
          if (!['plaster', 'led'].includes(part.material)) continue
          for (const edge of outlineEdges(part.positions, part.material === 'plaster' ? bottom : null)) {
            const [p, q] = edge.map(v => toCad(v[0], v[2]))
            addLine(part.material === 'led' ? 'A-CEIL-COVE' : 'A-CEIL', ...p, ...q, part.material === 'led')
          }
        }
        const [cx, cy] = toCad(...roomCentroid(room))
        texts.push({ layer: 'A-CEIL', x: cx, y: cy - 420, h: 105, text: `边吊宽 ${Math.round(width * 1000)} 下挂 ${Math.round(drop * 1000)} 底 H${Math.round((room.height - drop) * 1000)}`, align: 'center' })
      }
      for (const item of furnishings(project, room)) {
        if (!/风口|排风/.test(item.name)) continue
        const turned = Math.abs(Math.sin(item.rotation?.[1] || 0)) > .7, [sx, , sz] = item.scale || [1, 1, 1]
        const w = turned ? item.size[2] * sz : item.size[0] * sx, d = turned ? item.size[0] * sx : item.size[2] * sz
        const [x, y] = toCad(b.x + item.position[0] - w / 2, b.z + item.position[2] + d / 2)
        addRect('A-CEIL', x, y, mm(w), mm(d))
        const label = /新风/.test(item.name) ? '新风' : /排风/.test(item.name) ? '排风' : /回风/.test(item.name) ? '回风' : '出风'
        texts.push({ layer: 'A-CEIL', x: x + mm(w) / 2, y: y + (turned ? mm(d) / 2 : -90), h: 90, text: label, align: 'center' })
      }
    }
    if (showSwitch) {
      const onFloor = terminals.filter(t => t.level === lv)
      switches.push(...onFloor.filter(t => t.role === 'switch'))
      for (const t of switches) {
        const [cx, cy] = toCad(t.x, t.z)
        circles.push({ layer: 'E-SW-LINK', cx, cy, r: 70, fill: true })
      }
      // 同一回路里，灯连到最近的开关。控制关系以点位名称为准。
      for (const lamp of onFloor.filter(t => t.role === 'lamp')) {
        const near = switches.filter(t => t.route === lamp.route).sort((p, q) => Math.hypot(p.x - lamp.x, p.z - lamp.z) - Math.hypot(q.x - lamp.x, q.z - lamp.z))[0]
        const arc = near && makeControlArc('E-SW-LINK', ...toCad(near.x, near.z), ...toCad(lamp.x, lamp.z), .18)
        if (arc) arcs.push(arc)
      }
      labelPoints(switches.map(t => { const [x, y] = toCad(t.x, t.z); return { x, y, r: 75, h: 105, layer: 'E-SW-LINK', text: t.id } }), texts.filter(t => !t.rot).map(textBox), { texts, addLine }, [-200, modelW + 900])
    }
  }

  // 4. 给排水、强电、照明、弱电施工图元（含立管双圈、开关/插座/灯具/AP 工程图例符号）
  const mepUsed = []
  if (showMep && allRoutes.length) {
    for (const { route, lines: runs, risers, terminals } of routeSymbols(project, lv)) {
      const meta = MEP_META[route.kind]
      if (!meta) continue
      for (const { from, to, ceiling } of runs) addLine(meta.layer, ...toCad(from[0], from[2]), ...toCad(to[0], to[2]), ceiling)
      for (const at of risers) {
        const [cx, cy] = toCad(...at)
        circles.push({ layer: meta.layer, cx, cy, r: 150 }, { layer: meta.layer, cx, cy, r: 70, fill: true })
      }
      // 末端点位符号
      for (const t of terminals) {
        const [cx, cy] = toCad(t.x, t.z)
        if (route.kind === 'light') {
          circles.push({ layer: meta.layer, cx, cy, r: 105 })
          addLine(meta.layer, cx - 75, cy - 75, cx + 75, cy + 75)
          addLine(meta.layer, cx - 75, cy + 75, cx + 75, cy - 75)
        } else if (route.kind === 'power') {
          circles.push({ layer: meta.layer, cx, cy, r: 95 })
          addLine(meta.layer, cx - 95, cy, cx + 95, cy)
        } else if (route.kind === 'water') circles.push({ layer: meta.layer, cx, cy, r: 85, fill: true })
        else addRect(meta.layer, cx - 85, cy - 85, 170, 170)
      }
      mepUsed.push(route)
    }
  }

  // 5. 工程图框、指北针、图例与图签
  const hasLegend = showMep || showCeiling || showSwitch
  const padL = 2200
  const padR = hasLegend ? 5800 : 2200
  const padB = 2600
  const padT = 2200
  const frameX = -padL
  const frameY = -padB
  const frameW = modelW + padL + padR
  const frameH = Math.max(modelH + padB + padT, mepUsed.length ? 8800 + mepUsed.length * 185 : 0, switches.length ? 7600 + switches.length * 185 : 0)

  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  // 指北针（右上角）
  const nx = frameX + frameW - 950
  const ny = frameY + frameH - 950
  circles.push({ layer: 'A-TITLE', cx: nx, cy: ny, r: 320 })
  addLine('A-TITLE', nx, ny - 260, nx, ny + 320)
  addLine('A-TITLE', nx, ny + 320, nx - 120, ny + 40)
  addLine('A-TITLE', nx, ny + 320, nx + 120, ny + 40)
  texts.push({ layer: 'A-TITLE', x: nx, y: ny + 470, h: 220, text: 'N', align: 'center' })

  // 水电工程图例栏（右侧，仅在水电/综合图显示）
  if (showMep) {
    const lx = modelW + 1700
    const lyTop = frameY + frameH - 1800
    addRect('A-TITLE', lx, lyTop - 4050, 3600, 4050)
    texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 220, text: '给排水与强弱电图例', align: 'center' })
    addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
    const rowHeight = Math.max(68,Math.min(235,(frameH - 8200) / Math.max(1,mepUsed.length)))
    mepUsed.forEach((rt,i)=>{
      const status=rt.status==='verified'?'已核':rt.status==='proposed'?'建议':'待核'
      texts.push({layer:MEP_META[rt.kind].layer,x:lx,y:lyTop-4340-i*rowHeight,h:Math.min(125,rowHeight*.68),
        text:status+' · '+rt.name,align:'left'})
    })
    const legendOrder = ['water', 'power', 'light', 'network']
    legendOrder.forEach((k, idx) => {
      const m = MEP_META[k]
      const y = lyTop - 820 - idx * 420
      addLine(m.layer, lx + 220, y, lx + 920, y, m.ltype === 'DASHED')
      circles.push({ layer: m.layer, cx: lx + 570, cy: y, r: 75 })
      texts.push({ layer: 'A-TITLE', x: lx + 1100, y, h: 155, text: m.label, align: 'left' })
    })
    texts.push({ layer: 'A-TITLE', x: lx + 1100, y: lyTop - 2500, h: 155, text: '排水点位待现场核实', align: 'left' })
    addLine('A-TITLE', lx, lyTop - 2840, lx + 3600, lyTop - 2840)
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3140, h: 135, text: '双圈=立管  ⊗=灯与开关  ○=插座与设备电源', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3440, h: 135, text: '实线=墙内、柜内或地面  虚线=吊顶内', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3740, h: 135, text: `本层回路数：${mepUsed.length} 路 · 现场复核`, align: 'left' })
  } else if (showCeiling || showSwitch) {
    const lx = modelW + 1700
    const lyTop = frameY + frameH - 1800
    addRect('A-TITLE', lx, lyTop - 3200, 3600, 3200)
    texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 210, text: showSwitch ? '开关与灯具图例' : '天花吊顶布置图例', align: 'center' })
    addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 860, r: 110 })
    addLine('E-LIGHT', lx + 402, lyTop - 938, lx + 558, lyTop - 782)
    addLine('E-LIGHT', lx + 402, lyTop - 782, lx + 558, lyTop - 938)
    texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 860, h: 150, text: '吊灯 / 顶灯 / 壁灯', align: 'left' })
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 1340, r: 72 })
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 1340, r: 24, fill: true })
    texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1340, h: 150, text: '筒灯（三维画面默认位置）', align: 'left' })
    if (showSwitch) {
      circles.push({ layer: 'E-SW-LINK', cx: lx + 480, cy: lyTop - 1840, r: 70, fill: true })
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1840, h: 150, text: '开关（编号见下表）', align: 'left' })
      addLine('E-SW-LINK', lx + 240, lyTop - 2330, lx + 740, lyTop - 2330, true)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 2330, h: 150, text: '同一照明回路', align: 'left' })
      texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2820, h: 135, text: '位置与高度取自照明回路', align: 'left' })
      const rows = switches.length ? switches.map(t => `${t.id}  ${t.use}  H${Math.round(t.height * 1000)}`) : ['本层照明回路里没有开关点位，未画开关']
      rows.forEach((text, i) => texts.push({ layer: 'E-SW-LINK', x: lx, y: lyTop - 3500 - i * 185, h: fitText(text, 120, 3700), text, align: 'left' }))
    } else {
      addLine('A-CEIL-COVE', lx + 240, lyTop - 1840, lx + 740, lyTop - 1840, true)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1840, h: 150, text: `${project.kelvin ? project.kelvin + 'K ' : ''}暗藏线性反光灯槽`, align: 'left' })
      addRect('A-CEIL', lx + 240, lyTop - 2400, 500, 140)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 2330, h: 150, text: '空调、新风、排风口', align: 'left' })
      texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2820, h: 135, text: '边吊宽度与下挂见各房间，未标的为平顶', align: 'left' })
    }
  }

  // 图签栏（右下角）
  const tbW = Math.min(frameW - 500, 7400)
  const tbH = 1200
  const tbX = frameX + frameW - 180 - tbW
  const tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  addLine('A-TITLE', tbX, tbY + 600, tbX + tbW, tbY + 600)
  addLine('A-TITLE', tbX + tbW * 0.56, tbY, tbX + tbW * 0.56, tbY + tbH)
  addLine('A-TITLE', tbX + tbW * 0.80, tbY, tbX + tbW * 0.80, tbY + tbH)

  const floorArea = round2(floorRooms.reduce((s, r) => s + roomArea(r), 0))
  const scaleTxt = `1:${options.paperScale || 50}`
  const dateTxt = new Date().toISOString().slice(0, 10)
  const titleSheet = `${formatLevel(lv)} ${SHEET_LABELS[sheetKind] || sheetKind}`

  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 900, h: fitText(`项目：${project.title || 'Villa Canvas'}`, 210, tbW * .56 - 330), text: `项目：${project.title || 'Villa Canvas'}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 300, h: fitText(`图名：${titleSheet}`, 200, tbW * .56 - 330), text: `图名：${titleSheet}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.56 + 150, y: tbY + 900, h: 165, text: `楼层：${formatLevel(lv)}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.56 + 150, y: tbY + 300, h: 165, text: `面积：${floorArea} m²`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.80 + 140, y: tbY + 900, h: 155, text: `比例 ${scaleTxt}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.80 + 140, y: tbY + 300, h: fitText(`单位 mm · ${dateTxt}`, 155, tbW * .2 - 250), text: `单位 mm · ${dateTxt}`, align: 'left' })

  return {
    title: titleSheet,
    level: lv,
    sheetKind,hatches,
    note: defaultDowns ? ' · 筒灯为默认位置，待灯光设计确认' : '',
    bounds: { x: frameX, y: frameY, w: frameW, h: frameH },
    lines,
    arcs,
    circles,
    texts
  }
}

/** 生成墙体拆改图（对比原始结构快照 baseline vs 当前设计，红虚线=拆除墙体，黄双线=新砌墙体）。 */
function buildDemolitionSheet(project, floorRooms, options = {}) {
  const lv = roomLevel(floorRooms[0])
  const baseRooms = (options.baseline?.rooms || []).filter(r => roomLevel(r) === lv)
  const allBoxes = [...floorRooms, ...baseRooms].map(roomBounds)
  const minX = Math.min(...allBoxes.map(b => b.x))
  const maxX = Math.max(...allBoxes.map(b => b.maxX))
  const minZ = Math.min(...allBoxes.map(b => b.z))
  const maxZ = Math.max(...allBoxes.map(b => b.maxZ))
  const toCad = (wx, wz) => [mm(wx - minX), mm(maxZ - wz)]
  const modelW = mm(maxX - minX)
  const modelH = mm(maxZ - minZ)
  const lines = [], arcs = [], circles = [], texts = []
  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash); addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash); addLine(layer, x, y + h, x, y, dash)
  }

  const wallMatches = (wA, listB) => {
    const midA = [(wA.a[0] + wA.b[0]) / 2, (wA.a[1] + wA.b[1]) / 2]
    return listB.some(wB => {
      const sameDir = Math.abs(wA.dir[0] * wB.dir[0] + wA.dir[1] * wB.dir[1]) > 0.96
      if (!sameDir) return false
      const dx = midA[0] - wB.a[0], dz = midA[1] - wB.a[1]
      const perp = Math.abs(dx * (-wB.dir[1]) + dz * wB.dir[0])
      const proj = dx * wB.dir[0] + dz * wB.dir[1]
      return perp < 0.08 && proj >= -0.08 && proj <= wB.length + 0.08
    })
  }

  const curWalls = floorRooms.flatMap(r => roomWalls(r).map(w => ({ ...w, h: r.height })))
  const oldWalls = baseRooms.flatMap(r => roomWalls(r).map(w => ({ ...w, h: r.height })))
  let demoLen = 0, demoArea = 0, newLen = 0, newArea = 0

  if (oldWalls.length) {
    // 1. 拆除墙体（存在于原始基准但不在当前设计中 -> 红虚线 + 斜线剖面）
    for (const w of oldWalls) {
      if (wallMatches(w, curWalls)) continue
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      const nx = w.inward[0] * 90, ny = -w.inward[1] * 90
      addLine('A-DEMO', ax, ay, bx, by, true)
      addLine('A-DEMO', ax + nx, ay + ny, bx + nx, by + ny, true)
      texts.push({ layer: 'A-DEMO', x: (ax + bx) / 2, y: (ay + by) / 2 + 120, h: 120, text: `拆除 ${Math.round(w.length * 1000)}`, align: 'center' })
      demoLen += w.length; demoArea += w.length * w.h
    }
    // 2. 新砌墙体与保留墙体
    for (const w of curWalls) {
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      const nx = w.inward[0] * 90, ny = -w.inward[1] * 90
      const isNew = !wallMatches(w, oldWalls)
      const layer = isNew ? 'A-NEW-WALL' : 'A-WALL'
      addLine(layer, ax, ay, bx, by)
      addLine(isNew ? 'A-NEW-WALL' : 'A-WALL-IN', ax + nx, ay + ny, bx + nx, by + ny)
      if (isNew) {
        texts.push({ layer: 'A-NEW-WALL', x: (ax + bx) / 2, y: (ay + by) / 2 - 120, h: 120, text: `新砌 ${Math.round(w.length * 1000)}`, align: 'center' })
        newLen += w.length; newArea += w.length * w.h
      }
    }
    // 3. 门窗洞口拆改对比（封堵旧门窗 / 新开门洞）
    const collectOpeningsWorld = list => {
      const res = []
      for (const r of list) {
        const ws = roomWalls(r)
        for (const o of r.openings || []) {
          const w = ws[o.wall]
          if (!w) continue
          const cx = w.a[0] + w.dir[0] * (o.offset + o.width * 0.5)
          const cz = w.a[1] + w.dir[1] * (o.offset + o.width * 0.5)
          res.push({ o, w, cx, cz })
        }
      }
      return res
    }
    const oldOps = collectOpeningsWorld(baseRooms)
    const curOps = collectOpeningsWorld(floorRooms)
    const hasMatchOp = (item, list) => list.some(x => x.o.kind === item.o.kind && Math.hypot(x.cx - item.cx, x.cz - item.cz) < 0.28)
    for (const item of oldOps) {
      if (hasMatchOp(item, curOps)) continue
      const [oxC, oyC] = toCad(item.cx, item.cz)
      const ow = mm(item.o.width) * 0.5
      addRect('A-DEMO', oxC - ow * 0.5, oyC - 110, ow, 220, true)
      texts.push({ layer: 'A-DEMO', x: oxC, y: oyC + 170, h: 105, text: `封堵${item.o.kind === 'window' ? '窗' : '门'}`, align: 'center' })
    }
    for (const item of curOps) {
      if (hasMatchOp(item, oldOps)) continue
      const [oxC, oyC] = toCad(item.cx, item.cz)
      const ow = mm(item.o.width) * 0.5
      addRect('A-NEW-WALL', oxC - ow * 0.5, oyC - 110, ow, 220)
      texts.push({ layer: 'A-NEW-WALL', x: oxC, y: oyC - 170, h: 105, text: `新开${item.o.kind === 'window' ? '窗' : '门洞'}`, align: 'center' })
    }
  } else {
    for (const w of curWalls) {
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      addLine('A-WALL', ax, ay, bx, by)
    }
  }

  for (const r of floorRooms) {
    const [rcx, rcz] = roomCentroid(r)
    const [tx, ty] = toCad(rcx, rcz)
    texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty, h: 185, text: r.name, align: 'center' })
  }

  const padL = 1800, padR = 5400, padB = 2200, padT = 1800
  const frameX = -padL, frameY = -padB, frameW = modelW + padL + padR, frameH = modelH + padB + padT
  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  const lx = modelW + 1200, lyTop = frameY + frameH - 1600
  addRect('A-TITLE', lx, lyTop - 3200, 3600, 3200)
  texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 210, text: '墙体拆改图例与工程量', align: 'center' })
  addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
  addLine('A-WALL', lx + 220, lyTop - 860, lx + 880, lyTop - 860)
  texts.push({ layer: 'A-TITLE', x: lx + 1040, y: lyTop - 860, h: 150, text: '原有保留结构墙体', align: 'left' })
  addLine('A-DEMO', lx + 220, lyTop - 1340, lx + 880, lyTop - 1340, true)
  texts.push({ layer: 'A-DEMO', x: lx + 1040, y: lyTop - 1340, h: 150, text: `拆除墙体：${demoLen.toFixed(2)}m（约 ${demoArea.toFixed(1)}m²）`, align: 'left' })
  addLine('A-NEW-WALL', lx + 220, lyTop - 1820, lx + 880, lyTop - 1820)
  texts.push({ layer: 'A-NEW-WALL', x: lx + 1040, y: lyTop - 1820, h: 150, text: `新砌隔墙：${newLen.toFixed(2)}m（约 ${newArea.toFixed(1)}m²）`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2460, h: 130, text: oldWalls.length ? '已对比原始结构基准（严禁拆除承重墙与剪力墙）' : '提示：点“锁定原始结构基准”后修改墙体即自动算量', align: 'left' })

  const tbW = Math.min(frameW - 500, 7000), tbH = 1100
  const tbX = frameX + frameW - 180 - tbW, tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 680, h: 200, text: `项目：${project.title || 'Villa Canvas'}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 260, h: 190, text: `图名：${formatLevel(lv)} ${SHEET_LABELS.demolition}`, align: 'left' })
  return { title: `${formatLevel(lv)} 墙体拆改图`, level: lv, sheetKind: 'demolition', bounds: { x: frameX, y: frameY, w: frameW, h: frameH }, lines, arcs, circles, texts }
}

/** 生成室内主要墙面真实毫米比例展开立面图（支持指定任意房间输出完整 A/B/C/D 四面立面）。 */
function buildElevationSheet(project, floorRooms, options = {}) {
  const room = floorRooms[0], { model, terminals } = options.source
  const data = model.rooms.find(r => r.id === room.id)
  const lines = []
  const arcs = []
  const circles = []
  const texts = []
  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash)
    addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash)
    addLine(layer, x, y + h, x, y, dash)
  }

  // 逐面实墙出图，再加上立在房间里的通高隔墙
  const panels = []
  const dirLabel = wall => {
    const [nx, nz] = wall.inward
    if (nz > 0.5) return '北墙立面'
    if (nz < -0.5) return '南墙立面'
    if (nx > 0.5) return '西墙立面'
    return '东墙立面'
  }
  for (const wall of solidWalls(data)) panels.push({ room, wall, openings: (room.openings || []).filter(o => o.wall === wall.index) })
  for (const w of project.walls || []) {
    if (roomLevel(w) !== roomLevel(room) || w.arc || w.height < 2.2 || Math.abs((w.elevation ?? roomElevation(room)) - roomElevation(room)) > .1) continue
    const length = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), dir = [(w.b[0] - w.a[0]) / length, (w.b[1] - w.a[1]) / length]
    if (length < .6) continue
    for (const side of [1, -1]) {
      const inward = [-dir[1] * side, dir[0] * side]
      if (!pointInPolygon((w.a[0] + w.b[0]) / 2 + inward[0] * .2, (w.a[1] + w.b[1]) / 2 + inward[1] * .2, roomContour(room))) continue
      // 与房间墙一致：站在房间里看，从左到右。
      const flip = side < 0, openings = (w.openings || []).map(o => flip ? { ...o, offset: length - o.offset - o.width } : o)
      panels.push({ room, partition: true, openings, wall: { index: -1, a: flip ? w.b : w.a, b: flip ? w.a : w.b, dir: flip ? dir.map(v => -v) : dir, inward, length } })
    }
  }

  // 按墙宽依次排布，排满一行换行
  const maxSpanW = Math.max(3300, ...panels.map(p => mm(p.wall.length))), cellH = Math.max(3200, mm(room.height)) + 1400
  const limit = Math.max(maxSpanW + 1500, 11500), place = []
  let cursor = 0, row = 0, contentW = 0
  for (const p of panels) {
    const w = Math.max(mm(p.wall.length), 3300) + 1500
    if (cursor && cursor + w > limit) { row++; cursor = 0 }
    place.push([cursor + (w - mm(p.wall.length)) / 2 + 150, row])
    cursor += w
    contentW = Math.max(contentW, cursor)
  }
  const contentH = (row + 1) * cellH
  const shown = new Set()

  panels.forEach((p, idx) => {
    const [ox, rowAt] = place[idx], oy = contentH - (rowAt + 1) * cellH + 750
    const wMm = mm(p.wall.length)
    const hMm = mm(p.room.height)
    const coveH = data._ceiling?.length ? mm(ceilingSize(p.room, (project.wallThicknessMm || 180) / 2000).drop) : 0
    const baseH = 100
    const scaleX = wMm / Math.max(1, mm(p.wall.length))
    const code = String.fromCharCode(65 + (idx % 26))

    // 墙体主外轮廓 + 地坪基准线 + 踢脚线 + 边吊底线
    const firstText = texts.length, labels = []
    addRect('A-ELEV', ox, oy, wMm, hMm)
    addLine('A-WALL', ox - 320, oy, ox + wMm + 320, oy)
    addLine('A-ELEV', ox, oy + baseH, ox + wMm, oy + baseH)
    if (coveH) addLine('A-CEIL', ox, oy + hMm - coveH, ox + wMm, oy + hMm - coveH)

    // 门窗真实立面绘制
    for (const o of p.openings) {
      const oX = ox + mm(o.offset) * scaleX
      const oW = mm(o.width) * scaleX
      const oSill = mm(o.sill || 0)
      const oH = Math.min(hMm - coveH - oSill, mm(o.height))
      if (o.kind === 'window') {
        addRect('A-WIND', oX, oy + oSill, oW, oH)
        addRect('A-WIND', oX + 60, oy + oSill + 60, Math.max(60, oW - 120), Math.max(60, oH - 120))
        addLine('A-WIND', oX + oW / 2, oy + oSill + 60, oX + oW / 2, oy + oSill + oH - 60)
        texts.push({ layer: 'A-WIND', x: oX + oW / 2, y: oy + oSill + oH / 2, h: 120, text: `窗 ${Math.round(o.width * 1000)}×${Math.round(o.height * 1000)}`, align: 'center' })
      } else {
        addRect('A-DOOR', oX, oy, oW, oH)
        if (o.kind === 'door') {
          addRect('A-DOOR', oX + 55, oy, Math.max(60, oW - 110), Math.max(100, oH - 55))
          circles.push({ layer: 'A-DOOR', cx: oX + oW - 140, cy: oy + 1020, r: 35 })
        }
        texts.push({ layer: 'A-DOOR', x: oX + oW / 2, y: oy + oH * 0.55, h: 120, text: `${o.kind === 'door' ? '门' : '门洞'} ${Math.round(o.width * 1000)}×${Math.round(o.height * 1000)}`, align: 'center' })
      }
    }

    // 真实独立家具投影（将贴近该墙 1.25m 内的 project.items 按模型坐标、宽高和离地高度投影到立面）
    const roomItems = furnishings(project, p.room)
    if (roomItems.length) {
      const rb = roomBounds(p.room)
      const [ux, uz] = p.wall.dir
      const [nx, nz] = p.wall.inward
      for (const it of roomItems) {
        if (isFlat(it) || /风口|排风/.test(it.name)) continue
        const wx = rb.x + it.position[0], wz = rb.z + it.position[2]
        const dx = wx - p.wall.a[0], dz = wz - p.wall.a[1]
        const distIn = dx * nx + dz * nz
        const along = dx * ux + dz * uz
        if (distIn < -0.15 || distIn > 1.25 || along < -0.2 || along > p.wall.length + 0.2) continue
        const [sw, sh, sd] = it.size || [0.9, 0.8, 0.9]
        const [sx, sy, sz] = it.scale || [1, 1, 1]
        const ry = it.rotation?.[1] || 0
        const fw = Math.abs(Math.cos(ry) * ux - Math.sin(ry) * uz) * (sw * sx) + Math.abs(Math.sin(ry) * ux + Math.cos(ry) * uz) * (sd * sz)
        const fWMm = Math.min(wMm - 100, mm(fw) * scaleX)
        const lift = mm(it.position[1])
        const fHMm = Math.min(hMm - lift, mm(sh * sy))
        const fX = Math.max(ox + 20, Math.min(ox + wMm - fWMm - 20, ox + mm(along) * scaleX - fWMm / 2))
        if (fHMm < 1) continue
        addRect('A-FURN', fX, oy + lift, fWMm, fHMm)
        const lbl = it.name.length > 8 ? it.name.slice(0, 7) + '…' : it.name
        labels.push({ layer: 'A-FURN', x: fX + fWMm / 2, y: oy + lift + fHMm * 0.5, h: 85, text: `${lbl} ${Math.round(sh * sy * 1000)}`, align: 'center' })
      }
    }

    // 水电点位：取自线路末端，挂在最近的一面墙上
    const marks = []
    for (const t of terminals) {
      if (t.room !== p.room.id || t.riser || t.height < 0) continue
      const u = (t.x - p.wall.a[0]) * p.wall.dir[0] + (t.z - p.wall.a[1]) * p.wall.dir[1], off = wallDistance(p.wall, t.x, t.z)
      if (off < -.02 || off > .42 || u < -.02 || u > p.wall.length + .02) continue
      const nearest = Math.min(...solidWalls(data).filter(w => { const k = (t.x - w.a[0]) * w.dir[0] + (t.z - w.a[1]) * w.dir[1]; return k > -.02 && k < w.length + .02 }).map(w => Math.abs(wallDistance(w, t.x, t.z))))
      if (!p.partition && off > nearest + .02) continue
      shown.add(t.id)
      const layer = MEP_META[t.kind].layer, x = ox + mm(u), y = oy + mm(t.height)
      circles.push({ layer, cx: x, cy: y, r: 42, fill: t.kind === 'water' })
      marks.push({ x, y, r: 45, h: 100, layer, text: `${t.id} H${Math.round(t.height * 1000)}` })
    }
    const kept = texts.slice(firstText).map(textBox)
    labelPoints(marks, kept, { texts, addLine }, [ox - 250, ox + wMm + 200])
    // 家具名避开点位与门窗标注，挪不开就不写
    for (const t of labels) {
      const y = t.y, free = [0, 130, -130, 260, -260].find(d => !kept.some(k => boxesHit(k, textBox({ ...t, y: y + d }))))
      if (free === undefined) continue
      t.y = y + free
      texts.push(t)
      kept.push(textBox(t))
    }

    // 左侧竖向毫米高度标尺 + 底部宽度标尺 + 立面图名
    const dxL = ox - 420
    addLine('A-DIMS', dxL, oy, dxL, oy + hMm)
    for (const yTick of [0, hMm - coveH, hMm]) {
      addLine('A-DIMS', dxL - 90, oy + yTick, dxL + 90, oy + yTick)
    }
    texts.push({ layer: 'A-DIMS', dim:[ox,oy,ox,oy+hMm,dxL-ox,0], x: dxL - 120, y: oy + hMm / 2, h: 135, text: `净高 ${Math.round(hMm)}`, rot: 90, align: 'center' })
    texts.push({layer:'A-DIMS',dim:[ox,oy,ox+wMm,oy,0,-320],x:ox+wMm/2,y:oy-210,h:120,text:String(Math.round(wMm)),align:'center'})
    addLine('A-DIMS', ox, oy - 320, ox + wMm, oy - 320)
    addLine('A-DIMS', ox, oy - 420, ox, oy - 220)
    addLine('A-DIMS', ox + wMm, oy - 420, ox + wMm, oy - 220)
    texts.push({ layer: 'A-DIMS', x: ox + wMm / 2, y: oy - 470, h: 145, text: `立面 ${code}-${code} · ${p.partition ? '隔墙 ' : ''}${dirLabel(p.wall)}（宽 ${Math.round(mm(p.wall.length))}mm）`, align: 'center' })
  })

  const padL = 1200, padR = 1200, padB = 2200, padT = 1600
  const frameX = -padL, frameY = -padB
  const frameW = Math.max(9000, contentW + padL + padR)
  const frameH = Math.max(6000, contentH + padB + padT)
  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  const lv = roomLevel(floorRooms[0])
  const levelText = formatLevel(lv)
  const titleSheet = `${room.name.startsWith(levelText) ? '' : levelText + ' '}${room.name} · ${SHEET_LABELS.elevation}`
  const tbW = Math.min(frameW - 500, 7200), tbH = 1100
  const tbX = frameX + frameW - 180 - tbW, tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  addLine('A-TITLE', tbX, tbY + 550, tbX + tbW, tbY + 550)
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 820, h: fitText(`项目：${project.title || 'Villa Canvas'}`, 200, tbW - 400), text: `项目：${project.title || 'Villa Canvas'}`, align: 'left' })
  const caption = `图名：${titleSheet}（比例 1:${options.paperScale || 50} · 单位 mm）`
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 270, h: fitText(caption, 190, tbW - 400), text: caption, align: 'left' })
  const inRoom = terminals.filter(t => t.room === room.id), rest = inRoom.filter(t => !shown.has(t.id)).length
  const pointNote = !inRoom.length ? '本房间没有水电点位数据，未标插座和开关' : rest ? `另有 ${rest} 个点位不在墙面（吊顶、岛台、立管等），见 05 图` : ''
  const doubt = [...new Set(inRoom.filter(t => t.unmatched).map(t => t.id))]
  if (doubt.length) texts.push({ layer: 'A-ANNO-TEXT', x: frameX + 300, y: tbY + tbH + 420, h: 130, text: `说明列的用途多于图上点位，请核对：${doubt.join('、')}`, align: 'left' })
  if (pointNote) texts.push({ layer: 'A-ANNO-TEXT', x: frameX + 300, y: tbY + tbH + 220, h: 130, text: pointNote, align: 'left' })

  return {
    title: titleSheet,
    level: lv,
    sheetKind: 'elevation',
    bounds: { x: frameX, y: frameY, w: frameW, h: frameH },
    lines, arcs, circles, texts
  }
}

/** 生成汇总施工明细与配电箱系统总表（房间面积表 + 门窗表 + 配电箱空开/线径/负荷表），附加在多图合集底部。 */
function buildScheduleSheet(project, options = {}) {
  const sched = collectCadSchedules(project, { level: options.level ?? null })
  const brk = sched.breakerSchedule
  const lines = []
  const texts = []
  const w = 18500
  const rowH = 380
  const totalRows = 6 + sched.rooms.length + Math.max(1, sched.openings.length) + brk.rows.length + 6
  const h = Math.max(5800, totalRows * rowH + 1800)

  const addLine = (x1, y1, x2, y2) => lines.push({ layer: 'A-TITLE', x1, y1, x2, y2 })
  const addRect = (x, y, rw, rh) => {
    addLine(x, y, x + rw, y); addLine(x + rw, y, x + rw, y + rh)
    addLine(x + rw, y + rh, x, y + rh); addLine(x, y + rh, x, y)
  }

  addRect(0, 0, w, h)
  addRect(180, 180, w - 360, h - 360)
  let y = h - 680
  texts.push({ layer: 'A-TITLE', x: w / 2, y, h: 300, text: `${project.title || 'Villa Canvas'} · 全屋建筑与配电箱水电施工明细总表（总面积 ${sched.totalArea} m²）`, align: 'center' })
  y -= 520

  // 1. 房间尺寸面积表
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `一、各楼层房间尺寸与面积统计（共 ${sched.rooms.length} 间）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 155, text: '楼层    房间名称                        宽×深×高 (mm)              标高(m)       面积(m²)', align: 'left' })
  y -= 280
  for (const r of sched.rooms) {
    const row = `${r.levelLabel.padEnd(6)}  ${r.name.padEnd(20)}  ${r.widthMm} × ${r.depthMm} × ${r.heightMm}          ${r.elevStr.padEnd(9)}  ${r.area.toFixed(2)}`
    texts.push({ layer: 'A-ANNO-TEXT', x: 520, y, h: 145, text: row, align: 'left' })
    y -= rowH
  }

  // 2. 门窗统计表
  y -= 240
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `二、门窗洞口统计表（共 ${sched.openings.reduce((s, o) => s + o.count, 0)} 樘）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  for (const o of sched.openings) {
    const row = `${o.code}  ${o.kindLabel}  洞口 ${o.widthMm}×${o.heightMm}mm  窗台 ${o.sillMm}mm  数量 ${o.count}  位置：${o.rooms}`
    texts.push({ layer: 'A-ANNO-TEXT', x: 520, y, h: 145, text: row, align: 'left' })
    y -= rowH
  }

  // 3. 配电箱系统与给排水管路明细表
  y -= 240
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `三、配电箱系统回路、线径空开与给排水明细（试算待核 · 装机 ${brk.totalInstalledKw}kW · 计算负荷 ${brk.demandKw}kW · 推荐：${brk.recommendedMain}）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 150, text: '编号     回路名称                          线缆/管径规格              空开/阀门配置          负荷      估长', align: 'left' })
  y -= 280
  for (const m of brk.rows) {
    const kwStr = m.powerKw > 0 ? `${m.powerKw}kW` : '-'
    const row = `${m.code.padEnd(7)}  ${m.name.slice(0, 18).padEnd(20)}  ${m.wire.slice(0, 22).padEnd(24)}  ${m.breaker.slice(0, 18).padEnd(20)}  ${kwStr.padEnd(7)}  ${m.lengthM}m`
    texts.push({ layer: MEP_META[m.kind]?.layer || 'A-ANNO-TEXT', x: 520, y, h: 140, text: row, align: 'left' })
    y -= rowH
  }

  return {
    title: '施工明细与配电箱系统总表',
    bounds: { x: 0, y: 0, w, h },
    lines,
    arcs: [],
    circles: [],
    texts
  }
}

function collectSheets(project, options = {}) {
  const sheetMode = options.sheet || 'all'
  project = resolveWalls(project)
  const allRooms = project?.rooms || []
  if (!allRooms.length) return []
  const routes = getEffectiveRoutes(project)
  // 天花、开关和立面共用的模型数据与点位，用到时才算
  let source
  options = { ...options, get source() { return source ||= { model: visualModel(project), terminals: routeTerminals(project) } } }
  const levels = options.level == null
    ? [...new Set(allRooms.map(roomLevel))].sort((a, b) => a - b)
    : [Number(options.level)]

  const kinds = sheetMode === 'all'
    ? (options.baseline?.rooms?.length ? ['demolition', 'arch', 'furn', 'ceiling', 'switch', 'mep', 'elevation'] : ['arch', 'furn', 'ceiling', 'switch', 'mep', 'elevation'])
    : [sheetMode]
  const rows = []
  for (const lv of levels) {
    const lvRooms = allRooms.filter(r => roomLevel(r) === lv)
    if (!lvRooms.length) continue
    const rowSheets = kinds.flatMap(k => {
      if (k !== 'elevation') return [buildSheetPrimitives(project, lvRooms, routes, k, options)]
      const selected = lvRooms.filter(r => sheetMode === 'all' || !options.elevationRoomId || options.elevationRoomId === r.id)
      return selected.map(r => buildElevationSheet(project, [r], options))
    })
    if (!rowSheets.length) continue
    rows.push(rowSheets)
  }

  // 排布每张图纸在统一世界空间中的偏移量 (dx, dy)
  const placed = []
  const gapX = 2400
  const gapY = 2600
  let cursorY = 0
  for (const row of rows) {
    const rowH = Math.max(...row.map(s => s.bounds.h))
    let cursorX = 0
    for (const s of row) {
      const dx = cursorX - s.bounds.x
      const dy = cursorY - s.bounds.y
      placed.push({ ...s, dx, dy })
      cursorX += s.bounds.w + gapX
    }
    cursorY -= (rowH + gapY)
  }

  if (sheetMode === 'all' || sheetMode === 'mep') {
    const sched = buildScheduleSheet(project, options)
    placed.push({ ...sched, dx: 0, dy: cursorY - sched.bounds.h })
  }
  for (const page of placed) {
    page.texts.push({ layer: 'A-TITLE', x: page.bounds.x + 300, y: page.bounds.y + page.bounds.h - 220, h: 130,
      text: '设计草案 · 现场复核后使用' + (page.note || '') + (routes.some(r => r.status !== 'verified') ? ' · 含未复核线路' : ''), align: 'left' })
  }
  return placed
}

/** Native R2007 entities. The anonymous dimension block is a display cache for CAD viewers. */
export function generateCadDxf(project, options = {}) {
  const sheets=collectSheets(project,options)
  if (!sheets.length) throw Error('当前项目没有可导出的房间。')
  const d=new DxfWriter()
  d.setUnits(4)
  d.addLType('DASHED','Dashed',[110,-70])
  d.addLType('CENTER','Center',[220,-50,40,-50])
  for (const [name,color,type] of DXF_LAYERS) d.addLayer(name,color,type)
  Object.assign(d.document.dimStyleStandard,{DIMTXT:150,DIMASZ:80,DIMDEC:0,DIMEXE:90,DIMGAP:40})
  let index=0
  const centered={horizontalAlignment:1,verticalAlignment:2}
  for (const s of sheets) {
    const pt=(x,y)=>point3d(x+s.dx,y+s.dy,0)
    const opts=o=>({layerName:o.layer,...(o.dash?{lineType:o.layer==='A-GRID'?'CENTER':'DASHED'}:{})})
    for (const l of s.lines) if(l.layer!=='A-DIMS') d.addLine(pt(l.x1,l.y1),pt(l.x2,l.y2),opts(l))
    for (const a of s.arcs) d.addArc(pt(a.cx,a.cy),a.r,a.a1,a.a2,opts(a))
    for (const c of s.circles) d.addCircle(pt(c.cx,c.cy),c.r,opts(c))
    for (const t of s.texts) {
      const pos=pt(t.x,t.y)
      if (!t.dim) {
        d.addText(pos,t.h,encodeDxfText(t.text),{...opts(t),rotation:t.rot||0,...(t.align==='center'?{...centered,secondAlignmentPoint:pos}:{})})
        continue
      }
      const [x1,y1,x2,y2,ox,oy]=t.dim
      const a=pt(x1,y1), b=pt(x2,y2), p=pt(x1+ox,y1+oy), q=pt(x2+ox,y2+oy)
      const name='*D'+(++index)
      const block=d.document.blocks.addBlock(name,d.document.objects,false)
      const length=Math.hypot(x2-x1,y2-y1)
      const u=(x2-x1)/length, v=(y2-y1)/length
      block.addLine(p,q)
      for(const [start,end] of [[a,p],[b,q]]) {
        if (ox || oy) block.addLine(start,end)
        const dx=(u-v)*65,dy=(v+u)*65
        block.addLine(point3d(end.x-dx,end.y-dy,0),point3d(end.x+dx,end.y+dy,0))
      }
      block.addText(pos,t.h,encodeDxfText(t.text),{...centered,secondAlignmentPoint:pos,rotation:t.rot||0})
      const dim=d.addAlignedDim(a,b,{layerName:'A-DIMS',blockName:name,styleName:'Standard',definitionPoint:q,middlePoint:pos,
        text:encodeDxfText(t.text.replace(/[0-9]+$/,'<>'))})
      dim.dimensionType=33
    }
    for (const points of s.hatches||[]) {
      const paths=new HatchBoundaryPaths()
      paths.addPolylineBoundary(new HatchPolylineBoundary(points.map(([x,y])=>vertex(x+s.dx,y+s.dy))))
      d.addHatch(paths,pattern({name:'ANSI31',scale:28}),{layerName:'A-HATCH'})
    }
  }
  return d.stringify().trimEnd().replace(/\r?\n/g,'\r\n')+'\r\n'
}

/** 导出高清晰矢量施工蓝图/白图 SVG（支持网页全屏预览与直接打印为高清矢量 PDF）。 */
export function sheetTitles(project, options) {
  return collectSheets(project, options).map(s => s.title)
}

export function generateCadSvg(project, options = {}) {
  const all = collectSheets(project, options)
  const sheets = options.page == null ? all : all.slice(options.page, options.page + 1)
  if (!sheets.length) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"></svg>'
  const blueprint = options.theme === 'blueprint'

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const s of sheets) {
    minX = Math.min(minX, s.bounds.x + s.dx)
    minY = Math.min(minY, s.bounds.y + s.dy)
    maxX = Math.max(maxX, s.bounds.x + s.dx + s.bounds.w)
    maxY = Math.max(maxY, s.bounds.y + s.dy + s.bounds.h)
  }
  const pad = 400
  const vx = minX - pad
  const vw = (maxX - minX) + pad * 2
  const vh = (maxY - minY) + pad * 2
  // 将 CAD +Y 向上翻转到 SVG +Y 向下：sy = (maxY + pad) - cy
  const mapY = cy => Number(((maxY + pad) - cy).toFixed(1))
  const mapX = cx => Number((cx - vx).toFixed(1))

  const colors = blueprint
    ? {
        bg: '#0d2847', 'A-WALL': '#ffffff', 'A-WALL-IN': '#b9d6f2', 'A-DEMO': '#ff6b6b', 'A-NEW-WALL': '#ffd166',
        'A-DOOR': '#7be3a6', 'A-WIND': '#74d7f7',
        'A-FURN': '#8fb3d4', 'A-CEIL': '#d0a8ff', 'A-CEIL-COVE': '#6be6ff', 'A-ELEV': '#ffffff',
        'A-GRID': '#5d84ab', 'A-DIMS': '#ffe07d', 'A-ANNO-TEXT': '#f4f8fc', 'A-TITLE': '#d7e8f7',
        'M-WATER': MEP_META.water.colorBlue, 'M-DRAIN': '#4fd1c5', 'E-POWER': MEP_META.power.colorBlue,
        'E-LIGHT': MEP_META.light.colorBlue, 'E-SW-LINK': '#ff7d70', 'E-NET': MEP_META.network.colorBlue
      }
    : {
        bg: '#ffffff', 'A-WALL': '#18221e', 'A-WALL-IN': '#586660', 'A-DEMO': '#d63031', 'A-NEW-WALL': '#d97706',
        'A-DOOR': '#1f7a52', 'A-WIND': '#247199',
        'A-FURN': '#8a6b48', 'A-CEIL': '#6b4fa3', 'A-CEIL-COVE': '#0b84a5', 'A-ELEV': '#18221e',
        'A-GRID': '#94a3b8', 'A-DIMS': '#8a5a10', 'A-ANNO-TEXT': '#1e293b', 'A-TITLE': '#1e293b',
        'M-WATER': MEP_META.water.colorLight, 'M-DRAIN': '#00897b', 'E-POWER': MEP_META.power.colorLight,
        'E-LIGHT': MEP_META.light.colorLight, 'E-SW-LINK': '#d9483b', 'E-NET': MEP_META.network.colorLight
      }

  const strokeWidth = layer => {
    if (layer === 'A-WALL' || layer === 'A-ELEV') return 32
    if (layer === 'A-TITLE') return 26
    if (layer.startsWith('M-') || layer.startsWith('E-')) return 28
    if (layer === 'A-DOOR' || layer === 'A-WIND' || layer === 'A-CEIL' || layer === 'A-CEIL-COVE') return 22
    if (layer === 'A-FURN') return 18
    return 14
  }

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw / Number(options.paperScale || 50)}mm" height="${vh / Number(options.paperScale || 50)}mm" viewBox="0 0 ${vw.toFixed(1)} ${vh.toFixed(1)}" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif">`,
    `<rect x="0" y="0" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${colors.bg}"/>`
  ]

  for (const s of sheets) {
    const { dx, dy } = s
    for (const l of s.lines) {
      const col = colors[l.layer] || colors['A-TITLE']
      const dash = l.dash ? (l.layer === 'A-GRID' ? ' stroke-dasharray="220 80 50 80"' : ' stroke-dasharray="140 80"') : ''
      parts.push(`<line x1="${mapX(l.x1 + dx)}" y1="${mapY(l.y1 + dy)}" x2="${mapX(l.x2 + dx)}" y2="${mapY(l.y2 + dy)}" stroke="${col}" stroke-width="${strokeWidth(l.layer)}" stroke-linecap="round"${dash}/>`)
    }
    for (const a of s.arcs) {
      const col = colors[a.layer] || colors['A-DOOR']
      const r1 = (a.a1 * Math.PI) / 180
      const r2 = (a.a2 * Math.PI) / 180
      const x1 = mapX(a.cx + dx + Math.cos(r1) * a.r)
      const y1 = mapY(a.cy + dy + Math.sin(r1) * a.r)
      const x2 = mapX(a.cx + dx + Math.cos(r2) * a.r)
      const y2 = mapY(a.cy + dy + Math.sin(r2) * a.r)
      const diff = (((a.a2 - a.a1) % 360) + 360) % 360
      const large = diff > 180 ? 1 : 0
      // CAD CCW 映射到 SVG Y 翻转后为 sweep=0
      parts.push(`<path d="M${x1} ${y1} A${a.r.toFixed(1)} ${a.r.toFixed(1)} 0 ${large} 0 ${x2} ${y2}" fill="none" stroke="${col}" stroke-width="${strokeWidth(a.layer)}" stroke-dasharray="${a.solid?'none':'70 55'}"/>`)
    }
    for (const c of s.circles) {
      const col = colors[c.layer] || colors['A-TITLE']
      const fill = c.fill ? col : (c.layer === 'A-GRID' ? colors.bg : 'none')
      parts.push(`<circle cx="${mapX(c.cx + dx)}" cy="${mapY(c.cy + dy)}" r="${c.r.toFixed(1)}" fill="${fill}" stroke="${col}" stroke-width="${strokeWidth(c.layer)}"/>`)
    }
    for (const t of s.texts) {
      const col = colors[t.layer] || colors['A-ANNO-TEXT']
      const sx = mapX(t.x + dx)
      const sy = mapY(t.y + dy)
      const anchor = t.align === 'center' ? 'middle' : 'start'
      const rot = t.rot ? ` transform="rotate(${(-t.rot).toFixed(1)} ${sx} ${sy})"` : ''
      parts.push(`<text x="${sx}" y="${sy}" fill="${col}" font-size="${(t.h * 1.05).toFixed(1)}" text-anchor="${anchor}" dominant-baseline="central"${rot}>${escXml(t.text)}</text>`)
    }
  }
  parts.push('</svg>')
  return parts.join('')
}

/** 导出主材面积、门窗统计与水电管线/空开工程量清单（UTF-8 BOM CSV，Excel 直接打开不乱码）。 */
export function generateBoqCsv(project, { level = null } = {}) {
  const sched = collectCadSchedules({ ...project, routes: getEffectiveRoutes(project).filter(rt => rt.status === 'verified') }, { level })
  project = resolveWalls(project)
  const allRooms = project?.rooms || []
  const rooms = level == null ? allRooms : allRooms.filter(r => roomLevel(r) === level)
  const matName = id => (project?.materials || []).find(m => m.id === id)?.name || id
  const esc = v => '"' + String(v ?? '').replace(/^([=+@-])/, "'$1").replace(/"/g, '""') + '"'
  const lines = []
  const row = (...cols) => lines.push(cols.map(esc).join(','))

  row('Villa Canvas 工程量与主材预算明细表 (BOQ)', project?.title || '', '导出日期', new Date().toISOString().slice(0, 10))
  row('')
  row('一、房间硬装主材工程量（含 5% 地面/墙面施工损耗参考）')
  row('楼层', '房间名称', '地面材质', '地面净面积(m²)', '含5%损耗(m²)', '墙面材质', '墙面扣洞净面积(m²)', '踢脚线周长(m)', '吊顶面积(m²)')
  let sumFloor = 0, sumWall = 0, sumBase = 0, sumCeil = 0
  const accentRows = []
  for (const r of rooms) {
    const floorA = round2(roomArea(r))
    const walls = roomWalls(r).filter(w => !r.openWalls?.includes(w.index))
    let mainWallNet = 0
    for (const w of walls) {
      const wOps = (r.openings || []).filter(o => o.wall === w.index)
      const opA = wOps.reduce((s, o) => s + o.width * o.height, 0)
      const wNet = round2(Math.max(0, w.length * r.height - opA))
      const wfId = r.wallFinishes?.[String(w.index)]
      if (wfId) {
        accentRows.push({ level: formatLevel(roomLevel(r)), room: r.name, wallNo: `第${w.index + 1}面背景墙`, mat: matName(wfId), area: wNet })
      } else {
        mainWallNet += wNet
      }
    }
    const perim = walls.reduce((s, w) => s + w.length, 0)
    const doorW = (r.openings || []).filter(o => o.kind !== 'window' && !r.openWalls?.includes(o.wall)).reduce((s, o) => s + o.width, 0)
    const wallNet = round2(mainWallNet)
    const baseLen = round2(Math.max(0, perim - doorW))
    const isOut = ['courtyard', 'terrace'].includes(r.kind)
    const ceilA = isOut ? 0 : round2(floorA+(r.voids||[]).reduce((n,v)=>n+v.width*v.depth,0))
    sumFloor += floorA; sumWall += wallNet; sumBase += isOut ? 0 : baseLen; sumCeil += ceilA
    row(formatLevel(roomLevel(r)), r.name, matName(r.finishes?.floor), floorA, round2(floorA * 1.05), matName(r.finishes?.wall), wallNet, isOut ? 0 : baseLen, ceilA)
  }
  row('合计', `${rooms.length} 间`, '', round2(sumFloor), round2(sumFloor * 1.05), '', round2(sumWall), round2(sumBase), round2(sumCeil))

  if (accentRows.length) {
    row('')
    row('一（附）、单面特色背景墙 / 护墙板独立主材面积')
    row('楼层', '房间名称', '墙面位置', '背景墙材质', '净面积(m²)', '含5%损耗(m²)')
    for (const a of accentRows) row(a.level, a.room, a.wallNo, a.mat, a.area, round2(a.area * 1.05))
  }

  row('')
  row('二、门窗洞口采购统计表')
  row('编号', '类型', '宽(mm)', '高(mm)', '窗台高(mm)', '数量(樘)', '所在位置')
  for (const o of sched.openings) row(o.code, o.kindLabel, o.widthMm, o.heightMm, o.sillMm, o.count, o.rooms)

  row('')
  row('三、给排水与强弱电管线/配电箱工程量清单（含 10% 走线余量）')
  row('回路编号', '回路名称', '专业', '线缆/管径规格', '穿管/保护', '空开/阀门配置', '负荷(kW)', '净长(m)', '含10%余量(m)')
  for (const b of sched.breakerSchedule.rows) {
    row(b.code, b.name, MEP_META[b.kind]?.label || b.kind, b.wire, b.conduit, b.breaker, b.powerKw, b.lengthM, round2(b.lengthM * 1.1))
  }
  row('配电箱总计', sched.breakerSchedule.recommendedMain, '', '', '', '', `装机${sched.breakerSchedule.totalInstalledKw}kW / 计算${sched.breakerSchedule.demandKw}kW`, '', '')

  row('四、线路仅统计已复核记录，设备选型和辅材用量待专业核实')
  for (const rt of getEffectiveRoutes(project)) {
    if (rt.status !== 'verified' && rooms.some(r => r.id === rt.room)) row('未计量', rt.name, rt.status === 'proposed' ? '自动建议' : '待复核')
  }

  // 五、软装家具采购清单 (FF&E Schedule)
  const roomIds = new Set(rooms.map(r => r.id))
  const roomMap = new Map(rooms.map(r => [r.id, r]))
  const furnItems = (project.items || []).filter(it => roomIds.has(it.room))
  if (furnItems.length) {
    row('')
    row('五、软装家具与 3D 模型采购清单 (FF&E Schedule)')
    row('楼层', '所在房间', '家具名称', '宽 W(m)', '深 D(m)', '高 H(m)', '来源/资产')
    for (const it of furnItems) {
      const rm = roomMap.get(it.room)
      const [sw, sh, sd] = it.size || [0.9, 0.8, 0.9]
      const [sx, sy, sz] = it.scale || [1, 1, 1]
      row(formatLevel(roomLevel(rm)), rm?.name || it.room, it.name, round2(sw * sx), round2(sd * sz), round2(sh * sy), it.asset || it.source || 'procedural')
    }
  }
  for(const r of rooms) for(const check of serviceReport(r)) row(formatLevel(roomLevel(r)),r.name,check.name,check.description,check.risk?'需复核':'试算')
  const budget = estimate(project, level)
  row('')
  row('六、材料和独立家具预算（人民币，饰面含 5% 损耗）')
  row('名称','规格','数量','单位','单价','小计')
  for (const { object, quantity, unit, label, price=object.unitPrice } of budget.rows) {
    row(label||object.name, object.spec, quantity, unit, price ?? '待询价', price == null ? '' : round2(price * quantity))
  }
  row('已报价小计', budget.total, '待询价项', budget.missing)
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
