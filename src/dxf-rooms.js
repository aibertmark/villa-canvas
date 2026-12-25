// 从 CAD 图里围出房间、认出门窗。做法：把墙线连成网，墙的断口补上，再看围成了哪些面。
// 细长的面是墙，宽的面是房间。最后把房间边界挪到墙的中线，相邻房间就共用一条边。
import { readDxf } from './dxf-read.js'
import { isSimplePolygon, pointInPolygon, polygonsOverlap, signedArea } from './geometry.js'
import { kindOf, roomWord } from './dxf.js'

const NOT_WALL = /dim|标注|尺寸|text|文字|axis|grid|轴|dote|void|挑空|hatch|填充|furn|家具|家私|洁具|厨具|sofa|plant|绿化|植物|天花|吊顶|ceil|灯|light|elec|水电|插座|开关|sanit|defpoints|frame|图框|title|stair|楼梯|地面|铺|floor|pave|leader|引线|索引|完成面|虚线/i
const WALL = /wall|墙|column|柱|balcon|阳台|栏杆|parapet/i
const DOOR = /door|门(?!牌)|^[FHSTB]?L?M[-_]?\d/i, WINDOW = /window|(?:^|[^a-z])win(?:$|[^a-z])|窗|^[TB]?L?C[-_]?\d/i
const CODE = /^([FHSTB]?L?M|[TBG]?L?C|MC|MLC)[-_]?(\d{2})(\d{2})[a-z]?'?$/i
const THIN = .42, WIDEST = 6.2, OPEN_WIDEST = 2.4

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], dot = (a, b) => a[0] * b[0] + a[1] * b[1], cross = (a, b) => a[0] * b[1] - a[1] * b[0]
const len = a => Math.hypot(a[0], a[1]), dist = (a, b) => len(sub(a, b)), mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], along = (p, d, t) => [p[0] + d[0] * t, p[1] + d[1] * t]
const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l] }
const fix = v => Math.round(v * 1000) / 1000
/** 点到线段的位置 t（米）和侧向距离。 */
const locate = (p, a, d) => { const v = sub(p, a); return { t: dot(v, d), off: cross(d, v) } }

/** 按位置分格存放，查附近的图形时不用逐个比较。spot 给出图形的点。 */
function grid(items, spot, size = 1) {
  const cells = new Map(), at = v => Math.floor(v / size)
  const cover = (pts, pad, visit) => { const b = boxOf(pts); for (let i = at(b[0] - pad); i <= at(b[2] + pad); i++) for (let j = at(b[1] - pad); j <= at(b[3] + pad); j++) visit(i * 1e5 + j) }
  for (const item of items) cover(spot(item), 0, k => { cells.has(k) ? cells.get(k).push(item) : cells.set(k, [item]) })
  return (pts, pad = 0) => { const out = new Set(); cover(pts, pad, k => { for (const item of cells.get(k) || []) out.add(item) }); return [...out] }
}
/** 线段连成网：交叉处断开，靠得很近的端点并成一个。 */
function weave(segs, tol = .012) {
  const verts = [], cells = new Map(), key = (i, j) => i + ',' + j
  const vertex = p => {
    const i = Math.floor(p[0] / tol), j = Math.floor(p[1] / tol)
    let best = -1, near = tol
    for (let u = i - 1; u <= i + 1; u++) for (let v = j - 1; v <= j + 1; v++) for (const n of cells.get(key(u, v)) || []) if (dist(verts[n], p) < near) { near = dist(verts[n], p); best = n }
    if (best >= 0) return best
    verts.push(p)
    const k = key(i, j)
    cells.has(k) ? cells.get(k).push(verts.length - 1) : cells.set(k, [verts.length - 1])
    return verts.length - 1
  }
  const rows = segs.map((s, n) => ({ ...s, n, d: unit(sub(s.b, s.a)), l: dist(s.a, s.b), cuts: [0], lo: Math.min(s.a[0], s.b[0]) - tol, hi: Math.max(s.a[0], s.b[0]) + tol, low: Math.min(s.a[1], s.b[1]) - tol, high: Math.max(s.a[1], s.b[1]) + tol })).sort((a, b) => a.lo - b.lo)
  for (const r of rows) r.cuts.push(r.l)
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length && rows[j].lo <= rows[i].hi; j++) {
    const p = rows[i], q = rows[j]
    if (q.low > p.high || q.high < p.low) continue
    for (const [s, o] of [[p, q], [q, p]]) for (const e of [o.a, o.b]) { const { t, off } = locate(e, s.a, s.d); if (Math.abs(off) < tol && t > 0 && t < s.l) s.cuts.push(t) }
    const turn = cross(p.d, q.d)
    if (Math.abs(turn) < 1e-3) continue
    const v = sub(q.a, p.a), t = cross(v, q.d) / turn, u = cross(v, p.d) / turn
    if (t > -tol && t < p.l + tol && u > -tol && u < q.l + tol) { p.cuts.push(Math.min(p.l, Math.max(0, t))); q.cuts.push(Math.min(q.l, Math.max(0, u))) }
  }
  const edges = new Map()
  for (const r of rows) {
    let last = -1
    for (const t of r.cuts.sort((a, b) => a - b)) {
      const v = vertex(along(r.a, r.d, t))
      if (last >= 0 && v !== last) { const k = last < v ? key(last, v) : key(v, last), e = edges.get(k); if (!e) edges.set(k, { u: last, v, from: r.n, bridge: r.bridge }); else { e.from = Math.min(e.from, r.n); if (r.bridge === undefined) e.bridge = undefined } }
      last = v
    }
  }
  return { verts, edges: [...edges.values()] }
}

