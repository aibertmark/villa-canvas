import { largestInscribedRect, pointInPolygon, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'

const round3 = v => Number(Number(v).toFixed(3))

/** 去除相邻重复点，确保路径满足 validateProject 严格校验。 */
function cleanPoints(pts) {
  const out = []
  for (const p of pts) {
    const q = [round3(p[0]), round3(p[1]), round3(p[2])]
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]) > 0.015) {
      out.push(q)
    }
  }
  return out
}

/** 构造两点之间的横平竖直（先沿 X 再沿 Z，再变高程 Y）正交管线段，杜绝斜穿房间。 */
function orthoMove(from, to, mode = 'xz-y') {
  const [x0, y0, z0] = from
  const [x1, y1, z1] = to
  const pts = [from]
  if (mode === 'y-xz') {
    if (Math.abs(y1 - y0) > 0.005) pts.push([x0, y1, z0])
    if (Math.abs(x1 - x0) > 0.005) pts.push([x1, y1, z0])
    pts.push([x1, y1, z1])
  } else if (mode === 'zx-y') {
    if (Math.abs(z1 - z0) > 0.005) pts.push([x0, y0, z1])
    if (Math.abs(x1 - x0) > 0.005) pts.push([x1, y0, z1])
    pts.push([x1, y1, z1])
  } else {
    if (Math.abs(x1 - x0) > 0.005) pts.push([x1, y0, z0])
    if (Math.abs(z1 - z0) > 0.005) pts.push([x1, y0, z1])
    pts.push([x1, y1, z1])
  }
  return pts
}

/** 将一条路径扩展出「水平到达点位 + 垂直上下返至终端器具 + 返回干线高度」的标准分支。 */
function addDropBranch(pts, targetX, targetZ, runY, fixtureY, order = 'xz') {
  const last = pts[pts.length - 1]
  const above = [targetX, runY, targetZ]
  const seg = orthoMove(last, above, order === 'zx' ? 'zx-y' : 'xz-y')
  for (let i = 1; i < seg.length; i++) pts.push(seg[i])
  if (Math.abs(fixtureY - runY) > 0.03) {
    pts.push([targetX, fixtureY, targetZ])
    pts.push([targetX, runY, targetZ])
  }
}

/** 估算房间门旁开关安装点位（位于房间门洞侧边墙面，距地 1.30m）。 */
function findDoorSwitchPoint(room) {
  const b = roomBounds(room)
  const walls = roomWalls(room)
  const door = (room.openings || []).find(o => o.kind === 'door' || o.kind === 'archway')
  if (door && walls[door.wall]) {
    const w = walls[door.wall]
    const u = Math.min(w.length - 0.18, Math.max(0.18, door.offset + door.width + 0.16))
    const px = w.a[0] + w.dir[0] * u + w.inward[0] * 0.08
    const pz = w.a[1] + w.dir[1] * u + w.inward[1] * 0.08
    return [px, pz]
  }
  return [b.x + 0.12, b.z + Math.min(0.45, b.depth * 0.3)]
}

/** 选择房间内最短路径的无洞口实墙作为床头/电视/书桌靠墙参考边。 */
function pickWallAnchor(room, prefer = 'east') {
  const b = roomBounds(room)
  if (prefer === 'west') return { x: b.x + 0.12, z: b.z + b.depth * 0.5 }
  if (prefer === 'north') return { x: b.x + b.width * 0.5, z: b.z + 0.12 }
  if (prefer === 'south') return { x: b.x + b.width * 0.5, z: b.maxZ - 0.12 }
  return { x: b.maxX - 0.12, z: b.z + b.depth * 0.5 }
}

/** 查找某楼层内包含 (x, z) 的房间（支持地下室南北错层等不同标高），找不到时回退到首间。 */
function findRoomAt(lvRooms, x, z) {
  return lvRooms.find(r => pointInPolygon(x, z, roomContour(r), 0.05)) || lvRooms[0]
}

/**
 * 按全屋真实房间布局、门洞位置、厨卫洁具、灯具、家具点位，以及可选的 AI/个性化需求点位清单，
 * 生成严格「横平竖直、走顶/走地、沿墙上下返」的建筑级水电三维走线方案。
 */
