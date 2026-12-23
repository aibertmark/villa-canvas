// 二维/三维共用的房间轮廓与多边形几何工具，所有长度单位均为米（X 向右、Z 向下）。
export const EPS = 1e-8

// Geometry and finishes invalidate static lighting. Live switches and camera
// motion must not invalidate it. Compute before visualModel adds derived parts.
export function walkSignature(p, room, size=256) {
  const data = JSON.stringify([roomContour(room), roomElevation(room), room.height,
    room.finishes, room.openings, room.openWalls, room.voids, room.ceiling,
    ...(size===256?[]:['field-v1',size,p.rooms,p.items,p.lighting,p.kelvin,p.stair,p.wallThicknessMm]),
    p.items?.filter(i=>i.room===room.id), p.walls, p.facade, p.render?.layout,
    p.render?.hdri, p.render?.hdriStrength, p.materials],
    (key,v)=>['experience','cabinetState','unitPrice','spec'].includes(key)?undefined:v)
  let h=2166136261
  for(let i=0;i<data.length;i++) h=Math.imul(h^data.charCodeAt(i),16777619)
  return (h>>>0).toString(16)
}

/** Exterior bakes depend on the shell only. Furniture may move without invalidating them. */
export function facadeSignature(p) {
  const data=JSON.stringify(['facade-v1',p.rooms.map(r=>[r.id,r.kind,roomContour(r),roomElevation(r),roomLevel(r),r.height,r.openings,r.openWalls,r.voids]),
    p.walls,p.facade,p.wallThicknessMm],(key,v)=>['experience','name'].includes(key)?undefined:v)
  let h=2166136261
  for(let i=0;i<data.length;i++) h=Math.imul(h^data.charCodeAt(i),16777619)
  return (h>>>0).toString(16)
}

export function partitionLength(w) {
  return w.arc ? w.arc.radius*Math.abs(w.arc.sweep)*Math.PI/180 : Math.hypot(w.b[0]-w.a[0],w.b[1]-w.a[1])
}

export function roomContour(room) {
  if (Array.isArray(room.contour) && room.contour.length >= 3) return room.contour
  const { x, z, width, depth } = room
  return [[x, z], [x + width, z], [x + width, z + depth], [x, z + depth]]
}

export function signedArea(contour) {
  let sum = 0
  for (let i = 0; i < contour.length; i++) {
    const [x1, z1] = contour[i]
    const [x2, z2] = contour[(i + 1) % contour.length]
    sum += x1 * z2 - x2 * z1
  }
  return sum / 2
}

export function roomArea(room) {
  return Math.abs(signedArea(roomContour(room))) - (room.voids||[]).reduce((n,v)=>n+v.width*v.depth,0)
}

export function contourBounds(contour) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const [x, z] of contour) {
    if (x < minX) minX = x
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (z > maxZ) maxZ = z
  }
  return { x: minX, z: minZ, width: maxX - minX, depth: maxZ - minZ, maxX, maxZ }
}

export function roomBounds(room) {
  if (!Array.isArray(room.contour) || room.contour.length < 3) {
    return {
      x: room.x, z: room.z, width: room.width, depth: room.depth,
      maxX: room.x + room.width, maxZ: room.z + room.depth
    }
  }
  return contourBounds(room.contour)
}

export function contourWalls(contour) {
  const orient = signedArea(contour) >= 0 ? 1 : -1
  const walls = []
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % contour.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const length = Math.hypot(dx, dz)
    const dir = length > 0 ? [dx / length, dz / length] : [0, 0]
    const inward = length > 0 ? [-orient * dz / length, orient * dx / length] : [0, 0]
    walls.push({ index: i, a, b, length, dir, inward })
  }
  return walls
}

export function roomWalls(room) {
  return contourWalls(roomContour(room))
}

export function pointOnSegment(px, pz, a, b, eps = EPS) {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const lenSq = dx * dx + dz * dz
  if (lenSq <= eps * eps) return Math.hypot(px - a[0], pz - a[1]) <= eps
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / lenSq))
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz)) <= eps
}

function rayInside(px, pz, contour) {
  let inside = false
  for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
    const [xi, zi] = contour[i]
    const [xj, zj] = contour[j]
    if (((zi > pz) !== (zj > pz)) && (px < (xj - xi) * (pz - zi) / (zj - zi) + xi)) {
      inside = !inside
    }
  }
  return inside
}