/** 围成的面。没有接上的线头先剪掉。每个面带外圈、宽度，以及里面的孤岛。 */
function faces({ verts, edges }) {
  let kept = edges
  for (;;) {
    const degree = new Map()
    for (const e of kept) for (const v of [e.u, e.v]) degree.set(v, (degree.get(v) || 0) + 1)
    const next = kept.filter(e => degree.get(e.u) > 1 && degree.get(e.v) > 1)
    if (next.length === kept.length) break
    kept = next
  }
  const fan = new Map(), half = []
  for (const e of kept) for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) {
    const h = { a, b, e, angle: Math.atan2(verts[b][1] - verts[a][1], verts[b][0] - verts[a][0]) }
    half.push(h)
    fan.has(a) ? fan.get(a).push(h) : fan.set(a, [h])
  }
  for (const list of fan.values()) list.sort((p, q) => p.angle - q.angle)
  for (let i = 0; i < half.length; i += 2) { half[i].twin = half[i + 1]; half[i + 1].twin = half[i] }
  const cycles = []
  for (const start of half) if (!start.cycle) {
    const cycle = { hs: [] }
    for (let h = start; !h.cycle; ) { h.cycle = cycle; cycle.hs.push(h); const list = fan.get(h.b); h = list[(list.indexOf(h.twin) + list.length - 1) % list.length] }
    cycle.pts = cycle.hs.map(h => verts[h.a])
    cycle.area = signedArea(cycle.pts)
    cycle.box = boxOf(cycle.pts)
    cycle.round = cycle.hs.reduce((n, h) => n + dist(verts[h.a], verts[h.b]), 0)
    cycles.push(cycle)
  }
  const solid = cycles.filter(c => c.area > 1e-6).map(c => Object.assign(c, { holes: [] }))
  // 每一片连通的线网有一个外圈，找到包住它的最小的面。
  for (const rim of cycles.filter(c => c.area < -1e-6)) {
    const p = rim.pts[0], mine = new Set(rim.pts), host = solid.filter(f => f.area > -rim.area && boxed(p, f.box, 1e-6) && !f.pts.some(q => mine.has(q)) && pointInPolygon(...p, f.pts)).sort((a, b) => a.area - b.area)[0]
    if (host) host.holes.push(rim)
  }
  for (const f of solid) {
    f.net = f.area + f.holes.reduce((n, h) => n + h.area, 0)
    f.width = 2 * f.net / (f.round + f.holes.reduce((n, h) => n + h.round, 0))
    f.thin = f.width < THIN || f.net < .25
  }
  // 每条线两边的两个半边。
  const sided = new Map()
  for (const h of half) sided.has(h.e) ? sided.get(h.e).push(h) : sided.set(h.e, [h])
  return { solid, half, kept, pair: e => sided.get(e) || [] }
}

/** 断口两边的线索：开门弧线、窗线、图块名和 M0921、C1515 这类编号。 */
function evidence(p, q, marks, t = .24) {
  const g = dist(p, q), d = unit(sub(q, p)), m = mid(p, q), out = {}
  const code = marks.codes.filter(c => dist(c.at, m) < Math.max(1, g / 2 + .5) && Math.abs(c.width - g) < Math.max(.12, g * .15)).sort((a, b) => dist(a.at, m) - dist(b.at, m))[0]
  const arcs = marks.arcs.filter(a => a.r > .3 && a.r < 1.6 && a.sweep > 40 && a.sweep < 100 && a.r > g * .35 && a.r < g * 1.2 && Math.min(dist(a.c, p), dist(a.c, q)) < Math.max(.3, t))
  const inside = c => { const { t: s, off } = locate(c, p, d); return s > -.1 && s < g + .1 && Math.abs(off) < t + .25 }
  const box = marks.boxes.find(b => inside(mid(b.corners[0], b.corners[2])) || b.corners.some((c, i) => { const e = b.corners[(i + 1) % 4], l = dist(c, e); return inside(c) && inside(e) && l > g * .35 && l < g * 1.2 && Math.abs(dot(unit(sub(e, c)), d)) > .99 }))
  const lines = marks.seek([p, q], t).filter(s => { if (Math.abs(dot(unit(sub(s.b, s.a)), d)) < .995) return false; const u = locate(s.a, p, d), v = locate(s.b, p, d); return Math.abs(u.off) < (s.own ? t * .3 : t / 2 + .06) && Math.min(u.t, v.t) > -.15 && Math.max(u.t, v.t) < g + .15 && Math.min(g, Math.max(u.t, v.t)) - Math.max(0, Math.min(u.t, v.t)) > g * .6 })
  // 单扇门的弧线半径和洞口差不多宽，对开门、子母门是两条弧线加起来。旁边墙上那扇门的弧线不算。
  const swept = arcs.reduce((n, a) => n + a.r, 0)
  if (arcs.length && (swept < g * .8 || arcs.length === 1 && arcs[0].r < g * .8)) arcs.length = 0
  if (arcs.length) Object.assign(out, { kind: 'door', arcs })
  else if (box?.kind === 'door') out.kind = 'door'
  else if (lines.length || box) Object.assign(out, { kind: 'window', faint: !box && lines.every(s => s.own) })
  if (code) Object.assign(out, { kind: out.arcs ? 'door' : code.kind, height: code.height, faint: false })
  return out.kind ? out : null
}