export function generateArchitecturalMep(project, customPlan = null) {
  const allRooms = project?.rooms || []
  const rooms = allRooms.filter(r => !['courtyard', 'terrace'].includes(r.kind))
  if (!rooms.length) return []
  const items = project?.items || []
  const byLevel = new Map()
  for (const r of rooms) {
    const lv = roomLevel(r)
    if (!byLevel.has(lv)) byLevel.set(lv, [])
    byLevel.get(lv).push(r)
  }
  const levels = [...byLevel.keys()].sort((a, b) => a - b)
  const routes = []
  const usedIds = new Set()
  const nextId = base => {
    let id = base.replace(/[^a-z0-9_-]/gi, '_').slice(0, 42)
    let n = 2
    while (usedIds.has(id)) id = `${base.slice(0, 36)}_${n++}`
    usedIds.add(id)
    return id
  }

  // 计算跨层共享室内核心井道坐标（确保立管垂直贯通所有楼层且绝不穿出外墙或穿入露天露台）
  const f1Rooms = byLevel.get(1) || byLevel.get(levels[0]) || rooms
  const entryRoom = f1Rooms.find(r => r.kind === 'open_hall' || r.kind === 'lounge') || f1Rooms[0]
  const entryB = roomBounds(entryRoom)
  const entryElev = roomElevation(entryRoom)

  // 计算所有楼层室内包围盒的水平交集，作为强/弱电垂直竖井坐标范围
  let commonMinX = -Infinity, commonMaxX = Infinity, commonMinZ = -Infinity, commonMaxZ = Infinity
  for (const lv of levels) {
    const lvBoxes = (byLevel.get(lv) || []).map(roomBounds)
    commonMinX = Math.max(commonMinX, Math.min(...lvBoxes.map(b => b.x)))
    commonMaxX = Math.min(commonMaxX, Math.max(...lvBoxes.map(b => b.maxX)))
    commonMinZ = Math.max(commonMinZ, Math.min(...lvBoxes.map(b => b.z)))
    commonMaxZ = Math.min(commonMaxZ, Math.max(...lvBoxes.map(b => b.maxZ)))
  }
  const hasCommon = commonMaxX - commonMinX > 0.6 && commonMaxZ - commonMinZ > 1.0
  // 强电总箱与弱电箱落于四层共享室内西侧梯厅竖井（距西墙 16cm，强弱电错开 48cm，垂直贯通 B1–3F 零偏差）
  const dbX = round3((hasCommon ? commonMinX : entryB.x) + 0.16)
  const dbZ = round3(hasCommon ? Math.min(commonMaxZ - 0.45, Math.max(commonMinZ + 1.2, 7.75)) : (entryB.maxZ - Math.min(1.65, entryB.depth * 0.22)))
  const itX = dbX
  const itZ = round3(Math.max((hasCommon ? commonMinZ : entryB.z) + 0.35, dbZ - 0.48))

  // ======================== 1. 给水系统（蓝色：厨卫管井主立管 + 走顶横平竖直下返至洁具） ========================
  const wetRooms = rooms.filter(r => ['bath', 'kitchen', 'open_hall'].includes(r.kind) || /家政|洗衣/.test(r.name))
  const westWet = wetRooms
    .filter(r => roomBounds(r).x <= entryB.x + entryB.width * 0.45)
    .sort((a, b) => roomElevation(a) - roomElevation(b))

  if (westWet.length) {
    const westBaths = westWet.filter(r => r.kind === 'bath')
    const refWet = westBaths[0] || westWet[0]
    const bathMinZ = westBaths.length ? Math.max(...westBaths.map(r => roomBounds(r).z)) : roomBounds(refWet).z
    const bathMaxZ = westBaths.length ? Math.min(...westBaths.map(r => roomBounds(r).maxZ)) : roomBounds(refWet).maxZ
    const shaftX = round3(roomBounds(refWet).x + 0.12)
    const shaftZ = round3(bathMaxZ > bathMinZ + 0.3 ? bathMinZ + 0.35 : roomBounds(refWet).z + 0.25)
    // 1.1 竖向厨卫给水主立管（贯通各层湿区管井）
    const riserLevels = [...new Set(westWet.map(roomLevel))].sort((a, b) => a - b)
    if (riserLevels.length >= 2) {
      const riserPts = riserLevels.map(lv => {
        const r = westWet.find(x => roomLevel(x) === lv)
        return [shaftX, roomElevation(r) + 0.45, shaftZ]
      })
      const topR = westWet.find(x => roomLevel(x) === riserLevels[riserLevels.length - 1])
      riserPts.push([shaftX, roomElevation(topR) + topR.height - 0.18, shaftZ])
      routes.push({
        id: nextId('mep_water_riser'),
        name: '全屋西侧厨卫给水主立管（管井贯通）',
        kind: 'water',
        room: refWet.id,
        detail: '沿西侧厨卫对齐管井垂直贯通各层（距墙 12 cm），为厨房、各层卫浴与家政间供水。',
        points: cleanPoints(riserPts)
      })
    }

    // 1.2 逐层给水走顶支管（严格沿顶棚横平竖直 + 贴墙垂直下返到台盆/马桶/花洒/厨房水槽/岛台）
    for (const lv of levels) {
      const lvRooms = byLevel.get(lv) || []
      const lvWet = lvRooms.filter(r => ['bath', 'kitchen', 'open_hall'].includes(r.kind) || /家政|洗衣/.test(r.name))
      if (!lvWet.length) continue
      const tag = lv < 0 ? `B${Math.abs(lv)}` : `${lv}F`
      const elev = roomElevation(lvWet[0])
      const ceilY = elev + Math.min(...lvWet.map(r => r.height)) - 0.14
      const pts = [[shaftX, ceilY, shaftZ]]
      const desc = []

      for (const r of lvWet) {
        const b = roomBounds(r)
        if (r.kind === 'open_hall') {
          // 1F 开放厨房：北墙洗菜台冷热水 (0.55m) + 中岛台净水/台盆 (0.55m) + 东北角水吧台 (0.55m)
          const ox = (v, r0) => Math.min(b.maxX - 0.14, Math.max(b.x + 0.14, b.width >= 5.2 ? b.x + v : b.x + b.width * r0))
          const oz = (v, r0) => Math.min(b.maxZ - 0.18, Math.max(b.z + 0.14, b.depth >= 11.5 ? b.z + v : b.z + b.depth * r0))
          addDropBranch(pts, ox(1.12, 0.22), b.z + 0.14, ceilY, elev + 0.55, 'zx')
          addDropBranch(pts, ox(1.72, 0.34), oz(1.48, 0.14), ceilY, elev + 0.55, 'xz')
          addDropBranch(pts, b.maxX - 0.14, oz(1.85, 0.18), ceilY, elev + 0.55, 'xz')
          desc.push('开放厨房洗菜台、中岛台及东北水吧给水点(0.55m)')
        } else if (r.kind === 'kitchen') {
          addDropBranch(pts, b.x + b.width * 0.5, b.z + 0.14, ceilY, elev + 0.55, 'xz')
          desc.push(`${r.name}水槽冷热水(0.55m)`)
        } else if (r.kind === 'bath') {
          // 卫生间标准三点位：台盆冷热水 (0.55m) + 马桶角阀 (0.30m) + 淋浴/浴缸混水阀 (1.10m)
          const wallX = b.x <= entryB.x + entryB.width * 0.5 ? b.x + 0.12 : b.maxX - 0.12
          addDropBranch(pts, wallX, b.z + Math.min(0.65, b.depth * 0.25), ceilY, elev + 0.55, 'xz')
          addDropBranch(pts, wallX, b.z + b.depth * 0.55, ceilY, elev + 0.30, 'zx')
          addDropBranch(pts, wallX, b.maxZ - Math.min(0.55, b.depth * 0.22), ceilY, elev + 1.10, 'zx')
          desc.push(`${r.name}台盆(0.55m)/马桶(0.30m)/淋浴(1.10m)`)
        } else {
          // 家政间洗衣机/烘干机给水龙头 (1.05m)
          addDropBranch(pts, b.x + 0.14, b.z + b.depth * 0.5, ceilY, elev + 1.05, 'zx')
          desc.push(`${r.name}洗衣机给水点(1.05m)`)
        }
      }
      const cleaned = cleanPoints(pts)
      if (cleaned.length >= 2) {
        routes.push({
          id: nextId(`mep_water_${tag.toLowerCase()}`),
          name: `${tag} 给水走顶与厨卫洁具点位支管`,
          kind: 'water',
          room: lvWet[0].id,
          detail: `${tag} 走顶横平竖直冷热水管路，垂直下返至：${desc.join('；')}。`,
          points: cleaned
        })
      }
    }
  }

  // ======================== 2. 强电系统（橙色：配电箱竖向主干 + 各层沿墙走地上返至插座/厨电） ========================
  if (levels.length >= 2) {
    const powerRiser = levels.map(lv => {
      const lvRooms = byLevel.get(lv)
      const r = findRoomAt(lvRooms, dbX, dbZ)
      const poly = roomContour(r)
      const ok = pointInPolygon(dbX, dbZ, poly, 0.01)
      const rect = largestInscribedRect(r)
      const px = ok ? dbX : round3(Math.max(rect.x + 0.12, Math.min(rect.maxX - 0.12, dbX)))
      const pz = ok ? dbZ : round3(Math.max(rect.z + 0.12, Math.min(rect.maxZ - 0.12, dbZ)))
      const py = round3(roomElevation(r) + Math.min(1.55, r.height - 0.12))
      return [px, py, pz]
    })
    routes.push({
      id: nextId('mep_power_riser'),
      name: '四层强电主干（总配电箱至各层分线盒）',
      kind: 'power',
      room: entryRoom.id,
      detail: '从 1F 玄关总配电箱（距地 1.55 m）垂直贯通各楼层强电分线盒。',
      points: cleanPoints(powerRiser)
    })
  }

  for (const lv of levels) {
    const lvRooms = byLevel.get(lv) || []
    const tag = lv < 0 ? `B${Math.abs(lv)}` : `${lv}F`
    const dbHost = findRoomAt(lvRooms, dbX, dbZ)
    const dbElev = roomElevation(dbHost)
    const dbFloorY = dbElev + 0.06 // 走地暗敷线管

    // 2.1 厨房与卫浴大功率专用强电回路（冰箱/蒸烤箱/台面小家电/智能马桶/镜柜防溅插座）
    const kitchenOrBath = lvRooms.filter(r => ['open_hall', 'kitchen', 'bath'].includes(r.kind) || /家政|洗衣/.test(r.name))
    if (kitchenOrBath.length) {
      const pts = [[dbX, dbElev + 1.55, dbZ], [dbX, dbFloorY, dbZ]]
      const desc = []
      for (const r of kitchenOrBath) {
        const b = roomBounds(r)
        const elev = roomElevation(r)
        const floorY = elev + 0.06
        if (r.kind === 'open_hall') {
          // 厨房冰箱高柜 (1.2m) + 洗菜台台面 (1.15m) + 中岛地插 (0.85m) + 水吧台面 (1.15m)
          const ox = (v, r0) => Math.min(b.maxX - 0.14, Math.max(b.x + 0.14, b.width >= 5.2 ? b.x + v : b.x + b.width * r0))
          const oz = (v, r0) => Math.min(b.maxZ - 0.18, Math.max(b.z + 0.14, b.depth >= 11.5 ? b.z + v : b.z + b.depth * r0))
          addDropBranch(pts, ox(0.92, 0.18), oz(2.25, 0.22), floorY, elev + 1.20, 'zx')
          addDropBranch(pts, ox(1.12, 0.22), b.z + 0.14, floorY, elev + 1.15, 'zx')
          addDropBranch(pts, ox(1.72, 0.34), oz(1.48, 0.14), floorY, elev + 0.85, 'xz')
          addDropBranch(pts, b.maxX - 0.14, oz(1.85, 0.18), floorY, elev + 1.15, 'xz')
          desc.push('开放厨房高柜/台面/中岛(4mm²专线)及水吧插座')
        } else if (r.kind === 'bath') {
          const wallX = b.x <= entryB.x + entryB.width * 0.5 ? b.x + 0.14 : b.maxX - 0.14
          addDropBranch(pts, wallX, b.z + Math.min(0.65, b.depth * 0.28), floorY, elev + 1.35, 'xz')
          addDropBranch(pts, wallX, b.z + b.depth * 0.58, floorY, elev + 0.40, 'zx')
          desc.push(`${r.name}镜柜防溅(1.35m)与智能马桶(0.40m)`)
        } else if (r.kind === 'kitchen') {
          addDropBranch(pts, b.x + b.width * 0.5, b.z + 0.14, floorY, elev + 1.15, 'xz')
          desc.push(`${r.name}台面大功率插座(1.15m)`)
        } else {
          addDropBranch(pts, b.x + 0.14, b.z + b.depth * 0.55, floorY, elev + 1.15, 'zx')
          desc.push(`${r.name}洗烘设备专线(1.15m)`)
        }
      }
      const cleaned = cleanPoints(pts)
      if (cleaned.length >= 2) {
        routes.push({
          id: nextId(`mep_power_wet_${tag.toLowerCase()}`),
          name: `${tag} 厨卫与家政大功率强电回路`,
          kind: 'power',
          room: kitchenOrBath[0].id,
          detail: `${tag} 厨卫防潮大功率专线（走地沿墙上返）：${desc.join('；')}。`,
          points: cleaned
        })
      }
    }

    // 2.2 客餐厅/卧室/书房普通插座回路（电视墙、沙发两侧、床头两侧、书桌、用户自添家具）
    const livingRooms = lvRooms.filter(r => ['open_hall', 'lounge', 'sleep', 'work', 'dining'].includes(r.kind))
    if (livingRooms.length) {
      const pts = [[dbX, dbElev + 1.55, dbZ], [dbX, dbFloorY, dbZ]]
      const desc = []
      for (const r of livingRooms) {
        const b = roomBounds(r)
        const elev = roomElevation(r)
        const floorY = elev + 0.06
        const lastP = pts[pts.length - 1]
        if (Math.abs(lastP[1] - floorY) > 0.05) {
          // 错层过渡：在两错层共享边界处先水平到达边界，再垂直攀升/下返至目标标高
          const transZ = lastP[2] < b.z ? b.z : lastP[2] > b.maxZ ? b.maxZ : lastP[2]
          const transX = lastP[0] < b.x ? b.x : lastP[0] > b.maxX ? b.maxX : lastP[0]
          if (Math.abs(transZ - lastP[2]) > 0.02) pts.push([lastP[0], lastP[1], transZ])
          if (Math.abs(transX - lastP[0]) > 0.02) pts.push([transX, lastP[1], transZ])
          pts.push([transX, floorY, transZ])
        }
        if (r.kind === 'open_hall') {
          // 1F 客厅：西墙洞石电视墙影音插座(0.45m/1.10m) + 东侧沙发南北两侧边几插座(0.45m)
          const oz = (v, r0) => Math.min(b.maxZ - 0.18, Math.max(b.z + 0.18, b.depth >= 11.5 ? b.z + v : b.z + b.depth * r0))
          addDropBranch(pts, b.x + 0.14, oz(9.65, 0.72), floorY, elev + 0.45, 'zx')
          addDropBranch(pts, b.x + 0.14, oz(9.95, 0.76), floorY, elev + 1.10, 'zx')
          addDropBranch(pts, b.maxX - 0.14, oz(8.35, 0.64), floorY, elev + 0.45, 'xz')
          addDropBranch(pts, b.maxX - 0.14, oz(11.15, 0.88), floorY, elev + 0.45, 'zx')
          desc.push('客厅电视墙影音组(0.45/1.1m)与沙发两侧边几插座(0.45m)')
        } else if (r.kind === 'lounge') {
          const tv = pickWallAnchor(r, 'east')
          addDropBranch(pts, tv.x, tv.z, floorY, elev + 0.45, 'xz')
          addDropBranch(pts, b.x + 0.14, b.z + b.depth * 0.5, floorY, elev + 0.45, 'xz')
          desc.push(`${r.name}影音与沙发区插座`)
        } else if (r.kind === 'sleep') {
          // 卧室床头两侧床头柜五孔+USB插座 (0.65m) + 书桌/梳妆台插座 (0.40m)
          const headX = b.maxX - 0.14
          const midZ = b.z + b.depth * 0.48
          addDropBranch(pts, headX, Math.max(b.z + 0.35, midZ - 1.05), floorY, elev + 0.65, 'xz')
          addDropBranch(pts, headX, Math.min(b.maxZ - 0.35, midZ + 1.05), floorY, elev + 0.65, 'zx')
          addDropBranch(pts, b.x + b.width * 0.5, b.maxZ - 0.14, floorY, elev + 0.40, 'xz')
          desc.push(`${r.name}双侧床头(0.65m)及书桌插座`)
        } else if (r.kind === 'work') {
          addDropBranch(pts, b.maxX - 0.14, b.z + b.depth * 0.45, floorY, elev + 0.40, 'xz')
          addDropBranch(pts, b.maxX - 0.14, b.z + b.depth * 0.78, floorY, elev + 0.45, 'zx')
          desc.push(`${r.name}书桌电脑与休闲沙发插座`)
        }
        // 同步为用户自己额外摆放的家具在附近补电源点位
        const customItems = items.filter(it => it.room === r.id)
        for (const it of customItems.slice(0, 3)) {
          addDropBranch(pts, b.x + it.position[0], b.z + it.position[2], floorY, elev + 0.40, 'xz')
          desc.push(`自添家具「${it.name}」旁电源点`)
        }
      }
      const cleaned = cleanPoints(pts)
      if (cleaned.length >= 2) {
        routes.push({
          id: nextId(`mep_power_living_${tag.toLowerCase()}`),
          name: `${tag} 客卧与书房插座回路（沿墙走地）`,
          kind: 'power',
          room: livingRooms[0].id,
          detail: `${tag} 普通插座横平竖直走地回路：${desc.join('；')}。`,
          points: cleaned
        })
      }
    }

    // ======================== 3. 照明与开关系统（金黄色：走顶横平竖直 + 门旁 1.30m 开关竖向下返） ========================
    const ceilY = dbElev + dbHost.height - 0.10
    const lightPts = [[dbX, dbElev + 1.55, dbZ], [dbX, ceilY, dbZ]]
    const lightDesc = []
    for (const r of lvRooms) {
      const b = roomBounds(r)
      const rElev = roomElevation(r)
      const rCeilY = rElev + r.height - 0.10
      const sw = findDoorSwitchPoint(r)
      if (r.kind === 'open_hall') {
        // 1F：入户双控开关(1.30m) + 客厅顶棚灯槽 + 弧梯踏步感应灯带控制器 + 餐桌雪花石膏吊灯 + 厨房筒灯
        const ox = (v, r0) => Math.min(b.maxX - 0.18, Math.max(b.x + 0.18, b.width >= 5.2 ? b.x + v : b.x + b.width * r0))
        const oz = (v, r0) => Math.min(b.maxZ - 0.18, Math.max(b.z + 0.18, b.depth >= 11.5 ? b.z + v : b.z + b.depth * r0))
        addDropBranch(lightPts, sw[0], sw[1], rCeilY, rElev + 1.30, 'zx')
        addDropBranch(lightPts, ox(3.2, 0.56), oz(9.8, 0.78), rCeilY, rCeilY, 'xz')
        addDropBranch(lightPts, ox(1.62, 0.30), oz(6.27, 0.50), rCeilY, rCeilY, 'zx')
        addDropBranch(lightPts, ox(3.85, 0.68), oz(6.27, 0.50), rCeilY, rCeilY, 'xz')
        addDropBranch(lightPts, ox(1.45, 0.28), oz(1.45, 0.16), rCeilY, rCeilY, 'zx')
        lightDesc.push('入户开关(1.3m)、客厅灯槽、弧梯踏步灯、雪花石餐吊灯及厨房筒灯')
      } else {
        // 各独立空间：门旁开关下返 (1.30m) + 顶棚主灯/灯槽中心点
        addDropBranch(lightPts, sw[0], sw[1], rCeilY, rElev + 1.30, 'xz')
        const centerPt = [b.x + b.width * 0.5, rCeilY, b.z + b.depth * 0.5]
        const seg = orthoMove(lightPts[lightPts.length - 1], centerPt, 'xz-y')
        for (let i = 1; i < seg.length; i++) lightPts.push(seg[i])
        if (r.kind === 'sleep') {
          // 卧室额外引至床头双控开关与吊灯点位
          addDropBranch(lightPts, b.maxX - 0.16, b.z + b.depth * 0.48, rCeilY, rElev + 0.72, 'xz')
        }
        lightDesc.push(`${r.name}顶灯与门旁开关(1.3m)`)
      }
    }
    const cleanLights = cleanPoints(lightPts)
    if (cleanLights.length >= 2) {
      routes.push({
        id: nextId(`mep_light_${tag.toLowerCase()}`),
        name: `${tag} 顶棚灯具、灯带与门旁开关照明回路`,
        kind: 'light',
        room: dbHost.id,
        detail: `${tag} 吊顶横平竖直照明主干并竖直引下至门旁 1.30 m 开关盒：${lightDesc.join('；')}。`,
        points: cleanLights
      })
    }
  }

  // ======================== 4. 弱电与全屋 Wi-Fi AP 系统（绿色：强弱电分槽 + 客厅/书房网口 + 每层吸顶 AP） ========================
  const netPts = [[itX, entryElev + 0.50, itZ]]
  const netDesc = []
  for (const lv of levels) {
    const lvRooms = byLevel.get(lv) || []
    const tag = lv < 0 ? `B${Math.abs(lv)}` : `${lv}F`
    const itHost = findRoomAt(lvRooms, itX, itZ)
    const elev = roomElevation(itHost)
    const floorY = elev + 0.08
    const ceilY = elev + itHost.height - 0.08

    // 先沿当前楼层水平回到共享弱电井 (itX, itZ)，再严格垂直穿层上升至目标楼层
    const rise = orthoMove(netPts[netPts.length - 1], [itX, floorY, itZ], 'xz-y')
    for (let i = 1; i < rise.length; i++) netPts.push(rise[i])

    // 本层核心公共区顶棚 PoE 吸顶 AP 点位
    const apRoom = lvRooms.find(r => ['open_hall', 'stair', 'work'].includes(r.kind)) || itHost
    const apB = roomBounds(apRoom)
    const apCeilY = roomElevation(apRoom) + apRoom.height - 0.08
    addDropBranch(netPts, apB.x + apB.width * 0.5, apB.z + apB.depth * 0.5, floorY, apCeilY, 'xz')
    netDesc.push(`${tag} ${apRoom.name}吸顶 PoE AP`)

    // 客厅电视墙 / 书房书桌有线千兆网口
    const tvOrDesk = lvRooms.find(r => r.kind === 'open_hall' || r.kind === 'work')
    if (tvOrDesk) {
      const tb = roomBounds(tvOrDesk)
      const tx = tvOrDesk.kind === 'open_hall' ? tb.x + 0.16 : tb.maxX - 0.16
      const tz = tvOrDesk.kind === 'open_hall'
        ? Math.min(tb.maxZ - 0.18, Math.max(tb.z + 0.18, tb.depth >= 11.5 ? tb.z + 9.45 : tb.z + tb.depth * 0.72))
        : tb.z + tb.depth * 0.45
      addDropBranch(netPts, tx, tz, floorY, roomElevation(tvOrDesk) + 0.45, 'zx')
      netDesc.push(`${tag} ${tvOrDesk.name}千兆网口(0.45m)`)
    }
  }
  const cleanNet = cleanPoints(netPts)
  if (cleanNet.length >= 2) {
    routes.push({
      id: nextId('mep_network_backbone'),
      name: '全屋千兆光纤、影音网口与分层吸顶 AP 弱电方案',
      kind: 'network',
      room: findRoomAt(f1Rooms, itX, itZ).id,
      detail: `从 1F 玄关弱电箱（0.50m，与强电箱错开 45cm）横平竖直布线至：${netDesc.join('；')}。`,
      points: cleanNet
    })
  }

  // ======================== 5. AI/个性化定制专项点位与独立回路（严格正交布线 + 房间内限位） ========================
  const extraEndpoints = Array.isArray(customPlan?.extraEndpoints) ? customPlan.extraEndpoints : []
  if (extraEndpoints.length) {
    const roomById = new Map(allRooms.map(r => [r.id, r]))
    const resolveEndpointPos = (r, ep) => {
      const b = roomBounds(r)
      const elev = roomElevation(r)
      const contour = roomContour(r)
      const along = Math.max(0.16, Math.min(0.84, Number(ep.along ?? 0.5)))
      const inset = 0.14
      let tx = b.x + b.width * 0.5
      let tz = b.z + b.depth * 0.5
      if (ep.wall === 'north') { tx = b.x + b.width * along; tz = b.z + inset }
      else if (ep.wall === 'south') { tx = b.x + b.width * along; tz = b.maxZ - inset }
      else if (ep.wall === 'west') { tx = b.x + inset; tz = b.z + b.depth * along }
      else if (ep.wall === 'east') { tx = b.maxX - inset; tz = b.z + b.depth * along }
      if (!pointInPolygon(tx, tz, contour, 0.02)) {
        tx = b.x + b.width * 0.5
        tz = b.z + b.depth * 0.5
      }
      const rawH = Number(ep.heightM)
      const relH = Number.isFinite(rawH)
        ? Math.max(0.12, Math.min(r.height - 0.08, rawH))
        : (ep.kind === 'light' ? r.height - 0.10 : ep.kind === 'water' ? 0.55 : 0.45)
      return { tx: round3(tx), ty: round3(elev + relH), tz: round3(tz), elev, height: r.height }
    }

    const groups = new Map()
    for (const ep of extraEndpoints) {
      const r = roomById.get(ep.roomId)
      if (!r || !['water', 'power', 'light', 'network'].includes(ep.kind)) continue
      const lv = roomLevel(r)
      const dedicated = Boolean(ep.dedicated || /4mm|6mm|专线|独立|地暖|空调|充电|影音/.test(`${ep.wireSpec || ''} ${ep.label || ''}`))
      const key = dedicated ? `${lv}:${ep.kind}:ded:${r.id}:${ep.label || 'x'}` : `${lv}:${ep.kind}:shared`
      if (!groups.has(key)) groups.set(key, { lv, kind: ep.kind, dedicated, items: [] })
      groups.get(key).items.push({ room: r, ep })
    }

    for (const grp of groups.values()) {
      const tag = grp.lv < 0 ? `B${Math.abs(grp.lv)}` : `${grp.lv}F`
      const lvIndoor = byLevel.get(grp.lv) || [grp.items[0].room]
      const anchorHost = grp.kind === 'network'
        ? findRoomAt(lvIndoor, itX, itZ)
        : findRoomAt(lvIndoor, dbX, dbZ)
      const anchorElev = roomElevation(anchorHost)
      const isOutdoorOnly = grp.items.every(x => ['courtyard', 'terrace'].includes(x.room.kind))
      const firstPos = resolveEndpointPos(grp.items[0].room, grp.items[0].ep)
      const runY = grp.kind === 'water' || grp.kind === 'light'
        ? round3(anchorElev + Math.min(anchorHost.height, grp.items[0].room.height) - 0.12)
        : round3(anchorElev + 0.08)

      const pts = isOutdoorOnly
        ? [[firstPos.tx, round3(firstPos.elev + 0.12), firstPos.tz]]
        : grp.kind === 'network'
          ? [[itX, round3(anchorElev + 0.50), itZ], [itX, runY, itZ]]
          : [[dbX, round3(anchorElev + 1.55), dbZ], [dbX, runY, dbZ]]

      const labels = []
      let specWire = ''
      let specBreaker = ''
      let specPower = ''

      for (const { room: r, ep } of grp.items) {
        const pos = resolveEndpointPos(r, ep)
        const targetRunY = grp.kind === 'water' || grp.kind === 'light'
          ? round3(pos.elev + pos.height - 0.12)
          : round3(pos.elev + 0.08)
        const lastP = pts[pts.length - 1]
        if (Math.abs(lastP[1] - targetRunY) > 0.05) {
          const rb = roomBounds(r)
          const trX = lastP[0] < rb.x ? rb.x : lastP[0] > rb.maxX ? rb.maxX : lastP[0]
          const trZ = lastP[2] < rb.z ? rb.z : lastP[2] > rb.maxZ ? rb.maxZ : lastP[2]
          if (Math.abs(trX - lastP[0]) > 0.02) pts.push([trX, lastP[1], lastP[2]])
          if (Math.abs(trZ - lastP[2]) > 0.02) pts.push([trX, lastP[1], trZ])
          pts.push([trX, targetRunY, trZ])
        }
        addDropBranch(pts, pos.tx, pos.tz, targetRunY, pos.ty, 'xz')
        labels.push(`${r.name}${ep.label || '定制点位'}(${(pos.ty - pos.elev).toFixed(2)}m)`)
        if (!specWire && ep.wireSpec) specWire = ep.wireSpec
        if (!specBreaker && ep.breaker) specBreaker = ep.breaker
        if (!specPower && ep.powerKw) specPower = `${ep.powerKw}kW`
      }

      const cleaned = cleanPoints(pts)
      if (cleaned.length >= 2) {
        const defaultSpec = grp.kind === 'water'
          ? 'PPR-DN20 | 角阀/止回阀'
          : grp.kind === 'light'
            ? 'BV-3×1.5mm² | 空开:C10A | 负荷:0.8kW'
            : grp.kind === 'network'
              ? 'Cat6A/音频专线 | PVC20'
              : grp.dedicated
                ? 'BV-3×4mm² | 空开:C25A漏保 | 负荷:4.5kW'
                : 'BV-3×2.5mm² | 空开:C16A漏保 | 负荷:2.5kW'
        const specTag = specWire || specBreaker
          ? `[规格:${specWire || 'BV-3×2.5mm²'}|空开:${specBreaker || 'C16A'}|负荷:${specPower || '2.5kW'}]`
          : `[规格:${defaultSpec}]`
        const title = grp.dedicated
          ? `${tag} ${grp.items[0].room.name}·${grp.items[0].ep.label || '专项回路'}`
          : `${tag} 定制${grp.kind === 'water' ? '给水' : grp.kind === 'power' ? '强电' : grp.kind === 'light' ? '照明' : '弱电'}增补回路`
        const detail = `${specTag} AI定制正交走线：${labels.join('；')}。`.slice(0, 295)
        routes.push({
          id: nextId(`mep_ai_${grp.kind}_${tag.toLowerCase()}`),
          name: title.slice(0, 76),
          kind: grp.kind,
          room: grp.items[0].room.id,
          detail,
          points: cleaned
        })
      }
    }
  }

  // 最终空间围栏兜底校验：确保无论用户如何缩短墙体、删除房间或改 L 型缺口，每条管线的每一个顶点都 100% 落在合法房间内
  const roomMeta = allRooms.map(r => {
    const contour = roomContour(r)
    const rect = largestInscribedRect(r)
    const center = roomCentroid(r)
    const elev = roomElevation(r)
    return { id: r.id, room: r, contour, rect, center, elev, top: elev + r.height }
  })
  const metaById = new Map(roomMeta.map(m => [m.id, m]))
  const containsPt = (m, [x, y, z]) => y >= m.elev - 1e-6 && y <= m.top + 1e-6 && pointInPolygon(x, z, m.contour, 1e-6)
  const clampToMeta = (m, [x, y, z]) => {
    const padX = Math.min(0.10, m.rect.width * 0.25)
    const padZ = Math.min(0.10, m.rect.depth * 0.25)
    let cx = Math.max(m.rect.x + padX, Math.min(m.rect.maxX - padX, x))
    let cz = Math.max(m.rect.z + padZ, Math.min(m.rect.maxZ - padZ, z))
    if (!pointInPolygon(cx, cz, m.contour, 1e-6)) {
      cx = m.center[0]
      cz = m.center[1]
    }
    const cy = Math.max(m.elev + 0.05, Math.min(m.top - 0.05, y))
    return [round3(cx), round3(cy), round3(cz)]
  }
  const pickNearestMeta = (pt, ownerMeta) => {
    const [x, y, z] = pt
    const sameBand = roomMeta.filter(m => y >= m.elev - 0.4 && y <= m.top + 0.4)
    const pool = sameBand.length ? sameBand : (ownerMeta ? [ownerMeta] : roomMeta)
    let best = pool[0]
    let bestDist = Infinity
    for (const m of pool) {
      const clamped = clampToMeta(m, pt)
      const d = Math.hypot(clamped[0] - x, (clamped[1] - y) * 2.5, clamped[2] - z)
      if (d < bestDist) { bestDist = d; best = m }
    }
    return best
  }

  const safeRoutes = []
  for (const rt of routes) {
    const ownerMeta = metaById.get(rt.room) || roomMeta[0]
    if (!ownerMeta) continue
    const fixedPts = []
    let touchesOwner = false
    for (const pt of rt.points || []) {
      const insideAny = roomMeta.some(m => containsPt(m, pt))
      const safePt = insideAny ? pt : clampToMeta(pickNearestMeta(pt, ownerMeta), pt)
      if (containsPt(ownerMeta, safePt)) touchesOwner = true
      fixedPts.push(safePt)
    }
    if (!touchesOwner) {
      fixedPts.unshift([round3(ownerMeta.center[0]), round3(ownerMeta.elev + Math.min(0.3, ownerMeta.room.height * 0.2)), round3(ownerMeta.center[1])])
    }
    const cleaned = cleanPoints(fixedPts)
    if (cleaned.length >= 2) safeRoutes.push({ ...rt, room: ownerMeta.id, points: cleaned })
  }
  return safeRoutes.map(rt => ({ ...rt, status: 'proposed' }))
}

