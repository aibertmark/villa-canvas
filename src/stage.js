import * as THREE from 'three'
import { roomBounds, roomElevation } from './geometry.js'

/** 整栋房屋的包围范围。单层时视线中心压低到接近地面，俯视时房间不会偏向画面下方。 */
export function framing(rooms) {
  const low = new THREE.Vector3(Infinity, Infinity, Infinity)
  const high = low.clone().negate()
  for (const room of rooms) {
    const { x, z, maxX, maxZ } = roomBounds(room)
    const ground = roomElevation(room)
    low.min({ x, y: ground, z })
    high.max({ x: maxX, y: ground + room.height, z: maxZ })
  }
  const size = high.clone().sub(low)
  const center = low.clone().addScaledVector(size, 0.5)
  if (size.y <= 4.5) center.y = low.y + 0.58
  return { center, size, minY: low.y, extent: Math.max(2, size.length()) }
}

/** 天光、带阴影的日光、跟随房间的补光，以及只接影子的室外地面。 */
export function createDaylight({ center, extent, minY }) {
  const sky = new THREE.HemisphereLight('#fffcf8', '#c7d2e1')
  const lamp = new THREE.PointLight('#ffdfb8', 0)

  const sun = new THREE.DirectionalLight()
  sun.target.position.copy(center)
  sun.position.set(center.x - 0.56 * extent, center.y + extent, center.z + 0.42 * extent)
  sun.castShadow = true
  const { shadow } = sun
  shadow.mapSize.setScalar(1536)
  shadow.bias = -0.00018
  shadow.normalBias = 0.012
  const reach = 0.63 * extent
  shadow.camera = new THREE.OrthographicCamera(-reach, reach, reach, -reach, 0.1, 3 * extent)

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4 * extent, 4 * extent).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.16 }))
  ground.position.set(center.x, minY - 0.14, center.z)
  ground.receiveShadow = true

  const tones = {}
  for (const [name, hex] of Object.entries({ dayBackdrop: '#eff1f3', nightBackdrop: '#343b48', dusk: '#ffd5a1', noon: '#fff6e5' })) {
    tones[name] = new THREE.Color(hex)
  }
  return { sky, sun, lamp, tones, objects: [ground, sky, sun, sun.target, lamp] }
}

const ROUTE_COLORS = { water: '#2684b5', power: '#c15f35', light: '#aa7513', network: '#26865a' }

/** 日照模拟时让日光来自给定方向，传空值恢复默认的斜射光。阴影贴图随之换成高精度。 */
export function aimSun(sun, { center, extent }, direction) {
  const { shadow } = sun, detail = direction ? 4096 : 1536
  if (shadow.mapSize.x !== detail) {
    shadow.mapSize.setScalar(detail)
    shadow.map?.dispose()
    shadow.map = null
  }
  if (!direction) return sun.position.set(center.x - 0.56 * extent, center.y + extent, center.z + 0.42 * extent)
  // 太阳落下后不再有直射光，方向停在地平线上方，避免从地下照上来。
  return sun.position.set(direction.x, Math.max(0.01, direction.y), direction.z).normalize().multiplyScalar(1.5 * extent).add(center)
}

/** 一条线路：白色描边在下、彩色在上，都不参与深度测试，被家具挡住时仍能看清走向。stops 为末端点位的下标，画成大圆点。 */
export function createRouteLayer({ kind, points }, radius, stops = new Set()) {
  const layer = new THREE.Group()
  const path = points.map(p => new THREE.Vector3().fromArray(p))
  const joint = new THREE.SphereGeometry(1, 18, 12)
  // 管段沿 +z 建模，用 lookAt 对准下一个点。
  const pipe = new THREE.CylinderGeometry(1, 1, 1, 14).rotateX(Math.PI / 2)
  const passes = [
    { color: '#ffffff', thickness: radius * 1.65, order: 100 },
    { color: ROUTE_COLORS[kind], thickness: radius, order: 101 }
  ]
  for (const { color, thickness, order } of passes) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
    const joints = new THREE.InstancedMesh(joint, material, path.length)
    const pipes = new THREE.InstancedMesh(pipe, material, path.length - 1)
    const slot = new THREE.Object3D()
    path.forEach((point, i) => {
      const isEnd = !i || i === path.length - 1 || stops.has(i)
      slot.position.copy(point)
      slot.rotation.set(0, 0, 0)
      slot.scale.setScalar(isEnd ? thickness + 2 * radius : thickness)
      slot.updateMatrix()
      joints.setMatrixAt(i, slot.matrix)
      const following = path[i + 1]
      if (!following) return
      slot.position.lerpVectors(point, following, 0.5)
      slot.scale.set(thickness, thickness, point.distanceTo(following))
      slot.lookAt(following)
      slot.updateMatrix()
      pipes.setMatrixAt(i, slot.matrix)
    })
    joints.renderOrder = pipes.renderOrder = order
    layer.add(pipes, joints)
  }
  return layer
}

/** 房间名标签，悬在画面上，位置由 pinLabel 每帧更新。 */
export function createRoomLabel({ id, name }) {
  const label = Object.assign(document.createElement('button'), { type: 'button', className: 'room-marker', textContent: name })
  label.dataset.room = id
  label.style.position = 'absolute'
  label.style.transform = 'translate(-50%, -50%)'
  return label
}

export function pinLabel(label, anchor, camera, wanted) {
  const spot = wanted ? anchor.clone().project(camera) : null
  const shown = spot !== null && Math.max(Math.abs(spot.x), Math.abs(spot.y)) <= 0.98
  label.hidden = !shown
  label.style.display = shown ? '' : 'none'
  if (!shown) return
  label.style.left = `${50 + spot.x * 50}%`
  label.style.top = `${50 - spot.y * 50}%`
}

/** 释放场景内的形状、材质与贴图。borrowed 中的材质由别处管理，跳过。 */
export function releaseScene(scene, extraMaterials, borrowed) {
  const owned = new Set(extraMaterials)
  const shapes = new Set()
  scene.traverse(({ geometry, material }) => {
    if (geometry) shapes.add(geometry)
    for (const one of Array.isArray(material) ? material : [material]) if (one) owned.add(one)
  })
  const images = new Set()
  for (const material of owned) {
    if (borrowed.has(material)) continue
    for (const slot in material) if (material[slot]?.isTexture) images.add(material[slot])
    material.dispose()
  }
  for (const resource of [...shapes, ...images]) resource.dispose()
}
