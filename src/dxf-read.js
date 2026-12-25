// 把 DXF 读成一组简单图形：线段、圆弧、图块范围和文字。图块会展开，关掉的图层不读。坐标保持图纸原样。
const PAGES = { ANSI_936: 'gb18030', GBK: 'gb18030', ANSI_950: 'big5', ANSI_932: 'shift_jis', ANSI_949: 'euc-kr' }
const fail = message => Object.assign(Error(message), { status: 400 })

/** 图纸文字解码。2007 版以前的中文图不是 UTF-8，按图里写的代码页读。 */
export function decodeDxf(input) {
  if (typeof input === 'string') return input
  const head = new TextDecoder('latin1').decode(input.subarray(0, 4096))
  if (/^AC10\d\d/.test(head)) throw fail('这是 DWG 图纸，只是改了扩展名。请在 CAD 软件里另存为 DXF。')
  if (head.startsWith('AutoCAD Binary DXF')) throw fail('这是二进制 DXF。请在 CAD 软件里另存为 ASCII（文本）格式的 DXF。')
  try { return new TextDecoder('utf-8', { fatal: true }).decode(input) } catch {
    return new TextDecoder(PAGES[/\$DWGCODEPAGE\s+3\s+(\S+)/.exec(head)?.[1]?.toUpperCase()] || 'gb18030').decode(input)
  }
}

/** 去掉 TEXT、MTEXT 的格式码。换行用 \n 分开。 */
const plain = text => text.replace(/\\U\+([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\P/g, '\n').replace(/\\S([^;]*);/g, '$1')
  .replace(/\\[A-Za-z][^;\\{}]*;/g, '').replace(/\\[LlOoKk~]/g, '').replace(/%%[a-z]/gi, '').replace(/[{}]/g, '').trim()

const id = p => p
const turn = (angle, [x, y]) => [Math.cos(angle) * x - Math.sin(angle) * y, Math.sin(angle) * x + Math.cos(angle) * y]
const RAD = Math.PI / 180

/** 圆弧按整 7.5 度切成折线，内外两条弧的切点对得上。 */
function chords(c, r, from, to) {
  const step = 7.5 * RAD, out = [from]
  for (let k = Math.floor(from / step + 1e-6) + 1; k * step < to - 1e-6; k++) out.push(k * step)
  return [...out, to].map(a => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)])
}

