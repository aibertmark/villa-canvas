import { EPS, contourWalls, roomBounds, roomContour, roomElevation, roomLevel } from './geometry.js'

// 悬浮边吊：沿墙一圈下挂的平板，内沿翻边挡住灯带，光向上洗亮中部天花。见光不见灯。转角为圆弧。
export const ceilingDefaults = { type: 'floating', width: .38, drop: .2 }

/** 内沿圆角半径上限，窄边与短墙按比例收小。 */
const cornerRadius = .4

/** 被洞口切断的边吊，沿墙不足这个长度（米）就不做。 */
const shortRun = 2.2

/** 凹进去的窄段，两条边吊之间剩下的空当窄于这个宽度（米）时做整块平吊。房间可用 ceiling.slot 另设。 */
const slotWidth = .3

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

/** 标为去除、实际由隔壁房间的墙或通高隔墙整面封住的墙：{ 墙下标: 墙面到轮廓线的最近、最远距离 }。边吊照常绕过去。 */
export function backedWalls(room, rooms, partitions = []) {
  const contour = roomContour(room), level = roomLevel(room), found = {}
  for (const wall of contourWalls(contour)) {
    if (!room.openWalls?.includes(wall.index) || !wall.length) continue
    const along = ([x, z]) => (x - wall.a[0]) * wall.dir[0] + (z - wall.a[1]) * wall.dir[1]
    const off = ([x, z]) => Math.abs((x - wall.a[0]) * wall.inward[0] + (z - wall.a[1]) * wall.inward[1])
    const pieces = []
    const add = (a, b, face) => { if (off(a) < .03 && off(b) < .03) pieces.push([Math.min(along(a), along(b)), Math.max(along(a), along(b)), face]) }
    for (const other of rooms) {
      if (other === room || roomLevel(other) !== level) continue
      for (const w of contourWalls(roomContour(other))) if (!other.openWalls?.includes(w.index)) add(w.a, w.b, 0)
    }
    // 通高隔墙，或顶到天花、下沿不高于边吊底面的门头墙。
    const spans = w => { const low = (w.elevation ?? roomElevation(room)) - roomElevation(room); return low + w.height > room.height - .3 && low < room.height - (room.ceiling?.drop ?? ceilingDefaults.drop) + .01 }
    for (const w of partitions) if ((w.level ?? 1) === level && spans(w)) add(w.a, w.b, w.thickness / 2)
    let reach = 0, near = Infinity, far = 0
    for (const [from, to, depth] of pieces.sort((a, b) => a[0] - b[0])) {
      if (from > reach + .1) break
      if (to > reach) { reach = to; near = Math.min(near, depth); far = Math.max(far, depth) }
    }
    if (reach > wall.length - .1) found[wall.index] = { near, far }
  }
  return found
}

/** 放不下两条边吊的死胡同窄段从轮廓上截掉，另做整块平吊。index 是截后各墙在原轮廓里的下标。 */
function trimArms(contour, width, thickness, slot, skip) {
  let points = contour, index = contour.map((_, i) => i)
  const arms = []
  for (let k = 0; k < points.length && points.length > 4; k++) {
    const n = points.length, walls = contourWalls(points), at = i => (k + i + n) % n
    const end = walls[k], [before, after] = [walls[at(-1)], walls[at(1)]], late = after.length < before.length
    const depth = Math.min(before.length, after.length), next = walls[at(late ? 2 : -2)]
    const same = (u, v) => u[0] * v[0] + u[1] * v[1] > .999
    // 两侧墙平行、尽头两角都朝里；短的一侧走完后接着的墙与截口在一条直线上。
    if (!same(after.dir, end.inward) || !same(before.dir, end.inward.map(v => -v)) || !same(next.dir, end.dir)) continue
    if (end.length - 2 * thickness >= 2 * width + slot || depth < width) continue
    const spot = (along, across) => [0, 1].map(i => end.a[i] + end.dir[i] * along + end.inward[i] * across)
    const [near, far, head] = [at(-1), at(1), k].map(i => skip.face(index[i]))
    const box = [spot(near, head), spot(end.length - far, head), spot(end.length - far, depth + thickness), spot(near, depth + thickness)]
    if ([at(-1), k, at(1), next.index].some(i => skip.open(index[i])) || skip.blocked(box)) continue
    arms.push(box)
    const gone = late ? [at(1), at(2)] : [at(-1), k], lostWalls = late ? [k, at(1)] : [at(-1), k]
    // 两侧墙一样长时，截口正好落在另一侧的转角上：那段零长度的墙一并去掉，否则边吊会斜穿房间。
    if (Math.abs(after.length - before.length) < EPS) { gone.push(at(1)); lostWalls.push(at(1)) }
    points = points.map((p, i) => i === (late ? k : at(1)) ? spot(late ? 0 : end.length, depth) : p).filter((_, i) => !gone.includes(i))
    index = index.filter((_, i) => !lostWalls.includes(i))
    k = -1
  }
  return { points, index, arms }
}

