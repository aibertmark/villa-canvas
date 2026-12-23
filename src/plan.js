import {hingeAtEnd, opensOut} from './geometry.js'
import { stairCore, stairPlan } from './stair.js'
import { isFlat } from './models.js'
import { furnishings, fits } from './design.js'
import { flushShift, halfExtent, itemOutline, moveToGap, neighborGaps, sideLabels, snapPoint, wallGaps, wallTargets } from './plan-tools.js'
import { formatLevel,partitionLength,slabHoles,wallPieces,contourBounds,roomArea, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { add, attrs, dimension, fit } from './svg.js'

// 图面用色：线条、选中、次要文字
const [ink, accent, muted] = ['#303d38', '#325c50', '#5b6963']
const glass = '#4b7c9b'
const highlight = '#c15f35'

// 画布容器 → 停止监听尺寸的函数。重画同一容器前先停掉上一次的。
const stopWatching = new WeakMap()
const panZoomStore = new WeakMap()

function pointsAttr(contour, originX, originY, left, top, scale) {
  return contour.map(([px, pz]) => `${originX + (px - left) * scale},${originY + (pz - top) * scale}`).join(' ')
}

function drawWallDimensions(layer, room, originX, originY, left, top, scale, flagged, seen) {
  const walls = roomWalls(room)
  for (const wall of walls) {
    const key = [wall.a.join(','),wall.b.join(',')].sort().join('|')
    if (seen.has(key)) continue
    seen.add(key)
    const pxLen = wall.length * scale
    if (pxLen < 60) continue
    const [ux, uz] = wall.dir
    const [nx, nz] = wall.inward
    const mx = originX + ((wall.a[0] + wall.b[0]) / 2 - left) * scale + nx * 12
    const my = originY + ((wall.a[1] + wall.b[1]) / 2 - top) * scale + nz * 12
    let deg = Math.atan2(uz, ux) * 180 / Math.PI
    if (deg > 90) deg -= 180
    if (deg < -90) deg += 180
    add(layer, 'text', {
      x: mx, y: my,
      transform: `rotate(${deg.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)})`,
      fill: flagged ? highlight : muted,
      'font-size': 10.5,
      'font-weight': flagged ? 650 : 500,
      opacity: 0.9
    }, Number(wall.length.toFixed(3)) + ' m')
  }
}

function drawOpenings(layer, room, originX, originY, left, top, scale, size) {
  const openings = room.openings
  if (!openings?.length) return
  const walls = roomWalls(room)
  const wallStroke = size * 0.44
  for (const o of openings) {
    const wall = walls[o.wall]
    if (!wall) continue
    const [ux, uz] = wall.dir
    const [nx, nz] = wall.inward
    const p1x = originX + (wall.a[0] + ux * o.offset - left) * scale
    const p1y = originY + (wall.a[1] + uz * o.offset - top) * scale
    const p2x = originX + (wall.a[0] + ux * (o.offset + o.width) - left) * scale
    const p2y = originY + (wall.a[1] + uz * (o.offset + o.width) - top) * scale
    add(layer, 'line', {
      x1: p1x, y1: p1y, x2: p2x, y2: p2y,
      stroke: '#fdfdfa', 'stroke-width': wallStroke + 2.2, 'stroke-linecap': 'butt'
    })
    if (o.kind === 'window') {
      const off = Math.max(1.6, wallStroke * 0.28)
      for (const s of [-1, 1]) {
        add(layer, 'line', {
          x1: p1x + nx * off * s, y1: p1y + nz * off * s,
          x2: p2x + nx * off * s, y2: p2y + nz * off * s,
          stroke: glass, 'stroke-width': 1.5
        })
      }
      add(layer, 'line', {
        x1: p1x, y1: p1y, x2: p2x, y2: p2y,
        stroke: '#c6dce8', 'stroke-width': Math.max(1, wallStroke * 0.32)
      })
    } else if (o.kind === 'door') {
      if (o.swing === 'none') continue
      const r = o.width * scale
      const dirSign = opensOut(o) ? -1 : 1
      const [hx,hy,ex,ey] = hingeAtEnd(o) ? [p2x,p2y,p1x,p1y] : [p1x,p1y,p2x,p2y]
      const lx = hx + nx * dirSign * r, ly = hy + nz * dirSign * r
      const sweep = (ex-hx)*(ly-hy) - (ey-hy)*(lx-hx) >= 0 ? 1 : 0
      add(layer, 'line', { x1:hx, y1:hy, x2:lx, y2:ly, stroke:accent, 'stroke-width':1.8 })
      add(layer, 'path', {
        d: `M${ex} ${ey} A${r} ${r} 0 0 ${sweep} ${lx} ${ly}`,
        fill: 'none', stroke: accent, 'stroke-width': 1.1, 'stroke-dasharray': '3 2.5', opacity: 0.78
      })
    } else {
      add(layer, 'line', {
        x1: p1x, y1: p1y, x2: p2x, y2: p2y,
        stroke: muted, 'stroke-width': 1.2, 'stroke-dasharray': '4 3'
      })
    }
  }
}

function nearestWallHit(rooms, customWalls, wx, wz, maxDist, selectedRoomId = null) {
  let best = null
  const isBetter = (dist, priority) => {
    if (!best) return true
    if (dist < best.dist - 0.03) return true
    if (Math.abs(dist - best.dist) <= 0.03 && priority > best.priority) return true
    return false
  }
  // 1. 优先命中独立隔墙（project.walls）与所有实体房间墙（自动跳过 openWalls 无墙敞开边，避免被相邻房间的虚线边遮挡）
  for (const cw of customWalls || []) {
    if(cw.arc) continue
    const dx = cw.b[0] - cw.a[0], dz = cw.b[1] - cw.a[1]
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-6) continue
    const len = Math.sqrt(lenSq)
    const t = Math.max(0, Math.min(1, ((wx - cw.a[0]) * dx + (wz - cw.a[1]) * dz) / lenSq))
    const px = cw.a[0] + t * dx, pz = cw.a[1] + t * dz
    const dist = Math.hypot(wx - px, wz - pz)
    if (dist <= maxDist && isBetter(dist, 3)) {
      best = { kind: 'customWall', wall: cw, offset: t * len, dist, point: [px, pz], priority: 3 }
    }
  }
  for (const room of rooms) {
    const openSet = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
    const prio = room.id === selectedRoomId ? 2 : 1
    for (const wall of roomWalls(room)) {
      if (openSet.has(wall.index)) continue
      const dx = wall.b[0] - wall.a[0], dz = wall.b[1] - wall.a[1]
      const lenSq = dx * dx + dz * dz
      if (lenSq < 1e-6) continue
      const t = Math.max(0, Math.min(1, ((wx - wall.a[0]) * dx + (wz - wall.a[1]) * dz) / lenSq))
      const px = wall.a[0] + t * dx, pz = wall.a[1] + t * dz
      const dist = Math.hypot(wx - px, wz - pz)
      if (dist <= maxDist && isBetter(dist, prio)) {
        best = { kind: 'roomWall', room, wall, offset: t * wall.length, dist, point: [px, pz], priority: prio }
      }
    }
  }
  if (best) return best
  // 2. 附近完全没有实体墙/隔墙时，才回退命中已去墙的敞开边，以便给出友好提示
  for (const room of rooms) {
    const openSet = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
    if (!openSet.size) continue
    for (const wall of roomWalls(room)) {
      if (!openSet.has(wall.index)) continue
      const dx = wall.b[0] - wall.a[0], dz = wall.b[1] - wall.a[1]
      const lenSq = dx * dx + dz * dz
      if (lenSq < 1e-6) continue
      const t = Math.max(0, Math.min(1, ((wx - wall.a[0]) * dx + (wz - wall.a[1]) * dz) / lenSq))
      const px = wall.a[0] + t * dx, pz = wall.a[1] + t * dz
      const dist = Math.hypot(wx - px, wz - pz)
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { kind: 'openWall', room, wall, offset: t * wall.length, dist, point: [px, pz], priority: 0 }
      }
    }
  }
  return best
}

function snapWorld(rooms, wx, wz, prevPoint, skipRoomId = null, skipIndex = -1) {
  let x = Math.round(wx * 20) / 20
  let z = Math.round(wz * 20) / 20
  // 吸附到现有房间顶点，保证相邻墙体严丝合缝
  let bestD = 0.18
  for (const room of rooms) {
    const pts = roomContour(room)
    for (let i = 0; i < pts.length; i++) {
      if (room.id === skipRoomId && i === skipIndex) continue
      const d = Math.hypot(wx - pts[i][0], wz - pts[i][1])
      if (d < bestD) {
        bestD = d
        x = pts[i][0]
        z = pts[i][1]
      }
    }
  }
  if (bestD === 0.18 && prevPoint) {
    if (Math.abs(x - prevPoint[0]) < 0.14) x = prevPoint[0]
    if (Math.abs(z - prevPoint[1]) < 0.14) z = prevPoint[1]
  }
  return [Number(x.toFixed(3)), Number(z.toFixed(3))]
}

const mepColors = { water: '#1f78d1', power: '#e06d1f', light: '#d99b18', network: '#26965d' }

function routeTouchesRoom2d(route, room) {
  if (!room) return true
  if (route.room === room.id) return true
  const b = roomBounds(room)
  const elev = roomElevation(room)
  return (route.points || []).some(([x, y, z]) =>
    x >= b.x - 0.25 && x <= b.maxX + 0.25 &&
    z >= b.z - 0.25 && z <= b.maxZ + 0.25 &&
    y >= elev - 0.25 && y <= elev + room.height + 0.25
  )
}

