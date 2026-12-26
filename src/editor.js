import { button, el } from './dom.js'
import { addDxfRooms } from './dxf.js'
import {hingeAtEnd, opensOut} from './geometry.js'
import {
  EPS, contourBounds, isSimplePolygon, pointInPolygon, polygonsOverlap, roomArea,
  roomContour, roomElevation, roomLevel, roomsVerticallyOverlap, roomWalls, signedArea
} from './geometry.js'

const roomKinds = [
  ['empty', '过道 / 走廊 / 纯地板空间'],
  ['open_hall', '开放式客餐厨大厅'],
  ['lounge', '会客 / 客厅'],
  ['dining', '餐厅 / 水吧'],
  ['kitchen', '开放厨房 / 中岛'],
  ['sleep', '卧室 / 主卧套房'],
  ['work', '书房 / 休闲厅'],
  ['bath', '卫浴 / 主卫'],
  ['stair', '弧梯 / 电梯厅'],
  ['courtyard', '庭院（无顶棚）'],
  ['terrace', '露台（玻璃护栏）']
]

const openingPresets = {
  door: { width: 0.9, height: 2.1, sill: 0, swing: 'in', label: '门' },
  window: { width: 1.8, height: 1.5, sill: 0.85, label: '窗' },
  archway: { width: 1.4, height: 2.2, sill: 0, label: '门洞' }
}

function safeAssetFilename(rawName) {
  const match = /\.([a-z0-9]+)$/i.exec(rawName || '')
  const ext = match ? match[1].toLowerCase() : ''
  if (!['png', 'jpg', 'jpeg', 'webp', 'pdf', 'dxf'].includes(ext)) return null
  const stem = (rawName || '').slice(0, -ext.length - 1)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 48)
  const suffix = String(Date.now()).slice(-6)
  return (stem ? stem + '_' + suffix : 'plan_' + suffix) + '.' + ext
}

function nextId(prefix, existing) {
  const used = new Set(existing.map(x => x.id))
  let n = existing.length + 1
  while (used.has(prefix + '_' + n)) n++
  return prefix + '_' + n
}

function defaultFinishes(materials) {
  const pick = surface => materials.find(m => m.surface === surface)?.id
  return { floor: pick('floor'), wall: pick('wall'), wood: pick('wood') }
}

function readImageSize(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => reject(new Error('无法读取底图像素尺寸'))
    img.src = url
  })
}