/** 返回 {segs, arcs, texts, boxes, dims, units, foreign}。segs 的 shape 相同表示来自同一条多段线。 */
export function readDxf(source) {
  const lines = decodeDxf(source).split(/\r\n?|\n/), pairs = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim())
    if (Number.isInteger(code)) pairs.push([code, lines[i + 1].trim()])
  }
  // 先按 0 组码切成一个个对象。
  const objects = []
  for (const pair of pairs) pair[0] === 0 ? objects.push({ type: pair[1], g: [] }) : objects.at(-1)?.g.push(pair)
  const get = (o, code, fallback) => { const hit = o.g.find(p => p[0] === code); return hit ? hit[1] : fallback }
  const num = (o, code, fallback = 0) => { const v = Number(get(o, code, NaN)); return Number.isFinite(v) ? v : fallback }

  const header = pairs.findIndex(p => p[1] === '$INSUNITS'), units = header < 0 ? 0 : Number(pairs[header + 1]?.[1]) || 0
  const hidden = new Set(), blocks = new Map(), model = []
  let section = '', block = null
  for (const o of objects) {
    if (o.type === 'SECTION') { section = get(o, 2, ''); continue }
    if (o.type === 'ENDSEC') { section = ''; continue }
    if (o.type === 'LAYER' && section === 'TABLES') { if (num(o, 62, 7) < 0 || num(o, 70) & 1) hidden.add(get(o, 2, '')) }
    else if (section === 'BLOCKS') {
      if (o.type === 'BLOCK') blocks.set(get(o, 2, ''), block = { base: [num(o, 10), num(o, 20)], items: [] })
      else if (o.type === 'ENDBLK') block = null
      else block?.items.push(o)
    } else if (section === 'ENTITIES' && num(o, 67) !== 1) model.push(o)
  }

  const out = { segs: [], arcs: [], texts: [], boxes: [], dims: [], units, foreign: 0, lineCount: 0 }
  let shape = 0, budget = 400000
  const polyline = (pts, closed, layer, place, name) => {
    shape++
    for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) {
      const [x, y, bulge = 0] = pts[i], [u, v] = pts[(i + 1) % pts.length]
      if (Math.abs(bulge) < 1e-6) { out.segs.push({ a: place([x, y]), b: place([u, v]), layer, block: name, shape }); continue }
      const d = Math.hypot(u - x, v - y), sweep = 4 * Math.atan(Math.abs(bulge)), r = d / 2 / Math.sin(sweep / 2), h = r * Math.cos(sweep / 2) * Math.sign(bulge)
      if (!(d > 0)) continue
      const c = [(x + u) / 2 - (v - y) / d * h, (y + v) / 2 + (u - x) / d * h], first = bulge > 0 ? [x, y] : [u, v], from = Math.atan2(first[1] - c[1], first[0] - c[0])
      arc(c, r, from, from + sweep, layer, place, name)
    }
  }
  const arc = (c, r, from, to, layer, place, name) => {
    const at = a => place([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]), centre = place(c), p0 = at(from), p1 = at(to)
    out.arcs.push({ c: centre, r: Math.hypot(p0[0] - centre[0], p0[1] - centre[1]), sweep: (to - from) / RAD, p0, p1, mid: at((from + to) / 2), path: chords(c, r, from, to).map(place), layer, block: name })
  }
  const walk = (list, place, depth, inherit, name) => {
    for (let i = 0; i < list.length && budget > 0; i++) {
      budget--
      const o = list[i], own = get(o, 8, '0'), layer = own === '0' && inherit ? inherit : own
      if (hidden.has(own) || hidden.has(layer)) continue
      // 镜像过的对象，坐标的 X 是反的。
      const seen = num(o, 230, 1) < 0 ? p => place([-p[0], p[1]]) : place, x = num(o, 10), y = num(o, 20)
      if (o.type === 'LINE') {
        if (depth === 0) out.lineCount++
        out.segs.push({ a: place([x, y]), b: place([num(o, 11), num(o, 21)]), layer, block: name, shape: ++shape })
      } else if (o.type === 'LWPOLYLINE') {
        const pts = []
        for (const [c, v] of o.g) {
          if (c === 10) pts.push([Number(v), 0])
          else if (c === 20 && pts.length) pts.at(-1)[1] = Number(v)
          else if (c === 42 && pts.length) pts.at(-1)[2] = Number(v)
        }
        polyline(pts, (num(o, 70) & 1) === 1, layer, seen, name)
      } else if (o.type === 'POLYLINE') {
        const pts = []
        while (list[i + 1]?.type === 'VERTEX') { const v = list[++i]; pts.push([num(v, 10), num(v, 20), num(v, 42)]) }
        polyline(pts, (num(o, 70) & 1) === 1, layer, seen, name)
      } else if (o.type === 'MLINE') {
        // 多线：每个顶点给出各条平行线沿斜接方向的偏移。
        const points = []
        let entry = null
        for (const [c, v] of o.g) {
          if (c === 11) points.push(entry = { p: [Number(v), 0], m: [0, 0], off: [] })
          else if (c === 21 && entry) entry.p[1] = Number(v)
          else if (c === 13 && entry) entry.m[0] = Number(v)
          else if (c === 23 && entry) entry.m[1] = Number(v)
          else if (c === 74 && entry) entry.next = true
          else if (c === 41 && entry?.next) { entry.off.push(Number(v)); entry.next = false }
        }
        const sides = Math.min(...points.map(p => p.off.length)), closed = (num(o, 71) & 2) === 2
        for (let k = 0; k < sides && points.length > 1; k++) polyline(points.map(({ p, m, off }) => [p[0] + m[0] * off[k], p[1] + m[1] * off[k]]), closed, layer, place, name)
        if (!closed && sides > 1 && points.length > 1) for (const { p, m, off } of [points[0], points.at(-1)]) polyline([Math.min(...off), Math.max(...off)].map(k => [p[0] + m[0] * k, p[1] + m[1] * k]), false, layer, place, name)
      } else if (o.type === 'ARC') {
        const from = num(o, 50) * RAD
        let to = num(o, 51) * RAD
        while (to <= from) to += 2 * Math.PI
        arc([x, y], num(o, 40), from, to, layer, seen, name)
      } else if (['TEXT', 'MTEXT', 'ATTRIB'].includes(o.type)) {
        const m = o.type === 'MTEXT', text = plain(o.g.filter(p => p[0] === 1 || m && p[0] === 3).sort((a, b) => b[0] - a[0]).map(p => p[1]).join('')), h = num(o, 40, 1)
        if (!text) continue
        // 对齐点换算成文字中心，免得把房间名算到隔壁去。
        const rows = text.split('\n'), w = Math.max(...rows.map(r => [...r].reduce((n, c) => n + (c > '\u2e80' ? 1 : .6), 0))) * h, tall = rows.length * h * 1.4, seat = num(o, 71, 1) - 1
        const aligned = !m && (num(o, 72) || num(o, 73)), at = aligned ? [num(o, 11), num(o, 21)] : [x, y]
        const shift = m ? [(1 - seat % 3) * w / 2, (Math.floor(seat / 3) - 1) * tall / 2] : [[1, 0, -1, 0, 0, 0][num(o, 72)] * w / 2, num(o, 73) === 2 || num(o, 72) === 4 ? 0 : num(o, 73) === 3 ? -h / 2 : h / 2]
        const angle = m && o.g.some(p => p[0] === 11) ? Math.atan2(num(o, 21), num(o, 11)) : num(o, 50) * RAD, [dx, dy] = turn(angle, shift)
        out.texts.push({ at: seen([at[0] + dx, at[1] + dy]), text, layer })
      } else if (o.type === 'DIMENSION') {
        const said = Number(/^\s*(\d+(?:\.\d+)?)\s*$/.exec(plain(get(o, 1, '')))?.[1])
        if (said && num(o, 42)) out.dims.push({ said, drawn: num(o, 42) })
      } else if (o.type === 'INSERT') {
        const inner = get(o, 2, ''), def = blocks.get(inner), sx = num(o, 41, 1) || 1, sy = num(o, 42, 1) || 1, angle = num(o, 50) * RAD
        if (!def || depth > 8) continue
        const inside = ([u, v]) => { const [dx, dy] = turn(angle, [(u - def.base[0]) * sx, (v - def.base[1]) * sy]); return seen([x + dx, y + dy]) }
        const before = [out.segs.length, out.arcs.length]
        walk(def.items, inside, depth + 1, layer, name || inner)
        if (depth === 0) {
          // 图块在自己坐标里的范围，门窗的长边就是洞口方向。
          const own = { segs: [], arcs: [] }, keep = [out.segs, out.arcs, out.texts, out.boxes, out.dims]
          ;[out.segs, out.arcs, out.texts, out.boxes, out.dims] = [own.segs, own.arcs, [], [], []]
          walk(def.items, id, depth + 1, layer, inner)
          ;[out.segs, out.arcs, out.texts, out.boxes, out.dims] = keep
          const pts = [...own.segs.flatMap(s => [s.a, s.b]), ...own.arcs.flatMap(a => a.path)]
          if (pts.length && out.segs.length + out.arcs.length > before[0] + before[1]) {
            const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), lo = [xs.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.min(a, b))], hi = [xs.reduce((a, b) => Math.max(a, b)), ys.reduce((a, b) => Math.max(a, b))]
            out.boxes.push({ name: inner, layer, corners: [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]].map(inside) })
          }
        }
      } else if (/^TCH_|^ACAD_PROXY/.test(o.type)) out.foreign++
    }
  }
  walk(model, id, 0, '', '')
  out.segs = out.segs.filter(s => [...s.a, ...s.b].every(Number.isFinite) && Math.hypot(s.a[0] - s.b[0], s.a[1] - s.b[1]) > 0)
  out.arcs = out.arcs.filter(a => Number.isFinite(a.r) && a.r > 0 && a.path.flat().every(Number.isFinite))
  out.texts = out.texts.filter(t => t.at.every(Number.isFinite))
  return out
}
