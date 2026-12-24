// 外立面：在室内房间朝外的墙段外侧生成涂料面层、勒脚、门窗套、窗台与陶土瓦出檐。
// 不依赖渲染库，浏览器与 Blender 共用。输出为按墙段定位的盒体：
//   { material, wall, u0, u1, y0, y1, th, off, front?, quad? }
// quad 为拱形处的斜边盒体：四角 [u, y]，依次为左下、右下、右上、左上。
// u 沿墙段从起点 a 量起，y 相对房间地面，th 为垂直墙面的厚度，off 为盒体中心到墙外皮的距离（向外为正）。
import { sharedEdges } from './design.js'
import { pointInPolygon, roomContour, roomLevel, roomElevation, roomWalls, openingSill } from './geometry.js'

export const facadeDefaults = { wall: '#d8b98f', stone: '#b9a283', trim: '#e8dcc6', roof: 'gable', tile: '#b4643a', rafter: '#5b3d29', rail: 'glass', plinth: .6, pitch: 25, overhang: .5 }
export const facadeMaterials = ['stucco', 'stone', 'trim', 'tile', 'rafter']

const outdoor = r => ['courtyard', 'terrace'].includes(r.kind)

/** 半圆拱顶：拱脚标高、拱上补墙与沿弧框条。半径为洞宽一半，按角度等分，每段为 [u0, u1, y0, y1, 四角]。 */
export function archParts(u0, u1, top, bar, n = 32) {
  const r = (u1 - u0) / 2, c = (u0 + u1) / 2, spring = top - r
  const at = (i, k) => { const a = Math.PI * (1 - i / n); return [c + k * Math.cos(a), spring + k * Math.sin(a)] }
  const part = quad => { const u = quad.map(q => q[0]), y = quad.map(q => q[1]); return [Math.min(...u), Math.max(...u), Math.min(...y), Math.max(...y), quad] }
  const fill = [], frame = []
  for (let i = 0; i < n; i++) {
    const a = at(i, r), b = at(i + 1, r)
    fill.push(part([a, b, [b[0], top], [a[0], top]]))
    frame.push(part([at(i, r - bar), at(i + 1, r - bar), b, a]))
  }
  return { spring, fill, frame }
}

/** 把单位高度的盒体顶点移到四角位置。xyz 为顶点数组，相对盒体中心，y 以段高为 1。 */
export function bend(xyz, [u0, u1, y0, y1, quad]) {
  if (quad) for (let i = 0; i < xyz.length; i += 3) {
    const [u, y] = quad[xyz[i + 1] < 0 ? +(xyz[i] > 0) : 3 - (xyz[i] > 0)]
    xyz[i] = u - (u0 + u1) / 2
    xyz[i + 1] = (y - (y0 + y1) / 2) / (y1 - y0)
  }
}

// 从 [lo, hi] 中扣除若干区间。
function subtract(lo, hi, cuts) {
  let parts = [[lo, hi]]
  for (const [a, b] of cuts) parts = parts.flatMap(([x, y]) => b <= x || a >= y ? [[x, y]] : [[x, Math.min(y, a)], [Math.max(x, b), y]].filter(([p, q]) => q - p > 1e-4))
  return parts
}

const centroid = r => { const c = roomContour(r); return [c.reduce((s, q) => s + q[0], 0) / c.length, c.reduce((s, q) => s + q[1], 0) / c.length] }

/** 坡屋顶分区：上方没有房间的室内房间按层相邻成组，取外包矩形，屋脊沿长边。 */
export function roofClusters(project) {
  const cfg = { ...facadeDefaults, ...project.facade }
  if (!project.facade || cfg.roof !== 'gable') return []
  const open = project.rooms.filter(r => !outdoor(r) && roomLevel(r) >= 1 &&
    !project.rooms.some(q => roomLevel(q) === roomLevel(r) + 1 && pointInPolygon(...centroid(r), roomContour(q))))
  const box = r => { const c = roomContour(r); return [Math.min(...c.map(q => q[0])), Math.max(...c.map(q => q[0])), Math.min(...c.map(q => q[1])), Math.max(...c.map(q => q[1]))] }
  const groups = []
  for (const r of open) {
    const b = box(r), hit = groups.filter(g => g.level === roomLevel(r) && b[0] <= g.x1 + .05 && b[1] >= g.x0 - .05 && b[2] <= g.z1 + .05 && b[3] >= g.z0 - .05)
    const g = { level: roomLevel(r), rooms: [r], x0: b[0], x1: b[1], z0: b[2], z1: b[3] }
    for (const h of hit) { groups.splice(groups.indexOf(h), 1); g.rooms.push(...h.rooms); g.x0 = Math.min(g.x0, h.x0); g.x1 = Math.max(g.x1, h.x1); g.z0 = Math.min(g.z0, h.z0); g.z1 = Math.max(g.z1, h.z1) }
    groups.push(g)
  }
  return groups.map(g => ({ ...g, rooms: g.rooms.map(r => r.id), top: Math.max(...g.rooms.map(r => roomElevation(r) + r.height)), alongZ: g.z1 - g.z0 >= g.x1 - g.x0,
    pitch: cfg.pitch * Math.PI / 180, overhang: cfg.overhang }))
}

