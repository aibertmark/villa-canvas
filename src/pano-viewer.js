// 360° viewer for equirectangular renders: drag to look around, wheel or pinch to zoom.
import * as THREE from 'three'

export function openPano(url, title = '360° 全景') {
  const dialog = document.createElement('dialog')
  dialog.className = 'pano-dialog'
  const head = document.createElement('header')
  const name = document.createElement('strong')
  name.textContent = title
  const hint = document.createElement('small')
  hint.textContent = '拖动环视 · 滚轮缩放 · 方向键转动 · Esc 关闭'
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  head.append(name, hint, close)
  const stage = document.createElement('div')
  stage.className = 'pano-stage'
  dialog.append(head, stage)
  document.body.append(dialog)

  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  stage.append(renderer.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100)
  const geometry = new THREE.SphereGeometry(10, 96, 64)
  geometry.scale(-1, 1, 1)
  const material = new THREE.MeshBasicMaterial({ color: 0x222222 })
  scene.add(new THREE.Mesh(geometry, material))

  // Blender puts the camera heading at the centre of the image. On the mirrored sphere the
  // centre (u = 0.5) lies on -X, which is a yaw of 180°.
  let yaw = 180, pitch = 0, fov = 75, frame = 0
  const draw = () => {
    frame = 0
    const phi = THREE.MathUtils.degToRad(90 - pitch), theta = THREE.MathUtils.degToRad(yaw)
    camera.fov = fov
    camera.updateProjectionMatrix()
    camera.lookAt(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
    renderer.render(scene, camera)
  }
  const queue = () => { if (!frame) frame = requestAnimationFrame(draw) }
  const resize = () => {
    const w = stage.clientWidth || 800, h = stage.clientHeight || 500
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    queue()
  }

  new THREE.TextureLoader().load(url, texture => {
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    material.map = texture
    material.color.set(0xffffff)
    material.needsUpdate = true
    queue()
  }, undefined, () => { hint.textContent = '全景图加载失败' })

  const pointers = new Map()
  let pinch = 0
  stage.addEventListener('pointerdown', e => {
    stage.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  })
  stage.addEventListener('pointermove', e => {
    const last = pointers.get(e.pointerId)
    if (!last) return
    if (pointers.size === 2) {
      pointers.set(e.pointerId, [e.clientX, e.clientY])
      const [a, b] = [...pointers.values()]
      const d = Math.hypot(a[0] - b[0], a[1] - b[1])
      if (pinch) fov = THREE.MathUtils.clamp(fov * pinch / d, 30, 100)
      pinch = d
      return queue()
    }
    const k = fov / (stage.clientHeight || 500)
    yaw -= (e.clientX - last[0]) * k
    pitch = THREE.MathUtils.clamp(pitch + (e.clientY - last[1]) * k, -85, 85)
    pointers.set(e.pointerId, [e.clientX, e.clientY])
    queue()
  })
  const release = e => { pointers.delete(e.pointerId); pinch = 0 }
  stage.addEventListener('pointerup', release)
  stage.addEventListener('pointercancel', release)
  stage.addEventListener('wheel', e => {
    e.preventDefault()
    fov = THREE.MathUtils.clamp(fov + e.deltaY * 0.05, 30, 100)
    queue()
  }, { passive: false })
  dialog.addEventListener('keydown', e => {
    const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key]
    if (!step) return
    e.preventDefault()
    yaw += step[0]
    pitch = THREE.MathUtils.clamp(pitch + step[1], -85, 85)
    queue()
  })

  const observer = new ResizeObserver(resize)
  observer.observe(stage)
  close.onclick = () => dialog.close()
  dialog.addEventListener('close', () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    material.map?.dispose()
    material.dispose()
    geometry.dispose()
    renderer.dispose()
    dialog.remove()
  })
  dialog.showModal()
  resize()
  return dialog
}
