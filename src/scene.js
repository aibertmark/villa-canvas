import {hingeAtEnd, opensOut} from './geometry.js'
import {applianceModel,builtInMotion,builtInEffects,movers} from './appliances.js'
import { immerse } from './immersive.js'
import { archParts, bend, facadeDefaults } from './facade.js'
import { hiddenGap, navigation, slidingDoor } from './walk.js'
export { archParts }

/** 一段墙体：高度为 1 的盒体，由网格缩放到实际高度，剖切时只改缩放。quad 见 facade.js。 */
function segment(u0, u1, y0, y1, thickness, quad) {
  const geo = new THREE.BoxGeometry(u1 - u0, 1, thickness)
  if (quad) {
    bend(geo.attributes.position.array, [u0, u1, y0, y1, quad])
    geo.computeVertexNormals()
  }
  return geo
}
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import {fits,cameraSet} from './design.js'
import {facadeSignature,walkSignature} from './geometry.js'
import {facadeLight} from './facade-light.js'
import {visualModel,cabinetView} from './visual.js'
import {cabinetReview} from './review.js'
import {modelMaterials} from './models.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {ambientPass,roomLighting,washMesh} from './lighting.js'
import {photoManifest,photoStudy,photoWalk,roomBalance} from './photo-walk.js'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { furnish } from './furnish.js'
import { largestInscribedRect, openingSill, pointInPolygon, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { FINISH_SURFACES } from './rules.js'
import { aimSun, createDaylight, createRoomLabel, createRouteLayer, framing, pinLabel, releaseScene } from './stage.js'
import { createSurfaces } from './surfaces.js'
import { createEased, createGestures, createViewCameras } from './view.js'

const { clamp, lerp, smoothstep } = THREE.MathUtils
const plain = (color, look = {}) => new THREE.MeshStandardMaterial({ roughness: 0.87, ...look, color })

// Folded blades with random azimuths in ellipsoidal clusters. Merge them
// with the other parts of the plant instead of issuing one draw per leaf.
function canopy(w,h,d) {
  const points=[],uv=[]
  let seed=1771
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
  const count=Math.min(1600,Math.max(40,Math.ceil((w*h+h*d+d*w)*620)))
  for(let i=0;i<count;i++) {
    const a=random()*Math.PI*2,r=.48*Math.cbrt(random()),v=random()*2-1
    const f=r*Math.sqrt(1-v*v)
    const c=new THREE.Vector3(w*f*Math.cos(a),h*r*v,d*f*Math.sin(a))
    const t=random()*Math.PI*2,l=Math.min(.086,Math.max(.025,w*.22))*(.5+.6*random())
    const u=new THREE.Vector3(Math.cos(t),random()-.55,Math.sin(t)).multiplyScalar(l)
    const b=new THREE.Vector3(-Math.sin(t),.3,Math.cos(t)).multiplyScalar(l*.38)
    const vertices=[c.clone().sub(u),c.clone().add(b),c.clone().add(u),c.clone().sub(b),c.clone().setY(c.y+l*.19)]
    for(const j of [0,1,4,1,2,4,2,3,4,3,0,4]) {
      points.push(...vertices[j].toArray())
      uv.push(j/4,v*.5+.5)
    }
  }
  const g=new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  g.computeVertexNormals()
  return g
}

function buildProceduralItem(item, palette, wood, style) {
  const [sw, sh, sd] = item.size || [0.9, 0.8, 0.9]
  const label = `${item.name || item.id || ''}`.toLowerCase()
  const grp = new THREE.Group()
  const matBoucle = new THREE.MeshStandardMaterial({ color: 0xf2ede4, roughness: 0.88 })
  const matTaupe = new THREE.MeshStandardMaterial({ color: 0xcfc4b5, roughness: 0.86 })
  const matTerracotta = new THREE.MeshStandardMaterial({ color: 0xb06a4a, roughness: 0.84 })
  const matMarble = new THREE.MeshStandardMaterial({ color: 0xf1ece3, roughness: 0.22, metalness: 0.06 })
  const matBrass = new THREE.MeshStandardMaterial({ color: 0xc9a86a, roughness: 0.25, metalness: 0.85 })
  const matOlive = new THREE.MeshStandardMaterial({ color: 0x4e6446, roughness: 0.78 })
  const matGlow = new THREE.MeshStandardMaterial({ color: 0xfff0d4, emissive: 0xffd296, emissiveIntensity: 0.9, roughness: 0.3 })

  if(style) {
    matBoucle.color.set(style.fabric)
    matTerracotta.color.set(style.accent)
    matBrass.color.set(style.trim)
    matTaupe.color.set(style.fabric).multiplyScalar(.75)
  }
  if(item._parts?.length) {
    const groups=new Map()
    const front=wood.clone()
    const depth=item.size[2]*(item.scale?.[2]||1)
    for(const part of item._parts) {
      if(!groups.has(part.move)) {
        const pivot=new THREE.Group()
        if(['left','right'].includes(part.move)) pivot.position.set(part.pivot,0,depth/2)
        grp.add(pivot)
        groups.set(part.move,pivot)
      }
      const pivot=groups.get(part.move)
      const mesh=new THREE.Mesh(new THREE.BoxGeometry(...part.size),part.hardware?matBrass:part.move==='fixed'?wood:front)
      mesh.name=part.name
      mesh.position.fromArray(part.center).sub(pivot.position)
      pivot.add(mesh)
    }
    grp.userData.cabinet={groups,front,wood,progress:0,target:0}
    return grp
  }
  if (item._model) {
    // One mesh per material keeps a fully furnished house light.
    const groups = new Map(),moving=[]
    for (const part of item._model) {
      const [w, h, d] = part.size
      const leaves=part.shape==='sphere' && ['foliage','maple'].includes(part.material)
      const geo = leaves ? canopy(w,h,d) : part.shape === 'box' ? (part.round > .004 ? new RoundedBoxGeometry(w, h, d, ['fabric','linen','taupe'].includes(part.material)?5:2, part.round) : new THREE.BoxGeometry(w, h, d))
        : part.shape === 'sphere' ? new THREE.SphereGeometry(.5, 20, 14) : new THREE.CylinderGeometry(.5, .5, 1, 28)
      if (!leaves && part.shape === 'sphere') geo.scale(w, h, d)
      if (part.shape === 'cylinder') {
        if (part.axis === 'x') geo.rotateZ(Math.PI / 2)
        if (part.axis === 'z') geo.rotateX(Math.PI / 2)
        geo.scale(w, h, d)
      }
      const motion=builtInMotion(item,part)
      if(motion) {
        const pivot=new THREE.Group()
        pivot.position.fromArray(motion.pivot)
        const [color,roughness,metalness]=modelMaterials[part.material]||modelMaterials.dark
        const mat=part.material==='wood'?wood:new THREE.MeshStandardMaterial({color,roughness,metalness})
        const mesh=new THREE.Mesh(geo,mat)
        mesh.userData.finish=part.material
        mesh.position.fromArray(part.center).sub(pivot.position)
        pivot.add(mesh);grp.add(pivot)
        moving.push({...motion,pivot})
        continue
      }
      // Crown the upholstery and soften the seam without changing the item footprint.
      if (part.shape==='box' && part.round>.02 && ['fabric','linen','taupe'].includes(part.material)) {
        const pos=geo.attributes.position
        for(let i=0;i<pos.count;i++) {
          const x=pos.getX(i)*2/w,y=pos.getY(i)*2/h,z=pos.getZ(i)*2/d
          const loft=Math.min(.024,h*.1)*(1-x*x)*(1-z*z)
          pos.setY(i,pos.getY(i)+Math.max(0,y)*loft)
          pos.setZ(i,pos.getZ(i)+Math.max(0,z)*Math.min(.018,d*.08)*(1-x*x)*(1-y*y))
        }
        geo.computeVertexNormals()
      }
      geo.translate(...part.center)
      if (!groups.has(part.material)) groups.set(part.material, [])
      groups.get(part.material).push(geo.index ? geo.toNonIndexed() : geo)
    }
    for (const [key, list] of groups) {
      const [color, roughness, metalness] = modelMaterials[key] || modelMaterials.dark
      const mat = key === 'wood' ? wood : new THREE.MeshStandardMaterial({ color, roughness, metalness,
        ...(key === 'glow' ? { emissive: 0xffd9a0, emissiveIntensity: 1 } : {}), ...(key === 'glass' ? { transparent: true, opacity: .24, depthWrite: false } : {}) })
      if (key==='foliage'||key==='maple') mat.side=THREE.DoubleSide
      if (style && key === 'fabric') mat.color.set(style.fabric)
      if (style && key === 'accent') mat.color.set(style.accent)
      if (style && key === 'metal') mat.color.set(style.trim)
      const mesh = new THREE.Mesh(mergeGeometries(list), mat)
      mesh.userData.finish=key
      mesh.userData.isGlass = key === 'glass'
      grp.add(mesh)
    }
    builtInEffects(grp,item,moving)
    return grp
  }
  const box = (mat, w, h, d, x = 0, y = h / 2, z = 0) => {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(w*.18, h*.2, d*.2, mat === matBoucle ? (style?.radius??.055) : .012)), mat)
    m.position.set(x, y, z)
    grp.add(m)
  }
  const cyl = (mat, r, h, x = 0, y = h / 2, z = 0) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 24), mat)
    m.position.set(x, y, z)
    grp.add(m)
  }
  const sph = (mat, r, x, y, z, sx = 1, sy = 1, sz = 1) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), mat)
    m.position.set(x, y, z)
    m.scale.set(sx, sy, sz)
    grp.add(m)
  }

  if (/nightstand|床头柜/.test(label)) {
    box(wood, sw, sh - 0.14, sd, 0, (sh - 0.14) / 2 + 0.10, 0)
    box(matMarble, sw * 1.02, 0.035, sd * 1.02, 0, sh - 0.02, 0)
    box(matBrass, 0.08, 0.018, 0.02, 0, sh * 0.62, sd / 2 + 0.012)
  } else if (/sofa|沙发/.test(label)) {
    box(wood, sw, 0.12, sd * 0.94, 0, 0.06, 0)
    const seats = style?.seats || Math.max(1, Math.round(sw / .85))
    const span = (sw - .28) / seats
    for (let i=0; i<seats; i++) {
      const x=(i-(seats-1)/2)*span
      box(matBoucle, span-.01, .26, sd*.88, x,.25,.02)
      box(matBoucle, span-.01, .44, sd*.24, x,.56,-sd*.34)
    }
    box(matBoucle, 0.16, 0.44, sd * 0.92, -sw / 2 + 0.08, 0.34, 0)
    box(matBoucle, 0.16, 0.44, sd * 0.92, sw / 2 - 0.08, 0.34, 0)
    box(matTerracotta, 0.34, 0.32, 0.14, -sw * 0.28, 0.52, -sd * 0.16)
    box(matTaupe, 0.34, 0.32, 0.14, sw * 0.28, 0.52, -sd * 0.16)
  } else if (/bed|床/.test(label)) {
    box(matTaupe, sw, 0.28, sd, 0, 0.14, 0)
    box(matTaupe, sw * 1.04, sh, 0.14, 0, sh / 2, -sd / 2 + 0.07)
    box(matBoucle, sw * 0.92, 0.24, sd * 0.92, 0, 0.40, 0.02)
    box(matTerracotta, sw * 0.94, 0.05, sd * 0.32, 0, 0.54, sd * 0.28)
    box(matBoucle, sw * 0.36, 0.14, 0.36, -sw * 0.22, 0.58, -sd * 0.28)
    box(matBoucle, sw * 0.36, 0.14, 0.36, sw * 0.22, 0.58, -sd * 0.28)
  } else if (/coffee|茶几/.test(label)) {
    const r1 = Math.min(sw, sd) * 0.42
    cyl(matMarble, r1, 0.045, -r1 * 0.28, sh - 0.02, 0)
    cyl(palette.frame, r1 * 0.45, sh - 0.04, -r1 * 0.28, (sh - 0.04) / 2, 0)
    cyl(wood, r1 * 0.72, 0.04, r1 * 0.55, sh * 0.76, r1 * 0.28)
    cyl(matBrass, r1 * 0.34, sh * 0.74, r1 * 0.55, sh * 0.37, r1 * 0.28)
  } else if (/dining|餐桌/.test(label)) {
    box(matMarble, sw, 0.05, sd, 0, sh - 0.025, 0)
    box(palette.frame, 0.1, sh - 0.05, sd * 0.56, -sw * 0.3, (sh - 0.05) / 2, 0)
    box(palette.frame, 0.1, sh - 0.05, sd * 0.56, sw * 0.3, (sh - 0.05) / 2, 0)
    for (const sx of [-sw * 0.3, 0, sw * 0.3]) {
      for (const sz of [-sd * 0.68, sd * 0.68]) {
        box(matTerracotta, 0.42, 0.07, 0.40, sx, 0.44, sz)
        box(matTerracotta, 0.40, 0.36, 0.07, sx, 0.65, sz * 1.24)
        cyl(palette.frame, 0.025, 0.42, sx, 0.21, sz)
      }
    }
  } else if (/lamp|灯/.test(label)) {
    cyl(matMarble, Math.min(sw, sd) * 0.45, 0.035, 0, 0.018, 0)
    cyl(matBrass, 0.014, sh - 0.22, 0, (sh - 0.22) / 2 + 0.03, 0)
    sph(matGlow, 0.13, 0, sh - 0.11, 0)
  } else if (/plant|tree|橄榄|绿植|盆栽/.test(label)) {
    const r = Math.min(sw, sd) * 0.32
    cyl(matTaupe, r, 0.42, 0, 0.21, 0)
    cyl(wood, 0.045, sh * 0.65, 0, sh * 0.35 + 0.15, 0)
    sph(matOlive, r * 1.45, 0, sh * 0.78, 0, 1.1, 0.9, 1.05)
    sph(matOlive, r * 1.05, r * 0.6, sh * 0.68, -r * 0.3, 1.0, 0.85, 1.0)
    sph(matOlive, r * 1.0, -r * 0.5, sh * 0.86, r * 0.3, 1.0, 0.85, 1.0)
  } else if (/island|中岛|岛台/.test(label)) {
    box(wood, sw * 0.96, sh - 0.13, sd * 0.96, 0, (sh - 0.13) / 2 + 0.08, 0)
    box(matMarble, sw, 0.055, sd, 0, sh - 0.028, 0)
    box(matBrass, sw * 0.90, 0.08, sd * 0.90, 0, 0.04, 0)
  } else if (/vanity|台盆|洗手/.test(label)) {
    box(wood, sw * 0.95, sh * 0.36, sd * 0.92, 0, sh * 0.66, 0)
    box(matMarble, sw, 0.08, sd, 0, sh * 0.90, 0)
    cyl(matBrass, Math.min(sw, 0.72) * 0.36, 0.025, 0, sh + 0.56, -sd * 0.44)
  } else if (/tub|浴缸/.test(label)) {
    const r = Math.min(sw, sd) * 0.48
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.86, sh, 28), matMarble)
    m.position.set(0, sh / 2, 0)
    m.scale.set(sw / (2 * r), 1, sd / (2 * r))
    grp.add(m)
    cyl(matBrass, 0.02, sh + 0.28, sw * 0.44, (sh + 0.28) / 2, -sd * 0.25)
  } else if (/wardrobe|衣柜|高柜|书柜/.test(label) || (/cabinet|柜/.test(label) && sh > 1.2)) {
    box(wood, sw, sh, sd, 0, sh / 2, 0)
    box(matBrass, 0.025, sh * 0.45, 0.02, -0.05, sh * 0.5, sd / 2 + 0.01)
    box(matBrass, 0.025, sh * 0.45, 0.02, 0.05, sh * 0.5, sd / 2 + 0.01)
  } else if (!/tv|电视/.test(label) && /nightstand|cabinet|边柜|床头柜|水吧|柜/.test(label)) {
    box(wood, sw, sh - 0.14, sd, 0, (sh - 0.14) / 2 + 0.10, 0)
    box(matMarble, sw * 1.02, 0.035, sd * 1.02, 0, sh - 0.02, 0)
    box(matBrass, 0.08, 0.018, 0.02, 0, sh * 0.62, sd / 2 + 0.012)
  } else if (/tv|电视/.test(label)) {
    box(wood, sw, sh * 0.62, sd, 0, sh * 0.42, 0)
    box(matMarble, sw * 1.01, 0.035, sd * 1.02, 0, sh * 0.75, 0)
    box(palette.frame, sw * 0.65, 0.82, 0.04, 0, sh + 0.65, -sd * 0.25)
  } else if (/desk|书桌/.test(label)) {
    box(wood, sw, 0.055, sd, 0, sh - 0.028, 0)
    box(palette.frame, 0.06, sh - 0.05, sd * 0.85, -sw * 0.42, (sh - 0.05) / 2, 0)
    box(palette.frame, 0.06, sh - 0.05, sd * 0.85, sw * 0.42, (sh - 0.05) / 2, 0)
  } else {
    box(wood, sw, sh, sd, 0, sh / 2, 0)
  }
  return grp
}

