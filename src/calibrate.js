import { formatLevel, roomArea, roomBounds, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { generateArchitecturalMep } from './mep.js'
import { validateProject } from './validate.js'

const GRID_EPS = 0.0001
const MIN_SPAN = 0.0001
const round3 = v => Number(Number(v).toFixed(3))
const round2 = v => Number(Number(v).toFixed(2))

function numOrNull(v) {
  if (v === '' || v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 汇总全屋整体、各楼层及各房间的当前设计图尺寸，供测绘校尺表展示。 */
export function inspectProjectDimensions(project) {
  const rooms = project?.rooms || []
  if (!rooms.length) {
    return {
      overall: { minX: 0, maxX: 0, minZ: 0, maxZ: 0, width: 0, depth: 0, totalArea: 0 },
      floors: [],
      rooms: []
    }
  }
  const roomRows = rooms.map(r => {
    const b = roomBounds(r)
    const lv = roomLevel(r)
    const elev = roomElevation(r)
    const area = round2(roomArea(r))
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      level: lv,
      levelLabel: formatLevel(lv),
      elevation: round3(elev),
      x: round3(b.x),
      z: round3(b.z),
      width: round3(b.width),
      depth: round3(b.depth),
      height: round3(r.height),
      area,
      isPolygon: Array.isArray(r.contour)
    }
  })

  const minX = Math.min(...roomRows.map(r => r.x))
  const maxX = Math.max(...roomRows.map(r => r.x + r.width))
  const minZ = Math.min(...roomRows.map(r => r.z))
  const maxZ = Math.max(...roomRows.map(r => r.z + r.depth))
  const totalArea = round2(roomRows.reduce((s, r) => s + r.area, 0))

  const levelKeys = [...new Set(roomRows.map(r => r.level))].sort((a, b) => a - b)
  const floors = levelKeys.map(lv => {
    const list = roomRows.filter(r => r.level === lv)
    const fx0 = Math.min(...list.map(r => r.x))
    const fx1 = Math.max(...list.map(r => r.x + r.width))
    const fz0 = Math.min(...list.map(r => r.z))
    const fz1 = Math.max(...list.map(r => r.z + r.depth))
    const heights = list.map(r => r.height)
    const mainHeight = heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)]
    return {
      level: lv,
      label: formatLevel(lv),
      elevation: round3(Math.min(...list.map(r => r.elevation))),
      maxElevation: round3(Math.max(...list.map(r => r.elevation))),
      width: round3(fx1 - fx0),
      depth: round3(fz1 - fz0),
      height: round3(mainHeight),
      area: round2(list.reduce((s, r) => s + r.area, 0)),
      roomCount: list.length
    }
  })

  return {
    overall: {
      minX: round3(minX),
      maxX: round3(maxX),
      minZ: round3(minZ),
      maxZ: round3(maxZ),
      width: round3(maxX - minX),
      depth: round3(maxZ - minZ),
      totalArea
    },
    floors,
    rooms: roomRows
  }
}

/** 将近似坐标合并为唯一建筑轴线，保证相邻共享墙严格共线。 */
function clusterAxisCoords(rawCoords) {
  const sorted = [...rawCoords].sort((a, b) => a - b)
  const lines = []
  for (const v of sorted) {
    if (!lines.length || v - lines[lines.length - 1] > GRID_EPS) lines.push(v)
    else lines[lines.length - 1] = (lines[lines.length - 1] + v) / 2
  }
  return lines
}