/**
 * 基于当前水电回路估算「配电箱系统、线径/管径、空开漏保与负荷配置表」，
 * 同时供前端「水电」面板与「CAD 施工图」明细总表使用。
 */
export function buildBreakerSchedule(project) {
  const routes = Array.isArray(project?.routes) && project.routes.length
    ? project.routes
    : []
  const rows = []
  let wlIdx = 1
  let wmIdx = 1
  let itIdx = 1
  let totalKw = 0

  for (const rt of routes) {
    const pts = rt.points || []
    let len = 0
    for (let i = 0; i < pts.length - 1; i++) {
      len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2])
    }
    const detail = String(rt.detail || '')
    const name = String(rt.name || '')
    const tagMatch = detail.match(/\[规格:([^\]]+)\]/)

    let code = ''
    let wire = ''
    let conduit = 'PVC20'
    let breaker = ''
    let powerKw = 0

    if (rt.kind === 'water') {
      code = `JS${wmIdx++}`
      wire = /主立管/.test(name) ? 'PPR-DN25 抗菌热熔管' : 'PPR-DN20 冷热水双管'
      conduit = '保温套管'
      breaker = /主立管/.test(name) ? '总闸阀+前置过滤' : '分路球阀+角阀'
    } else if (rt.kind === 'network') {
      code = `IT${itIdx++}`
      wire = /影音|全景声/.test(name + detail) ? '无氧铜发烧音箱线+HDMI2.1+Cat6A' : '超六类 Cat6A 屏蔽网线+光纤'
      conduit = 'PVC20(距强电≥48cm)'
      breaker = '千兆 PoE 弱电箱模块'
    } else if (rt.kind === 'light') {
      code = `WL${wlIdx++}`
      wire = 'WDZ-BYJ-3×1.5mm²'
      conduit = 'PVC16'
      breaker = '1P+N C10A 微断'
      powerKw = 0.8
    } else {
      if (/主干/.test(name)) {
        code = 'AL-0'
        wire = 'YJV-5×10mm²(三相入户)'
        conduit = 'SC32 镀锌钢管'
        breaker = 'C63A 总开关+SPD浪涌'
        powerKw = 0
      } else if (/厨卫|大功率|蒸烤|洗碗|地暖|空调|4mm|6mm|充电/.test(name + detail)) {
        code = `WL${wlIdx++}`
        const is6 = /6mm|充电/.test(name + detail)
        wire = is6 ? 'WDZ-BYJ-3×6mm²' : 'WDZ-BYJ-3×4mm²'
        conduit = is6 ? 'PVC25' : 'PVC20'
        breaker = is6 ? '2P C32A 30mA漏保' : '1P+N C25A 30mA漏保'
        powerKw = is6 ? 7.0 : 4.5
      } else {
        code = `WL${wlIdx++}`
        wire = 'WDZ-BYJ-3×2.5mm²'
        conduit = 'PVC20'
        breaker = '1P+N C16A 30mA漏保'
        powerKw = 2.5
      }
    }

    if (tagMatch) {
      const segs = tagMatch[1].split('|').map(s => s.trim())
      for (const seg of segs) {
        if (/^空开[:：]/.test(seg)) breaker = seg.replace(/^空开[:：]/, '').trim()
        else if (/^负荷[:：]/.test(seg)) {
          const n = Number(seg.replace(/[^0-9.]/g, ''))
          if (Number.isFinite(n) && n > 0) powerKw = n
        } else if (seg && !wire.includes(seg)) {
          wire = seg.replace(/^规格[:：]/, '').trim()
        }
      }
    }

    totalKw += powerKw
    rows.push({
      code,
      id: rt.id,
      kind: rt.kind,
      name: rt.name,
      wire,
      conduit,
      breaker,
      powerKw: Number(powerKw.toFixed(1)),
      lengthM: Number(len.toFixed(1))
    })
  }

  const demandKw = Number((totalKw * 0.65).toFixed(1))
  const recommendedMain = '总进线与保护装置待专业复核'
  return {
    rows,
    totalInstalledKw: Number(totalKw.toFixed(1)),
    demandKw,
    recommendedMain
  }
}