export function pointInPolygon(px, pz, contour, eps = EPS) {
  for (let i = 0; i < contour.length; i++) {
    if (pointOnSegment(px, pz, contour[i], contour[(i + 1) % contour.length], eps)) return true
  }
  return rayInside(px, pz, contour)
}

export function pointStrictlyInside(px, pz, contour, eps = 1e-6) {
  for (let i = 0; i < contour.length; i++) {
    if (pointOnSegment(px, pz, contour[i], contour[(i + 1) % contour.length], eps)) return false
  }
  return rayInside(px, pz, contour)
}

function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function segmentsProperlyIntersect(a, b, c, d, eps = EPS) {
  const o1 = cross(a, b, c)
  const o2 = cross(a, b, d)
  const o3 = cross(c, d, a)
  const o4 = cross(c, d, b)
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
}

function segmentsTouchOrIntersect(a, b, c, d, eps = EPS) {
  if (segmentsProperlyIntersect(a, b, c, d, eps)) return true
  return pointOnSegment(c[0], c[1], a, b, eps) ||
    pointOnSegment(d[0], d[1], a, b, eps) ||
    pointOnSegment(a[0], a[1], c, d, eps) ||
    pointOnSegment(b[0], b[1], c, d, eps)
}

export function isSimplePolygon(contour, eps = EPS) {
  const n = contour.length
  if (n < 3) return false
  for (let i = 0; i < n; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % n]
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= eps) return false
  }
  if (Math.abs(signedArea(contour)) <= eps) return false
  for (let i = 0; i < n; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsTouchOrIntersect(a, b, contour[j], contour[(j + 1) % n], eps)) return false
    }
  }
  return true
}

function polygonInteriorSamples(contour) {
  const samples = [contourCentroid(contour)]
  for (const wall of contourWalls(contour)) {
    const mx = (wall.a[0] + wall.b[0]) / 2
    const mz = (wall.a[1] + wall.b[1]) / 2
    const step = Math.min(1e-3, wall.length * 0.05)
    const sx = mx + wall.inward[0] * step
    const sz = mz + wall.inward[1] * step
    if (pointStrictlyInside(sx, sz, contour, 1e-7)) samples.push([sx, sz])
  }
  return samples
}

export function polygonsOverlap(contourA, contourB, eps = EPS) {
  const boxA = contourBounds(contourA)
  const boxB = contourBounds(contourB)
  if (!(boxA.x < boxB.maxX - eps && boxB.x < boxA.maxX - eps &&
        boxA.z < boxB.maxZ - eps && boxB.z < boxA.maxZ - eps)) {
    return false
  }
  for (let i = 0; i < contourA.length; i++) {
    const a1 = contourA[i]
    const a2 = contourA[(i + 1) % contourA.length]
    for (let j = 0; j < contourB.length; j++) {
      const b1 = contourB[j]
      const b2 = contourB[(j + 1) % contourB.length]
      if (segmentsProperlyIntersect(a1, a2, b1, b2, eps)) return true
    }
  }
  for (const [x, z] of contourA) {
    if (pointStrictlyInside(x, z, contourB, 1e-6)) return true
  }
  for (const [x, z] of contourB) {
    if (pointStrictlyInside(x, z, contourA, 1e-6)) return true
  }
  for (const [x, z] of polygonInteriorSamples(contourA)) {
    if (pointStrictlyInside(x, z, contourB, 1e-6)) return true
  }
  for (const [x, z] of polygonInteriorSamples(contourB)) {
    if (pointStrictlyInside(x, z, contourA, 1e-6)) return true
  }
  return false
}