// 门扇：普通门为木门扇加双面拉手；推拉或 1.55 m 以上的宽门为两扇错位玻璃推拉门。
// 返回墙段坐标 u、高度 y、厚度及相对墙中线的偏移，由调用方按各自墙体放置。
// 铁艺对开门：每扇两侧立梃、上中下横档，中间竖向栅条。
function ironLeaves(mat, u0, u1, y0, y1) {
  const out = [], mid = (u0 + u1) / 2, bar = (a, b, c, d, th = .03) => out.push({ mat, u0: a, u1: b, y0: c, y1: d, th, off: 0 })
  for (const [a, b] of [[u0, mid - .005], [mid + .005, u1]]) {
    bar(a, a + .045, y0, y1); bar(b - .045, b, y0, y1)
    for (const y of [y0 + .06, (y0 + y1) / 2, y1 - .05]) bar(a + .045, b - .045, y - .025, y + .025)
    const n = Math.max(2, Math.round((b - a) / .12))
    for (let i = 1; i < n; i++) { const x = a + (b - a) * i / n; bar(x - .009, x + .009, y0 + .06, y1 - .05, .02) }
  }
  return out
}
// 3D 总览中平开门画成打开 90° 贴墙，便于看清房间连通与门扇是否碰家具；推拉、玻璃与铁艺门保持关闭。
// 门扇按关闭状态生成后绕铰链旋转：内开转向本房间，外开转向另一侧，right 铰链在终点。
function openLeaves(o, leaves, u0, u1) {
  if (o.leaf === 'iron' || slidingDoor(o)) return leaves
  const s = opensOut(o) ? -1 : 1, right = hingeAtEnd(o), uh = right ? u1 : u0, q = right ? -1 : 1
  const r = (u1 - u0) / 2
  return leaves.flatMap(l => {
    const d1 = Math.abs(l.u0 - uh), d2 = Math.abs(l.u1 - uh), lo = Math.min(d1, d2), hi = Math.max(d1, d2), uc = uh + q * (l.th / 2 + .01)
    const open = (a, b, top = l.y1) => ({ ...l, u0: uc - l.th / 2, u1: uc + l.th / 2, th: Math.max(.005, b - a), off: s * (a + b) / 2, y1: top })
    // 拱形门扇开启后侧面仍为拱形：按到铰链的距离切竖条，每条高度取圆弧。
    if (o.top !== 'arch' || hi - lo < .5) return [open(lo, hi)]
    const n = 14, spring = l.y1 - r
    return Array.from({ length: n }, (_, i) => {
      const a = lo + (hi - lo) * i / n, b = lo + (hi - lo) * (i + 1) / n, x = (a + b) / 2 - r
      return open(a, b, Math.min(l.y1, spring + Math.sqrt(Math.max(0, r * r - x * x))))
    })
  })
}
function doorLeaves(palette, o, u0, u1, y0, y1) {
  if (u1 - u0 < .2 || y1 - y0 < .5) return []
  if (o.leaf === 'iron') return ironLeaves(palette.frame, u0, u1, y0, y1)
  if (o.leaf !== 'wood' && (o.leaf === 'glass' || o.swing === 'none' || o.width >= 1.55)) {
    const mid = (u0 + u1) / 2, stile = .03
    return [[u0, mid + .03, -.016], [mid - .03, u1, .016]].flatMap(([a, b, off]) => [
      { mat: palette.glass, u0: a + stile, u1: b - stile, y0: y0 + stile, y1: y1 - stile, th: .012, off, glass: true },
      { mat: palette.frame, u0: a, u1: a + stile, y0, y1, th: .03, off },
      { mat: palette.frame, u0: b - stile, u1: b, y0, y1, th: .03, off },
      { mat: palette.frame, u0: a + stile, u1: b - stile, y0, y1: y0 + stile, th: .03, off },
      { mat: palette.frame, u0: a + stile, u1: b - stile, y0: y1 - stile, y1, th: .03, off }
    ])
  }
  // 铰链在起点（in/out/left）时拉手靠终点，right 反之。
  const at = hingeAtEnd(o) ? u0 + .09 : u1 - .09
  return [
    { mat: palette.door, u0, u1, y0: y0 + .008, y1, th: .04, off: 0 },
    { mat: palette.handle, u0: at - .07, u1: at + .07, y0: .98, y1: 1.015, th: .12, off: 0 }
  ]
}

function buildRoom(data, surfaces, palette, roomItems, loadModel, onDynamicMesh, redraw, itemHolders, layoutOpts = {}) {
  const contour = roomContour(data)
  const bounds = roomBounds(data)
  const centroid = roomCentroid(data)
  const elev = roomElevation(data)
  const level = roomLevel(data)
  const isOutdoor = data.kind === 'courtyard' || data.kind === 'terrace'
  const isTerrace = data.kind === 'terrace'
  const { width: w, depth: d } = bounds
  const h = data.height
  const root = new THREE.Group()
  root.position.set(bounds.x, elev, bounds.z)
  const materials = {}
  for (const use of FINISH_SURFACES) materials[use] = surfaces.create(use)

  const localPts = contour.map(([px, pz]) => [px - bounds.x, pz - bounds.z])
  const floorShape = new THREE.Shape()
  localPts.forEach(([lx, lz], i) => {
    if (i === 0) floorShape.moveTo(lx, -lz)
    else floorShape.lineTo(lx, -lz)
  })
  floorShape.closePath()
  for (const v of data.voids||[]) {
    const {x,z,width,depth}=v
    floorShape.holes.push(new THREE.Path([[x,z],[x+width,z],[x+width,z+depth],[x,z+depth]].map(([u,y])=>new THREE.Vector2(u,-y))))
  }

  const ceilShape = new THREE.Shape()
  localPts.forEach(([lx, lz], i) => {
    if (i === 0) ceilShape.moveTo(lx, lz)
    else ceilShape.lineTo(lx, lz)
  })
  ceilShape.closePath()
  for (const { x, z, width, depth } of data._ceilingHoles || []) {
    const u = x - bounds.x, v = z - bounds.z
    ceilShape.holes.push(new THREE.Path([[u, v], [u + width, v], [u + width, v + depth], [u, v + depth]].map(p => new THREE.Vector2(...p))))
  }

  const slabGeo = new THREE.ExtrudeGeometry(floorShape, { depth: 0.13, bevelEnabled: false })
  const slab = new THREE.Mesh(slabGeo, palette.edge)
  slab.rotation.x = -Math.PI / 2
  slab.position.y = -0.135
  root.add(slab)

  const floorGeo = new THREE.ShapeGeometry(floorShape)
  const pos = floorGeo.attributes.position
  const uv = floorGeo.attributes.uv
  // 地面 UV 按全屋米制网格统一映射，相邻房间接缝纹理连续。
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (bounds.x + pos.getX(i)) / 2, (bounds.z - pos.getY(i)) / 2)
  }
  const floor = new THREE.Mesh(floorGeo, materials.floor)
  floor.rotation.x = -Math.PI / 2
  floor.userData.rcFloorRoomId = data.id
  root.add(floor)

  const ceiling = new THREE.Mesh(new THREE.ShapeGeometry(ceilShape), palette.trim)
  ceiling.rotation.x = Math.PI / 2
  ceiling.position.y = h
  ceiling.visible = false
  if (!isOutdoor) root.add(ceiling)
  const ceilingKit = new THREE.Group()
  ceilingKit.visible = false
  for (const { material, positions } of data._ceiling || []) {
    if (material === 'wash') continue
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.translate(-bounds.x, -elev, -bounds.z)
    geo.computeVertexNormals()
    const mat = material === 'led' ? new THREE.MeshBasicMaterial({ color: 0xffe2b4, side: THREE.DoubleSide }) : palette.trim.clone()
    mat.side = THREE.DoubleSide
    ceilingKit.add(new THREE.Mesh(geo, mat))
  }
  root.add(ceilingKit)

  const wallsGroup = new THREE.Group()
  root.add(wallsGroup)
  const sectionParts = []
  const t = layoutOpts.wallThicknessMm / 2000
  const openingsByWall = new Map()
  for (const o of data.openings || []) {
    if (!openingsByWall.has(o.wall)) openingsByWall.set(o.wall, [])
    openingsByWall.get(o.wall).push(o)
  }
  for (const list of openingsByWall.values()) list.sort((a, b) => a.offset - b.offset)

  const walls = roomWalls(data)
  const openWallSet = new Set(Array.isArray(data.openWalls) ? data.openWalls : [])
  const wallMaterials = new Map()
  for (const wall of walls) {
    // 用户指定去掉的开放边界：完全不生成墙体与踢脚线（仅保留连续地板）
    if (openWallSet.has(wall.index)) continue
    const wfId = data.wallFinishes?.[String(wall.index)]
    let wMat = materials.wall
    if (wfId) {
      wMat = surfaces.create('wall')
      surfaces.select(wMat, wfId, false)
      wallMaterials.set(String(wall.index), { mat: wMat, id: wfId })
    }
    const [ux, uz] = wall.dir
    const [nx, nz] = wall.inward
    const theta = Math.atan2(uz, ux)
    const front = nz < -0.5

    function wallBox(mat, u0, u1, y0, y1, thickness, offsetFromOuter, sectional = true, isGlass = false, quad) {
      const segW = u1 - u0
      const segH = y1 - y0
      if (segW <= 1e-4 || segH <= 1e-4) return null
      const um = (u0 + u1) / 2
      const cx = (wall.a[0] - bounds.x) + ux * um + nx * offsetFromOuter
      const cz = (wall.a[1] - bounds.z) + uz * um + nz * offsetFromOuter
      const mesh = new THREE.Mesh(segment(u0, u1, y0, y1, thickness, quad), mat)
      mesh.position.set(cx, y0 + segH / 2, cz)
      mesh.rotation.y = -theta
      mesh.scale.y = segH
      if (mat === wMat) {
        const uv = mesh.geometry.attributes.uv
        for (let i=0;i<uv.count;i++) uv.setXY(i, (u0+uv.getX(i)*segW)/2, (y0+uv.getY(i)*segH)/2)
      }
      mesh.userData.isGlass = isGlass
      wallsGroup.add(mesh)
      if (sectional) sectionParts.push({ mesh, y0, y1, front })
      return mesh
    }

    function baseboard(u0, u1) {
      if (!isOutdoor) wallBox(palette.trim, u0, u1, 0, 0.076, 0.012, t + 0.006, false)
    }

    const wallOpenings = openingsByWall.get(wall.index) || []
    if (isTerrace && wallOpenings.length === 0 && palette.facade?.rail === 'iron') {
      // 露台铁艺栏杆：底座、竖向栅条与扶手。
      const railH = Math.min(h, 1.1)
      wallBox(palette.frame, 0, wall.length, 0, 0.06, t, t / 2, false)
      for (let u = 0.06; u < wall.length - 0.03; u += 0.12) wallBox(palette.frame, u - 0.01, u + 0.01, 0.06, railH - 0.04, 0.02, t / 2, false)
      wallBox(palette.frame, 0, wall.length, railH - 0.04, railH, 0.05, t / 2, false)
      continue
    }
    if (isTerrace && wallOpenings.length === 0) {
      // 露天露台：1.15m 极窄黑金框钢化玻璃护栏
      const railH = Math.min(h, 1.15)
      wallBox(palette.frame, 0, wall.length, 0, 0.06, t, t / 2, false)
      wallBox(palette.glass, 0, wall.length, 0.06, railH - 0.04, 0.018, t / 2, false, true)
      wallBox(palette.frame, 0, wall.length, railH - 0.04, railH, t * 1.1, t / 2, false)
      continue
    }
    let cursor = 0
    for (const o of wallOpenings) {
      if (o.offset > cursor + 1e-4) {
        wallBox(wMat, cursor, o.offset, 0, h, t, t / 2)
        baseboard(cursor, o.offset)
      }
      const sill = openingSill(o)
      const top = Math.min(h, sill + o.height)
      const end = Math.min(wall.length, o.offset + o.width)
      if (sill > 1e-4) {
        wallBox(wMat, o.offset, end, 0, sill, t, t / 2)
        baseboard(o.offset, end)
      }
      if (top < h - 1e-4) {
        wallBox(wMat, o.offset, end, top, h, t, t / 2)
      }
      const frameThick = t * 1.12
      const bar = Math.min(0.036, (end - o.offset) * 0.12, (top - sill) * 0.12)
      // 门窗框相对洞口边缘内缩 2mm，彻底消除框体与相邻墙体/隔墙端面共面导致的深度闪烁（Z-fighting）
      const ins = Math.min(0.002, (end - o.offset) * 0.01)
      const f0 = o.offset + ins, f1 = end - ins
      const fy0 = sill + (sill > 1e-4 ? 0.0015 : 0), fy1 = top - 0.0015
      const arch = o.top === 'arch' && o.kind !== 'archway' ? archParts(f0, f1, fy1, bar) : null
      if (arch) {
        for (const [a, b, y0, y1, quad] of arch.fill) wallBox(wMat, a, b, y0, y1, t, t / 2, true, false, quad)
        for (const [a, b, y0, y1, quad] of arch.frame) wallBox(palette.frame, a, b, y0, y1, frameThick, t / 2, true, false, quad)
      }
      const side = arch ? arch.spring : fy1 - bar
      if (o.kind === 'window') {
        wallBox(palette.frame, f0, f1, fy0, fy0 + bar, frameThick, t / 2)
        if (!arch) wallBox(palette.frame, f0, f1, fy1 - bar, fy1, frameThick, t / 2)
        wallBox(palette.frame, f0, f0 + bar, fy0 + bar, side, frameThick, t / 2)
        wallBox(palette.frame, f1 - bar, f1, fy0 + bar, side, frameThick, t / 2)
        const glassPane=wallBox(o.glass === 'frosted' ? palette.frosted : palette.glass, f0 + bar, f1 - bar, fy0 + bar, fy1 - bar, 0.012, t / 2, true, true)
        if(glassPane) glassPane.userData.windowId=o.id
      } else if (o.kind === 'door' && o.leaf === 'hidden') {
        // 隐形门与记录它的一侧墙面齐平，总览中也保持关闭。
        const th = Math.min(.04, t), m = o.mirror ? null : wallBox(wMat, o.offset + hiddenGap, end - hiddenGap, sill + hiddenGap, top - hiddenGap, th, t - th / 2)
        if (m) m.userData.doorId = o.id
      } else if (o.kind === 'door') {
        wallBox(palette.frame, f0, f0 + bar, fy0, arch ? side : fy1, frameThick, t / 2)
        wallBox(palette.frame, f1 - bar, f1, fy0, arch ? side : fy1, frameThick, t / 2)
        if (!arch) wallBox(palette.frame, f0 + bar, f1 - bar, fy1 - bar, fy1, frameThick, t / 2)
        // 关闭状态的门扇；共墙门只在记录一侧绘制，沉浸体验换成可开合的门扇。
        if (!o.mirror) for (const leaf of openLeaves(o, doorLeaves(palette, o, f0 + bar, f1 - bar, fy0, fy1 - bar), f0 + bar, f1 - bar)) {
          const m = wallBox(leaf.mat, leaf.u0, leaf.u1, leaf.y0, leaf.y1, leaf.th, t / 2 + leaf.off, true, leaf.glass)
          if (m) m.userData.doorId = o.id
        }
      }
      cursor = end
    }
    if (cursor < wall.length - 1e-4) {
      wallBox(wMat, cursor, wall.length, 0, h, t, t / 2)
      baseboard(cursor, wall.length)
    }
  }

  // 外立面：涂料面层、勒脚、门窗套与椽头，贴在外墙外皮，随墙体剖切。
  if (palette.facade) for (const b of data._facade || []) {
    const w = walls[b.wall], [ux, uz] = w.dir, [nx, nz] = w.inward, um = (b.u0 + b.u1) / 2, segH = b.y1 - b.y0
    const mesh = new THREE.Mesh(segment(b.u0, b.u1, b.y0, b.y1, b.th, b.quad), palette.facade[b.material])
    mesh.position.set(w.a[0] - bounds.x + ux * um - nx * b.off, b.y0 + segH / 2, w.a[1] - bounds.z + uz * um - nz * b.off)
    mesh.rotation.y = -Math.atan2(uz, ux)
    mesh.scale.y = segH
    wallsGroup.add(mesh)
    sectionParts.push({ mesh, y0: b.y0, y1: b.y1, front: b.front })
  }
  // 坡屋顶与山墙随吊顶一起显示，剖切俯视时隐藏。
  if (palette.facade) for (const { material, positions } of data._roof || []) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.translate(-bounds.x, -elev, -bounds.z)
    geo.computeVertexNormals()
    const mesh = new THREE.Mesh(geo, palette.facade[material])
    mesh.userData.roof = true
    ceilingKit.add(mesh)
  }

  const shell = [slab, ...(isOutdoor ? [floor] : []), ...wallsGroup.children, ...ceilingKit.children.filter(m => m.userData.roof)]
  const furniture = new THREE.Group()
  root.add(furniture)
  const inFurniture = mesh => {
    for (let o = mesh; o; o = o.parent) if (o === furniture) return true
    return false
  }
  const hung = []
  let greyMode = false
  // [网格, 原材质]，白模模式退出时据此还原。
  const meshes = []

  function registerMesh(obj) {
    if (!obj.isMesh) return
    obj.castShadow = obj !== ceiling && obj !== floor && !obj.userData.isGlass
    obj.receiveShadow = !obj.userData.isGlass
    const entry = [obj, obj.material]
    meshes.push(entry)
    if (greyMode) {
      obj.material = obj === floor ? palette.slab : obj.userData.isGlass ? palette.glassGrey : palette.clay
    }
    onDynamicMesh(obj, data.id)
  }

  // 1. 房间基础意式轻奢布局（当房间开启 customFurnished 时交由独立 project.items 完全接管）
  //    由 furnish() 内部按最大内接矩形 + 门洞净空避让 + 1:1 真实人体尺度自动摆放，严禁穿墙与堵门
  //    open_hall 的楼梯与电梯属于建筑构件，独立家具模式下仍需绘制
  if (data.kind !== 'empty' && (!data.customFurnished || data.kind === 'open_hall')) {
    const isTopFloor = Number.isFinite(layoutOpts.maxLevel) ? level >= layoutOpts.maxLevel : false
    furnish(furniture, data, materials.wood, { ...layoutOpts, isTopFloor })
  }

  // 2. 用户自定义摆放的家具与 .glb/.gltf 3D 资产（叠加显示，支持 3D 鼠标直接拖拽与滑块实时缩放）
  if (roomItems.length > 0) {
    for (const item of roomItems) {
      const holder = new THREE.Group()
      holder.position.set(...item.position)
      if (item.rotation) holder.rotation.set(...item.rotation)
      if (item.scale && !item._parts?.length) holder.scale.set(...item.scale)
      if (!item.preview) holder.userData.rcItemId = item.id
      furniture.add(holder)
      if (item.position[1] > 0.9 && !isOutdoor) hung.push(holder)

      const tagItem = obj => {
        if (!item.preview && obj.isMesh) obj.userData.rcItemId = item.id
      }
      const styled = applianceModel(item)||buildProceduralItem(item, palette, materials.wood,data._style)
      styled.traverse(tagItem)
      holder.add(styled)
      if (!item.preview) itemHolders.set(item.id, { holder, styled, item, roomId: data.id, bounds, elev, cabinet:styled.userData.cabinet })

      if (item.asset && (!item._parts?.length || item._cabAsset)) {
        loadModel(item.asset).then(sceneObj => {
          if (!sceneObj) return
          const clone = sceneObj.clone(true)
          const cabinet=styled.userData.cabinet
          if (cabinet) {
            // Root nodes use closed, item-local coordinates. Keep the current
            // motion progress even if the user opened a door during loading.
            const parts=clone.children.map(node=>[node,node.userData.rcPart])
            if (!parts.length || parts.some(([,tag])=>typeof tag!=='string' ||
                !tag.startsWith('cab_') || !cabinet.groups.has(tag.slice(4))) ||
                [...cabinet.groups.keys()].some(key=>!parts.some(([,tag])=>tag==='cab_'+key))) return
            for(const pivot of cabinet.groups.values()) {
              for(const face of pivot.children) face.visible=false
            }
            for(const [node,tag] of parts) {
              const key=tag.slice(4), pivot=cabinet.groups.get(key)
              if(key==='left'||key==='right') node.position.sub(pivot.position)
              node.traverse(o=>{tagItem(o);registerMesh(o)})
              pivot.add(node)
            }
            redraw()
            return
          }
          styled.visible = false
          if (item.sourceId?.startsWith('fx-v1:') && item.interaction) {
            builtInEffects(clone,item,[])
          }
          clone.traverse(o => {
            tagItem(o)
            registerMesh(o)
          })
          const entry=itemHolders.get(item.id)
          if(entry) entry.model=clone
          holder.add(clone)
          redraw()
        })
      }
    }
  }

  root.traverse(node => {
    if (!node.isMesh) return
    const { isGlass } = node.userData
    node.receiveShadow = !isGlass
    node.castShadow = !isGlass && node !== floor && node !== ceiling
    meshes.push([node, node.material])
  })

  const marker = createRoomLabel(data)
  const center = new THREE.Vector3(centroid[0], elev + 0.5, centroid[1])

  function section(progress, forceFull = false) {
    const sillCut = isOutdoor ? h : Math.min(0.72, h * 0.38)
    const cutMain = forceFull ? h : lerp(sillCut, h, smoothstep(progress, 0.6, 0.94))
    const cutFront = forceFull ? h : lerp(sillCut, h, smoothstep(progress, 0.94, 1))
    for (const part of sectionParts) {
      // 剖到层顶即视为完整显示，外立面可高出房间（如坡屋顶下补齐的外墙）。
      const cut = (c => c >= h - 1e-4 ? Infinity : c)(part.front ? cutFront : cutMain)
      if (part.y0 >= cut - 1e-4) {
        part.mesh.visible = false
      } else {
        const topY = Math.min(part.y1, cut)
        const segH = Math.max(0.001, topY - part.y0)
        part.mesh.visible = true
        part.mesh.scale.y = segH
        part.mesh.position.y = part.y0 + segH / 2
      }
    }
    ceiling.visible = !isOutdoor && (forceFull || progress > 0.97)
    ceilingKit.visible = ceiling.visible
    // 墙体剖切时，挂墙物件随墙隐去，不悬在半空
    for (const holder of hung) holder.visible = forceFull || progress > 0.9
  }
  function setGrey(grey) {
    greyMode = grey
    const greyFor = mesh => mesh === floor ? palette.slab
      : mesh.userData.isGlass ? palette.glassGrey
        : inFurniture(mesh) ? palette.clayItem : palette.clay
    for (const entry of meshes) entry[0].material = grey ? greyFor(entry[0]) : entry[1]
  }
  return { data, bounds, elev, level, root, floor, ceiling, materials, wallMaterials, meshes, sectionParts, shell, marker, center, section, setGrey }
}