/** 墙的断口：墙端面沿墙的方向望过去，对面是另一个墙端或一面墙。 */
function gaps(net, segs, marks) {
  const { verts, edges } = net, fan = new Map()
  for (const e of edges) for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) { const row = { to: b, d: unit(sub(verts[b], verts[a])) }; fan.has(a) ? fan.get(a).push(row) : fan.set(a, [row]) }
  const has = (v, d) => fan.get(v)?.some(r => dot(r.d, d) > .999)
  /** 从 v 顺着 d 的直线有多长。墙端后面要真有一段墙，不能只是窗边的小折角。 */
  const reach = (v, d) => { const from = v; for (let n = 0; n < 40; n++) { const next = fan.get(v)?.find(k => dot(k.d, d) > .999); if (!next) break; v = next.to } return dist(verts[from], verts[v]) }
  const caps = [], loose = []
  for (const [u, rows] of fan) {
    for (const r of rows) {
      const d = [-r.d[0], -r.d[1]], free = !has(u, d)
      const before = caps.length
      for (const n of rows) if (Math.abs(dot(n.d, d)) < .02 && cross(d, n.d) > 0) {
        // 沿端面走到墙的另一条边。有门槛线的，墙可以只断开一面。端面可能被窗线分成几段。
        for (let v = n.to, step = 0; step < 8 && dist(verts[u], verts[v]) < .46; step++) {
          if (has(v, r.d) && (free || !has(v, d)) && Math.min(reach(u, r.d), reach(v, r.d)) > dist(verts[u], verts[v]) * .4) { caps.push({ u: verts[u], v: verts[v], d }); break }
          const next = fan.get(v).find(k => dot(k.d, n.d) > .999)
          if (!next) break
          v = next.to
        }
      }
      if (free && caps.length === before) loose.push({ u, d, bare: rows.length === 1 })
    }
  }
  const used = new Set()
  const ends = grid(loose, p => [verts[p.u]])
  for (const p of loose) for (const q of ends([verts[p.u]], .5)) if (p !== q && !used.has(p) && !used.has(q) && dot(p.d, q.d) > .999) {
    const v = sub(verts[q.u], verts[p.u]), l = len(v)
    if (l > .04 && l < .46 && Math.abs(dot(v, p.d)) < .05 && cross(p.d, v) > 0) { caps.push({ u: verts[p.u], v: verts[q.u], d: p.d, bare: true }); used.add(p).add(q) }
  }
  const capped = grid(caps, c => [c.u, c.v])
  for (const p of loose) if (p.bare && !used.has(p) && !capped([verts[p.u]], .05).some(c => dist(c.u, verts[p.u]) < .02 || dist(c.v, verts[p.u]) < .02)) caps.push({ u: verts[p.u], v: verts[p.u], d: p.d, bare: true })
  for (const c of caps) Object.assign(c, { m: mid(c.u, c.v), t: dist(c.u, c.v) })
  const walls = grid(segs, s => [s.a, s.b]), facers = grid(caps, c => [c.m])
  /** 从 p 沿 d 看到的第一面横着的墙。 */
  const hit = (p, d, most) => {
    let best = null
    for (const s of walls([p, along(p, d, most)], .01)) {
      const e = sub(s.b, s.a), turn = cross(d, e)
      if (Math.abs(turn) < 1e-6 || Math.abs(turn) / len(e) < .5) continue
      const v = sub(s.a, p), t = cross(v, e) / turn, k = cross(v, d) / turn
      if (t > .03 && t < (best?.t ?? most) && k > -1e-3 && k < 1 + 1e-3) best = { t, s }
    }
    return best
  }
  const found = [], done = new Set()
  for (const c of caps) {
    if (done.has(c)) continue
    const wall = hit(c.m, c.d, WIDEST + .1)
    const facing = facers([c.m, along(c.m, c.d, WIDEST)], .15).filter(o => o !== c && !done.has(o) && dot(o.d, c.d) < -.999).map(o => ({ o, ...locate(o.m, c.m, c.d) })).filter(r => r.t > .35 && r.t < WIDEST && Math.abs(r.off) < .12 && (!wall || r.t < wall.t + .03)).sort((a, b) => a.t - b.t)[0]
    const g = facing?.t ?? wall?.t
    if (!g || g < .35) continue
    const end = along(c.m, c.d, g), why = evidence(c.m, end, marks, Math.max(c.t, facing?.o.t || 0, .1))
    if (!why && (!facing || g > OPEN_WIDEST || !c.t)) continue
    const bridge = found.length, add = (a, b) => dist(a, b) > .005 && segsOut.push({ a, b, bridge })
    const segsOut = []
    for (const p of c.t ? [c.u, c.v] : [c.u]) {
      if (facing) {
        const land = along(p, c.d, dot(sub(facing.o.m, p), c.d)), corner = dist(facing.o.u, land) < dist(facing.o.v, land) ? facing.o.u : facing.o.v
        add(p, land); if (facing.o.t) add(land, corner)
      } else { const own = hit(p, c.d, g + .5); if (own) add(p, along(p, c.d, own.t)) }
    }
    if (c.bare && c.t) add(c.u, c.v)
    if (facing?.o.bare && facing.o.t) add(facing.o.u, facing.o.v)
    done.add(c); if (facing) done.add(facing.o)
    found.push({ p: c.m, q: end, why, segs: segsOut })
  }
  return found
}

/** 边界整理成一条条直边：接起来的合并，几厘米的小台阶抹平。 */
function sides(pts, stubs = []) {
  let list = pts.map((a, i) => { const b = pts[(i + 1) % pts.length]; return { a, b, d: unit(sub(b, a)), l: dist(a, b), base: a, best: dist(a, b) } }).filter(e => e.l > 1e-6)
  const join = (p, q) => ({ a: p.a, b: q.b, ...(p.best >= q.best ? { d: p.d, base: p.base, best: p.best } : { d: q.d, base: q.base, best: q.best }), l: p.l + q.l })
  const same = (p, q, off) => dot(p.d, q.d) > .9998 && Math.abs(locate(q.base, p.base, p.d).off) < off
  for (let changed = true; changed && list.length > 3; ) {
    changed = false
    for (let i = 0; i < list.length; i++) { const j = (i + 1) % list.length; if (same(list[i], list[j], .012)) { list[i] = join(list[i], list[j]); list.splice(j, 1); changed = true; break } }
    if (changed) continue
    const n = list.length
    for (const i of list.map((_, i) => i).filter(i => list[i].l < .32).sort((a, b) => list[a].l - list[b].l)) {
      const at = k => (i + k + n) % n, [w, p, q, z] = [-2, -1, 1, 2].map(k => list[at(k)]), gone = (...ks) => { const out = new Set(ks.map(at)); list = list.filter((_, k) => !out.has(k)); changed = true }
      if (list[i].l < .13 && n > 4 && same(p, q, .13)) { list[at(-1)] = join(p, q); gone(0, 1) }
      else if (list[i].l < .13 && n > 3 && Math.abs(cross(p.d, q.d)) > .3) gone(0)
      // 伸进房间的一截墙，两面都在同一个房间里，单独记成隔墙。
      else if (n > 6 && dot(p.d, q.d) < -.999 && same(w, z, .13) && Math.abs(p.l - q.l) < .13 && p.l > .15) {
        stubs.push({ a: mid(p.a, q.b), b: mid(p.b, q.a), t: list[i].l }); list[at(-2)] = join(w, z); gone(-1, 0, 1, 2)
      }
      if (changed) break
    }
  }
  for (const e of list) for (const axis of [[1, 0], [0, 1], [-1, 0], [0, -1]]) if (dot(e.d, axis) > .99998) e.d = axis
  return list
}
const meet = (p, q) => { const turn = cross(p.d, q.d); if (Math.abs(turn) < .02) return null; return along(p.at, p.d, cross(sub(q.at, p.at), q.d) / turn) }

