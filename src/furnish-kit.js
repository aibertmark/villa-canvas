import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

// 默认家具的色板：[颜色, 粗糙度, 金属度]。木色由房间饰面决定，不在此列。
const PALETTE = {
  sand: [0xe6dccd, 0.92, 0], fleece: [0xf4efe6, 0.88, 0], greige: [0xd8cfc2, 0.9, 0], umber: [0x4c453f, 0.82, 0],
  saddle: [0xa86b4c, 0.72, 0], caramel: [0xc49a6c, 0.65, 0], iron: [0x2b2724, 0.38, 0.55],
  brass: [0xc9a86a, 0.26, 0.82], stone: [0xf2ece2, 0.18, 0.05], leaf: [0x4a5e44, 0.86, 0], leafLight: [0x748567, 0.84, 0]
}

const euler = new THREE.Euler()
const quaternionOf = ([x = 0, y = 0, z = 0]) => new THREE.Quaternion().setFromEuler(euler.set(x, y, z, 'YXZ'))

/**
 * 家具搭建台。各方法只登记「哪种材质、哪个形状、放在哪」，finish() 再统一生成网格；
 * 同材质同形状的零件合成一个实例网格，椅腿这类重复件不会增加绘制次数。
 * 长度为米，y 为离地高度，部件坐标指部件中心。
 */
