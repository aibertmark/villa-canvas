// 平面测距与家具摆放的几何工具：吸附点、离墙距离、家具净距。坐标为全局 [x, z]，单位米。
import { footprint } from './design.js'
import { pointInPolygon, polygonsOverlap, roomBounds, roomContour, roomLevel, roomWalls, wallPieces } from './geometry.js'

const sideNames = ['back', 'right', 'front', 'left']
export const sideLabels = { back: '背面', right: '右侧', front: '正面', left: '左侧' }

const fix = v => Number(v.toFixed(3))

function closest(s, x, z) {
  const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], len2 = dx * dx + dz * dz
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / len2))
  return [s.a[0] + t * dx, s.a[1] + t * dz]
}

/** 同层可吸附的墙线（房间实墙与隔墙两侧墙面）、门窗洞口端点与墙角。 */
export function wallTargets(project, level = null) {
  const segments = [], corners = []
  for (const room of project.rooms) {
    if (level != null && roomLevel(room) !== level) continue
    const open = new Set(room.openWalls || [])
    for (const w of roomWalls(room)) {
      if (open.has(w.index)) continue
      segments.push({ a: w.a, b: w.b, kind: 'wall', room: room.id })
      for (const o of room.openings || []) if (o.wall === w.index) {
        for (const d of [o.offset, o.offset + o.width]) corners.push({ point: [w.a[0] + w.dir[0] * d, w.a[1] + w.dir[1] * d], kind: o.kind || 'opening' })
      }
    }
    for (const p of roomContour(room)) corners.push({ point: p, kind: 'corner' })
  }
  for (const w of project.walls || []) {
    if (level != null && (Number.isInteger(w.level) ? w.level : 1) !== level) continue
    const t = (w.thickness || .12) / 2
    for (const s of wallPieces(w)) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], len = Math.hypot(dx, dz)
      if (len < 1e-6) continue
      const nx = -dz / len * t, nz = dx / len * t
      for (const k of [1, -1]) {
        const a = [s.a[0] + nx * k, s.a[1] + nz * k], b = [s.b[0] + nx * k, s.b[1] + nz * k]
        segments.push({ a, b, kind: 'partition', wall: w.id })
        if (!s.segment) corners.push({ point: a, kind: 'corner' }, { point: b, kind: 'corner' })
      }
    }
  }
  return { segments, corners }
}

/** 家具占地四边与四角，用于测距吸附与家具之间的净距。 */
export function itemOutline(room, item) {
  const poly = footprint(room, item)
  return poly.map((a, i) => ({ a, b: poly[(i + 1) % 4], kind: 'item', item: item.id }))
}

/**
 * 测距吸附：先吸墙角、洞口边和家具角，再吸墙线与家具边，否则取到厘米。
 * lock 为真时以 from 为基点锁定水平或垂直，并吸到该轴线穿过的最近墙线。
 */
export function snapPoint(x, z, { segments = [], corners = [], radius = .15, from = null, lock = false } = {}) {
  if (lock && from) {
    const horizontal = Math.abs(x - from[0]) >= Math.abs(z - from[1])
    let point = horizontal ? [x, from[1]] : [from[0], z], kind = 'axis', best = radius
    for (const s of segments) {
      // 轴线与线段求交：水平线 z=from.z 或竖线 x=from.x。
      const [i, j] = horizontal ? [1, 0] : [0, 1]
      const da = s.a[i] - from[i], db = s.b[i] - from[i]
      if (da * db > 0 || Math.abs(s.a[i] - s.b[i]) < 1e-9) continue
      const t = da / (da - db), along = s.a[j] + t * (s.b[j] - s.a[j])
      const d = Math.abs(along - point[j])
      if (d <= best) {
        best = d
        point = horizontal ? [along, from[1]] : [from[0], along]
        kind = s.kind === 'item' ? 'item' : 'wall'
      }
    }
    return { point: point.map(fix), kind }
  }
  let hit = null
  for (const c of corners) {
    const d = Math.hypot(c.point[0] - x, c.point[1] - z)
    if (d <= radius * .8 && (!hit || d < hit.d)) hit = { point: c.point, kind: c.kind, d }
  }
  if (!hit) for (const s of segments) {
    const p = closest(s, x, z), d = Math.hypot(p[0] - x, p[1] - z)
    if (d <= radius && (!hit || d < hit.d)) hit = { point: p, kind: s.kind === 'item' ? 'item' : 'wall', d }
  }
  if (hit) return { point: hit.point.map(fix), kind: hit.kind }
  return { point: [Math.round(x * 100) / 100, Math.round(z * 100) / 100], kind: 'free' }
}

function rayHit(o, n, s) {
  // o + t·n 与线段 a + u·(b−a) 相交，返回 t。
  const ex = s.b[0] - s.a[0], ez = s.b[1] - s.a[1]
  const den = n[0] * ez - n[1] * ex
  if (Math.abs(den) < 1e-12) return null
  const wx = s.a[0] - o[0], wz = s.a[1] - o[1]
  const t = (wx * ez - wz * ex) / den, u = (wx * n[1] - wz * n[0]) / den
  return t >= -1e-6 && u >= -1e-6 && u <= 1 + 1e-6 ? Math.max(0, t) : null
}