/** 一组墙线围成的房间。marks 是门窗线索，texts 是图上的文字。 */
function enclose(segs, marks, texts) {
  let net = weave(segs), all = faces(net), cuts = []
  // 只有描边、没有墙厚的图不找断口，免得把走廊两端封上。
  const loose = net.edges.length - all.kept.length
  if (all.solid.some(f => f.thin && f.net > .02) || loose > 1) {
    cuts = gaps(net, segs, marks)
    const kept = new Set(cuts.map((_, i) => i))
    for (;;) {
      net = weave([...segs, ...cuts.flatMap((c, i) => kept.has(i) ? c.segs : [])])
      all = faces(net)
      // 没有门窗线索的断口，只有两边各有房间名时才当成垭口，否则两边是同一个空间。
      const named = f => f && texts.some(t => t.room && inFace(t.at, f))
      const drop = [...kept].filter(i => !cuts[i].why).filter(i => {
        const c = cuts[i], n = unit([-(c.q[1] - c.p[1]), c.q[0] - c.p[0]]), m = mid(c.p, c.q)
        const [a, b] = [1, -1].map(k => all.solid.filter(f => !f.thin && inFace(along(m, n, k * .5), f))[0])
        return !(a && b && a !== b && named(a) && named(b))
      })
      if (!drop.length) break
      for (const i of drop) kept.delete(i)
    }
    cuts = cuts.filter((_, i) => kept.has(i))
  }
  // 双线墙的图里，两边都是房间的单线不是墙，是家具、地面分界之类，去掉。
  const wide = e => { const pair = all.pair(e); return pair.length === 2 && pair.every(h => h.cycle.holes && !h.cycle.thin) }
  const sizes = all.kept.reduce((n, e) => { const l = dist(net.verts[e.u], net.verts[e.v]); return wide(e) ? [n[0] + l, n[1]] : [n[0], n[1] + (all.pair(e).some(h => h.cycle.thin) ? l : 0)] }, [0, 0])
  const doubled = sizes[1] > sizes[0]
  for (let i = 0; doubled && i < 6; i++) {
    const keep = all.kept.filter(e => !wide(e))
    if (keep.length === all.kept.length) break
    all = faces({ verts: net.verts, edges: keep })
  }
  const label = f => texts.filter(t => t.room && inFace(t.at, f))
  let rooms = all.solid.filter(f => !f.thin && f.net > .6)
  // 真正的房间贴着墙。双线墙的图里，四周都不是墙的小圈是家具，写在上面的字算外面那间的。
  const walled = f => { let on = 0, sum = 0; for (const h of f.hs) { const l = dist(net.verts[h.e.u], net.verts[h.e.v]); sum += l; if (all.pair(h.e).some(k => k !== h && k.cycle.thin)) on += l } return on > sum * .2 }
  if (doubled) rooms = rooms.filter(f => walled(f) || !rooms.some(g => g !== f && g.area > f.area && boxed(f.pts[0], g.box, 1e-6) && pointInPolygon(...inner(f.pts), g.pts)))
  for (const f of rooms) f.holes = f.holes.filter(h => rooms.some(g => g !== f && pointInPolygon(...inner(g.pts), h.pts)))
  for (const f of rooms) f.labels = label(f)
  // 图框这类包着整套房子的大圈不是房间。房间里没有名字的小圈是家具。
  const within = (f, g) => f !== g && g.area > f.area && boxed(f.pts[0], g.box, 1e-6) && pointInPolygon(...inner(f.pts), g.pts)
  const inside = new Map(rooms.map(f => [f, rooms.filter(g => within(f, g))]))
  const rings = rooms.filter(g => rooms.some(f => inside.get(f).includes(g) && (f.labels.length || f.net >= 6)))
  rooms = rooms.filter(f => !rings.includes(f) && !inside.get(f).some(g => !rings.includes(g)))
  const shafts = rooms.filter(f => !f.labels.length && f.net < 1.2)
  rooms = rooms.filter(f => !shafts.includes(f)).sort((a, b) => Math.min(...a.hs.map(h => h.e.from)) - Math.min(...b.hs.map(h => h.e.from)))
  const seams = doubled ? panes(net, all, cuts) : []
  return { rooms, cuts, doubled, seams, shafts: shafts.length, rings: rings.filter(f => f.labels.some(t => !rooms.some(r => inFace(t.at, r)))) }
}
/** 夹在两道墙端线之间、顺着墙走的短线是窗。通长的墙中线，和两个断口之间墙垛里的中线不算。 */
function panes({ verts }, all, cuts) {
  const thin = new Set(all.kept.filter(e => e.bridge === undefined && all.pair(e).every(h => h.cycle.thin))), fan = new Map()
  for (const e of all.kept) for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) { const row = { e, to: b, d: unit(sub(verts[b], verts[a])) }; fan.has(a) ? fan.get(a).push(row) : fan.set(a, [row]) }
  const run = (v, d, ok = () => true) => { for (let n = 0; n < 60; n++) { const next = fan.get(v)?.find(k => dot(k.d, d) > .999 && ok(k.e)); if (!next) break; v = next.to } return v }
  const jamb = (v, d) => { const n = [-d[1], d[0]], a = run(v, n), b = run(v, [-n[0], -n[1]]); return a !== v && b !== v && dist(verts[a], verts[b]) < .5 }
  const out = []
  for (const e of thin) {
    const d = unit(sub(verts[e.v], verts[e.u])), a = run(e.u, [-d[0], -d[1]], k => thin.has(k)), b = run(e.v, d, k => thin.has(k)), [p, q] = [verts[a], verts[b]]
    if (dist(p, q) > .4 && jamb(a, d) && jamb(b, d) && !cuts.some(c => [c.p, c.q].some(k => dist(k, p) < .25 || dist(k, q) < .25))) out.push({ a: p, b: q })
  }
  return out
}
const inFace = (p, f) => boxed(p, f.box, 1e-6) && pointInPolygon(...p, f.pts) && !f.holes.some(h => pointInPolygon(...p, h.pts))
/** 多边形里的一个点。 */
function inner(pts) {
  const orient = Math.sign(signedArea(pts))
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length], d = unit(sub(b, a)); for (const k of [.05, .005]) { const p = along(mid(a, b), [-d[1] * orient, d[0] * orient], k); if (pointInPolygon(...p, pts)) return p } }
  return pts[0]
}