/** 坡屋顶三角面 { [roomId]: [{ material, positions }] }，挂在分区首个房间上，随吊顶一同显隐。 */
export function roofParts(project) {
  const out = {}
  for (const c of roofClusters(project)) {
    const parts = { tile: [], rafter: [], stucco: [] }
    // 局部坐标：s 垂直屋脊，t 沿屋脊。全局 x/z 由 alongZ 决定。
    const [s0, s1, t0, t1] = c.alongZ ? [c.x0, c.x1, c.z0, c.z1] : [c.z0, c.z1, c.x0, c.x1]
    const P = (s, y, t) => c.alongZ ? [s, y, t] : [t, y, s]
    const tri = (m, a, b, d) => parts[m].push(...a, ...b, ...d)
    const quad = (m, a, b, d, e) => { tri(m, a, b, d); tri(m, a, d, e) }
    const o = c.overhang, k = Math.tan(c.pitch), sc = (s0 + s1) / 2, rise = (sc - s0) * k, E = c.top, ridge = E + rise, th = .14
    const y = s => E + (Math.min(s - s0, s1 - s) ) * k
    const ta = t0 - o, tb = t1 + o
    for (const [sa, sb] of [[s0 - o, sc], [s1 + o, sc]]) {
      // 瓦面、檐下木望板与檐口、山墙封边。
      quad('tile', P(sa, y(sa) + th, ta), P(sb, ridge + th, ta), P(sb, ridge + th, tb), P(sa, y(sa) + th, tb))
      quad('rafter', P(sa, y(sa), ta), P(sb, ridge, ta), P(sb, ridge, tb), P(sa, y(sa), tb))
      quad('rafter', P(sa, y(sa), ta), P(sa, y(sa) + th, ta), P(sa, y(sa) + th, tb), P(sa, y(sa), tb))
      for (const t of [ta, tb]) quad('rafter', P(sa, y(sa), t), P(sb, ridge, t), P(sb, ridge + th, t), P(sa, y(sa) + th, t))
    }
    // 屋脊压瓦。
    quad('tile', P(sc - .1, ridge + th + .06, ta), P(sc + .1, ridge + th + .06, ta), P(sc + .1, ridge + th + .06, tb), P(sc - .1, ridge + th + .06, tb))
    // 两端山墙三角，贴外墙外皮。
    for (const [t, d] of [[t0, -.03], [t1, .03]]) tri('stucco', P(s0, E, t + d), P(s1, E, t + d), P(sc, ridge, t + d))
    out[c.rooms[0]] = Object.entries(parts).filter(([, v]) => v.length).map(([material, positions]) => ({ material, positions }))
  }
  return out
}