export function contourCentroid(contour) {
  const area2 = signedArea(contour) * 6
  if (Math.abs(area2) > EPS) {
    let cx = 0, cz = 0
    for (let i = 0; i < contour.length; i++) {
      const [x1, z1] = contour[i]
      const [x2, z2] = contour[(i + 1) % contour.length]
      const crossTerm = x1 * z2 - x2 * z1
      cx += (x1 + x2) * crossTerm
      cz += (z1 + z2) * crossTerm
    }
    const candidate = [cx / area2, cz / area2]
    if (pointStrictlyInside(candidate[0], candidate[1], contour, 1e-5)) return candidate
  }
  // 凹多边形质心落在外部时，沿多条水平扫描线选取最长内部线段中点。
  const zs = [...new Set(contour.map(p => p[1]))].sort((a, b) => a - b)
  let bestSpan = -1
  let bestPoint = [(contourBounds(contour).x + contourBounds(contour).maxX) / 2,
    (contourBounds(contour).z + contourBounds(contour).maxZ) / 2]
  for (let i = 0; i < zs.length - 1; i++) {
    const z = (zs[i] + zs[i + 1]) / 2
    const xs = []
    for (let j = 0; j < contour.length; j++) {
      const [x1, z1] = contour[j]
      const [x2, z2] = contour[(j + 1) % contour.length]
      if ((z1 > z) !== (z2 > z)) xs.push(x1 + (z - z1) * (x2 - x1) / (z2 - z1))
    }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k]
      if (span > bestSpan) {
        bestSpan = span
        bestPoint = [(xs[k] + xs[k + 1]) / 2, z]
      }
    }
  }
  return bestPoint
}

export function roomCentroid(room) {
  return contourCentroid(roomContour(room))
}

export function openingSill(opening) {
  return typeof opening.sill === 'number' ? opening.sill : (opening.kind === 'window' ? 0.9 : 0)
}

export function roomElevation(room) {
  return typeof room.elevation === 'number' ? room.elevation : 0
}

export function roomLevel(room) {
  return Number.isInteger(room.level) ? room.level : 1
}

// Keep an interior view indoors even when a yard or terrace comes first.
export function levelEntry(rooms, level) {
  if (level == null) return rooms[0]
  const floor = rooms.filter(r => roomLevel(r) === level)
  const indoors = floor.filter(r => !['courtyard', 'terrace'].includes(r.kind))
  return (indoors.length ? indoors : floor).sort((a, b) => roomArea(b) - roomArea(a))[0]
}

export function formatLevel(level) {
  return level < 0 ? 'B' + Math.abs(level) : level + 'F'
}

/** 两个房间仅在垂直高度区间有交集时，才可能发生实体空间重叠（天然支持上下楼层与挑空空间）。 */
export function roomsVerticallyOverlap(a, b, eps = EPS) {
  const a0 = roomElevation(a), a1 = a0 + a.height
  const b0 = roomElevation(b), b1 = b0 + b.height
  return a0 < b1 - eps && b0 < a1 - eps
}

/**
 * 计算房间多边形内部的最大轴对齐内接矩形（用于 L 型/异形房间内安全摆放家具与相机出生点，保证绝不穿墙）。
 */
export function largestInscribedRect(room) {
  const bounds = roomBounds(room)
  if (!Array.isArray(room.contour) || room.contour.length < 5) {
    return bounds
  }
  const contour = room.contour
  const xs = [...new Set(contour.map(p => Number(p[0].toFixed(4))))].sort((a, b) => a - b)
  const zs = [...new Set(contour.map(p => Number(p[1].toFixed(4))))].sort((a, b) => a - b)
  if (xs.length < 2 || zs.length < 2) return bounds

  const cellInside = (x0, x1, z0, z1) => {
    const mx = (x0 + x1) / 2
    const mz = (z0 + z1) / 2
    const dx = Math.min(0.02, (x1 - x0) * 0.15)
    const dz = Math.min(0.02, (z1 - z0) * 0.15)
    return pointStrictlyInside(mx, mz, contour, 1e-5) &&
      pointStrictlyInside(x0 + dx, z0 + dz, contour, 1e-5) &&
      pointStrictlyInside(x1 - dx, z0 + dz, contour, 1e-5) &&
      pointStrictlyInside(x1 - dx, z1 - dz, contour, 1e-5) &&
      pointStrictlyInside(x0 + dx, z1 - dz, contour, 1e-5)
  }

  const nx = xs.length - 1
  const nz = zs.length - 1
  const grid = Array.from({ length: nz }, (_, iz) =>
    Array.from({ length: nx }, (_, ix) => cellInside(xs[ix], xs[ix + 1], zs[iz], zs[iz + 1]))
  )

  let best = null
  let bestScore = -1
  for (let z0 = 0; z0 < nz; z0++) {
    for (let z1 = z0; z1 < nz; z1++) {
      for (let x0 = 0; x0 < nx; x0++) {
        for (let x1 = x0; x1 < nx; x1++) {
          let ok = true
          for (let iz = z0; iz <= z1 && ok; iz++) {
            for (let ix = x0; ix <= x1; ix++) {
              if (!grid[iz][ix]) { ok = false; break }
            }
          }
          if (!ok) continue
          const w = xs[x1 + 1] - xs[x0]
          const d = zs[z1 + 1] - zs[z0]
          const area = w * d
          // 面积为主，轻微偏好更方正、短边 >= 1.8m 的主活动区
          const minSide = Math.min(w, d)
          const score = area * (minSide >= 1.8 ? 1.15 : 1.0)
          if (score > bestScore) {
            bestScore = score
            best = { x: xs[x0], z: zs[z0], width: w, depth: d, maxX: xs[x1 + 1], maxZ: zs[z1 + 1] }
          }
        }
      }
    }
  }
  return best || bounds
}