/** 房间边界从墙面挪到墙中线。隔着一道墙的两条边并成同一条线。 */
function centre(rooms) {
  const walls = rooms.flatMap(room => {
    room.stubs = []
    room.sides = sides(room.pts, room.stubs)
    return room.sides.map(s => { const n = [s.d[1], -s.d[0]]; return Object.assign(s, { room, n, group: null }) })
  })
  // 面的外圈是逆时针，外侧在行进方向的右手边。
  const pairs = []
  for (let i = 0; i < walls.length; i++) for (let j = i + 1; j < walls.length; j++) {
    const p = walls[i], q = walls[j]
    if (p.room === q.room || dot(p.d, q.d) > -.9995) continue
    const u = locate(q.a, p.a, p.d), v = locate(q.b, p.a, p.d), gap = dot(sub(mid(q.a, q.b), p.base), p.n), over = Math.min(dist(p.a, p.b), Math.max(u.t, v.t)) - Math.max(0, Math.min(u.t, v.t))
    if (gap > -.02 && gap < .52 && over > .1) pairs.push({ p, q, gap: Math.max(0, gap), over })
  }
  const real = pairs.filter(k => k.gap > .03).sort((a, b) => a.gap - b.gap), total = real.reduce((n, k) => n + k.over, 0)
  let sum = 0
  const thick = real.find(k => (sum += k.over) >= total / 2)?.gap || 0
  const loose = []
  for (const k of pairs.sort((a, b) => b.over - a.over)) {
    const at = dot(k.p.base, k.p.n) + k.gap / 2, mine = [k.p.group, k.q.group].filter((g, i, l) => g && l.indexOf(g) === i)
    // 同一组用同一个法线方向记位置。
    const place = g => dot(g.n, k.p.n) > 0 ? at : -at
    const marks = mine.flatMap(g => g.marks.map(m => mine[0] === g ? m : { at: dot(g.n, mine[0].n) > 0 ? m.at : -m.at, w: m.w })), here = { at: mine.length ? place(mine[0]) : at, w: k.over }, spread = [...marks, here].map(m => m.at)
    if (Math.max(...spread) - Math.min(...spread) > .13) { if (k.p.group !== k.q.group) loose.push(k); continue }
    const group = { n: mine[0]?.n || k.p.n, marks: [...marks, here], walls: [...new Set([...mine.flatMap(g => g.walls), k.p, k.q])] }
    for (const w of group.walls) w.group = group
  }
  for (const w of walls) {
    if (w.group) {
      const g = w.group
      if (!g.line) { const lead = g.walls.toSorted((a, b) => b.best - a.best)[0], sign = dot(g.n, lead.n) > 0 ? 1 : -1, off = g.marks.reduce((n, m) => n + m.at * m.w, 0) / g.marks.reduce((n, m) => n + m.w, 0) * sign; g.line = { d: lead.d, at: snap(lead, off) } }
      Object.assign(w, { at: g.line.at, axis: g.line.d })
    } else Object.assign(w, { at: snap(w, dot(w.base, w.n) + thick / 2), axis: w.d })
  }
  for (const room of rooms) {
    const ring = room.sides.map((s, i) => meet({ d: room.sides.at(i - 1).axis, at: room.sides.at(i - 1).at }, { d: s.axis, at: s.at }))
    const plain = room.sides.map((s, i) => meet({ d: room.sides.at(i - 1).d, at: room.sides.at(i - 1).base }, { d: s.d, at: s.base }))
    const good = c => c.every(Boolean) && c.length >= 3 && c.length <= 64 && isSimplePolygon(c) && signedArea(c) > 0
    room.contour = good(ring) && Math.abs(signedArea(ring) - room.area) < room.round * .3 ? ring : good(plain) ? plain : null
    room.rough = room.contour !== ring
  }
  return { thick, loose }
}
/** 线上的一点。横平竖直的线取整到毫米，斜线不取整，免得共用边对不上。 */
function snap(side, off) {
  const { n, base } = side, straight = Math.abs(n[0]) === 1 || Math.abs(n[1]) === 1
  if (!straight) return along(base, n, off - dot(base, n))
  return n[0] ? [fix(off * n[0]), base[1]] : [base[0], fix(off * n[1])]
}

/** 门窗落到房间的墙上。一个门洞只记一次，程序会自动带到隔壁。 */
function fit(rooms, found, height) {
  const placed = [], lost = [], used = new Set(), miss = o => Math.abs((o.why.arcs || []).reduce((n, a) => n + a.r, 0) - dist(o.p, o.q))
  // 有开门弧线的先放，同一条弧线只算给宽度最接近的那个洞口。
  const order = [...found.filter(o => o.why?.arcs).sort((a, b) => miss(a) - miss(b)), ...found.filter(o => !o.why?.arcs)]
  for (const o of order) {
    if (o.why?.arcs?.some(a => used.has(a))) continue
    const d = unit(sub(o.q, o.p)), wide = dist(o.p, o.q)
    if (placed.some(k => { const u = locate(o.p, k.o.p, k.d), v = locate(o.q, k.o.p, k.d); return Math.abs(dot(k.d, d)) > .99 && Math.abs(u.off) < .45 && Math.min(k.wide, Math.max(u.t, v.t)) - Math.max(0, Math.min(u.t, v.t)) > .02 })) continue
    const hosts = rooms.filter(r => r.contour).flatMap(room => {
      const spots = room.sides.map((s, i) => {
        if (Math.abs(dot(s.d, d)) < .995) return null
        const a = room.contour[i], b = room.contour[(i + 1) % room.contour.length], e = unit(sub(b, a)), l = dist(a, b), away = dot(sub(mid(o.p, o.q), s.base), s.n), [u, v] = [o.p, o.q].map(p => dot(sub(p, a), e)).sort((x, y) => x - y)
        const lo = Math.max(0, u), hi = Math.min(l, v)
        return away > -.22 && away < .5 && hi - lo > Math.max(.2, wide * .6) ? { room, wall: i, lo, hi, l, e, a, away: Math.abs(away) } : null
      }).filter(Boolean).sort((x, y) => x.away - y.away)
      return spots.slice(0, 1)
    })
    if (!hosts.length) { lost.push(o); continue }
    // 墙图层里从墙角通到墙角的线，多半是墙的分层线，不当成窗。
    if (o.why?.faint && hosts.some(h => h.lo < .25 && h.l - h.hi < .25)) { lost.push(o); continue }
    const terrace = h => h.room.kind === 'terrace' || h.room.kind === 'courtyard'
    let host = hosts.find(h => !terrace(h)) || hosts[0]
    const swing = o.why?.arcs?.[0]
    if (swing) host = hosts.find(h => inFace(swing.mid, h.room)) || host
    const mate = hosts.find(h => h !== host), row = { id: '', kind: o.why?.kind || 'archway', wall: host.wall, offset: 0, width: 0, height: 0 }
    if (row.kind === 'window' && mate && [host, mate].some(terrace) && host.hi - host.lo > 1.4) Object.assign(row, { kind: 'door', leaf: 'glass', swing: 'none', guess: 'slide' })
    else if (row.kind === 'door' && !swing && mate && [host, mate].some(terrace) && host.hi - host.lo > 1.4) Object.assign(row, { leaf: 'glass', swing: 'none' })
    const near = Math.max(0, host.lo), far = host.hi
    row.offset = fix(Math.ceil(near * 1000 - 1e-6) / 1000); row.width = fix(Math.floor((far - row.offset) * 1000 + 1e-6) / 1000)
    row.height = Math.min(height, row.kind === 'window' ? o.why?.height || 1.5 : row.kind === 'archway' ? height - .3 : o.why?.height || (row.leaf ? 2.3 : 2.1))
    if (row.kind === 'window') { row.sill = row.height > 2 ? 0 : fix(Math.min(.9, height - row.height)); row.assumed = !o.why?.height }
    if (row.kind === 'door' && !row.swing) {
      if (swing) { const at = dot(sub(swing.c, host.a), host.e), end = at > (near + far) / 2, inward = inFace(swing.mid, host.room); row.swing = inward ? end ? 'right' : 'in' : end ? 'out-right' : 'out' } else row.swing = wide > 1.3 ? 'none' : 'in'
    }
    if (row.width < .2 || placed.some(k => k.room === host.room && k.row.wall === row.wall && k.row.offset < row.offset + row.width && row.offset < k.row.offset + k.row.width)) continue
    for (const a of o.why?.arcs || []) used.add(a)
    placed.push({ room: host.room, mate: mate?.room, row, o, d, wide })
  }
  return { placed, lost }
}