export function createEditor({ getProject, getRoom, setRoom, getLevel = () => 1, onMutate, onSave, notify }) {
  function locked(room) {
    if (!room?.geometryLocked) return false
    notify('「'+room.name+'」实测尺寸已锁定，请先在房间属性中解锁。')
    return true
  }
  let mode = 'select' // 'select' | 'calibrate' | 'draw' | 'wall' | 'door' | 'window' | 'archway'
  let calibPoints = []
  let draftPoints = []
  let wallStart = null
  let selectedCustomWallId = null
  let selectedRoomWall = null // { roomId, wallIndex }
  let selectedOpening = null // { roomId, openingId }
  let pendingDxf = null
  let dirty = false
  let hideRooms = false
  let previousSnapshot = null
  let analyzing = false
  let auditReport = null
  let visionCfg = null

  async function loadVisionConfig() {
    try {
      const res = await fetch('/api/render/config')
      if (res.ok) visionCfg = (await res.json()).config || {}
    } catch { /* ignore */ }
  }
  loadVisionConfig()

  function markDirty() {
    dirty = true
    onMutate()
  }

  function setMode(next) {
    mode = next
    if (next !== 'calibrate') calibPoints = []
    if (next !== 'draw') draftPoints = []
    if (next !== 'wall') wallStart = null
    if (next !== 'select') {
      selectedCustomWallId = null
      selectedRoomWall = null
      selectedOpening = null
    }
    onMutate()
  }

  function finishPolygon() {
    const project = getProject()
    if (draftPoints.length < 3) return notify('多边形房间至少需要 3 个顶点。')
    if (!isSimplePolygon(draftPoints, EPS)) return notify('轮廓存在自交或重复边，请调整顶点。')
    const box = contourBounds(draftPoints)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100) {
      return notify('房间包围盒尺寸须在 0.5 至 100 米之间。')
    }
    if (Math.abs(signedArea(draftPoints)) < 0.25) return notify('房间面积过小（至少 0.25 m²）。')
    const activeLevel = getLevel() ?? 1
    const sameLevelRoom = project.rooms.find(r => roomLevel(r) === activeLevel)
    const defaultElev = sameLevelRoom
      ? roomElevation(sameLevelRoom)
      : (activeLevel > 1 ? Number(((activeLevel - 1) * 3.0).toFixed(3)) : activeLevel < 0 ? Number((activeLevel * 3.0).toFixed(3)) : 0)
    const draftMeta = { level: activeLevel, elevation: defaultElev, height: 2.8 }
    for (const existing of project.rooms) {
      if (roomsVerticallyOverlap(draftMeta, existing, EPS) && polygonsOverlap(draftPoints, roomContour(existing), EPS)) {
        return notify('新房间与同高度层的「' + existing.name + '」存在重叠，请贴边绘制或切换楼层。')
      }
    }
    project.version = 2
    const id = nextId('room', project.rooms)
    const room = {
      id,
      name: '新房间 ' + (project.rooms.length + 1),
      kind: 'empty',
      level: activeLevel,
      elevation: defaultElev,
      height: 2.8,
      contour: draftPoints.map(p => [Number(p[0].toFixed(3)), Number(p[1].toFixed(3))]),
      finishes: defaultFinishes(project.materials),
      openings: []
    }
    project.rooms.push(room)
    draftPoints = []
    hideRooms = false
    mode = 'select'
    dirty = true
    setRoom(id)
    notify('已添加「' + room.name + '」，可继续加门窗或保存项目。')
    onMutate({ rebuildScene: true })
  }

  function placeOpening(roomId, wallIndex, clickOffset) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room || locked(room)) return
    const wall = roomWalls(room)[wallIndex]
    if (!wall) return
    if (Array.isArray(room.openWalls) && room.openWalls.includes(wallIndex)) {
      return notify('该边已设为无墙敞开，请先在右侧恢复该面实体墙后再加门窗。')
    }
    const preset = openingPresets[mode]
    if (!preset) return
    const width = Math.min(preset.width, Math.max(0.2, Number((wall.length - 0.1).toFixed(3))))
    if (width < 0.2 || wall.length < 0.25) return notify('该墙段过短，无法放置' + preset.label + '。')
    const height = Math.min(preset.height, Number((room.height - preset.sill - 0.05).toFixed(3)))
    if (height < 0.2) return notify('层高不足，无法放置该开口。')
    const rawOffset = Math.max(0, Math.min(wall.length - width, clickOffset - width / 2))
    const offset = Number(rawOffset.toFixed(3))
    const openings = room.openings || []
    for (const prev of openings) {
      if (prev.wall === wallIndex && offset < prev.offset + prev.width - EPS && prev.offset < offset + width - EPS) {
        return notify('该位置与现有开口重叠，请点墙段空白处。')
      }
    }
    project.version = 2
    room.openings = openings
    const item = {
      id: nextId(mode, openings),
      kind: mode,
      wall: wallIndex,
      offset,
      width,
      height
    }
    if (preset.sill > 0) item.sill = preset.sill
    if (preset.swing) item.swing = preset.swing
    openings.push(item)
    dirty = true
    setRoom(room.id)
    notify('已在「' + room.name + '」添加' + preset.label + '。')
    onMutate({ rebuildScene: true })
  }

  function placeCustomWallOpening(wallId, clickOffset) {
    const project = getProject()
    const cw = (project.walls || []).find(w => w.id === wallId)
    if (!cw) return
    const preset = openingPresets[mode]
    if (!preset) return
    const wallLen = Math.hypot(cw.b[0] - cw.a[0], cw.b[1] - cw.a[1])
    const wallH = cw.height || 2.8
    const width = Math.min(preset.width, Math.max(0.2, Number((wallLen - 0.1).toFixed(3))))
    if (width < 0.2 || wallLen < 0.25) return notify('该隔墙过短，无法放置' + preset.label + '。')
    const height = Math.min(preset.height, Number((wallH - preset.sill - 0.05).toFixed(3)))
    if (height < 0.2) return notify('隔墙高度不足，无法放置该开口。')
    const rawOffset = Math.max(0, Math.min(wallLen - width, clickOffset - width / 2))
    const offset = Number(rawOffset.toFixed(3))
    const openings = cw.openings || []
    for (const prev of openings) {
      if (offset < prev.offset + prev.width - EPS && prev.offset < offset + width - EPS) {
        return notify('该位置与隔墙上已有开口重叠，请点隔墙空白处。')
      }
    }
    project.version = 2
    cw.openings = openings
    const item = {
      id: nextId(mode, openings),
      kind: mode,
      offset,
      width,
      height
    }
    if (preset.sill > 0) item.sill = preset.sill
    if (preset.swing) item.swing = preset.swing
    openings.push(item)
    selectedOpening = { wallId: cw.id, openingId: item.id }
    selectedCustomWallId = null
    selectedRoomWall = null
    dirty = true
    notify(`已在隔墙「${cw.name}」上添加${preset.label}（${width}×${height}m），可在右侧随时调整宽高与位置。`)
    onMutate({ rebuildScene: true })
  }

  function moveOpening(roomId, openingId, nextOffset, wallId = null) {
    const project = getProject()
    const isCustom = Boolean(wallId)
    const room = isCustom ? null : project.rooms.find(r => r.id === roomId)
    const cw = isCustom ? (project.walls || []).find(w => w.id === wallId) : null
    if (locked(room)) return
    const list = isCustom ? cw?.openings : room?.openings
    const op = list?.find(o => o.id === openingId)
    if (!op) return
    const wallLen = isCustom
      ? Math.hypot(cw.b[0] - cw.a[0], cw.b[1] - cw.a[1])
      : (roomWalls(room)[op.wall]?.length || 0)
    const maxOff = Math.max(0, wallLen - op.width)
    const clamped = Number(Math.max(0, Math.min(maxOff, nextOffset)).toFixed(3))
    const blocker = (list || []).find(prev =>
      prev.id !== op.id && (isCustom || prev.wall === op.wall) &&
      clamped < prev.offset + prev.width - EPS && prev.offset < clamped + op.width - EPS
    )
    if (blocker) {
      const bTag = blocker.kind === 'door' ? '门' : blocker.kind === 'window' ? '窗' : '门洞'
      return notify(`该位置与同墙的${bTag}（${blocker.offset.toFixed(3)}~${(blocker.offset + blocker.width).toFixed(3)}m）重叠，请先缩小宽度或移开相邻开口。`)
    }
    op.offset = clamped
    selectedOpening = isCustom ? { wallId: cw.id, openingId: op.id } : { roomId: room.id, openingId: op.id }
    selectedCustomWallId = null
    selectedRoomWall = null
    if (room) setRoom(room.id)
    dirty = true
    const tag = op.kind === 'door' ? '门' : op.kind === 'window' ? '窗' : '门洞'
    notify(`已移动${tag}至偏移 ${op.offset.toFixed(3)} m（可继续沿墙拖动或用右侧滑块微调）。`)
    onMutate({ rebuildScene: true })
  }

  function moveVertex(roomId, vertexIndex, wx, wz) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room || locked(room)) return
    const nextContour = roomContour(room).map((pt, i) => i === vertexIndex ? [wx, wz] : [...pt])
    if (!isSimplePolygon(nextContour, EPS)) return notify('拖动会导致墙体自交，已撤销。')
    const box = contourBounds(nextContour)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100 || Math.abs(signedArea(nextContour)) < 0.25) {
      return notify('房间尺寸超出允许范围，已撤销。')
    }
    for (const other of project.rooms) {
      if (other.id !== room.id && roomsVerticallyOverlap(room, other, EPS) && polygonsOverlap(nextContour, roomContour(other), EPS)) {
        return notify('拖动后与「' + other.name + '」重叠，已撤销。')
      }
    }
    // 若修改墙长导致开口越界，自动拒绝并提示
    const nextWalls = roomWalls({ ...room, contour: nextContour })
    for (const o of room.openings || []) {
      if (o.offset + o.width > nextWalls[o.wall].length + EPS) {
        return notify('拖动后墙段短于已有门窗，请先调整或删除该墙开口。')
      }
    }
    project.version = 2
    room.contour = nextContour
    delete room.x; delete room.z; delete room.width; delete room.depth
    const invalidRoutes = hasInvalidRoutes(project)
    dirty = true
    notify(invalidRoutes ? '已更新角点坐标，原线路越界，已保留待修正。' : '已更新角点坐标。')
    onMutate({ rebuildScene: true })
  }

  function hasInvalidRoutes(project) {
    if (!project.routes?.length || !project.rooms?.length) return false
    const roomPolys = project.rooms.map(r => ({
      id: r.id,
      elev: roomElevation(r),
      top: roomElevation(r) + r.height,
      contour: roomContour(r)
    }))
    const inRoom = (rp, [x, y, z]) => y >= rp.elev - EPS && y <= rp.top + EPS && pointInPolygon(x, z, rp.contour, EPS)
    let broken = false
    for (const rt of project.routes) {
      const owner = roomPolys.find(r => r.id === rt.room)
      if (!owner) { broken = true; break }
      let touchesOwner = false
      for (const pt of rt.points || []) {
        if (inRoom(owner, pt)) touchesOwner = true
        else if (!roomPolys.some(rp => inRoom(rp, pt))) { broken = true; break }
      }
      if (!touchesOwner) broken = true
      if (broken) break
    }
    if (!broken) return false
    return true
  }

  function applyRoomContourChange(room, nextContour, okMsg) {
    if (locked(room)) return
    const project = getProject()
    if (!isSimplePolygon(nextContour, EPS)) return notify('修改后墙体存在自交或退化，已撤销。')
    const box = contourBounds(nextContour)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100 || Math.abs(signedArea(nextContour)) < 0.25) {
      return notify('房间尺寸超出允许范围（0.5–100m），已撤销。')
    }
    for (const other of project.rooms) {
      if (other.id !== room.id && roomsVerticallyOverlap(room, other, EPS) && polygonsOverlap(nextContour, roomContour(other), EPS)) {
        return notify('调整后会与「' + other.name + '」重叠，已撤销（可先缩窄相邻房间或拖动相邻墙体）。')
      }
    }
    const nextWalls = roomWalls({ ...room, contour: nextContour })
    for (const o of room.openings || []) {
      const nw = nextWalls[o.wall]
      if (!nw) continue
      if (o.width > nw.length - 0.02) {
        return notify('墙段缩短后小于已有门窗宽度，请先缩小或删除该墙门窗。')
      }
      if (o.offset + o.width > nw.length + EPS) {
        return notify('调整后门窗将超出墙段，原位置已保留。请先调整洞口位置。')
      }
    }
    project.version = 2
    room.contour = nextContour.map(([x, z]) => [Number(x.toFixed(3)), Number(z.toFixed(3))])
    delete room.x; delete room.z; delete room.width; delete room.depth
    const invalidRoutes = hasInvalidRoutes(project)
    dirty = true
    notify(invalidRoutes ? okMsg + '（原线路越界，已保留待修正）' : okMsg)
    onMutate({ rebuildScene: true })
    return true
  }

  function moveWallEdge(roomId, wallIndex, deltaInward) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room) return
    const contour = roomContour(room)
    const walls = roomWalls(room)
    const w = walls[wallIndex]
    if (!w) return
    const i0 = wallIndex
    const i1 = (wallIndex + 1) % contour.length
    const dx = w.inward[0] * deltaInward
    const dz = w.inward[1] * deltaInward
    const nextContour = contour.map((pt, idx) =>
      (idx === i0 || idx === i1) ? [pt[0] + dx, pt[1] + dz] : [...pt]
    )
    selectedRoomWall = { roomId, wallIndex }
    selectedCustomWallId = null
    selectedOpening = null
    applyRoomContourChange(room, nextContour, `已平移「${room.name}」墙 #${wallIndex + 1}（${deltaInward >= 0 ? '内缩' : '外扩'} ${Math.abs(deltaInward).toFixed(3)}m）。`)
  }

  function resizeRoomWallLength(roomId, wallIndex, targetLen, anchor = 'start') {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room) return
    const contour = roomContour(room)
    const walls = roomWalls(room)
    const w = walls[wallIndex]
    if (!w || !Number.isFinite(targetLen) || targetLen < 0.3 || targetLen > 100) {
      return notify('目标墙长应在 0.3 至 100 米之间。')
    }
    const diff = targetLen - w.length
    if (Math.abs(diff) < 0.005) return
    const i0 = wallIndex
    const i1 = (wallIndex + 1) % contour.length
    const [ux, uz] = w.dir
    const nextContour = contour.map(pt => [...pt])
    if (anchor === 'start') {
      nextContour[i1] = [w.b[0] + ux * diff, w.b[1] + uz * diff]
    } else if (anchor === 'end') {
      nextContour[i0] = [w.a[0] - ux * diff, w.a[1] - uz * diff]
    } else {
      nextContour[i0] = [w.a[0] - ux * (diff / 2), w.a[1] - uz * (diff / 2)]
      nextContour[i1] = [w.b[0] + ux * (diff / 2), w.b[1] + uz * (diff / 2)]
    }
    applyRoomContourChange(room, nextContour, `已将墙 #${wallIndex + 1} 长度调整为 ${targetLen.toFixed(3)} m。`)
  }

  function splitRoomWall(roomId, wallIndex) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room || locked(room)) return
    const contour = roomContour(room)
    const walls = roomWalls(room)
    const w = walls[wallIndex]
    if (!w || w.length < 0.6) return notify('该墙段过短，无法继续拆分。')
    if (contour.length >= 64) return notify('单个房间顶点数已达上限。')
    const mx = Number(((w.a[0] + w.b[0]) / 2).toFixed(3))
    const mz = Number(((w.a[1] + w.b[1]) / 2).toFixed(3))
    const nextContour = [...contour.slice(0, wallIndex + 1), [mx, mz], ...contour.slice(wallIndex + 1)]
    const split = Math.hypot(mx-w.a[0], mz-w.a[1])
    if (room.openings?.some(o=>o.wall===wallIndex && o.offset<split-EPS && o.offset+o.width>split+EPS)) {
      return notify('拆分点落在门窗内，未修改墙段。')
    }
    for (const o of room.openings || []) {
      if (o.wall > wallIndex) o.wall++
      else if (o.wall === wallIndex && o.offset >= split-EPS) {
        o.wall++
        o.offset = Math.max(0, o.offset - split)
      }
    }
    if (room.wallFinishes) {
      const mapped = {}
      for (const [index,mat] of Object.entries(room.wallFinishes)) {
        const i = Number(index)
        mapped[i>wallIndex ? i+1 : i] = mat
        if (i===wallIndex) mapped[i+1] = mat
      }
      room.wallFinishes = mapped
    }
    if (Array.isArray(room.openWalls) && room.openWalls.length) {
      const nextOpen = []
      for (const idx of room.openWalls) {
        if (idx === wallIndex) nextOpen.push(idx, idx + 1)
        else nextOpen.push(idx > wallIndex ? idx + 1 : idx)
      }
      room.openWalls = [...new Set(nextOpen)].sort((a, b) => a - b)
    }
    if (room.ceiling?.bare) room.ceiling.bare = room.ceiling.bare.flatMap(i => i === wallIndex ? [i, i + 1] : i > wallIndex ? i + 1 : i)
    project.version = 2
    room.contour = nextContour
    delete room.x; delete room.z; delete room.width; delete room.depth
    dirty = true
    notify(`已在墙 #${wallIndex + 1} 中点插入新拐角，可直接拖动形成 L 型或凹凸墙！`)
    onMutate({ rebuildScene: true })
  }

  function wallCompassLabel(w) {
    const [nx, nz] = w.inward
    if (nz > 0.5) return '北'
    if (nz < -0.5) return '南'
    if (nx > 0.5) return '西'
    if (nx < -0.5) return '东'
    return '斜'
  }

  function toggleRoomWallOpen(roomId, wallIndex) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room || locked(room)) return
    const walls = roomWalls(room)
    if (!walls[wallIndex]) return
    project.version = 2
    const cur = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
    const removing = !cur.has(wallIndex)
    if (removing) {
      if (room.openings?.some(o=>o.wall===wallIndex) && !confirm('开放此墙将移除其门窗，继续？')) return
      cur.add(wallIndex)
      if (room.openings?.length) {
        room.openings = room.openings.filter(o => o.wall !== wallIndex)
      }
    } else {
      cur.delete(wallIndex)
    }
    if (cur.size) room.openWalls = [...cur].sort((a, b) => a - b)
    else delete room.openWalls
    dirty = true
    notify(removing
      ? `已去掉「${room.name}」墙 #${wallIndex + 1}（${wallCompassLabel(walls[wallIndex])}墙），该边现在完全敞开无墙！`
      : `已恢复「${room.name}」墙 #${wallIndex + 1}（${wallCompassLabel(walls[wallIndex])}墙）实体墙。`)
    onMutate({ rebuildScene: true })
  }

  function setAllRoomWallsOpen(roomId, openAll) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room || locked(room)) return
    const walls = roomWalls(room)
    project.version = 2
    if (openAll) {
      if (room.openings?.length && !confirm('开放全部墙面将移除房间的门窗，继续？')) return
      room.openWalls = walls.map(w => w.index)
      room.openings = []
    } else {
      delete room.openWalls
    }
    dirty = true
    notify(openAll
      ? `已去掉「${room.name}」全部 ${walls.length} 面墙，现为纯地板敞开区域（随时可单独点恢复任意一面墙）！`
      : `已恢复「${room.name}」全部实体墙。`)
    onMutate({ rebuildScene: true })
  }

  function onWallPoint(wx, wz) {
    if (!wallStart) {
      wallStart = [Number(wx.toFixed(3)), Number(wz.toFixed(3))]
      notify('已选隔墙起点 A，请点击终点 B（支持自动横平竖直吸附）。')
      onMutate()
      return
    }
    const len = Math.hypot(wx - wallStart[0], wz - wallStart[1])
    if (len < 0.25) return notify('隔墙长度至少 0.25 米，请拉开距离再点终点 B。')
    const project = getProject()
    project.version = 2
    if (!project.walls) project.walls = []
    const activeLevel = getLevel() ?? 1
    const sameLevelRoom = project.rooms.find(r => roomLevel(r) === activeLevel)
    const elev = sameLevelRoom ? roomElevation(sameLevelRoom) : 0
    const wallH = sameLevelRoom ? sameLevelRoom.height : 2.8
    const defaultMat = project.materials.find(m => m.surface === 'wall')?.id
    const id = nextId('wall', project.walls)
    const newWall = {
      id,
      name: `新增隔墙 ${project.walls.length + 1}`,
      level: activeLevel,
      elevation: elev,
      a: wallStart,
      b: [Number(wx.toFixed(3)), Number(wz.toFixed(3))],
      height: Number(wallH.toFixed(3)),
      thickness: 0.12
    }
    if (defaultMat) newWall.material = defaultMat
    project.walls.push(newWall)
    wallStart = null
    mode = 'select'
    selectedCustomWallId = id
    selectedRoomWall = null
    selectedOpening = null
    dirty = true
    notify(`已添加「${newWall.name}」（长 ${len.toFixed(3)}m），可拖端点改长短或在右侧改高度/材质！`)
    onMutate({ rebuildScene: true })
  }

  function updateCustomWallEnds(wallId, nextA, nextB) {
    const project = getProject()
    const cw = (project.walls || []).find(w => w.id === wallId)
    if (!cw) return
    const len = Math.hypot(nextB[0] - nextA[0], nextB[1] - nextA[1])
    if (len < 0.2 || len > 100) return notify('隔墙长度须在 0.2 至 100 米之间。')
    for (const o of cw.openings || []) {
      if (o.width > len - 0.02) return notify('隔墙缩短后小于已有门窗宽度，请先缩小或删除该隔墙门窗。')
      if (o.offset + o.width > len + EPS) return notify('调整后门窗将超出隔墙，已取消。')
    }
    cw.a = [Number(nextA[0].toFixed(3)), Number(nextA[1].toFixed(3))]
    cw.b = [Number(nextB[0].toFixed(3)), Number(nextB[1].toFixed(3))]
    dirty = true
    notify(`已更新「${cw.name}」位置与长度（${len.toFixed(3)} m）。`)
    onMutate({ rebuildScene: true })
  }

  async function uploadFile(file) {
    const safeName = safeAssetFilename(file.name)
    if (/\.dwg$/i.test(file.name)) return notify('读不了 DWG。请在 CAD 软件里另存为 DXF（ASCII 格式）再上传。')
    if (!safeName) return notify('仅支持 PNG、JPG、WebP、PDF 或 DXF 平面图文件。')
    notify('正在上传平面图…')
    try {
      const res = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'X-Asset-Name': safeName, 'Content-Type': file.type || 'application/octet-stream' },
        body: await file.arrayBuffer()
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '上传失败。')
      const project = getProject()
      project.version = 2
      if (/\.dxf$/i.test(safeName)) {
        pendingDxf = { file: safeName, ...data.dxf, plan: Math.max(0, data.dxf.plans.findIndex(p => p.chosen)), level: getLevel() || 1 }
        project.floorplan = { file: safeName, pixelsPerMeter: 100, origin: [0, 0] }
        dirty = true
        notify(data.dxf.rooms.length ? `读出 ${data.dxf.rooms.length} 个房间，请在右侧核对后导入。` : '图里没有围出房间。')
        onMutate()
        return
      }
      if (/\.pdf$/i.test(safeName)) {
        pendingDxf = null
        project.floorplan = { file: safeName, pixelsPerMeter: 100, origin: [0, 0] }
        dirty = true
        notify('PDF 图纸已上传至 private/assets/' + safeName + '，可复制 AI 识图任务提取户型。')
        onMutate()
        return
      }
      if (project.rooms.length && !confirm('替换底图会清空当前房间、家具与线路。保留快照并继续？')) return
      const dims = await readImageSize(data.url)
      pendingDxf = null
      if (project.rooms.length) {
        previousSnapshot = structuredClone({
          title: project.title,
          rooms: project.rooms,
          routes: project.routes,
          items: project.items,
          cameras: project.cameras
        })
      }
      project.rooms = []
      project.routes = []
      if (project.items) project.items = []
      if (project.cameras) project.cameras = []
      project.floorplan = {
        file: safeName,
        pixelsPerMeter: Math.max(10, Math.round(dims.width / 10)),
        origin: [0, 0],
        opacity: 0.92,
        widthPx: dims.width,
        heightPx: dims.height
      }
      hideRooms = false
      dirty = true
      mode = 'calibrate'
      calibPoints = []
      setRoom(null)
      notify('已自动清空旧户型并替换为新平面图！先点两点校准比例尺，或直接点「画房间」/ 复制 AI 识图指令建模。')
      onMutate({ rebuildScene: true })
    } catch (err) {
      notify(err.message || '上传平面图失败。')
    }
  }

  const dxfPlan = () => pendingDxf.plans[pendingDxf.plan]
  /** 图纸读出的结果：选哪张图、放哪一层、要核对什么。导入后提示留着，点一下跳到那间房。 */
  function dxfBox() {
    const box = el('section', '', 'detail dxf-read'), { plans, done } = pendingDxf, { rooms, review, size } = dxfPlan(), project = getProject()
    const count = kind => rooms.flatMap(r => r.openings).filter(o => o.kind === kind).length, archways = count('archway')
    const summary = `${rooms.length} 间房，${count('door')} 扇门，${count('window')} 扇窗${archways ? `，${archways} 个洞口` : ''}`
    box.append(el('strong', (done ? '已导入 ' : '图纸读出 ') + summary), el('p', `总尺寸约 ${size.width.toFixed(2)} × ${size.depth.toFixed(2)} 米，图纸单位 ${pendingDxf.unitGuess}`))
    if (!done && plans.length > 1) {
      const pick = el('select')
      pick.append(...plans.map((p, i) => { const o = el('option', `${p.title}（${p.rooms.length} 间）`); o.value = i; return o }))
      pick.value = pendingDxf.plan
      pick.onchange = () => { pendingDxf.plan = Number(pick.value); onMutate() }
      box.append(el('small', '文件里有几张图，用哪一张'), pick)
    }
    if (!done) {
      const level = el('input')
      Object.assign(level, { type: 'number', min: -5, max: 50, step: 1, value: pendingDxf.level })
      level.onchange = () => { const v = Number(level.value); if (Number.isInteger(v) && v && v >= -5 && v <= 50) pendingDxf.level = v; else level.value = pendingDxf.level }
      box.append(button(project.rooms.length ? '替换现有户型' : '导入', () => importDxfRooms(true), 'primary full'))
      if (project.rooms.length) box.append(el('small', '或者加到第几层（-1 是地下一层）'), level, button('加到这一层', () => importDxfRooms(false), 'muted full'))
    }
    if (review.length) {
      const list = el('ul')
      for (const v of review) {
        const li = el('li'), room = done && v.room && project.rooms.find(r => done.includes(r.id) && r.name === v.room)
        li.append(room ? button(v.text, () => { setRoom(room.id); onMutate() }) : el('span', v.text))
        list.append(li)
      }
      box.append(el('p', `需要核对 ${review.length} 处：`), list)
    }
    if (done) box.append(button('核对完了', () => { pendingDxf = null; onMutate() }, 'muted full'))
    return box
  }

  function importDxfRooms(replaceAll) {
    if (!pendingDxf?.rooms?.length) return
    const project = getProject()
    if (replaceAll && project.rooms.length && !confirm('替换户型会移除原房间、家具和线路，继续？')) return
    const { rooms, thicknessMm } = dxfPlan(), level = replaceAll ? 1 : pendingDxf.level
    const added = addDxfRooms(project, rooms, { replace: replaceAll, level, thicknessMm })
    if (!added.length) return notify('没有可导入的新房间（均与现有空间重叠）。')
    dirty = true
    pendingDxf.done = added.map(r => r.id)
    setRoom(level === 1 ? null : added[0].id)
    notify(`已导入 ${added.length} 个房间，请逐条核对右侧的提示。`)
    onMutate({ rebuildScene: true })
  }

  function buildAiPrompt() {
    const project = getProject()
    const fp = project.floorplan
    const fileLine = fp ? `private/assets/${fp.file}` : '（请先上传平面图文件到 private/assets/）'
    const scaleLine = fp?.pixelsPerMeter
      ? `当前已校准比例尺：${fp.pixelsPerMeter} px/m，底图原点：[${(fp.origin || [0, 0]).join(', ')}] m`
      : '尚未校准比例尺，请先核对图中已知尺寸并换算为米'
    return [
      `请阅读本地平面图 ${fileLine} 和 docs/DATA.md（Schema v2）。`,
      `${scaleLine}。`,
      '1. 先列明图中可确认的房间名称、尺寸（米）、多边形角点与门窗开口，无法确认的部分请向我提问，不要猜测。',
      '2. 将确认后的多边形房间（contour）与门窗（openings）写入 private/project.json（version: 2），保留当前 floorplan 与 materials 配置。',
      '3. 运行 npm run check 校验无误后提醒我刷新查看 2D/3D 效果。'
    ].join('\n')
  }

  async function runVisionAnalyze() {
    const project = getProject()
    const fp = project.floorplan
    if (!fp?.file) return notify('请先上传一张平面图。')
    if (analyzing) return
    analyzing = true
    notify('正在调用多模态视觉模型自动识别尺寸、房间与门窗…', true)
    onMutate()
    try {
      const res = await fetch('/api/floorplan/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: fp.file })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '自动识图失败。')
      auditReport = data
      if (data.rooms?.length) {
        if (project.rooms.length && !previousSnapshot) {
          previousSnapshot = structuredClone({
            title: project.title, rooms: project.rooms, routes: project.routes,
            items: project.items, cameras: project.cameras
          })
        }
        project.version = 2
        if ((project.routes.length || project.items?.length) && !confirm('替换现有户型将清除原线路和家具，继续？')) return
        project.rooms = data.rooms
        project.routes = []
        project.items = []
        if (data.pixelsPerMeter) fp.pixelsPerMeter = data.pixelsPerMeter
        hideRooms = false
        dirty = true
        setRoom(data.rooms[0]?.id || null)
      }
      const warnCount = (data.summary?.errorCount || 0) + (data.summary?.warningCount || 0)
      notify(warnCount
        ? `已识别 ${data.rooms?.length || 0} 个房间，发现 ${warnCount} 处尺寸异常，请在右侧核对并修改！`
        : `自动识图完成：识别 ${data.rooms?.length || 0} 个房间，尺寸核验通过。`)
      onMutate({ rebuildScene: true })
    } catch (err) {
      notify(err.message || '自动识图失败。')
    } finally {
      analyzing = false
      onMutate()
    }
  }

  async function runDimensionAudit() {
    const project = getProject()
    if (!project.rooms.length) return notify('当前还没有房间可核验。')
    try {
      const res = await fetch('/api/floorplan/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rooms: project.rooms,
          annotations: auditReport?.annotations || [],
          materials: project.materials
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '尺寸核验失败。')
      auditReport = { ...(auditReport || {}), ...data }
      const issues = (data.summary?.errorCount || 0) + (data.summary?.warningCount || 0)
      notify(issues ? `尺寸核验完成：发现 ${issues} 处异常，已在图中橙色标出，请人工修改。` : '尺寸核验通过，未发现重叠或明显异常。')
      onMutate()
    } catch (err) {
      notify(err.message || '尺寸核验失败。')
    }
  }

  function getPlanState() {
    return {
      mode,
      calibPoints,
      draftPoints,
      wallStart,
      selectedCustomWallId,
      selectedRoomWall,
      selectedOpening,
      hideRooms,
      flaggedRoomIds: (auditReport?.warnings || [])
        .filter(w => w.roomId && (w.severity === 'error' || w.severity === 'warning'))
        .map(w => w.roomId),
      onCalibPoint(wx, wz) {
        if (calibPoints.length >= 2) calibPoints = []
        calibPoints.push([wx, wz])
        if (calibPoints.length === 1) notify('已选起点 A，请点击已知尺寸的另一端 B。')
        else notify('已选 A、B 两点，请在右侧输入真实米数并应用比例尺。')
        onMutate()
      },
      onDrawPoint(wx, wz, close) {
        if (close) return finishPolygon()
        draftPoints.push([wx, wz])
        notify('已标第 ' + draftPoints.length + ' 个顶点' + (draftPoints.length >= 3 ? '（点橙色起点或点「闭合生成房间」完成）' : ''))
        onMutate()
      },
      onWallPoint,
      onSelectCustomWall(id) {
        selectedCustomWallId = id
        selectedRoomWall = null
        selectedOpening = null
        notify('已选中隔墙，可拖两端点拉长/缩短，拖中点平移，或在右侧精确改尺寸和材质。')
        onMutate()
      },
      onUpdateCustomWall: updateCustomWallEnds,
      onSelectRoomWall(roomId, wallIndex) {
        selectedRoomWall = { roomId, wallIndex }
        selectedCustomWallId = null
        selectedOpening = null
        setRoom(roomId)
        notify(`已选中墙段 #${wallIndex + 1}，可在右侧改墙长、拆分拐角或设为全墙敞开。`)
        onMutate()
      },
      onMoveWallEdge: moveWallEdge,
      onSelectOpening(roomId, openingId, wallId = null) {
        selectedOpening = wallId ? { wallId, openingId } : { roomId, openingId }
        selectedCustomWallId = null
        selectedRoomWall = null
        if (roomId) setRoom(roomId)
        notify('已选中门窗：可在平面图直接按住沿墙拖动位置，或在右侧输入尺寸/偏移即时生效。')
        onMutate()
      },
      onMoveOpening: moveOpening,
      onPlaceOpening: placeOpening,
      onPlaceCustomWallOpening: placeCustomWallOpening,
      onMoveVertex: moveVertex
    }
  }

  function renderPanel(panel) {
    const project = getProject()
    const fp = project.floorplan

    // 一、工具切换条
    panel.append(el('h3', '2D 绘图、隔墙与门窗'))
    const toolRow = el('div', '', 'edit-tools')
    const modes = [
      ['select', '选择/拖点'],
      ['wall', '加隔墙'],
      ['draw', '画房间'],
      ['door', '加门'],
      ['window', '加窗'],
      ['archway', '加门洞']
    ]
    for (const [id, label] of modes) {
      const b = button(label, () => setMode(id))
      b.setAttribute('aria-pressed', String(mode === id))
      toolRow.append(b)
    }
    panel.append(toolRow)

    if (mode === 'draw') {
      const box = el('section', '', 'detail')
      box.append(el('p', '在左侧平面图依次点击房间角点（自动吸附 0.05m 与已有墙角），已标 ' + draftPoints.length + ' 点。'))
      const row = el('div', '', 'edit-row')
      const closeBtn = button('闭合生成房间', finishPolygon, 'primary')
      closeBtn.disabled = draftPoints.length < 3
      row.append(
        button('撤销一点', () => { draftPoints.pop(); onMutate() }, 'muted'),
        button('取消', () => setMode('select'), 'muted')
      )
      box.append(closeBtn, row)
      panel.append(box)
    } else if (mode === 'wall') {
      const box = el('section', '', 'detail')
      box.append(el('p', wallStart
        ? '已选起点 A，请点击终点 B 生成一面独立隔墙（自动吸附横平竖直，画完可自由改长短、高度或改为玻璃隔断）。'
        : '在左侧平面图点击起点 A 和终点 B 即可加一面独立墙（适合楼梯口围墙、玄关墙、干湿分离隔断，不必画成封闭房间）。'))
      const row = el('div', '', 'edit-row')
      if (wallStart) row.append(button('重选起点', () => { wallStart = null; onMutate() }, 'muted'))
      row.append(button('退出画墙', () => setMode('select'), 'muted'))
      box.append(row)
      panel.append(box)
    } else if (['door', 'window', 'archway'].includes(mode)) {
      panel.append(el('p', '点击平面图上的任意墙段即可放置' + openingPresets[mode].label + '；切回「选择/拖点」点击任意门窗即可改宽/改高/改位置。'))
    } else {
      panel.append(el('small', '提示：直接点击平面图上的「门 / 窗 / 隔墙 / 墙段中点方块」即可单独编辑该物件尺寸，拖动中点方块可推拉整面墙。'))
    }

    // 一点五、选中物件即时编辑器（点哪个物件，立刻出现对应的精确参数编辑卡）
    // A. 当前选中的门 / 窗 / 门洞编辑器（同时支持房间墙与独立隔墙）
    if (selectedOpening) {
      const isCustom = Boolean(selectedOpening.wallId)
      const opRoom = isCustom ? null : project.rooms.find(r => r.id === selectedOpening.roomId)
      const opCustomWall = isCustom ? (project.walls || []).find(w => w.id === selectedOpening.wallId) : null
      const hostList = isCustom ? opCustomWall?.openings : opRoom?.openings
      const op = hostList?.find(o => o.id === selectedOpening.openingId)
      const opWallLen = isCustom
        ? (opCustomWall ? Math.hypot(opCustomWall.b[0] - opCustomWall.a[0], opCustomWall.b[1] - opCustomWall.a[1]) : 0)
        : (opRoom && op ? (roomWalls(opRoom)[op.wall]?.length || 0) : 0)
      const opMaxH = isCustom ? (opCustomWall?.height || 2.8) : (opRoom?.height || 2.8)
      const hostTitle = isCustom
        ? `隔墙「${opCustomWall?.name || '隔墙'}」（墙长 ${opWallLen.toFixed(3)}m）`
        : `${opRoom?.name} · 墙 #${(op?.wall ?? 0) + 1}（墙长 ${opWallLen.toFixed(3)}m）`
      if (op && opWallLen > 0.1) {
        const opBox = el('section', '', 'detail edit-form')
        const tag = op.kind === 'door' ? '门' : op.kind === 'window' ? '窗' : '敞开门洞'
        const maxOff = Math.max(0, Number((opWallLen - op.width).toFixed(3)))
        const sameWallSiblings = (hostList || []).filter(prev => prev.id !== op.id && (isCustom || prev.wall === op.wall))
        let freeMin = 0, freeMax = maxOff
        for (const s of sameWallSiblings) {
          if (s.offset + s.width <= op.offset + EPS) freeMin = Math.max(freeMin, Number((s.offset + s.width).toFixed(3)))
          if (s.offset >= op.offset + op.width - EPS) freeMax = Math.min(freeMax, Number((s.offset - op.width).toFixed(3)))
        }
        freeMax = Math.max(freeMin, freeMax)

        opBox.append(el('strong', `当前选中：${tag} · ${hostTitle}`))
        opBox.append(el('small', freeMax - freeMin >= 0.02
          ? `平面图可直接按住该${tag}沿墙拖动 · 本段可滑移：${freeMin.toFixed(3)} ~ ${freeMax.toFixed(3)} m`
          : `左右均紧邻墙端或其他门窗（范围 ${freeMin.toFixed(3)}m），缩小宽度或移开相邻门窗后可滑动`))

        const kindSel = el('select')
        kindSel.add(new Option('门（带门框/开启线）', 'door'))
        kindSel.add(new Option('窗（带窗台与玻璃）', 'window'))
        kindSel.add(new Option('敞开门洞（无门扇）', 'archway'))
        kindSel.value = op.kind
        const wIn = el('input'); wIn.type = 'number'; wIn.step = '0.001'; wIn.min = '0.2'; wIn.max = String(Number(opWallLen.toFixed(3))); wIn.value = String(op.width)
        const hIn = el('input'); hIn.type = 'number'; hIn.step = '0.001'; hIn.min = '0.2'; hIn.max = String(opMaxH); hIn.value = String(op.height)
        const offIn = el('input'); offIn.type = 'number'; offIn.step = '0.001'; offIn.min = '0'; offIn.max = String(maxOff); offIn.value = String(op.offset)
        const sillIn = el('input'); sillIn.type = 'number'; sillIn.step = '0.001'; sillIn.min = '0'; sillIn.max = String(opMaxH); sillIn.value = String(typeof op.sill === 'number' ? op.sill : (op.kind === 'window' ? 0.85 : 0))
        const swingSel = el('select')
        swingSel.add(new Option('内开', 'in'))
        swingSel.add(new Option('起点铰链外开', 'out'))
        swingSel.add(new Option('终点铰链外开', 'out-right'))
        swingSel.add(new Option('起点铰链内开', 'left'))
        swingSel.add(new Option('终点铰链内开', 'right'))
        swingSel.add(new Option('推拉 / 无平开门扇', 'none'))
        swingSel.value = op.swing || 'in'

        const applyOpening = () => {
          if (locked(opRoom)) return
          const nw = Number(wIn.value), nh = Number(hIn.value), noff = Number(offIn.value), nsill = Number(sillIn.value)
          const nk = kindSel.value
          if (!Number.isFinite(nw) || nw < 0.2 || nw > opWallLen + EPS) return notify(`宽度须在 0.2 至 ${opWallLen.toFixed(3)} m 之间。`)
          if (!Number.isFinite(nh) || nh < 0.2 || nh > opMaxH + EPS) return notify(`高度须在 0.2 至 ${opMaxH.toFixed(3)} m 之间。`)
          const effSill = nk === 'window' ? Math.max(0, Number.isFinite(nsill) ? nsill : 0.85) : 0
          if (effSill + nh > opMaxH + EPS) return notify('窗台高 + 窗高超出墙体高度。')
          const allowMax = Math.max(0, opWallLen - nw)
          const rawOff = Number.isFinite(noff) ? noff : 0
          const clampedOff = Number(Math.max(0, Math.min(allowMax, rawOff)).toFixed(3))
          const blocker = sameWallSiblings.find(prev => clampedOff < prev.offset + prev.width - EPS && prev.offset < clampedOff + nw - EPS)
          if (blocker) {
            const bTag = blocker.kind === 'door' ? '门' : blocker.kind === 'window' ? '窗' : '门洞'
            offIn.value = String(op.offset)
            return notify(`偏移 ${clampedOff.toFixed(3)}m 会与同墙的${bTag}（${blocker.offset.toFixed(3)}~${(blocker.offset + blocker.width).toFixed(3)}m）重叠，请缩小宽度或移至空闲区段。`)
          }
          const wasClamped = Math.abs(clampedOff - rawOff) > 0.01
          op.kind = nk
          op.width = Number(nw.toFixed(3))
          op.height = Number(nh.toFixed(3))
          op.offset = clampedOff
          if (nk === 'window') { op.sill = Number(effSill.toFixed(3)); delete op.swing }
          else if (nk === 'door') { delete op.sill; op.swing = swingSel.value }
          else { delete op.sill; delete op.swing }
          dirty = true
          notify(`已更新${nk === 'door' ? '门' : nk === 'window' ? '窗' : '门洞'}：${op.width}×${op.height}m，偏移 ${op.offset.toFixed(3)}m${wasClamped ? `（最大允许偏移 ${allowMax.toFixed(3)}m，已自动贴边）` : ''}。`)
          onMutate({ rebuildScene: true })
        }

        // 输入任意数值后按回车或失焦立即生效，无需再点按钮；按钮同时保留
        for (const inp of [wIn, hIn, offIn, sillIn]) {
          inp.onchange = applyOpening
          inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); applyOpening() } }
        }
        kindSel.onchange = applyOpening
        swingSel.onchange = applyOpening

        // 沿墙位置滑块 + 微调按钮（解决手动输偏移不直观的问题）
        const offSliderLbl = el('small', `沿墙位置滑动（当前偏移 ${op.offset.toFixed(3)} m / 最大 ${maxOff.toFixed(3)} m）`)
        const offSlider = el('input')
        offSlider.type = 'range'
        offSlider.min = '0'
        offSlider.max = String(maxOff)
        offSlider.step = '0.001'
        offSlider.value = String(op.offset)
        offSlider.disabled = maxOff < 0.02
        offSlider.oninput = () => {
          offIn.value = Number(offSlider.value).toFixed(3)
          offSliderLbl.textContent = `沿墙位置滑动（目标偏移 ${Number(offSlider.value).toFixed(3)} m / 最大 ${maxOff.toFixed(3)} m）`
        }
        offSlider.onchange = () => {
          offIn.value = Number(offSlider.value).toFixed(3)
          applyOpening()
        }
        const nudgeRow = el('div', '', 'edit-row')
        nudgeRow.append(
          button('◀ -0.1m', () => { offIn.value = Math.max(0, Number((op.offset - 0.1).toFixed(3))).toFixed(3); applyOpening() }, 'muted'),
          button('居中', () => { offIn.value = ((freeMin + freeMax) / 2).toFixed(3); applyOpening() }, 'muted'),
          button('+0.1m ▶', () => { offIn.value = Math.min(maxOff, Number((op.offset + 0.1).toFixed(3))).toFixed(3); applyOpening() }, 'muted')
        )

        const grid = el('div', '', 'cal-inputs')
        const mkL = (t, inp) => { const l = el('label'); l.append(el('span', t), inp); return l }
        grid.append(mkL('宽度 (m)', wIn), mkL('高度 (m)', hIn), mkL('起点偏移 (m)', offIn))
        opBox.append(el('small', '开口类型'), kindSel, offSliderLbl, offSlider, nudgeRow, grid)
        if (op.kind === 'window') opBox.append(el('small', '窗台高度 (m，落地窗可填 0.1)'), sillIn)
        if (op.kind === 'door') opBox.append(el('small', '开门方向'), swingSel)
        const actRow = el('div', '', 'edit-row')
        actRow.append(
          button('应用门窗修改', applyOpening, 'primary'),
          button('删除', () => {
            if (locked(opRoom)) return
            if (isCustom) {
              opCustomWall.openings = (opCustomWall.openings || []).filter(x => x.id !== op.id)
              if (!opCustomWall.openings.length) delete opCustomWall.openings
            } else {
              opRoom.openings = (opRoom.openings || []).filter(x => x.id !== op.id)
            }
            selectedOpening = null
            dirty = true
            notify('已删除该门窗开口。')
            onMutate({ rebuildScene: true })
          }, 'muted')
        )
        opBox.append(actRow)
        panel.append(opBox)
      }
    }

    // B. 当前选中的独立隔墙编辑器（改长短 / 改高度 / 改厚度 / 换材质 / 删除）
    if (selectedCustomWallId) {
      const cw = (project.walls || []).find(w => w.id === selectedCustomWallId)
      if (cw) {
        const curLen = Math.hypot(cw.b[0] - cw.a[0], cw.b[1] - cw.a[1])
        const cwBox = el('section', '', 'detail edit-form')
        cwBox.append(el('strong', `当前选中隔墙：${cw.name}（长 ${curLen.toFixed(3)}m）`))
        const nameIn = el('input'); nameIn.value = cw.name
        const lenIn = el('input'); lenIn.type = 'number'; lenIn.step = '0.001'; lenIn.min = '0.2'; lenIn.max = '100'; lenIn.value = curLen.toFixed(3)
        const hIn = el('input'); hIn.type = 'number'; hIn.step = '0.001'; hIn.min = '0.2'; hIn.max = '20'; hIn.value = String(cw.height || 2.8)
        const tIn = el('input'); tIn.type = 'number'; tIn.step = '0.02'; tIn.min = '0.02'; tIn.max = '1.0'; tIn.value = String(cw.thickness || 0.12)
        const matSel = el('select')
        for (const m of project.materials.filter(x => x.surface === 'wall' || x.surface === 'wood')) {
          matSel.add(new Option(m.name, m.id))
        }
        matSel.add(new Option('超白玻璃隔断（透明带极窄框）', 'glass'))
        matSel.value = cw.material || project.materials.find(x => x.surface === 'wall')?.id || 'glass'
        const grid = el('div', '', 'cal-inputs')
        const mkL = (t, inp) => { const l = el('label'); l.append(el('span', t), inp); return l }
        grid.append(mkL('长度 (m)', lenIn), mkL('高度 (m)', hIn), mkL('厚度 (m)', tIn))
        cwBox.append(el('small', '隔墙名称'), nameIn, grid, el('small', '隔墙材质（支持半高矮墙/通顶实体墙/玻璃隔断）'), matSel)
        const row = el('div', '', 'edit-row')
        row.append(
          button('应用隔墙修改', () => {
            const nl = Number(lenIn.value), nh = Number(hIn.value), nt = Number(tIn.value)
            if (!Number.isFinite(nl) || nl < 0.2 || nl > 100) return notify('隔墙长度须在 0.2 至 100m 之间。')
            if (!Number.isFinite(nh) || nh < 0.2 || nh > 20) return notify('隔墙高度须在 0.2 至 20m 之间。')
            if (!Number.isFinite(nt) || nt < 0.02 || nt > 1) return notify('隔墙厚度须在 0.02 至 1m 之间。')
            for (const o of cw.openings || []) {
              if (o.width > nl - 0.02) return notify('隔墙缩短后小于已有门窗宽度，请先缩小或删除该隔墙门窗。')
              const sill = o.kind === 'window' && typeof o.sill === 'number' ? o.sill : (o.kind === 'window' ? 0.85 : 0)
              if (sill + o.height > nh + EPS) return notify('隔墙压低后小于已有门窗高度，请先调整门窗高度。')
              if (o.offset + o.width > nl + EPS) o.offset = Number(Math.max(0, nl - o.width).toFixed(3))
            }
            const ux = (cw.b[0] - cw.a[0]) / Math.max(1e-4, curLen)
            const uz = (cw.b[1] - cw.a[1]) / Math.max(1e-4, curLen)
            cw.name = nameIn.value.trim() || cw.name
            cw.b = [Number((cw.a[0] + ux * nl).toFixed(3)), Number((cw.a[1] + uz * nl).toFixed(3))]
            cw.height = Number(nh.toFixed(3))
            cw.thickness = Number(nt.toFixed(3))
            cw.material = matSel.value
            dirty = true
            notify(`已更新「${cw.name}」：长 ${nl.toFixed(3)}m × 高 ${cw.height}m。`)
            onMutate({ rebuildScene: true })
          }, 'primary'),
          button('删除隔墙', () => {
            project.walls = (project.walls || []).filter(w => w.id !== cw.id)
            selectedCustomWallId = null
            dirty = true
            notify('已删除该隔墙。')
            onMutate({ rebuildScene: true })
          }, 'muted')
        )
        cwBox.append(row)
        panel.append(cwBox)
      }
    }

    // C. 当前选中的房间墙段编辑器（精确变长/变短、插入拐角拆分、一键全墙敞开为三面墙）
    if (selectedRoomWall) {
      const rwRoom = project.rooms.find(r => r.id === selectedRoomWall.roomId)
      const rw = rwRoom ? roomWalls(rwRoom)[selectedRoomWall.wallIndex] : null
      if (rwRoom && rw) {
        const wBox = el('section', '', 'detail edit-form')
        wBox.append(el('strong', `当前选中墙段：${rwRoom.name} · 墙 #${selectedRoomWall.wallIndex + 1}（现长 ${rw.length.toFixed(3)}m）`))
        const lenIn = el('input'); lenIn.type = 'number'; lenIn.step = '0.001'; lenIn.min = '0.3'; lenIn.max = '100'; lenIn.value = rw.length.toFixed(3)
        const dirSel = el('select')
        dirSel.add(new Option('保持起点不动，延伸/缩短终点', 'start'))
        dirSel.add(new Option('保持终点不动，延伸/缩短起点', 'end'))
        dirSel.add(new Option('两端对称变长 / 变短', 'both'))
        wBox.append(
          el('small', '修改这面墙的目标长度（米）'), lenIn,
          el('small', '伸缩方式'), dirSel,
          button('应用新墙长', () => resizeRoomWallLength(rwRoom.id, selectedRoomWall.wallIndex, Number(lenIn.value), dirSel.value), 'primary')
        )
        const extraRow = el('div', '', 'edit-row')
        const isOpenWall = (rwRoom.openWalls || []).includes(selectedRoomWall.wallIndex)
        extraRow.append(
          button('+ 拆分为两段墙', () => splitRoomWall(rwRoom.id, selectedRoomWall.wallIndex), 'muted'),
          button(isOpenWall ? '恢复这面实体墙' : '去掉这面墙（无墙）', () => toggleRoomWallOpen(rwRoom.id, selectedRoomWall.wallIndex), isOpenWall ? 'primary' : 'muted')
        )
        wBox.append(extraRow)
        panel.append(wBox)
      }
    }

    // D. 本层独立隔墙列表（即使隔墙与主墙/门窗完全重合，也可直接从列表选中、编辑或删除）
    const activeLv = getLevel()
    const levelWalls = (project.walls || []).filter(w=>!w.arc).filter(w => activeLv == null || (Number.isInteger(w.level) ? w.level : 1) === activeLv)
    if (levelWalls.length) {
      const lvLabel = activeLv == null ? '全屋' : (activeLv < 0 ? `B${Math.abs(activeLv)}` : `${activeLv}F`)
      panel.append(el('h3', `${lvLabel} 独立隔墙（${levelWalls.length} 道）`))
      const wListBox = el('section', '', 'detail edit-openings')
      for (const cw of levelWalls) {
        const len = Math.hypot(cw.b[0] - cw.a[0], cw.b[1] - cw.a[1])
        const opCount = cw.openings?.length || 0
        const isSel = selectedCustomWallId === cw.id
        const row = el('div', '', 'edit-opening-row')
        const pickBtn = button(
          `${cw.name} · ${len.toFixed(3)}×${(cw.height || 2.8).toFixed(1)}m${opCount ? `（${opCount}门窗）` : ''}`,
          () => {
            selectedCustomWallId = cw.id
            selectedRoomWall = null
            selectedOpening = null
            setMode('select')
            notify(`已选中「${cw.name}」，可拖端点改长短或在上方精确改尺寸/删除。`)
          },
          isSel ? 'primary' : 'muted'
        )
        pickBtn.setAttribute('aria-pressed', String(isSel))
        const delBtn = button('删除', () => {
          project.walls = (project.walls || []).filter(w => w.id !== cw.id)
          if (selectedCustomWallId === cw.id) selectedCustomWallId = null
          if (selectedOpening?.wallId === cw.id) selectedOpening = null
          dirty = true
          notify(`已删除「${cw.name}」。`)
          onMutate({ rebuildScene: true })
        }, 'muted')
        row.append(pickBtn, delBtn)
        wListBox.append(row)
      }
      panel.append(wListBox)
    }

    // 二、底图导入与比例尺校准
    panel.append(el('h3', '平面底图与比例尺'))
    const fileInput = el('input')
    fileInput.type = 'file'
    fileInput.accept = '.png,.jpg,.jpeg,.webp,.pdf,.dxf'
    fileInput.hidden = true
    fileInput.onchange = () => {
      if (fileInput.files?.[0]) uploadFile(fileInput.files[0])
      fileInput.value = ''
    }
    panel.append(fileInput, button(fp ? '更换平面图 (PNG/JPG/PDF/DXF)' : '上传平面图 (PNG/JPG/PDF/DXF)', () => fileInput.click(), 'muted full'))

    if (fp) {
      const meta = el('section', '', 'detail')
      meta.append(el('strong', fp.file), el('p', '当前比例尺：' + fp.pixelsPerMeter + ' px/m'))
      if (fp.widthPx && fp.heightPx) {
        const calBtn = button(mode === 'calibrate' ? '取消校准' : '两点校准比例尺', () => {
          setMode(mode === 'calibrate' ? 'select' : 'calibrate')
          if (mode === 'calibrate') notify('请依次点击底图上一段已知真实长度的两端 A 和 B。')
        }, 'muted full')
        calBtn.setAttribute('aria-pressed', String(mode === 'calibrate'))
        meta.append(calBtn)

        if (mode === 'calibrate' && calibPoints.length === 2) {
          const curDist = Math.hypot(
            calibPoints[1][0] - calibPoints[0][0],
            calibPoints[1][1] - calibPoints[0][1]
          )
          const calForm = el('div', '', 'edit-cal')
          const lenInput = el('input')
          lenInput.type = 'number'
          lenInput.step = '0.01'
          lenInput.min = '0.1'
          lenInput.max = '200'
          lenInput.value = curDist.toFixed(3)
          lenInput.placeholder = '真实长度（米）'
          const apply = button('应用比例尺', () => {
            const realM = Number(lenInput.value)
            if (!Number.isFinite(realM) || realM <= 0.05 || realM > 200) {
              return notify('请输入 0.05 至 200 米之间的有效真实长度。')
            }
            const pixelDist = curDist * fp.pixelsPerMeter
            const nextPpm = Number((pixelDist / realM).toFixed(3))
            if (nextPpm < 1 || nextPpm > 10000) return notify('换算比例尺超出 1–10000 px/m 范围，请重新点选两点。')
            fp.pixelsPerMeter = nextPpm
            calibPoints = []
            mode = 'select'
            dirty = true
            notify('比例尺已校准为 ' + nextPpm + ' px/m。')
            onMutate()
          }, 'primary')
          calForm.append(el('small', '输入 A—B 真实长度（米）：'), lenInput, apply)
          meta.append(calForm)
        }

        const opLabel = el('small', '底图透明度：' + Math.round((fp.opacity ?? 0.45) * 100) + '%')
        const opRange = el('input')
        opRange.type = 'range'
        opRange.min = '0'
        opRange.max = '1'
        opRange.step = '0.001'
        opRange.value = String(fp.opacity ?? 0.45)
        opRange.oninput = () => {
          fp.opacity = Number(opRange.value)
          opLabel.textContent = '底图透明度：' + Math.round(fp.opacity * 100) + '%'
          dirty = true
          onMutate()
        }
        const hideLabel = el('label', '', 'render-check')
        const hideBox = el('input')
        hideBox.type = 'checkbox'
        hideBox.checked = hideRooms
        hideBox.onchange = () => {
          hideRooms = hideBox.checked
          onMutate()
        }
        hideLabel.append(hideBox, document.createTextNode('仅看新底图（隐藏已有房间层）'))
        meta.append(opLabel, opRange, hideLabel)
      }
      if (previousSnapshot) {
        meta.append(button('撤销替换（恢复旧房间）', () => {
          project.title = previousSnapshot.title
          project.rooms = previousSnapshot.rooms
          project.routes = previousSnapshot.routes
          if (previousSnapshot.items) project.items = previousSnapshot.items
          if (previousSnapshot.cameras) project.cameras = previousSnapshot.cameras
          previousSnapshot = null
          hideRooms = false
          dirty = true
          notify('已恢复替换前的房间，可叠加在新底图上核对。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      if (project.rooms.length) {
        meta.append(button('清空当前房间', () => {
          previousSnapshot = structuredClone({
            title: project.title,
            rooms: project.rooms,
            routes: project.routes,
            items: project.items,
            cameras: project.cameras
          })
          project.rooms = []
          project.routes = []
          if (project.items) project.items = []
          if (project.cameras) project.cameras = []
          hideRooms = false
          setRoom(null)
          dirty = true
          mode = 'draw'
          notify('已清空当前房间，可直接沿底图描边（画完至少 1 个房间后即可保存）。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      meta.append(button('移除底图引用', () => {
        delete project.floorplan
        pendingDxf = null
        hideRooms = false
        dirty = true
        onMutate()
      }, 'muted'))
      panel.append(meta)
    }

    if (pendingDxf?.rooms?.length) {
      panel.append(dxfBox())
    } else if (pendingDxf) {
      const box = el('section', '', 'detail dxf-read')
      box.append(el('strong', '图里没有围出房间'), el('p', pendingDxf.review[0]?.text || '墙线可能没有连上，或者整张图是一张图片。可以改传图片，对着底图描。'))
      panel.append(box)
    }

    // 三、当前选中房间编辑
    const roomId = getRoom()
    const activeRoom = project.rooms.find(r => r.id === roomId)
    if (activeRoom) {
      panel.append(el('h3', '当前房间属性'))
      const form = el('section', '', 'detail edit-form')
      const nameInput = el('input')
      nameInput.value = activeRoom.name
      nameInput.maxLength = 80
      nameInput.onchange = () => {
        const val = nameInput.value.trim()
        if (!val) { nameInput.value = activeRoom.name; return }
        activeRoom.name = val
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const kindSel = el('select')
      for (const [k, label] of roomKinds) kindSel.add(new Option(label, k))
      kindSel.value = activeRoom.kind
      kindSel.onchange = () => {
        activeRoom.kind = kindSel.value
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const hInput = el('input')
      hInput.type = 'number'
      hInput.step = '0.001'
      hInput.min = '1'
      hInput.max = '20'
      hInput.value = String(activeRoom.height)
      hInput.onchange = () => {
        const h = Number(hInput.value)
        if (!Number.isFinite(h) || h < 1 || h > 20) { hInput.value = String(activeRoom.height); return }
        activeRoom.height = h
        hasInvalidRoutes(project)
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const levelInput = el('input')
      levelInput.type = 'number'
      levelInput.step = '1'
      levelInput.min = '-5'
      levelInput.max = '50'
      levelInput.value = String(roomLevel(activeRoom))
      levelInput.onchange = () => {
        const lv = Number(levelInput.value)
        if (!Number.isInteger(lv) || lv === 0 || lv < -5 || lv > 50) {
          levelInput.value = String(roomLevel(activeRoom))
          return notify('楼层须为非 0 整数（如 -1 表示 B1，1 表示 1F，2 表示 2F）。')
        }
        project.version = 2
        activeRoom.level = lv
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const elevInput = el('input')
      elevInput.type = 'number'
      elevInput.step = '0.1'
      elevInput.min = '-30'
      elevInput.max = '200'
      elevInput.value = String(roomElevation(activeRoom))
      elevInput.onchange = () => {
        const ev = Number(elevInput.value)
        if (!Number.isFinite(ev) || ev < -30 || ev > 200) { elevInput.value = String(roomElevation(activeRoom)); return }
        const probe = { ...activeRoom, elevation: ev }
        for (const other of project.rooms) {
          if (other.id !== activeRoom.id && roomsVerticallyOverlap(probe, other, EPS) && polygonsOverlap(roomContour(activeRoom), roomContour(other), EPS)) {
            elevInput.value = String(roomElevation(activeRoom))
            return notify('修改标高后会与「' + other.name + '」空间重叠，已撤销。')
          }
        }
        project.version = 2
        activeRoom.elevation = ev
        hasInvalidRoutes(project)
        dirty = true
        onMutate({ rebuildScene: true })
      }
      for (const field of [levelInput,elevInput,hInput]) field.disabled = Boolean(activeRoom.geometryLocked)
      const measurement = el('input')
      measurement.maxLength = 100
      measurement.value = activeRoom.measurementSource || ''
      measurement.placeholder = '测量日期、图纸版本或记录编号'
      measurement.onchange = () => {
        project.version = 2
        if (measurement.value.trim()) activeRoom.measurementSource = measurement.value.trim()
        else delete activeRoom.measurementSource
        markDirty()
      }
      form.append(el('small','尺寸依据（留空表示待复核）'), measurement,
        button(activeRoom.geometryLocked ? '解锁实测尺寸' : '锁定实测尺寸', () => {
          project.version = 2
          activeRoom.geometryLocked = !activeRoom.geometryLocked
          dirty = true
          onMutate({rebuildScene:false})
        },'muted full'),
        el('small', '房间名称（面积 ' + roomArea(activeRoom).toFixed(3) + ' m²）'), nameInput,
        el('small', '用途预设'), kindSel,
        el('small', '所在楼层（如 -1=B1, 1=1F, 2=2F）'), levelInput,
        el('small', '楼层底面标高（米）'), elevInput,
        el('small', '层高（米）'), hInput
      )

      // 单面墙体一键去墙 / 恢复（可去掉过道/楼梯口任意不需要的墙，或全部去墙仅留地板）
      const rWalls = roomWalls(activeRoom)
      const openSet = new Set(Array.isArray(activeRoom.openWalls) ? activeRoom.openWalls : [])
      form.append(el('small', '单面墙体开关（点某面墙可彻底去掉或恢复，适合过道/楼梯口/纯地板）：'))
      const wallGrid = el('div', '', 'preset-grid')
      for (const w of rWalls) {
        const isOpen = openSet.has(w.index)
        const dirTag = wallCompassLabel(w)
        const wb = button(`墙#${w.index + 1} ${dirTag} ${w.length.toFixed(1)}m · ${isOpen ? '已去墙' : '实墙'}`, () => {
          toggleRoomWallOpen(activeRoom.id, w.index)
        })
        wb.setAttribute('aria-pressed', String(isOpen))
        wallGrid.append(wb)
      }
      const wallAllRow = el('div', '', 'edit-row')
      wallAllRow.append(
        button('全部去墙（仅留地板）', () => setAllRoomWallsOpen(activeRoom.id, true), 'muted'),
        button('恢复全部实墙', () => setAllRoomWallsOpen(activeRoom.id, false), 'muted')
      )
      form.append(wallGrid, wallAllRow)

      if (activeRoom.openings?.length) {
        form.append(el('small', '墙体开口（' + activeRoom.openings.length + ' · 点「编辑」或直接点图上门窗即可改尺寸）'))
        for (const [idx, o] of activeRoom.openings.entries()) {
          const row = el('div', '', 'edit-opening')
          const tag = o.kind === 'door' ? '门' : o.kind === 'window' ? '窗' : '门洞'
          row.append(el('span', `${tag} #${o.wall + 1} · ${o.width}×${o.height}m`))
          row.append(button('编辑', () => {
            selectedOpening = { roomId: activeRoom.id, openingId: o.id }
            selectedCustomWallId = null
            selectedRoomWall = null
            mode = 'select'
            onMutate()
          }, 'mini'))
          if (o.kind === 'door') {
            row.append(button(opensOut(o) ? '外开' : '内开', () => {
              o.swing = hingeAtEnd(o) ? (opensOut(o) ? 'right' : 'out-right') : (opensOut(o) ? 'in' : 'out')
              dirty = true
              onMutate({ rebuildScene: true })
            }, 'mini'))
          }
          row.append(button('删除', () => {
            if (locked(activeRoom)) return
            activeRoom.openings.splice(idx, 1)
            if (selectedOpening?.openingId === o.id) selectedOpening = null
            dirty = true
            onMutate({ rebuildScene: true })
          }, 'mini'))
          form.append(row)
        }
      }

      if (project.rooms.length > 1) {
        form.append(button('删除该房间', () => {
          if (locked(activeRoom)) return
          if (!confirm('删除此房间和关联家具、线路、机位、跨层连接？')) return
          if (project.links) project.links=project.links.filter(l=>l.a!==activeRoom.id && l.b!==activeRoom.id)
          project.rooms = project.rooms.filter(r => r.id !== activeRoom.id)
          project.routes = project.routes.filter(rt => rt.room !== activeRoom.id)
          hasInvalidRoutes(project)
          if (project.items) project.items = project.items.filter(it => it.room !== activeRoom.id)
          if (project.cameras) project.cameras = project.cameras.filter(c => c.room !== activeRoom.id)
          dirty = true
          setRoom(null)
          notify('已删除房间「' + activeRoom.name + '」。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      panel.append(form)
    }

    // 四、AI 识图接入、尺寸异常核验与保存
    panel.append(el('h3', 'AI 自动识图与尺寸核验'))
    if (fp && /\.(?:png|jpe?g|webp)$/i.test(fp.file)) {
      const aiBtn = button(analyzing ? 'AI 正在识别尺寸与户型…' : 'AI 自动识别平面图并标尺寸', runVisionAnalyze, 'primary')
      aiBtn.disabled = analyzing
      panel.append(aiBtn)
    }
    if (project.rooms.length) {
      panel.append(button('核验当前全部尺寸与重叠异常', runDimensionAudit, 'muted full'))
    }

    if (auditReport) {
      const box = el('section', '', 'detail')
      const s = auditReport.summary || {}
      box.append(el('strong', `核验结果：${s.roomCount || 0} 房间 · ${s.errorCount || 0} 错误 · ${s.warningCount || 0} 警告`))
      if (auditReport.annotations?.length) {
        const annLine = auditReport.annotations.slice(0, 8)
          .map(a => `${a.label || a.rawText} ${a.valueMeters}m`).join(' · ')
        box.append(el('p', '识别标注：' + annLine))
      }
      for (const w of auditReport.warnings || []) {
        const row = el('div', '', 'audit-item ' + w.severity)
        const tag = w.severity === 'error' ? '需修正' : w.severity === 'warning' ? '请核对' : '提示'
        row.append(el('span', tag, 'badge ' + (w.severity === 'error' ? 'err' : w.severity === 'warning' ? 'warn' : '')), el('p', w.message))
        if (w.roomId) {
          row.append(button('定位修改', () => {
            hideRooms = false
            mode = 'select'
            setRoom(w.roomId)
            onMutate()
          }, 'mini'))
        }
        box.append(row)
      }
      if (!(auditReport.warnings || []).length) {
        box.append(el('p', '所有房间尺寸、面积与门窗开口均已通过一致性校验。'))
      }
      panel.append(box)
    }

    const cfgDetails = el('details', '', 'vision-cfg')
    cfgDetails.append(el('summary', '配置自动识图 API Key（Gemini / OpenAI）' + (visionCfg?.hasVisionApiKey ? ' · 已配置' : '')))
    const cfgBox = el('div', '', 'edit-form')
    const provSel = el('select')
    provSel.add(new Option('Gemini Vision API（推荐）', 'gemini'))
    provSel.add(new Option('OpenAI 兼容 Vision API', 'openai'))
    provSel.value = visionCfg?.visionProvider || 'gemini'
    const keyIn = el('input')
    keyIn.type = 'password'
    keyIn.placeholder = visionCfg?.hasVisionApiKey ? '已保存 API Key（留空保持不变）' : '填写 GEMINI_API_KEY 或 OpenAI Key'
    const modelIn = el('input')
    modelIn.placeholder = provSel.value === 'openai' ? 'gpt-4o' : 'gemini-2.5-flash'
    modelIn.value = visionCfg?.visionModel || ''
    provSel.onchange = () => { modelIn.placeholder = provSel.value === 'openai' ? 'gpt-4o' : 'gemini-2.5-flash' }
    cfgBox.append(
      el('small', '视觉模型接口'), provSel,
      el('small', 'API Key（仅存本地 private/cloud-config.json）'), keyIn,
      el('small', '模型名（可选）'), modelIn,
      button('保存识图配置', async () => {
        try {
          const res = await fetch('/api/render/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              visionProvider: provSel.value,
              visionApiKey: keyIn.value,
              visionModel: modelIn.value
            })
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error || '保存失败。')
          visionCfg = data.config
          notify('识图 API 配置已保存，点击上方「AI 自动识别平面图并标尺寸」即可使用。')
          onMutate()
        } catch (err) {
          notify(err.message || '保存配置失败。')
        }
      }, 'muted full')
    )
    cfgDetails.append(cfgBox)
    panel.append(cfgDetails)

    const copyAi = button('复制 AI 识图任务指令（免 Key 给对话助手）', async () => {
      const prompt = buildAiPrompt()
      try {
        await navigator.clipboard.writeText(prompt)
        notify('已复制 AI 识图指令，可直接粘贴给 Antigravity / Codex / Claude。')
      } catch {
        notify('浏览器未授予剪贴板权限，请手动复制下方指令。')
      }
    }, 'muted full')
    const saveBtn = button(dirty ? '保存到本地项目 *' : '保存到本地项目', async () => {
      const ok = await onSave()
      if (ok) {
        dirty = false
        onMutate()
      }
    }, 'primary')
    panel.append(copyAi, saveBtn, el('p', '保存后会写入 private/project.json 并自动备份，切到「3D 实景」即可实时查看。'))
  }

  return {
    getPlanState,
    renderPanel,
    reset(changedProject = false) {
      if (changedProject) {
        dirty = false
        previousSnapshot = null
        pendingDxf = null
        hideRooms = false
      }
      mode = 'select'
      calibPoints = []
      draftPoints = []
      wallStart = null
      selectedCustomWallId = null
      selectedRoomWall = null
      selectedOpening = null
    },
    isBusy() {
      return mode !== 'select'
    },
    cancelActive() {
      setMode('select')
    }
  }
}
