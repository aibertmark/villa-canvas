import * as THREE from 'three'

const { lerp, smoothstep, radToDeg } = THREE.MathUtils

/** 随时间缓动的数值。step() 每帧推进一次，busy 表示还在变化。 */
export function createEased(initial) {
  let plan = null
  const eased = {
    value: initial,
    get busy() { return plan !== null },
    get goal() { return plan ? plan.goal : eased.value },
    jump(value) {
      plan = null
      eased.value = value
    },
    go(goal, milliseconds) {
      plan = goal === eased.value ? null : { origin: eased.value, goal, begin: performance.now(), milliseconds }
    },
    /** 返回 true 表示恰好在这一帧到达终点。 */
    step(now) {
      if (!plan) return false
      const t = smoothstep(now - plan.begin, 0, plan.milliseconds)
      if (t < 1) {
        eased.value = lerp(plan.origin, plan.goal, t)
        return false
      }
      eased.jump(plan.goal)
      return true
    }
  }
  return eased
}

const facing = (yaw, tilt) => new THREE.Quaternion().setFromEuler(new THREE.Euler(-tilt, yaw, 0, 'YXZ'))

/** 俯视取景：按当前朝向，把房屋的投影装进画面所需的半高。 */
function overviewHalfHeight(size, { yaw, tilt, zoom }, aspect) {
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)].map(Math.abs)
  const horizontal = (cos * size.x + sin * size.z) / aspect
  const vertical = (sin * size.x + cos * size.z) * Math.sin(tilt) + Math.min(1.8, size.y) * Math.cos(tilt)
  return 0.59 * Math.max(horizontal, vertical) / zoom
}

/**
 * 俯视用平行投影，室内用透视镜头。两者之间以视角从 0 张开、机位同步拉近来衔接，
 * 焦点处的画面高度按比例过渡，进出房间时不会跳变。
 */
export function createViewCameras({ size, extent }) {
  const flat = new THREE.OrthographicCamera()
  const lens = new THREE.PerspectiveCamera()

  function ready(camera, back, origin) {
    camera.position.set(0, 0, back).applyQuaternion(camera.quaternion).add(origin)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    return camera
  }

  function overview(orbit, target, aspect) {
    const half = overviewHalfHeight(size, orbit, aspect)
    flat.top = half
    flat.bottom = -half
    flat.right = half * aspect
    flat.left = -flat.right
    flat.near = 0.01
    flat.far = 5 * extent
    flat.quaternion.copy(facing(orbit.yaw, orbit.tilt))
    return ready(flat, 2 * extent, target)
  }

  /** progress：0 为俯视，1 为站在室内。reach 是室内视线焦点的距离。 */
  function indoor(orbit, target, aspect, interior, reach, progress) {
    const from = overviewHalfHeight(size, orbit, aspect)
    const to = reach * Math.tan(interior.field / 2)
    const opening = interior.field * progress
    const back = from ** (1 - progress) * to ** progress / Math.tan(opening / 2)

    const gaze = facing(interior.yaw, interior.tilt)
    const focus = new THREE.Vector3(0, 0, -reach).applyQuaternion(gaze)
    focus.x += interior.eyeX
    focus.y += interior.eyeY
    focus.z += interior.eyeZ

    lens.aspect = aspect
    lens.fov = radToDeg(opening)
    lens.near = Math.max(0.06, back - 2 * extent)
    lens.far = back + 3 * extent
    lens.quaternion.copy(facing(orbit.yaw, orbit.tilt)).slerp(gaze, progress)
    return ready(lens, back, target.clone().lerp(focus, smoothstep(progress, 0, 0.88)))
  }

  return { overview, indoor, initial: flat }
}

// 手指或鼠标移动不超过这个像素数算点击。
const TAP_SLOP = 4

/** 记录按在画面上的指针，把移动换算成拖动或双指缩放。 */
export function createGestures() {
  const touches = new Map()
  let multi = false

  function spread() {
    const [first, second] = [...touches.values()]
    return Math.hypot(second.x - first.x, second.y - first.y)
  }

  return {
    get idle() { return touches.size === 0 },
    has: id => touches.has(id),
    press({ pointerId, clientX: x, clientY: y }) {
      touches.set(pointerId, { x, y, path: 0 })
      // 出现过第二根手指后，直到全部抬起都不算点击。
      multi ||= touches.size > 1
    },
    move({ pointerId, clientX, clientY }) {
      const touch = touches.get(pointerId)
      const pinching = touches.size === 2
      const earlier = pinching ? spread() : 0
      const dx = clientX - touch.x
      const dy = clientY - touch.y
      touch.x = clientX
      touch.y = clientY
      touch.path += Math.hypot(dx, dy)
      if (pinching) return earlier > 1 ? { scale: spread() / earlier } : {}
      return touches.size === 1 && (multi || touch.path > TAP_SLOP) ? { dx, dy } : {}
    },
    /** 抬起一个指针，返回这次按下是否为点击。 */
    lift(id) {
      const touch = touches.get(id)
      const tapped = touch !== undefined && !multi && touch.path <= TAP_SLOP
      touches.delete(id)
      if (!touches.size) multi = false
      return tapped
    }
  }
}