export function createKit(wood) {
  const colors = { wood }
  for (const [name, [color, roughness, metalness]] of Object.entries(PALETTE)) {
    colors[name] = new THREE.MeshStandardMaterial({ color, roughness, metalness })
  }
  const geometries = {}
  const parts = new Map()
  let base = new THREE.Matrix4()

  const geometry = (name, build) => (geometries[name] ??= build())

  function add(material, name, build, position, quaternion, scale) {
    const matrix = new THREE.Matrix4().compose(position, quaternion, scale).premultiply(base)
    const key = material.uuid + name
    if (!parts.has(key)) parts.set(key, { material, shape: geometry(name, build), matrices: [] })
    parts.get(key).matrices.push(matrix)
  }

  /** 在 (x, z) 处转 yaw 弧度搭一组部件，组内用自己的坐标。可以嵌套。 */
  function turn(x, z, yaw, assemble) {
    const outer = base
    base = outer.clone().multiply(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z))
    try { assemble() } finally { base = outer }
  }

  function box(material, x, y, z, width, height, depth, radius = 0, angles = []) {
    const at = new THREE.Vector3(x, y, z)
    const facing = quaternionOf(angles)
    if (radius > 0) {
      // 圆角不能随缩放变形，每种尺寸各建一个形状。
      const smooth = radius >= 0.04 ? 3 : 1
      add(material, `soft:${width},${height},${depth},${radius}`,
        () => new RoundedBoxGeometry(width, height, depth, smooth, radius), at, facing, new THREE.Vector3(1, 1, 1))
    } else {
      add(material, 'cube', () => new THREE.BoxGeometry(1, 1, 1), at, facing, new THREE.Vector3(width, height, depth))
    }
  }

  // 半径 1、高 1 的锥台，按目标尺寸缩放；taper 是顶底半径之比。
  const cone = (taper, sides) => [`cone:${taper.toFixed(4)}:${sides}`, () => new THREE.CylinderGeometry(taper, 1, 1, sides)]

  function round(material, x, y, z, top, bottom, height, ratio = 1) {
    add(material, ...cone(top / bottom, 36), new THREE.Vector3(x, y, z), new THREE.Quaternion(),
      new THREE.Vector3(bottom, height, bottom * ratio))
  }

  /** 两点之间的圆杆。 */
  function strut(material, from, to, radius, endRadius = radius) {
    const start = new THREE.Vector3().fromArray(from)
    const along = new THREE.Vector3().fromArray(to).sub(start)
    const length = along.length()
    const middle = start.addScaledVector(along, 0.5)
    const facing = new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, along.divideScalar(length))
    add(material, ...cone(endRadius / radius, 14), middle, facing, new THREE.Vector3(radius, length, radius))
  }

  /** 绕竖轴旋转成形的器皿，轮廓为 [半径, 高度]，均为占总高的比例。 */
  function lathe(material, name, outline, x, y, z, height) {
    add(material, 'lathe:' + name,
      () => new THREE.LatheGeometry(new THREE.SplineCurve(outline.map(p => new THREE.Vector2(...p))).getPoints(26), 32),
      new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(height, height, height))
  }

  // —— 成件 ——

  /** 方截面直腿椅，靠背是一整块微仰的软包。正面朝 -z。 */
  function chair(x, z, yaw, cover) {
    turn(x, z, yaw, () => {
      for (const [lx, lz] of [[-0.2, -0.18], [0.2, -0.18], [-0.2, 0.19], [0.2, 0.19]]) {
        box(wood, lx, 0.215, lz, 0.034, 0.43, 0.034, 0.006)
      }
      box(wood, 0, 0.405, 0.005, 0.4, 0.04, 0.37)
      box(cover, 0, 0.46, 0, 0.47, 0.075, 0.45, 0.032)
      box(cover, 0, 0.665, 0.215, 0.45, 0.36, 0.055, 0.026, [0.13])
    })
  }

  /** 高盆小树：一根主干，枝条按等差角度盘旋而上，枝端各一团叶。 */
  function plant(x, y, z, size) {
    const potHeight = size * 0.24
    lathe(colors.stone, 'planter', [[0, 0], [0.34, 0], [0.42, 0.12], [0.48, 0.6], [0.47, 1], [0.42, 1], [0.41, 0.9], [0, 0.88]],
      x, y, z, potHeight)
    const crown = y + size * 0.62
    strut(colors.umber, [x, y + potHeight * 0.85, z], [x, crown, z], size * 0.013, size * 0.008)
    const branches = 9
    for (let i = 0; i < branches; i++) {
      const t = i / (branches - 1)
      const angle = t * Math.PI * 4.3
      const reach = size * (0.19 - 0.12 * t)
      const from = y + size * (0.4 + 0.22 * t)
      const tip = [x + Math.sin(angle) * reach, from + size * 0.17, z + Math.cos(angle) * reach]
      strut(colors.umber, [x, from, z], tip, size * 0.006, size * 0.003)
      add(i % 2 ? colors.leafLight : colors.leaf, 'foliage', () => new THREE.IcosahedronGeometry(1, 2),
        new THREE.Vector3(...tip), quaternionOf([0.25, angle, 0]),
        new THREE.Vector3(size * 0.095, size * 0.07, size * 0.11))
    }
  }

  /** 圆肚收口花瓶。 */
  function vessel(x, y, z, height, material = colors.stone) {
    lathe(material, 'vase', [[0, 0], [0.2, 0], [0.33, 0.2], [0.35, 0.42], [0.2, 0.7], [0.11, 0.84], [0.15, 1], [0.12, 0.99], [0.08, 0.84], [0, 0.8]],
      x, y, z, height)
  }

  /** 平放的两本大书加一只小碟。 */
  function books(x, y, z) {
    box(colors.umber, x, y + 0.019, z, 0.31, 0.038, 0.23, 0.004, [0, 0.06])
    box(colors.sand, x + 0.01, y + 0.052, z, 0.25, 0.028, 0.18, 0.004, [0, -0.16])
    round(colors.brass, x + 0.02, y + 0.074, z, 0.055, 0.035, 0.016)
  }

  /** 离地柜：缩进的黑色底座，门板之间留 4 毫米缝，暗拉手。背面贴 z - depth / 2。 */
  function cabinet(x, z, width, height, depth, doors) {
    const plinth = 0.08
    const body = height - plinth
    box(colors.iron, x, plinth / 2, z - 0.02, width - 0.08, plinth, depth - 0.08)
    box(wood, x, plinth + body / 2, z - 0.01, width, body, depth - 0.02)
    const pitch = width / doors
    for (let n = 0; n < doors; n++) {
      const center = x - width / 2 + pitch * (n + 0.5)
      box(wood, center, plinth + body / 2 - 0.012, z + depth / 2 - 0.009, pitch - 0.004, body - 0.028, 0.018)
    }
    box(colors.brass, x, height - 0.012, z + depth / 2 - 0.004, width - 0.01, 0.006, 0.008)
  }

  function finish(target) {
    for (const { material, shape, matrices } of parts.values()) {
      let mesh
      if (matrices.length === 1) {
        mesh = new THREE.Mesh(shape, material)
        mesh.applyMatrix4(matrices[0])
      } else {
        mesh = new THREE.InstancedMesh(shape, material, matrices.length)
        for (const [i, matrix] of matrices.entries()) mesh.setMatrixAt(i, matrix)
      }
      mesh.castShadow = mesh.receiveShadow = true
      target.add(mesh)
    }
  }

  return { colors, turn, box, round, strut, chair, plant, vessel, books, cabinet, finish }
}