/** 边吊实际做出来的宽度与下挂（米）。窄房间按短边收窄，所以宽度可能小于填写值。 */
export function ceilingSize(room, thickness = .09) {
  const b = roomBounds(room), short = Math.min(b.width, b.depth) / 2 - thickness
  return { width: Math.min(room.ceiling?.width ?? ceilingDefaults.width, short * .42), drop: room.ceiling?.drop ?? ceilingDefaults.drop, short }
}

/** 返回全局坐标三角面 [{ material, positions, alphas? }]。wash 为实时预览用的光晕渐变。 */
export function ceilingParts(room, thickness = .09) {
  const c = room.ceiling
  if (c?.type !== 'floating') return []
  const { width, drop, short } = ceilingSize(room, thickness), h = roomElevation(room) + room.height
  const bottom = h - drop, top = bottom + .06
  const holes = room._ceilingHoles || []
  const blocked = points => holes.some(q => points.some(([x, z]) => x > q.x - .04 && x < q.x + q.width + .04 && z > q.z - .04 && z < q.z + q.depth + .04))
  const out = {}
  const quad = (material, p) => {
    const part = out[material] ||= { material, positions: [] }
    // 圆角处外圈收成一点，跳过零面积三角形。
    for (const t of [[0, 1, 2], [0, 2, 3]]) {
      const [a, b, c] = t.map(i => p[i])
      if ([[a, b], [b, c], [c, a]].some(([u, v]) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < EPS)) continue
      part.positions.push(...a, ...b, ...c)
    }
  }
  const reach = Math.min(.85, short - width - .05)
  const rings = { outer: 0, inner: width, lip: width - .018, led0: width - .11, led1: width - .07, wash0: width - .12, wash1: width + reach * .35, wash2: width + reach }
  const backed = room._backedWalls || {}, open = i => !!room.openWalls?.includes(i) && !(i in backed)
  const { points: contour, index, arms } = trimArms(roomContour(room), width, thickness, c.slot ?? slotWidth, { open, face: i => backed[i]?.far ?? thickness, blocked: box => holes.some(q => box.some(([x]) => x > q.x) && box.some(([x]) => x < q.x + q.width) && box.some(([, z]) => z > q.z) && box.some(([, z]) => z < q.z + q.depth)) })
  for (const box of arms) quad('plaster', [...box].reverse().map(([x, z]) => [x, bottom, z]))
  const walls = contourWalls(contour), n = walls.length, lost = index.map(i => open(i) || !!c.bare?.includes(i))
  // 与去除的墙相接的一端：直着做到边线为止，斜切会在窄处打折，还会让风口悬空。
  // 墙有厚有薄时按最薄处贴边，否则薄的那段会漏出一条缝。
  const face = i => backed[index[i]]?.near ?? thickness
  const offset = d => inset(contour, thickness + d).map((point, j) => {
    const i = (j + n - 1) % n, a = walls[i].inward, b = walls[j].inward, det = a[0] * b[1] - a[1] * b[0]
    if (lost[i] === lost[j] && face(i) === face(j) && face(i) === thickness || Math.abs(det) < .05) return point
    const [u, v] = [i, j].map(k => face(k) + (lost[k] ? 0 : d))
    return [contour[j][0] + (u * b[1] - v * a[1]) / det, contour[j][1] + (v * a[0] - u * b[0]) / det]
  })
  for (const name in rings) rings[name] = { d: rings[name], sharp: offset(rings[name]) }
  // 各圈共用圆心，灯带与翻边在转角处保持等距。
  const corners = contour.map((_, j) => {
    const a = walls[(j + n - 1) % n], b = walls[j], dot = a.inward[0] * b.inward[0] + a.inward[1] * b.inward[1]
    if (lost[a.index] || lost[b.index] || dot > .999 || dot < -.9) return null
    const { sharp } = rings.inner, half = Math.tan(Math.acos(dot) / 2)
    const side = k => Math.hypot(sharp[(j + k + n) % n][0] - sharp[j][0], sharp[(j + k + n) % n][1] - sharp[j][1])
    const radius = Math.min(cornerRadius, width * .65, Math.min(side(-1), side(1)) * .45 / half)
    // 1 为普通墙角，-1 为凸进房间的墙角。
    const sign = (contour[(j + 1) % n][0] - contour[j][0]) * a.inward[0] + (contour[(j + 1) % n][1] - contour[j][1]) * a.inward[1] > 0 ? 1 : -1
    return { a: a.inward, b: b.inward, sign, radius, center: offset(width + sign * radius)[j] }
  })
  const corner = (name, j, u) => {
    const c = corners[j], { d, sharp } = rings[name]
    // 外圈贴墙，保持直角，否则墙角留缝。
    const size = c && d > 0 ? c.radius + c.sign * (width - d) : 0
    if (size <= 0) return sharp[j]
    const angle = Math.acos(c.a[0] * c.b[0] + c.a[1] * c.b[1]), f = [Math.sin((1 - u) * angle), Math.sin(u * angle)].map(v => v / Math.sin(angle))
    return [0, 1].map(k => c.center[k] - c.sign * size * (c.a[k] * f[0] + c.b[k] * f[1]))
  }
  const cells = []
  for (const wall of walls) {
    if (lost[wall.index]) { cells.push({ solid: false }); continue }
    const i = wall.index, j = (i + 1) % n, arc = corners[j] ? 12 : 0
    // 中段各圈的分格都垂直于墙，遇洞口断开时端头是方的；两端到转角的一小段用来找齐。
    const along = p => (p[0] - wall.a[0]) * wall.dir[0] + (p[1] - wall.a[1]) * wall.dir[1]
    const ends = Object.fromEntries(Object.keys(rings).map(name => [name, [corner(name, i, 1), corner(name, j, 0)]]))
    const [from, to] = [Math.max(along(ends.outer[0]), along(ends.inner[0])), Math.min(along(ends.outer[1]), along(ends.inner[1]))]
    const count = length => Math.max(1, Math.ceil(length / .12))
    const straight = to - from > .05, head = straight ? count(from - Math.min(along(ends.outer[0]), along(ends.inner[0]))) : 0
    const middle = straight ? count(to - from) : count(wall.length), pieces = head + middle + (straight ? count(Math.max(along(ends.outer[1]), along(ends.inner[1])) - to) : 0)
    const on = (name, s) => {
      if (s > pieces) return corner(name, j, (s - pieces) / arc)
      const [p, q] = ends[name], mix = (a, b, t) => [0, 1].map(k => a[k] + (b[k] - a[k]) * t)
      if (!straight) return mix(p, q, s / pieces)
      const at = t => mix(p, q, Math.min(1, Math.max(0, (t - along(p)) / (along(q) - along(p) || 1))))
      if (s < head) return mix(p, at(from), s / head)
      if (s > head + middle) return mix(at(to), q, (s - head - middle) / (pieces - head - middle))
      return at(from + (to - from) * (s - head) / middle)
    }
    for (let s = 0; s < pieces + arc; s++) {
      const sides = [s, s + 1].map(t => ['outer', 'inner'].map(name => on(name, t)))
      cells.push({ on, t0: s, t1: s + 1, ends: sides, solid: !blocked([...sides[0], ...sides[1]]) })
    }
  }
  // 洞口切剩的短段悬在墙角，像一块掉下来的板：短于 shortRun 的不做。
  const gap = cells.findIndex(c => !c.solid)
  for (let k = 1, run = []; gap >= 0 && k <= cells.length; k++) {
    const cell = cells[(gap + k) % cells.length]
    if (cell.solid) { run.push(cell); continue }
    const length = run.reduce((sum, { ends: [a, b] }) => sum + Math.hypot(b[0][0] - a[0][0], b[0][1] - a[0][1]), 0)
    if (length < shortRun) for (const c of run) Object.assign(c, { solid: false, dropped: true })
    run = []
  }
  for (const { on, t0, t1, solid, dropped } of cells) {
    if (on && !dropped) {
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
      if (solid) {
        strip('plaster', 'outer', 'inner', bottom, bottom)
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
  // 边吊在楼梯洞口或去除的墙边断开时，端头用竖板封口，不露空槽。
  cells.forEach(({ solid, ends }, i) => {
    if (!solid) return
    for (const [side, step] of [[0, -1], [1, 1]]) {
      if (cells[(i + step + cells.length) % cells.length].solid) continue
      const [a, b] = ends[side], rim = top + .035
      quad('plaster', [[a[0], bottom, a[1]], [b[0], bottom, b[1]], [b[0], rim, b[1]], [a[0], rim, a[1]]])
    }
  })
  return Object.values(out)
}