/**
 * 提取房间内所有门洞与拱门的室内净空区（用于阻止家具堵门或贴门摆放）。
 */
export function roomDoorClearances(room, clearanceDepth = 0.85) {
  const walls = roomWalls(room)
  const zones = []
  for (const o of room.openings || []) {
    if (o.kind !== 'door' && o.kind !== 'archway' && o.kind !== 'arch') continue
    const w = walls[o.wall]
    if (!w) continue
    const [ux, uz] = w.dir
    const [nx, nz] = w.inward
    const u0 = Math.max(0, o.offset - 0.04)
    const u1 = Math.min(w.length, o.offset + o.width + 0.04)
    const p1 = [w.a[0] + ux * u0, w.a[1] + uz * u0]
    const p2 = [w.a[0] + ux * u1, w.a[1] + uz * u1]
    const p3 = [p2[0] + nx * clearanceDepth, p2[1] + nz * clearanceDepth]
    const p4 = [p1[0] + nx * clearanceDepth, p1[1] + nz * clearanceDepth]
    const minX = Math.min(p1[0], p2[0], p3[0], p4[0])
    const maxX = Math.max(p1[0], p2[0], p3[0], p4[0])
    const minZ = Math.min(p1[1], p2[1], p3[1], p4[1])
    const maxZ = Math.max(p1[1], p2[1], p3[1], p4[1])
    const center = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]
    zones.push({ opening: o, wall: w, center, inward: w.inward, minX, maxX, minZ, maxZ })
  }
  return zones
}

export const FURNITURE_ENVELOPES = {
  open_hall: [5.6, 11.1, 2.95],
  lounge: [4.0, 2.55, 1.85],
  sleep: [3.45, 2.30, 1.35],
  work: [3.35, 1.95, 1.45],
  dining: [3.4, 2.65, 1.4],
  kitchen: [2.95, 2.25, 2.2],
  bath: [2.15, 2.15, 1.75],
  stair: [2.5, 2.1, 2.7],
  courtyard: [3.1, 2.2, 1.7],
  terrace: [3.0, 2.1, 1.4]
}

function rectOverlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.x, b.x))
  const oz = Math.max(0, Math.min(a.maxZ, b.maxZ) - Math.max(a.z, b.z))
  return ox * oz
}

/**
 * 遵守室内建筑物理法则计算家具摆放位置、朝向与 1:1 真实人体尺度：
 * 1. 绝不放大超过 1:1 真实尺度（scale <= 1.0）；
 * 2. 严格限定在 L 型/多边形房间的最大内接矩形内，绝不穿墙；
 * 3. 自动避让所有门洞/拱门的开启与通行净空区，绝不堵门，并优先靠实墙摆放。
 */