function nearestLineIndex(lines, value) {
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < lines.length; i++) {
    const d = Math.abs(lines[i] - value)
    if (d < bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}

/**
 * 建筑轴线单调分段求解器：
 * 在保持所有轴线严格单调递增（永不产生房间重叠或裂缝）的前提下，
 * 求解所有整体/楼层/单房间实测尺寸约束，并自动检测逻辑矛盾。
 */
function solveAxisGrid(lines, constraints, axisName, conflictPolicy = 'strict') {
  if (lines.length < 2 || !constraints.length) {
    return {
      newLines: [...lines],
      conflicts: [],
      changed: false
    }
  }

  const origSpans = []
  for (let i = 0; i < lines.length - 1; i++) {
    origSpans.push(Math.max(1e-4, lines[i + 1] - lines[i]))
  }

  // 合并完全相同跨度的约束并检测直接冲突
  const bySpanKey = new Map()
  const directConflicts = []
  const cleaned = []
  for (const c of constraints) {
    if (c.start >= c.end) continue
    const key = `${c.start}:${c.end}`
    if (bySpanKey.has(key)) {
      const prev = bySpanKey.get(key)
      if (Math.abs(prev.target - c.target) > 0.0005) {
        directConflicts.push(
          `${axisName}同一轴线区间冲突：「${prev.label}」实测 ${prev.target.toFixed(3)}m 与「${c.label}」实测 ${c.target.toFixed(3)}m 差 ${Math.abs(prev.target - c.target).toFixed(3)}m。`
        )
        if (c.priority > prev.priority) {
          prev.target = c.target
          prev.label = c.label
          prev.priority = c.priority
        }
      }
    } else {
      const copy = { ...c }
      bySpanKey.set(key, copy)
      cleaned.push(copy)
    }
  }

  // 根据冲突策略过滤约束集
  const runFit = activeList => {
    const spans = [...origSpans]
    // 优先先应用粗粒度（整体）比例，再用细粒度（房间）校正，反复迭代投影至收敛
    const ordered = [...activeList].sort((a, b) => a.priority - b.priority || (b.end - b.start) - (a.end - a.start))
    const iterations = 120
    for (let iter = 0; iter < iterations; iter++) {
      let maxErr = 0
      for (const c of ordered) {
        let cur = 0
        for (let i = c.start; i < c.end; i++) cur += spans[i]
        if (cur <= 1e-6) continue
        const err = Math.abs(cur - c.target)
        if (err > maxErr) maxErr = err
        if (err < 1e-5) continue
        const factor = c.target / cur
        for (let i = c.start; i < c.end; i++) {
          spans[i] = Math.max(MIN_SPAN, spans[i] * factor)
        }
      }
      if (maxErr < 1e-4) break
    }
    const residuals = activeList.map(c => {
      let cur = 0
      for (let i = c.start; i < c.end; i++) cur += spans[i]
      return { constraint: c, solved: cur, diff: cur - c.target }
    })
    return { spans, residuals }
  }

  let active = cleaned
  let fit = runFit(active)
  const conflicts = [...directConflicts]
  const bad = fit.residuals.filter(r => Math.abs(r.diff) > 0.0005)

  if (bad.length) {
    const hasLocal = active.some(c => c.priority >= 2)
    const hasCoarse = active.some(c => c.priority < 2)
    if (conflictPolicy === 'prefer-local' && hasLocal) {
      active = active.filter(c => c.priority >= 2)
      fit = runFit(active)
    } else if (conflictPolicy === 'prefer-overall' && hasCoarse) {
      // 先按局部解出比例，再整体等比贴合总尺寸
      const localFit = hasLocal ? runFit(active.filter(c => c.priority >= 2)) : fit
      const coarseOnly = active.filter(c => c.priority < 2)
      const spans = [...localFit.spans]
      for (let iter = 0; iter < 60; iter++) {
        for (const c of coarseOnly) {
          let cur = 0
          for (let i = c.start; i < c.end; i++) cur += spans[i]
          if (cur > 1e-6) {
            const f = c.target / cur
            for (let i = c.start; i < c.end; i++) spans[i] = Math.max(MIN_SPAN, spans[i] * f)
          }
        }
      }
      fit = { spans, residuals: [] }
    } else {
      for (const item of bad) {
        const sign = item.diff > 0 ? '+' : ''
        conflicts.push(
          `${axisName}联动逻辑冲突：「${item.constraint.label}」输入 ${item.constraint.target.toFixed(3)}m，受相邻/整体约束影响当前求解为 ${item.solved.toFixed(3)}m（偏差 ${sign}${item.diff.toFixed(3)}m）。请核对测量值或切换为“以局部实测为准”。`
        )
      }
    }
  }

  const newLines = [lines[0]]
  for (let i = 0; i < fit.spans.length; i++) {
    newLines.push(newLines[i] + fit.spans[i])
  }
  const changed = newLines.some((v, i) => Math.abs(v - lines[i]) > 1e-4)
  return { newLines, conflicts, changed }
}

function makePiecewiseMapper(oldLines, newLines) {
  if (oldLines.length < 2) return v => v
  return v => {
    if (v <= oldLines[0]) return newLines[0] + (v - oldLines[0])
    const last = oldLines.length - 1
    if (v >= oldLines[last]) return newLines[last] + (v - oldLines[last])
    for (let i = 0; i < last; i++) {
      if (v <= oldLines[i + 1] + 1e-9) {
        const span = oldLines[i + 1] - oldLines[i]
        if (span < 1e-9) return newLines[i]
        const t = (v - oldLines[i]) / span
        return newLines[i] + t * (newLines[i + 1] - newLines[i])
      }
    }
    return v
  }
}

/** 按新墙长与新层高安全同步门窗洞口，避免越界或同墙重叠。 */
// Keep the recorded width, sill and height. Validation must catch a shortened wall
// instead of silently shrinking or discarding a measured opening.
function syncRoomOpenings(room, oldWalls, newWalls) {
  for (const o of room.openings || []) {
    const from = oldWalls[o.wall], to = newWalls[o.wall]
    if (!from || !to || Math.abs(from.length-to.length)<1e-8) continue
    const center = (o.offset + o.width / 2) * to.length / from.length
    o.offset = Math.max(0, Math.min(Math.floor((to.length-o.width+1e-8)*1000)/1000, round3(center-o.width/2)))
  }
}

function measuredShape(room) {
  return JSON.stringify([roomContour(room), room.height, roomElevation(room), roomLevel(room), room.openings])
}

/**
 * 根据设计人员输入的真实测绘尺寸，对全屋及局部空间执行拓扑保序的联动校正。
 * 返回 { ok, project, before, after, diffs, conflicts, validationError, changedCount }。
 */
export function calibrateProjectDimensions(sourceProject, spec = {}) {
  const before = inspectProjectDimensions(sourceProject)
  const next = structuredClone(sourceProject)
  const rooms = next.rooms || []
  if (!rooms.length) {
    return { ok: false, project: next, before, after: before, diffs: [], conflicts: ['当前项目没有房间。'], validationError: null, changedCount: 0 }
  }

  const syncGlobalAxes = spec.syncGlobalAxes !== false
  const recomputeMep = spec.recomputeMep === true
  const conflictPolicy = spec.conflictPolicy || 'strict'
  const overallSpec = spec.overall || {}
  const floorSpecs = spec.floors || {}
  const roomSpecs = spec.rooms || {}

  // 保存变换前的房间包围盒、墙段与标高，供后续同步门窗/家具/相机/电梯使用
  const oldState = new Map()
  for (const r of rooms) {
    oldState.set(r.id, {
      bounds: roomBounds(r),
      walls: roomWalls(r),
      elevation: roomElevation(r),
      height: r.height,
      level: roomLevel(r)
    })
  }

  const allConflicts = []
  const mapXByLevel = new Map()
  const mapZByLevel = new Map()

  const levels = [...new Set(rooms.map(roomLevel))].sort((a, b) => a - b)
  const overallW = numOrNull(overallSpec.width)
  const overallD = numOrNull(overallSpec.depth)

  // 1. 水平 X / Z 轴线联动求解（支持全楼轴线同步或分楼层独立联动）
  const solveGroup = (groupRooms, includeOverall) => {
    const rawX = []
    const rawZ = []
    for (const r of groupRooms) {
      for (const [px, pz] of roomContour(r)) {
        rawX.push(px)
        rawZ.push(pz)
      }
    }
    const xLines = clusterAxisCoords(rawX)
    const zLines = clusterAxisCoords(rawZ)
    const xCons = []
    const zCons = []

    if (includeOverall) {
      if (overallW != null && xLines.length >= 2) {
        xCons.push({ start: 0, end: xLines.length - 1, target: overallW, label: '整体布局总宽', priority: 0 })
      }
      if (overallD != null && zLines.length >= 2) {
        zCons.push({ start: 0, end: zLines.length - 1, target: overallD, label: '整体布局总深', priority: 0 })
      }
    }

    // 楼层整体宽/深约束
    const groupLevels = [...new Set(groupRooms.map(roomLevel))]
    for (const lv of groupLevels) {
      const fSpec = floorSpecs[String(lv)] || floorSpecs[lv]
      if (!fSpec) continue
      const lvRooms = groupRooms.filter(r => roomLevel(r) === lv)
      if (!lvRooms.length) continue
      const boxes = lvRooms.map(roomBounds)
      const fx0 = Math.min(...boxes.map(b => b.x))
      const fx1 = Math.max(...boxes.map(b => b.maxX))
      const fz0 = Math.min(...boxes.map(b => b.z))
      const fz1 = Math.max(...boxes.map(b => b.maxZ))
      const fw = numOrNull(fSpec.width)
      const fd = numOrNull(fSpec.depth)
      if (fw != null) {
        xCons.push({
          start: nearestLineIndex(xLines, fx0),
          end: nearestLineIndex(xLines, fx1),
          target: fw,
          label: `${formatLevel(lv)} 总宽`,
          priority: 1
        })
      }
      if (fd != null) {
        zCons.push({
          start: nearestLineIndex(zLines, fz0),
          end: nearestLineIndex(zLines, fz1),
          target: fd,
          label: `${formatLevel(lv)} 总深`,
          priority: 1
        })
      }
    }

    // 局部单房间宽/深约束
    for (const r of groupRooms) {
      const rSpec = roomSpecs[r.id]
      if (!rSpec) continue
      const b = roomBounds(r)
      const rw = numOrNull(rSpec.width)
      const rd = numOrNull(rSpec.depth)
      if (rw != null) {
        xCons.push({
          start: nearestLineIndex(xLines, b.x),
          end: nearestLineIndex(xLines, b.maxX),
          target: rw,
          label: `${r.name} 宽`,
          priority: 2
        })
      }
      if (rd != null) {
        zCons.push({
          start: nearestLineIndex(zLines, b.z),
          end: nearestLineIndex(zLines, b.maxZ),
          target: rd,
          label: `${r.name} 深`,
          priority: 2
        })
      }
    }

    const xRes = solveAxisGrid(xLines, xCons, '横向(X)', conflictPolicy)
    const zRes = solveAxisGrid(zLines, zCons, '纵向(Z)', conflictPolicy)
    allConflicts.push(...xRes.conflicts, ...zRes.conflicts)
    return {
      mapX: makePiecewiseMapper(xLines, xRes.newLines),
      mapZ: makePiecewiseMapper(zLines, zRes.newLines)
    }
  }

  let globalMapX = v => v
  let globalMapZ = v => v
  if (syncGlobalAxes) {
    const solved = solveGroup(rooms, true)
    globalMapX = solved.mapX
    globalMapZ = solved.mapZ
    for (const lv of levels) {
      mapXByLevel.set(lv, globalMapX)
      mapZByLevel.set(lv, globalMapZ)
    }
  } else {
    for (const lv of levels) {
      const lvRooms = rooms.filter(r => roomLevel(r) === lv)
      const solved = solveGroup(lvRooms, true)
      mapXByLevel.set(lv, solved.mapX)
      mapZByLevel.set(lv, solved.mapZ)
    }
    globalMapX = mapXByLevel.get(1) || mapXByLevel.get(levels[0]) || (v => v)
    globalMapZ = mapZByLevel.get(1) || mapZByLevel.get(levels[0]) || (v => v)
  }

  // 将 X / Z 映射应用到所有房间轮廓与矩形参数
  for (const r of rooms) {
    const lv = roomLevel(r)
    const mx = mapXByLevel.get(lv) || globalMapX
    const mz = mapZByLevel.get(lv) || globalMapZ
    if (Array.isArray(r.contour)) {
      r.contour = r.contour.map(([px, pz]) => [round3(mx(px)), round3(mz(pz))])
      const nb = roomBounds(r)
      if (Object.hasOwn(r, 'x')) r.x = round3(nb.x)
      if (Object.hasOwn(r, 'z')) r.z = round3(nb.z)
      if (Object.hasOwn(r, 'width')) r.width = round3(nb.width)
      if (Object.hasOwn(r, 'depth')) r.depth = round3(nb.depth)
    } else {
      const x0 = mx(r.x)
      const x1 = mx(r.x + r.width)
      const z0 = mz(r.z)
      const z1 = mz(r.z + r.depth)
      r.x = round3(x0)
      r.z = round3(z0)
      r.width = round3(Math.max(0.5, x1 - x0))
      r.depth = round3(Math.max(0.5, z1 - z0))
    }
  }

  // 2. 垂直层高与标高联动求解（保持楼板厚度，避免跨层挑空/垂直重叠）
  const origFloorMeta = new Map()
  for (const lv of levels) {
    const lvRooms = rooms.filter(r => roomLevel(r) === lv)
    const minElev = Math.min(...lvRooms.map(r => oldState.get(r.id).elevation))
    const maxTop = Math.max(...lvRooms.map(r => oldState.get(r.id).elevation + oldState.get(r.id).height))
    origFloorMeta.set(lv, { minElev, maxTop })
  }

  // 先写入楼层/单房间目标净高
  let anyHeightChanged = false
  for (const r of rooms) {
    const lv = roomLevel(r)
    const fH = numOrNull((floorSpecs[String(lv)] || floorSpecs[lv])?.height)
    const rH = numOrNull(roomSpecs[r.id]?.height)
    const targetH = rH ?? fH
    if (targetH != null && Math.abs(targetH - r.height) > 1e-4) {
      const clampedH = round3(Math.max(1.2, Math.min(20, targetH)))
      r.height = clampedH
      anyHeightChanged = true
    }
  }

  // 若有任意楼层高度变化，则以 1F（或最低地上层）为基准向楼上/地下联动重算标高
  if (anyHeightChanged && levels.length > 1) {
    const groundIdx = levels.findIndex(lv => lv >= 1)
    const baseIdx = groundIdx >= 0 ? groundIdx : 0

    // 向上传递标高（2F, 3F, ...）
    let prevTop = Math.max(...rooms.filter(r => roomLevel(r) === levels[baseIdx]).map(r => roomElevation(r) + r.height))
    for (let i = baseIdx + 1; i < levels.length; i++) {
      const lv = levels[i]
      const prevLv = levels[i - 1]
      const origSlab = Math.max(0.10, origFloorMeta.get(lv).minElev - origFloorMeta.get(prevLv).maxTop)
      const newBaseElev = round3(prevTop + origSlab)
      const origBaseElev = origFloorMeta.get(lv).minElev
      const delta = newBaseElev - origBaseElev
      for (const r of rooms.filter(rm => roomLevel(rm) === lv)) {
        r.elevation = round3(oldState.get(r.id).elevation + delta)
      }
      prevTop = Math.max(...rooms.filter(r => roomLevel(r) === lv).map(r => roomElevation(r) + r.height))
    }

    // 向下传递地下室标高（B1, B2, ...），保留错层顶面对齐关系
    let upperMinElev = Math.min(...rooms.filter(r => roomLevel(r) === levels[baseIdx]).map(roomElevation))
    for (let i = baseIdx - 1; i >= 0; i--) {
      const lv = levels[i]
      const aboveLv = levels[i + 1]
      const origSlab = Math.max(0.10, origFloorMeta.get(aboveLv).minElev - origFloorMeta.get(lv).maxTop)
      const newFloorTop = round3(upperMinElev - origSlab)
      for (const r of rooms.filter(rm => roomLevel(rm) === lv)) {
        const oldTopGap = origFloorMeta.get(lv).maxTop - (oldState.get(r.id).elevation + oldState.get(r.id).height)
        r.elevation = round3(newFloorTop - oldTopGap - r.height)
      }
      upperMinElev = Math.min(...rooms.filter(r => roomLevel(r) === lv).map(roomElevation))
    }
  }

  // 3. 同步门窗开口、独立家具、相机、Blender 构图与底图比例尺
  for (const r of rooms) {
    const old = oldState.get(r.id)
    syncRoomOpenings(r, old.walls, roomWalls(r))
  }

  if (Array.isArray(next.items)) {
    const roomById = new Map(rooms.map(r => [r.id, r]))
    for (const item of next.items) {
      const r = roomById.get(item.room)
      const old = oldState.get(item.room)
      if (!r || !old) continue
      const nb = roomBounds(r)
      const sx = old.bounds.width > 1e-6 ? nb.width / old.bounds.width : 1
      const sz = old.bounds.depth > 1e-6 ? nb.depth / old.bounds.depth : 1
      item.position[0] = round2(Math.max(0.15, Math.min(Math.max(0.2, nb.width - 0.15), item.position[0] * sx)))
      item.position[2] = round2(Math.max(0.15, Math.min(Math.max(0.2, nb.depth - 0.15), item.position[2] * sz)))
    }
  }

  const mapY = y => {
    // 按房间所在原始楼层高度区间映射 Y
    for (const r of rooms) {
      const old = oldState.get(r.id)
      if (y >= old.elevation - 0.05 && y <= old.elevation + old.height + 0.05) {
        const t = old.height > 1e-6 ? (y - old.elevation) / old.height : 0
        return round3(roomElevation(r) + t * r.height)
      }
    }
    return round3(y)
  }

  if (Array.isArray(next.cameras)) {
    for (const cam of next.cameras) {
      if (Array.isArray(cam.position) && cam.position.length === 3) {
        cam.position = [round3(globalMapX(cam.position[0])), mapY(cam.position[1]), round3(globalMapZ(cam.position[2]))]
      }
      if (Array.isArray(cam.target) && cam.target.length === 3) {
        cam.target = [round3(globalMapX(cam.target[0])), mapY(cam.target[1]), round3(globalMapZ(cam.target[2]))]
      }
    }
  }

  if (next.render?.layout) {
    const hall = rooms.find(r => r.kind === 'open_hall')
    const oldHall = hall ? oldState.get(hall.id) : null
    if (hall && oldHall) {
      const nb = roomBounds(hall)
      const sx = oldHall.bounds.width > 1e-6 ? nb.width / oldHall.bounds.width : 1
      const sz = oldHall.bounds.depth > 1e-6 ? nb.depth / oldHall.bounds.depth : 1
      if (Number.isFinite(next.render.layout.elevatorX)) {
        next.render.layout.elevatorX = round2(next.render.layout.elevatorX * sx)
      }
      if (Number.isFinite(next.render.layout.elevatorZ)) {
        next.render.layout.elevatorZ = round2(next.render.layout.elevatorZ * sz)
      }
    }
  }

  const after = inspectProjectDimensions(next)

  if (next.floorplan && next.floorplan.pixelsPerMeter > 0 && before.overall.width > 0 && before.overall.depth > 0) {
    const scaleX = after.overall.width / before.overall.width
    const scaleZ = after.overall.depth / before.overall.depth
    const avgScale = (scaleX + scaleZ) / 2
    if (avgScale > 0.1 && avgScale < 10) {
      next.floorplan.pixelsPerMeter = round2(next.floorplan.pixelsPerMeter / avgScale)
    }
    if (Array.isArray(next.floorplan.origin) && next.floorplan.origin.length === 2) {
      next.floorplan.origin = [round3(globalMapX(next.floorplan.origin[0])), round3(globalMapZ(next.floorplan.origin[1]))]
    }
  }

  // 4. 同步或自动重算水电管路（保证校正后点位仍在合法房间/管井内且正交）
  if (Array.isArray(next.routes) && next.routes.length > 0) {
    if (recomputeMep) {
      next.routes = generateArchitecturalMep(next)
    } else {
      for (const route of next.routes) {
        const original = route.points
        route.points = original.map(([px, py, pz]) => {
          const owner = rooms.find(r => r.id === route.room)
          const lv = roomLevel(owner)
          const mx = mapXByLevel.get(lv) || globalMapX
          const mz = mapZByLevel.get(lv) || globalMapZ
          return [round3(mx(px)), mapY(py), round3(mz(pz))]
        })
        if (route.status === 'verified' && JSON.stringify(original) !== JSON.stringify(route.points)) route.status = 'design'
      }
    }
  }

  // 5. 生成前后尺寸对照表 + 执行完整 Schema 逻辑安全校验
  const diffs = []
  let changedCount = 0
  const afterById = new Map(after.rooms.map(r => [r.id, r]))
  for (const br of before.rooms) {
    const ar = afterById.get(br.id)
    if (!ar) continue
    const dw = round3(ar.width - br.width)
    const dd = round3(ar.depth - br.depth)
    const dh = round3(ar.height - br.height)
    const da = round2(ar.area - br.area)
    const changed = measuredShape(sourceProject.rooms.find(r=>r.id===br.id)) !== measuredShape(rooms.find(r=>r.id===br.id))
    if (changed) changedCount++
    diffs.push({
      id: br.id,
      name: br.name,
      level: br.level,
      levelLabel: br.levelLabel,
      oldWidth: br.width,
      newWidth: ar.width,
      dw,
      oldDepth: br.depth,
      newDepth: ar.depth,
      dd,
      oldHeight: br.height,
      newHeight: ar.height,
      dh,
      oldArea: br.area,
      newArea: ar.area,
      da,
      changed
    })
  }

  let validationError = null
  try {
    for (const r of sourceProject.rooms) {
      if (r.geometryLocked && measuredShape(r) !== measuredShape(rooms.find(n=>n.id===r.id))) {
        throw new Error('「'+r.name+'」的实测尺寸已锁定，请调整校尺范围或先在编辑面板解锁。')
      }
    }
    validateProject(next)
  } catch (err) {
    validationError = err.message || '校正后项目结构校验未通过。'
  }

  const ok = !validationError && (conflictPolicy !== 'strict' || allConflicts.length === 0)
  return {
    ok,
    project: next,
    before,
    after,
    diffs,
    conflicts: allConflicts,
    validationError,
    changedCount
  }
}