function createFootstepTexture() {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 256
  const ctx = c.getContext('2d')
  ctx.clearRect(0, 0, 256, 256)
  // 外圈柔光底盘（Matterport / 贝壳看房风格）
  const grad = ctx.createRadialGradient(128, 128, 22, 128, 128, 118)
  grad.addColorStop(0, 'rgba(255,255,255,0.42)')
  grad.addColorStop(0.7, 'rgba(50,92,80,0.20)')
  grad.addColorStop(1, 'rgba(50,92,80,0)')
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(128, 128, 118, 0, Math.PI * 2)
  ctx.fill()
  // 双层高对比环形外框（浅色/深色地板都清晰可见）
  ctx.lineWidth = 10
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'
  ctx.beginPath()
  ctx.arc(128, 128, 96, 0, Math.PI * 2)
  ctx.stroke()
  ctx.lineWidth = 4.5
  ctx.strokeStyle = 'rgba(42,102,86,0.95)'
  ctx.beginPath()
  ctx.arc(128, 128, 96, 0, Math.PI * 2)
  ctx.stroke()
  // 中心一前一后双脚印（脚尖朝画布上方 = 3D 行进方向）
  const drawFoot = (cx, cy, tilt) => {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(tilt)
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#245849'
    ctx.lineWidth = 3.5
    // 前脚掌
    ctx.beginPath()
    ctx.ellipse(0, -14, 15, 22, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    // 后脚跟
    ctx.beginPath()
    ctx.ellipse(0, 22, 11, 13, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }
  drawFoot(102, 138, -0.08)
  drawFoot(154, 118, 0.08)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function createRippleTexture() {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 256
  const ctx = c.getContext('2d')
  ctx.clearRect(0, 0, 256, 256)
  ctx.lineWidth = 12
  ctx.strokeStyle = 'rgba(255,255,255,0.95)'
  ctx.beginPath()
  ctx.arc(128, 128, 102, 0, Math.PI * 2)
  ctx.stroke()
  ctx.lineWidth = 5
  ctx.strokeStyle = 'rgba(50,92,80,0.95)'
  ctx.beginPath()
  ctx.arc(128, 128, 102, 0, Math.PI * 2)
  ctx.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const footSvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><ellipse cx="9" cy="9.5" rx="2.6" ry="4.1" transform="rotate(-10 9 9.5)"/><circle cx="9.6" cy="16" r="2.1"/><ellipse cx="15.2" cy="7.5" rx="2.6" ry="4.1" transform="rotate(10 15.2 7.5)"/><circle cx="14.6" cy="14" r="2.1"/></svg>'

function formatLvTag(lv) {
  return lv < 0 ? `B${Math.abs(lv)}` : `${lv}F`
}

export function createScene(host, project, {
  onRoom = () => {}, onRoomCross = null, onLevelStep = null, onNotice = null, onKeysChange = null,
  onError = () => {}, onItemMove = null, onItemKeyAction = null, onStairSelect = null, onStairMove = null
} = {}) {
  const source = project
  project = visualModel(project)
  const scene = new THREE.Scene()
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  Object.assign(renderer.shadowMap, { enabled: true, type: THREE.PCFShadowMap })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.06
  let envRT = null
  try {
    const pmrem = new THREE.PMREMGenerator(renderer)
    const roomEnv = new RoomEnvironment()
    envRT = pmrem.fromScene(roomEnv, 0.04)
    scene.environment = envRT.texture
    scene.environmentIntensity = 0.45
    roomEnv.dispose()
    pmrem.dispose()
  } catch { /* fallback without IBL */ }
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:grab;touch-action:none'
  canvas.tabIndex = 0
  canvas.ariaLabel = '房屋三维视图。拖动可旋转，滚轮或双指可缩放，也可用方向键转动。'
  host.append(canvas)

  // 所有监听器挂在同一个信号上，关闭场景时一次撤掉。
  const lifetime = new AbortController()
  const listen = (target, type, handler) => target.addEventListener(type, handler, { passive: false, signal: lifetime.signal })

  let disposed = false
  let pendingFrame = null
  let closeTour=null
  // 画面只在有变化时重画，同一帧内的多次请求合并。
  function redraw() {
    if (disposed) return
    pendingFrame ??= requestAnimationFrame(now => {
      pendingFrame = null
      if (!disposed && !closeTour) drawFrame(now)
    })
  }
  const surfaces = createSurfaces(project.materials, redraw, onError)
  const palette = {
    trim: plain(0xf3eee6, { roughness: 0.68, polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -0.5 }),
    edge: plain(0xa9a299, { roughness: 0.88 }),
    slab: plain(0xd0d5da),
    clay: plain(0xe4e7e8),
    // 白模中家具比墙地面深一档，便于核对布局
    clayItem: plain(0xa9a297, { roughness: 0.8 }),
    frame: plain(0x3a342f, { roughness: 0.38, metalness: 0.45, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    glass: new THREE.MeshStandardMaterial({
      color: 0xd4e6ee, roughness: 0.42, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false
    }),
    frosted: new THREE.MeshStandardMaterial({ color: 0xe9eef0, roughness: 0.95, metalness: 0, transparent: true, opacity: 0.88 }),
    door: plain(0x8d6448, { roughness: 0.5 }),
    facade: (f => f && {
      stucco: plain(f.wall, { roughness: 0.93, side: THREE.DoubleSide }), stone: plain(f.stone, { roughness: 0.9 }),
      trim: plain(f.trim, { roughness: 0.78 }), tile: plain(f.tile, { roughness: 0.62, side: THREE.DoubleSide }),
      rafter: plain(f.rafter, { roughness: 0.6, side: THREE.DoubleSide }), rail: f.rail
    })(project.facade && { ...facadeDefaults, ...project.facade }),
    handle: plain(0xc29a56, { roughness: 0.3, metalness: 0.6 }),
    glassGrey: new THREE.MeshStandardMaterial({
      color: 0xcbd5dc, roughness: 0.25, transparent: true, opacity: 0.22, depthWrite: false
    }),
    placeholder: new THREE.MeshStandardMaterial({
      color: 0x8da69c, roughness: 0.75, transparent: true, opacity: 0.55
    })
  }

  const gltfLoader = new GLTFLoader()
  const modelCache = new Map()
  function loadModel(assetName) {
    if (!modelCache.has(assetName)) {
      const url = '/assets/' + encodeURIComponent(assetName)
      const promise = gltfLoader.loadAsync(url).then(gltf => {
        if (disposed) return null
        gltf.scene.traverse(o=>{
          delete o.userData.use
          delete o.userData.rcItemId
          delete o.userData.device
          delete o.userData.cabinet
          delete o.userData.fixture
          o.userData.rcNode=gltf.parser.associations.get(o)?.nodes
        })
        return gltf.scene
      }).catch(() => {
        if (!disposed) onError('三维模型未能载入，已使用占位盒显示。')
        return null
      })
      modelCache.set(assetName, promise)
    }
    return modelCache.get(assetName)
  }

  const itemsByRoom = new Map()
  for (const item of project.items || []) {
    if (!itemsByRoom.has(item.room)) itemsByRoom.set(item.room, [])
    itemsByRoom.get(item.room).push(item)
  }

  const stage = framing(project.rooms)
  const { center, minY, extent } = stage
  const hits = new Map()
  const itemHolders = new Map()
  const maxLevel = project.rooms.length ? Math.max(...project.rooms.map(roomLevel)) : 1
  const layoutOpts = { ...(project.render?.layout || {}), maxLevel, wallThicknessMm: project.wallThicknessMm ?? 180 }
  const rooms = project.rooms.map(room => buildRoom(
    room, surfaces, palette, itemsByRoom.get(room.id) || [], loadModel,
    (mesh, roomId) => hits.set(mesh, roomId), redraw, itemHolders, layoutOpts
  ))
  const lookup = new Map()
  for (const room of rooms) {
    const { id } = room.data
    lookup.set(id, room)
    room.lightRig=roomLighting(room)
    for (const [mesh] of room.meshes) hits.set(mesh, id)
    scene.add(room.root)
    host.append(room.marker)
    listen(room.marker, 'click', () => onRoom(id))
  }
  const routes = new Map()
  // 用户自定义室内隔墙 / 实体墙 / 玻璃隔断渲染（支持楼层显隐、门窗开口、灰模模式与漫游剖切联动）
  const customWalls = []
  for (const w of project.walls || []) {
    const dx = w.b[0] - w.a[0], dz = w.b[1] - w.a[1]
    const len = Math.hypot(dx, dz)
    if (len < 0.0001) continue
    const wLevel = Number.isInteger(w.level) ? w.level : 1
    const wElev = typeof w.elevation === 'number' ? w.elevation : 0
    const h = w.height || 2.8
    const thick = w.thickness || 0.12
    const isGlass = w.material === 'glass'
    const effThick = isGlass ? Math.min(thick, 0.03) : thick
    const grp = new THREE.Group()
    grp.position.set((w.a[0] + w.b[0]) / 2, wElev, (w.a[1] + w.b[1]) / 2)
    grp.rotation.y = -Math.atan2(dz, dx)
    let mat = palette.glass
    if (!isGlass) {
      const mDef = project.materials.find(m => m.id === w.material) || project.materials.find(m => m.surface === 'wall')
      mat = surfaces.create(mDef?.surface === 'wood' ? 'wood' : 'wall')
      if (mDef) surfaces.select(mat, mDef.id, false)
      // 独立隔墙启用正深度偏移，避免与贴合的房间主墙或窗框共面时出现黑条闪烁（Z-fighting）
      mat.polygonOffset = true
      mat.polygonOffsetFactor = 1.5
      mat.polygonOffsetUnits = 2
    }
    const meshes = []
    const sectionParts = []
    const addSeg = (mMat, u0, u1, y0, y1, th, sectional = true, glassFlag = false, quad) => {
      const sw = u1 - u0, sh = y1 - y0
      if (sw <= 1e-4 || sh <= 1e-4) return null
      const mesh = new THREE.Mesh(segment(u0, u1, y0, y1, th, quad), mMat)
      if (mMat === mat && !isGlass) {
        const uv = mesh.geometry.attributes.uv
        for (let i = 0; i < uv.count; i++) uv.setXY(i, (u0 + uv.getX(i) * sw) / 2, (y0 + uv.getY(i) * sh) / 2)
      }
      mesh.scale.y = sh
      mesh.position.set((u0 + u1) / 2 - len / 2, y0 + sh / 2, 0)
      mesh.castShadow = !glassFlag
      mesh.receiveShadow = !glassFlag
      if (glassFlag) mesh.userData.isGlass = true
      grp.add(mesh)
      meshes.push([mesh, mMat])
      if (sectional) sectionParts.push({ mesh, y0, y1 })
      return mesh
    }
    const addBase = (u0, u1) => {
      if (isGlass || u1 - u0 <= 1e-4) return
      addSeg(palette.trim, u0, u1, 0, 0.06, thick + 0.014, false, false)
    }

    const cwOpenings = [...(w.openings || [])].sort((a, b) => a.offset - b.offset)
    let cursor = 0
    for (const o of cwOpenings) {
      const start = Math.max(cursor, Math.min(len, o.offset))
      const end = Math.max(start, Math.min(len, o.offset + o.width))
      if (start > cursor + 1e-4) {
        addSeg(mat, cursor, start, 0, h, effThick, true, isGlass)
        addBase(cursor, start)
      }
      const sill = openingSill(o)
      const top = Math.min(h, sill + o.height)
      if (sill > 1e-4) {
        addSeg(mat, start, end, 0, sill, effThick, true, isGlass)
        addBase(start, end)
      }
      if (top < h - 1e-4) {
        addSeg(mat, start, end, top, h, effThick, true, isGlass)
      }
      const frameThick = Math.max(0.04, effThick * 1.12)
      const bar = Math.min(0.036, (end - start) * 0.12, (top - sill) * 0.12)
      const ins = Math.min(0.002, (end - start) * 0.01)
      const f0 = start + ins, f1 = end - ins
      const fy0 = sill + (sill > 1e-4 ? 0.0015 : 0), fy1 = top - 0.0015
      const arch = o.top === 'arch' && o.kind !== 'archway' ? archParts(f0, f1, fy1, bar) : null
      if (arch) {
        for (const [a, b, y0, y1, quad] of arch.fill) addSeg(mat, a, b, y0, y1, effThick, true, isGlass, quad)
        for (const [a, b, y0, y1, quad] of arch.frame) addSeg(palette.frame, a, b, y0, y1, frameThick, true, false, quad)
      }
      const side = arch ? arch.spring : fy1 - bar
      if (o.kind === 'window') {
        addSeg(palette.frame, f0, f1, fy0, fy0 + bar, frameThick, true, false)
        if (!arch) addSeg(palette.frame, f0, f1, fy1 - bar, fy1, frameThick, true, false)
        addSeg(palette.frame, f0, f0 + bar, fy0 + bar, side, frameThick, true, false)
        addSeg(palette.frame, f1 - bar, f1, fy0 + bar, side, frameThick, true, false)
        addSeg(o.glass === 'frosted' ? palette.frosted : palette.glass, f0 + bar, f1 - bar, fy0 + bar, fy1 - bar, 0.012, true, true)
      } else if (o.kind === 'door' && o.leaf === 'hidden') {
        const m = addSeg(mat, start + hiddenGap, end - hiddenGap, sill + hiddenGap, top - hiddenGap, effThick)
        if (m) m.userData.doorId = o.id
      } else if (o.kind === 'door') {
        addSeg(palette.frame, f0, f0 + bar, fy0, arch ? side : fy1, frameThick, true, false)
        addSeg(palette.frame, f1 - bar, f1, fy0, arch ? side : fy1, frameThick, true, false)
        if (!arch) addSeg(palette.frame, f0 + bar, f1 - bar, fy1 - bar, fy1, frameThick, true, false)
        for (const leaf of openLeaves(o, doorLeaves(palette, o, f0 + bar, f1 - bar, fy0, fy1 - bar), f0 + bar, f1 - bar)) {
          const m = addSeg(leaf.mat, leaf.u0, leaf.u1, leaf.y0, leaf.y1, leaf.th, true, leaf.glass)
          if (m) { m.position.z += leaf.off; m.userData.doorId = o.id }
        }
      }
      cursor = end
    }
    if (!cwOpenings.length && /^铁艺栏杆/.test(w.name)) {
      addSeg(mat,0,len,0,.06,thick)
      const n=Math.max(1,Math.ceil(len/.12))
      for(let i=0;i<n;i++) {
        const u=(i+.5)*len/n
        addSeg(palette.frame,u-.01,u+.01,.06,h-.04,.02)
      }
      addSeg(palette.frame,0,len,h-.04,h,.05)
    } else if (cursor < len - 1e-4) {
      addSeg(mat, cursor, len, 0, h, effThick, true, isGlass)
      addBase(cursor, len)
    }
    // 1.3 m 以内的玻璃墙按护栏处理，顶部加一道古铜扶手。
    if (isGlass && h <= 1.3) addSeg(palette.handle, 0, len, h, h + 0.045, Math.max(0.05, thick + 0.02), true, false)
    if (isGlass && !w.segment) {
      addSeg(palette.frame, 0, 0.036, 0, h, Math.max(0.04, thick), true, false)
      addSeg(palette.frame, len - 0.036, len, 0, h, Math.max(0.04, thick), true, false)
      if (!cwOpenings.length) addSeg(palette.frame, 0, len, 0, 0.05, Math.max(0.04, thick), false, false)
    }
    scene.add(grp)
    customWalls.push({ data: w, level: wLevel, height: h, root: grp, sectionParts, meshes, isGlass })
  }
  // 贯通各层的楼梯与电梯。按所在楼层显隐，规则与独立隔墙一致
  const stairGroups = []
  const stairMaterials = project._stair ? {
    wood: surfaces.create('wood'),
    plaster: new THREE.MeshStandardMaterial({ color: 0xf1ece4, roughness: 0.84, side: THREE.DoubleSide }),
    metal: new THREE.MeshStandardMaterial({ color: 0xb98457, roughness: 0.32, metalness: 0.55, side: THREE.DoubleSide }),
    marble: new THREE.MeshStandardMaterial({ color: 0xece5d9, roughness: 0.24, metalness: 0.04, side: THREE.DoubleSide }),
    dark: new THREE.MeshStandardMaterial({ color: 0x242220, roughness: 0.34, metalness: 0.65, side: THREE.DoubleSide }),
    led: new THREE.MeshStandardMaterial({ color: 0xfff0d4, emissive: 0xffc67c, emissiveIntensity: 1.25, side: THREE.DoubleSide }),
    bronze: new THREE.MeshStandardMaterial({ color: 0x8a6544, roughness: 0.36, metalness: 0.42, side: THREE.DoubleSide }),
    amber: new THREE.MeshStandardMaterial({ color: 0x8c6244, emissive: 0x5c3418, emissiveIntensity: 0.28, roughness: 0.34, metalness: 0.4, side: THREE.DoubleSide }),
    liftdoor: new THREE.MeshStandardMaterial({ color: 0x8c6244, emissive: 0x5c3418, emissiveIntensity: 0.28, roughness: 0.34, metalness: 0.4, side: THREE.DoubleSide }),
    glass: new THREE.MeshStandardMaterial({ color: 0xe2d9cc, roughness: 0.06, metalness: 0.14, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide })
  } : null
  if (stairMaterials) {
    const host = project.rooms.find(r => r.kind === 'open_hall') || project.rooms[0]
    surfaces.select(stairMaterials.wood, host.finishes.wood, false)
    stairMaterials.wood.side = THREE.DoubleSide
    for (const { level, parts } of project._stair.groups) {
      const grp = new THREE.Group()
      const meshes = []
      for (const part of parts) {
        const { material, positions } = part
        if (material === 'wash') { grp.add(washMesh(part)); continue }
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(Array.from({ length: positions.length / 3 }, (_, i) => [positions[i * 3] / 2, positions[i * 3 + 2] / 2]).flat(), 2))
        geo.computeVertexNormals()
        const mesh = new THREE.Mesh(geo, stairMaterials[material])
        mesh.userData.isGlass = material === 'glass'
        if (material === 'liftdoor') mesh.userData.liftDoor = true
        mesh.castShadow = mesh.receiveShadow = material !== 'glass'
        grp.add(mesh)
        meshes.push([mesh, mesh.material])
      }
      scene.add(grp)
      stairGroups.push(grp)
      customWalls.push({ data: {}, level, height: 0, root: grp, sectionParts: [], meshes, isGlass: false })
    }
  }
  const facadeRow = source.render?.facadeMap
  const exterior = facadeRow && facadeRow.signature === facadeSignature(source) ? facadeLight({
    row: facadeRow, project, rooms, customWalls, ready: redraw,
    fail: () => onNotice?.('外立面光照未能载入，已使用实时照明。')
  }) : null
  const { sky, sun, lamp, tones, objects: lightsAndGround } = createDaylight(stage)
  scene.add(...lightsAndGround)
  const skyTone = sky.color.clone()
  scene.background = new THREE.Color()
  let sunLit = false
  const awayCamera = new THREE.PerspectiveCamera(1, 1, 0.01, 0.02)
  /** 日照模拟：对准太阳，并让天花参与遮挡。平时天花不投影，室内才有均匀的示意光。 */
  function followSun(direction) {
    aimSun(sun, stage, direction)
    if (sunLit === Boolean(direction)) return
    sunLit = Boolean(direction)
    for (const r of rooms) r.ceiling.castShadow = sunLit
  }
  /** 剖切或隐藏楼层时，仍按完整的房子计算阴影。之后由调用处恢复剖切。 */
  function castWholeHouse() {
    for (const r of rooms) { r.root.visible = true; r.section(1, true) }
    for (const w of customWalls) {
      w.root.visible = true
      for (const { mesh, y0, y1 } of w.sectionParts) { mesh.visible = true; mesh.scale.y = y1 - y0; mesh.position.y = (y0 + y1) / 2 }
    }
    awayCamera.position.set(center.x, minY + 1e4, center.z)
    renderer.shadowMap.needsUpdate = true
    renderer.render(scene, awayCamera)
  }

  let state = { mode: 'real', lighting: 'day', finishes: {}, reduced: false, route: null, mepRoom: null, room: null, level: null, dragItems: false }
  let started = false
  // active 是镜头所在（或正在进出）的房间，target 是最终要去的房间，null 表示俯视全屋。
  let active = null, target = null
  // journey：0 俯视 → 1 室内。daylight：0 夜 → 1 昼。travel 与 light 是当前帧的取值。
  const journey = createEased(0), daylight = createEased(1)
  let travel = 0, light = 1
  const orbit = { yaw: 0.5, tilt: 0.83, zoom: 1, panX: 0, panZ: 0 }
  const interior = { yaw: 0, tilt: 0.04, zoom: 1, eyeX: 0, eyeY: 1.5, eyeZ: 0, field: 0.88 }
  const walkCodes = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'])
  const heldWalk = new Set()
  let lastWalkTime = 0
  let glide = null
  const floorHold = { dir: 0, since: 0, cooldownUntil: 0 }
  const allLevels = [...new Set(rooms.map(r => r.level))].sort((a, b) => a - b)
  const orderedRooms = [...rooms].sort((a, b) => a.level - b.level || a.bounds.x - b.bounds.x || a.bounds.z - b.bounds.z)
  const roomContours = new Map(rooms.map(r => [r.data.id, roomContour(r.data)]))

  // 院子和露台的高度是围墙高度，头顶没有天花，按正常人高看。
  const openAir = rm => ['courtyard', 'terrace'].includes(rm.data.kind)
  const eyeHeight = rm => openAir(rm) ? 1.55 : Math.min(1.55, rm.data.height * 0.58)
  const headroom = rm => (openAir(rm) ? Math.max(3, rm.data.height) : rm.data.height) - 0.18
  let footing = null
  /** 脚下比房间地面高出多少：站在台阶或平台上时大于 0。 */
  function raised(rm, x, z) {
    footing ??= navigation(project)
    const y = footing.floor([x, z], rm.level)
    return y === null ? 0 : Math.max(0, y - rm.elev)
  }

  function roomBaseEye(rm) {
    // 优先站在房间最大内接矩形的南侧安全视点（绝不出生在 L 型缺口或邻室墙内）
    const rect = rm.data.kind === 'open_hall' ? rm.bounds : largestInscribedRect(rm.data)
    const eyeY = rm.elev + eyeHeight(rm)
    const eyeX = rect.x + rect.width / 2
    const eyeZ = rect.maxZ - Math.min(0.45, rect.depth * 0.16)
    return { x: eyeX, y: eyeY, z: eyeZ }
  }
  function idealField(rm) {
    // 真实建筑室内广角焦段（垂直 FOV 45°–55°，约全画幅 26–30mm，杜绝鱼眼拉伸与墙体歪斜）
    const aspect = width / Math.max(1, height)
    const b = rm.data.kind === 'open_hall' ? rm.bounds : largestInscribedRect(rm.data)
    const distance = Math.max(1.6, b.depth * 0.62)
    return clamp(2 * Math.atan(0.46 * b.width / (aspect * distance)), 0.78, 0.96)
  }
  function floorEnvelope(lv) {
    const list = rooms.filter(r => r.level === lv)
    const src = list.length ? list : rooms
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const r of src) {
      if (r.bounds.x < minX) minX = r.bounds.x
      if (r.bounds.maxX > maxX) maxX = r.bounds.maxX
      if (r.bounds.z < minZ) minZ = r.bounds.z
      if (r.bounds.maxZ > maxZ) maxZ = r.bounds.maxZ
    }
    return { minX: minX - 0.35, maxX: maxX + 0.35, minZ: minZ - 0.35, maxZ: maxZ + 0.35 }
  }
  function findRoomAt(x, z, lv) {
    const list = rooms.filter(r => r.level === lv)
    for (const r of list) {
      const poly = roomContours.get(r.data.id)
      if (poly && poly.length >= 3 && pointInPolygon(x, z, poly)) return r
    }
    for (const r of list) {
      const b = r.bounds
      if (x >= b.x - 0.08 && x <= b.maxX + 0.08 && z >= b.z - 0.08 && z <= b.maxZ + 0.08) return r
    }
    return null
  }
  function startGlideTo(nextRoom, toX, toY, toZ, reason, { toYaw = null, duration = 380, silent = false } = {}) {
    const instant = state.reduced
    const changedRoom = active !== nextRoom
    active = target = nextRoom
    travel = 1
    journey.jump(1)
    let yawDelta = 0
    if (typeof toYaw === 'number' && Number.isFinite(toYaw)) {
      yawDelta = Math.atan2(Math.sin(toYaw - interior.yaw), Math.cos(toYaw - interior.yaw))
    }
    if (instant) {
      interior.eyeX = toX
      interior.eyeY = toY
      interior.eyeZ = toZ
      if (yawDelta) interior.yaw += yawDelta
      glide = null
    } else {
      glide = {
        fromX: interior.eyeX, fromY: interior.eyeY, fromZ: interior.eyeZ,
        toX, toY, toZ,
        fromYaw: interior.yaw, yawDelta,
        start: performance.now(), duration
      }
    }
    if (changedRoom) rebuildPortals(nextRoom)
    if (!silent && (changedRoom || reason === 'floor-up' || reason === 'floor-down' || reason === 'step')) {
      moved(nextRoom, reason)
    }
    redraw()
  }
  /** 走进另一间后记下所在房间，之后的局部更新（日照、开关灯）才不会把镜头拉回最初点开的那间。 */
  function moved(rm, reason) {
    state.room = rm.data.id
    if (state.level != null) state.level = rm.level
    onRoomCross?.(rm.data.id, reason)
  }
  function walkIntoRoom(nextRoom, reason = 'walk') {
    if (!nextRoom || nextRoom === active) return
    const cur = active
    const poly = roomContours.get(nextRoom.data.id)
    const b = nextRoom.bounds
    let toX = nextRoom.center.x, toZ = nextRoom.center.z
    if (cur && cur.level === nextRoom.level) {
      // 从当前房间跨入邻区时，落在邻区靠门槛一侧偏内 1.1m 处，并自然朝向邻区中心
      const dx = nextRoom.center.x - cur.center.x
      const dz = nextRoom.center.z - cur.center.z
      const d = Math.max(0.01, Math.hypot(dx, dz))
      const entryX = clamp(cur.center.x + (dx / d) * Math.min(d * 0.62, d), b.x + Math.min(0.85, b.width * 0.35), b.maxX - Math.min(0.85, b.width * 0.35))
      const entryZ = clamp(cur.center.z + (dz / d) * Math.min(d * 0.62, d), b.z + Math.min(0.85, b.depth * 0.35), b.maxZ - Math.min(0.85, b.depth * 0.35))
      if (!poly || poly.length < 3 || pointInPolygon(entryX, entryZ, poly)) {
        toX = entryX
        toZ = entryZ
      }
    } else {
      const base = roomBaseEye(nextRoom)
      toX = base.x
      toZ = base.z
    }
    const toY = nextRoom.elev + raised(nextRoom, toX, toZ) + eyeHeight(nextRoom)
    const lookDx = nextRoom.center.x - toX
    const lookDz = nextRoom.center.z - toZ
    const toYaw = Math.hypot(lookDx, lookDz) > 0.25 ? Math.atan2(-lookDx, -lookDz) : 0
    const dist = Math.hypot(toX - interior.eyeX, toZ - interior.eyeZ)
    startGlideTo(nextRoom, toX, toY, toZ, reason, { toYaw, duration: clamp(dist * 95 + 240, 320, 560) })
  }
  function stepFloor(delta) {
    if (disposed || !delta) return false
    if (!active || travel < 0.5) {
      onLevelStep?.(delta)
      return true
    }
    const idx = allLevels.indexOf(active.level)
    const nextLv = allLevels[idx + delta]
    if (nextLv == null) {
      onNotice?.(delta > 0 ? '已在最高楼层，无法继续上楼。' : '已在最低楼层，无法继续下楼。')
      return false
    }
    let nextRoom = findRoomAt(interior.eyeX, interior.eyeZ, nextLv)
    if (!nextRoom) {
      const candidates = rooms.filter(r => r.level === nextLv)
      nextRoom = candidates.sort((a, b) =>
        Math.hypot(a.center.x - interior.eyeX, a.center.z - interior.eyeZ) -
        Math.hypot(b.center.x - interior.eyeX, b.center.z - interior.eyeZ)
      )[0]
    }
    if (!nextRoom) return false
    const poly = roomContours.get(nextRoom.data.id)
    const b = nextRoom.bounds
    let toX = interior.eyeX, toZ = interior.eyeZ
    const inside = poly && poly.length >= 3 && pointInPolygon(toX, toZ, poly)
    if (!inside) {
      toX = clamp(toX, b.x + Math.min(0.45, b.width * 0.25), b.maxX - Math.min(0.45, b.width * 0.25))
      toZ = clamp(toZ, b.z + Math.min(0.45, b.depth * 0.25), b.maxZ - Math.min(0.45, b.depth * 0.25))
      if (poly && poly.length >= 3 && !pointInPolygon(toX, toZ, poly)) {
        toX = nextRoom.center.x
        toZ = nextRoom.center.z
      }
    }
    const toY = nextRoom.elev + raised(nextRoom, toX, toZ) + eyeHeight(nextRoom)
    floorHold.cooldownUntil = performance.now() + 700
    floorHold.dir = 0
    startGlideTo(nextRoom, toX, toY, toZ, delta > 0 ? 'floor-up' : 'floor-down')
    return true
  }
  function stepRoom(delta) {
    if (disposed || !delta || !orderedRooms.length) return false
    if (!active || travel < 0.5) {
      const preferred = state.level != null ? orderedRooms.find(r => r.level === state.level) : orderedRooms[0]
      if (preferred) onRoom(preferred.data.id)
      return true
    }
    const idx = orderedRooms.indexOf(active)
    const nextRoom = orderedRooms[(idx + delta + orderedRooms.length) % orderedRooms.length]
    if (!nextRoom || nextRoom === active) return false
    const base = roomBaseEye(nextRoom)
    startGlideTo(nextRoom, base.x, base.y, base.z, 'step')
    return true
  }
  function setWalkKey(code, pressed) {
    if (disposed || !walkCodes.has(code)) return
    if (pressed) {
      if (!heldWalk.has(code)) {
        heldWalk.add(code)
        lastWalkTime = performance.now()
        onKeysChange?.(heldWalk)
        redraw()
      }
    } else if (heldWalk.delete(code)) {
      if (!heldWalk.size) { lastWalkTime = 0; floorHold.dir = 0 }
      onKeysChange?.(heldWalk)
    }
  }
  let selectedItemId = null
  const selHelper = new THREE.BoxHelper(new THREE.Object3D(), 0xc15f35)
  selHelper.visible = false
  scene.add(selHelper)

  // 3D 虚拟漫游地板脚印光圈 + 点击涟漪 + 空间门洞/跨层热点
  const footTex = createFootstepTexture()
  const footMat = new THREE.MeshBasicMaterial({ map: footTex, transparent: true, opacity: 0.94, depthWrite: false, side: THREE.DoubleSide })
  const footMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.64), footMat)
  footMesh.rotation.x = -Math.PI / 2
  footMesh.renderOrder = 40
  const footGroup = new THREE.Group()
  footGroup.add(footMesh)
  footGroup.visible = false
  scene.add(footGroup)

  const rippleTex = createRippleTexture()
  const rippleMat = new THREE.MeshBasicMaterial({ map: rippleTex, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })
  const rippleMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), rippleMat)
  rippleMesh.rotation.x = -Math.PI / 2
  rippleMesh.renderOrder = 41
  rippleMesh.visible = false
  scene.add(rippleMesh)
  let rippleAnim = null
  let hoverWalk = null

  const walkTip = document.createElement('div')
  walkTip.className = 'walk-floor-tip'
  walkTip.hidden = true
  host.append(walkTip)

  const portalLayer = document.createElement('div')
  portalLayer.className = 'walk-portals'
  host.append(portalLayer)
  let activePortals = []
  let portalForRoomId = null

  function computeThresholdPoint(fromRm, toRm) {
    const fb = fromRm.bounds
    const walls = roomWalls(fromRm.data)
    let bestDoor = null
    let bestDoorDist = Infinity
    for (const o of fromRm.data.openings || []) {
      if (o.kind !== 'door' && o.kind !== 'arch') continue
      const w = walls[o.wall]
      if (!w) continue
      const um = o.offset + o.width / 2
      const wx = w.a[0] + w.dir[0] * um + w.inward[0] * 0.36
      const wz = w.a[1] + w.dir[1] * um + w.inward[1] * 0.36
      const d = Math.hypot(wx - toRm.center.x, wz - toRm.center.z)
      if (d < bestDoorDist) {
        bestDoorDist = d
        bestDoor = [wx, wz]
      }
    }
    const centerDist = Math.hypot(fromRm.center.x - toRm.center.x, fromRm.center.z - toRm.center.z)
    if (bestDoor && bestDoorDist < centerDist * 0.92) {
      return new THREE.Vector3(bestDoor[0], fromRm.elev + 0.14, bestDoor[1])
    }
    // 沿两房间中心连线，落在当前房间靠近对方边界内侧 0.42m 处
    const padX = Math.min(0.42, fb.width * 0.28)
    const padZ = Math.min(0.42, fb.depth * 0.28)
    const dx = toRm.center.x - fromRm.center.x
    const dz = toRm.center.z - fromRm.center.z
    let tx = fromRm.center.x, tz = fromRm.center.z
    let tBest = 1
    if (Math.abs(dx) > 1e-4) {
      const boundX = dx > 0 ? fb.maxX - padX : fb.x + padX
      tBest = Math.min(tBest, Math.max(0.15, (boundX - fromRm.center.x) / dx))
    }
    if (Math.abs(dz) > 1e-4) {
      const boundZ = dz > 0 ? fb.maxZ - padZ : fb.z + padZ
      tBest = Math.min(tBest, Math.max(0.15, (boundZ - fromRm.center.z) / dz))
    }
    tx = fromRm.center.x + dx * tBest
    tz = fromRm.center.z + dz * tBest
    const poly = roomContours.get(fromRm.data.id)
    if (poly && poly.length >= 3 && !pointInPolygon(tx, tz, poly)) {
      for (const s of [0.75, 0.5, 0.25]) {
        const cx = lerp(fromRm.center.x, tx, s), cz = lerp(fromRm.center.z, tz, s)
        if (pointInPolygon(cx, cz, poly)) { tx = cx; tz = cz; break }
      }
    }
    return new THREE.Vector3(tx, fromRm.elev + 0.14, tz)
  }

  function rebuildPortals(rm) {
    portalLayer.replaceChildren()
    activePortals = []
    portalForRoomId = rm?.data?.id || null
    if (!rm) return
    const edgeGap = (a, b) => {
      const gx = Math.max(0, a.bounds.x - b.bounds.maxX, b.bounds.x - a.bounds.maxX)
      const gz = Math.max(0, a.bounds.z - b.bounds.maxZ, b.bounds.z - a.bounds.maxZ)
      return Math.hypot(gx, gz)
    }
    // 1. 仅显示与当前房间实际相邻/相通的同层区域（避免隔两堵实墙堆叠无关房间徽章）
    const sameLevel = rooms
      .filter(r => r !== rm && r.level === rm.level)
      .map(r => ({ r, gap: edgeGap(rm, r) }))
      .sort((a, b) => a.gap - b.gap || a.r.center.distanceTo(rm.center) - b.r.center.distanceTo(rm.center))
    const touching = sameLevel.filter(x => x.gap <= 0.25).map(x => x.r)
    const peers = (touching.length ? touching : sameLevel.slice(0, 1).map(x => x.r)).slice(0, 4)
    for (const peer of peers) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'walk-portal'
      btn.dataset.portalRoom = peer.data.id
      btn.innerHTML = `<i class="wp-ring">${footSvg}</i>`
      const lbl = document.createElement('span')
      lbl.textContent = peer.data.name
      btn.append(lbl)
      listen(btn, 'pointerdown', e => e.stopPropagation())
      listen(btn, 'click', e => {
        e.stopPropagation()
        btn.blur()
        walkIntoRoom(peer, 'walk')
      })
      portalLayer.append(btn)
      activePortals.push({ el: btn, pos: computeThresholdPoint(rm, peer), kind: 'room', roomId: peer.data.id })
    }
    // 2. 跨楼层步进热点仅出现在楼梯/交通厅/大厅区域，不悬浮在卧室床面上（其他房间仍可用 F/C 或面板按钮切层）
    const core = project._stair
    const hasStairAccess = core ? core.floors.some(f => f.room === rm.data.id) : rm.data.kind === 'stair' || rm.data.kind === 'open_hall' || /梯|厅|错层/.test(rm.data.name || '')
    // 楼梯口：上楼与下楼分居电梯两侧
    const stairMouth = side => {
      const [x, z] = core.local(core.edge + 0.2, -side * core.dir * core.half * 0.65)
      return new THREE.Vector3(x, rm.elev + 0.4, z)
    }
    const lvIdx = allLevels.indexOf(rm.level)
    const rect = rm.data.kind === 'open_hall' ? rm.bounds : largestInscribedRect(rm.data)
    const stairZ = rm.data.kind === 'open_hall' ? (rm.bounds.z + 6.15) : (rect.z + Math.min(rect.depth * 0.42, Math.max(0.65, rect.depth - 0.65)))
    const stairX = rm.data.kind === 'open_hall' ? (rm.bounds.x + 2.05) : (rect.x + Math.min(1.35, rect.width * 0.35))
    if (hasStairAccess && lvIdx >= 0 && lvIdx + 1 < allLevels.length) {
      const upLv = allLevels[lvIdx + 1]
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'walk-portal floor'
      btn.dataset.portalFloor = 'up'
      btn.innerHTML = `<i class="wp-ring">▲</i><span>上至 ${formatLvTag(upLv)}</span>`
      listen(btn, 'pointerdown', e => e.stopPropagation())
      listen(btn, 'click', e => { e.stopPropagation(); btn.blur(); stepFloor(1) })
      portalLayer.append(btn)
      activePortals.push({
        el: btn,
        pos: core ? stairMouth(1) : new THREE.Vector3(clamp(stairX + 0.55, rect.x + 0.4, rect.maxX - 0.4), rm.elev + 0.48, stairZ),
        kind: 'floor-up'
      })
    }
    if (hasStairAccess && lvIdx > 0) {
      const dnLv = allLevels[lvIdx - 1]
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'walk-portal floor'
      btn.dataset.portalFloor = 'down'
      btn.innerHTML = `<i class="wp-ring">▼</i><span>下至 ${formatLvTag(dnLv)}</span>`
      listen(btn, 'pointerdown', e => e.stopPropagation())
      listen(btn, 'click', e => { e.stopPropagation(); btn.blur(); stepFloor(-1) })
      portalLayer.append(btn)
      activePortals.push({
        el: btn,
        pos: core ? stairMouth(-1) : new THREE.Vector3(clamp(stairX - 0.55, rect.x + 0.4, rect.maxX - 0.4), rm.elev + 0.24, stairZ),
        kind: 'floor-down'
      })
    }
  }

  function clearFloorHover() {
    if (hoverWalk || footGroup.visible || !walkTip.hidden) {
      hoverWalk = null
      footGroup.visible = false
      walkTip.hidden = true
      if (gestures.idle && !draggingItem) canvas.style.cursor = 'grab'
      redraw()
    }
  }

  function raycastFloorTarget(e) {
    if (!active || travel < 0.85 || journey.busy || state.dragItems || state.route) return null
    setRayFromEvent(e)
    const hitsAll = ray.intersectObjects(buildings, true)
    for (const hit of hitsAll) {
      const obj = hit.object
      if (!obj.visible || obj.userData.isGlass) continue
      const floorRmId = obj.userData.rcFloorRoomId || hits.get(obj)
      const rm = floorRmId ? lookup.get(floorRmId) : null
      if (!rm) return null
      // 命中地板或地板上厚度 <= 8cm 的地毯/薄垫，才视为可行走地面；命中墙体/沙发/桌柜则停止
      // 台阶和入户平台同样可走，脚下标高沿坡度估算，与踏面最多差一级
      const lift = raised(rm, hit.point.x, hit.point.z), above = hit.point.y - rm.elev - lift
      const isWalkable = Boolean(obj.userData.rcFloorRoomId) || (lift ? Math.abs(above) <= 0.2 : above >= -0.03 && above <= 0.08)
      if (!isWalkable) return null
      const dist = Math.hypot(hit.point.x - interior.eyeX, hit.point.z - interior.eyeZ)
      if (dist < 0.35 || dist > 24) return null
      return { point: hit.point, room: rm, dist, lift }
    }
    return null
  }
  function highlightItem(itemId) {
    selectedItemId = itemId || null
    const entry = selectedItemId ? itemHolders.get(selectedItemId) : null
    if (entry && state.dragItems) {
      selHelper.setFromObject(entry.holder)
      selHelper.visible = true
    } else {
      selHelper.visible = false
    }
    redraw()
  }
  const cameras = createViewCameras(stage)
  let camera = cameras.initial
  let width = 1, height = 1

  function travelTo(next, instant) {
    target = next
    glide = null
    if (instant) {
      active = next
      journey.jump(next ? 1 : 0)
      travel = journey.value
    } else {
      // 从一个房间去另一个房间时先退回俯视，到达后由 drawFrame 再出发。
      if (travel === 0) active = next
      active ??= next
      const goal = next && next === active ? 1 : 0
      journey.go(goal, 850 * Math.abs(goal - travel))
    }
    if (active === next && next) {
      const savedCam = (project.cameras || []).find(c =>
        c.room === next.data.id && Array.isArray(c.position) && Array.isArray(c.target) &&
        pointInPolygon(c.position[0], c.position[2], roomContours.get(next.data.id) || [])
      )
      const view = savedCam || cameraSet(next.data)[0]
      const [x,y,z] = view.position
      const [tx,ty,tz] = view.target
      const field = THREE.MathUtils.degToRad(view.fov || 55)
      Object.assign(interior, { yaw: Math.atan2(x-tx,z-tz), tilt: Math.atan2(y-ty,Math.hypot(x-tx,z-tz)),
        zoom: idealField(next)/field, eyeX:x, eyeY:y, eyeZ:z, field })
    }
    rebuildPortals(active)
    clearFloorHover()
    if (!next) { orbit.panX = 0; orbit.panZ = 0 }
  }

  function update(patch) {
    if (disposed) return
    const before = state
    state = Object.assign({}, before, patch)
    const instant = state.reduced || !started
    const modeChanged = !started || before.mode !== state.mode
    for (const room of rooms) {
      if (modeChanged) room.setGrey(state.mode === 'model')
      const { data } = room
      const chosen = { ...data.finishes, ...state.finishes?.[data.id] }
      for (const use of FINISH_SURFACES) surfaces.select(room.materials[use], chosen[use], !instant)
      if (room.wallMaterials?.size) {
        for (const [wIdx, wm] of room.wallMaterials) {
          const nextId = data.wallFinishes?.[wIdx] || state.finishes?.[data.id]?.wall || data.finishes.wall
          surfaces.select(wm.mat, nextId, !instant)
        }
      }
    }
    if (modeChanged) {
      const grey = state.mode === 'model'
      for (const cw of customWalls) {
        for (const [m, origMat] of cw.meshes) {
          m.material = grey ? (m.userData.isGlass ? palette.glassGrey : stairGroups.includes(cw.root) ? palette.clayItem : palette.clay) : origMat
        }
      }
    }
    const routeSel = state.route
    const mepActive = Boolean(routeSel)
    const kindFilter = typeof routeSel === 'string' && routeSel.startsWith('__kind__:') ? routeSel.slice(9) : null
    const showAllRoutes = routeSel === '__all__' || Boolean(kindFilter)
    const singleRoute = (!showAllRoutes && routeSel) ? project.routes.find(r => r.id === routeSel) : null
    const filterRoomObj = state.mepRoom ? lookup.get(state.mepRoom) : null
    const activeFloorRooms = state.level != null ? rooms.filter(rm => rm.level === state.level) : null
    const lvElevMin = activeFloorRooms?.length ? Math.min(...activeFloorRooms.map(rm => rm.elev)) - 0.2 : -Infinity
    const lvElevMax = activeFloorRooms?.length ? Math.max(...activeFloorRooms.map(rm => rm.elev + rm.data.height)) + 0.2 : Infinity

    const routeVisible = r => {
      if (!mepActive) return false
      if (singleRoute) return r.id === singleRoute.id
      if (kindFilter && r.kind !== kindFilter) return false
      const pts = r.points || []
      if (activeFloorRooms?.length) {
        const inLv = pts.some(p => p[1] >= lvElevMin && p[1] <= lvElevMax) ||
          (Math.min(...pts.map(p => p[1])) <= lvElevMin && Math.max(...pts.map(p => p[1])) >= lvElevMax)
        if (!inLv) return false
      }
      if (filterRoomObj) {
        if (r.room === filterRoomObj.data.id) return true
        const b = filterRoomObj.bounds
        const ev = filterRoomObj.elev
        const h = filterRoomObj.data.height
        return pts.some(([px, py, pz]) =>
          px >= b.x - 0.25 && px <= b.maxX + 0.25 &&
          pz >= b.z - 0.25 && pz <= b.maxZ + 0.25 &&
          py >= ev - 0.25 && py <= ev + h + 0.25
        )
      }
      return true
    }

    for (const r of project.routes) {
      const vis = routeVisible(r)
      if (vis && !routes.has(r.id)) {
        const layer = createRouteLayer(r, extent * 0.0026)
        routes.set(r.id, layer)
        scene.add(layer)
      }
    }
    for (const [id, layer] of routes) {
      const r = project.routes.find(x => x.id === id)
      layer.visible = r ? routeVisible(r) : false
    }
    const next = mepActive ? null : lookup.get(state.room) || null
    // An explicit floor change supersedes any unfinished room or stair transition.
    const switchFloor = before.level !== state.level || (active && next && active.level !== next.level)
    if (switchFloor || !started || next !== target || (journey.busy && instant)) travelTo(next, instant || switchFloor)
    const sunlight = state.lighting === 'night' ? 0 : 1
    if (instant) daylight.jump(sunlight)
    else if (daylight.goal !== sunlight) daylight.go(sunlight, 420)
    light = daylight.value
    started = true
    redraw()
  }

  function syncCameras() {
    const aspect = width / height
    const panTarget = new THREE.Vector3(center.x + orbit.panX, center.y, center.z + orbit.panZ)
    if (!active || travel < 0.002) {
      camera = cameras.overview(orbit, panTarget, aspect)
      return
    }
    if (!glide) {
      const env = floorEnvelope(active.level)
      interior.eyeX = clamp(interior.eyeX, env.minX, env.maxX)
      interior.eyeZ = clamp(interior.eyeZ, env.minZ, env.maxZ)
      interior.eyeY = clamp(interior.eyeY, active.elev + 0.35, active.elev + headroom(active))
    }
    const desiredField = idealField(active) / interior.zoom
    interior.field = travel < 0.98 ? desiredField : lerp(interior.field, desiredField, 0.14)
    camera = cameras.indoor(orbit, panTarget, aspect, interior, Math.max(1.2, active.bounds.depth * 0.59), travel)
  }

  let post=null,aoFailed=false
  // The baked picture replaces the live one while its floor matches the design and nothing is being edited.
  let photo=null,photoInfo=null,photoWait=null,photoVersion,photoShown=false
  const paper=new THREE.Color()
  function drawPhoto(topLevel) {
    const fresh=state.photo
    if(!fresh?.size||state.mode!=='real'||state.route||state.dragItems||draggingStair) return false
    if(fresh.version!==photoVersion) {photo?.dispose();photo=photoInfo=photoWait=null;photoVersion=fresh.version}
    if(!photoInfo) {
      const asked=photoInfo=photoManifest().then(info=>{if(photoInfo===asked){photoInfo=info||{sets:[]};redraw()}})
      return false
    }
    if(!photoInfo.sets?.length) return false
    const host=active||rooms.find(r=>r.level===topLevel&&fresh.has(r.data.id)&&photoInfo.sets.some(s=>r.data.id in s.rooms))
    const id=host?.data.id
    photo??=photoWalk({renderer,info:photoInfo,failed(err){if(!disposed){console.error(err);redraw()}}})
    if(!id||!fresh.has(id)||!photo.covers(id)||(state.sunlight?!photo.follows(id):state.lighting==='night'&&!photo.dims(id))) return false
    const usable=photo.ready(id),loading=photo.loading
    if(loading&&loading!==photoWait) {photoWait=loading;loading.then(redraw,redraw)}
    if(!usable) return false
    const level=host.level,open=active?smoothstep(travel,.6,.98):0
    const cuts=open===1?[]:rooms.filter(r=>r.level===level).map(r=>{
      const box=[r.bounds.x,r.bounds.z,r.bounds.maxX,r.bounds.maxZ],h=r.data.height
      // Above a terrace the cut stays under the eaves of the roof next to it, or a piece of that roof is left hanging.
      if(['courtyard','terrace'].includes(r.data.kind)) {const cut=r.elev+Math.min(h+.6,2.82);return {box,sill:cut,top:cut}}
      // Facade walls stand outside the room but are cut with it.
      return {box,wall:.4,sill:r.elev+lerp(Math.min(.72,h*.38),h+.6,open),top:r.elev+h+lerp(-(r.data.ceiling?.drop||0)-.1,.6,open)}
    })
    const under=show=>{
      const seen=[...rooms.map(r=>[r.root,r.level]),...customWalls.map(w=>[w.root,w.level])].map(([root,lv])=>[root,root.visible,lv])
      for(const [root,was,lv] of seen) root.visible=was&&lv<level
      const dim=state.lighting==='night'&&!state.sunlight?.08:1,lamps=[[sky,sky.intensity],[sun,sun.intensity]],env=scene.environmentIntensity
      for(const [l,v] of lamps) l.intensity=v*dim
      scene.environmentIntensity=env*dim
      show()
      for(const [l,v] of lamps) l.intensity=v
      scene.environmentIntensity=env
      for(const [root,was] of seen) root.visible=was
    }
    const light=id=>roomBalance({down:1,cove:1,main:1,...photo.bakedAt(id),k:(photo.bakedAt(id)?.k||3000)*(state.kelvin||3000)/3000},{down:1,cove:1,main:1,k:3000,...photo.bakedAt(id)},{kelvinToColor})
    if(photo.draw(camera,id,{scene,movers,light:{night:state.lighting==='night',room:light,sun:photoStudy(state.sunlight)},
      above:cuts.length?{cuts,under,background:paper.copy(scene.background).multiplyScalar(state.lighting==='night'&&!state.sunlight?.12:1.15)}:null})) redraw()
    return true
  }
  function toggleCabinet(id,focus=false) {
    const entry=itemHolders.get(id)
    if (!entry?.cabinet) return false
    if(focus) {
      const view=cabinetView(lookup.get(entry.roomId).data,entry.item)
      if(view) jumpToCamera(view)
    }
    const c=entry.cabinet
    c.target=c.target?0:1
    c.time=performance.now()
    c.lastRisk=''
    redraw()
    return true
  }
  function animateCabinets(now) {
    let pending=false
    for(const {cabinet:c,item,roomId} of itemHolders.values()) {
      if(!c) continue
      if(c.front.map!==c.wood.map) {
        c.front.copy(c.wood)
        c.front.needsUpdate=true
      }
      if(c.progress===c.target) continue
      const dt=state.reduced?1:Math.max(.01,(now-c.time)/650)
      c.time=now
      c.progress=clamp(c.progress+(c.target?dt:-dt),0,1)
      const f=smoothstep(c.progress,0,1)
      for(const [key,pivot] of c.groups) {
        if(key==='drawer') pivot.position.z=f*item.cabinet.travel/1000
        if(key==='left'||key==='right') pivot.rotation.y=(key==='left'?-1:1)*f*Math.PI/2
      }
      const issues=f?cabinetReview(project,lookup.get(roomId).data,item,f).issues:[]
      const risk=issues.join(' · ')
      c.front.emissive.setHex(risk?0x8d1e04:0)
      if(risk && risk!==c.lastRisk) onNotice?.(item.name+' · '+risk)
      else if(!risk && c.progress===1) onNotice?.(item.name+' · 已展开，未发现扫掠干涉')
      c.lastRisk=risk
      if(c.progress!==c.target) pending=true
    }
    if(pending) redraw()
  }

  function kelvinToColor(k) {
    const temp = clamp(Number(k) || 3500, 2000, 6500) / 100
    let r = 255
    let g = temp <= 66
      ? 99.4708025861 * Math.log(temp) - 161.1195681661
      : 288.1221695283 * Math.pow(temp - 60, -0.0755148492)
    let b = temp >= 66
      ? 255
      : temp <= 19
        ? 0
        : 138.5177312231 * Math.log(temp - 10) - 305.0447927307
    if (temp > 66) r = 329.698727446 * Math.pow(temp - 60, -0.1332047592)
    // 针对建筑室内材质适度柔化极端饱和度，保证 2000K 暖而不脏、6500K 清而不青
    const col = new THREE.Color(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255)
    return col.lerp(new THREE.Color(0xffffff), 0.14)
  }

  function lightInterior() {
    const modeL = state.lighting || 'day'
    const kelvin = Number.isFinite(state.kelvin)
      ? clamp(state.kelvin, 2000, 6500)
      : (modeL === 'warm2700' ? 2700 : modeL === 'cool4000' ? 4000 : 3500)
    const lampColor = kelvinToColor(kelvin)
    const lampCol = lampColor.getHex()
    const warmFactor = clamp((4500 - kelvin) / 2500, 0, 1)
    const bgDay = tones.dayBackdrop.clone().lerp(lampColor, 0.14)
    const sunDay = tones.noon.clone().lerp(lampColor, 0.44)
    scene.background.lerpColors(tones.nightBackdrop, bgDay, light)
    if (envRT) scene.environmentIntensity = lerp(0.18, lerp(0.49, 0.36, warmFactor), light)
    exterior?.set(state.mode === 'real' ? light : 0, 1)
    sky.intensity = lerp(1.05, lerp(2.18, 1.82, warmFactor), light)
    sun.color.lerpColors(tones.dusk, sunDay, light)
    sun.intensity = lerp(1.4, lerp(1.98, 1.80, warmFactor), light)
    const study = state.sunlight, glow = study ? study.dark * 100 : 0
    for(const r of rooms) r.lightRig(r===active && travel>.94 && state.mode==='real' && !state.route,lampCol,study?study.day:light,study?{down:glow,cove:glow,main:glow,beam:0}:undefined)
    lamp.color.copy(lampColor)
    lamp.intensity = 0
    if (active) {
      lamp.position.copy(active.center)
      lamp.position.y = active.elev + active.data.height - 0.18
      const inside = smoothstep(travel, 0.45, 1)
      lamp.intensity = lerp(4.0, lerp(0.78, 2.35, warmFactor), light) * inside
      if (active.data._ceiling?.length) {
        // 藏光空间：压低均匀环境光，让边吊与踏步的光成为主角。补光放低，天花不留灯斑
        lamp.position.y = active.elev + active.data.height * 0.5
        lamp.intensity *= 0.42
        sky.intensity *= lerp(1, 0.62, inside)
        sun.intensity *= lerp(1, 0.78, inside)
        if (envRT) scene.environmentIntensity *= lerp(1, 0.8, inside)
        sky.color.copy(skyTone).lerp(lampColor, 0.34 * inside)
      } else sky.color.copy(skyTone)
    } else {
      sky.color.copy(skyTone)
    }
    followSun(study?.direction)
    if (!study) return
    scene.background.set(study.backdrop)
    exterior?.set(0, 1)
    if (envRT) scene.environmentIntensity = 0.05 + 0.27 * study.day
    sky.color.copy(skyTone)
    sky.intensity = 0.14 + 1.0 * study.day
    sun.color.set(study.sun)
    sun.intensity = 4.2 * study.direct
    lamp.intensity = active ? 2.6 * study.dark * smoothstep(travel, 0.45, 1) : 0
  }

  function drawFrame(now) {
    const arrived = journey.step(now)
    travel = journey.value
    if (arrived && travel === 0) {
      active = null
      if (target) travelTo(target, false)
    }
    daylight.step(now)
    light = daylight.value
    if (glide) {
      const t = smoothstep(now, glide.start, glide.start + glide.duration)
      interior.eyeX = lerp(glide.fromX, glide.toX, t)
      interior.eyeY = lerp(glide.fromY, glide.toY, t)
      interior.eyeZ = lerp(glide.fromZ, glide.toZ, t)
      if (glide.yawDelta) interior.yaw = glide.fromYaw + glide.yawDelta * t
      if (t >= 1) glide = null
    }
    if (rippleAnim) {
      const rt = (now - rippleAnim.start) / rippleAnim.duration
      if (rt >= 1) {
        rippleAnim = null
        rippleMesh.visible = false
      } else {
        rippleMesh.visible = true
        const sc = 0.55 + rt * 1.45
        rippleMesh.scale.set(sc, sc, 1)
        rippleMat.opacity = (1 - rt) * 0.88
      }
    }
    if (footGroup.visible && hoverWalk && !state.reduced) {
      const pulse = 1 + 0.045 * Math.sin(now * 0.0065)
      footGroup.scale.set(pulse, 1, pulse)
    }
    if (heldWalk.size && !journey.busy && !glide) {
      const dt = Math.min(0.05, lastWalkTime ? Math.max(0.004, (now - lastWalkTime) / 1000) : 0.016)
      lastWalkTime = now
      if (active && travel > 0.5) {
        const step = 3.0 * dt, stood = active.elev + raised(active, interior.eyeX, interior.eyeZ)
        const fwdX = -Math.sin(interior.yaw), fwdZ = -Math.cos(interior.yaw)
        const rightX = Math.cos(interior.yaw), rightZ = -Math.sin(interior.yaw)
        if (heldWalk.has('KeyW')) { interior.eyeX += fwdX * step; interior.eyeZ += fwdZ * step }
        if (heldWalk.has('KeyS')) { interior.eyeX -= fwdX * step; interior.eyeZ -= fwdZ * step }
        if (heldWalk.has('KeyD')) { interior.eyeX += rightX * step; interior.eyeZ += rightZ * step }
        if (heldWalk.has('KeyA')) { interior.eyeX -= rightX * step; interior.eyeZ -= rightZ * step }
        const env = floorEnvelope(active.level)
        interior.eyeX = clamp(interior.eyeX, env.minX, env.maxX)
        interior.eyeZ = clamp(interior.eyeZ, env.minZ, env.maxZ)
        const crossed = findRoomAt(interior.eyeX, interior.eyeZ, active.level)
        // 走上台阶或跨进不同标高的房间时，视线跟着脚下升降。
        const ground = crossed || active
        interior.eyeY += ground.elev + raised(ground, interior.eyeX, interior.eyeZ) - stood
        if (crossed && crossed !== active) {
          active = target = crossed
          interior.eyeY = clamp(interior.eyeY, crossed.elev + 0.35, crossed.elev + headroom(crossed))
          rebuildPortals(crossed)
          moved(crossed, 'walk')
        }
        const minY = active.elev + 0.35
        const maxY = active.elev + headroom(active)
        if (heldWalk.has('KeyE')) {
          interior.eyeY = Math.min(maxY, interior.eyeY + 1.25 * dt)
          if (interior.eyeY >= maxY - 0.02 && now >= floorHold.cooldownUntil) {
            if (floorHold.dir !== 1) { floorHold.dir = 1; floorHold.since = now }
            else if (now - floorHold.since > 260) stepFloor(1)
          }
        } else if (heldWalk.has('KeyQ')) {
          interior.eyeY = Math.max(minY, interior.eyeY - 1.25 * dt)
          if (interior.eyeY <= minY + 0.02 && now >= floorHold.cooldownUntil) {
            if (floorHold.dir !== -1) { floorHold.dir = -1; floorHold.since = now }
            else if (now - floorHold.since > 260) stepFloor(-1)
          }
        } else {
          floorHold.dir = 0
        }
      } else {
        const panStep = Math.max(3.5, extent * 0.25) * dt / orbit.zoom
        const fwdX = -Math.sin(orbit.yaw), fwdZ = -Math.cos(orbit.yaw)
        const rightX = Math.cos(orbit.yaw), rightZ = -Math.sin(orbit.yaw)
        if (heldWalk.has('KeyW')) { orbit.panX += fwdX * panStep; orbit.panZ += fwdZ * panStep }
        if (heldWalk.has('KeyS')) { orbit.panX -= fwdX * panStep; orbit.panZ -= fwdZ * panStep }
        if (heldWalk.has('KeyD')) { orbit.panX += rightX * panStep; orbit.panZ += rightZ * panStep }
        if (heldWalk.has('KeyA')) { orbit.panX -= rightX * panStep; orbit.panZ -= rightZ * panStep }
        if (heldWalk.has('KeyE')) zoomBy(1 + 0.9 * dt)
        if (heldWalk.has('KeyQ')) zoomBy(1 / (1 + 0.9 * dt))
        const maxPan = extent * 0.75
        orbit.panX = clamp(orbit.panX, -maxPan, maxPan)
        orbit.panZ = clamp(orbit.panZ, -maxPan, maxPan)
      }
    } else {
      lastWalkTime = 0
    }
    const blending = surfaces.advance(now, state.reduced)
    syncCameras()
    lightInterior()
    renderer.shadowMap.autoUpdate = !state.sunlight
    // Inside a room the photo casts its own shadows.
    if (state.sunlight && !(active && photoShown)) castWholeHouse()
    const topLevel = state.level != null ? state.level : Math.max(...rooms.map(r => r.level))
    for (const room of rooms) {
      const visibleFloor = active ? true : (state.level == null || room.level <= state.level)
      room.root.visible = visibleFloor
      const isLowerStory = !active && room.level < topLevel
      // 进入室内漫游时同步升起所有房间的墙体与天花，穿门/跨区漫游无割裂感
      room.section(active ? travel : 0, isLowerStory)
      pinLabel(room.marker, room.center, camera,
        visibleFloor && !active && !state.route && room.level === topLevel)
    }
    for (const cw of customWalls) {
      const vis = active ? true : (state.level == null || cw.level <= state.level)
      cw.root.visible = vis
      if (vis) {
        const isLower = !active && cw.level < topLevel
        const sillCut = Math.min(0.72, cw.height * 0.45)
        const cutH = (isLower || active) ? lerp(sillCut, cw.height, isLower ? 1 : smoothstep(travel, 0.55, 0.94)) : sillCut
        for (const p of cw.sectionParts) {
          const topY = Math.min(p.y1, cutH)
          const sh = topY - p.y0
          p.mesh.visible = sh > 0.01
          if (p.mesh.visible) {
            p.mesh.scale.y = sh
            p.mesh.position.y = p.y0 + sh / 2
          }
        }
      }
    }
    const showPortals = Boolean(active && travel > 0.85 && !state.route && !state.dragItems)
    if (showPortals && portalForRoomId !== active.data.id) rebuildPortals(active)
    const placedPortals = []
    for (const p of activePortals) {
      if (!showPortals) {
        p.el.hidden = true
        p.el.style.display = 'none'
        continue
      }
      const proj = p.pos.clone().project(camera)
      const inFront = proj.z >= -1 && proj.z <= 1
      const inFrame = Math.abs(proj.x) <= 0.93 && Math.abs(proj.y) <= 0.9
      if (!inFront || !inFrame) {
        p.el.hidden = true
        p.el.style.display = 'none'
        continue
      }
      let sx = (proj.x + 1) * width / 2
      let sy = (1 - proj.y) * height / 2
      for (const prev of placedPortals) {
        if (Math.abs(sx - prev.x) < 118 && Math.abs(sy - prev.y) < 34) sy = prev.y - 36
      }
      sy = clamp(sy, 44, height - 34)
      placedPortals.push({ x: sx, y: sy })
      p.el.style.left = sx + 'px'
      p.el.style.top = sy + 'px'
      p.el.hidden = false
      p.el.style.display = ''
    }
    animateCabinets(now)
    photoShown=drawPhoto(topLevel)
    if(photoShown) { /* drawn */ }
    else if(state.ao && camera.isPerspectiveCamera && travel>.98 && state.mode==='real' && !state.route && !aoFailed && renderer.extensions.has('EXT_color_buffer_float')) {
      try {
        post??=ambientPass(renderer,scene,camera)
        post.draw(width,height)
      } catch(error) {
        aoFailed=true
        renderer.setRenderTarget(null)
        scene.overrideMaterial=null
        onNotice?.('环境光遮蔽不可用，已恢复普通渲染。')
        renderer.render(scene,camera)
      }
    } else renderer.render(scene, camera)
    const fieldSettling = Boolean(active && travel >= 0.98 && Math.abs(interior.field - idealField(active) / interior.zoom) > 0.002)
    if (blending || journey.busy || daylight.busy || glide || rippleAnim || heldWalk.size || fieldSettling) redraw()
  }

  // 高分屏最多按两倍渲染，总像素不超过四百万。
  function fitCanvas() {
    if (closeTour) return
    width = host.clientWidth || 1
    height = host.clientHeight || 1
    const sharpness = [window.devicePixelRatio || 1, 2, Math.sqrt(4e6 / (width * height))]
    renderer.setPixelRatio(Math.min(...sharpness))
    renderer.setSize(width, height, false)
    redraw()
  }
  const sizeWatcher = new ResizeObserver(fitCanvas)
  sizeWatcher.observe(host)
  fitCanvas()

  const ray = new THREE.Raycaster()
  let draggingStair = null
  const buildings = Array.from(rooms, room => room.root)
  // 楼梯电梯与其他物体中离视点最近的一个是楼梯时，返回命中点
  function hitStair(e) {
    if (!stairGroups.length || !onStairSelect) return null
    setRayFromEvent(e)
    const hit = ray.intersectObjects([...stairGroups, ...buildings], true).find(({ object }) => {
      for (let o = object; o; o = o.parent) if (!o.visible) return false
      return true
    })
    for (let o = hit?.object; o; o = o.parent) if (stairGroups.includes(o)) return hit
    return null
  }
  function openRoomAt(event) {
    if (journey.busy) return
    if (active && travel > 0.85 && !state.dragItems && !state.route) {
      setRayFromEvent(event)
      const first=ray.intersectObjects(buildings,true).find(({object})=>{
        if (object.userData.isGlass) return false
        for(let o=object;o;o=o.parent) if(!o.visible) return false
        return object.isMesh
      })
      if(first && toggleCabinet(first.object.userData.rcItemId)) return
      const targetHit = raycastFloorTarget(event)
      if (targetHit) {
        const { point, room: rm, dist } = targetHit
        const lift = raised(rm, point.x, point.z), toY = rm.elev + lift + eyeHeight(rm)
        rippleMesh.position.set(point.x, rm.elev + lift + 0.022, point.z)
        rippleAnim = { start: performance.now(), duration: 420 }
        const changed = rm !== active
        startGlideTo(rm, point.x, toY, point.z, changed ? 'walk' : 'move', {
          duration: clamp(dist * 105 + 160, 260, 620),
          silent: !changed
        })
      }
      return
    }
    if (hitStair(event)) return onStairSelect?.()
    if (active) return
    setRayFromEvent(event)
    for (const { object } of ray.intersectObjects(buildings, true)) {
      if (object.visible && hits.has(object)) return onRoom(hits.get(object))
    }
  }

  // 俯视与室内各有自己的角度和缩放范围；室内抬头方向与俯视相反。
  const limits = {
    overview: { tilt: [0.31, 1.49], zoom: [0.52, 3.2], tiltSign: 1 },
    indoor: { tilt: [-1.32, 1.32], zoom: [0.83, 2.35], tiltSign: -1 }
  }
  const currentView = () => active ? [interior, limits.indoor] : [orbit, limits.overview]
  function orbitBy(dx, dy) {
    const [view, limit] = currentView()
    view.yaw -= dx
    view.tilt = clamp(view.tilt + limit.tiltSign * dy, ...limit.tilt)
    redraw()
  }
  function zoomBy(factor) {
    const [view, limit] = currentView()
    view.zoom = clamp(factor * view.zoom, ...limit.zoom)
    redraw()
  }

  const gestures = createGestures()
  let draggingItem = null
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const dragHit = new THREE.Vector3()
  function setRayFromEvent({ clientX, clientY }) {
    const { left, top, width: w, height: h } = canvas.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2((clientX - left) / w * 2 - 1, 1 - (clientY - top) / h * 2), camera)
  }
  listen(canvas, 'pointerdown', e => {
    if (journey.busy || e.button) return
    canvas.setPointerCapture(e.pointerId)
    if (state.dragItems && itemHolders.size && gestures.idle) {
      setRayFromEvent(e)
      const roots = [...itemHolders.values()].map(v => v.holder)
      const hit = ray.intersectObjects(roots, true).find(({ object }) => object.visible && object.userData.rcItemId)
      if (hit) {
        const entry = itemHolders.get(hit.object.userData.rcItemId)
        if (entry) {
          dragPlane.constant = -entry.elev
          if (ray.ray.intersectPlane(dragPlane, dragHit)) {
            highlightItem(entry.item.id)
            draggingItem = {
              pointerId: e.pointerId,
              entry,
              offsetX: entry.bounds.x + entry.holder.position.x - dragHit.x,
              offsetZ: entry.bounds.z + entry.holder.position.z - dragHit.z
            }
            canvas.style.cursor = 'move'
            return
          }
        }
      }
    }
    const stairHit = state.dragItems && gestures.idle && onStairMove ? hitStair(e) : null
    if (stairHit) {
      dragPlane.setFromNormalAndCoplanarPoint(THREE.Object3D.DEFAULT_UP, stairHit.point)
      draggingStair = { pointerId: e.pointerId, start: stairHit.point.clone(), dx: 0, dz: 0 }
      canvas.style.cursor = 'move'
      return
    }
    gestures.press(e)
    canvas.style.cursor = 'grabbing'
  })
  listen(canvas, 'pointermove', e => {
    if (draggingStair?.pointerId === e.pointerId) {
      setRayFromEvent(e)
      if (ray.ray.intersectPlane(dragPlane, dragHit)) {
        const { start } = draggingStair
        draggingStair.dx = Number((dragHit.x - start.x).toFixed(2))
        draggingStair.dz = Number((dragHit.z - start.z).toFixed(2))
        for (const grp of stairGroups) grp.position.set(draggingStair.dx, 0, draggingStair.dz)
        redraw()
      }
      return
    }
    if (draggingItem && draggingItem.pointerId === e.pointerId) {
      setRayFromEvent(e)
      if (ray.ray.intersectPlane(dragPlane, dragHit)) {
        const { entry, offsetX, offsetZ } = draggingItem
        const baseSz = entry.item.size || [0.9, 0.8, 0.9]
        const sc = entry.item.scale || [1, 1, 1]
        const ry = entry.item.rotation?.[1] || 0
        const hx = Math.min(entry.bounds.width * 0.46, (Math.abs(Math.cos(ry)) * baseSz[0] * sc[0] + Math.abs(Math.sin(ry)) * baseSz[2] * sc[2]) * 0.5 + 0.04)
        const hz = Math.min(entry.bounds.depth * 0.46, (Math.abs(Math.sin(ry)) * baseSz[0] * sc[0] + Math.abs(Math.cos(ry)) * baseSz[2] * sc[2]) * 0.5 + 0.04)
        let lx = clamp(dragHit.x + offsetX - entry.bounds.x, hx, Math.max(hx, entry.bounds.width - hx))
        let lz = clamp(dragHit.z + offsetZ - entry.bounds.z, hz, Math.max(hz, entry.bounds.depth - hz))
        // 距墙 16cm 内自动贴墙磁吸对齐
        if (Math.abs(lx - hx) < 0.16) lx = hx
        else if (Math.abs(lx - (entry.bounds.width - hx)) < 0.16) lx = entry.bounds.width - hx
        if (Math.abs(lz - hz) < 0.16) lz = hz
        else if (Math.abs(lz - (entry.bounds.depth - hz)) < 0.16) lz = entry.bounds.depth - hz
        lx = Number(lx.toFixed(2))
        lz = Number(lz.toFixed(2))
        if (!fits(lookup.get(entry.roomId).data, { ...entry.item, position:[lx,entry.item.position[1],lz] })) return
        entry.holder.position.x = lx
        entry.holder.position.z = lz
        entry.item.position[0] = Number(lx.toFixed(2))
        entry.item.position[2] = Number(lz.toFixed(2))
        selHelper.setFromObject(entry.holder)
        redraw()
      }
      return
    }
    if (!gestures.has(e.pointerId)) {
      // 悬停地板时投影 3D 脚印光圈与目的地提示（类似贝壳 VR / Matterport 漫游）
      const floorHit = raycastFloorTarget(e)
      if (floorHit) {
        hoverWalk = floorHit
        const { point, room: rm } = floorHit
        footGroup.position.set(point.x, rm.elev + 0.018, point.z)
        footGroup.rotation.y = Math.atan2(-(point.x - interior.eyeX), -(point.z - interior.eyeZ))
        footMat.color.setHex(rm !== active ? 0xffe4ad : 0xffffff)
        footGroup.visible = true
        canvas.style.cursor = 'pointer'
        const hb = host.getBoundingClientRect()
        walkTip.innerHTML = footSvg
        const tSpan = document.createElement('span')
        tSpan.textContent = rm !== active ? `点击步入 · ${rm.data.name}` : '点击走到这里'
        walkTip.append(tSpan)
        walkTip.classList.toggle('cross', rm !== active)
        walkTip.style.left = clamp(e.clientX - hb.left, 64, Math.max(64, width - 64)) + 'px'
        walkTip.style.top = Math.max(24, e.clientY - hb.top - 22) + 'px'
        walkTip.hidden = false
        redraw()
      } else {
        clearFloorHover()
      }
      return
    }
    if (journey.busy) return
    clearFloorHover()
    const { scale, dx, dy } = gestures.move(e)
    if (scale) zoomBy(scale)
    else if (dx !== undefined) orbitBy(dx * 0.006, dy * 0.006)
  })
  listen(canvas, 'pointerleave', clearFloorHover)
  function endGesture(e) {
    if (draggingStair?.pointerId === e.pointerId) {
      const { dx, dz } = draggingStair
      draggingStair = null
      canvas.style.cursor = 'grab'
      for (const grp of stairGroups) grp.position.set(0, 0, 0)
      redraw()
      if (Math.hypot(dx, dz) > 0.04 && e.type !== 'pointercancel') onStairMove?.(dx, dz)
      else onStairSelect?.()
      return
    }
    if (draggingItem && draggingItem.pointerId === e.pointerId) {
      const { entry } = draggingItem
      draggingItem = null
      canvas.style.cursor = 'grab'
      onItemMove?.(entry.item.id, entry.item.position[0], entry.item.position[2])
      return
    }
    const tapped = gestures.lift(e.pointerId)
    if (gestures.idle) canvas.style.cursor = 'grab'
    if (tapped && e.type === 'pointerup') openRoomAt(e)
  }
  listen(canvas, 'pointerup', endGesture)
  listen(canvas, 'pointercancel', endGesture)
  listen(canvas, 'lostpointercapture', endGesture)
  // 滚轮可能按像素、行或页计量，统一折算成像素。
  const wheelUnit = { [WheelEvent.DOM_DELTA_LINE]: () => 16, [WheelEvent.DOM_DELTA_PAGE]: () => height }
  listen(canvas, 'wheel', e => {
    e.preventDefault()
    if (journey.busy) return
    const pixels = e.deltaY * (wheelUnit[e.deltaMode]?.() ?? 1)
    zoomBy(Math.exp(clamp(pixels, -170, 170) * -0.0016))
  })
  listen(window, 'keydown', e => {
    if (host.hidden || e.altKey || e.ctrlKey || e.metaKey) return
    const tag = document.activeElement?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return
    if (document.querySelector('dialog[open]')) return
    const code = e.code
    // 使用 e.code 保证 macOS 中文输入法状态下按 WASD / QE / FC / [] / R 依然丝滑响应，且无需先点画布聚焦
    if (walkCodes.has(code)) {
      e.preventDefault()
      setWalkKey(code, true)
      return
    }
    if (code === 'KeyF' || code === 'PageUp') {
      e.preventDefault()
      if (!e.repeat) stepFloor(1)
      return
    }
    if (code === 'KeyC' || code === 'PageDown') {
      e.preventDefault()
      if (!e.repeat) stepFloor(-1)
      return
    }
    if (code === 'BracketLeft') {
      e.preventDefault()
      if (!e.repeat) stepRoom(-1)
      return
    }
    if (code === 'BracketRight') {
      e.preventDefault()
      if (!e.repeat) stepRoom(1)
      return
    }
    if (journey.busy) return
    if (state.dragItems && selectedItemId && (code === 'KeyR' || e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault()
      onItemKeyAction?.(selectedItemId, code === 'KeyR' ? 'rotate' : 'delete')
      return
    }
    if (document.activeElement !== canvas) return
    const turnStep = { ArrowLeft: [-0.09, 0], ArrowRight: [0.09, 0], ArrowUp: [0, -0.07], ArrowDown: [0, 0.07] }[e.key]
    const zoomStep = { '+': 1.12, '=': 1.12, '-': 1 / 1.12 }[e.key]
    if (!turnStep && !zoomStep) return
    e.preventDefault()
    if (turnStep) orbitBy(...turnStep)
    else zoomBy(zoomStep)
  })
  listen(window, 'keyup', e => {
    setWalkKey(e.code, false)
  })
  listen(window, 'blur', () => {
    heldWalk.clear()
    lastWalkTime = 0
    floorHold.dir = 0
    onKeysChange?.(heldWalk)
  })
  listen(canvas, 'webglcontextlost', e => {
    // 阻止默认行为后浏览器才会尝试恢复。
    e.preventDefault()
    onError('显卡暂时不可用，画面已暂停，恢复后会自动继续。')
  })
  listen(canvas, 'webglcontextrestored', redraw)

  /** 立即重画并导出 PNG。绘图缓冲不保留，必须和绘制在同一个任务里读取。 */
  function snapshot() {
    if (disposed) throw new Error('三维视图已关闭，无法导出图片。')
    drawFrame(performance.now())
    return canvas.toDataURL()
  }

  function dispose() {
    if (disposed) return
    closeTour?.()
    disposed = true
    exterior?.dispose()
    photo?.dispose()
    lifetime.abort()
    sizeWatcher.disconnect()
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame)
    for (const { setGrey, marker } of rooms) {
      // 先还原真实材质，否则只会释放到白模材质。
      setGrey(false)
      marker.remove()
    }
    walkTip.remove()
    portalLayer.remove()
    footTex.dispose()
    rippleTex.dispose()
    // 外立面材质是一组嵌套对象（含栏杆样式字符串），只释放其中的材质。
    const loose = [...Object.values(palette), ...Object.values(palette.facade || {})].filter(m => m?.isMaterial)
    releaseScene(scene, loose, new Set(rooms.flatMap(room => Object.values(room.materials))))
    modelCache.clear()
    if (envRT) { envRT.dispose(); envRT = null }
    sun.shadow.dispose()
    surfaces.dispose()
    post?.dispose()
    canvas.remove()
    renderer.dispose()
  }

  function registerMaterial(item) {
    if (!disposed) surfaces.register(item)
  }

  function updateItemTransform(item) {
    if (disposed || !item) return
    const entry = itemHolders.get(item.id)
    if (!entry) return
    entry.holder.position.set(...item.position)
    if (item.rotation) entry.holder.rotation.set(...item.rotation)
    entry.item=item
    if (item.scale && !entry.cabinet) entry.holder.scale.set(...item.scale)
    if (selectedItemId === item.id && selHelper.visible) selHelper.setFromObject(entry.holder)
    redraw()
  }

  function captureCamera() {
    if (disposed) return null
    syncCameras()
    const pos = camera.position.clone()
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    const dist = active ? Math.max(2.5, active.bounds.depth * 0.55) : Math.max(6, pos.distanceTo(center))
    const tgt = active ? pos.clone().addScaledVector(dir, dist) : center.clone()
    const fov = camera.isPerspectiveCamera ? Math.round(camera.fov) : 48
    return {
      room: active?.data?.id || null,
      position: [Number(pos.x.toFixed(2)), Number(pos.y.toFixed(2)), Number(pos.z.toFixed(2))],
      target: [Number(tgt.x.toFixed(2)), Number(tgt.y.toFixed(2)), Number(tgt.z.toFixed(2))],
      fov: clamp(fov, 24, 90)
    }
  }

  function jumpToCamera(cam) {
    if (disposed || !cam || !Array.isArray(cam.position) || !Array.isArray(cam.target)) return false
    const [px, py, pz] = cam.position
    const [tx, ty, tz] = cam.target
    const hostRoom = lookup.get(cam.room) || rooms.find(rm =>
      px >= rm.bounds.x - 0.25 && px <= rm.bounds.maxX + 0.25 &&
      pz >= rm.bounds.z - 0.25 && pz <= rm.bounds.maxZ + 0.25 &&
      py >= rm.elev - 0.25 && py <= rm.elev + rm.data.height + 0.25
    ) || rooms[0]
    if (!hostRoom) return false
    active = target = hostRoom
    travel = 1
    journey.jump(1)
    glide = null
    interior.eyeX = px
    interior.eyeY = py
    interior.eyeZ = pz
    interior.field = idealField(hostRoom)
    const dx = tx - px, dy = ty - py, dz = tz - pz
    interior.yaw = Math.atan2(-dx, -dz)
    interior.tilt = clamp(Math.atan2(-dy, Math.max(0.05, Math.hypot(dx, dz))), -0.62, 0.65)
    interior.field = THREE.MathUtils.degToRad(clamp(cam.fov || 55, 15, 120))
    interior.zoom = idealField(hostRoom)/interior.field
    rebuildPortals(hostRoom)
    clearFloorHover()
    redraw()
    return hostRoom.data.id
  }

  function startExperience(id,scheme,commit,quality,sunlight) {
    if(closeTour||disposed) return
    // The walk loads its own copy; keep one in memory at a time.
    photo?.dispose();photo=null;photoWait=null
    heldWalk.clear()
    clearFloorHover()
    for(const r of rooms) {r.root.visible=true;r.section(1,true)}
    for(const g of stairGroups) g.visible=true
    for(const w of customWalls) {
      w.root.visible=true
      for(const p of w.sectionParts) {
        p.mesh.visible=true;p.mesh.position.y=(p.y1+p.y0)/2;p.mesh.scale.y=p.y1-p.y0
      }
    }
    if(state.sunlight) sun.color.copy(tones.noon)
    const finish=()=>{closeTour=null;state={...state,sunlight:sunlight?.value()||null};fitCanvas();redraw()}
    try {
      closeTour=immerse({p:project,exterior,rooms,scene,renderer,canvas,id,sky,sun,lamp,kelvinToColor,itemHolders,toggleCabinet,animateCabinets,finish,
        initial:{scheme,commit,quality,walkMaps:(source.render?.walkMaps||[]).filter(entry=>{
          const room=source.rooms.find(r=>r.id===entry.room)
          return room && walkSignature(source,room,entry.bakeSize)===entry.signature
        }),night:state.lighting==='night',kelvin:state.kelvin,sunlight,followSun}})
    } catch(err) {finish();onNotice?.(err.message);console.error(err)}
  }
  return { startExperience, update, toggleCabinet, registerMaterial, updateItemTransform, captureCamera, jumpToCamera, setWalkKey, stepFloor, stepRoom, snapshot, dispose }
}