export function chooseFurniturePlacement(room, env = FURNITURE_ENVELOPES[room?.kind]) {
  if (!room || !env) return null
  const [envW, envD, envH] = env
  const bounds = roomBounds(room)
  const rect = room.kind === 'open_hall' ? bounds : largestInscribedRect(room)
  const wallPad = 0.10

  if (room.kind === 'open_hall') {
    const scale = Math.min(
      1.0,
      (bounds.width - 0.24) / envW,
      (bounds.depth - 0.30) / envD,
      (room.height - 0.12) / envH
    )
    return {
      x: bounds.x + bounds.width / 2,
      z: bounds.z + wallPad,
      yaw: 0,
      scale,
      rect,
      side: 'N',
      doorPenalty: 0
    }
  }

  const doors = roomDoorClearances(room, 0.82)
  const walls = roomWalls(room)
  const windows = []
  for (const o of room.openings || []) {
    if (o.kind !== 'window') continue
    const w = walls[o.wall]
    if (!w) continue
    const p1 = [w.a[0] + w.dir[0] * o.offset, w.a[1] + w.dir[1] * o.offset]
    const p2 = [w.a[0] + w.dir[0] * (o.offset + o.width), w.a[1] + w.dir[1] * (o.offset + o.width)]
    windows.push({
      x: Math.min(p1[0], p2[0]) - 0.12, maxX: Math.max(p1[0], p2[0]) + 0.12,
      z: Math.min(p1[1], p2[1]) - 0.12, maxZ: Math.max(p1[1], p2[1]) + 0.12
    })
  }

  const backWallSolidBonus = (side, spanMin, spanMax) => {
    for (const w of walls) {
      if (side === 'N' && Math.abs(w.a[1] - rect.z) < 0.08 && Math.abs(w.b[1] - rect.z) < 0.08) {
        const wx0 = Math.min(w.a[0], w.b[0]), wx1 = Math.max(w.a[0], w.b[0])
        if (Math.min(wx1, spanMax) - Math.max(wx0, spanMin) > (spanMax - spanMin) * 0.55) return 35
      }
      if (side === 'S' && Math.abs(w.a[1] - rect.maxZ) < 0.08 && Math.abs(w.b[1] - rect.maxZ) < 0.08) {
        const wx0 = Math.min(w.a[0], w.b[0]), wx1 = Math.max(w.a[0], w.b[0])
        if (Math.min(wx1, spanMax) - Math.max(wx0, spanMin) > (spanMax - spanMin) * 0.55) return 35
      }
      if (side === 'W' && Math.abs(w.a[0] - rect.x) < 0.08 && Math.abs(w.b[0] - rect.x) < 0.08) {
        const wz0 = Math.min(w.a[1], w.b[1]), wz1 = Math.max(w.a[1], w.b[1])
        if (Math.min(wz1, spanMax) - Math.max(wz0, spanMin) > (spanMax - spanMin) * 0.55) return 35
      }
      if (side === 'E' && Math.abs(w.a[0] - rect.maxX) < 0.08 && Math.abs(w.b[0] - rect.maxX) < 0.08) {
        const wz0 = Math.min(w.a[1], w.b[1]), wz1 = Math.max(w.a[1], w.b[1])
        if (Math.min(wz1, spanMax) - Math.max(wz0, spanMin) > (spanMax - spanMin) * 0.55) return 35
      }
    }
    return 0
  }

  const sides = [
    { side: 'N', yaw: 0, availW: rect.width, availD: rect.depth },
    { side: 'E', yaw: -Math.PI / 2, availW: rect.depth, availD: rect.width },
    { side: 'S', yaw: Math.PI, availW: rect.width, availD: rect.depth },
    { side: 'W', yaw: Math.PI / 2, availW: rect.depth, availD: rect.width }
  ]

  let best = null
  for (const cfg of sides) {
    const scale = Math.min(
      1.0,
      (cfg.availW - wallPad * 2) / envW,
      (cfg.availD - wallPad * 2 - 0.15) / envD,
      (room.height - 0.12) / envH
    )
    if (!(scale > 0.25) || !Number.isFinite(scale)) continue
    const effW = envW * scale
    const effD = envD * scale
    const maxShift = Math.max(0, (cfg.availW - wallPad * 2 - effW) / 2)
    const shifts = maxShift > 0.06 ? [0, -maxShift, maxShift, -maxShift * 0.5, maxShift * 0.5] : [0]

    for (const shift of shifts) {
      let ax, az, foot, backStrip, spanMin, spanMax
      if (cfg.side === 'N') {
        ax = rect.x + rect.width / 2 + shift
        az = rect.z + wallPad
        foot = { x: ax - effW / 2, maxX: ax + effW / 2, z: az, maxZ: az + effD }
        backStrip = { x: foot.x, maxX: foot.maxX, z: rect.z - 0.12, maxZ: rect.z + 0.25 }
        spanMin = foot.x; spanMax = foot.maxX
      } else if (cfg.side === 'S') {
        ax = rect.x + rect.width / 2 + shift
        az = rect.maxZ - wallPad
        foot = { x: ax - effW / 2, maxX: ax + effW / 2, z: az - effD, maxZ: az }
        backStrip = { x: foot.x, maxX: foot.maxX, z: rect.maxZ - 0.25, maxZ: rect.maxZ + 0.12 }
        spanMin = foot.x; spanMax = foot.maxX
      } else if (cfg.side === 'W') {
        ax = rect.x + wallPad
        az = rect.z + rect.depth / 2 + shift
        foot = { x: ax, maxX: ax + effD, z: az - effW / 2, maxZ: az + effW / 2 }
        backStrip = { x: rect.x - 0.12, maxX: rect.x + 0.25, z: foot.z, maxZ: foot.maxZ }
        spanMin = foot.z; spanMax = foot.maxZ
      } else {
        ax = rect.maxX - wallPad
        az = rect.z + rect.depth / 2 + shift
        foot = { x: ax - effD, maxX: ax, z: az - effW / 2, maxZ: az + effW / 2 }
        backStrip = { x: rect.maxX - 0.25, maxX: rect.maxX + 0.12, z: foot.z, maxZ: foot.maxZ }
        spanMin = foot.z; spanMax = foot.maxZ
      }

      let doorPenalty = 0
      for (const dz of doors) {
        const hitFoot = rectOverlapArea(foot, { x: dz.minX, maxX: dz.maxX, z: dz.minZ, maxZ: dz.maxZ })
        const hitBack = rectOverlapArea(backStrip, { x: dz.minX, maxX: dz.maxX, z: dz.minZ, maxZ: dz.maxZ })
        if (hitFoot > 0.01) doorPenalty += 900 + hitFoot * 600
        if (hitBack > 0.01) doorPenalty += 1200
      }

      let winPenalty = 0
      for (const wz of windows) {
        if (rectOverlapArea(backStrip, wz) > 0.01) winPenalty += 120
      }

      const solidBonus = backWallSolidBonus(cfg.side, spanMin, spanMax)
      const hasWestStair = room.kind === 'work' && /梯|stair/i.test(room.name || '')
      const kindBonus = room.kind === 'stair' && cfg.side === 'W' ? 40 :
        hasWestStair ? (cfg.side === 'E' ? 300 : cfg.side === 'W' ? -2500 : -200) : 0
      const centerBonus = Math.abs(shift) < 0.02 ? 8 : 0
      const score = scale * 60 + solidBonus + kindBonus + centerBonus - doorPenalty - winPenalty

      if (!best || score > best.score) {
        best = { x: ax, z: az, yaw: cfg.yaw, scale, rect, foot, score, side: cfg.side, doorPenalty }
      }
    }
  }

  return best || {
    x: rect.x + rect.width / 2,
    z: rect.z + wallPad,
    yaw: 0,
    scale: Math.min(1.0, (rect.width - 0.24) / envW, (rect.depth - 0.24) / envD, (room.height - 0.12) / envH),
    rect,
    side: 'N',
    doorPenalty: 0
  }
}

