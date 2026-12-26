import { contourBounds, formatLevel, holesFit, pointInPolygon, polygonsOverlap, roomBounds, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'

// 贯通各层的弧梯与电梯。梯井为矩形，踏步绕电梯呈扇形，facing 为出入口朝向。
// 每层从出入口的一侧上楼，绕电梯背面转半圈，从上一层的另一侧到达。stairDirection 决定哪一侧上楼。
// 输出与渲染库无关的三角面，供浏览器三维视图与 Blender 共用。坐标为全局米制。

const TAU = Math.PI * 2
const railHeight = .95
// Tread overhang, in radians around the shaft.
const nosing = .045

export function stairWellRect(project) {
  const w = project.render?.layout?.stairWell
  return w ? { x0: w.x, z0: w.z, x1: w.x + w.width, z1: w.z + w.depth } : null
}

const rectContour = r => [[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]]
export const containsWell = (room, rect) => rectContour(rect).every(([x, z]) => pointInPolygon(x, z, roomContour(room)))

const facings = { east: [1, 0], south: [0, 1], west: [-1, 0], north: [0, -1] }
const sides = { north: '北', south: '南', east: '东', west: '西' }

export function stairCore(project) {
  const rect = stairWellRect(project)
  if (!rect || !project.rooms.length) return null
  const layout = project.render.layout
  // Work in a local frame: u points out of the open edge, v runs along it. East-facing wells have v = south.
  const facing = layout.stairWell.facing || 'east', [ox, oz] = facings[facing]
  const depth = ox ? rect.x1 - rect.x0 : rect.z1 - rect.z0, half = (ox ? rect.z1 - rect.z0 : rect.x1 - rect.x0) / 2
  const edge = Math.min(.32, depth - 1)
  const cx = (rect.x0 + rect.x1) / 2 + ox * (depth / 2 - edge), cz = (rect.z0 + rect.z1) / 2 + oz * (depth / 2 - edge)
  const local = (u, v) => [cx + ox * u - oz * v, cz + oz * u + ox * v]
  // Up side is v < 0. The stored direction names the compass side, so a west-facing well flips.
  const dir = (layout.stairDirection === 'south-up' ? -1 : 1) * (facing === 'west' ? -1 : 1)
  const sideOf = v => Object.keys(facings).find(k => facings[k][0] === Math.round(-oz * v) + 0 && facings[k][1] === Math.round(ox * v) + 0)
  const gap = r => {
    const b = contourBounds(roomContour(r))
    return Math.hypot(Math.max(0, b.x - rect.x1, rect.x0 - b.maxX), Math.max(0, b.z - rect.z1, rect.z0 - b.maxZ))
  }
  // The top landing often has no room over the well itself. Use the nearest indoor room for its elevation.
  const indoor = project.rooms.filter(r => !['courtyard', 'terrace'].includes(r.kind))
  const floors = [...new Set(indoor.map(roomLevel))].sort((a, b) => a - b).map(level => {
    const rooms = indoor.filter(r => roomLevel(r) === level)
    const host = rooms.find(r => containsWell(r, rect)) || [...rooms].sort((a, b) => gap(a) - gap(b))[0]
    return { level, room: host.id, elev: roomElevation(host), height: host.height }
  }).filter((f, i, all) => !i || f.elev > all[i - 1].elev)

  const rElev = .5, rIn = rElev + .05
  // Travel angle s runs 0 → 2π from the open edge through the up side, the back, and the down side.
  const at = (s, r) => local(r * Math.cos(s), -dir * r * Math.sin(s))
  // 弧形玻璃梯的外沿是圆弧，其余款式铺满矩形梯井。
  const round = layout.stairStyle === 'curved_glass' ? Math.min(half, depth - edge) - .02 : Infinity
  const reach = s => {
    const u = Math.cos(s), v = Math.abs(Math.sin(s))
    return Math.min(round, u > 1e-9 ? edge / u : u < -1e-9 ? (edge - depth) / u : Infinity, v > 1e-9 ? half / v : Infinity)
  }
  const corner = (u, v) => { const a = Math.atan2(v, u); return a < 0 ? a + TAU : a }
  const corners = [corner(edge, half), corner(edge - depth, half), corner(edge - depth, -half), corner(edge, -half)]
  const entry = Math.acos(Math.min(1, edge / rIn))
  // The first and last treads also fill the strips between the corner rays and the open edge.
  const treadAngles = count => Array.from({ length: count + 1 }, (_, i) =>
    i === 0 ? entry : i === count ? TAU - entry : corners[0] + (corners[3] - corners[0]) * i / count)
  const samples = (a, b) => [...Array.from({ length: 7 }, (_, i) => a + (b - a) * i / 6), ...corners.filter(c => c > a + 1e-6 && c < b - 1e-6)].sort((x, y) => x - y)

  const flights = floors.slice(1).map((to, i) => {
    const from = floors[i], rise = to.elev - from.elev, risers = Math.max(2, Math.ceil(rise / .185 - 1e-9))
    return { from: from.level, to: to.level, room: from.room, base: from.elev, rise, risers, riser: rise / risers, angles: treadAngles(risers - 1) }
  })
  // A point just outside the well is walled when no room of this flight's storeys continues there.
  const walled = (index, [x, z]) => [floors[index], floors[index + 1]].every(f => {
    const room = project.rooms.find(r => r.id === f.room)
    return !containsWell(room, rect) || !pointInPolygon(x, z, roomContour(room))
  }) && containsWell(project.rooms.find(r => r.id === floors[index].room), rect)
  /** 顶层梯口一侧（v 的正负）若紧挨着一面墙，返回墙面到梯井边的距离，否则为 null。露台无洞口的边是栏杆，不算墙。 */
  const wallBeside = sign => {
    const { level } = floors.at(-1), a = local(edge - depth, sign * half), b = local(edge, sign * half), beyond = local(0, sign * (half + 1))
    const axis = Math.abs(a[0] - b[0]) < 1e-6 ? 0 : 1, away = Math.sign(beyond[axis] - a[axis]), u = 1 - axis
    const [lo, hi] = [a[u], b[u]].sort((p, q) => p - q)
    const gaps = project.rooms.filter(r => roomLevel(r) === level).flatMap(r => roomWalls(r).filter(w =>
      Math.abs(w.dir[axis]) < 1e-6 && !r.openWalls?.includes(w.index) && (r.kind !== 'terrace' || r.openings?.some(o => o.wall === w.index)) &&
      Math.min(w.a[u], w.b[u]) <= lo + .15 && Math.max(w.a[u], w.b[u]) >= hi - .15).map(w => (w.a[axis] - a[axis]) * away))
    const gap = Math.min(...gaps.filter(g => g > -1e-6))
    const strip = local(edge - depth / 2, sign * (half + gap / 2))
    // 墙与梯井之间若是房间，人会走到梯口边，仍要护栏。
    return gap < .5 && !(gap > .01 && project.rooms.some(r => roomLevel(r) === level && pointInPolygon(...strip, roomContour(r)))) ? gap : null
  }
  return { walled, wallBeside, round, rect, center: [cx, cz], facing, upSide: sideOf(-dir), dir, edge, depth, half, local, rElev, rIn, floors, flights, at, reach, samples,
    style: { stair: layout.stairStyle || 'curved_smooth', elevator: layout.elevatorStyle || 'bronze-cylinder', rail: layout.railStyle || 'glass_bronze', tread: layout.stairTread || 'wood', led: layout.ledTreads !== false } }
}

/** 按楼层返回构件 [{ level, room, parts: [{ material, positions }] }]。positions 为三角面顶点。 */
export function stairParts(core) {
  const { dir, edge, depth, half, local, rElev, rIn, floors, flights, at, reach, samples, style } = core
  const curved = style.stair === 'curved_glass', panel = style.elevator === 'bronze-panel'
  const metal = style.elevator === 'black-cylinder' ? 'dark' : curved || panel ? 'bronze' : 'metal'
  const body = curved ? style.tread : 'plaster'
  return floors.map((floor, index) => {
    const buckets = new Map()
    const wash = { material: 'wash', positions: [], alphas: [] }
    const glow = (points, alphas) => { for (const i of [0, 1, 2, 0, 2, 3]) { wash.positions.push(...points[i]); wash.alphas.push(alphas[i]) } }
    const quad = (material, a, b, c, d) => {
      if (!buckets.has(material)) buckets.set(material, [])
      buckets.get(material).push(...a, ...b, ...c, ...a, ...c, ...d)
    }
    // Solid between two radii along a list of angles.
    const sector = (material, angles, inner, outer, top, bottom) => {
      const ring = angles.map(s => {
        const [ix, iz] = at(s, inner(s)), [ox, oz] = at(s, outer(s)), t = top(s), b = bottom(s)
        return { it: [ix, t, iz], ot: [ox, t, oz], ib: [ix, b, iz], ob: [ox, b, oz] }
      })
      for (let i = 1; i < ring.length; i++) {
        const p = ring[i - 1], q = ring[i]
        quad(material, p.it, p.ot, q.ot, q.it)
        quad(material, p.ib, q.ib, q.ob, p.ob)
        quad(material, p.ib, p.it, q.it, q.ib)
        quad(material, p.ob, q.ob, q.ot, p.ot)
      }
      for (const e of [ring[0], ring.at(-1)]) quad(material, e.ib, e.ob, e.ot, e.it)
    }
    // Upright panel or sloped bar following plan points [x, y, z], centred on its thickness.
    const ribbon = (material, points, thick, low, high) => {
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]], length = Math.hypot(b[0] - a[0], b[2] - a[2])
        if (length < 1e-6) continue
        const nx = -(b[2] - a[2]) / length * thick / 2, nz = (b[0] - a[0]) / length * thick / 2
        const v = (p, side, y) => [p[0] + side * nx, p[1] + y, p[2] + side * nz]
        for (const side of [-1, 1]) quad(material, v(a, side, low), v(b, side, low), v(b, side, high), v(a, side, high))
        quad(material, v(a, -1, high), v(b, -1, high), v(b, 1, high), v(a, 1, high))
        quad(material, v(a, -1, low), v(a, 1, low), v(b, 1, low), v(b, -1, low))
        // 连续玻璃只封两端，否则每段接缝都会透出竖线。
        for (const p of material === 'glass' ? [i === 1 && a, i === points.length - 1 && b].filter(Boolean) : [a, b]) quad(material, v(p, -1, low), v(p, 1, low), v(p, 1, high), v(p, -1, high))
      }
    }
    const post = (x, z, y, height, r = .024) => {
      for (let i = 0; i < 10; i++) {
        const p = [i, i + 1].map(k => [x + r * Math.cos(k * TAU / 10), z + r * Math.sin(k * TAU / 10)])
        quad(metal, [p[0][0], y, p[0][1]], [p[1][0], y, p[1][1]], [p[1][0], y + height, p[1][1]], [p[0][0], y + height, p[0][1]])
        quad(metal, [x, y + height, z], [p[0][0], y + height, p[0][1]], [p[1][0], y + height, p[1][1]], [x, y + height, z])
      }
    }
    // Handrail with its light tucked underneath.
    const rail = points => {
      ribbon(curved ? 'bronze' : 'wood', points, .058, railHeight - .042, railHeight)
      ribbon(metal, points, .034, railHeight - .06, railHeight - .042)
      if (style.led) ribbon('led', points, .01, railHeight - .063, railHeight - .06)
    }
    const guard = points => {
      if (style.rail === 'solid_plaster') return ribbon('plaster', points, .08, 0, railHeight)
      rail(points)
      if (style.rail === 'glass_bronze') ribbon('glass', points, .012, .02, railHeight - .05)
      else for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[2] - a[2]) / .13))
        for (let k = 0; k <= n; k++) post(a[0] + (b[0] - a[0]) * k / n, a[2] + (b[2] - a[2]) * k / n, a[1] + (b[1] - a[1]) * k / n, railHeight - .04, .009)
      }
      for (const p of [points[0], points.at(-1)]) post(p[0], p[2], p[1], railHeight + .03)
    }

    const flight = flights[index]
    if (flight) {
      const { base, riser, angles } = flight
      const line = i => s => base + riser * (i + (s - angles[i]) / (angles[i + 1] - angles[i]))
      for (let i = 0; i < angles.length - 1; i++) {
        const list = samples(angles[i], angles[i + 1]), top = base + riser * (i + 1), slope = line(i)
        sector(style.tread, list, () => rIn, reach, () => top, () => top - .045)
        // The tread overhangs its riser. A lip at the nosing hides the strip, only the riser lights up.
        const face = angles[i] + nosing, end = Math.min(angles[i + 1] + nosing, angles.at(-1))
        if (style.stair !== 'floating_cantilever') sector(body, samples(face, end), () => rIn, reach, () => top - .046, s => Math.max(base - .13, Math.min(top - .06, slope(s) - .15)))
        if (style.led) {
          sector(style.tread, [angles[i], angles[i] + .008], () => rIn, reach, () => top - .045, () => top - .064)
          sector('led', [angles[i] + .014, angles[i] + .028], () => rIn + .04, s => reach(s) - .04, () => top - .046, () => top - .053)
          const s = face - .003, [ax, az] = at(s, rIn + .03), [bx, bz] = at(s, reach(s) - .03), low = top - riser + .004
          glow([[ax, top - .05, az], [bx, top - .05, bz], [bx, low, bz], [ax, low, az]], [.95, .95, .12, .12])
          const front = Math.max(angles[0], face - .17), [cx1, cz1] = at(front, rIn + .03), [dx1, dz1] = at(front, reach(front) - .03)
          if (i) glow([[ax, low, az], [bx, low, bz], [dx1, low, dz1], [cx1, low, cz1]], [.5, .5, 0, 0])
        }
      }
      // 弧形玻璃梯：圆弧外侧板托住踏步，内外两道弧形玻璃扶手。
      if (curved) {
        const along = r => {
          const out = []
          for (let i = 0; i < angles.length - 1; i++) for (const s of samples(angles[i], angles[i + 1])) {
            const q = r(s)
            if (q * Math.cos(s) <= edge - .02) { const [x, z] = at(s, q); out.push([x, line(i)(s), z]) }
          }
          return out
        }
        const outer = along(() => core.round - .02)
        ribbon(style.tread, outer, .035, -.26, .05)
        guard(along(() => core.round - .05))
        guard(along(() => rIn + .03))
      }
      // Handrail follows the nosing line just inside the well edge.
      const runs = []
      if (!curved) for (let i = 0; i < angles.length - 1; i++) for (const s of samples(angles[i], angles[i + 1])) {
        const y = line(i)(s), r = reach(s), u = r * Math.cos(s), v = -dir * r * Math.sin(s)
        if (u > edge - .02) continue
        const lu = Math.max(edge - depth + .08, Math.min(edge - .05, u)), lv = Math.max(.08 - half, Math.min(half - .08, v))
        // Which side of the well this point runs along, and whether a wall stands there.
        const back = Math.abs(lu - (edge - depth + .08)) < 1e-6, normal = back ? [-1, 0] : [0, Math.sign(lv)]
        const wall = core.walled(index, local(lu + normal[0] * .3, lv + normal[1] * .3))
        const [x, z] = local(lu, lv)
        if (runs.at(-1)?.wall !== wall) runs.push({ wall, points: runs.length ? [runs.at(-1).points.at(-1)] : [], sides: [] })
        const run = runs.at(-1)
        run.points.push([x, y, z])
        run.sides.push([x, y, z, ...local(lu + normal[0] * .075, lv + normal[1] * .075)])
      }
      // A wall carries a bracketed handrail. Anywhere else the open side needs a full guard.
      for (const { wall, points, sides } of runs) {
        if (points.length < 2) continue
        if (!wall) { guard(points); continue }
        rail(points)
        let walked = .3
        for (let i = 0; i < sides.length; i++) {
          const [x, y, z, wx, wz] = sides[i]
          if (i) walked += Math.hypot(x - sides[i - 1][0], z - sides[i - 1][2])
          if (walked >= .55) { ribbon(metal, [[x, y, z], [wx, y, wz]], .016, railHeight - .085, railHeight - .06); walked = 0 }
          if (i && style.led) {
            const [, py, , px, pz] = sides[i - 1], h = railHeight - .07
            glow([[px, py + h, pz], [wx, y + h, wz], [wx, y + h - .42, wz], [px, py + h - .42, pz]], [.6, .6, 0, 0])
          }
        }
      }
    }
    if (index) {
      const on = (u, v) => { const [x, z] = local(u, v); return [x, floor.elev, z] }
      const gap = flight ? null : core.wallBeside(dir)
      if (gap === null) guard([on(edge - depth, dir * half), on(edge, dir * half)])
      else {
        // 梯口紧靠墙：扶手装在墙上，梯井与墙之间的窄缝补成楼面。
        const v = dir * (half + gap - .075), line = [on(edge - depth + .06, v), on(edge, v)], face = dir * (half + gap)
        rail(line)
        const n = Math.max(1, Math.round((depth - .3) / .8))
        for (let i = 0; i <= n; i++) { const u = edge - depth + .2 + (depth - .3) * i / n; ribbon(metal, [on(u, v), on(u, face)], .016, railHeight - .085, railHeight - .06) }
        if (gap > .01) {
          const corner = (u, w, drop) => { const [x, y, z] = on(u, w); return [x, y - drop, z] }, sides = [half * dir, face], ends = [edge - depth, edge]
          quad(style.tread, ...[[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => corner(ends[i], sides[j], 0)))
          quad(style.tread, ...[[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => corner(ends[i], sides[j], .195)))      // 略高于下一层的吊顶面，免得两层重叠
          quad('plaster', corner(ends[0], sides[0], 0), corner(ends[1], sides[0], 0), corner(ends[1], sides[0], .2), corner(ends[0], sides[0], .2))
        }
      }
      // No flight leaves the top floor, so its up side needs a guard as well.
      if (!flight) guard([on(edge, -dir * half), on(edge, -dir * Math.sqrt(Math.max(0, rElev ** 2 - edge ** 2)))])
    }

    if (style.elevator !== 'none') {
      const y0 = floor.elev, y1 = flight ? flight.base + flight.rise : floor.elev + Math.min(floor.height - .2, 2.6)
      const square = style.elevator === 'square-glass'
      const around = square ? Array.from({ length: 5 }, (_, i) => Math.PI / 4 + i * Math.PI / 2) : Array.from({ length: 37 }, (_, i) => i * TAU / 36)
      const r = () => rElev
      if (panel) {
        // 古铜实板井筒：门洞两侧立梃、门楣横带，上下为透光铜板。
        const arc = (a, b, n = 12) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n), q = Math.PI / 4
        sector('bronze', arc(q, TAU - q, 36), () => rElev - .02, r, () => y1, () => y0)
        sector('amber', arc(-q, q), () => rElev - .015, r, () => y1, () => y0 + 2.16)
        sector('liftdoor', arc(-q, q), () => rElev - .015, r, () => y0 + 2.08, () => y0)
        for (const s of [-1, 1]) {
          sector('bronze', arc(s * q - .13, s * q + .13, 4), () => rElev, () => rElev + .035, () => y1, () => y0)
          sector('bronze', arc(s * q * 1.9 - .05, s * q * 1.9 + .05, 3), () => rElev, () => rElev + .02, () => y1, () => y0)
        }
        sector('bronze', around, () => rElev, () => rElev + .045, () => y0 + 2.5, () => y0 + 2.36)
        sector('led', arc(-q * .8, q * .8), () => rElev + .002, () => rElev + .012, () => y0 + 2.355, () => y0 + 2.335)
      } else sector('glass', around, () => rElev - .012, r, () => y1, () => y0)
      sector(metal, around, () => rElev - .03, () => rElev + .03, () => y0 + .1, () => y0)
      sector(metal, around, () => rElev - .03, () => rElev + .03, () => y1, () => y1 - .16)
      if (!panel) for (let k = 0; k < 4; k++) { const [x, z] = at(Math.PI / 4 + k * Math.PI / 2, rElev + .005); post(x, z, y0, y1 - y0) }
      // Landing door on the open edge.
      const door = square ? [-Math.PI / 4, Math.PI / 4] : Array.from({ length: 9 }, (_, i) => -Math.PI / 4 + i * Math.PI / 16)
      sector(metal, door, () => rElev - .02, () => rElev + .03, () => y0 + 2.16, () => y0 + 2.08)
      post(...at(0, rElev + .008), y0, 2.1, .012)
      // One car, parked on the first storey above ground.
      if (floor.level === (floors.find(f => f.level >= 1) || floors[0]).level) {
        const disc = around.map(a => a)
        sector('plaster', disc, () => 0, () => rElev - .05, () => y0 + .13, () => y0 + .08)
        sector('led', disc, () => 0, () => rElev - .07, () => y0 + 2.36, () => y0 + 2.33)
        sector(metal, disc, () => 0, () => rElev - .05, () => y0 + 2.42, () => y0 + 2.37)
      }
    }
    return { level: floor.level, room: floor.room, parts: [...[...buckets].map(([material, positions]) => ({ material, positions })), ...(wash.positions.length ? [wash] : [])] }
  })
}