function drawMep2d(layer, guides, routes, rooms, x0, y0, left, top, scale, toWorld, mepView) {
  layer.replaceChildren()
  if (!mepView || !routes?.length || !rooms.length) return
  const draggable = typeof mepView.onMovePoint === 'function'
  layer.setAttribute('pointer-events', draggable ? 'auto' : 'none')
  const elevMin = Math.min(...rooms.map(roomElevation)) - 0.2
  const elevMax = Math.max(...rooms.map(r => roomElevation(r) + r.height)) + 0.2
  const filterRoom = mepView.roomId ? rooms.find(r => r.id === mepView.roomId) : null
  let drawn = 0

  for (const r of routes) {
    if (mepView.kind && mepView.kind !== 'all' && r.kind !== mepView.kind) continue
    if (mepView.routeId && r.id !== mepView.routeId) continue
    if (filterRoom && !routeTouchesRoom2d(r, filterRoom)) continue
    const color = mepColors[r.kind] || accent
    const pts = r.points || []
    let hitFloor = false
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      const inBand = (a[1] >= elevMin && a[1] <= elevMax) || (b[1] >= elevMin && b[1] <= elevMax) ||
        (Math.min(a[1], b[1]) <= elevMin && Math.max(a[1], b[1]) >= elevMax)
      if (!inBand) continue
      hitFloor = true
      const ax = x0 + (a[0] - left) * scale, ay = y0 + (a[2] - top) * scale
      const bx = x0 + (b[0] - left) * scale, by = y0 + (b[2] - top) * scale
      const hDist = Math.hypot(b[0] - a[0], b[2] - a[2])
      const vDist = Math.abs(b[1] - a[1])
      if (hDist > 0.02) {
        const isCeil = Math.min(a[1], b[1]) > elevMin + 1.8
        add(layer, 'line', {
          x1: ax, y1: ay, x2: bx, y2: by,
          stroke: 'white', 'stroke-width': 4.4, 'stroke-linecap': 'round', opacity: 0.85
        })
        add(layer, 'line', {
          x1: ax, y1: ay, x2: bx, y2: by,
          stroke: color, 'stroke-width': 2.4, 'stroke-linecap': 'round',
          ...(isCeil ? { 'stroke-dasharray': '6 3' } : {})
        })
      } else if (vDist > 1.8) {
        // 跨层立管双圈符号
        add(layer, 'circle', { cx: ax, cy: ay, r: 6.5, fill: 'white', stroke: color, 'stroke-width': 2 })
        add(layer, 'circle', { cx: ax, cy: ay, r: 3.0, fill: color })
      } else if (vDist > 0.15) {
        // 墙面末端上下返点位（插座/开关/角阀/AP；2D 水电模式支持直接拖拽微调点位）
        const dot = add(layer, 'circle', {
          cx: bx, cy: by, r: draggable ? 5.2 : 3.8,
          fill: color, stroke: 'white', 'stroke-width': 1.6,
          cursor: draggable ? 'grab' : 'default',
          'pointer-events': draggable ? 'auto' : 'none'
        })
        if (draggable) {
          add(dot, 'title', {}, `${r.name} 点位 #${i + 1}（按住拖动微调 2D 位置）`)
          let dragPt = false, nx = b[0], nz = b[2]
          dot.addEventListener('pointerdown', e => {
            if (e.button !== 0) return
            e.stopPropagation(); dragPt = true
            dot.setPointerCapture(e.pointerId)
            dot.setAttribute('cursor', 'grabbing')
          })
          dot.addEventListener('pointermove', e => {
            if (!dragPt) return
            e.stopPropagation()
            const [wx, wz] = toWorld(e.clientX, e.clientY)
            nx = Number((Math.round(wx * 20) / 20).toFixed(2))
            nz = Number((Math.round(wz * 20) / 20).toFixed(2))
            dot.setAttribute('cx', x0 + (nx - left) * scale)
            dot.setAttribute('cy', y0 + (nz - top) * scale)
          })
          const done = e => {
            if (!dragPt) return
            e.stopPropagation(); dragPt = false
            dot.setAttribute('cursor', 'grab')
            if (e.type === 'pointerup' && (nx !== b[0] || nz !== b[2])) {
              mepView.onMovePoint(r.id, i + 1, nx, nz)
            }
          }
          dot.addEventListener('pointerup', done)
          dot.addEventListener('pointercancel', done)
        }
      }
    }
    if (hitFloor) drawn++
  }

  const badge = add(layer, 'g', { transform: 'translate(10 8)', 'pointer-events': 'none' })
  add(badge, 'rect', { x: 0, y: 0, width: 396, height: 24, rx: 12, fill: '#ffffffeb', stroke: '#cbd5e1', 'stroke-width': 1 })
  add(badge, 'text', { x: 198, y: 12, fill: '#334155', 'font-size': 10.5, 'font-weight': 600 },
    `水电平面(${drawn}路)：蓝给水·橙强电·黄照明·绿弱电·按住圆点可微调末端位置`)
}