/**
 * 用户主动要求的几何与角度校准（不破坏原有合法多边形与不引发房间重叠）：
 * 1. 微倾墙体自动拉正至 0°/90°（容差 ≤ 3.5°）；
 * 2. 同层相邻房间微缝自动吸附贴合（容差 ≤ 6cm）并规整至 1cm 施工精度；
 * 3. 独立隔墙（walls）自动拉直（≤ 4°）且端头自动贴合最近房墙（≤ 10cm）；
 * 4. 门窗开口宽度/偏移/高度自动防越界校准。
 */
export function straightenGeometry(project) {
  const stats = { fixedAngles: 0, snappedSeams: 0, fixedWalls: 0, fixedOpenings: 0 }
  if (!project || !Array.isArray(project.rooms) || !project.rooms.length) return stats
  const round2 = v => Number(v.toFixed(2))
  const tanRoom = Math.tan(3.5 * Math.PI / 180)
  const tanWall = Math.tan(4.0 * Math.PI / 180)

  // 1. 房间轮廓角度拉正 + 邻房轴线微缝吸附
  const committed = new Map()
  for (const room of project.rooms) {
    const lv = roomLevel(room)
    const orig = roomContour(room)
    const isRect = !Array.isArray(room.contour)
    let pts = orig.map(([x, z]) => [x, z])
    let angleFixed = 0
    let seamFixed = 0

    // 1a. 多边形房间微倾角拉正（≤ 3.5° 且偏移 ≤ 14cm）
    if (!isRect && pts.length >= 4) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % pts.length]
        const dx = b[0] - a[0], dz = b[1] - a[1]
        if (Math.abs(dx) > 0.2 && Math.abs(dz) > 1e-4 && Math.abs(dz) <= Math.min(0.14, Math.abs(dx) * tanRoom)) {
          const midZ = round2((a[1] + b[1]) / 2)
          a[1] = midZ; b[1] = midZ
          angleFixed++
        } else if (Math.abs(dz) > 0.2 && Math.abs(dx) > 1e-4 && Math.abs(dx) <= Math.min(0.14, Math.abs(dz) * tanRoom)) {
          const midX = round2((a[0] + b[0]) / 2)
          a[0] = midX; b[0] = midX
          angleFixed++
        }
      }
    }

    // 1b. 同层相邻房间的共享轴线吸附（消除 1–6cm 接缝）
    const peerXs = []
    const peerZs = []
    for (const [otherId, info] of committed) {
      if (otherId === room.id || info.level !== lv) continue
      for (const [px, pz] of info.contour) {
        peerXs.push(px)
        peerZs.push(pz)
      }
    }
    const snapAxis = (val, targets) => {
      let best = val, bestD = 0.06
      for (const t of targets) {
        const d = Math.abs(val - t)
        if (d > 1e-4 && d <= bestD) { bestD = d; best = t }
      }
      if (best !== val) seamFixed++
      return round2(best)
    }
    pts = pts.map(([x, z]) => [snapAxis(x, peerXs), snapAxis(z, peerZs)])

    // 校验校准后是否仍然合法且不与已有房间重叠；否则保留原轮廓
    const changed = pts.some((p, i) => Math.abs(p[0] - orig[i][0]) > 1e-4 || Math.abs(p[1] - orig[i][1]) > 1e-4)
    let accepted = orig
    if (changed && isSimplePolygon(pts, EPS)) {
      const box = contourBounds(pts)
      const okSize = box.width >= 0.5 && box.depth >= 0.5 && box.width <= 100 && box.depth <= 100 && Math.abs(signedArea(pts)) >= 0.25
      let overlap = false
      if (okSize) {
        for (const [otherId, info] of committed) {
          if (otherId !== room.id && roomsVerticallyOverlap(room, info.room, EPS) && polygonsOverlap(pts, info.contour, EPS)) {
            overlap = true
            break
          }
        }
      }
      if (okSize && !overlap) {
        accepted = pts
        stats.fixedAngles += angleFixed
        stats.snappedSeams += seamFixed
        if (isRect) {
          room.x = box.x
          room.z = box.z
          room.width = round2(box.width)
          room.depth = round2(box.depth)
        } else {
          room.contour = pts
        }
      }
    }
    committed.set(room.id, { room, level: lv, contour: accepted })

    // 2. 门窗开口防越界校准
    if (Array.isArray(room.openings) && room.openings.length) {
      const walls = contourWalls(accepted)
      for (const o of room.openings) {
        const w = walls[o.wall]
        if (!w) continue
        let touched = false
        if (o.width > w.length - 0.02) {
          o.width = round2(Math.max(0.2, w.length - 0.04))
          touched = true
        }
        if (o.offset + o.width > w.length + EPS) {
          o.offset = round2(Math.max(0, w.length - o.width))
          touched = true
        }
        const sill = openingSill(o)
        if (sill + o.height > room.height + EPS) {
          o.height = round2(Math.max(0.2, room.height - sill))
          touched = true
        }
        if (touched) stats.fixedOpenings++
      }
    }
  }

  // 3. 独立隔墙（walls）角度拉直（≤ 4°）与端头吸附至同层房墙（≤ 10cm）
  for (const cw of project.walls || []) {
    const wLv = Number.isInteger(cw.level) ? cw.level : 1
    const origA = [...cw.a], origB = [...cw.b]
    let ax = round2(cw.a[0]), az = round2(cw.a[1])
    let bx = round2(cw.b[0]), bz = round2(cw.b[1])
    const dx = bx - ax, dz = bz - az
    const len = Math.hypot(dx, dz)
    if (len < 0.2) continue
    if (Math.abs(dx) > 0.2 && Math.abs(dz) > 1e-4 && Math.abs(dz) <= Math.min(0.18, Math.abs(dx) * tanWall)) {
      const midZ = round2((az + bz) / 2)
      az = midZ; bz = midZ
    } else if (Math.abs(dz) > 0.2 && Math.abs(dx) > 1e-4 && Math.abs(dx) <= Math.min(0.18, Math.abs(dz) * tanWall)) {
      const midX = round2((ax + bx) / 2)
      ax = midX; bx = midX
    }
    // 端头吸附到同层房间墙线（≤ 10cm），消除隔墙与主墙间的小缝隙
    const floorWallXs = []
    const floorWallZs = []
    for (const info of committed.values()) {
      if (info.level !== wLv) continue
      for (const w of contourWalls(info.contour)) {
        if (Math.abs(w.a[0] - w.b[0]) < 1e-4) floorWallXs.push({ x: w.a[0], z0: Math.min(w.a[1], w.b[1]) - 0.1, z1: Math.max(w.a[1], w.b[1]) + 0.1 })
        if (Math.abs(w.a[1] - w.b[1]) < 1e-4) floorWallZs.push({ z: w.a[1], x0: Math.min(w.a[0], w.b[0]) - 0.1, x1: Math.max(w.a[0], w.b[0]) + 0.1 })
      }
    }
    const snapEnd = (px, pz) => {
      let sx = px, sz = pz
      let bestX = 0.10, bestZ = 0.10
      for (const fw of floorWallXs) {
        if (pz >= fw.z0 && pz <= fw.z1 && Math.abs(px - fw.x) <= bestX) { bestX = Math.abs(px - fw.x); sx = round2(fw.x) }
      }
      for (const fw of floorWallZs) {
        if (px >= fw.x0 && px <= fw.x1 && Math.abs(pz - fw.z) <= bestZ) { bestZ = Math.abs(pz - fw.z); sz = round2(fw.z) }
      }
      return [sx, sz]
    }
    ;[ax, az] = snapEnd(ax, az)
    ;[bx, bz] = snapEnd(bx, bz)
    if (Math.hypot(bx - ax, bz - az) >= 0.2) {
      if (ax !== origA[0] || az !== origA[1] || bx !== origB[0] || bz !== origB[1]) {
        cw.a = [ax, az]
        cw.b = [bx, bz]
        stats.fixedWalls++
      }
    }
    const finalLen = Math.hypot(cw.b[0] - cw.a[0], cw.b[1] - cw.a[1])
    if (Array.isArray(cw.openings) && cw.openings.length) {
      for (const o of cw.openings) {
        let changed = false
        if (o.width > finalLen - 0.02) { o.width = round2(Math.max(0.2, finalLen - 0.02)); changed = true }
        if (o.offset + o.width > finalLen - 0.005) { o.offset = round2(Math.max(0, finalLen - o.width)); changed = true }
        const sill = openingSill(o)
        if (sill + o.height > cw.height - 0.005) { o.height = round2(Math.max(0.2, cw.height - sill)); changed = true }
        if (changed) stats.fixedOpenings++
      }
    }
  }
  return stats
}

