import { contourBounds, isSimplePolygon, signedArea } from './geometry.js'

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
  const polygons = []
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
    rooms.push({
      name: '导入空间 ' + (rooms.length + 1),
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