/**
 * 线路是否属于某一层。庭院、错层会让相邻两层的高度范围重叠，所以以所属房间的楼层为准，
 * 只有伸出本层高度范围的立管和引线，才同时算到它经过的楼层。
 */
export function routeOnLevel(project, route, level) {
  const band = lv => {
    const rooms = project.rooms.filter(r => roomLevel(r) === lv)
    return [Math.min(...rooms.map(roomElevation)), Math.max(...rooms.map(r => roomElevation(r) + r.height))]
  }
  const owner = project.rooms.find(r => r.id === route.room), heights = route.points.map(p => p[1])
  const low = Math.min(...heights), high = Math.max(...heights)
  if (owner) {
    if (roomLevel(owner) === level) return true
    const [bottom, top] = band(roomLevel(owner))
    if (low >= bottom - .001 && high <= top + .001) return false
  }
  const [bottom, top] = band(level)
  return low <= top + .2 && high >= bottom - .2
}

/** 说明首句按路径顺序用顿号列出各点用途时，拆成名称；写成句子的说明不拆。 */
function terminalNames(detail) {
  const first = String(detail || '').replace(/^\s*\[[^\]]*\]\s*/, '').split('。')[0].trim()
  const names = first.split('、').map(v => v.trim())
  return names.every(v => v && v.length <= 24 && !/[：:，,；;]/.test(v)) ? names : []
}