// Arc angles are in degrees in the plan's X/Z frame (clockwise on screen).
export function arcPoint(arc,t) {
  const a=(arc.start+t*arc.sweep)*Math.PI/180
  return [arc.center[0]+arc.radius*Math.cos(a),arc.center[1]+arc.radius*Math.sin(a)]
}
export function wallPieces(w) {
  if (!w.arc) return [w]
  const n=Math.ceil(Math.abs(w.arc.sweep)/5)
  return Array.from({length:n},(_,i)=>({...w,arc:undefined,id:w.id+'_'+i,
    a:arcPoint(w.arc,i/n),b:arcPoint(w.arc,(i+1)/n),segment:true}))
}
export function slabHoles(room) {
  const b=roomBounds(room)
  return (room.voids||[]).map(({x,z,width:w,depth:d})=>{
    const u=b.x+x, v=b.z+z
    return [[u,v],[u+w,v],[u+w,v+d],[u,v+d]]
  })
}
export function holesFit(r) {
  const holes=slabHoles(r), perimeter=roomContour(r)
  const touches=(p,q)=>contourWalls(p).some(w=>contourWalls(q).some(v=>segmentsTouchOrIntersect(w.a,w.b,v.a,v.b)))
  return holes.every((h,i)=>pointStrictlyInside(...h[0],perimeter) && !touches(h,perimeter)
    && holes.slice(0,i).every(p=>!polygonsOverlap(h,p)&&!touches(h,p)))
}

export const hingeAtEnd = o => o.swing === 'right' || o.swing === 'out-right'
export const opensOut = o => o.swing === 'out' || o.swing === 'out-right'