/** 墙没有断开的图：门窗画在墙线上面，按开门弧线、图块和墙里的短线找位置。 */
function overlaid(rooms, marks, seams, taken) {
  const out = [], sidesOf = rooms.flatMap(r => r.sides.map(s => ({ ...s, room: r })))
  const wallBy = (p, q) => { const d = unit(sub(q, p)); return sidesOf.find(s => { if (Math.abs(dot(s.d, d)) < .996) return false; const u = locate(p, s.a, s.d), v = locate(q, s.a, s.d), away = dot(sub(mid(p, q), s.base), s.n); return away > -.2 && away < .46 && Math.min(dist(s.a, s.b), Math.max(u.t, v.t)) - Math.max(0, Math.min(u.t, v.t)) > dist(p, q) * .6 }) }
  const free = (p, q) => ![...taken, ...out].some(o => { const d = unit(sub(o.q, o.p)), l = dist(o.p, o.q); if (Math.abs(dot(d, unit(sub(q, p)))) < .99) return false; const u = locate(p, o.p, d), v = locate(q, o.p, d); return Math.abs(u.off) < .45 && Math.min(l, Math.max(u.t, v.t)) - Math.max(0, Math.min(u.t, v.t)) > .1 })
  const doors = []
  const spent = new Set(taken.flatMap(o => o.why?.arcs || []))
  for (const a of marks.arcs) if (!spent.has(a) && a.r > .45 && a.r < 1.5 && a.sweep > 40 && a.sweep < 100) {
    // 弧线两端一头是关门的位置，另一头是门扇打开的位置。关门的位置贴着墙。
    const e = [a.p0, a.p1].map(e => ({ e, s: wallBy(a.c, e) })).filter(k => k.s).map(k => ({ ...k, away: Math.abs(dot(sub(mid(a.c, k.e), k.s.base), k.s.n)) })).sort((x, y) => x.away - y.away)[0]
    if (e) doors.push({ p: a.c, q: e.e, arcs: [a] })
  }
  // 对开门：两扇门的弧线在中间碰头。
  for (let i = 0; i < doors.length; i++) for (let j = i + 1; j < doors.length; j++) if (dist(doors[i].q, doors[j].q) < .1 && dot(unit(sub(doors[i].q, doors[i].p)), unit(sub(doors[j].q, doors[j].p))) < -.99) { doors[i] = { p: doors[i].p, q: doors[j].p, arcs: [...doors[i].arcs, ...doors[j].arcs] }; doors.splice(j, 1); break }
  for (const { p, q, arcs } of doors) if (free(p, q)) out.push({ p, q, why: { ...evidence(p, q, marks), kind: 'door', arcs } })
  for (const b of marks.boxes) {
    const [a, c, e] = b.corners, w = dist(a, c), h = dist(c, e), [p, q] = w >= h ? [mid(a, b.corners[3]), mid(c, e)] : [mid(a, c), mid(e, b.corners[3])]
    if (Math.max(w, h) > .4 && Math.max(w, h) < WIDEST && Math.min(w, h) < .5 && wallBy(p, q) && free(p, q)) out.push({ p, q, why: { ...evidence(p, q, marks), kind: b.kind } })
  }
  for (const s of [...marks.lines.filter(s => s.window && !marks.arcs.some(a => Math.min(dist(a.c, s.a), dist(a.c, s.b)) < .06)), ...seams]) { const l = dist(s.a, s.b); if (l > .4 && l < 4.5 && wallBy(s.a, s.b) && free(s.a, s.b)) out.push({ p: s.a, q: s.b, why: { kind: 'window', faint: seams.includes(s), ...evidence(s.a, s.b, marks) } }) }
  return out
}

/** 一批线按远近分成几张图。同一个文件里常并排放着原始图、平面布置图和天花图。 */
function clusters(segs, apart = 2.5) {
  const cells = new Map(), owner = segs.map((_, i) => i), root = i => { while (owner[i] !== i) i = owner[i] = owner[owner[i]]; return i }
  segs.forEach((s, i) => {
    const steps = Math.ceil(dist(s.a, s.b) / apart) || 1, seen = new Set()
    for (let k = 0; k <= steps; k++) {
      const p = along(s.a, unit(sub(s.b, s.a)), dist(s.a, s.b) * k / steps), x = Math.floor(p[0] / apart), y = Math.floor(p[1] / apart)
      for (let u = x; u <= x + 1; u++) for (let v = y; v <= y + 1; v++) { const c = u + ',' + v; if (seen.has(c)) continue; seen.add(c); if (cells.has(c)) owner[root(i)] = root(cells.get(c)); else cells.set(c, i) }
    }
  })
  const groups = new Map()
  segs.forEach((s, i) => { const r = root(i); groups.has(r) ? groups.get(r).push(s) : groups.set(r, [s]) })
  return [...groups.values()].filter(g => g.length >= 3)
}
const boxOf = list => list.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity])
const boxed = (p, b, m = 0) => p[0] > b[0] - m && p[1] > b[1] - m && p[0] < b[2] + m && p[1] < b[3] + m

const TITLE = /(?:平面|布置|原始|结构|现状|户型|拆改|新建|墙体|天花|顶面|地面|铺装|水电|开关|插座|立面|尺寸)[^\n]{0,8}图|平面布置|[一二三四五六]层平面|\bplan\b/i, MINOR = /天花|顶|地面|铺|水|电|开关|插座|灯|立面|剖|索引/

/** 选单位：先看开门弧线有多大，再看图里写的单位和整张图的跨度。 */
function scaleOf(raw, span) {
  const radii = raw.arcs.filter(a => a.sweep > 40 && a.sweep < 100).map(a => a.r).sort((a, b) => a - b), middle = radii[radii.length >> 1], stated = { 1: .0254, 2: .3048, 4: .001, 5: .01, 6: 1 }[raw.units], guess = span > 500 ? .001 : span > 80 ? .01 : 1
  const fits = s => s && middle * s > .45 && middle * s < 1.5
  if (radii.length > 2) for (const s of [stated, guess, .001, .01, 1, .0254]) if (fits(s)) return s
  return stated && span * stated > 2 && span * stated < 2000 ? stated : guess
}

/**
 * 读 DXF，围出房间并认出门窗。返回可直接导入的 rooms，以及 review：要人核对的地方。
 * 图里有几张平面图时全部列在 plans，默认取房间最全的一张，plan 指定用第几张（从 1 开始）。layers 指定哪些图层是墙。
 */