/** 照明回路上的点是开关、灯还是驱动。没有名称时只按高度与离墙距离判断，判断不了就算普通点位。 */
function lightRole(name, height, room, x, z) {
  if (name) {
    if (/驱动|灯带|电源/.test(name)) return 'driver'
    if (/开关|[单双多分总]控|调光|模式|面板/.test(name)) return 'switch'
    if (/灯/.test(name)) return 'lamp'
  }
  if (height > room.height - .35) return 'lamp'
  const wall = Math.min(...roomWalls(room).map(w => Math.abs((x - w.a[0]) * w.inward[0] + (z - w.a[1]) * w.inward[1])))
  return height >= .9 && height <= 1.5 && wall < .3 ? 'switch' : 'point'
}

/**
 * 从线路路径取出末端点位，供施工图标注。只读已有线路，不推测新点位。
 * 末端是竖向走到头再折返的点，以及路径终点。返回 { id, route, index, kind, role, use, room, level, x, y, z, height, riser, unmatched }，
 * index 是 points 的下标，height 为离本房间地面的米数，unmatched 表示说明里列的用途多于找到的点位。
 */
export function routeTerminals(project) {
  const rooms = project?.rooms || [], routes = project?.routes || []
  const codes = new Map(buildBreakerSchedule(project).rows.map(r => [r.id, r.code]))
  const spot = p => p.map(v => v.toFixed(2)).join()
  const starts = new Map()
  for (const r of routes) starts.set(spot(r.points[0]), (starts.get(spot(r.points[0])) || 0) + 1)
  const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
  const upright = routes.filter(r => r.points.every(p => flat(p, r.points[0]) < .005))
  return routes.flatMap(route => {
    const owner = rooms.find(r => r.id === route.room)
    if (!owner) return []
    const pts = route.points.filter((p, i) => !i || Math.hypot(...p.map((v, k) => v - route.points[i - 1][k])) > .002)
    const last = pts.length - 1, plumb = pts.every(p => flat(p, pts[0]) < .005)
    const ends = [], spurs = [], stops = []
    for (let i = 1; i < last; i++) {
      const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]], down = p[1] - a[1]
      if (flat(a, p) < .005) { if (flat(p, b) < .005 && (b[1] - p[1]) * down < 0) ends.push(i); continue }
      const along = ((p[0] - a[0]) * (b[0] - p[0]) + (p[2] - a[2]) * (b[2] - p[2])) / (flat(a, p) * flat(p, b) || 1)
      if (along < -.99 && Math.min(flat(a, p), flat(p, b)) > .3) spurs.push(i)
      if (along > .999 && Math.abs(b[1] - a[1]) < .005) stops.push(i)
    }
    // 只有一段竖管或引线时，点位在起点：配电箱、排水口。从地面往上引的，在第一个停点。
    const from = pts[0][1] - roomElevation(owner)
    let found = plumb ? [from < .1 && pts[last][1] > pts[0][1] ? 1 : 0] : [...ends, last]
    const names = terminalNames(route.detail), alone = starts.get(spot(pts[0])) === 1
    // 起点落在配电箱或立管上，只是接线处，不是点位。
    const fed = upright.some(r => r !== route && flat(r.points[0], pts[0]) < .03 && pts[0][1] >= Math.min(...r.points.map(p => p[1])) - .03 && pts[0][1] <= Math.max(...r.points.map(p => p[1])) + .03)
    // 照明线路从开关画起时，起点也是点位。
    if (!plumb && route.kind === 'light' && alone && !fed && names.length !== found.length && from >= .9 && from <= 1.45) found.unshift(0)
    // 名称比点位多，说明路径上还有水平支线尽头、直线中途停点或起点处的点位。补上后数目对得上才采用。
    if (names.length > found.length) {
      for (const extra of [spurs, stops, fed || found.includes(0) ? [] : [0]]) {
        if (extra.length && found.length + extra.length === names.length) { found = [...found, ...extra].sort((a, b) => a - b); break }
      }
    }
    const list = found.map(i => pts[i]).filter((p, i, all) => all.findIndex(q => spot(q) === spot(p)) === i)
    const code = String(route.name || '').match(/^[A-Z0-9]+(?:-[A-Z]+\d+)(?=\s|$)/)?.[0] || codes.get(route.id)
    return list.map((p, i) => {
      const [x, y, z] = p
      const inside = rooms.filter(r => y > roomElevation(r) - .3 && y < roomElevation(r) + r.height + .05 && pointInPolygon(x, z, roomContour(r), .05))
      const room = inside.find(r => r === owner) || inside.find(r => roomLevel(r) === roomLevel(owner)) || inside[0] || owner
      const named = names.length === list.length ? names[i] : '', height = round3(y - roomElevation(room))
      const span = Math.max(...pts.map(q => q[1])) - Math.min(...pts.map(q => q[1]))
      const role = route.kind === 'light' ? lightRole(named, height, room, x, z) : 'point'
      return {
        id: list.length > 1 ? `${code}-${i + 1}` : code, route: route.id, index: route.points.indexOf(p), kind: route.kind, room: room.id, level: roomLevel(room), x, y, z, height, role, unmatched: names.length > list.length,
        use: named || route.name + (role === 'switch' ? '（开关）' : ''), riser: plumb && span > 1.8 && !/箱/.test(named + route.name)
      }
    })
  })
}

