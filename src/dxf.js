import { contourBounds, isSimplePolygon, pointInPolygon, polygonsOverlap, roomContour, signedArea } from './geometry.js'

const KINDS = [['bath', /卫|浴|厕|洗手|bath|toilet|\bwc\b/i], ['sleep', /卧|客房|bed/i], ['terrace', /阳台|露台|balcony|terrace/i], ['lounge', /客|起居|living/i], ['kitchen', /厨|kitchen/i],
  ['dining', /餐|dining/i], ['work', /书房|工作|study|office/i], ['courtyard', /院|花园|garden|yard/i]]
/** 图纸里 TEXT、MTEXT 的格式码去掉，只留第一行文字。 */
const label = text => text.replace(/\\P[\s\S]*$/i, '').replace(/\\[A-Za-z][^;\\]*;/g, '').replace(/[{}]/g, '').trim().slice(0, 40)

function cleanVertices(raw, eps = 1e-4) {
  const out = []
  for (const pt of raw) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > eps) out.push(pt)
  }
  if (out.length >= 2) {
    const first = out[0], last = out[out.length - 1]
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) out.pop()
  }
  return out
}

/**
 * 解析 ASCII DXF 文件中的封闭多段线（LWPOLYLINE / POLYLINE）与线段（LINE），
 * 自动识别毫米/厘米/米单位并将 CAD 的 Y 向上坐标转换为 Villa Canvas 的 Z 向下米制坐标。
 */
export function parseDxf(text, { unitScale = null } = {}) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const pairs = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim())
    if (!Number.isInteger(code)) continue
    pairs.push([code, lines[i + 1].trim()])
  }

  let inEntities = false
  const polygons = [], texts = []
  let lineCount = 0
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const track = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  let i = 0
  while (i < pairs.length) {
    const [code, val] = pairs[i]
    if (code === 0 && val === 'SECTION' && pairs[i + 1]?.[0] === 2) {
      inEntities = pairs[i + 1][1] === 'ENTITIES'
      i += 2
      continue
    }
    if (code === 0 && val === 'ENDSEC') {
      inEntities = false
      i++
      continue
    }
    if (!inEntities || code !== 0) {
      i++
      continue
    }

    if (val === 'LWPOLYLINE') {
      i++
      let layer = '0', closed = false, curX = null
      const pts = []
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++]
        if (c === 8) layer = v
        else if (c === 70) closed = (Number(v) & 1) === 1
        else if (c === 10) curX = Number(v)
        else if (c === 20 && curX !== null) {
          const y = Number(v)
          pts.push([curX, y])
          track(curX, y)
          curX = null
        }
      }
      const nearClosed = pts.length >= 4 &&
        Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 1e-3
      if ((closed || nearClosed) && pts.length >= 3) polygons.push({ layer, pts })
      continue
    }

    if (val === 'POLYLINE') {
      i++
      let layer = '0', closed = false
      const pts = []
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++]
        if (c === 8) layer = v
        else if (c === 70) closed = (Number(v) & 1) === 1
      }
      while (i < pairs.length) {
        if (pairs[i][0] === 0 && pairs[i][1] === 'SEQEND') { i++; break }
        if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
          i++
          let vx = null, vy = null
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++]
            if (c === 10) vx = Number(v)
            else if (c === 20) vy = Number(v)
          }
          if (vx !== null && vy !== null) {
            pts.push([vx, vy])
            track(vx, vy)
          }
        } else {
          i++
        }
      }
      if (closed && pts.length >= 3) polygons.push({ layer, pts })
      continue
    }

    if (val === 'TEXT' || val === 'MTEXT') {
      i++
      let x = null, y = null, words = ''
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++]
        if (c === 10) x = Number(v)
        else if (c === 20) y = Number(v)
        else if (c === 3 || c === 1) words += v
      }
      words = label(words)
      // 尺寸数字不是房间名。文字不计入图纸范围。
      if (words && /\p{L}/u.test(words) && Number.isFinite(x) && Number.isFinite(y)) texts.push([x, y, words])
      continue
    }

    if (val === 'LINE') {
      i++
      let x1 = null, y1 = null, x2 = null, y2 = null
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++]
        if (c === 10) x1 = Number(v)
        else if (c === 20) y1 = Number(v)
        else if (c === 11) x2 = Number(v)
        else if (c === 21) y2 = Number(v)
      }
      if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
        track(x1, y1)
        track(x2, y2)
        lineCount++
      }
      continue
    }

    i++
  }

  if (!Number.isFinite(minX)) {
    return { unitGuess: 'm', unitScale: unitScale || 1, rooms: [], lineCount, bounds: null }
  }

  const rawSpan = Math.max(maxX - minX, maxY - minY)
  const autoScale = rawSpan > 500 ? 0.001 : rawSpan > 80 ? 0.01 : 1
  const scale = unitScale || autoScale
  const unitGuess = autoScale === 0.001 ? 'mm' : autoScale === 0.01 ? 'cm' : 'm'

  const rooms = []
  for (const poly of polygons) {
    const converted = cleanVertices(poly.pts.map(([x, y]) => [
      Number(((x - minX) * scale).toFixed(3)),
      Number(((maxY - y) * scale).toFixed(3))
    ]))
    if (converted.length < 3 || converted.length > 64) continue
    if (!isSimplePolygon(converted)) continue
    const box = contourBounds(converted)
    const area = Math.abs(signedArea(converted))
    if (area < 0.5 || box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100) continue
    const inside = texts.find(([x, y]) => pointInPolygon((x - minX) * scale, (maxY - y) * scale, converted))?.[2]
    rooms.push({
      name: inside || '导入空间 ' + (rooms.length + 1),
      kind: KINDS.find(([, test]) => inside && test.test(inside))?.[0] || 'empty',
      layer: poly.layer,
      contour: converted,
      area: Number(area.toFixed(2))
    })
  }

  return {
    unitGuess,
    unitScale: scale,
    rooms,
    lineCount,
    bounds: {
      width: Number(((maxX - minX) * scale).toFixed(3)),
      depth: Number(((maxY - minY) * scale).toFixed(3))
    }
  }
}

/** 把解析出的封闭空间加进项目，和已有房间重叠的跳过。replace 时先清掉旧户型、家具和线路。返回新增的房间。 */
export function addDxfRooms(project, candidates, { replace = false } = {}) {
  const pick = surface => project.materials.find(m => m.surface === surface)?.id, rooms = replace ? [] : [...project.rooms], added = []
  for (const c of candidates) {
    if (rooms.some(r => polygonsOverlap(c.contour, roomContour(r)))) continue
    let n = rooms.length + 1
    while (rooms.some(r => r.id === 'dxf_' + n)) n++
    const room = { id: 'dxf_' + n, name: c.name, kind: c.kind || 'empty', height: 2.8, contour: c.contour, finishes: { floor: pick('floor'), wall: pick('wall'), wood: pick('wood') }, openings: [] }
    rooms.push(room)
    added.push(room)
  }
  if (!added.length) return added
  project.version = 2
  project.rooms = rooms
  if (replace) { project.items = []; project.routes = []; delete project.links }
  return added
}
