import * as THREE from 'three'
import { arrangements, createKit } from './furnish-kit.js'
import { chooseFurniturePlacement, largestInscribedRect, roomBounds } from './geometry.js'
import { appliancePresets } from './interactions.js'

/** 按房型在 group 内摆一整组默认家具，摆放位置避开门洞。木质部件共用传入的木饰面，换饰面时随之更新。 */
export function furnish(group, room, wood, layoutOpts = {}) {
  const placement = chooseFurniturePlacement(room)
  if (!(placement?.scale > 0)) return

  const bounds = roomBounds(room)
  const kit = createKit(wood)
  const { turn, box, round, strut, chair, plant, vessel, colors: { sand, fleece, greige, saddle, iron, brass, stone } } = kit
  const layout = new THREE.Group()
  layout.name = 'default-furniture'
  layout.rotation.y = placement.yaw
  layout.position.set(placement.x - bounds.x, 0, placement.z - bounds.z)
  layout.scale.setScalar(placement.scale)
  group.add(layout)

  if (Object.hasOwn(arrangements, room.kind)) arrangements[room.kind]({ ...kit, wood })
  if (room.kind === 'kitchen') {
    // 意式烟熏木高柜 + 鱼肚白奢石中岛台 + 香槟金踢脚
    box(wood, 0, 1.1, 0.32, 2.8, 2.2, 0.6, 0.01)
    box(iron, 0, 1.15, 0.62, 2.72, 1.95, 0.015)
    box(stone, 0, 0.9, 1.48, 1.95, 0.07, 0.88, 0.015)
    box(wood, 0, 0.45, 1.48, 1.88, 0.84, 0.82, 0.01)
    box(brass, 0, 0.04, 1.48, 1.82, 0.08, 0.76)
    for (const x of [-0.52, 0.52]) {
      round(iron, x, 0.33, 1.98, 0.03, 0.04, 0.64)
      round(saddle, x, 0.67, 1.98, 0.19, 0.19, 0.06)
    }
  }

  if (room.kind === 'bath') {
    // 悬空石材台盆 + 椭圆独立浴缸
    box(stone, -0.45, 0.78, 0.32, 1.15, 0.12, 0.52, 0.012)
    box(wood, -0.45, 0.58, 0.32, 1.1, 0.28, 0.48, 0.01)
    round(brass, -0.45, 1.38, 0.07, 0.34, 0.34, 0.02)
    round(stone, 0.35, 0.29, 1.35, 0.44, 0.38, 0.58, 1.65)
    round(brass, 0.82, 0.42, 1.35, 0.02, 0.02, 0.84)
  }

  // 雕塑级平滑弧底旋转楼梯 + 居中弧形观光电梯生成器（支持多种楼梯/电梯/护栏/盘旋方向定制）
  function buildSculpturalStairElevator(parent, cx, cz, riseH, rOut = 1.24, opts = {}) {
    // 已设置贯通梯井时，由 stair.js 统一绘制各层楼梯与电梯
    if (opts.stairWell) return
    const stairStyle = opts.stairStyle || 'curved_smooth'
    const elevatorStyle = opts.elevatorStyle || 'bronze-cylinder'
    const railStyle = opts.railStyle || 'glass_bronze'
    const dirSign = opts.stairDirection === 'south-up' ? -1 : 1
    const ledTreads = opts.ledTreads !== false
    const stairGroup = new THREE.Group()
    stairGroup.position.set(cx, 0, cz)
    parent.add(stairGroup)

    const bronzeMat = new THREE.MeshStandardMaterial({ color: 0xa28150, roughness: 0.28, metalness: 0.78 })
    const blackSteel = new THREE.MeshStandardMaterial({ color: 0x242220, roughness: 0.34, metalness: 0.65 })
    const plasterMat = new THREE.MeshStandardMaterial({ color: 0xf1ece4, roughness: 0.84, metalness: 0.02, side: THREE.DoubleSide })
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xe2d9cc, roughness: 0.06, metalness: 0.14, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide
    })
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d4, emissive: 0xffc67c, emissiveIntensity: 1.25, roughness: 0.25
    })
    const frameMat = elevatorStyle === 'black-cylinder' ? blackSteel : bronzeMat

    const addPart = (geo, mat, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, isGlass = false) => {
      const m = new THREE.Mesh(geo, mat)
      m.position.set(px, py, pz)
      m.rotation.set(rx, ry, rz)
      if (isGlass) m.userData.isGlass = true
      m.castShadow = !isGlass
      m.receiveShadow = !isGlass
      stairGroup.add(m)
      return m
    }

    const rElev = Math.min(0.49, rOut * 0.40)
    const rIn = rElev + 0.07
    const isTopFloor = Boolean(opts.isTopFloor)

    // 1. 弧形楼梯正中心：观光电梯井道（顶层自动在层高内平稳收顶，不再向上穿顶）
    if (elevatorStyle !== 'none') {
      const shaftH = isTopFloor ? Math.min(riseH - 0.35, 2.45) : Math.max(1.8, riseH)
      if (elevatorStyle === 'square-glass') {
        const sq = rElev * 1.48
        addPart(new THREE.BoxGeometry(sq + 0.06, 0.10, sq + 0.06), frameMat, 0, 0.05, 0)
        addPart(new THREE.BoxGeometry(sq + 0.06, 0.14, sq + 0.06), frameMat, 0, shaftH - 0.07, 0)
        addPart(new THREE.BoxGeometry(sq - 0.02, shaftH - 0.18, sq - 0.02), glassMat, 0, shaftH / 2, 0, 0, 0, 0, true)
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          addPart(new THREE.BoxGeometry(0.045, shaftH, 0.045), frameMat, sx * sq / 2, shaftH / 2, sz * sq / 2)
        }
        addPart(new THREE.BoxGeometry(sq - 0.12, 0.03, sq - 0.12), ledMat, 0, shaftH - 0.16, 0)
      } else {
        // 弧形观光电梯：上下拉丝金属圆冠 + 全景弧形玻璃筒 + 4根纤细竖框 + 弧形轿厢扶手 + 暖光顶灯
        addPart(new THREE.CylinderGeometry(rElev + 0.045, rElev + 0.055, 0.11, 36), frameMat, 0, 0.055, 0)
        addPart(new THREE.CylinderGeometry(rElev + 0.055, rElev + 0.045, 0.16, 36), frameMat, 0, shaftH - 0.08, 0)
        addPart(new THREE.CylinderGeometry(rElev, rElev, shaftH - 0.22, 36, 1, true), glassMat, 0, shaftH / 2, 0, 0, 0, 0, true)
        for (let k = 0; k < 4; k++) {
          const a = (k * Math.PI) / 2 + Math.PI / 4
          addPart(new THREE.CylinderGeometry(0.020, 0.020, shaftH - 0.10, 12), frameMat, Math.cos(a) * (rElev + 0.012), shaftH / 2, Math.sin(a) * (rElev + 0.012))
        }
        // 轿厢内弧形扶手
        const bar = new THREE.Mesh(new THREE.TorusGeometry(rElev - 0.05, 0.014, 10, 28, Math.PI * 1.35), frameMat)
        bar.rotation.x = Math.PI / 2
        bar.rotation.z = -Math.PI * 0.18
        bar.position.y = 1.02
        stairGroup.add(bar)
        // 轿厢顶暖白柔光环与底板
        addPart(new THREE.CylinderGeometry(rElev - 0.05, rElev - 0.05, 0.03, 28), ledMat, 0, shaftH - 0.18, 0)
        addPart(new THREE.CylinderGeometry(rElev - 0.03, rElev - 0.03, 0.04, 28), stone, 0, 0.12, 0)
      }
    }

    // 2. 顶层（无上一楼层）仅保留二楼上来的弧形楼梯井口 + 安全弧形护栏，不再生成往「四楼」走的假楼梯！
    if (isTopFloor) {
      const wellSpan = Math.PI * 1.32 // ~238° 围合护栏，东偏南侧留出宽敞下梯/上梯口直通书房与露台
      const wellStart = dirSign > 0 ? Math.PI * 0.38 : -Math.PI * 0.38
      const wellEnd = wellStart + dirSign * wellSpan
      const minW = Math.min(wellStart, wellEnd), maxW = Math.max(wellStart, wellEnd)

      // 井口向下俯视阴影环 + 胡桃木收边踢脚环（标示下方通往二楼的弧形楼梯井）
      const wellPitMat = new THREE.MeshStandardMaterial({ color: 0x3a342e, roughness: 0.92, side: THREE.DoubleSide })
      const wellShape = new THREE.Shape()
      wellShape.absarc(0, 0, rOut - 0.02, minW, maxW, false)
      wellShape.absarc(0, 0, rIn, maxW, minW, true)
      wellShape.closePath()
      const wellGeo = new THREE.ShapeGeometry(wellShape, 28)
      wellGeo.rotateX(Math.PI / 2)
      addPart(wellGeo, wellPitMat, 0, 0.008, 0)

      // 井口外沿胡桃木收口压条
      const rimShape = new THREE.Shape()
      rimShape.absarc(0, 0, rOut + 0.045, minW, maxW, false)
      rimShape.absarc(0, 0, rOut - 0.025, maxW, minW, true)
      rimShape.closePath()
      const rimGeo = new THREE.ExtrudeGeometry(rimShape, { depth: 0.032, bevelEnabled: false, curveSegments: 28 })
      rimGeo.rotateX(Math.PI / 2)
      addPart(rimGeo, wood, 0, 0.034, 0)

      // 顶层井口外侧安全弧形护栏（跟随用户选择的护栏款式：玻璃+古铜 / 微水泥实心 / 细金属栏杆）
      const rRail = rOut + 0.005
      const railH = 0.98
      const railSeg = 36
      const railPts = []
      for (let i = 0; i <= railSeg; i++) {
        const a = wellStart + dirSign * wellSpan * (i / railSeg)
        railPts.push(new THREE.Vector3(Math.cos(a) * rRail, railH, Math.sin(a) * rRail))
      }
      const railCurve = new THREE.CatmullRomCurve3(railPts)
      if (railStyle === 'solid_plaster') {
        const wShape = new THREE.Shape()
        wShape.absarc(0, 0, rOut + 0.05, minW, maxW, false)
        wShape.absarc(0, 0, rOut - 0.03, maxW, minW, true)
        wShape.closePath()
        const wGeo = new THREE.ExtrudeGeometry(wShape, { depth: railH, bevelEnabled: false, curveSegments: 32 })
        wGeo.rotateX(Math.PI / 2)
        addPart(wGeo, plasterMat, 0, railH, 0)
      } else if (railStyle === 'minimal_metal') {
        for (let i = 0; i <= 14; i++) {
          const a = wellStart + dirSign * wellSpan * (i / 14)
          addPart(new THREE.CylinderGeometry(0.011, 0.011, railH, 8), frameMat, Math.cos(a) * rRail, railH / 2, Math.sin(a) * rRail)
        }
        addPart(new THREE.TubeGeometry(railCurve, 36, 0.022, 10, false), frameMat)
      } else {
        const gArr = []
        const pushQ = (a, b, c, d) => gArr.push(...a, ...b, ...c, ...a, ...c, ...d)
        for (let i = 0; i < railSeg; i++) {
          const a0 = wellStart + dirSign * wellSpan * (i / railSeg)
          const a1 = wellStart + dirSign * wellSpan * ((i + 1) / railSeg)
          pushQ(
            [Math.cos(a0) * rRail, 0.03, Math.sin(a0) * rRail],
            [Math.cos(a1) * rRail, 0.03, Math.sin(a1) * rRail],
            [Math.cos(a1) * rRail, railH - 0.03, Math.sin(a1) * rRail],
            [Math.cos(a0) * rRail, railH - 0.03, Math.sin(a0) * rRail]
          )
        }
        const gGeo = new THREE.BufferGeometry()
        gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gArr, 3))
        gGeo.computeVertexNormals()
        addPart(gGeo, glassMat, 0, 0, 0, 0, 0, 0, true)
        addPart(new THREE.TubeGeometry(railCurve, 36, 0.024, 10, false), bronzeMat)
        for (const pEnd of [railPts[0], railPts[railPts.length - 1]]) {
          addPart(new THREE.CylinderGeometry(0.030, 0.038, railH, 16), bronzeMat, pEnd.x, railH / 2, pEnd.z)
          addPart(new THREE.SphereGeometry(0.052, 16, 12), bronzeMat, pEnd.x, railH + 0.04, pEnd.z)
        }
      }
      return
    }

    // 3. 非顶层楼梯主体：平滑弧底旋转楼梯 / 悬浮悬挑梯 / 现代折跑梯（向上通往上一楼层）
    const sweep = Math.PI * 1.18 // ~212° 优美弧度，入口朝南偏东，上至北/西侧
    const startAngle = dirSign > 0 ? Math.PI * 0.22 : -Math.PI * 0.22
    const stairH = Math.max(1.8, riseH - 0.08)

    if (stairStyle === 'straight_l') {
      // 现代平滑底面 L 型折跑梯（紧邻电梯西侧与北侧）
      const segs = 12
      const half = 6
      const wT = 0.72
      const addFlight = (x0, z0, x1, z1, y0, y1, count) => {
        const dx = x1 - x0, dz = z1 - z0
        const len = Math.hypot(dx, dz)
        const yaw = Math.atan2(dx, dz)
        const pitch = Math.atan2(y1 - y0, len)
        const soffitLen = Math.hypot(len, y1 - y0)
        const sMesh = new THREE.Mesh(new THREE.BoxGeometry(wT, 0.18, soffitLen), plasterMat)
        sMesh.position.set((x0 + x1) / 2, (y0 + y1) / 2 - 0.10, (z0 + z1) / 2)
        sMesh.rotation.order = 'YXZ'
        sMesh.rotation.set(-pitch, yaw, 0)
        sMesh.castShadow = true; sMesh.receiveShadow = true
        stairGroup.add(sMesh)
        for (let i = 0; i < count; i++) {
          const t = (i + 0.5) / count
          const tx = x0 + dx * t, tz = z0 + dz * t, ty = y0 + (y1 - y0) * ((i + 1) / count)
          addPart(new THREE.BoxGeometry(wT + 0.02, 0.045, len / count + 0.04), wood, tx, ty, tz, 0, yaw, 0)
          if (ledTreads) addPart(new THREE.BoxGeometry(wT - 0.06, 0.012, 0.018), ledMat, tx, ty - 0.028, tz, 0, yaw, 0)
        }
      }
      addFlight(-rIn - 0.36, 0.95, -rIn - 0.36, -0.75, 0, stairH * 0.52, half)
      addPart(new THREE.BoxGeometry(wT + 0.04, 0.18, wT + 0.04), plasterMat, -rIn - 0.36, stairH * 0.52 - 0.09, -0.98)
      addPart(new THREE.BoxGeometry(wT + 0.04, 0.045, wT + 0.04), wood, -rIn - 0.36, stairH * 0.52, -0.98)
      addFlight(-rIn, -0.98, rOut - 0.1, -0.98, stairH * 0.52, stairH, segs - half)
      return
    }

    // 弧形旋转梯：构建连续光滑螺旋曲面底板（彻底消除 T 形锯齿底部！）
    if (stairStyle === 'curved_smooth') {
      const seg = 48
      const soffitThick = 0.22
      const posArr = []
      const pushQuad = (a, b, c, d) => {
        posArr.push(...a, ...b, ...c, ...a, ...c, ...d)
      }
      const pt = (t, r, yOff) => {
        const a = startAngle + dirSign * sweep * t
        const y = Math.max(0.012, t * stairH + yOff)
        return [Math.cos(a) * r, y, Math.sin(a) * r]
      }
      for (let i = 0; i < seg; i++) {
        const t0 = i / seg, t1 = (i + 1) / seg
        const it0 = pt(t0, rIn, -0.02), ot0 = pt(t0, rOut, -0.02)
        const it1 = pt(t1, rIn, -0.02), ot1 = pt(t1, rOut, -0.02)
        const ib0 = pt(t0, rIn, -soffitThick), ob0 = pt(t0, rOut, -soffitThick)
        const ib1 = pt(t1, rIn, -soffitThick), ob1 = pt(t1, rOut, -soffitThick)
        // 平滑曲面底面（从下方看完全连续光滑，无任何 T 形凸起）
        pushQuad(ib0, ob0, ob1, ib1)
        // 顶部结构承托面
        pushQuad(it0, ot0, ot1, it1)
        // 内侧贴合弧形电梯的光滑弧形侧板
        pushQuad(ib0, it0, it1, ib1)
        // 外侧光滑弧形梯梁
        pushQuad(ob0, ot0, ot1, ob1)
      }
      const ribbonGeo = new THREE.BufferGeometry()
      ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3))
      ribbonGeo.computeVertexNormals()
      const ribbonMesh = new THREE.Mesh(ribbonGeo, plasterMat)
      ribbonMesh.castShadow = true
      ribbonMesh.receiveShadow = true
      stairGroup.add(ribbonMesh)
    }

    // 15 级扇形温润胡桃木踏步 + 暗藏暖光灯带
    const steps = 15
    const stepSweep = (sweep / steps) * 1.08
    for (let i = 0; i < steps; i++) {
      const t = (i + 1) / steps
      const a0 = startAngle + dirSign * (sweep * (i / steps))
      const a1 = a0 + dirSign * stepSweep
      const y = t * stairH
      const treadShape = new THREE.Shape()
      const minA = Math.min(a0, a1), maxA = Math.max(a0, a1)
      // Shape 在 XY 平面绘制，绕 X 旋转 +90° 后 (x, y) 映射到 (x, 0, y)
      treadShape.absarc(0, 0, rOut + 0.01, minA, maxA, false)
      treadShape.absarc(0, 0, rIn - 0.005, maxA, minA, true)
      treadShape.closePath()
      const tGeo = new THREE.ExtrudeGeometry(treadShape, { depth: 0.044, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 1, curveSegments: 6 })
      tGeo.rotateX(Math.PI / 2)
      addPart(tGeo, wood, 0, y + 0.022, 0)

      if (ledTreads) {
        const ledX0 = Math.cos(a0) * (rIn + 0.04), ledZ0 = Math.sin(a0) * (rIn + 0.04)
        const ledX1 = Math.cos(a0) * (rOut - 0.04), ledZ1 = Math.sin(a0) * (rOut - 0.04)
        const ledLen = Math.hypot(ledX1 - ledX0, ledZ1 - ledZ0)
        const ledYaw = Math.atan2(-(ledZ1 - ledZ0), ledX1 - ledX0)
        addPart(new THREE.BoxGeometry(ledLen, 0.012, 0.018), ledMat, (ledX0 + ledX1) / 2, y - 0.026, (ledZ0 + ledZ1) / 2, 0, ledYaw, 0)
      }
    }

    // 3. 外侧弧形护栏与扶手（弧形超白玻璃+古铜扶手 / 微水泥实心弧墙 / 极简金属栏杆）
    const railPts = []
    const railSeg = 44
    const rRail = rOut - 0.015
    for (let i = 0; i <= railSeg; i++) {
      const t = i / railSeg
      const a = startAngle + dirSign * sweep * t
      railPts.push(new THREE.Vector3(Math.cos(a) * rRail, t * stairH + 0.95, Math.sin(a) * rRail))
    }
    const railCurve = new THREE.CatmullRomCurve3(railPts)
    if (railStyle === 'solid_plaster') {
      const wallArr = []
      const pushQ = (a, b, c, d) => wallArr.push(...a, ...b, ...c, ...a, ...c, ...d)
      for (let i = 0; i < railSeg; i++) {
        const t0 = i / railSeg, t1 = (i + 1) / railSeg
        const a0 = startAngle + dirSign * sweep * t0, a1 = startAngle + dirSign * sweep * t1
        const yb0 = t0 * stairH - 0.08, yt0 = t0 * stairH + 0.96
        const yb1 = t1 * stairH - 0.08, yt1 = t1 * stairH + 0.96
        const rA = rOut - 0.055, rB = rOut + 0.02
        const i0 = [Math.cos(a0) * rA, yb0, Math.sin(a0) * rA], i1 = [Math.cos(a1) * rA, yb1, Math.sin(a1) * rA]
        const i2 = [Math.cos(a1) * rA, yt1, Math.sin(a1) * rA], i3 = [Math.cos(a0) * rA, yt0, Math.sin(a0) * rA]
        const o0 = [Math.cos(a0) * rB, yb0, Math.sin(a0) * rB], o1 = [Math.cos(a1) * rB, yb1, Math.sin(a1) * rB]
        const o2 = [Math.cos(a1) * rB, yt1, Math.sin(a1) * rB], o3 = [Math.cos(a0) * rB, yt0, Math.sin(a0) * rB]
        pushQ(i0, i1, i2, i3); pushQ(o0, o1, o2, o3); pushQ(i3, i2, o2, o3)
      }
      const wGeo = new THREE.BufferGeometry()
      wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallArr, 3))
      wGeo.computeVertexNormals()
      const wm = new THREE.Mesh(wGeo, plasterMat)
      wm.castShadow = true; wm.receiveShadow = true
      stairGroup.add(wm)
    } else if (railStyle === 'minimal_metal') {
      for (let i = 0; i <= 16; i++) {
        const t = i / 16
        const a = startAngle + dirSign * sweep * t
        addPart(new THREE.CylinderGeometry(0.011, 0.011, 0.95, 8), frameMat, Math.cos(a) * rRail, t * stairH + 0.475, Math.sin(a) * rRail)
      }
      addPart(new THREE.TubeGeometry(railCurve, 44, 0.022, 10, false), frameMat)
    } else {
      // 默认意式轻奢：连续曲面超白玻璃栏板 + 古铜圆管扶手 + 起始球头铜立柱
      const gArr = []
      const pushQ = (a, b, c, d) => gArr.push(...a, ...b, ...c, ...a, ...c, ...d)
      for (let i = 0; i < railSeg; i++) {
        const t0 = i / railSeg, t1 = (i + 1) / railSeg
        const a0 = startAngle + dirSign * sweep * t0, a1 = startAngle + dirSign * sweep * t1
        const p0 = [Math.cos(a0) * rRail, t0 * stairH + 0.02, Math.sin(a0) * rRail]
        const p1 = [Math.cos(a1) * rRail, t1 * stairH + 0.02, Math.sin(a1) * rRail]
        const p2 = [Math.cos(a1) * rRail, t1 * stairH + 0.93, Math.sin(a1) * rRail]
        const p3 = [Math.cos(a0) * rRail, t0 * stairH + 0.93, Math.sin(a0) * rRail]
        pushQ(p0, p1, p2, p3)
      }
      const gGeo = new THREE.BufferGeometry()
      gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gArr, 3))
      gGeo.computeVertexNormals()
      addPart(gGeo, glassMat, 0, 0, 0, 0, 0, 0, true)
      addPart(new THREE.TubeGeometry(railCurve, 44, 0.024, 10, false), bronzeMat)
      // 底部意式古铜柱头（呼应参考图球头护栏柱）
      const pStart = railPts[0]
      addPart(new THREE.CylinderGeometry(0.032, 0.040, 0.96, 16), bronzeMat, pStart.x, 0.48, pStart.z)
      addPart(new THREE.SphereGeometry(0.055, 16, 12), bronzeMat, pStart.x, 1.00, pStart.z)
    }
  }

  if (room.kind === 'stair') {
    // 2F 弧梯与家庭厅廊：居中圆弧电梯 + 平滑弧底旋转楼梯（与 1F 垂直对齐）
    const rect = largestInscribedRect(room)
    const cx = Math.min(rect.x + 1.45, rect.maxX - 1.25) - bounds.x
    const cz = Math.min(rect.z + 1.45, rect.maxZ - 1.25) - bounds.z
    const rOut = Math.min(1.22, (rect.width - 0.35) / 2, (rect.depth - 0.35) / 2)
    buildSculpturalStairElevator(group, cx, cz, Math.min(room.height - 0.06, 2.95), rOut, layoutOpts)
  }

  if (room.kind === 'work' && /梯|stair/i.test(room.name || '')) {
    // 3F 书房休闲厅（含弧梯）：西侧放置与 1F/2F 垂直对齐的平滑弧底旋转楼梯+弧形观光电梯，东墙已由 layout 自动布置书房
    const rect = largestInscribedRect(room)
    if (rect.width >= 3.8) {
      const cx = rect.x + 1.42 - bounds.x
      const cz = rect.z + rect.depth * 0.50 - bounds.z
      const rOut = Math.min(1.22, (rect.depth - 0.36) / 2, 1.28)
      buildSculpturalStairElevator(group, cx, cz, Math.min(room.height - 0.06, 3.0), rOut, layoutOpts)
    }
  }

  if (room.kind === 'open_hall') {
    // 西中雕塑平滑弧底旋转楼梯 + 居中弧形观光电梯（全程距西墙 >= 24cm，与 2F/3F 垂直贯通）
    buildSculpturalStairElevator(group, 1.50, 6.35, Math.min(room.height - 0.06, 3.22), 1.24, layoutOpts)
  }
  if (room.kind === 'open_hall' && !room.customFurnished) {
    // 一层开放式全功能布局（按原平面图比例：西北开放厨房 + 东北六人餐区 + 西中弧形楼梯电梯 + 南侧意式轻奢大客厅）
    // 1. 西北开放厨房（洗菜台 + 瀑布中岛 + 高柜，严格避开 z=2.51 客卫墙体）
    box(stone, -1.75, 0.88, 0.35, 1.9, 0.06, 0.58, 0.01)
    box(wood, -1.75, 0.44, 0.35, 1.86, 0.84, 0.54, 0.01)
    box(stone, -1.25, 0.9, 1.38, 0.82, 0.06, 1.32, 0.015)
    box(wood, -1.25, 0.45, 1.38, 0.78, 0.84, 1.28, 0.01)
    box(brass, -1.25, 0.04, 1.38, 0.74, 0.08, 1.22)
    box(wood, -1.95, 1.12, 1.98, 1.42, 2.22, 0.44, 0.01)
    // 2. 东北餐厅（奢石六人桌 + 马鞍皮餐椅 + 水吧）
    turn(1.25, 2.45, 0, () => {
      for (const x of [-0.84, 0.84]) for (const z of [-0.34, 0.34]) strut(iron, [x, 0, z], [x * 0.976, 0.73, z * 0.94], 0.027, 0.04)
      box(stone, 0, 0.74, 0, 2.0, 0.055, 0.96, 0.02)
      box(brass, 0, 0.70, 0, 1.8, 0.02, 0.80, 0.008)
      for (const s of [-1, 1]) {
        for (const x of [-0.58, 0, 0.58]) chair(x, s * 0.78, s > 0 ? 0 : Math.PI, saddle)
      }
    })
    box(wood, 2.52, 0.52, 1.4, 0.48, 0.95, 1.65, 0.01)
    box(stone, 2.52, 1.01, 1.4, 0.5, 0.04, 1.68, 0.01)
    // 3. 南侧意式轻奢大客厅（贴东墙电视格栅地台 + 西侧羊羔绒模块化沙发 + 双拼圆茶几）
    box(wood, 2.48, 0.32, 9.65, 0.44, 0.28, 2.65, 0.015)
    box(stone, 2.48, 0.48, 9.65, 0.46, 0.035, 2.68, 0.01)
    box(iron, 2.66, 1.38, 9.65, 0.04, 0.86, 1.52, 0.01)
    box(greige, 0.72, 0.01, 9.65, 2.4, 0.018, 3.1)
    round(stone, 1.05, 0.34, 9.45, 0.46, 0.46, 0.045)
    round(iron, 1.05, 0.17, 9.45, 0.22, 0.22, 0.32)
    round(wood, 1.25, 0.27, 10.02, 0.34, 0.34, 0.04)
    round(brass, 1.25, 0.13, 10.02, 0.15, 0.15, 0.24)
    // 面向东墙的主沙发 + 贵妃榻
    box(wood, -0.05, 0.09, 9.65, 0.94, 0.14, 2.68, 0.02)
    box(fleece, -0.02, 0.28, 9.65, 0.92, 0.24, 2.52, 0.06)
    box(fleece, -0.38, 0.56, 9.65, 0.24, 0.44, 2.52, 0.06)
    box(fleece, 0.55, 0.28, 10.52, 0.75, 0.24, 0.84, 0.06)
    for (const dz of [-0.82, -0.25, 0.35, 0.88]) {
      box(dz === -0.82 || dz === 0.88 ? saddle : sand, -0.18, 0.52, 9.65 + dz, 0.18, 0.36, 0.38, 0.08)
    }
  }

  if (room.kind === 'courtyard' || room.kind === 'terrace') {
    // 意式户外休闲圆桌 + 茶座 + 景树
    round(stone, 0, 0.68, 1.25, 0.56, 0.56, 0.05)
    round(iron, 0, 0.34, 1.25, 0.06, 0.22, 0.64)
    for (const [cx, cz, yaw] of [[-0.82, 1.25, Math.PI / 2], [0.82, 1.25, -Math.PI / 2], [0, 0.42, Math.PI]]) {
      chair(cx, cz, yaw, sand)
    }
    plant(-1.25, 0, 0.62, 1.65)
    plant(1.22, 0, 1.75, 1.25)
  }

  kit.finish(layout)
}