function drawFurniture2d(layer, items, rooms, x0, y0, left, top, scale, toWorld, furnitureView, segments = []) {
  layer.replaceChildren()
  if (!items?.length || !rooms.length) return
  const roomMap = new Map(rooms.map(r => [r.id, { room: r, bounds: roomBounds(r) }]))
  const interactive = Boolean(furnitureView?.interactive)
  layer.setAttribute('pointer-events', interactive ? 'auto' : 'none')
  const visible = items.filter(it => roomMap.has(it.room)).sort((a, b) => isFlat(b) - isFlat(a))
  if (!visible.length) return

  const round2 = v => Number(v.toFixed(2))
  const round3 = v => Number(v.toFixed(3))
  const snap01 = v => Math.round(v * 100) / 100
  const toScreen = (wx, wz) => [x0 + (wx - left) * scale, y0 + (wz - top) * scale]
  const clearance = furnitureView?.clearance ?? .8
  const guideLayer = add(layer, 'g', { class: 'plan-item-guides', 'pointer-events': 'none' })
  // 离墙距离与最近家具净距。editable 时标签可点击输入精确距离。
  function drawGuides(room, item, others, editable = false) {
    guideLayer.replaceChildren()
    guideLayer.setAttribute('pointer-events', editable ? 'auto' : 'none')
    for (const g of wallGaps(room, item, segments, 4)) {
      const [ax, ay] = toScreen(...g.from), [bx, by] = toScreen(...g.to)
      const flush = g.dist < .005, color = flush ? '#2a7b6f' : '#c15f35'
      if (!flush) add(guideLayer, 'line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: color, 'stroke-width': 1.3, 'stroke-dasharray': '4 3', 'pointer-events': 'none' })
      const label = flush ? '贴墙' : Math.round(g.dist * 1000) + ''
      const mx = flush ? ax + g.normal[0] * 14 : (ax + bx) / 2, my = flush ? ay + g.normal[1] * 14 : (ay + by) / 2
      const w = label.length * 7 + 12
      const tag = add(guideLayer, 'g', editable ? { cursor: 'pointer', role: 'button', 'aria-label': sideLabels[g.side] + '离墙 ' + label + ' 毫米，点击输入新距离' } : { 'pointer-events': 'none' })
      if (editable) add(tag, 'title', {}, sideLabels[g.side] + '离墙 ' + Math.round(g.dist * 1000) + ' mm，点击输入新距离')
      add(tag, 'rect', { x: mx - w / 2, y: my - 9, width: w, height: 18, rx: 9, fill: '#fffaf3', stroke: color })
      add(tag, 'text', { x: mx, y: my, fill: color, 'font-size': 10.5, 'font-weight': 700 }, label)
      if (editable) tag.addEventListener('click', e => {
        e.stopPropagation()
        const v = prompt(`「${item.name}」${sideLabels[g.side]}离墙距离（毫米）`, String(Math.round(g.dist * 1000)))
        if (v == null) return
        const mm = Number(v)
        if (!Number.isFinite(mm) || mm < 0) return furnitureView.onNotify?.('请输入不小于 0 的毫米数。')
        const next = moveToGap(room, item, segments, g.side, mm / 1000)
        if (!next || !fits(room, { ...item, position: [next[0], item.position[1], next[1]] })) return furnitureView.onNotify?.('移到该距离会超出房间或压到楼梯洞口，已保持原位。')
        furnitureView.onMoveItem?.(item.id, next[0], next[1])
      })
    }
    const near = neighborGaps(room, item, others, 1.2)[0]
    if (near) {
      const [ax, ay] = toScreen(...near.from), [bx, by] = toScreen(...near.to)
      const tight = near.gap < clearance, color = tight ? '#b23a3a' : '#2a6f8f'
      add(guideLayer, 'line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: color, 'stroke-width': 1.3, 'pointer-events': 'none' })
      const label = near.gap < .005 ? '紧贴 ' + near.name : `净距 ${Math.round(near.gap * 1000)}` + (tight ? `（<${Math.round(clearance * 1000)}）` : '')
      const mx = (ax + bx) / 2, my = (ay + by) / 2 - 12, w = label.length * 9 + 12
      add(guideLayer, 'rect', { x: mx - w / 2, y: my - 9, width: w, height: 18, rx: 9, fill: '#fff', stroke: color, 'pointer-events': 'none' })
      add(guideLayer, 'text', { x: mx, y: my, fill: color, 'font-size': 10.5, 'font-weight': 700, 'pointer-events': 'none' }, label)
    }
  }

  for (const item of visible) {
    const info = roomMap.get(item.room)
    const b = info.bounds
    const [sw, , sd] = item.size || [0.9, 0.8, 0.9]
    const [sx, , sz] = item.scale || [1, 1, 1]
    const wPx = Math.max(12, sw * sx * scale)
    const dPx = Math.max(12, sd * sz * scale)
    const ry = item.rotation?.[1] || 0
    const deg = -(ry * 180) / Math.PI
    let lx = Number(item.position?.[0] ?? b.width * 0.5)
    let lz = Number(item.position?.[2] ?? b.depth * 0.5)
    const cx = x0 + (b.x + lx - left) * scale
    const cy = y0 + (b.z + lz - top) * scale
    const active = furnitureView?.activeRoomId === item.room
    const chosen = furnitureView?.selectedItemId === item.id
    const others = visible.filter(o => o.room === item.room && o.id !== item.id && !isFlat(o))

    const g = add(layer, 'g', {
      class: 'plan-item',
      'data-item': item.id,
      transform: `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${deg.toFixed(1)})`,
      cursor: interactive ? 'grab' : 'default'
    })
    add(g, 'title', {}, `${item.name}（${(sw * sx).toFixed(2)}×${(sd * sz).toFixed(2)}m · X=${lx.toFixed(2)}m, Z=${lz.toFixed(2)}m）`)
    const rect = add(g, 'rect', {
      x: (-wPx / 2).toFixed(1),
      y: (-dPx / 2).toFixed(1),
      width: wPx.toFixed(1),
      height: dPx.toFixed(1),
      rx: Math.min(5, wPx * 0.14, dPx * 0.14).toFixed(1),
      fill: chosen ? '#ffe7cf' : active ? '#fff4e3' : '#f5efe6',
      'fill-opacity': interactive ? 0.92 : 0.24,
      stroke: active || chosen ? highlight : '#8c6946',
      'stroke-width': chosen ? 2.6 : active ? 1.8 : 1.2
    })
    // 正面朝向指示边（+Z / 屏幕旋转后本地 +Y 为家具正面）
    add(g, 'line', {
      x1: (-wPx * 0.34).toFixed(1),
      y1: (dPx / 2 - 2.5).toFixed(1),
      x2: (wPx * 0.34).toFixed(1),
      y2: (dPx / 2 - 2.5).toFixed(1),
      stroke: highlight,
      'stroke-width': 2.2,
      'stroke-linecap': 'round',
      'pointer-events': 'none'
    })
    const labelFont = Math.max(8.5, Math.min(11, Math.min(wPx, dPx) * 0.32))
    const shortName = fit(item.name, Math.max(wPx - 4, 34), labelFont)
    if (shortName && interactive && wPx > 35 && dPx > 22) {
      add(g, 'text', {
        x: 0,
        y: 0,
        transform: `rotate(${(-deg).toFixed(1)})`,
        fill: '#463423',
        'font-size': labelFont.toFixed(1),
        'font-weight': 600,
        'pointer-events': 'none'
      }, shortName)
    }

    if (interactive && !item.preview) {
      let dragging = false
      let moved = false
      let offX = 0, offZ = 0
      let curLx = lx, curLz = lz
      let coordPill = null
      const [halfX, halfZ] = halfExtent(item)

      g.addEventListener('pointerdown', e => {
        if (e.button !== 0) return
        e.stopPropagation()
        dragging = true
        moved = false
        g.setPointerCapture(e.pointerId)
        g.setAttribute('cursor', 'grabbing')
        rect.setAttribute('stroke', highlight)
        rect.setAttribute('stroke-width', '2.4')
        const [wx, wz] = toWorld(e.clientX, e.clientY)
        offX = b.x + lx - wx
        offZ = b.z + lz - wz
        coordPill = add(layer, 'text', {
          x: cx, y: cy - dPx / 2 - 12,
          fill: highlight, 'font-size': 11, 'font-weight': 700, 'pointer-events': 'none'
        }, `X ${lx.toFixed(2)}m · Z ${lz.toFixed(2)}m`)
        drawGuides(info.room, item, others)
      })
      g.addEventListener('pointermove', e => {
        if (!dragging) return
        e.stopPropagation()
        const [wx, wz] = toWorld(e.clientX, e.clientY)
        let nextLx = round3(Math.max(halfX, Math.min(b.width - halfX, snap01(wx + offX - b.x))))
        let nextLz = round3(Math.max(halfZ, Math.min(b.depth - halfZ, snap01(wz + offZ - b.z))))
        let trial = { ...item, position: [nextLx, item.position[1], nextLz] }
        // 靠近墙面 6 厘米内自动贴墙，按住 Alt 关闭吸附。
        if (!e.altKey) {
          const [fx, fz] = flushShift(info.room, trial, segments)
          if (fx || fz) {
            const flushed = { ...item, position: [round3(nextLx + fx), item.position[1], round3(nextLz + fz)] }
            if (fits(info.room, flushed)) { trial = flushed; nextLx = flushed.position[0]; nextLz = flushed.position[2] }
          }
        }
        if (!fits(info.room, trial)) return
        if (nextLx !== curLx || nextLz !== curLz) {
          moved = true
          curLx = nextLx
          curLz = nextLz
          const nx = x0 + (b.x + curLx - left) * scale
          const ny = y0 + (b.z + curLz - top) * scale
          g.setAttribute('transform', `translate(${nx.toFixed(1)} ${ny.toFixed(1)}) rotate(${deg.toFixed(1)})`)
          if (coordPill) {
            attrs(coordPill, { x: nx, y: ny - dPx / 2 - 12 })
            coordPill.textContent = `X ${curLx.toFixed(2)}m · Z ${curLz.toFixed(2)}m`
          }
          drawGuides(info.room, trial, others)
        }
      })
      const finish = e => {
        if (!dragging) return
        e.stopPropagation()
        dragging = false
        g.setAttribute('cursor', 'grab')
        rect.setAttribute('stroke', active || chosen ? highlight : '#8c6946')
        rect.setAttribute('stroke-width', chosen ? '2.6' : active ? '1.8' : '1.2')
        coordPill?.remove()
        coordPill = null
        guideLayer.replaceChildren()
        if (e.type === 'pointerup' && moved) {
          lx = curLx
          lz = curLz
          furnitureView.onMoveItem?.(item.id, curLx, curLz)
        } else if (e.type === 'pointerup') {
          furnitureView.onSelectItem?.(item.id, item.room)
        }
      }
      g.addEventListener('pointerup', finish)
      g.addEventListener('pointercancel', finish)

      if (chosen) {
        // 旋转手柄：拖动按 15° 吸附，按住 Shift 自由旋转。
        const hy = -dPx / 2 - 20
        add(g, 'line', { x1: 0, y1: -dPx / 2, x2: 0, y2: hy, stroke: highlight, 'stroke-width': 1.4, 'pointer-events': 'none' })
        const knob = add(g, 'circle', { cx: 0, cy: hy, r: 7, fill: '#fff', stroke: highlight, 'stroke-width': 2, cursor: 'grab', role: 'button', 'aria-label': '拖动旋转' })
        add(knob, 'title', {}, '拖动旋转（15° 吸附，Shift 自由角度）')
        let turning = false, nextRy = ry
        knob.addEventListener('pointerdown', e => {
          if (e.button !== 0) return
          e.stopPropagation()
          turning = true
          knob.setPointerCapture(e.pointerId)
        })
        knob.addEventListener('pointermove', e => {
          if (!turning) return
          e.stopPropagation()
          const r = layer.ownerSVGElement.getBoundingClientRect()
          const dx = e.clientX - r.left - cx, dy = e.clientY - r.top - cy
          let d = Math.atan2(dx, -dy) * 180 / Math.PI
          if (!e.shiftKey) d = Math.round(d / 15) * 15
          nextRy = Number((-d * Math.PI / 180).toFixed(4))
          g.setAttribute('transform', `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${d.toFixed(1)})`)
          if (coordPill) coordPill.remove()
          coordPill = add(layer, 'text', { x: cx, y: cy - Math.max(wPx, dPx) / 2 - 30, fill: highlight, 'font-size': 11, 'font-weight': 700, 'pointer-events': 'none' }, `${Math.round(((d % 360) + 360) % 360)}°`)
        })
        const stopTurn = e => {
          if (!turning) return
          e.stopPropagation()
          turning = false
          coordPill?.remove()
          coordPill = null
          if (e.type !== 'pointerup' || Math.abs(nextRy - ry) < 1e-4) {
            g.setAttribute('transform', `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${deg.toFixed(1)})`)
            return
          }
          furnitureView.onRotateItem?.(item.id, nextRy)
        }
        knob.addEventListener('pointerup', stopTurn)
        knob.addEventListener('pointercancel', stopTurn)
      }
    }
  }

  const picked = interactive && visible.find(it => it.id === furnitureView?.selectedItemId)
  if (picked) {
    const room = roomMap.get(picked.room).room
    drawGuides(room, picked, visible.filter(o => o.room === picked.room && o.id !== picked.id && !isFlat(o)), true)
    layer.append(guideLayer)
  }

  if (interactive) {
    const badge = add(layer, 'g', { transform: 'translate(10 8)', 'pointer-events': 'none' })
    add(badge, 'rect', { x: 0, y: 0, width: 470, height: 24, rx: 12, fill: '#fff8efeb', stroke: '#d8b48a', 'stroke-width': 1 })
    add(badge, 'text', { x: 235, y: 12, fill: '#7c4a1d', 'font-size': 10.5, 'font-weight': 600 },
      `2D 家具平面拖放(${visible.length}件)：拖动移位，靠墙自动贴齐(Alt 关闭) · 点选后可旋转、输入离墙距离 · 橙边为正面`)
  }
}

/** 全局快捷键：toggle 开关测距，cancel 清除当前测量或退出测距。返回是否已处理。 */
export function planCommand(host, cmd) {
  const pz = panZoomStore.get(host)
  if (!pz || host.hidden) return false
  if (cmd === 'toggle') { pz.toggleMeasure?.(); return Boolean(pz.toggleMeasure) }
  if (cmd === 'cancel') return Boolean(pz.cancelMeasure?.())
  return false
}

/** 世界坐标按同一比例映射到平面，x 向右、z 向下。selected 为当前房间 ID，edit 为可选编辑状态，level 为可选楼层过滤。 */
export function drawPlan(host, project, onRoom, selected = null, edit = null, level = null, mepView = null, furnitureView = null) {
  stopWatching.get(host)?.()
  host.replaceChildren()
  const { materials } = project
  const hideRooms = Boolean(edit?.hideRooms && project.floorplan)
  const rooms = hideRooms ? [] : (level == null ? project.rooms : project.rooms.filter(r => roomLevel(r) === level))
  const items = edit || mepView ? [] : rooms.flatMap(r => furnishings(project, r))
  const boxes = rooms.map(roomBounds)
  for(const w of project.walls||[]) if(level==null || roomLevel(w)===level) boxes.push(contourBounds(wallPieces(w).flatMap(s=>[s.a,s.b])))
  let left = boxes.length ? Math.min(...boxes.map(b => b.x)) : Infinity
  let top = boxes.length ? Math.min(...boxes.map(b => b.z)) : Infinity
  let right = boxes.length ? Math.max(...boxes.map(b => b.maxX)) : -Infinity
  let bottom = boxes.length ? Math.max(...boxes.map(b => b.maxZ)) : -Infinity
  const fp = project.floorplan
  if (fp && fp.widthPx && fp.heightPx && fp.pixelsPerMeter > 0) {
    const [ox, oz] = fp.origin || [0, 0]
    const fw = fp.widthPx / fp.pixelsPerMeter
    const fh = fp.heightPx / fp.pixelsPerMeter
    left = Math.min(left, ox)
    top = Math.min(top, oz)
    right = Math.max(right, ox + fw)
    bottom = Math.max(bottom, oz + fh)
  }
  if (!Number.isFinite(left)) return
  const width = Math.max(0.5, right - left)
  const depth = Math.max(0.5, bottom - top)
  const colorOf = id => materials.find(m => m.id === id)?.color
  const wide = Number(width.toFixed(3)) + ' m'
  const deep = Number(depth.toFixed(3)) + ' m'
  const svg = add(host, 'svg', {
    class: 'plan-view', role: 'group', 'aria-label': `平面图，东西 ${wide}，南北 ${deep}`,
    width: '100%', height: '100%', style: 'display:block;user-select:none',
    'font-family': 'inherit', 'text-anchor': 'middle', 'dominant-baseline': 'central'
  })
  if (edit && edit.mode !== 'select') svg.style.cursor = 'crosshair'

  const underlay = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const guides = add(svg, 'g', { 'pointer-events': 'none', 'aria-hidden': 'true' })
  const walls = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none', fill: 'none', stroke: ink, 'stroke-linejoin': 'miter' })
  const roomsLayer = add(svg, 'g')
  const dimsLayer = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const openingsLayer = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const customWallsLayer = add(svg, 'g', { class: 'plan-custom-walls' })
  const furnitureLayer = add(svg, 'g', { class: 'plan-furniture' })
  const mepLayer = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const cameraLayer = add(svg, 'g', { class: 'plan-cameras', 'pointer-events': 'none' })
  const overlayLayer = add(svg, 'g')
  const pinnedLayer = add(svg, 'g', { class: 'plan-pinned' })
  const measureLayer = add(svg, 'g', { class: 'plan-measure', 'pointer-events': 'none' })
  const hoverLayer = add(svg, 'g', { 'pointer-events': 'none' })

  const interactiveSelect = !edit || edit.mode === 'select'

  const flaggedIds = new Set(edit?.flaggedRoomIds || [])

  const plots = rooms.map((room, idx) => {
    const active = room.id === selected
    const flagged = flaggedIds.has(room.id)
    const contour = roomContour(room)
    const box = boxes[idx]
    const centroid = roomCentroid(room)
    const area = roomArea(room).toFixed(2) + ' m²'
    const openWallSet = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
    const hasOpenWalls = openWallSet.size > 0
    const wall = hasOpenWalls ? add(walls, 'g') : add(walls, 'polygon')
    const wallLines = hasOpenWalls ? contour.map((_, i) => add(wall, 'line', {
      stroke: openWallSet.has(i) ? '#98a69f' : ink,
      'stroke-dasharray': openWallSet.has(i) ? '5 4' : '',
      'stroke-linecap': openWallSet.has(i) ? 'round' : 'square'
    })) : null
    const group = add(roomsLayer, 'g', {
      class: 'plan-room', 'data-room': room.id, role: 'button', tabindex: interactiveSelect ? 0 : -1,
      'aria-pressed': active, 'aria-label': room.name, 'aria-description': area,
      cursor: interactiveSelect ? 'pointer' : 'crosshair'
    })
    add(group, 'title', {}, room.name + ' · ' + area + (flagged ? '（存在尺寸异常提示）' : ''))
    const base = add(group, 'polygon', {
      fill: '#fdfdfa',
      'fill-opacity': fp && edit ? 0.52 : 1,
      stroke: flagged ? highlight : (hasOpenWalls ? 'none' : ink),
      'stroke-width': flagged ? 2.4 : 1.6, 'stroke-linejoin': 'round'
    })
    const tint = add(group, 'polygon', { 'pointer-events': 'none' })
    const outline = add(group, 'polygon', { fill: 'none', stroke: flagged ? highlight : accent, 'pointer-events': 'none', 'stroke-linejoin': 'round' })
    const title = add(group, 'text', { 'pointer-events': 'none', 'font-weight': 600 })
    const note = add(group, 'text', { fill: flagged ? highlight : active ? accent : muted, 'pointer-events': 'none' }, area)
    // 鼠标悬停和键盘聚焦分别记录，任一存在就突出显示。
    const attention = new Set()
    function highlightRoom() {
      const lit = active || (interactiveSelect && attention.size > 0)
      const color = flagged ? highlight : lit ? accent : null
      attrs(tint, {
        fill: color ?? colorOf(room.finishes.floor),
        opacity: active ? 0.17 : flagged ? 0.12 : lit ? 0.09 : 0.14
      })
      attrs(outline, {
        opacity: flagged || lit ? 1 : 0,
        'stroke-width': attention.has('focus') ? 3 : active || flagged ? 2 : 1
      })
      attrs(title, { fill: color ?? ink })
    }
    highlightRoom()
    if (interactiveSelect) {
      const track = (enter, leave, reason) => {
        group.addEventListener(enter, () => { attention.add(reason); highlightRoom() })
        group.addEventListener(leave, () => { attention.delete(reason); highlightRoom() })
      }
      track('pointerenter', 'pointerleave', 'hover')
      track('focus', 'blur', 'focus')
      const choose = () => onRoom(room.id)
      group.addEventListener('click', choose)
      group.addEventListener('keydown', e => {
        // SVG 分组不是原生按钮，回车和空格要自己处理。
        if (e.key !== ' ' && e.key !== 'Enter') return
        e.preventDefault()
        if (!e.repeat) choose()
      })
    } else {
      group.setAttribute('pointer-events', 'none')
    }

    return (originX, originY, scale, size) => {
      const pts = pointsAttr(contour, originX, originY, left, top, scale)
      const w = box.width * scale, h = box.depth * scale
      const cx = originX + (centroid[0] - left) * scale
      const cy = originY + (centroid[1] - top) * scale
      const font = Math.max(11, Math.min(size * 1.4, w * 0.22, h * 0.33))
      // 房间放得下两行字时才显示面积。
      const areaFits = h >= 3 * font && w >= (area.length + 2) * size * 0.63
      if (hasOpenWalls) {
        for (let i = 0; i < contour.length; i++) {
          const a = contour[i], b = contour[(i + 1) % contour.length]
          attrs(wallLines[i], {
            x1: originX + (a[0] - left) * scale, y1: originY + (a[1] - top) * scale,
            x2: originX + (b[0] - left) * scale, y2: originY + (b[1] - top) * scale,
            'stroke-width': openWallSet.has(i) ? 1.5 : size * 0.44
          })
        }
      } else {
        attrs(wall, { points: pts, 'stroke-width': size * 0.44 })
      }
      attrs(base, { points: pts })
      attrs(tint, { points: pts })
      attrs(outline, { points: pts })
      const furnished = items.length && furnitureView?.layers?.furniture !== false
      const labelY = cy
      attrs(title, { x: cx, y: labelY - (!furnished && areaFits ? font * 0.64 : 0), 'font-size': furnished ? Math.min(16,font) : font })
      title.setAttribute('paint-order','stroke')
      title.setAttribute('stroke','#fffdf8')
      title.setAttribute('stroke-width','5')
      title.textContent = !furnitureView?.interactive && h >= font + 10 ? fit(room.name, w - 16, font) : ''
      attrs(note, { x: cx, y: cy + font * 0.75, 'font-size': size, display: areaFits && !furnished ? 'inline' : 'none' })
    }
  })

  const view = { x: 0, y: 0, scale: 1, size: 12 }
  const toScreen = (wx, wz) => [view.x + (wx - left) * view.scale, view.y + (wz - top) * view.scale]
  const toWorld = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect()
    return [
      left + (clientX - rect.left - view.x) / view.scale,
      top + (clientY - rect.top - view.y) / view.scale
    ]
  }

  function renderCustomWalls() {
    customWallsLayer.replaceChildren()
    const list = (project.walls || []).filter(w => level == null || (Number.isInteger(w.level) ? w.level : 1) === level)
    const canPick = Boolean(edit && edit.mode === 'select')
    for (const cw of list) {
      const [ax, ay] = toScreen(cw.a[0], cw.a[1])
      const [bx, by] = toScreen(cw.b[0], cw.b[1])
      const len = partitionLength(cw)
      const isSel = edit?.selectedCustomWallId === cw.id
      const isGlass = cw.material === 'glass'
      const thickPx = Math.max(4, (cw.thickness || 0.12) * view.scale)
      const g = add(customWallsLayer, 'g', { 'data-custom-wall': cw.id, cursor: canPick ? 'pointer' : 'default' })
      add(g, 'title', {}, `${cw.name || '隔墙'} · 长 ${len.toFixed(2)}m · 高 ${(cw.height || 2.8).toFixed(2)}m`)
      if(cw.arc) {
        const radius=cw.arc.radius*view.scale
        const path='M'+ax+' '+ay+' A'+radius+' '+radius+' 0 '+Number(Math.abs(cw.arc.sweep)>180)+' '+Number(cw.arc.sweep>0)+' '+bx+' '+by
        add(g,'path',{d:path,fill:'none',stroke:isGlass?'#3588b8':ink,'stroke-width':thickPx})
        if(isGlass) add(g,'path',{d:path,fill:'none',stroke:'#d5f3ff','stroke-width':thickPx*.54})
        continue
      }
      add(g, 'line', {
        x1: ax, y1: ay, x2: bx, y2: by,
        stroke: isSel ? highlight : (isGlass ? '#3588b8' : '#26342f'),
        'stroke-width': isGlass ? Math.max(3, thickPx * 0.6) : thickPx,
        'stroke-linecap': 'square',
        'stroke-dasharray': isGlass ? '6 3' : ''
      })
      // 绘制独立隔墙上的门 / 窗 / 敞开门洞符号
      if (Array.isArray(cw.openings) && cw.openings.length && len > 0.05) {
        const ux = (cw.b[0] - cw.a[0]) / len
        const uz = (cw.b[1] - cw.a[1]) / len
        const nx = -uz, nz = ux
        for (const o of cw.openings) {
          const [p1x, p1y] = toScreen(cw.a[0] + ux * o.offset, cw.a[1] + uz * o.offset)
          const [p2x, p2y] = toScreen(cw.a[0] + ux * (o.offset + o.width), cw.a[1] + uz * (o.offset + o.width))
          add(g, 'line', {
            x1: p1x, y1: p1y, x2: p2x, y2: p2y,
            stroke: '#fdfdfa', 'stroke-width': thickPx + 2.4, 'stroke-linecap': 'butt', 'pointer-events': 'none'
          })
          if (o.kind === 'window') {
            const off = Math.max(1.6, thickPx * 0.28)
            for (const s of [-1, 1]) {
              add(g, 'line', {
                x1: p1x + nx * off * s, y1: p1y + nz * off * s,
                x2: p2x + nx * off * s, y2: p2y + nz * off * s,
                stroke: glass, 'stroke-width': 1.5, 'pointer-events': 'none'
              })
            }
            add(g, 'line', {
              x1: p1x, y1: p1y, x2: p2x, y2: p2y,
              stroke: '#c6dce8', 'stroke-width': Math.max(1, thickPx * 0.32), 'pointer-events': 'none'
            })
          } else if (o.kind === 'door') {
            const r = o.width * view.scale
            const dirSign = opensOut(o) ? -1 : 1
            const [hx,hy,tx,ty] = hingeAtEnd(o) ? [p2x,p2y,p1x,p1y] : [p1x,p1y,p2x,p2y]
            const lx = hx + nx * dirSign * r
            const ly = hy + nz * dirSign * r
            const cross = (tx - hx) * (ly - hy) - (ty - hy) * (lx - hx)
            const sweep = cross >= 0 ? 1 : 0
            add(g, 'line', { x1: hx, y1: hy, x2: lx, y2: ly, stroke: accent, 'stroke-width': 1.8, 'pointer-events': 'none' })
            if (o.swing !== 'none') {
              add(g, 'path', {
                d: `M${tx} ${ty} A${r} ${r} 0 0 ${sweep} ${lx} ${ly}`,
                fill: 'none', stroke: accent, 'stroke-width': 1.1, 'stroke-dasharray': '3 2.5', opacity: 0.78, 'pointer-events': 'none'
              })
            }
          } else {
            add(g, 'line', {
              x1: p1x, y1: p1y, x2: p2x, y2: p2y,
              stroke: muted, 'stroke-width': 1.2, 'stroke-dasharray': '4 3', 'pointer-events': 'none'
            })
          }
        }
      }
      if (canPick) {
        const hitLine = add(g, 'line', {
          x1: ax, y1: ay, x2: bx, y2: by,
          stroke: 'transparent', 'stroke-width': Math.max(16, thickPx + 8)
        })
        hitLine.addEventListener('click', e => {
          e.stopPropagation()
          edit.onSelectCustomWall?.(cw.id)
        })
      }
      const mx = (ax + bx) / 2, my = (ay + by) / 2
      add(g, 'text', {
        x: mx, y: my - Math.max(10, thickPx / 2 + 7),
        fill: isSel ? highlight : '#354840',
        'font-size': 11, 'font-weight': 700, 'pointer-events': 'none'
      }, `${len.toFixed(2)}m`)
    }
  }

  function renderOverlay() {
    overlayLayer.replaceChildren()
    hoverLayer.replaceChildren()
    if (!edit) return

    // 1. 比例尺校准点与标尺连线
    if (edit.calibPoints?.length) {
      const pts = edit.calibPoints.map(([wx, wz]) => toScreen(wx, wz))
      if (pts.length === 2) {
        add(overlayLayer, 'line', {
          x1: pts[0][0], y1: pts[0][1], x2: pts[1][0], y2: pts[1][1],
          stroke: highlight, 'stroke-width': 2.5, 'stroke-dasharray': '6 4'
        })
        const dist = Math.hypot(
          edit.calibPoints[1][0] - edit.calibPoints[0][0],
          edit.calibPoints[1][1] - edit.calibPoints[0][1]
        )
        const mx = (pts[0][0] + pts[1][0]) / 2, my = (pts[0][1] + pts[1][1]) / 2 - 12
        add(overlayLayer, 'text', { x: mx, y: my, fill: highlight, 'font-size': 13, 'font-weight': 700 },
          dist.toFixed(2) + ' m（当前）')
      }
      pts.forEach(([sx, sy], idx) => {
        add(overlayLayer, 'circle', { cx: sx, cy: sy, r: 6, fill: highlight, stroke: 'white', 'stroke-width': 2 })
        add(overlayLayer, 'text', { x: sx, y: sy - 14, fill: highlight, 'font-size': 12, 'font-weight': 700 },
          idx === 0 ? 'A' : 'B')
      })
    }

    // 2. 正在绘制的多边形草稿 或 新隔墙起点
    if (edit.mode === 'draw' && edit.draftPoints?.length) {
      const pts = edit.draftPoints.map(([wx, wz]) => toScreen(wx, wz))
      add(overlayLayer, 'polyline', {
        points: pts.map(p => p.join(',')).join(' '),
        fill: 'none', stroke: accent, 'stroke-width': 2.2, 'stroke-dasharray': '5 3'
      })
      pts.forEach(([sx, sy], i) => {
        add(overlayLayer, 'circle', {
          cx: sx, cy: sy, r: i === 0 ? 7 : 5,
          fill: i === 0 ? highlight : accent, stroke: 'white', 'stroke-width': 2
        })
      })
    }
    if (edit.mode === 'wall' && edit.wallStart) {
      const [sx, sy] = toScreen(edit.wallStart[0], edit.wallStart[1])
      add(overlayLayer, 'circle', { cx: sx, cy: sy, r: 6.5, fill: highlight, stroke: 'white', 'stroke-width': 2 })
      add(overlayLayer, 'text', { x: sx, y: sy - 14, fill: highlight, 'font-size': 12, 'font-weight': 700 }, '起点 A')
    }

    // 3. 选择模式下：所有门窗可直接点击选中修改，也可直接按住沿墙拖动位置
    if (edit.mode === 'select' && edit.onSelectOpening) {
      const bindOpeningItem = ({ roomId, wallId, o, wallA, dir, wallLen, siblings, labelPrefix }) => {
        const [ux, uz] = dir
        const ax = wallA[0] + ux * o.offset, az = wallA[1] + uz * o.offset
        const bx = wallA[0] + ux * (o.offset + o.width), bz = wallA[1] + uz * (o.offset + o.width)
        const [p1x, p1y] = toScreen(ax, az)
        const [p2x, p2y] = toScreen(bx, bz)
        const isSelOp = wallId
          ? (edit.selectedOpening?.wallId === wallId && edit.selectedOpening?.openingId === o.id)
          : (edit.selectedOpening?.roomId === roomId && edit.selectedOpening?.openingId === o.id)
        const tag = o.kind === 'door' ? '门' : o.kind === 'window' ? '窗' : '门洞'
        if (isSelOp) {
          add(overlayLayer, 'line', {
            x1: p1x, y1: p1y, x2: p2x, y2: p2y,
            stroke: highlight, 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0.72, 'pointer-events': 'none'
          })
          add(overlayLayer, 'text', {
            x: (p1x + p2x) / 2, y: (p1y + p2y) / 2 - 14,
            fill: highlight, 'font-size': 11.5, 'font-weight': 700, 'pointer-events': 'none'
          }, `${tag} ${o.width}×${o.height}m`)
        }
        const hit = add(overlayLayer, 'line', {
          x1: p1x, y1: p1y, x2: p2x, y2: p2y,
          stroke: 'transparent', 'stroke-width': 18, cursor: 'grab', class: 'plan-opening-hit'
        })
        add(hit, 'title', {}, `点击编辑${labelPrefix}${tag}（${o.width}×${o.height}m），按住可直接沿墙拖动位置`)

        let dragging = false, moved = false, startClientX = 0, startClientY = 0
        let startU = 0, curOff = o.offset
        let ghostBar = null, ghostLbl = null
        const maxOff = Math.max(0, wallLen - o.width)
        const resolveFreeOffset = raw => {
          let cand = Math.max(0, Math.min(maxOff, Math.round(raw * 20) / 20))
          const overlaps = off => siblings.some(s => off < s.offset + s.width - 0.005 && s.offset < off + o.width - 0.005)
          if (!overlaps(cand)) return Number(cand.toFixed(2))
          // 若拖动位置碰到同墙相邻门窗，自动吸附到紧邻且不重叠的一侧
          const snaps = [0, maxOff]
          for (const s of siblings) {
            snaps.push(s.offset - o.width, s.offset + s.width)
          }
          let best = curOff, bestD = Infinity
          for (const sOff of snaps) {
            const c = Math.max(0, Math.min(maxOff, Number(sOff.toFixed(2))))
            if (!overlaps(c) && Math.abs(c - cand) < bestD) {
              bestD = Math.abs(c - cand); best = c
            }
          }
          return Number(best.toFixed(2))
        }

        hit.addEventListener('pointerdown', e => {
          if (e.button !== 0) return
          e.stopPropagation()
          dragging = true; moved = false; curOff = o.offset
          startClientX = e.clientX; startClientY = e.clientY
          const [wx, wz] = toWorld(e.clientX, e.clientY)
          startU = (wx - wallA[0]) * ux + (wz - wallA[1]) * uz
          hit.setPointerCapture(e.pointerId)
          hit.setAttribute('cursor', 'grabbing')
        })
        hit.addEventListener('pointermove', e => {
          if (!dragging || !edit.onMoveOpening) return
          e.stopPropagation()
          if (!moved && Math.hypot(e.clientX - startClientX, e.clientY - startClientY) < 4) return
          moved = true
          const [wx, wz] = toWorld(e.clientX, e.clientY)
          const curU = (wx - wallA[0]) * ux + (wz - wallA[1]) * uz
          curOff = resolveFreeOffset(o.offset + (curU - startU))
          const [g1x, g1y] = toScreen(wallA[0] + ux * curOff, wallA[1] + uz * curOff)
          const [g2x, g2y] = toScreen(wallA[0] + ux * (curOff + o.width), wallA[1] + uz * (curOff + o.width))
          if (!ghostBar) {
            ghostBar = add(overlayLayer, 'line', {
              stroke: highlight, 'stroke-width': 8, 'stroke-linecap': 'round', opacity: 0.86, 'pointer-events': 'none'
            })
            ghostLbl = add(overlayLayer, 'text', {
              fill: highlight, 'font-size': 12, 'font-weight': 700, 'pointer-events': 'none'
            }, '')
          }
          attrs(ghostBar, { x1: g1x, y1: g1y, x2: g2x, y2: g2y })
          attrs(ghostLbl, { x: (g1x + g2x) / 2, y: (g1y + g2y) / 2 - 16 })
          ghostLbl.textContent = `偏移 ${curOff.toFixed(2)} m`
        })
        const finishDrag = e => {
          if (!dragging) return
          e.stopPropagation()
          dragging = false
          hit.setAttribute('cursor', 'grab')
          ghostBar?.remove(); ghostBar = null
          ghostLbl?.remove(); ghostLbl = null
          if (e.type === 'pointerup') {
            if (moved && Math.abs(curOff - o.offset) >= 0.005) {
              edit.onMoveOpening?.(roomId, o.id, curOff, wallId)
            } else {
              edit.onSelectOpening(roomId, o.id, wallId)
            }
          }
        }
        hit.addEventListener('pointerup', finishDrag)
        hit.addEventListener('pointercancel', finishDrag)
        hit.addEventListener('click', e => e.stopPropagation())
      }

      for (const room of rooms) {
        const wallsList = roomWalls(room)
        for (const o of room.openings || []) {
          const w = wallsList[o.wall]
          if (!w) continue
          const siblings = (room.openings || []).filter(x => x.id !== o.id && x.wall === o.wall)
          bindOpeningItem({ roomId: room.id, wallId: null, o, wallA: w.a, dir: w.dir, wallLen: w.length, siblings, labelPrefix: '' })
        }
      }
      // 独立隔墙上的门窗同样支持直接点选与沿墙拖动
      const cwList = (project.walls || []).filter(w => level == null || (Number.isInteger(w.level) ? w.level : 1) === level)
      for (const cw of cwList) {
        const len = partitionLength(cw)
        if (len < 0.05) continue
        const dir = [(cw.b[0] - cw.a[0]) / len, (cw.b[1] - cw.a[1]) / len]
        for (const o of cw.openings || []) {
          const siblings = (cw.openings || []).filter(x => x.id !== o.id)
          bindOpeningItem({ roomId: null, wallId: cw.id, o, wallA: cw.a, dir, wallLen: len, siblings, labelPrefix: '隔墙' })
        }
      }
    }

    // 4. 选中自定义隔墙的 A / 中点 / B 三手柄（拖端点拉长缩短，拖中点整墙平移）
    if (edit.mode === 'select' && edit.selectedCustomWallId && edit.onUpdateCustomWall) {
      const cw = (project.walls || []).find(w => w.id === edit.selectedCustomWallId)
      if (cw && (level == null || (Number.isInteger(cw.level) ? cw.level : 1) === level)) {
        const [ax, ay] = toScreen(cw.a[0], cw.a[1])
        const [bx, by] = toScreen(cw.b[0], cw.b[1])
        const mx = (ax + bx) / 2, my = (ay + by) / 2
        const dragLine = add(overlayLayer, 'line', {
          x1: ax, y1: ay, x2: bx, y2: by,
          stroke: highlight, 'stroke-width': 4, 'stroke-dasharray': '5 3', 'pointer-events': 'none'
        })
        const lenLbl = add(overlayLayer, 'text', {
          x: mx, y: my - 16, fill: highlight, 'font-size': 12, 'font-weight': 700, 'pointer-events': 'none'
        }, '')
        const bindEndpoint = (which, pt, otherPt) => {
          const [sx, sy] = toScreen(pt[0], pt[1])
          const h = add(overlayLayer, 'circle', {
            cx: sx, cy: sy, r: 7, fill: 'white', stroke: highlight, 'stroke-width': 2.6,
            cursor: 'grab', class: 'plan-custom-wall-end'
          })
          add(h, 'title', {}, '拖动端点将隔墙变长/变短或旋转')
          let drag = false
          let cur = [...pt]
          h.addEventListener('pointerdown', e => {
            e.stopPropagation(); drag = true
            h.setPointerCapture(e.pointerId); h.setAttribute('cursor', 'grabbing')
          })
          h.addEventListener('pointermove', e => {
            if (!drag) return
            const [rx, rz] = toWorld(e.clientX, e.clientY)
            cur = snapWorld(rooms, rx, rz, otherPt)
            const [nx, ny] = toScreen(cur[0], cur[1])
            const [ox, oy] = toScreen(otherPt[0], otherPt[1])
            h.setAttribute('cx', nx); h.setAttribute('cy', ny)
            attrs(dragLine, which === 'a' ? { x1: nx, y1: ny, x2: ox, y2: oy } : { x1: ox, y1: oy, x2: nx, y2: ny })
            const dLen = Math.hypot(cur[0] - otherPt[0], cur[1] - otherPt[1])
            attrs(lenLbl, { x: (nx + ox) / 2, y: (ny + oy) / 2 - 16 })
            lenLbl.textContent = dLen.toFixed(2) + ' m'
          })
          const done = e => {
            if (!drag) return
            drag = false; h.setAttribute('cursor', 'grab'); lenLbl.textContent = ''
            if (e.type === 'pointerup' && (cur[0] !== pt[0] || cur[1] !== pt[1])) {
              edit.onUpdateCustomWall(cw.id, which === 'a' ? cur : cw.a, which === 'b' ? cur : cw.b)
            }
          }
          h.addEventListener('pointerup', done); h.addEventListener('pointercancel', done)
        }
        bindEndpoint('a', cw.a, cw.b)
        bindEndpoint('b', cw.b, cw.a)
        const midH = add(overlayLayer, 'rect', {
          x: mx - 6, y: my - 6, width: 12, height: 12, rx: 3,
          fill: highlight, stroke: 'white', 'stroke-width': 2, cursor: 'move', class: 'plan-custom-wall-mid'
        })
        add(midH, 'title', {}, '拖动中点平移整面隔墙')
        let dragMid = false, startW = null, nextA = [...cw.a], nextB = [...cw.b]
        midH.addEventListener('pointerdown', e => {
          e.stopPropagation(); dragMid = true
          startW = toWorld(e.clientX, e.clientY)
          midH.setPointerCapture(e.pointerId)
        })
        midH.addEventListener('pointermove', e => {
          if (!dragMid) return
          const [rx, rz] = toWorld(e.clientX, e.clientY)
          const dx = Math.round((rx - startW[0]) * 20) / 20
          const dz = Math.round((rz - startW[1]) * 20) / 20
          nextA = [Number((cw.a[0] + dx).toFixed(2)), Number((cw.a[1] + dz).toFixed(2))]
          nextB = [Number((cw.b[0] + dx).toFixed(2)), Number((cw.b[1] + dz).toFixed(2))]
          const [nax, nay] = toScreen(nextA[0], nextA[1])
          const [nbx, nby] = toScreen(nextB[0], nextB[1])
          attrs(dragLine, { x1: nax, y1: nay, x2: nbx, y2: nby })
          attrs(midH, { x: (nax + nbx) / 2 - 6, y: (nay + nby) / 2 - 6 })
        })
        const doneMid = e => {
          if (!dragMid) return
          dragMid = false
          if (e.type === 'pointerup' && (nextA[0] !== cw.a[0] || nextA[1] !== cw.a[1])) {
            edit.onUpdateCustomWall(cw.id, nextA, nextB)
          }
        }
        midH.addEventListener('pointerup', doneMid); midH.addEventListener('pointercancel', doneMid)
      }
    }

    // 5. 选中房间的可拖拽整墙平移手柄 + 点击选墙段 + 角点手柄
    if (edit.mode === 'select' && selected && edit.onMoveVertex) {
      const room = rooms.find(r => r.id === selected)
      if (room) {
        const wallsList = roomWalls(room)
        wallsList.forEach((w, wIdx) => {
          const [ax, ay] = toScreen(w.a[0], w.a[1])
          const [bx, by] = toScreen(w.b[0], w.b[1])
          const mx = (ax + bx) / 2, my = (ay + by) / 2
          const isSelWall = edit.selectedRoomWall?.roomId === room.id && edit.selectedRoomWall?.wallIndex === wIdx
          if (isSelWall) {
            add(overlayLayer, 'line', {
              x1: ax, y1: ay, x2: bx, y2: by,
              stroke: highlight, 'stroke-width': 5.5, 'stroke-linecap': 'round', opacity: 0.78, 'pointer-events': 'none'
            })
          }
          // 墙段中点手柄：点击选中该墙（精确改长/拆分/全墙敞开），按住拖动可整面墙内外推拉
          const wh = add(overlayLayer, 'rect', {
            x: mx - 5.5, y: my - 5.5, width: 11, height: 11, rx: 3,
            fill: isSelWall ? highlight : '#ffffff',
            stroke: isSelWall ? '#ffffff' : accent,
            'stroke-width': 2, cursor: 'move', class: 'plan-wall-edge'
          })
          add(wh, 'title', {}, `墙 #${wIdx + 1}（${w.length.toFixed(2)}m）：点击精确改墙长/拆墙，拖动整面墙内外推拉`)
          let dragW = false, movedW = false, startW = null, curDelta = 0
          let ghostLine = null, deltaLbl = null
          wh.addEventListener('pointerdown', e => {
            e.stopPropagation(); dragW = true; movedW = false; curDelta = 0
            startW = toWorld(e.clientX, e.clientY)
            wh.setPointerCapture(e.pointerId)
          })
          wh.addEventListener('pointermove', e => {
            if (!dragW || !edit.onMoveWallEdge) return
            const [rx, rz] = toWorld(e.clientX, e.clientY)
            const rawN = (rx - startW[0]) * w.inward[0] + (rz - startW[1]) * w.inward[1]
            const snapped = Math.round(rawN * 20) / 20
            if (Math.abs(snapped) >= 0.05) movedW = true
            curDelta = snapped
            const nax = w.a[0] + w.inward[0] * curDelta, naz = w.a[1] + w.inward[1] * curDelta
            const nbx = w.b[0] + w.inward[0] * curDelta, nbz = w.b[1] + w.inward[1] * curDelta
            const [s1x, s1y] = toScreen(nax, naz), [s2x, s2y] = toScreen(nbx, nbz)
            if (!ghostLine) {
              ghostLine = add(overlayLayer, 'line', { stroke: highlight, 'stroke-width': 3, 'stroke-dasharray': '5 3', 'pointer-events': 'none' })
              deltaLbl = add(overlayLayer, 'text', { fill: highlight, 'font-size': 12, 'font-weight': 700, 'pointer-events': 'none' }, '')
            }
            attrs(ghostLine, { x1: s1x, y1: s1y, x2: s2x, y2: s2y })
            attrs(wh, { x: (s1x + s2x) / 2 - 5.5, y: (s1y + s2y) / 2 - 5.5 })
            attrs(deltaLbl, { x: (s1x + s2x) / 2, y: (s1y + s2y) / 2 - 14 })
            deltaLbl.textContent = (curDelta >= 0 ? '内缩 ' : '外扩 ') + Math.abs(curDelta).toFixed(2) + ' m'
          })
          const doneW = e => {
            if (!dragW) return
            dragW = false
            ghostLine?.remove(); ghostLine = null
            deltaLbl?.remove(); deltaLbl = null
            if (e.type === 'pointerup') {
              if (movedW && Math.abs(curDelta) >= 0.04) edit.onMoveWallEdge?.(room.id, wIdx, curDelta)
              else edit.onSelectRoomWall?.(room.id, wIdx)
            }
          }
          wh.addEventListener('pointerup', doneW); wh.addEventListener('pointercancel', doneW)
        })

        const contour = roomContour(room)
        contour.forEach(([wx, wz], idx) => {
          const [sx, sy] = toScreen(wx, wz)
          const handle = add(overlayLayer, 'circle', {
            cx: sx, cy: sy, r: 6.5, fill: 'white', stroke: accent, 'stroke-width': 2.4,
            cursor: 'grab', class: 'plan-vertex'
          })
          add(handle, 'title', {}, '拖动调整角点 #' + (idx + 1))
          let dragging = false
          let previewPt = [wx, wz]
          handle.addEventListener('pointerdown', e => {
            e.stopPropagation()
            dragging = true
            handle.setPointerCapture(e.pointerId)
            handle.setAttribute('cursor', 'grabbing')
          })
          handle.addEventListener('pointermove', e => {
            if (!dragging) return
            const [rawX, rawZ] = toWorld(e.clientX, e.clientY)
            previewPt = snapWorld(rooms, rawX, rawZ, null, room.id, idx)
            const [nx, ny] = toScreen(previewPt[0], previewPt[1])
            handle.setAttribute('cx', nx)
            handle.setAttribute('cy', ny)
          })
          const finish = e => {
            if (!dragging) return
            dragging = false
            handle.setAttribute('cursor', 'grab')
            if (e.type === 'pointerup' && (previewPt[0] !== wx || previewPt[1] !== wz)) {
              edit.onMoveVertex(room.id, idx, previewPt[0], previewPt[1])
            }
          }
          handle.addEventListener('pointerup', finish)
          handle.addEventListener('pointercancel', finish)
        })
      }
    }
  }

  if (edit && edit.mode !== 'select') {
    svg.addEventListener('pointermove', e => {
      hoverLayer.replaceChildren()
      const [rawX, rawZ] = toWorld(e.clientX, e.clientY)
      if (edit.mode === 'draw') {
        const prev = edit.draftPoints?.[edit.draftPoints.length - 1] || null
        const [wx, wz] = snapWorld(rooms, rawX, rawZ, prev)
        const [sx, sy] = toScreen(wx, wz)
        if (prev) {
          const [px, py] = toScreen(prev[0], prev[1])
          add(hoverLayer, 'line', { x1: px, y1: py, x2: sx, y2: sy, stroke: accent, 'stroke-width': 1.8, 'stroke-dasharray': '4 3' })
          const len = Math.hypot(wx - prev[0], wz - prev[1])
          add(hoverLayer, 'text', { x: (px + sx) / 2, y: (py + sy) / 2 - 11, fill: accent, 'font-size': 12, 'font-weight': 600 },
            len.toFixed(2) + ' m')
        }
        const first = edit.draftPoints?.[0]
        const closing = first && edit.draftPoints.length >= 3 && Math.hypot(wx - first[0], wz - first[1]) < 0.28
        add(hoverLayer, 'circle', {
          cx: sx, cy: sy, r: closing ? 9 : 4.5,
          fill: closing ? 'none' : accent, stroke: closing ? highlight : 'white', 'stroke-width': 2
        })
      } else if (edit.mode === 'wall') {
        const start = edit.wallStart || null
        const [wx, wz] = snapWorld(rooms, rawX, rawZ, start)
        const [sx, sy] = toScreen(wx, wz)
        if (start) {
          const [px, py] = toScreen(start[0], start[1])
          add(hoverLayer, 'line', { x1: px, y1: py, x2: sx, y2: sy, stroke: highlight, 'stroke-width': 4, 'stroke-dasharray': '6 3' })
          const len = Math.hypot(wx - start[0], wz - start[1])
          add(hoverLayer, 'text', { x: (px + sx) / 2, y: (py + sy) / 2 - 12, fill: highlight, 'font-size': 12.5, 'font-weight': 700 },
            len.toFixed(2) + ' m')
        }
        add(hoverLayer, 'circle', { cx: sx, cy: sy, r: 5, fill: highlight, stroke: 'white', 'stroke-width': 2 })
      } else if (['door', 'window', 'archway'].includes(edit.mode)) {
        const cwList = (project.walls || []).filter(w => level == null || (Number.isInteger(w.level) ? w.level : 1) === level)
        const hit = nearestWallHit(rooms, cwList, rawX, rawZ, 0.45, selected)
        if (hit) {
          const [sx, sy] = toScreen(hit.point[0], hit.point[1])
          add(hoverLayer, 'circle', {
            cx: sx, cy: sy, r: 6.5,
            fill: hit.kind === 'openWall' ? '#98a69f' : highlight,
            stroke: 'white', 'stroke-width': 2
          })
        }
      }
    })
    svg.addEventListener('pointerleave', () => hoverLayer.replaceChildren())
    svg.addEventListener('click', e => {
      const [rawX, rawZ] = toWorld(e.clientX, e.clientY)
      if (edit.mode === 'calibrate') {
        edit.onCalibPoint?.(rawX, rawZ)
      } else if (edit.mode === 'draw') {
        const prev = edit.draftPoints?.[edit.draftPoints.length - 1] || null
        const [wx, wz] = snapWorld(rooms, rawX, rawZ, prev)
        const first = edit.draftPoints?.[0]
        const closing = !!(first && edit.draftPoints.length >= 3 && Math.hypot(wx - first[0], wz - first[1]) < 0.28)
        edit.onDrawPoint?.(wx, wz, closing)
      } else if (edit.mode === 'wall') {
        const start = edit.wallStart || null
        const [wx, wz] = snapWorld(rooms, rawX, rawZ, start)
        edit.onWallPoint?.(wx, wz)
      } else if (['door', 'window', 'archway'].includes(edit.mode)) {
        const cwList = (project.walls || []).filter(w => level == null || (Number.isInteger(w.level) ? w.level : 1) === level)
        const hit = nearestWallHit(rooms, cwList, rawX, rawZ, 0.45, selected)
        if (hit?.kind === 'customWall') edit.onPlaceCustomWallOpening?.(hit.wall.id, hit.offset)
        else if (hit) edit.onPlaceOpening?.(hit.room.id, hit.wall.index, hit.offset)
      }
    })
  }

  const pz = panZoomStore.get(host) || { k: 1, tx: 0, ty: 0, measuring: false, measurePts: [] }
  panZoomStore.set(host, pz)
  let lastSize = { w: 0, h: 0 }

  // 测距：吸附墙角、墙线、门窗边和家具边；Shift 锁定水平或垂直；可钉住为项目标注。
  const measureApi = furnitureView?.measure || null
  const outlines = items.flatMap(it => { const r = rooms.find(x => x.id === it.room); return r && !isFlat(it) ? itemOutline(r, it) : [] })
  const wallSet = wallTargets(project, level)
  const snapTargets = { segments: [...wallSet.segments, ...outlines], corners: [...wallSet.corners, ...outlines.map(s => ({ point: s.a, kind: 'item' }))] }
  const snapKinds = { corner: '墙角', door: '门边', window: '窗边', archway: '洞口边', opening: '洞口边', wall: '墙面', item: '家具边', axis: '水平/垂直', free: '' }
  let measureHover = null
  const measureSnap = (e, from) => snapPoint(...toWorld(e.clientX, e.clientY), {
    ...snapTargets, radius: 14 / view.scale, from, lock: Boolean(from && e.shiftKey)
  })
  function pill(layer, x, y, label, color = highlight, fill = '#fff4eb') {
    const bw = label.length * 7.2 + 16
    add(layer, 'rect', { x: x - bw / 2, y: y - 11, width: bw, height: 22, rx: 11, fill, stroke: color, 'stroke-width': 1.2 })
    add(layer, 'text', { x, y, fill: color, 'font-size': 11.5, 'font-weight': 700 }, label)
  }
  const distLabel = (a, b) => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1])
    return `${Math.round(d * 1000)} mm`
  }
  function drawDim(layer, a, b, label, color, offset = 0) {
    const [ax, ay] = toScreen(...a), [bx, by] = toScreen(...b)
    const len = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / len * offset, ny = (bx - ax) / len * offset
    add(layer, 'line', { x1: ax + nx, y1: ay + ny, x2: bx + nx, y2: by + ny, stroke: color, 'stroke-width': 1.6 })
    for (const [x, y] of [[ax, ay], [bx, by]]) {
      const tx = (bx - ax) / len * 5, ty = (by - ay) / len * 5
      add(layer, 'line', { x1: x + nx - ty, y1: y + ny + tx, x2: x + nx + ty, y2: y + ny - tx, stroke: color, 'stroke-width': 1.6 })
    }
    pill(layer, (ax + bx) / 2 + nx, (ay + by) / 2 + ny - 12, label, color)
  }
  function renderPinned() {
    pinnedLayer.replaceChildren()
    if (!measureApi || furnitureView?.layers?.dims === false) return
    for (const m of measureApi.list || []) {
      if (level != null && m.level != null && m.level !== level) continue
      const g = add(pinnedLayer, 'g', { 'pointer-events': 'none' })
      drawDim(g, m.a, m.b, (m.label ? m.label + ' ' : '') + distLabel(m.a, m.b), '#7a4b9c')
      if (pz.measuring) {
        const [ax, ay] = toScreen(...m.a), [bx, by] = toScreen(...m.b)
        const del = add(pinnedLayer, 'g', { cursor: 'pointer', 'pointer-events': 'auto', role: 'button', 'aria-label': '删除标注 ' + distLabel(m.a, m.b) })
        add(del, 'title', {}, '删除这条标注')
        add(del, 'circle', { cx: (ax + bx) / 2, cy: (ay + by) / 2 + 10, r: 8, fill: '#fff', stroke: '#7a4b9c' })
        add(del, 'text', { x: (ax + bx) / 2, y: (ay + by) / 2 + 10, fill: '#7a4b9c', 'font-size': 12, 'font-weight': 700 }, '×')
        del.addEventListener('click', e => { e.stopPropagation(); measureApi.onRemove?.(m.id) })
      }
    }
  }
  function renderMeasure() {
    measureLayer.replaceChildren()
    renderPinned()
    const pts = [...(pz.measurePts || [])]
    if (pz.measuring && measureHover && pts.length < 2) pts.push(measureHover.point)
    if (pts.length === 2) {
      const [a, b] = pts, dx = Math.abs(b[0] - a[0]), dz = Math.abs(b[1] - a[1])
      drawDim(measureLayer, a, b, distLabel(a, b), highlight)
      if (dx > .05 && dz > .05) {
        const [ax, ay] = toScreen(...a), [bx, by] = toScreen(...b)
        add(measureLayer, 'path', { d: `M${ax} ${ay} H${bx} V${by}`, fill: 'none', stroke: highlight, 'stroke-dasharray': '3 3', opacity: .55 })
        add(measureLayer, 'text', { x: (ax + bx) / 2, y: ay + 12, fill: highlight, 'font-size': 10.5 }, `横 ${Math.round(dx * 1000)}`)
        add(measureLayer, 'text', { x: bx + 6, y: (ay + by) / 2, fill: highlight, 'font-size': 10.5, 'text-anchor': 'start' }, `纵 ${Math.round(dz * 1000)}`)
      }
    }
    pts.forEach(([wx, wz], i) => {
      const [sx, sy] = toScreen(wx, wz)
      add(measureLayer, 'circle', { cx: sx, cy: sy, r: 5, fill: highlight, stroke: 'white', 'stroke-width': 2 })
      const kind = i === pts.length - 1 && pz.measuring && measureHover && (pz.measurePts || []).length < 2 ? measureHover.kind : null
      if (kind && snapKinds[kind]) add(measureLayer, 'text', { x: sx + 9, y: sy - 10, fill: '#7c4a1d', 'font-size': 10.5, 'text-anchor': 'start' }, snapKinds[kind])
    })
    if (pz.measuring) {
      const tip = (pz.measurePts || []).length === 2 ? '已测出距离 · 点「钉住」保存为标注，或继续点下一段' : '测距：点两点 · 自动吸附墙角/墙面/家具边 · 按住 Shift 锁定水平或垂直 · Esc 退出'
      const g = add(measureLayer, 'g', { transform: 'translate(10 8)' })
      add(g, 'rect', { x: 0, y: 0, width: tip.length * 10.6 + 20, height: 24, rx: 12, fill: '#fff8efeb', stroke: '#d8b48a' })
      add(g, 'text', { x: (tip.length * 10.6 + 20) / 2, y: 12, fill: '#7c4a1d', 'font-size': 10.5, 'font-weight': 600 }, tip)
    }
    zPin.disabled = !(measureApi && (pz.measurePts || []).length === 2)
    zPin.hidden = !pz.measuring || !measureApi
  }

  function renderCameras2d() {
    cameraLayer.replaceChildren()
    const cams = project.cameras || []
    if (!cams.length || !rooms.length) return
    const elevMin = Math.min(...rooms.map(roomElevation)) - 0.3
    const elevMax = Math.max(...rooms.map(r => roomElevation(r) + r.height)) + 0.3
    for (const cam of cams) {
      if (!Array.isArray(cam.position) || !Array.isArray(cam.target)) continue
      const [px, py, pzC] = cam.position
      if (py < elevMin || py > elevMax) continue
      const [tx, , tz] = cam.target
      const [cx, cy] = toScreen(px, pzC)
      const ang = Math.atan2(tz - pzC, tx - px)
      const coneLen = Math.max(24, Math.min(48, view.scale * 0.9))
      const halfFov = ((Number(cam.fov || 50) * Math.PI) / 180) * 0.42
      const p1x = cx + Math.cos(ang - halfFov) * coneLen, p1y = cy + Math.sin(ang - halfFov) * coneLen
      const p2x = cx + Math.cos(ang + halfFov) * coneLen, p2y = cy + Math.sin(ang + halfFov) * coneLen
      const g = add(cameraLayer, 'g')
      add(g, 'path', { d: `M${cx} ${cy} L${p1x} ${p1y} L${p2x} ${p2y} Z`, fill: '#2a7b6f', 'fill-opacity': 0.18, stroke: '#2a7b6f', 'stroke-width': 1, 'stroke-dasharray': '3 2' })
      add(g, 'circle', { cx, cy, r: 4.5, fill: '#2a7b6f', stroke: 'white', 'stroke-width': 1.5 })
      add(g, 'text', { x: cx, y: cy - 10, fill: '#215d54', 'font-size': 9.5, 'font-weight': 600 }, cam.name.slice(0, 10))
    }
  }

  // 测距时点击只用于取点，不拖动家具、不切换房间。
  svg.addEventListener('pointerdown', e => {
    if (!pz.measuring || e.button !== 0 || e.target === svg) return
    if (pinnedLayer.contains(e.target)) return
    e.stopPropagation()
  }, true)
  svg.addEventListener('click', e => {
    if (!pz.measuring || pinnedLayer.contains(e.target)) return
    e.stopPropagation()
    const pts = pz.measurePts || []
    const from = pts.length === 1 ? pts[0] : null
    const { point } = measureSnap(e, from)
    if (pts.length >= 2) pz.measurePts = [point]
    else pz.measurePts = [...pts, point]
    measureHover = null
    renderMeasure()
  }, true)
  svg.addEventListener('pointermove', e => {
    if (!pz.measuring || panning) return
    const pts = pz.measurePts || []
    measureHover = measureSnap(e, pts.length === 1 ? pts[0] : null)
    renderMeasure()
  })
  svg.addEventListener('pointerleave', () => { if (measureHover) { measureHover = null; renderMeasure() } })

  // 滚轮缩放（围绕鼠标指针无级缩放 0.6× ~ 6×）与背景拖拽平移
  svg.addEventListener('wheel', e => {
    e.preventDefault()
    const rect = svg.getBoundingClientRect()
    if (!rect.width || !rect.height || !lastSize.w) return
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const [wx, wz] = toWorld(e.clientX, e.clientY)
    const factor = Math.exp(-Math.max(-180, Math.min(180, e.deltaY)) * 0.0018)
    const nextK = Math.max(0.6, Math.min(6, pz.k * factor))
    if (Math.abs(nextK - pz.k) < 1e-4) return
    const baseScale = view.scale / pz.k
    const nextScale = baseScale * nextK
    pz.k = nextK
    pz.tx = mx - (wx - left) * nextScale - (lastSize.w - width * nextScale) / 2
    pz.ty = my - (wz - top) * nextScale - (lastSize.h - depth * nextScale) / 2
    layout(lastSize.w, lastSize.h)
  }, { passive: false })

  let panning = null
  svg.addEventListener('pointerdown', e => {
    const onBg = e.target === svg || e.button === 1 || e.altKey
    if (!onBg || (e.button !== 0 && e.button !== 1)) return
    panning = { id: e.pointerId, x: e.clientX, y: e.clientY, tx: pz.tx, ty: pz.ty }
    svg.setPointerCapture(e.pointerId)
    svg.style.cursor = 'grabbing'
  })
  svg.addEventListener('pointermove', e => {
    if (!panning || panning.id !== e.pointerId) return
    pz.tx = panning.tx + (e.clientX - panning.x)
    pz.ty = panning.ty + (e.clientY - panning.y)
    if (lastSize.w) layout(lastSize.w, lastSize.h)
  })
  const stopPan = e => {
    if (!panning || panning.id !== e.pointerId) return
    panning = null
    svg.style.cursor = edit && edit.mode !== 'select' ? 'crosshair' : ''
  }
  svg.addEventListener('pointerup', stopPan)
  svg.addEventListener('pointercancel', stopPan)

  const zoomBar = host.ownerDocument.createElement('div')
  zoomBar.className = 'plan-zoom-bar'
  const zOut = host.ownerDocument.createElement('button')
  zOut.type = 'button'; zOut.textContent = '−'; zOut.title = '缩小平面图'
  const zReset = host.ownerDocument.createElement('button')
  zReset.type = 'button'; zReset.textContent = Math.round(pz.k * 100) + '%'; zReset.title = '重置平面图缩放与平移'
  const zIn = host.ownerDocument.createElement('button')
  zIn.type = 'button'; zIn.textContent = '+'; zIn.title = '放大平面图'
  const zMeasure = host.ownerDocument.createElement('button')
  zMeasure.type = 'button'; zMeasure.textContent = '测距'; zMeasure.title = '两点测距（M）：吸附墙角、墙面和家具边，Shift 锁定水平/垂直'
  zMeasure.setAttribute('aria-pressed', String(Boolean(pz.measuring)))
  const zPin = host.ownerDocument.createElement('button')
  zPin.type = 'button'; zPin.textContent = '钉住'; zPin.title = '把当前测量保存为平面标注（随项目保存）'
  zOut.onclick = () => { pz.k = Math.max(0.6, pz.k / 1.25); if (lastSize.w) layout(lastSize.w, lastSize.h) }
  zIn.onclick = () => { pz.k = Math.min(6, pz.k * 1.25); if (lastSize.w) layout(lastSize.w, lastSize.h) }
  zReset.onclick = () => { pz.k = 1; pz.tx = 0; pz.ty = 0; if (lastSize.w) layout(lastSize.w, lastSize.h) }
  const setMeasuring = on => {
    pz.measuring = on
    pz.measurePts = []
    measureHover = null
    zMeasure.setAttribute('aria-pressed', String(pz.measuring))
    svg.style.cursor = pz.measuring ? 'crosshair' : (edit && edit.mode !== 'select' ? 'crosshair' : '')
    renderMeasure()
  }
  zMeasure.onclick = () => setMeasuring(!pz.measuring)
  zPin.onclick = () => {
    const [a, b] = pz.measurePts || []
    if (!a || !b || !measureApi) return
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < .01) return
    pz.measurePts = []
    measureApi.onPin?.(a, b, level)
  }
  // 供全局快捷键调用：M 开关测距，Esc 先清除当前测量。
  pz.toggleMeasure = () => setMeasuring(!pz.measuring)
  pz.cancelMeasure = () => {
    if (!pz.measuring) return false
    if ((pz.measurePts || []).length) { pz.measurePts = []; measureHover = null; renderMeasure() }
    else setMeasuring(false)
    return true
  }
  zoomBar.append(zOut, zReset, zIn, zMeasure, zPin)
  host.append(zoomBar)

  // 选中家具时的浮动操作条：旋转 90°、复制、改尺寸、删除。
  const pickedItem = furnitureView?.interactive && items.find(it => it.id === furnitureView.selectedItemId)
  if (pickedItem) {
    const doc = host.ownerDocument
    const bar = doc.createElement('div')
    bar.className = 'plan-item-bar'
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', pickedItem.name + ' 操作')
    const [sw, , sd] = pickedItem.size || [.9, .8, .9], [sx, , sz] = pickedItem.scale || [1, 1, 1]
    const name = doc.createElement('strong')
    name.textContent = pickedItem.name
    const size = doc.createElement('span')
    size.textContent = `${Math.round(sw * sx * 1000)}×${Math.round(sd * sz * 1000)}`
    bar.append(name, size)
    for (const [label, action, title] of [['旋转 90°', 'rotate', '顺时针旋转 90°（R，Shift+R 逆时针）'], ['复制', 'duplicate', '复制一件放在旁边（Ctrl/⌘+D）'], ['尺寸', 'resize', '输入宽和深（毫米）'], ['删除', 'delete', '删除这件家具（Delete）'], ['完成', 'done', '取消选中（Esc）']]) {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.title = title
      if (action === 'delete') btn.className = 'danger'
      btn.onclick = () => furnitureView.onItemAction?.(action, pickedItem.id)
      bar.append(btn)
    }
    host.append(bar)
  }
  // 从右侧家具按钮拖到平面图上即在落点所在房间添加。
  if (furnitureView?.onDropPreset) {
    const kind = 'application/x-rc-preset'
    svg.addEventListener('dragover', e => {
      if (!e.dataTransfer?.types?.includes(kind)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    })
    svg.addEventListener('drop', e => {
      const key = e.dataTransfer?.getData(kind)
      if (!key) return
      e.preventDefault()
      furnitureView.onDropPreset(key, ...toWorld(e.clientX, e.clientY), level)
    })
  }

  function layout(w, h) {
    if (!(w > 0 && h > 0)) return
    lastSize = { w, h }
    const shorter = Math.min(w, h)
    const size = Math.min(15, Math.max(11, shorter / 45))
    // 四周留出尺寸标注的位置，小窗口里不超过短边的 15%。
    const margin = Math.min(0.15 * shorter, 0.028 * shorter + 2.4 * size)
    const baseScale = Math.min((w - 2 * margin) / width, (h - 2 * margin) / depth)
    const scale = baseScale * pz.k
    const x = (w - width * scale) / 2 + pz.tx
    const y = (h - depth * scale) / 2 + pz.ty
    zReset.textContent = Math.round(pz.k * 100) + '%'
    Object.assign(view, { x, y, scale, size })
    attrs(svg, { viewBox: [0, 0, w, h].join(' ') })
    underlay.replaceChildren()
    if (fp && /\.(?:png|jpe?g|webp)$/i.test(fp.file) && fp.widthPx && fp.heightPx) {
      const [ox, oz] = fp.origin || [0, 0]
      const imgW = (fp.widthPx / fp.pixelsPerMeter) * scale
      const imgH = (fp.heightPx / fp.pixelsPerMeter) * scale
      const ix = x + (ox - left) * scale
      const iy = y + (oz - top) * scale
      const img = add(underlay, 'image', {
        href: '/assets/' + encodeURIComponent(fp.file),
        x: ix, y: iy, width: imgW, height: imgH,
        opacity: hideRooms ? Math.max(fp.opacity ?? 0.9, 0.85) : (fp.opacity ?? 0.45),
        preserveAspectRatio: 'none'
      })
      if (fp.rotation) img.setAttribute('transform', `rotate(${fp.rotation} ${ix} ${iy})`)
    }
    guides.replaceChildren()
    const [planW, planH] = [width * scale, depth * scale]
    dimension(guides, planW, wide, size, `translate(${x},${y})`)
    dimension(guides, planH, deep, size, `translate(${x},${y + planH}) rotate(-90)`)
    rooms.forEach((room, i) => plots[i](x, y, scale, size))
    dimsLayer.replaceChildren()
    const seen = new Set()
    for (const room of rooms) drawWallDimensions(dimsLayer, room, x, y, left, top, scale, flaggedIds.has(room.id), seen)
    openingsLayer.replaceChildren()
    for (const room of rooms) drawOpenings(openingsLayer, room, x, y, left, top, scale, size)
    const core=stairCore(project)
    for(const r of rooms) for(const hole of slabHoles({...r,voids:(r.voids||[]).filter(h=>!core||h.id!=='stairwell')})) {
      const [a,b,c,d]=hole.map(q=>toScreen(...q))
      const group=add(openingsLayer,'g',{'pointer-events':'none'})
      add(group,'polygon',{points:[a,b,c,d].join(' '),fill:'#fff',stroke:highlight,'stroke-dasharray':'6 3'})
      add(group,'path',{d:'M'+a+' L'+c+' M'+b+' L'+d,stroke:highlight,opacity:.45})
      add(group,'text',{x:(a[0]+c[0])/2,y:(a[1]+c[1])/2,fill:highlight,'font-size':12},'挑空')
    }
    for(const r of rooms) if(r.services) {
      const {air,drain}=r.services,b=roomBounds(r)
      for(const [pt,label] of [[air,'内机'],[air&&{x:air.vx,z:air.vz},'风口'],[drain,'地漏']]) if(pt) {
        const [u,v]=toScreen(b.x+pt.x/1000,b.z+pt.z/1000)
        add(openingsLayer,'text',{x:u,y:v,fill:'#075887','font-size':13,'pointer-events':'none'},label)
      }
    }
    renderCustomWalls()
    drawFurniture2d(furnitureLayer, items, rooms, x, y, left, top, scale, toWorld, furnitureView, wallSet.segments)
    for(const lv of core ? new Set(rooms.map(roomLevel)) : []) {
      const plan=stairPlan(core,lv)
      if(!plan) continue
      const movable=furnitureView?.interactive && furnitureView.onMoveStair
      const group=add(movable?furnitureLayer:openingsLayer,'g',movable?{cursor:'grab'}:{'pointer-events':'none'})
      const {x0,z0,x1,z1}=plan.rect,[u,v]=toScreen(x0,z0),[u1,v1]=toScreen(x1,z1)
      add(group,'rect',{x:u,y:v,width:u1-u,height:v1-v,fill:'#f3e3d3',stroke:'#9a6a43'})
      add(group,'path',{d:plan.lines.map(([a,b])=>'M'+toScreen(...a)+' L'+toScreen(...b)).join(' '),stroke:'#9a6a43',fill:'none'})
      const [cx,cy]=toScreen(...plan.center),r=toScreen(plan.center[0]+plan.radius,0)[0]-cx
      add(group,'circle',{cx,cy,r,fill:'#bfdcdc',stroke:'#9a6a43','stroke-width':1.5})
      const label=(x,y,text)=>add(group,'text',{x,y,fill:'#5b3413','font-size':Math.min(13,r*.62),'font-weight':600,'text-anchor':'middle','dominant-baseline':'central',stroke:'#fff8ef','stroke-width':3,'paint-order':'stroke'},text)
      label(cx,cy,'电梯')
      if(movable) {
        let from=null, dx=0, dz=0
        group.addEventListener('pointerdown',e=>{
          if(e.button!==0) return
          e.stopPropagation()
          group.setPointerCapture(e.pointerId)
          from=toWorld(e.clientX,e.clientY)
          dx=dz=0
        })
        group.addEventListener('pointermove',e=>{
          if(!from) return
          e.stopPropagation()
          const [u,v]=toWorld(e.clientX,e.clientY)
          dx=Math.round((u-from[0])*20)/20
          dz=Math.round((v-from[1])*20)/20
          group.setAttribute('transform',`translate(${dx*scale} ${dz*scale})`)
        })
        for(const type of ['pointerup','pointercancel']) group.addEventListener(type,e=>{
          if(!from) return
          e.stopPropagation()
          from=null
          group.removeAttribute('transform')
          if(type==='pointerup' && (dx||dz)) furnitureView.onMoveStair(dx,dz)
          else if(type==='pointerup') furnitureView.onSelectStair?.()
        })
      }
      for(const {text,to,at} of plan.labels) label(...toScreen(...at),text+(text==='上'?'至 ':'往 ')+formatLevel(to))
    }
    drawMep2d(mepLayer, guides, project.routes || [], rooms, x, y, left, top, scale, toWorld, mepView)
    renderCameras2d()
    const layers = furnitureView?.layers || {}
    for (const [key, group] of Object.entries({ furniture:furnitureLayer, dims:dimsLayer, cameras:cameraLayer, underlay })) {
      group.style.display = layers[key] === false ? 'none' : ''
    }
    guides.style.display = layers.dims === false ? 'none' : ''
    renderMeasure()
    if (rooms.some(r => flaggedIds.has(r.id))) {
      const badge = add(guides, 'g', { transform: 'translate(16 18)' })
      add(badge, 'rect', { x: 0, y: 0, width: 248, height: 26, rx: 13, fill: '#fff4e5', stroke: highlight, 'stroke-width': 1 })
      add(badge, 'text', { x: 124, y: 13, fill: '#9a5415', 'font-size': 11.5, 'font-weight': 600 },
        '橙红框 = 尺寸/面积异常提示（点右侧定位修改）')
    }
    renderOverlay()
  }
  const fill = () => layout(host.clientWidth, host.clientHeight)
  fill()
  if (globalThis.ResizeObserver) {
    const watcher = new ResizeObserver(() => svg.isConnected && fill())
    watcher.observe(host)
    stopWatching.set(host, () => watcher.disconnect())
  }
}