// 四种基础房型的整组摆法。x 以房间中线为 0，z 从靠墙一侧向房内增加，占地见 FURNITURE_ENVELOPES。
export const arrangements = {
  // L 形沙发配圆几与落地灯
  lounge({ colors: c, wood, turn, box, round, strut, vessel, books, plant }) {
    box(c.greige, 0, 0.012, 1.42, 3.3, 0.024, 2.1, 0.008)
    box(wood, -0.1, 0.1, 0.56, 2.7, 0.08, 0.88)
    box(c.fleece, -0.1, 0.27, 0.56, 2.76, 0.26, 0.94, 0.06)
    box(c.fleece, -0.1, 0.56, 0.2, 2.76, 0.4, 0.22, 0.08)
    for (const x of [-0.98, -0.1, 0.78]) box(c.sand, x, 0.44, 0.63, 0.86, 0.14, 0.72, 0.05)
    box(wood, -1.04, 0.1, 1.4, 0.82, 0.08, 0.84)
    box(c.fleece, -1.04, 0.27, 1.42, 0.88, 0.26, 0.86, 0.06)
    box(c.sand, -1.04, 0.44, 1.4, 0.84, 0.14, 0.82, 0.05)
    box(c.fleece, 1.36, 0.4, 0.56, 0.2, 0.52, 0.94, 0.07)
    box(c.saddle, 0.98, 0.66, 0.42, 0.44, 0.42, 0.14, 0.06, [-0.24, -0.12])
    box(c.umber, -1.18, 0.66, 0.42, 0.44, 0.42, 0.14, 0.06, [-0.24, 0.18])
    turn(0.36, 1.72, 0, () => {
      round(c.stone, 0, 0.33, 0, 0.44, 0.44, 0.04)
      round(c.umber, 0, 0.155, 0, 0.13, 0.24, 0.31)
      round(wood, 0.52, 0.44, -0.12, 0.27, 0.27, 0.03)
      strut(c.brass, [0.52, 0, -0.12], [0.52, 0.43, -0.12], 0.02)
      round(c.brass, 0.52, 0.01, -0.12, 0.17, 0.17, 0.02)
      books(-0.1, 0.35, 0.06)
      vessel(0.52, 0.455, -0.12, 0.22, c.caramel)
    })
    round(c.iron, 1.72, 0.015, 0.36, 0.16, 0.16, 0.03)
    strut(c.brass, [1.72, 0.03, 0.36], [1.72, 1.5, 0.36], 0.012)
    round(c.fleece, 1.72, 1.6, 0.36, 0.15, 0.2, 0.26)
    plant(-1.76, 0, 0.36, 1.3)
  },

  // 整面床头板，两侧悬挂床头柜
  sleep({ colors: c, wood, box, round, strut, vessel, books }) {
    box(wood, 0, 0.6, 0.03, 3.3, 1.1, 0.05)
    for (const x of [-0.8, -0.267, 0.267, 0.8]) box(c.greige, x, 0.72, 0.09, 0.525, 0.78, 0.09, 0.035)
    box(c.iron, 0, 0.06, 1.2, 1.6, 0.12, 1.8)
    box(wood, 0, 0.2, 1.2, 2.0, 0.16, 2.1, 0.02)
    box(c.stone, 0, 0.38, 1.19, 1.84, 0.22, 2.0, 0.07)
    box(c.fleece, 0, 0.5, 1.5, 1.98, 0.1, 1.42, 0.045)
    box(c.saddle, 0, 0.552, 1.86, 2.0, 0.04, 0.46, 0.018)
    for (const side of [-1, 1]) {
      box(c.stone, side * 0.46, 0.6, 0.34, 0.72, 0.17, 0.42, 0.075, [-0.42])
      box(c.sand, side * 0.42, 0.64, 0.56, 0.5, 0.15, 0.32, 0.065, [-0.62])
      box(wood, side * 1.36, 0.4, 0.25, 0.5, 0.2, 0.4, 0.012)
      box(c.brass, side * 1.36, 0.405, 0.452, 0.46, 0.008, 0.006)
      strut(c.brass, [side * 1.42, 1.12, 0.06], [side * 1.42, 1.12, 0.22], 0.009)
      round(c.fleece, side * 1.42, 1.04, 0.24, 0.05, 0.085, 0.15)
    }
    books(-1.34, 0.5, 0.26)
    vessel(1.3, 0.5, 0.25, 0.2)
  },

  // 靠墙开放书架，写字台居中，人面向房内
  work({ colors: c, wood, turn, box, round, strut, chair, vessel, books, plant }) {
    for (const x of [-1.6, -0.54, 0.54, 1.6]) box(wood, x, 0.69, 0.16, 0.03, 1.38, 0.3)
    for (const y of [0.09, 0.5, 0.92, 1.365]) box(wood, 0, y, 0.16, 3.2, 0.03, 0.3)
    const spines = [c.umber, c.sand, c.saddle, c.fleece, c.caramel, c.greige]
    for (let n = 0; n < 14; n++) {
      const height = 0.2 + ((n * 7) % 5) * 0.022
      box(spines[(n * 5) % 6], (n < 7 ? -1.5 : 0.66) + (n % 7) * 0.052, (n < 7 ? 0.515 : 0.935) + height / 2, 0.16, 0.044, height, 0.2)
    }
    books(0, 0.935, 0.17)
    vessel(1.2, 0.515, 0.17, 0.28, c.caramel)
    turn(0, 1.42, 0, () => {
      box(wood, 0, 0.73, 0, 1.8, 0.04, 0.8, 0.012)
      box(c.saddle, 0, 0.753, -0.04, 0.9, 0.006, 0.5)
      for (const side of [-1, 1]) {
        strut(c.iron, [side * 0.74, 0, -0.32], [side * 0.68, 0.71, -0.26], 0.018)
        strut(c.iron, [side * 0.74, 0, 0.32], [side * 0.68, 0.71, 0.26], 0.018)
        strut(c.iron, [side * 0.71, 0.34, -0.29], [side * 0.71, 0.34, 0.29], 0.011)
      }
      box(c.iron, 0, 0.766, 0.05, 0.32, 0.014, 0.22, 0.005)
      box(c.iron, 0, 0.87, 0.18, 0.32, 0.2, 0.01, 0.004, [0.2])
      round(c.brass, 0.68, 0.76, 0.18, 0.08, 0.08, 0.018)
      strut(c.brass, [0.68, 0.77, 0.18], [0.68, 1.12, 0.18], 0.008)
      round(c.stone, 0.68, 1.14, 0.18, 0.06, 0.12, 0.11)
    })
    chair(0, 0.76, Math.PI, c.saddle)
    plant(1.36, 0, 1.52, 1.2)
  },

  // 圆角长桌、双柱脚，四把椅子，靠墙一组边柜
  dining({ colors: c, wood, turn, box, round, chair, vessel, plant, cabinet }) {
    cabinet(-0.3, 0.23, 1.8, 0.78, 0.42, 4)
    vessel(-0.85, 0.78, 0.23, 0.32, c.caramel)
    round(c.stone, 0.1, 0.8, 0.23, 0.16, 0.08, 0.05)
    turn(0, 1.68, 0, () => {
      box(c.stone, 0, 0.735, 0, 1.96, 0.04, 0.92, 0.018)
      box(wood, 0, 0.7, 0, 1.7, 0.03, 0.66)
      for (const side of [-1, 1]) {
        round(wood, side * 0.56, 0.36, 0, 0.13, 0.17, 0.68)
        round(c.brass, side * 0.56, 0.012, 0, 0.2, 0.2, 0.024)
        chair(side * 0.45, 0.68, 0, c.sand)
        chair(side * 0.45, -0.68, Math.PI, c.saddle)
      }
      round(c.umber, 0.02, 0.785, 0, 0.17, 0.09, 0.06)
    })
    plant(1.36, 0, 0.42, 1.25)
  }
}