/** 返回 { [roomId]: boxes }。未启用外立面时返回空对象。地下层不生成。 */
export function facadeBoxes(project) {
  const f = project.facade
  if (!f) return {}
  const cfg = { ...facadeDefaults, ...f }
  const clusters = roofClusters(project)
  const clusterOf = r => clusters.find(c => c.rooms.includes(r.id))
  const indoor = project.rooms.filter(r => !outdoor(r) && roomLevel(r) >= 1)
  const covered = new Map()
  for (const e of sharedEdges(indoor)) {
    const key = e.room.id + ':' + e.w.index
    if (!covered.has(key)) covered.set(key, [])
    covered.get(key).push([e.lo, e.hi])
  }
  const above = (r, w) => {
    const mid = [(w.a[0] + w.b[0]) / 2 + w.inward[0] * .05, (w.a[1] + w.b[1]) / 2 + w.inward[1] * .05]
    return project.rooms.some(q => roomLevel(q) === roomLevel(r) + 1 && pointInPolygon(...mid, roomContour(q)))
  }
  const out = {}
  for (const r of indoor) {
    const boxes = out[r.id] = [], ground = roomLevel(r) === 1, roof = clusterOf(r)
    // 坡屋顶下的外墙刷到檐口，层高较低的房间自动补齐。
    const h = roof ? roof.top - roomElevation(r) : r.height
    for (const w of roomWalls(r)) {
      if (r.openWalls?.includes(w.index)) continue
      const front = w.inward[1] < -.5
      const put = (material, u0, u1, y0, y1, th, off, quad) => {
        if (u1 - u0 > 1e-4 && y1 - y0 > 1e-4) boxes.push({ material, wall: w.index, u0, u1, y0, y1, th, off, front, ...(quad ? { quad } : {}) })
      }
      // 一层外墙做到室外地面为止：院子与室内齐平时不能再往下，否则会穿过楼板露进地下室。
      const out = [(w.a[0] + w.b[0]) / 2 - w.inward[0] * .3, (w.a[1] + w.b[1]) / 2 - w.inward[1] * .3]
      const yard = ground && project.rooms.find(q => outdoor(q) && roomLevel(q) === 1 && pointInPolygon(...out, roomContour(q)))
      const base = !ground ? -.2 : yard ? Math.max(-.5, Math.min(0, roomElevation(yard) - roomElevation(r))) : -.5
      const spans = subtract(0, w.length, covered.get(r.id + ':' + w.index) || [])
      if (!spans.length) continue
      const ops = (r.openings || []).filter(o => o.wall === w.index)
        .map(o => ({ o, a: o.offset, b: o.offset + o.width, sill: openingSill(o), top: Math.min(h, openingSill(o) + o.height) }))
      for (const [lo, hi] of spans) {
        const inside = ops.filter(v => v.b > lo + 1e-4 && v.a < hi - 1e-4)
        // 涂料面层：洞口两侧通高，洞口下方到窗台，上方从洞顶到层顶；拱顶补上两角。
        for (const [a, b] of subtract(lo, hi, inside.map(v => [v.a, v.b]))) put('stucco', a, b, base, h, .03, .015)
        for (const v of inside) {
          const a = Math.max(lo, v.a), b = Math.min(hi, v.b)
          // 落地门窗下面还有一段露在室外地面之上的墙脚。
          if (v.sill > 1e-4 || ground) put('stucco', a, b, base, Math.max(0, v.sill), .03, .015)
          put('stucco', a, b, v.top, h, .03, .015)
          if (v.o.top === 'arch') for (const [p, q, y0, y1, quad] of archParts(v.a, v.b, v.top, 0).fill) if (p > lo - 1e-4 && q < hi + 1e-4) put('stucco', p, q, y0, y1, .03, .015, quad)
        }
        // 一层毛石勒脚，门洞处断开。
        if (ground && cfg.plinth > 0) {
          const doors = inside.filter(v => v.sill < cfg.plinth).map(v => [v.a, v.b])
          for (const [a, b] of subtract(lo, hi, doors)) put('stone', a, b, base, cfg.plinth, .05, .04)
          for (const v of inside) if (v.sill < cfg.plinth) put('stone', Math.max(lo, v.a), Math.min(hi, v.b), base, v.sill > .05 ? v.sill - .06 : v.sill, .05, .04)
        }
        // 门窗套与窗台。
        for (const v of inside) {
          if (v.o.kind === 'archway') continue
          const k = .12, sideTop = v.o.top === 'arch' ? v.top - (v.b - v.a) / 2 : v.top
          const bottom = Math.max(base, v.sill > 1e-4 ? v.sill : 0)
          put('trim', v.a - k, v.a, bottom, sideTop, .06, .045)
          put('trim', v.b, v.b + k, bottom, sideTop, .06, .045)
          if (v.o.top === 'arch') for (const [p, q, y0, y1, quad] of archParts(v.a - k, v.b + k, v.top + k, k).frame) put('trim', p, q, y0, y1, .06, .045, quad)
          else put('trim', v.a - k, v.b + k, v.top, v.top + k, .06, .045)
          if (v.o.kind === 'window' && v.sill > .05) put('trim', v.a - .1, v.b + .1, v.sill - .06, v.sill, .14, .07)
        }
        // 坡屋顶檐口一侧：木椽头外露，托住檐下望板。
        const ridgeAlongZ = roof?.alongZ, parallel = roof && (ridgeAlongZ ? Math.abs(w.dir[1]) > .9 : Math.abs(w.dir[0]) > .9)
        if (parallel) {
          const drop = roof.overhang * Math.tan(roof.pitch)
          for (let u = lo + .3; u < hi - .1; u += .6) put('rafter', u - .045, u + .045, h - drop - .16, h - drop - .02, roof.overhang, roof.overhang / 2)
        }
      }
    }
  }
  return out
}