/**
 * 将指定房间的默认整体程序化软装拆解为一组可单独拖动、缩放、旋转、删除的独立家具件 (project.items)。
 * 坐标采用房间包围盒局部米制坐标 [lx, 0, lz]，并按房间实际尺寸安全缩放与限位。
 */
export function decomposeDefaultFurniture(room, existingIds = new Set()) {
  if (!room || room.kind === 'empty') return []
  const b = roomBounds(room)
  const rect = room.kind === 'open_hall' ? b : largestInscribedRect(room)
  const offX = rect.x - b.x
  const offZ = rect.z - b.z
  const w = rect.width
  const d = rect.depth
  const span = Math.min(w, d)
  const s = Math.max(0.55, Math.min(1.0, (span - 0.35) / 3.0))
  const used = new Set(existingIds)
  const safeSlug = String(room.id || 'room').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14) || 'room'
  const round2 = v => Number(v.toFixed(2))
  const clampX = (x, halfW = 0.25) => round2(offX + Math.max(Math.min(halfW, w * 0.45), Math.min(w - Math.min(halfW, w * 0.45), x)))
  const clampZ = (z, halfD = 0.25) => round2(offZ + Math.max(Math.min(halfD, d * 0.45), Math.min(d - Math.min(halfD, d * 0.45), z)))

  const make = (key, name, size, lx, lz, yawDeg = 0) => {
    const sw = round2(Math.min(size[0] * s, Math.max(0.35, w - 0.3)))
    const sh = round2(Math.min(size[1], Math.max(0.35, (room.height || 2.8) - 0.15)))
    const sd = round2(Math.min(size[2] * s, Math.max(0.35, d - 0.3)))
    let idx = 1
    let id = `it_${safeSlug}_${key}_${idx}`
    while (used.has(id)) {
      idx++
      id = `it_${safeSlug}_${key}_${idx}`
    }
    used.add(id)
    const rotRad = Number(((yawDeg * Math.PI) / 180).toFixed(4))
    const halfX = (Math.abs(Math.cos(rotRad)) * sw + Math.abs(Math.sin(rotRad)) * sd) * 0.5 + 0.08
    const halfZ = (Math.abs(Math.sin(rotRad)) * sw + Math.abs(Math.cos(rotRad)) * sd) * 0.5 + 0.08
    return {
      id,
      name,
      room: room.id,
      position: [clampX(lx, halfX), 0, clampZ(lz, halfZ)],
      rotation: [0, rotRad, 0],
      scale: [1, 1, 1],
      size: [sw, sh, sd],
      source: 'procedural'
    }
  }

  switch (room.kind) {
    case 'open_hall':
      return [
        make('island', '鱼肚白瀑布中岛台', [0.92, 0.90, 1.80], w * 0.28, d * 0.14, 0),
        make('wardrobe', '厨房烟熏木高柜', [1.60, 2.25, 0.56], w * 0.18, 0.38, 0),
        make('dining', '奢石六人餐桌椅组', [2.10, 0.76, 0.98], w * 0.66, d * 0.48, 90),
        make('cabinet', '东北水吧边柜', [1.65, 0.92, 0.48], w - 0.34, d * 0.16, 90),
        make('tv', '胡桃木悬浮电视柜', [2.45, 0.48, 0.44], 0.34, d * 0.78, 90),
        make('coffee', '鱼肚白双拼圆茶几', [1.15, 0.36, 1.05], w * 0.48, d * 0.78, 0),
        make('sofa', '米白羊羔绒模块化沙发', [2.70, 0.82, 1.00], w * 0.76, d * 0.78, -90),
        make('lamp', '香槟金球形落地灯', [0.36, 1.68, 0.36], w * 0.80, d * 0.62, 0),
        make('plant', '橄榄景树石盆栽', [0.85, 1.78, 0.85], w * 0.84, d * 0.92, 0)
      ]
    case 'lounge':
      return [
        make('sofa', '米白羊羔绒模块化沙发', [2.55, 0.82, 0.98], w * 0.5, d * 0.28, 0),
        make('coffee', '鱼肚白双拼圆茶几', [1.15, 0.36, 1.02], w * 0.5, d * 0.56, 0),
        make('tv', '胡桃木悬浮电视柜', [2.30, 0.48, 0.44], w * 0.5, d - 0.34, 180),
        make('lamp', '香槟金球形落地灯', [0.36, 1.68, 0.36], w * 0.84, d * 0.26, 0),
        make('plant', '橄榄景树石盆栽', [0.82, 1.68, 0.82], w * 0.16, d * 0.28, 0)
      ]
    case 'sleep':
      return [
        make('bed', '意式软包双人床', [2.02, 1.08, 2.12], w * 0.5, d * 0.40, 0),
        make('cabinet', '左侧床头柜', [0.54, 0.52, 0.44], w * 0.5 - 1.32 * s, d * 0.22, 0),
        make('cabinet', '右侧床头柜', [0.54, 0.52, 0.44], w * 0.5 + 1.32 * s, d * 0.22, 0),
        make('wardrobe', '高定胡桃木衣柜', [1.85, 2.35, 0.58], w * 0.5, d - 0.36, 180),
        make('lamp', '香槟金球形落地灯', [0.36, 1.62, 0.36], w * 0.84, d * 0.66, 0)
      ]
    case 'work':
      return [
        make('desk', '意式胡桃木书桌', [1.78, 0.76, 0.78], w * 0.46, d * 0.38, 0),
        make('wardrobe', '高定胡桃木书柜', [1.85, 2.25, 0.42], w * 0.5, 0.30, 0),
        make('sofa', '意式休闲双人沙发', [1.65, 0.80, 0.86], w * 0.62, d * 0.74, 180),
        make('lamp', '香槟金球形落地灯', [0.36, 1.65, 0.36], w * 0.84, d * 0.36, 0)
      ]
    case 'dining':
      return [
        make('dining', '奢石六人餐桌椅组', [2.05, 0.76, 0.96], w * 0.5, d * 0.52, 0),
        make('cabinet', '意式胡桃木餐边柜', [1.55, 0.90, 0.46], w * 0.5, 0.32, 0),
        make('plant', '橄榄景树石盆栽', [0.82, 1.68, 0.82], w * 0.84, d * 0.24, 0)
      ]
    case 'kitchen':
      return [
        make('wardrobe', '厨房烟熏木高柜', [2.25, 2.25, 0.58], w * 0.5, 0.36, 0),
        make('island', '鱼肚白瀑布中岛台', [1.85, 0.90, 0.88], w * 0.5, d * 0.62, 0)
      ]
    case 'bath':
      return [
        make('vanity', '悬空石材浴室台盆', [1.20, 0.84, 0.52], w * 0.36, 0.34, 0),
        make('tub', '椭圆独立浴缸', [1.55, 0.58, 0.78], w * 0.62, d * 0.68, 0)
      ]
    case 'courtyard':
    case 'terrace':
      return [
        make('coffee', '户外大理石休闲圆桌', [1.12, 0.70, 1.12], w * 0.5, d * 0.52, 0),
        make('sofa', '户外休闲双人座', [1.65, 0.78, 0.82], w * 0.5, d * 0.22, 0),
        make('plant', '橄榄景树石盆栽', [0.90, 1.85, 0.90], w * 0.20, d * 0.32, 0)
      ]
    default:
      return [
        make('cabinet', '端景玄关边柜', [1.25, 0.88, 0.44], w * 0.72, d - 0.34, 180),
        make('plant', '橄榄景树石盆栽', [0.78, 1.62, 0.78], w * 0.82, d * 0.24, 0)
      ]
  }
}

