import { EPS, contourWalls, roomBounds, roomContour, roomElevation } from './geometry.js'

// 悬浮边吊：沿墙一圈下挂的平板，内沿翻边挡住灯带，光向上洗亮中部天花。见光不见灯。
export const ceilingDefaults = { type: 'floating', width: .38, drop: .2 }

/** 轮廓向内等距偏移，用于墙角斜接。 */
export function inset(contour, distance) {
  const walls = contourWalls(contour), n = walls.length
  return contour.map(([x, z], i) => {
    const [a, b] = [walls[(i + n - 1) % n].inward, walls[i].inward], k = 1 + a[0] * b[0] + a[1] * b[1]
    return k < .05 ? [x + b[0] * distance, z + b[1] * distance] : [x + (a[0] + b[0]) * distance / k, z + (a[1] + b[1]) * distance / k]
  })
}

/** 凸多边形减去矩形洞口，返回余下的凸多边形。顶点为 [x, y, z, alpha]，切点处按比例插值。 */
function outside(polygon, q) {
  const rest = []
  for (const [axis, limit, sign] of [[0, q.x, 1], [0, q.x + q.width, -1], [2, q.z, 1], [2, q.z + q.depth, -1]]) {
    const out = [], inner = []
    polygon.forEach((p, i) => {
      const n = polygon[(i + 1) % polygon.length], a = (p[axis] - limit) * sign, b = (n[axis] - limit) * sign
      if (a <= EPS) out.push(p)
      if (a >= -EPS) inner.push(p)
      if (Math.abs(a) > EPS && Math.abs(b) > EPS && a * b < 0) {
        const cut = p.map((v, k) => v + (n[k] - v) * a / (a - b))
        out.push(cut)
        inner.push(cut)
      }
    })
    if (out.length > 2) rest.push(out)
    if (inner.length < 3) return rest
    polygon = inner
  }
  return rest
}

/** 返回全局坐标三角面 [{ material, positions, alphas? }]。wash 为实时预览用的光晕渐变。 */
export function ceilingParts(room, thickness = .09) {
  const c = room.ceiling
  if (c?.type !== 'floating') return []
  const contour = roomContour(room), b = roomBounds(room), short = Math.min(b.width, b.depth) / 2 - thickness
  const width = Math.min(c.width ?? ceilingDefaults.width, short * .42), h = roomElevation(room) + room.height
  const bottom = h - (c.drop ?? ceilingDefaults.drop), top = bottom + .06
  const holes = room._ceilingHoles || []
  const blocked = points => holes.some(q => points.some(([x, z]) => x > q.x - .04 && x < q.x + q.width + .04 && z > q.z - .04 && z < q.z + q.depth + .04))
  const out = {}
  const quad = (material, p) => {
    const part = out[material] ||= { material, positions: [] }
    for (const i of [0, 1, 2, 0, 2, 3]) part.positions.push(...p[i])
  }
  const ring = d => inset(contour, thickness + d)
  const reach = Math.min(.85, short - width - .05)
  const rings = { outer: ring(0), inner: ring(width), lip: ring(width - .018), led0: ring(width - .11), led1: ring(width - .07), wash0: ring(width - .12), wash1: ring(width + reach * .35), wash2: ring(width + reach) }
  for (const wall of contourWalls(contour)) {
    if (room.openWalls?.includes(wall.index)) continue
    const i = wall.index, j = (i + 1) % contour.length, pieces = Math.max(1, Math.ceil(wall.length / .12))
    const on = (name, t) => [0, 1].map(k => rings[name][i][k] + (rings[name][j][k] - rings[name][i][k]) * t)
    for (let s = 0; s < pieces; s++) {
      const [t0, t1] = [s / pieces, (s + 1) / pieces]
      const strip = (material, from, to, y0, y1) => {
        const [a, d, e, f] = [on(from, t0), on(to, t0), on(to, t1), on(from, t1)]
        if (blocked([a, d, e, f])) return false
        quad(material, [[a[0], y0, a[1]], [d[0], y1, d[1]], [e[0], y1, e[1]], [f[0], y0, f[1]]])
        return true
      }
      // 光晕斜穿洞口时沿洞边裁切。整格取舍会留下锯齿。
      const wash = (from, to, near, far) => {
        let polygons = [[[on(from, t0), near], [on(to, t0), far], [on(to, t1), far], [on(from, t1), near]].map(([p, alpha]) => [p[0], h - .006, p[1], alpha])]
        for (const q of holes) polygons = polygons.flatMap(p => outside(p, q))
        const part = out.wash ||= { material: 'wash', positions: [], alphas: [] }
        for (const p of polygons) for (let k = 1; k < p.length - 1; k++) for (const v of [p[0], p[k], p[k + 1]]) {
          part.positions.push(v[0], v[1], v[2])
          part.alphas.push(v[3])
        }
      }
      if (strip('plaster', 'outer', 'inner', bottom, bottom)) {
        strip('plaster', 'outer', 'lip', top, top)
        const face = name => { const [a, d] = [on(name, t0), on(name, t1)]; quad('plaster', [[a[0], bottom, a[1]], [d[0], bottom, d[1]], [d[0], top + .035, d[1]], [a[0], top + .035, a[1]]]) }
        face('inner')
        face('lip')
        strip('plaster', 'lip', 'inner', top + .035, top + .035)
        strip('led', 'led0', 'led1', top + .004, top + .004)
      }
      wash('wash0', 'wash1', .95, .42)
      wash('wash1', 'wash2', .42, 0)
    }
  }
  return Object.values(out)
}