/** 家具四边到墙的距离：沿每边外法线从边的两端和中点取最近的墙。 */
export function wallGaps(room, item, segments, maxDist = 8) {
  const poly = footprint(room, item)
  const cx = poly.reduce((v, p) => v + p[0], 0) / 4, cz = poly.reduce((v, p) => v + p[1], 0) / 4
  return poly.map((a, i) => {
    const b = poly[(i + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    let n = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len]
    if ((m[0] - cx) * n[0] + (m[1] - cz) * n[1] < 0) n = [-n[0], -n[1]]
    let best = null
    for (const f of [.04, .5, .96]) {
      const o = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
      for (const s of segments) {
        const t = rayHit(o, n, s)
        if (t != null && t <= maxDist && (!best || t < best.dist)) best = { dist: t, from: o, to: [o[0] + n[0] * t, o[1] + n[1] * t] }
      }
    }
    return best && { side: sideNames[i], normal: n, dist: fix(best.dist), from: best.from.map(fix), to: best.to.map(fix) }
  }).filter(Boolean)
}

/** 两个凸四边形的最近距离与对应点；重叠时为 0。 */
export function polygonGap(p, q) {
  if (polygonsOverlap(p, q)) return { gap: 0, from: p[0], to: p[0] }
  let best = null
  for (const [u, v] of [[p, q], [q, p]]) for (const pt of u) for (let i = 0; i < v.length; i++) {
    const c = closest({ a: v[i], b: v[(i + 1) % v.length] }, pt[0], pt[1]), d = Math.hypot(c[0] - pt[0], c[1] - pt[1])
    if (!best || d < best.gap) best = u === p ? { gap: d, from: pt, to: c } : { gap: d, from: c, to: pt }
  }
  return { gap: fix(best.gap), from: best.from.map(fix), to: best.to.map(fix) }
}

/** 与同房间其他家具的最近净距，按距离排序。贴地软装（地毯等）由调用方先排除。 */
const span = it => { const y = it.position?.[1] || 0; return [y, y + (it.size?.[1] ?? .8) * (it.scale?.[1] ?? 1)] }

export function neighborGaps(room, item, others, maxDist = 2) {
  const mine = footprint(room, item), [lo, hi] = span(item)
  // 只比较高度范围重叠的家具：墙上的风口、吊柜不挡地面上的沙发。
  return others.filter(o => o.id !== item.id && span(o)[0] < hi - .01 && span(o)[1] > lo + .01)
    .map(o => ({ id: o.id, name: o.name, ...polygonGap(mine, footprint(room, o)) }))
    .filter(g => g.gap <= maxDist).sort((a, b) => a.gap - b.gap)
}

/** 离墙小于 tol 时贴墙：返回房间局部坐标的位移 [dx, dz]，每个方向只贴最近的一面。 */
export function flushShift(room, item, segments, tol = .06) {
  let dx = 0, dz = 0
  const gaps = wallGaps(room, item, segments).filter(g => g.dist > 5e-4 && g.dist <= tol).sort((a, b) => a.dist - b.dist)
  const used = new Set()
  for (const g of gaps) {
    const axis = Math.abs(g.normal[0]) >= Math.abs(g.normal[1]) ? 'x' : 'z'
    if (used.has(axis)) continue
    used.add(axis)
    dx += g.normal[0] * g.dist
    dz += g.normal[1] * g.dist
  }
  return [fix(dx), fix(dz)]
}

/** 把家具某一边到墙的距离改为 target 米，返回新的房间局部坐标。 */
export function moveToGap(room, item, segments, side, target) {
  const g = wallGaps(room, item, segments).find(v => v.side === side)
  if (!g) return null
  const shift = g.dist - target
  return [fix(item.position[0] + g.normal[0] * shift), fix(item.position[2] + g.normal[1] * shift)]
}

/** 平面上某点所在的房间（同层）。 */
export function roomAt(project, x, z, level = null) {
  return project.rooms.find(r => (level == null || roomLevel(r) === level) && pointInPolygon(x, z, roomContour(r)))
}

/** 家具旋转后的轴对齐半宽，供拖动时限制在房间范围内。 */
export function halfExtent(item) {
  const a = item.rotation?.[1] || 0, [w, , d] = item.size || [.9, .8, .9], [sx, , sz] = item.scale || [1, 1, 1]
  return [(Math.abs(Math.cos(a)) * w * sx + Math.abs(Math.sin(a)) * d * sz) / 2, (Math.abs(Math.sin(a)) * w * sx + Math.abs(Math.cos(a)) * d * sz) / 2]
}

export function localOf(room, x, z) {
  const b = roomBounds(room)
  return [fix(x - b.x), fix(z - b.z)]
}