// 一键添加的常用家具，供家具面板与 MCP 共用。
export const furniturePresets = [
  ...appliancePresets,
  { key: 'sofa', name: '米白羊羔绒模块化沙发', size: [2.6, 0.82, 1.0] },
  { key: 'coffee', name: '鱼肚白双拼圆茶几', size: [1.15, 0.36, 1.05] },
  { key: 'dining', name: '奢石六人餐桌椅组', size: [2.0, 0.76, 0.96] },
  { key: 'bed', name: '意式软包双人床', size: [2.05, 1.08, 2.15] },
  { key: 'tv', name: '胡桃木悬浮电视柜', size: [2.4, 0.48, 0.45] },
  { key: 'desk', name: '意式胡桃木书桌', size: [1.75, 0.76, 0.78] },
  { key: 'lamp', name: '香槟金球形落地灯', size: [0.36, 1.68, 0.36] },
  { key: 'plant', name: '橄榄景树石盆栽', size: [0.85, 1.78, 0.85] },
  { key: 'wardrobe', name: '高定胡桃木衣柜', size: [2.0, 2.4, 0.6] },
  { key: 'armchair', name: '意式休闲单椅', size: [0.82, 0.80, 0.82] },
  { key: 'side', name: '奢石圆边几', size: [0.45, 0.52, 0.45] },
  { key: 'rug', name: '羊毛地毯', size: [3.0, 0.05, 2.4] },
  { key: 'tvwall', name: '洞石电视背景墙', size: [3.0, 2.7, 0.42] },
  { key: 'theater', name: '影音投影墙', size: [3.2, 2.5, 0.42] },
  { key: 'table', name: '胡桃木餐桌', size: [2.2, 0.76, 1.0] },
  { key: 'chair', name: '米白皮餐椅', size: [0.5, 0.84, 0.54] },
  { key: 'pendant', name: '云石长条吊灯', size: [1.7, 1.5, 0.16] },
  { key: 'sideboard', name: '胡桃木餐边柜', size: [1.8, 0.82, 0.42] },
  { key: 'sink', name: '水槽台面柜', size: [1.6, 0.9, 0.6] },
  { key: 'hob', name: '灶台地柜', size: [2.2, 0.9, 0.6] },
  { key: 'hood', name: '吊柜油烟机', size: [2.2, 0.75, 0.36] },
  { key: 'oven', name: '嵌入式蒸烤箱高柜', size: [0.6, 2.3, 0.6] },
  { key: 'fridge', name: '嵌入式双门冰箱', size: [0.9, 2.2, 0.65] },
  { key: 'island', name: '鱼肚白瀑布中岛台', size: [1.6, 0.9, 0.9] },
  { key: 'stool', name: '高脚吧椅', size: [0.42, 0.92, 0.44] },
  { key: 'bar', name: '意式水吧酒柜', size: [1.6, 2.3, 0.5] },
  { key: 'counter', name: '竖纹吧台', size: [2.2, 1.05, 0.7] },
  { key: 'nightstand', name: '胡桃木床头柜', size: [0.5, 0.5, 0.42] },
  { key: 'bedlamp', name: '床头小吊灯', size: [0.16, 1.6, 0.16] },
  { key: 'bench', name: '软包床尾凳', size: [1.3, 0.44, 0.42] },
  { key: 'dresser', name: '意式梳妆台', size: [1.1, 1.5, 0.45] },
  { key: 'pouf', name: '软包圆凳', size: [0.42, 0.45, 0.42] },
  { key: 'bookcase', name: '通顶书柜', size: [1.7, 2.3, 0.32] },
  { key: 'vanity', name: '悬浮洗手台与镜柜', size: [0.8, 2.0, 0.48] },
  { key: 'toilet', name: '智能马桶', size: [0.38, 0.72, 0.68] },
  { key: 'shower', name: '玻璃淋浴房', size: [0.95, 2.1, 0.9] },
  { key: 'mirror', name: '古铜圆镜', size: [0.9, 0.9, 0.05] },
  { key: 'art', name: '抽象装饰画', size: [1.0, 1.2, 0.05] },
  { key: 'canopy', name: '壁挂玻璃雨棚', size: [2.4, 0.22, 1.2] },
  { key: 'sunroof', name: '阳光房玻璃顶', size: [2.4, 0.35, 1.8] },
  { key: 'laundry', name: '洗烘家政柜', size: [1.9, 2.0, 0.65] },
  { key: 'tea', name: '胡桃木茶桌', size: [2.0, 0.72, 0.85] },
  { key: 'steps', name: '错层踏步', size: [1.5, 1.5, 2.2] },
  { key: 'garden', name: '庭院造景（枫树景石苔藓）', size: [3.0, 3.2, 1.5] }
]