export function parseDxf(source, { unitScale = null, plan, layers } = {}) {
  const raw = readDxf(source), ends = raw.segs.flatMap(s => [s.a, s.b]).concat(raw.arcs.flatMap(a => a.path)), none = { rooms: [], plans: [], review: [], layers: [], wallLayers: [], thicknessMm: 0 }
  if (raw.foreign && raw.foreign > raw.segs.length / 4) none.review.push({ code: 'foreign', text: `图里有 ${raw.foreign} 个天正等插件的专用对象，这里读不到。请让对方用天正的「图形导出」存成 T3 格式，再另存为 DXF。` })
  if (!ends.length) return { unitGuess: 'm', unitScale: unitScale || 1, lineCount: 0, bounds: null, ...none }
  const box = boxOf(ends), scale = unitScale || scaleOf(raw, Math.max(box[2] - box[0], box[3] - box[1])), unitGuess = { .001: 'mm', .01: 'cm', 1: 'm', .0254: 'inch', .3048: 'ft' }[scale] || 'm'
  const put = ([x, y]) => [(x - box[0]) * scale, (box[3] - y) * scale]
  const segs = raw.segs.map(s => ({ ...s, a: put(s.a), b: put(s.b) })), arcs = raw.arcs.map(a => ({ ...a, c: put(a.c), r: a.r * scale, p0: put(a.p0), p1: put(a.p1), mid: put(a.mid), path: a.path.map(put) }))
  const texts = raw.texts.flatMap(t => { const rows = t.text.split('\n').map(r => r.trim()).filter(Boolean), name = rows.find(r => /\p{L}/u.test(r) && !CODE.test(r)) || ''; return [{ at: put(t.at), rows, name: name.slice(0, 40), room: roomWord(name) }] })
  const kindFor = (...names) => names.some(n => DOOR.test(n || '')) ? 'door' : names.some(n => WINDOW.test(n || '')) ? 'window' : null
  const marks = {
    arcs: arcs.filter(a => a.r < 1.6),
    boxes: raw.boxes.map(b => ({ corners: b.corners.map(put), kind: kindFor(b.name, b.layer) })).filter(b => b.kind),
    codes: texts.flatMap(t => t.rows.map(r => CODE.exec(r)).filter(Boolean).map(m => ({ at: t.at, kind: /M/i.test(m[1]) ? 'door' : 'window', width: Number(m[2]) / 10, height: Number(m[3]) / 10 }))).filter(c => c.width >= .4 && c.height >= .4 && c.height < 4)
  }
  // 弯墙的弧线也算墙线。小弧线是门。
  const lines = [...segs, ...arcs.filter(a => a.r >= 1.6).flatMap(a => a.path.slice(1).map((b, i) => ({ a: a.path[i], b, layer: a.layer, block: a.block })))]
  const names = [...new Set(lines.map(s => s.layer))], opens = n => DOOR.test(n) || WINDOW.test(n), usable = n => !NOT_WALL.test(n) && !opens(n)
  const size = n => lines.reduce((sum, s) => s.layer === n ? sum + dist(s.a, s.b) : sum, 0), named = names.filter(n => WALL.test(n) && !NOT_WALL.test(n) && !/window|窗|门/i.test(n))
  const plainNames = names.filter(usable).sort((a, b) => size(b) - size(a)).slice(0, 8)
  const picks = layers?.length ? [layers] : [named, ...plainNames.map(n => [n]), plainNames].filter(p => p.length).filter((p, i, l) => l.findIndex(q => q.join('\n') === p.join('\n')) === i)

  const tries = []
  let crowded = false
  for (const [order, pick] of picks.entries()) {
    const mine = lines.filter(s => pick.includes(s.layer) && !(s.block && kindFor(s.block))), others = { ...marks, lines: lines.map(s => ({ ...s, own: pick.includes(s.layer), window: !pick.includes(s.layer) && (WINDOW.test(s.layer) || WINDOW.test(s.block || '')) })) }
    // 线特别多时，几厘米的碎线是家具和图案的细节，墙用不到。还是太多就不硬算。
    const groups = clusters(mine).map(group => ({ group: group.length > 4000 ? group.filter(s => dist(s.a, s.b) > .05) : group, area: boxOf(group.flatMap(s => [s.a, s.b])) })).filter(g => g.group.length < 8000 || !(crowded = true)), called = g => texts.some(t => t.room && boxed(t.at, g.area, .5)), some = groups.some(called)
    const plans = groups.filter(g => !some || g.group.length < 4000 || called(g)).map(({ group, area }) => {
      const near = { ...others, lines: others.lines.filter(s => boxed(mid(s.a, s.b), area, 1)), arcs: marks.arcs.filter(a => boxed(a.c, area, 1)), boxes: marks.boxes.filter(b => boxed(b.corners[0], area, 2)), codes: marks.codes.filter(c => boxed(c.at, area, 2)) }, words = texts.filter(t => boxed(t.at, area, .5))
      near.seek = grid(near.lines, s => [s.a, s.b])
      const got = enclose(group, near, words), labels = got.rooms.map(r => new Set(r.labels.map(t => t.name)).size)
      return { ...got, area, near, words, whole: labels.filter(Boolean).length > 1 && words.every(t => !t.room || got.rooms.some(r => inFace(t.at, r))), score: got.rooms.reduce((n, r, i) => n + (labels[i] ? 3 - Math.min(2, (labels[i] - 1) * .5) : r.net > 4 ? .2 : -.2), 0) }
    }).filter(p => p.rooms.length)
    tries.push({ pick, order, plans, score: Math.max(0, ...plans.map(p => p.score)) + (pick === named || layers ? 1.5 : 0) })
    // 墙图层已经把写了名字的房间全围好，不用再试别的图层。
    if (pick === named && plans.length && plans.every(p => p.whole || !p.words.some(t => t.room))) break
  }
  tries.sort((a, b) => b.score - a.score || a.order - b.order)
  const best = tries[0], bounds = { width: fix((box[2] - box[0]) * scale), depth: fix((box[3] - box[1]) * scale) }
  const result = { unitGuess, unitScale: scale, lineCount: raw.lineCount, bounds, ...none, layers: names.sort((a, b) => size(b) - size(a)).slice(0, 40), wallLayers: best?.pick || [] }
  if (!best?.plans.length) {
    if (crowded) result.review = [...result.review, { code: 'crowded', text: '墙和大量细节画在同一个图层，线太多，分不出墙。请让对方把墙单独放一个图层，或删掉家具和填充后再导出。' }]
    return result
  }

  const built = best.plans.map(p => finish(p, texts, raw, best)).filter(p => p.rooms.length)
  if (!built.length) return result
  const rank = p => p.score + (MINOR.test(p.title) ? -1 : /原始|现状|平面|户型|结构/.test(p.title) ? .3 : 0)
  built.sort((a, b) => a.left[1] - b.left[1] > 3 ? 1 : b.left[1] - a.left[1] > 3 ? -1 : a.left[0] - b.left[0])
  if (plan !== undefined && !built[plan - 1]) throw Object.assign(Error(`图里只有 ${built.length} 张平面图。`), { status: 400 })
  const chosen = plan === undefined ? built.reduce((a, b) => rank(b) > rank(a) + .01 ? b : a) : built[plan - 1]
  result.plans = built.map((p, i) => ({ plan: i + 1, title: p.title || `第 ${i + 1} 张`, chosen: p === chosen, rooms: p.rooms, review: p.review, thicknessMm: p.thicknessMm, size: p.size }))
  return { ...result, rooms: chosen.rooms, review: [...none.review, ...chosen.review], thicknessMm: chosen.thicknessMm, bounds: chosen.whole ? bounds : chosen.size }
}