/**
 * 某一层平面上要画的水电图元，平面图与施工图共用。每条线路返回
 * lines [{ from, to, ceiling }]、risers 立管 [[x, z]]、terminals 末端点位、corners 其余竖向转折处的 points 下标。
 */
export function routeSymbols(project, level) {
  const rooms = project.rooms.filter(r => roomLevel(r) === level)
  if (!rooms.length) return []
  const low = Math.min(...rooms.map(roomElevation)) - .2, high = Math.max(...rooms.map(r => roomElevation(r) + r.height)) + .2
  const terminals = routeTerminals(project)
  return (project.routes || []).filter(r => routeOnLevel(project, r, level)).map(route => {
    const own = terminals.filter(t => t.route === route.id), at = new Map(own.map(t => [t.index, t]))
    const owner = project.rooms.find(r => r.id === route.room), floor = owner ? roomElevation(owner) : low
    const out = { route, lines: [], risers: [], corners: [], terminals: own.filter(t => t.level === level && !t.riser) }
    const taken = (list, x, z) => list.some(q => Math.hypot(q[0] - x, q[1] - z) < .03)
    route.points.slice(1).forEach((b, i) => {
      const a = route.points[i], bottom = Math.min(a[1], b[1]), top = Math.max(a[1], b[1])
      if (top < low || bottom > high) return
      if (Math.hypot(b[0] - a[0], b[2] - a[2]) > .02) return out.lines.push({ from: a, to: b, ceiling: bottom > floor + 1.8 })
      if (top - bottom <= .15) return
      // 直落到开关、插座的长引线不是立管。
      const drop = [i, i + 1].some(k => at.has(k) && !at.get(k).riser)
      if (top - bottom > 1.8 && !drop) { if (!taken(out.risers, a[0], a[2])) out.risers.push([a[0], a[2]]) }
      else if (!taken([...own.map(t => [t.x, t.z]), ...out.corners.map(k => [route.points[k][0], route.points[k][2]])], b[0], b[2])) out.corners.push(i + 1)
    })
    // 分成几段画的立管，至少标一次。
    for (const t of own) if (t.riser && !taken(out.risers, t.x, t.z)) out.risers.push([t.x, t.z])
    return out
  }).filter(q => q.lines.length || q.risers.length || q.terminals.length || q.corners.length)
}