/** 某层平面图上的踏步线与上下方向。 */
export function stairPlan(core, level) {
  const index = core.floors.findIndex(f => f.level === level)
  if (index < 0) return null
  const up = core.flights[index], down = core.flights[index - 1]
  const lines = (flight, keep) => flight ? flight.angles.slice(1, -1).filter(keep).map(s => [core.at(s, core.rIn), core.at(s, core.reach(s))]) : []
  const { rect, center, dir, edge, depth, half } = core
  const spot = v => core.local((edge - depth) / 2, v * half / 2)
  // Like the source drawing: a full plan on the bottom and top floors, half up and half down in between.
  return {
    rect, center, radius: core.rElev,
    lines: [...lines(up, s => !down || s <= Math.PI), ...lines(down, s => !up || s > Math.PI)],
    labels: [up && { text: '上', to: up.to, at: spot(-dir) }, down && { text: '下', to: down.from, at: spot(dir) }].filter(Boolean)
  }
}

export const stairOptions = {
  stairStyle: ['楼梯款式', [['curved_smooth', '平滑弧底'], ['floating_cantilever', '悬浮踏步'], ['curved_glass', '弧形玻璃木梯']], 'curved_smooth'],
  stairTread: ['踏步材质', [['wood', '木饰面'], ['marble', '浅色奢石'], ['dark', '深色金属']], 'wood'],
  elevatorStyle: ['电梯款式', [['bronze-cylinder', '古铜圆筒'], ['bronze-panel', '古铜实板圆筒'], ['black-cylinder', '黑框圆筒'], ['square-glass', '方形玻璃'], ['none', '只要楼梯']], 'bronze-cylinder'],
  railStyle: ['护栏款式', [['glass_bronze', '玻璃 + 扶手'], ['solid_plaster', '实体弧板'], ['minimal_metal', '细金属栏杆']], 'glass_bronze']
}