function finish(p, texts, raw, best) {
  const review = [], say = (code, text, room) => review.push({ code, text, ...(room && { room }) })
  for (const r of p.rooms) {
    // 不像房间名的文字，整间只有这一处时也拿来当名称。
    const other = p.words.filter(t => t.name && !/^[\d.\s]*(?:m|㎡)/i.test(t.name) && inFace(t.at, r))
    if (!r.labels.length && other.length === 1) r.labels = other
    r.name = [...new Set(r.labels.map(t => t.name))].join('·').slice(0, 40); r.kind = kindOf(r.name)
  }
  const { thick, loose } = centre(p.rooms), rooms = p.rooms.filter(r => r.contour)
  const said = texts.flatMap(t => t.rows).map(r => /(?:层高|净高)\D{0,3}(\d+(?:\.\d+)?)/.exec(r)?.[1]).map(Number).map(v => v > 100 ? v / 1000 : v).find(v => v >= 2.2 && v <= 6), height = said || 2.8
  const taken = p.cuts, found = [...taken, ...(best.pick.length ? overlaid(rooms, p.near, p.seams, taken) : [])], { placed, lost } = fit(rooms, found, height)
  const origin = boxOf(rooms.flatMap(r => r.contour)), move = q => [q[0] - origin[0], q[1] - origin[1]].map(v => Math.abs(v - fix(v)) < 1e-6 ? fix(v) : v)
  let blank = 0
  const out = []
  for (const r of rooms) {
    const contour = r.contour.map(move)
    if (out.some(o => polygonsOverlap(o.contour, contour, 1e-6))) { say('overlap', `「${r.name || '未命名空间'}」和隔壁重叠，没有导入，请手动补画`, r.name); continue }
    const name = r.name || '导入空间 ' + ++blank, openings = placed.filter(k => k.room === r).map((k, i) => { const { guess, assumed, ...row } = k.row; return { ...row, id: `${row.kind}_${i + 1}` } })
    const walls = r.stubs.filter(w => dist(w.a, w.b) >= .2).map(w => ({ a: move(w.a).map(fix), b: move(w.b).map(fix), thickness: Math.max(.04, fix(w.t)), height }))
    out.push({ name, kind: r.kind, contour, area: Math.round(r.area * 100) / 100, height, openings, ...(walls.length && { walls }) })
    if (!r.name) say('unnamed', `「${name}」（${r.area.toFixed(1)} ㎡）图上没有写名称`, name)
    else if (new Set(r.labels.map(t => t.name)).size > 1) say('shared', `「${name}」之间没有墙，合成了一个空间`, name)
    if (r.rough) say('rough', `「${name}」的轮廓比较复杂，墙的位置请核对`, name)
    const rowsIn = p.words.filter(t => inFace(t.at, r)).flatMap(t => t.rows).map(t => /^(?:S=|面积[:：]?)?\s*(\d+(?:\.\d+)?)\s*(?:㎡|m²|m2|平方米|平米)/i.exec(t)?.[1]).filter(Boolean).map(Number)
    if (rowsIn.length === 1 && (rowsIn[0] < r.area * .92 - .2 || rowsIn[0] > Math.abs(signedArea(contour)) * 1.04 + .2)) say('area', `「${name}」图上写 ${rowsIn[0]} ㎡，量出来是 ${r.area.toFixed(1)} ㎡，请核对尺寸`, name)
    const ways = placed.filter(k => (k.room === r || k.mate === r) && k.row.kind !== 'window')
    if (!ways.length) say('no_door', `「${name}」没有找到门，请补上`, name)
    for (const k of placed.filter(k => k.room === r)) {
      if (k.row.kind === 'archway') say('archway', `「${name}」有一个 ${k.row.width} 米宽的洞口，图上没画门，先当作垭口`, name)
      if (k.row.kind === 'door' && k.o.why?.arcs?.length > 1) say('pair', `「${name}」有一扇 ${k.row.width} 米宽的对开门，先按单扇画`, name)
      if (k.row.guess === 'slide') say('slide', `「${name}」通往${k.mate?.name || '阳台'}的 ${k.row.width} 米开口当作玻璃推拉门，请确认`, name)
    }
  }
  const missed = [...new Set(p.words.filter(t => t.room && !p.rooms.some(r => inFace(t.at, r))).map(t => t.name))]
  if (missed.length) say('open', `图上有「${missed.join('、')}」，但没有围出对应的房间，可能是墙线断开了，请手动补画`)
  for (const k of loose) say('step', `「${k.p.room.name || '未命名空间'}」和「${k.q.room.name || '未命名空间'}」之间的墙厚薄不一，两边没有完全贴合`, k.p.room.name)
  if (placed.some(k => k.row.assumed)) say('sill', '图上没有写窗高，先按离地 0.9 米、高 1.5 米，请核对')
  if (lost.some(o => o.why?.faint)) say('full', '有的墙里有从墙角通到墙角的线，先当实墙。如果是整面窗，请补上')
  if (!said) say('height', `图上没有写层高，先按 ${height} 米，请核对`)
  const wrong = raw.dims.filter(d => d.drawn > 50 && Math.abs(d.said - d.drawn) > Math.max(20, d.drawn * .02))
  if (wrong.length) say('dims', `有 ${wrong.length} 处尺寸标注和图形不一致，例如标 ${wrong[0].said}，画的是 ${Math.round(wrong[0].drawn)}。以现场尺寸为准`)
  const size = boxOf(out.flatMap(r => r.contour)), area = p.area
  const title = texts.filter(t => t.rows.some(r => TITLE.test(r)) && boxed(t.at, area, 6)).sort((a, b) => far(a.at, area) - far(b.at, area))[0]
  return { rooms: out, review, thicknessMm: thick ? Math.min(360, Math.max(80, Math.round(thick * 100) * 10)) : 0, score: p.score, left: [area[0], area[1]], title: title?.rows.find(r => TITLE.test(r)).slice(0, 40) || '', size: { width: fix(size[2]), depth: fix(size[3]) }, whole: !thick && best.plans.length === 1 }
}
/** 图名通常写在图的下方居中。 */
const far = (p, b) => Math.hypot(p[0] - (b[0] + b[2]) / 2, (p[1] - b[3]) * (p[1] < b[3] ? 3 : 1))