/**
 * 放置、移动、旋转或改款式。楼板洞口随之更新，位置不合理时抛错，由调用方在副本上执行。
 * well 为 { x, z, width, depth, facing }，可只给要改的字段。
 */
export function placeStair(project, { well, upSide, ...style } = {}) {
  const layout = (project.render ??= {}).layout ??= {}
  for (const key of ['stairStyle', 'stairTread', 'elevatorStyle', 'railStyle', 'ledTreads']) if (style[key] !== undefined) layout[key] = style[key]
  if (well) layout.stairWell = { ...layout.stairWell, ...well }
  const missing = ['x', 'z', 'width', 'depth'].filter(k => !Number.isFinite(layout.stairWell?.[k]))
  if (missing.length) throw Error('请先指定梯井位置和尺寸：' + missing.join('、'))
  const w = layout.stairWell, inward = ['east', 'west'].includes(w.facing || 'east') ? w.width : w.depth
  for (const k of ['x', 'z', 'width', 'depth']) w[k] = Number(w[k].toFixed(3))
  if (inward < 1.4 || Math.min(w.width, w.depth) < 1.4 || (inward === w.width ? w.depth : w.width) < 2.4) throw Error('梯井过小。朝出入口方向的进深至少 1.4 米，宽至少 2.4 米。')
  if (upSide) {
    if (stairCore(project).upSide !== upSide) layout.stairDirection = layout.stairDirection === 'south-up' ? 'north-up' : 'south-up'
    if (stairCore(project).upSide !== upSide) throw Error('出入口朝' + sides[w.facing || 'east'] + '时，不能从' + sides[upSide] + '侧上楼。')
  }
  clearHoles(project)
  const rect = stairWellRect(project), { floors } = stairCore(project), opened = []
  if (floors.length < 2) throw Error('项目只有一个楼层，无需贯通楼梯。')
  const indoor = project.rooms.filter(r => !['courtyard', 'terrace'].includes(r.kind))
  for (const [i, floor] of floors.entries()) {
    const rooms = indoor.filter(r => roomLevel(r) === floor.level), host = rooms.find(r => containsWell(r, rect))
    const label = formatLevel(floor.level)
    if (!host) {
      const hit = project.rooms.filter(r => roomLevel(r) === floor.level && polygonsOverlap(roomContour(r), rectContour(rect)))
      if (hit.length) throw Error(label + ' 的梯井压到了 ' + hit.map(r => r.name).join('、') + ' 的墙，请换位置或缩小。')
      if (!i) throw Error(label + ' 的梯井不在任何房间内。')
      continue
    }
    if (!i) continue
    const b = roomBounds(host)
    ;(host.voids ??= []).push({ id: holeId, name: '楼梯井', x: Number((rect.x0 - b.x).toFixed(3)), z: Number((rect.z0 - b.z).toFixed(3)), width: w.width, depth: w.depth })
    if (!holesFit(host)) throw Error(label + ' 的梯井须离墙线至少留一点距离，且不能碰到其他洞口。')
    opened.push(host.name)
  }
  return { opened }
}

const holeId = 'stairwell'
function clearHoles(project) {
  for (const r of project.rooms) if (r.voids) {
    r.voids = r.voids.filter(v => v.id !== holeId)
    if (!r.voids.length) delete r.voids
  }
}
export function removeStair(project) {
  clearHoles(project)
  delete project.render?.layout?.stairWell
}

/** 首次放置的建议位置：沿各层都能容纳的范围搜索，优先靠墙。找不到时返回 null。 */
export function suggestStair(project) {
  const boxes = project.rooms.map(roomBounds)
  const x0 = Math.min(...boxes.map(b => b.x)), x1 = Math.max(...boxes.map(b => b.maxX))
  const z0 = Math.min(...boxes.map(b => b.z)), z1 = Math.max(...boxes.map(b => b.maxZ))
  for (const facing of ['east', 'west', 'south', 'north']) {
    const across = ['east', 'west'].includes(facing), width = across ? 1.84 : 3.2, depth = across ? 3.2 : 1.84
    for (let x = x0 + .1; x + width < x1; x += .25) for (let z = z0 + .1; z + depth < z1; z += .25) {
      const trial = structuredClone(project), well = { x, z, width, depth, facing }
      try { placeStair(trial, { well }) } catch { continue }
      return trial.render.layout.stairWell
    }
  }
  return null
}

/** 在副本上摆放。目标位置压墙时，吸附到 0.4 米内最近的可用位置。返回新项目，原项目不变。 */
export function withStair(project, change) {
  const attempt = well => {
    const next = structuredClone(project)
    next.version = 2
    placeStair(next, { ...change, ...(well ? { well } : {}) })
    return next
  }
  try { return attempt(change.well) } catch (error) {
    const base = { ...project.render?.layout?.stairWell, ...change.well }
    if (!change.well || !Number.isFinite(base.x)) throw error
    const offsets = []
    for (let i = -8; i <= 8; i++) for (let j = -8; j <= 8; j++) if (i || j) offsets.push([i * .05, j * .05])
    offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
    for (const [dx, dz] of offsets) try { return attempt({ ...change.well, x: base.x + dx, z: base.z + dz }) } catch { /* try the next spot */ }
    throw error
  }
}
