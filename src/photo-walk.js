// Photoreal walk. Cycles light is baked per texel or per vertex; albedo, reflections and the grade run live.
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { photoSun } from './sunlight.js'
import { packedStore } from './photo-packed.js'
import { roomBounds, roomElevation } from './geometry.js'

// Relative to this file, so a client package works under any address.
const root = new URL('../photo/', import.meta.url).href, PARTS = 40, BODIES = 8, LAMPS = 4, SWITCHED = 8, CUTS = 12, SHADOW = 4096, STILL = 48
const RAD = Math.PI / 180
// Radiance the bake gives lamp globes and light strips.
const GLOBE = 16, STRIP = 45

/** Unit vector towards the sun in project axes, from [azimuth, altitude] in degrees. Azimuth 0 is up on the plan. */
export const sunVector = ([azimuth, altitude]) => {
  const flat = Math.cos(altitude * RAD)
  return new T.Vector3(Math.sin(azimuth * RAD) * flat, Math.sin(altitude * RAD), -Math.cos(azimuth * RAD) * flat)
}

/** How much of each baked bounce belongs to a sun standing at `at`. Exact on a baked direction, smooth in between. */
export function sunWeights(baked, at) {
  const near = baked.map(d => Math.max(1e-5, d.angleTo(at)) ** -4), sum = near.reduce((a, b) => a + b, 0)
  return near.map(w => w / sum)
}

const halton = (i, base) => { let f = 1, v = 0; while (i) { f /= base; v += f * (i % base); i = Math.floor(i / base) } return v }
/** Where frame `n` of a still picture samples each pixel, in pixels from its centre. The first frame is centred. */
export const subpixel = n => n ? [halton(n, 2) - .5, halton(n, 3) - .5] : [0, 0]

/**
 * Counts how long the picture has stood still. `next(values)` gives the number of equal frames before this one,
 * 0 as soon as any value moves. Values are a camera, moving parts and light levels, flattened.
 */
export function stillness() {
  let last = new Float32Array(0), count = 0
  return {
    next(values) {
      let same = values.length === last.length
      if (!same) last = new Float32Array(values.length)
      for (let i = 0; i < values.length; i++) {
        if (Math.abs(values[i] - last[i]) > 1e-5) same = false
        last[i] = values[i]
      }
      return count = same ? count + 1 : 0
    },
    reset() { last = new Float32Array(0); count = 0 }
  }
}

export async function photoManifest() {
  try {
    const res = await fetch(root + 'manifest.json')
    return res.ok ? await res.json() : null
  } catch { return null }
}

async function bytes(file) {
  const res = await fetch(root + file)
  if (!res.ok) throw new Error('照片级漫游素材缺失')
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

async function wholeTexture(info) {
  const data = new Uint32Array(await bytes(info.file)), mips = []
  let w = info.w, h = info.h, at = 0
  for (let i = 0; i < info.levels; i++) {
    mips.push({ data: data.subarray(at, at + w * h), width: w, height: h })
    at += w * h
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1)
  }
  const map = new T.DataTexture(mips[0].data, info.w, info.h, T.RGBFormat, T.UnsignedInt5999Type)
  if (mips.length > 1) map.mipmaps = mips
  map.minFilter = mips.length > 1 ? T.LinearMipmapLinearFilter : T.LinearFilter
  map.magFilter = T.LinearFilter
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}

// The same view under every baked sun direction, one layer each.
async function lightLayers(info) {
  const map = new T.DataArrayTexture(new Uint32Array(await bytes(info.file)), info.w, info.h, info.layers)
  map.format = T.RGBFormat
  map.type = T.UnsignedInt5999Type
  map.minFilter = map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

// Probes are listed by priority. Each one owns an area; the last one covers whatever is left.
const common = count => `
  uniform sampler2D ${Array.from({ length: count }, (_, i) => 'uProbe' + i).join()};
  uniform vec3 uAt[${count}],uBox0[${count}],uBox1[${count}],uArea0[${count}],uArea1[${count}];
  uniform float uSoft[${count}];
  uniform vec3 uDay[${count}],uLit[${count}];
  varying vec3 vWp;
  vec3 boxed(vec3 r,vec3 a,vec3 b,vec3 probe){
    if(any(lessThan(vWp,a-.12))||any(greaterThan(vWp,b+.12))) return r;
    vec3 p=clamp(vWp,a+.01,b-.01);
    vec3 s=vec3(r.x<0.?-1.:1.,r.y<0.?-1.:1.,r.z<0.?-1.:1.)*max(abs(r),vec3(1e-4));
    vec3 f=max((b-p)/s,(a-p)/s);
    return p+r*min(min(f.x,f.y),f.z)-probe;
  }
  float owns(int i){
    vec3 d=min(vWp-uArea0[i],uArea1[i]-vWp);
    return smoothstep(-uSoft[i],uSoft[i],min(min(d.x,d.y),d.z));
  }
  vec3 mirrored(vec3 n,vec3 v,float rough){
    vec3 r=normalize(mix(reflect(-v,n),n,rough*rough*.6)),sum=vec3(0.);
    r=inverseTransformDirection(r,viewMatrix);
    float left=1.,w;
    ${Array.from({ length: count }, (_, i) => `w=${i === count - 1 ? 'left' : `left*owns(${i})`};
    if(w>.002){sum+=w*textureCubeUV(uProbe${i},boxed(r,uBox0[${i}],uBox1[${i}],uAt[${i}]),rough).rgb;left-=w;}`).join('\n    ')}
    return sum;
  }
  // How much of the baked daylight and lamplight this spot receives right now.
  void balance(out vec3 day,out vec3 lamp){
    float left=1.,w;day=lamp=vec3(0.);
    ${Array.from({ length: count }, (_, i) => `w=${i === count - 1 ? 'left' : `left*owns(${i})`};day+=w*uDay[${i}];lamp+=w*uLit[${i}];left-=w;`).join('\n    ')}
  }`

/**
 * A lamp as a glowing capsule, from the outline of its lit part: ends `a` and `b`, radius, and `power`,
 * the light it gives a surface one metre away that faces it. A strip shines downwards only.
 */
export function capsule(box) {
  const size = box.getSize(new T.Vector3()).toArray(), mid = box.getCenter(new T.Vector3()), long = size.indexOf(Math.max(...size))
  const [thin, wide] = size.filter((_, i) => i !== long).sort((a, b) => a - b), length = size[long], strip = length > wide * 3
  const radius = strip ? wide / 2 : length / 2, a = mid.clone(), b = mid.clone()
  if (strip) { a.setComponent(long, mid.getComponent(long) - length / 2 + radius); b.setComponent(long, mid.getComponent(long) + length / 2 - radius) }
  return { a, b, radius: Math.max(radius, thin / 2), half: strip ? length / 2 : 0, power: strip ? STRIP * wide * length / Math.PI : GLOBE * radius * radius }
}

// Doors, drawers and window sashes are moved as baked. A part owns every connected piece of the
// closed model that lies wholly inside its own box, so frames and walls stay where they are.
export function movingParts(uniforms) {
  const slots = new Map(), islands = new WeakMap(), users = new Map(), v = new T.Vector3(), box = new T.Box3()
  const at = new T.Matrix4(), inverse = new T.Matrix4()
  let live

  function piecesOf(mesh) {
    let found = islands.get(mesh)
    if (found) return found
    const { index, attributes: { position } } = mesh.geometry, parent = new Int32Array(position.count).map((_, i) => i)
    const top = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i }
    const n = index ? index.count : position.count, id = index ? i => index.getX(i) : i => i
    for (let i = 0; i < n; i += 3) {
      const a = top(id(i))
      parent[top(id(i + 1))] = a
      parent[top(id(i + 2))] = a
    }
    const order = new Map(), of = new Int32Array(position.count), bounds = []
    for (let i = 0; i < position.count; i++) {
      const k = top(i)
      if (!order.has(k)) { order.set(k, bounds.length); bounds.push(new T.Box3()) }
      bounds[of[i] = order.get(k)].expandByPoint(v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld))
    }
    islands.set(mesh, found = { of, bounds, whole: bounds.reduce((b, c) => b.union(c), new T.Box3()) })
    return found
  }

  // Outline of the live part in its closed position.
  function closedBox(object, rest, grow = [.012, .012, .012]) {
    const local = new T.Box3()
    inverse.copy(object.matrixWorld).invert()
    object.traverse(o => {
      if (!o.isMesh || o.layers.mask & 128 || o.material.visible === false) return
      o.geometry.boundingBox || o.geometry.computeBoundingBox()
      local.union(box.copy(o.geometry.boundingBox).applyMatrix4(at.multiplyMatrices(inverse, o.matrixWorld)))
    })
    return local.isEmpty() ? local : local.expandByVector(v.fromArray(grow)).applyMatrix4(rest)
  }

  function claim(object, rest, info, scene) {
    const i = free(), area = i && closedBox(object, rest, info.grow), slot = { i, count: 0, marks: [] }
    if (!i) return slot // all numbers are in use: try again once something has shut
    slots.set(object, slot)
    if (area.isEmpty()) return slot
    const meshes = []
    scene.traverse(o => { if (o.isMesh && o.userData.baked) meshes.push(o) })
    if (!users.size) for (const m of meshes) users.set(m.geometry, (users.get(m.geometry) || 0) + 1)
    for (const mesh of meshes) {
      mesh.geometry.boundingBox || mesh.geometry.computeBoundingBox()
      if (!box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).intersectsBox(area)) continue
      const { of, bounds } = piecesOf(mesh), mine = bounds.map(b => area.containsBox(b))
      if (!mine.includes(true)) continue
      if (users.get(mesh.geometry) > 1) {
        users.set(mesh.geometry, users.get(mesh.geometry) - 1)
        mesh.geometry = mesh.geometry.clone()
        users.set(mesh.geometry, 1)
      }
      let part = mesh.geometry.getAttribute('part')
      if (!part) mesh.geometry.setAttribute('part', part = new T.BufferAttribute(new Float32Array(of.length), 1))
      for (let i = 0; i < of.length; i++) if (mine[of[i]]) { part.array[i] = slot.i; slot.count++ }
      slot.marks.push([part, mine, of])
      part.needsUpdate = true
      mesh.frustumCulled = false
    }
    if (!slot.count) slot.i = 0
    return slot
  }

  // A number no part holds. When all are taken, one that is shut again gives its number up.
  function free() {
    const held = new Map([...slots].filter(([, s]) => s.i).map(([object, s]) => [s.i, object]))
    for (let i = 1; i < PARTS; i++) if (!held.has(i)) return i
    for (const [i, object] of held) {
      const slot = slots.get(object)
      if (!slot.shut && live.has(object)) continue
      for (const [part, mine, of] of slot.marks) {
        for (let k = 0; k < of.length; k++) if (mine[of[k]] && part.array[k] === i) part.array[k] = 0
        part.needsUpdate = true
      }
      slots.delete(object)
      return i
    }
    return 0
  }

  // Splitting a large mesh into pieces takes a while. Do it one mesh per picture while nothing moves,
  // so that the first time a door opens does not stall.
  let queue = null
  function ahead(movers, scene) {
    queue ??= [...movers]
    const [object, info] = queue.at(-1) || []
    if (!object) return
    let next
    if (object.parent && !slots.has(object)) {
      object.updateWorldMatrix(true, true)
      const area = closedBox(object, new T.Matrix4().multiplyMatrices(object.parent.matrixWorld, info.rest), info.grow)
      if (!area.isEmpty()) scene.traverse(o => {
        if (next || !o.isMesh || !o.userData.baked || islands.has(o)) return
        o.geometry.boundingBox || o.geometry.computeBoundingBox()
        if (box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld).intersectsBox(area)) next = o
      })
    }
    if (next) piecesOf(next)
    else queue.pop()
  }

  return {
    slots,
    // Newly arrived pieces: look again for the parts that were not found before.
    renew() { queue = null; for (const [object, slot] of slots) if (!slot.i) slots.delete(object) },
    update(movers, scene, camera) {
      const bodies = []
      let moving = false
      live = movers || new Map()
      for (const [object, info] of live) {
        const parent = object.parent
        if (!parent) continue
        let slot = slots.get(object)
        object.updateMatrix()
        const e = object.matrix.elements, r = info.rest.elements
        if (e.every((x, i) => Math.abs(x - r[i]) < 1e-5)) {
          if (slot?.i) { slot.shut = true; uniforms.uMove.value[slot.i].identity() }
          continue
        }
        moving = true
        object.updateWorldMatrix(true, true)
        at.multiplyMatrices(parent.matrixWorld, info.rest)
        slot ||= claim(object, at.clone(), info, scene)
        if (!slot.i) continue
        slot.shut = false
        at.multiplyMatrices(parent.matrixWorld, info.rest).invert()
        uniforms.uMove.value[slot.i].multiplyMatrices(object.matrixWorld, at)
        if (info.inside && !bodies.some(b => b[0] === info.inside)) bodies.push([info.inside, info])
      }
      if (movers && !moving) ahead(movers, scene)
      uniforms.uBodies.value = Math.min(BODIES, bodies.length)
      const eye = v.setFromMatrixPosition(camera.matrixWorld)
      for (const [body, info] of bodies) info.body ||= new T.Box3().setFromObject(body)
      bodies.sort((a, b) => a[1].body.distanceToPoint(eye) - b[1].body.distanceToPoint(eye)).slice(0, BODIES).forEach(([, info], i) => {
        uniforms.uBody0.value[i].copy(info.body.min)
        uniforms.uBody1.value[i].copy(info.body.max)
        uniforms.uBodyGlow.value[i] = info.glow?.() || 0
      })
    }
  }
}

// One baked area is kept in memory at a time. While another loads, the caller draws its live view.
export function photoWalk({ renderer, info, failed }) {
  const setOf = id => info.sets.find(s => id in s.rooms), broken = new Set()
  let current, waiting
  return {
    covers: id => !!setOf(id),
    // Night and dimming need lamplight baked apart from the sunset.
    dims: id => !!setOf(id)?.lamp,
    // The sun moves only in areas baked with one bounce per direction.
    follows: id => !!setOf(id)?.suns,
    bakedAt: id => setOf(id)?.rooms[id].light,
    // True when the baked picture for this room can be drawn now. Starts loading it otherwise.
    ready(id) {
      const set = setOf(id)
      if (!set || broken.has(set.id)) return false
      if (current?.id === set.id) {
        if (waiting) { waiting.dispose(); waiting = null }
        return current.ready.usable && current.ready.has(id)
      }
      if (waiting?.id !== set.id) {
        waiting?.dispose()
        const area = waiting = photoArea({ renderer, info: set, lut: info.lut })
        area.loading.then(() => {}, err => {
          area.dispose()
          if (waiting === area) waiting = null
          if (current === area) current = null
          broken.add(set.id)
          failed?.(err)
        })
      }
      if (!waiting?.ready.usable) return false
      current?.dispose()
      current = waiting
      waiting = null
      return current.ready.has(id)
    },
    // effects: live meshes on one layer (flames, water, screens) drawn into the baked picture with correct depth.
    draw(camera, id, effects) { return current?.draw(camera, id, effects) },
    get area() { return current },
    get loading() { return (waiting || current)?.loading },
    dispose() { waiting?.dispose(); current?.dispose(); waiting = current = null }
  }
}

/** The sunlight study's value as light for the photo, or null when the study is off. */
export function photoStudy(study) {
  if (!study) return null
  const { x, y, z } = study.direction
  return { at: new T.Vector3(x, Math.max(.01, y), z).normalize(), ...photoSun(study.altitude) }
}

// Lamps were baked at each room's initial setting: express the current one as a multiple of it.
export function roomBalance(now, baked, { kelvinToColor, curtained = false }) {
  const level = s => s.down * .4 + s.cove * .35 + s.main * .25
  const strength = Math.min(2, level(now) / Math.max(8, level(baked))), a = kelvinToColor(now.k), b = kelvinToColor(baked.k)
  return {
    lamp: new T.Vector3(a.r / b.r, a.g / b.g, a.b / b.b).multiplyScalar(strength),
    day: curtained ? (now.curtain ? 1 : .3) * (now.sheer ? 1 : .75) : 1
  }
}

function photoArea({ renderer, info, lut }) {
  const scene = new T.Scene(), ready = { usable: false, has: () => true }, probes = info.probes, store = info.packed && packedStore(root)
  const vectors = pick => ({ value: probes.map(p => new T.Vector3(...pick(p))) })
  const uniforms = {
    uAt: vectors(p => p.at), uBox0: vectors(p => p.box[0]), uBox1: vectors(p => p.box[1]),
    uArea0: vectors(p => p.area[0]), uArea1: vectors(p => p.area[1]), uSoft: { value: probes.map(p => p.soft) },
    ...Object.fromEntries(probes.map((_, i) => ['uProbe' + i, { value: null }])),
    uPlane: { value: 0 },
    uMirror: { value: null }, uSize: { value: new T.Vector2(1, 1) }, uMirrorOn: { value: 0 }, uGain: { value: 1 },
    uMove: { value: Array.from({ length: PARTS }, () => new T.Matrix4()) },
    uBodies: { value: 0 }, uBody0: { value: Array.from({ length: BODIES }, () => new T.Vector3()) }, uBody1: { value: Array.from({ length: BODIES }, () => new T.Vector3()) },
    uBodyGlow: { value: new Array(BODIES).fill(0) },
    uDay: { value: probes.map(() => new T.Vector3(1, 1, 1)) }, uLit: { value: probes.map(() => new T.Vector3(1, 1, 1)) },
    uCutN: { value: 0 }, uCuts: { value: Array.from({ length: CUTS }, () => new T.Vector4()) }, uCutY: { value: Array.from({ length: CUTS }, () => new T.Vector3()) },
    uHole: { value: new T.Vector4() }, uHoleWay: { value: new T.Vector3(0, 0, 2) },
    uSky: { value: new T.Vector3(1, 1, 1) }, uOutside: { value: new T.Vector3(1, 1, 1) },
    uSunAt: { value: new T.Vector3() }, uSunLight: { value: new T.Vector3() }, uSunMap: { value: null }, uSunView: { value: new T.Matrix4() },
    uSkyK: { value: new T.Vector3(1, 1, 1) }, uSunRGB: { value: new T.Vector3() }, uSunW: { value: new Array(info.suns?.length || 0).fill(0) },
    uLamps: { value: 0 }, uLampAt: { value: Array.from({ length: LAMPS }, () => new T.Vector4()) }, uLampColor: { value: Array.from({ length: LAMPS }, () => new T.Vector3()) },
    uOwnN: { value: 0 }, uOwnA: { value: Array.from({ length: SWITCHED }, () => new T.Vector4()) }, uOwnB: { value: Array.from({ length: SWITCHED }, () => new T.Vector4()) },
    uOwnK: { value: Array.from({ length: SWITCHED }, () => new T.Vector2()) }, uOwn0: { value: Array.from({ length: SWITCHED }, () => new T.Vector3()) }, uOwn1: { value: Array.from({ length: SWITCHED }, () => new T.Vector3()) }
  }
  const parts = movingParts(uniforms), hung = new Map()
  const mirrors = Object.values(info.rooms).map(r => r.mirror).filter(Boolean)
  const owned = [], groups = {}, mirrorCamera = new T.PerspectiveCamera()
  mirrorCamera.matrixAutoUpdate = false
  let closed = false, target, mirror, bloomA, bloomB, contact, held, veil
  const still = stillness()

  function patch(material, group, map, lampMap, fan, bounce) {
    // Group X: things without baked light (drawn curtains). They take their light from the room probe.
    const vertex = group[0] === 'V', live = group === 'X', glass = group === 'G', floor = mirrors.some(m => material.name.includes(m[1])), brass = !live && !glass && /brass/i.test(material.name)
    const seeThrough = glass || material.transmission > 0 || /glass|cristal/i.test(material.name)
    if (material.transmission) material.transmission = 0
    if (live) ; else if (seeThrough) Object.assign(material, { transparent: true, depthWrite: false, metalness: 0, roughness: .03, opacity: 1 })
    else if (/亚麻/.test(material.name)) Object.assign(material, { transparent: true, opacity: .8, side: T.DoubleSide, forceSinglePass: true })
    else if (material.transparent) Object.assign(material, { transparent: false, alphaTest: .45 })
    // Leaves and sheer curtains let sun through to their shaded side.
    const sheer = /亚麻/.test(material.name), leafy = /foliage|[叶瓣枫草]|灌木|maple/i.test(material.name)
    if (leafy) material.roughness = 1 // glossy leaves turn a clipped bush into a glass ball
    const soft = live ? .4 : sheer ? .55 : leafy ? .45 : 0, sunny = info.suns && !seeThrough
    const lm = { value: map }, own = { value: lampMap }, outside = group === 'C' || group === 'Vo'
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms, { uLight: lm, uOwn: own }, vertex && fan && { uFan: { value: fan } }, bounce && { uBounce: { value: bounce } })
      shader.vertexShader = (vertex ? 'attribute vec4 _light,_lamp;varying vec3 vLight,vOwn;' + (fan ? `attribute float _vid;uniform highp sampler2DArray uFan;uniform float uSunW[${info.suns.length}];uniform vec3 uSkyK,uSunRGB;` : '') : live ? '' : 'attribute vec2 lmuv;varying vec2 vLm;') + `attribute float part;uniform mat4 uMove[${PARTS}];varying float vMoved;varying vec3 vWp;\n` +
        shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
          vec4 placed=modelMatrix*vec4(transformed,1.);
          vMoved=0.;
          if(part>.5){vec4 rest=placed;placed=uMove[int(part+.5)]*placed;vMoved=min(1.,length(placed.xyz-rest.xyz)*12.);mvPosition=viewMatrix*placed;gl_Position=projectionMatrix*mvPosition;}
          vWp=placed.xyz;` + (vertex ? 'vLight=_light.rgb*_light.rgb*_light.rgb*20.;' + (fan ? `{ivec2 cell=ivec2(int(_vid)%${fan.image.width},int(_vid)/${fan.image.width});vec3 bounce=vec3(0.);
          for(int i=0;i<${info.suns.length};i++) if(uSunW[i]>.0005) bounce+=uSunW[i]*texelFetch(uFan,ivec3(cell,i),0).rgb;vLight=vLight*uSkyK+bounce*uSunRGB;}` : '') + 'vOwn=_lamp.rgb*_lamp.rgb*_lamp.rgb*20.;' : live ? '' : 'vLm=lmuv;'))
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
          if(part>.5){mat3 view=mat3(viewMatrix),turn=view*mat3(uMove[int(part+.5)])*transpose(view);
          transformedNormal=turn*transformedNormal;
          #ifdef USE_TANGENT
          transformedTangent=turn*transformedTangent;
          #endif
          }`)
        .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_COLOR_ALPHA\nvColor.rgb*=vColor.rgb;vColor.a=1.;\n#elif defined(USE_COLOR)\nvColor*=vColor;\n#endif')
      const light = glass ? 'vec3(0.)' : live ? '(mirrored(normal,normal,1.)*.75+mirrored(-normal,-normal,1.)*.35)' : vertex ? 'vLight' : bounce ? '(texture2D(uLight,vLm).rgb*uSkyK+texture2D(uBounce,vLm).rgb)' : 'texture2D(uLight,vLm).rgb'
      const lamp = glass || live ? '' : vertex ? 'vOwn' : lampMap ? 'texture2D(uOwn,vLm).rgb' : 'vec3(0.)'
      // Seen from above, walls are cut at sill height and everything else below the ceiling, room by room.
      const height = group === 'Vo' ? '' : `if(uCutN>0){vec3 cut=uCutY[0];float far=1e9,in0=1.;
          for(int i=0;i<uCutN;i++){vec2 a=uCuts[i].xy-vWp.xz,b=vWp.xz-uCuts[i].zw;float d=max(max(a.x,a.y),max(b.x,b.y));
            if(d-uCutY[i].z<far){far=d-uCutY[i].z;in0=d;cut=uCutY[i];}}
          if(vWp.y>${group === 'A' || group === 'G' ? 'cut.x' : group === 'C' ? '(in0<-.02?cut.y:cut.x)' : 'cut.y'}) discard;}`
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + height)
        .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n' + (group === 'A' && !seeThrough ? 'if(uCutN>0&&!gl_FrontFacing) gl_FragColor=vec4(vec3(.62,.58,.52)*mix(.3,1.,min(1.,uOutside.x))/uGain,1.);' : ''))
        .replace('#include <envmap_physical_pars_fragment>', '#include <envmap_physical_pars_fragment>\n' + common(probes.length) +
          (vertex ? 'varying vec3 vLight,vOwn;' : live ? '' : 'varying vec2 vLm;uniform sampler2D uLight,uOwn;' + (bounce ? 'uniform sampler2D uBounce;uniform vec3 uSkyK;' : '')) + 'uniform vec3 uOutside,uHoleWay;uniform vec4 uHole;' + `uniform int uCutN;uniform vec4 uCuts[${CUTS}];uniform vec3 uCutY[${CUTS}];` + 'uniform sampler2D uMirror;uniform vec2 uSize;uniform float uMirrorOn,uPlane,uGain;' +
          `varying float vMoved;uniform int uBodies,uLamps;uniform vec3 uBody0[${BODIES}],uBody1[${BODIES}],uLampColor[${LAMPS}];uniform float uBodyGlow[${BODIES}];uniform vec4 uLampAt[${LAMPS}];
          uniform int uOwnN;uniform vec4 uOwnA[${SWITCHED}],uOwnB[${SWITCHED}];uniform vec2 uOwnK[${SWITCHED}];uniform vec3 uOwn0[${SWITCHED}],uOwn1[${SWITCHED}];
          float reach(int i){vec3 a=uOwnA[i].xyz,ab=uOwnB[i].xyz-a;return distance(a+ab*clamp(dot(vWp-a,ab)/max(dot(ab,ab),1e-6),0.,1.),vWp);}
          // Lamplight here once every lamp with its own switch stands at its present level. What is left follows the room.
          vec3 switched(vec3 own,vec3 n,vec3 room){
            float all=max(max(own.r,own.g),max(own.b,1e-5)),mine=0.,now=0.;
            for(int i=0;i<uOwnN;i++){
              if(any(lessThan(vWp,uOwn0[i]))||any(greaterThan(vWp,uOwn1[i]))) continue;
              if(reach(i)<uOwnA[i].w*1.2+.012) return own*uOwnK[i].y; // the lamp itself
              // A globe counts as one point. A strip counts as three, and gives nothing upwards.
              bool strip=uOwnB[i].w>0.;float e=0.;
              for(int j=0;j<3;j++){
                if(!strip&&j>0) break;
                vec3 to=(strip?mix(uOwnA[i].xyz,uOwnB[i].xyz,(float(j)+.5)/3.):uOwnA[i].xyz)-vWp;float d=max(length(to),uOwnA[i].w);
                e+=max(dot(n,to)/d,0.)/(d*d)*(strip?max(0.,to.y/d)/3.:1.);}
              e*=uOwnK[i].x;mine+=e;now+=e*uOwnK[i].y;}
            // The estimate ignores shade, so level off before it takes everything away.
            float part=mine/all/.9;part=.9*part*pow(1.+part*part*part,-1./3.);
            return own*(room*(1.-part)+(mine>0.?now/mine*part:0.));
          }` + (sunny ? `
          uniform vec3 uSunAt,uSunLight;uniform mat4 uSunView;uniform highp sampler2DShadow uSunMap;
          // One-texel steps weighted 1-2-1 cancel the two-texel weave of the sheer curtains.
          float sunlit(vec3 n){
            vec3 q=(uSunView*vec4(vWp+n*.014+uSunAt*.006,1.)).xyz;
            if(any(lessThan(q,vec3(0.)))||any(greaterThan(q,vec3(1.)))) return 1.;
            float s=0.;
            for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) s+=float((2-abs(x))*(2-abs(y)))*texture(uSunMap,vec3(q.xy+vec2(x,y)*${(1 / SHADOW).toFixed(7)},q.z));
            return s/16.;
          }` : ''))
        .replace('#include <lights_fragment_maps>', `
          vec3 up=normalize((viewMatrix*vec4(-.25,.75,.6,0.)).xyz);
          float relief=clamp(1.+1.1*(dot(normal,up)-dot(nonPerturbedNormal,up)),.45,1.6);
          ${brass ? 'vec2 way=vWp.xz-uHole.xz;float off=length(way);if(uHole.w>0.&&abs(off-uHole.w)<.07&&vWp.y>uHole.y+.01&&vWp.y<uHole.y+2.08&&dot(way/off,uHoleWay.xy)>uHoleWay.z) discard;' : ''}
          vec3 lit=${light};
          ${lamp && `vec3 own=${lamp},day,lamp;balance(day,lamp);
          lit=lit*${outside ? 'uOutside' : 'day'}+switched(own,inverseTransformDirection(nonPerturbedNormal,viewMatrix),lamp);`}
          // Surfaces that were shut away in the bake are black; once revealed they take the room's own light.
          float seen=vMoved*.7,inner=0.;
          for(int i=0;i<uBodies;i++){vec3 d=min(vWp-uBody0[i],uBody1[i]-vWp);if(min(min(d.x,d.y),d.z)>-.02){seen=max(seen,.4);inner=max(inner,uBodyGlow[i]);}}
          if(seen>0.) lit=max(lit,mirrored(normal,normal,1.)*seen);
          // From above one also sees backs that stood against a wall in the bake.
          if(uCutN>0) lit=max(lit,vec3(dot(mirrored(normal,normal,1.),vec3(.2,.7,.1)))*.55*(1.-smoothstep(0.,.05,max(lit.r,max(lit.g,lit.b))*uGain)));
          lit+=vec3(1.,.72,.45)*inner*.3/uGain;
          for(int i=0;i<uLamps;i++){vec3 to=uLampAt[i].xyz-vWp;float d2=dot(to,to)+.004;vec3 l=(viewMatrix*vec4(to,0.)).xyz/sqrt(d2);
            float cone=uLampAt[i].w>.5?smoothstep(.35,.8,to.y/sqrt(d2)):1.;
            lit+=uLampColor[i]*max(dot(normal,l),0.)*cone*smoothstep(4.,1.,d2)/d2/uGain;}
          float beam=0.;
          ${sunny ? `if(uSunLight.r>1e-4){
            vec3 way=inverseTransformDirection(nonPerturbedNormal,viewMatrix);float face=dot(way,uSunAt);
            beam=${soft ? '' : 'face<=0.?0.:'}sunlit(face<0.?-way:way);
            if(beam>0.){
              IncidentLight ray;ray.direction=normalize((viewMatrix*vec4(uSunAt,0.)).xyz);ray.color=uSunLight*beam*smoothstep(0.,.06,face);ray.visible=true;
              if(face>0.) RE_Direct(ray,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
              ${soft ? `irradiance+=uSunLight*beam*max(0.,-face)*${soft.toFixed(2)};` : ''}
            }
            beam*=abs(face)*uSunLight.r*RECIPROCAL_PI;
          }` : ''}
          irradiance+=lit*PI*relief;
          // A probe cannot see what stands on the surface, so reflections fade where no light arrives. Metals bake no light.
          float open=mix(smoothstep(0.,.2,(max(lit.r,max(lit.g,lit.b))+beam)*uGain),1.,step(.5,metalnessFactor));
          radiance+=mirrored(normal,geometryViewDir,material.roughness)*open${leafy ? '*.25' : ''};
          ${floor ? 'if(uMirrorOn>.5&&abs(vWp.y-uPlane)<.02) radiance=textureLod(uMirror,vec2(gl_FragCoord.x/uSize.x,1.-gl_FragCoord.y/uSize.y),2.6).rgb;' : ''}`)
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {vec3 day,lamp;balance(day,lamp);
          for(int i=0;i<uOwnN;i++) if(reach(i)<uOwnA[i].w*1.2+.012) lamp=vec3(uOwnK[i].y);
          totalEmissiveRadiance*=lamp;}`)
      if (seeThrough) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
          float fr=.04+.96*pow(1.-clamp(abs(dot(normal,geometryViewDir)),0.,1.),5.);
          gl_FragColor=vec4(mirrored(normal,geometryViewDir,.03),clamp(fr,0.,1.)*.85+.015);`)
    }
    material.customProgramCacheKey = () => ['photo', probes.length, live ? 'X' : outside ? 'O' + group[0] : group[0], !!lampMap, floor, brass, seeThrough, sunny, soft, !!fan, !!bounce].join()
  }

  async function group(name, map, lampMap, fan, bounce, file) {
    const gltf = file ? await new GLTFLoader().parseAsync(await store.model(file), '') : await new GLTFLoader().loadAsync(root + info.id + '_' + name + '.glb')
    if (closed) return free(gltf.scene)
    const seen = new Set(), channel = info.lm[name]
    gltf.scene.traverse(o => {
      if (!o.isMesh) return
      o.matrixAutoUpdate = false
      o.userData.baked = true
      const g = o.geometry
      if (channel >= 0) g.setAttribute('lmuv', g.getAttribute(channel ? 'uv' + channel : 'uv'))
      if (!seen.has(o.material)) { seen.add(o.material); patch(o.material, name, map, lampMap, fan, bounce) }
      for (const k of ['map', 'normalMap', 'roughnessMap']) if (o.material[k]) o.material[k].anisotropy = 8
      if (name === 'G') o.renderOrder = 3
      else if (o.material.transparent) o.renderOrder = 2
    })
    gltf.scene.updateMatrixWorld(true)
    // Pieces that arrive while the visitor is walking go to the graphics card one picture at a time.
    if (file && ready.usable) for (const m of seen) for (const t of Object.values(m)) if (t?.isTexture && !closed) { renderer.initTexture(t); await new Promise(done => setTimeout(done, 8)) }
    if (file && ready.usable && !closed) await prepare(gltf.scene)
    if (closed) return free(gltf.scene)
    if (groups[name]) groups[name].add(gltf.scene)
    else scene.add(groups[name] = gltf.scene)
    parts.renew()
    return gltf.scene
  }

  // Compile a piece away from the drawing, both as seen directly and as seen in a floor mirror, so that
  // stepping into its room does not stall. The clipping state only changes by rendering, hence the empty scene.
  const nothing = new T.Scene()
  async function prepare(piece) {
    if (closed) return
    // Do not wait for the first drawing to make the targets: a floor entered through a room that needs
    // every piece is not drawn until this is done.
    if (!target) { const size = renderer.getDrawingBufferSize(new T.Vector2()); resize(size.x, size.y) }
    const lens = new T.PerspectiveCamera()
    for (const planes of mirror ? [[], [clip]] : [[]]) {
      const was = [renderer.getRenderTarget(), renderer.clippingPlanes, renderer.toneMapping]
      renderer.clippingPlanes = planes
      renderer.toneMapping = T.NoToneMapping
      renderer.setRenderTarget(planes.length ? mirror : target)
      const { autoClear } = renderer
      renderer.autoClear = false
      renderer.render(nothing, lens)
      const done = renderer.compileAsync(piece, lens, scene)
      renderer.autoClear = autoClear
      renderer.setRenderTarget(was[0]); renderer.clippingPlanes = was[1]; renderer.toneMapping = was[2]
      await done
      if (closed) return
    }
  }

  // A shared package brings the first room, then the rest behind the visitor's back.
  async function packedGroups(light, own) {
    const { start, parts: list } = info.packed, open = async ({ group: name, file }) => {
      if (name !== 'S') { const root = await group(name, light[name] || null, own[name], null, null, file); if (info.suns && name !== 'G' && !closed) cast(root, true); return }
      shell = (await new GLTFLoader().parseAsync(await store.model(file), '')).scene
      shell.updateMatrixWorld(true)
      cast(shell, false)
    }
    const early = list.filter(p => p.early).map(open)
    if (start) ready.has = id => id === start
    await Promise.all(early)
    ready.usable = true
    for (const root of Object.values(groups)) prepare(root)
    const late = list.filter(p => !p.early), inside = late.filter(p => p.group !== 'Vo').map(open), garden = late.filter(p => p.group === 'Vo').map(open)
    await Promise.all(inside)
    ready.has = id => !info.rooms[id].open
    await Promise.all(garden)
    ready.has = () => true
    // The first maps already look right; sharper ones are a bonus.
    await store.refine().catch(() => {})
    store.stop()
  }

  const sky = new T.Mesh(new T.SphereGeometry(300, 32, 16), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, uniforms: { map: { value: null }, tint: uniforms.uSky },
    // Always at the far end of the view, however short the caller's camera is.
    vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position.z=gl_Position.w*.999999;}',
    fragmentShader: `uniform sampler2D map;uniform vec3 tint;varying vec3 d;void main(){vec3 n=normalize(d);
      gl_FragColor=vec4(textureLod(map,vec2(.5+atan(n.x,-n.z)/6.2831853,.5-asin(clamp(n.y,-1.,1.))/3.14159265),0.).rgb*tint,1.);}`
  }))
  sky.frustumCulled = false
  sky.renderOrder = -1
  scene.add(sky)

  const quad = new FullScreenQuad()
  const pass = (fragmentShader, uniforms) => new T.ShaderMaterial({ uniforms, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'varying vec2 vUv;' + fragmentShader })
  const bright = pass('uniform sampler2D map;void main(){gl_FragColor=vec4(clamp(texture2D(map,vUv).rgb-1.2,0.,8.),1.);}', { map: { value: null } })
  const blur = pass(`uniform sampler2D map;uniform vec2 dir;void main(){vec3 c=vec3(0.);float w=0.;
    for(int i=-8;i<=8;i++){float k=exp(-float(i*i)/22.);c+=texture2D(map,vUv+dir*float(i)).rgb*k;w+=k;}gl_FragColor=vec4(c/w,1.);}`, { map: { value: null }, dir: { value: new T.Vector2() } })
  // Contact shade: the baked light is a few millimetres to a centimetre per texel, too coarse for the line where
  // a chair leg meets the floor. Half size, from depth alone. Red is the shade, green the distance for the blur below.
  const crease = pass(`precision highp float;uniform highp sampler2D depth;uniform vec2 px;uniform vec4 lens;uniform vec2 zed;uniform float turn,taps,reach;
    // Whole texels only: a depth read between two of them tilts the floor into stripes.
    vec3 at(ivec2 c){vec2 s=vec2(textureSize(depth,0));c=clamp(c,ivec2(0),ivec2(s)-1);float z=zed.y/(texelFetch(depth,c,0).r*2.-1.+zed.x);return vec3(((vec2(c)+.5)/s*2.-1.+lens.zw)*z/lens.xy,-z);}
    void main(){vec2 size=vec2(textureSize(depth,0));ivec2 o=ivec2(vUv*size);vec3 p=at(o);if(texelFetch(depth,o,0).r>.99999){gl_FragColor=vec4(1.,1e3,0.,1.);return;}
    vec3 r=at(o+ivec2(1,0))-p,l=p-at(o-ivec2(1,0)),u=at(o+ivec2(0,1))-p,b=p-at(o-ivec2(0,1));
    vec3 n=normalize(cross(abs(r.z)<abs(l.z)?r:l,abs(u.z)<abs(b.z)?u:b));
    float far=min(reach*lens.y*.5/-p.z,.16),a=6.2832*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))+turn),sum=0.;
    for(int i=0;i<14;i++){if(float(i)>=taps)break;float k=(float(i)+.5)/taps,w=a+float(i)*2.39996;
      vec3 v=at(ivec2((vUv+vec2(cos(w)*px.x/px.y,sin(w))*k*far)*size))-p;float q=dot(v,v),f=max(reach*reach-q,0.)/(reach*reach);
      sum+=f*f*max(dot(v,n)-.004+.0015*p.z,0.)/(sqrt(q)+.004);}
    gl_FragColor=vec4(max(0.,1.-sum*4./taps)*step(px.y*2.,far)+1.-step(px.y*2.,far),-p.z,0.,1.);}`,
  { depth: { value: null }, px: { value: new T.Vector2() }, lens: { value: new T.Vector4() }, zed: { value: new T.Vector2() }, turn: { value: 0 }, taps: { value: 8 }, reach: { value: .32 } })
  const grade = pass(`precision highp float;precision highp sampler3D;uniform sampler2D map,glow,shade,veil;uniform sampler3D lut;uniform float exposure,n,weight,deep,veiled;uniform vec2 px;
    void main(){vec3 c=texture2D(map,vUv).rgb;
    if(deep>0.){float z=texture2D(shade,vUv).g,s=0.,w=0.;
      for(int i=0;i<9;i++){vec2 t=texture2D(shade,vUv+px*vec2(float(i%3)-1.,float(i/3)-1.)*1.3).rg;float k=exp(-abs(t.g-z)/(z*.02+.004))+1e-4;s+=t.r*k;w+=k;}
      c*=mix(1.,s/w,deep*(1.-smoothstep(.9,2.5,max(c.r,max(c.g,c.b))*exposure)));}
    c=(c+.07*texture2D(glow,vUv).rgb)*exposure;
    vec3 s=clamp((log2(max(c,1e-6))+10.)/16.,0.,1.);
    vec3 o=texture(lut,s*(n-1.)/n+.5/n).rgb;
    vec2 q=vUv*2.-1.;o*=1.-.14*pow(clamp(dot(q,q)*.5,0.,1.),1.4);
    gl_FragColor=vec4(o,veiled>.5&&texture2D(veil,vUv).r>.01?max(weight,.35):weight);}`, { map: { value: null }, glow: { value: null }, shade: { value: null }, veil: { value: null }, lut: { value: null }, exposure: { value: 0 }, n: { value: lut.n },
    weight: { value: 1 }, deep: { value: .85 }, veiled: { value: 0 }, px: { value: new T.Vector2() } })
  // Last step: a little sharpening, never beyond the neighbouring values, then grain against banding.
  const show = pass(`uniform sampler2D map;uniform vec2 px;uniform float time;
    void main(){vec3 c=texture2D(map,vUv).rgb,a=texture2D(map,vUv+vec2(px.x,0.)).rgb,b=texture2D(map,vUv-vec2(px.x,0.)).rgb,d=texture2D(map,vUv+vec2(0.,px.y)).rgb,e=texture2D(map,vUv-vec2(0.,px.y)).rgb;
    c=clamp(c+(c*4.-a-b-d-e)*.14,min(c,min(min(a,b),min(d,e))),max(c,max(max(a,b),max(d,e))));
    float g=fract(sin(dot(gl_FragCoord.xy+time,vec2(12.9898,78.233)))*43758.5453)-.5;
    gl_FragColor=vec4(c+g*.010,1.);}`, { map: { value: null }, px: { value: new T.Vector2() }, time: { value: 0 } })
  // Marks where flames, water and screens are really seen, not those behind a wall.
  const mark = new T.MeshBasicMaterial({ color: 0xffffff, side: T.DoubleSide }), behind = { uDepth: { value: null }, uScale: { value: new T.Vector2() } }
  mark.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, behind)
    shader.fragmentShader = 'uniform highp sampler2D uDepth;uniform vec2 uScale;\n' + shader.fragmentShader.replace('void main() {', 'void main() {\nif(gl_FragCoord.z>texture2D(uDepth,gl_FragCoord.xy*uScale).r+2e-5) discard;')
  }
  const gl = renderer.getContext()
  let query = null, asking = false, alive = true

  const mix = pass('uniform sampler2D whole,lamp;uniform vec3 day,lit;void main(){vec3 a=texture2D(whole,vUv).rgb,b=texture2D(lamp,vUv).rgb;gl_FragColor=vec4(a*day+b*lit,1.);}',
    { whole: { value: null }, lamp: { value: null }, day: { value: null }, lit: { value: null } })
  const blends = [], folds = [], bounces = {}, views = [], names = Object.keys(info.rooms), one = new T.Vector3(1, 1, 1), want = new T.Vector3()
  let settled = false, stale = true, dusk = null

  // ---- The sun ----
  // One bounce map per sun direction is folded into a single map per group whenever the sun moves. Skylight stays
  // apart in its own, finer map. Reflections fold both.
  // Direct sun is not baked: every surface looks it up in a shadow map drawn from the same photo geometry.
  const compass = (info.suns || []).map(sunVector), home = info.home && { at: sunVector(info.home.at), beam: info.home.color, sky: [1, 1, 1], expose: 0, dark: null }
  const fold = info.suns && pass(`uniform sampler2D base;uniform highp sampler2DArray fan;uniform vec3 sky,sun;uniform float w[${compass.length}];
    void main(){vec3 b=vec3(0.);for(int i=0;i<${compass.length};i++) if(w[i]>.0005) b+=w[i]*texture(fan,vec3(vUv,float(i))).rgb;
    gl_FragColor=vec4(texture2D(base,vUv).rgb*sky+b*sun,1.);}`, { base: { value: null }, fan: { value: null }, sky: uniforms.uSkyK, sun: uniforms.uSunRGB, w: uniforms.uSunW })
  const sunCamera = new T.OrthographicCamera(), casters = [], shade3 = new T.Scene(), reach = new T.Box3(), away = new T.Box3()
  let shell, sunTarget, pmrem, sunKey = '', shadowKey = '', shadowTime = 0

  const black = new T.DataTexture(new Uint8Array(4), 1, 1)
  black.needsUpdate = true
  function foldInto(target, base, fan) {
    fold.uniforms.base.value = base || black
    fold.uniforms.fan.value = fan
    shade(fold, target)
  }

  function followSun(sun) {
    const { at, beam, sky } = sun || home, key = [...at.toArray(), ...beam, ...sky].map(v => v.toFixed(4)).join()
    if (key !== sunKey) {
      sunKey = key
      uniforms.uSunAt.value.copy(at)
      uniforms.uSkyK.value.fromArray(sky)
      uniforms.uSunRGB.value.fromArray(beam)
      sunWeights(compass, at).forEach((w, i) => { uniforms.uSunW.value[i] = w })
      for (const f of folds) foldInto(f.target, null, f.fan)
      for (const v of views) v.old = true
    }
    // Reflections follow one room per frame.
    const next = views.find(v => v.old)
    if (next) {
      foldInto(next.flat, next.base, next.fan)
      pmrem.fromEquirectangular(next.flat.texture, next.env)
      next.old = false
      stale = true
    }
    return !next
  }

  const depthOf = (map, veil) => new T.ShaderMaterial({ side: T.DoubleSide, uniforms: { uMove: uniforms.uMove, map: { value: map } },
    vertexShader: `attribute float part;uniform mat4 uMove[${PARTS}];varying vec2 vUv;void main(){vUv=uv;vec4 p=modelMatrix*vec4(position,1.);if(part>.5)p=uMove[int(part+.5)]*p;gl_Position=projectionMatrix*viewMatrix*p;}`,
    // Sheer cloth passes a quarter of the sun straight through.
    fragmentShader: `uniform sampler2D map;varying vec2 vUv;void main(){${map ? 'if(texture2D(map,vUv).a<.45) discard;' : ''}${veil ? 'ivec2 c=ivec2(gl_FragCoord.xy);if(c.x%2==0&&c.y%2==0) discard;' : ''}gl_FragColor=vec4(1.);}` })
  const solid = depthOf(null, false), veiled = depthOf(null, true), cut = new Map()

  // Shadows change only when the sun, a door or a curtain moves.
  function castSun(now) {
    let key = sunKey + casters.length
    for (const m of uniforms.uMove.value) { const e = m.elements; if (e[12] || e[13] || e[14] || e[0] !== 1) key += ',' + ((e[12] + e[13] * 3 + e[14] * 7 + e[0] * 11 + e[8] * 13) * 1000 | 0) }
    for (const twin of hung.values()) if (twin.visible) key += ';' + twin.id + ',' + [0, 2, 5, 8, 12, 13, 14].map(i => twin.matrixWorld.elements[i] * 1000 | 0)
    if (key === shadowKey || !casters.length) return true
    if (sunTarget && now - shadowTime < 45) return false
    shadowKey = key; shadowTime = now
    if (!sunTarget) {
      sunTarget = new T.WebGLRenderTarget(SHADOW, SHADOW, { generateMipmaps: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter, type: T.UnsignedByteType, format: T.RedFormat })
      sunTarget.depthTexture = Object.assign(new T.DepthTexture(SHADOW, SHADOW, T.UnsignedIntType), { minFilter: T.LinearFilter, magFilter: T.LinearFilter, compareFunction: T.LessEqualCompare })
      uniforms.uSunMap.value = sunTarget.depthTexture
    }
    // Line the map up with the long side of the building, so its texels are spent where the rooms are.
    const at = uniforms.uSunAt.value, size = reach.getSize(new T.Vector3()), long = size.z > size.x ? new T.Vector3(0, 0, 1) : new T.Vector3(1, 0, 0)
    const x = long.addScaledVector(at, -long.dot(at)).normalize(), y = new T.Vector3().crossVectors(at, x)
    sunCamera.matrixAutoUpdate = false
    sunCamera.matrixWorldAutoUpdate = false
    sunCamera.matrixWorld.makeBasis(x, y, at)
    sunCamera.matrixWorldInverse.copy(sunCamera.matrixWorld).invert()
    const seen = reach.clone().applyMatrix4(sunCamera.matrixWorldInverse), all = away.clone().union(reach).applyMatrix4(sunCamera.matrixWorldInverse)
    Object.assign(sunCamera, { left: seen.min.x, right: seen.max.x, bottom: seen.min.y, top: seen.max.y, near: -all.max.z - .5, far: -seen.min.z + .5 })
    sunCamera.updateProjectionMatrix()
    uniforms.uSunView.value.makeTranslation(.5, .5, .5).multiply(new T.Matrix4().makeScale(.5, .5, .5)).multiply(sunCamera.projectionMatrix).multiply(sunCamera.matrixWorldInverse)
    const twins = [...hung.values()].filter(t => t.visible).map(t => {
      const m = new T.Mesh(t.geometry, t.material.transparent ? veiled : solid)
      m.matrixAutoUpdate = m.matrixWorldAutoUpdate = m.frustumCulled = false
      m.matrixWorld.copy(t.matrixWorld)
      return m
    })
    for (const { mesh, source } of casters) if (source) mesh.geometry = source.geometry
    if (twins.length) shade3.add(...twins)
    const map = uniforms.uSunMap.value
    uniforms.uSunMap.value = null
    renderer.setRenderTarget(sunTarget)
    renderer.clear()
    renderer.render(shade3, sunCamera)
    uniforms.uSunMap.value = map
    shade3.remove(...twins)
    return true
  }

  function cast(root, own) {
    root.traverse(o => {
      if (!o.isMesh) return
      const m = o.material, name = m.name || ''
      if (own && m.transparent && !/亚麻/.test(name)) return
      let material = solid
      if (/亚麻/.test(name)) material = veiled
      else if (m.alphaTest && m.map) { if (!cut.has(m.map)) cut.set(m.map, depthOf(m.map, false)); material = cut.get(m.map) }
      const mesh = new T.Mesh(o.geometry, material)
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false
      mesh.matrixWorld.copy(o.matrixWorld)
      o.geometry.boundingBox || o.geometry.computeBoundingBox()
      const box = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)
      if (own) reach.union(box)
      else away.union(box)
      casters.push({ mesh, source: own ? o : null })
      shade3.add(mesh)
    })
  }

  // Moonlight stands in for the sun at night: the same directions, faint and blue.
  function balance(light) {
    if (!info.lamp) return 0
    const night = light?.night && !light.sun ? 1 : 0, step = dusk === null ? 1 : .08
    dusk = dusk === null ? night : dusk + (night - dusk) * step
    if (Math.abs(night - dusk) < .002) dusk = night
    const moon = (k, r, g, b) => want.set(1 + (r - 1) * night, 1 + (g - 1) * night, 1 + (b - 1) * night).multiplyScalar(k)
    let moved = stale
    stale = false
    const sun = light?.sun
    const ease = (v, to) => {
      const far = v.distanceTo(to)
      if (far < 1e-5) return
      if (far < .002 || step === 1) v.copy(to)
      else v.lerp(to, step)
      moved = true
    }
    probes.forEach((_, i) => {
      const { day = 1, lamp = one } = light?.room(names[Math.min(i, names.length - 1)]) || {}
      ease(uniforms.uDay.value[i], moon(day, .020, .027, .044))
      ease(uniforms.uLit.value[i], lamp)
    })
    ease(uniforms.uOutside.value, moon(1, .020, .027, .044))
    // The view outside was baked once, at the fixed sun. Its brightness and colour follow the hour.
    if (sun) ease(uniforms.uSky.value, want.set(...sun.sky.map((k, i) => k * .6 + sun.beam[i] / info.home.color[i] * .4)))
    else ease(uniforms.uSky.value, moon(1, .010, .015, .022))
    if (moved) for (const b of blends) {
      Object.assign(mix.uniforms.whole, { value: b.whole }); mix.uniforms.lamp.value = b.lamp
      mix.uniforms.day.value = uniforms.uDay.value[b.i]; mix.uniforms.lit.value = uniforms.uLit.value[b.i]
      shade(mix, b.mixed)
    }
    settled = !moved
    return dusk
  }

  const loading = (async () => {
    const has = k => info.groups.includes(k), maplike = ['A', 'B', 'C'].filter(has)
    const fans = Object.fromEntries(await Promise.all(Object.entries(info.tex).filter(([k]) => /^sun_|_sun$/.test(k)).map(async ([k, v]) => [k, await lightLayers(v)])))
    owned.push(...Object.values(fans))
    if (store) for (const p of info.packed.parts) if (p.early) store.expect(p.file)
    const lightTexture = store ? store.light : wholeTexture
    const [far, table, ...maps] = await Promise.all([lightTexture(info.tex.far), bytes(lut.file), ...maplike.map(k => lightTexture(info.tex['lm_' + k] || info.tex[k])), ...probes.map(p => lightTexture(info.tex[p.tex])),
      ...(info.lamp ? [...maplike.map(k => info.tex['lamp_' + k] ? lightTexture(info.tex['lamp_' + k]) : null), ...probes.map(p => lightTexture(info.tex[p.tex + '_lamp']))] : [])])
    owned.push(far, ...maps.filter(Boolean))
    if (closed) return release()
    const light = Object.fromEntries(maplike.map((k, i) => [k, maps[i]])), pictures = maps.slice(maplike.length, maplike.length + probes.length)
    const extra = maps.slice(maplike.length + probes.length), own = Object.fromEntries(maplike.map((k, i) => [k, extra[i]])), lampViews = extra.slice(maplike.length)
    for (const k of maplike) if (fans['sun_' + k]) {
      const { width, height } = fans['sun_' + k].image
      const target = new T.WebGLRenderTarget(width, height, { type: T.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, anisotropy: 4 })
      owned.push(target)
      folds.push({ target, fan: fans['sun_' + k] })
      bounces[k] = target.texture
    }
    far.wrapS = T.RepeatWrapping
    sky.material.uniforms.map.value = far
    const cube = new T.Data3DTexture(new Uint16Array(table), lut.n, lut.n, lut.n)
    Object.assign(cube, { format: T.RGBAFormat, type: T.HalfFloatType, minFilter: T.LinearFilter, magFilter: T.LinearFilter, needsUpdate: true })
    grade.uniforms.lut.value = cube
    owned.push(cube)
    const pm = pmrem = new T.PMREMGenerator(renderer)
    pictures.forEach((view, i) => {
      const fan = fans[probes[i].tex + '_sun']
      const [whole, lamp] = [view, lampViews[i]].map(v => {
        if (!v) return null
        if (fan && v === view) {
          const flat = new T.WebGLRenderTarget(v.image.width, v.image.height, { type: T.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: T.LinearFilter, magFilter: T.LinearFilter })
          owned.push(v, flat)
          const env = pm.fromEquirectangular(v)
          owned.push(env)
          views.push({ flat, base: v, fan, env, old: true })
          return env
        }
        const baked = pm.fromEquirectangular(v)
        v.dispose()
        owned.push(baked)
        return baked
      })
      if (!lamp) { uniforms['uProbe' + i].value = whole.texture; return }
      // Reflections follow the same balance: one mixed map per room keeps the shader within its texture limit.
      const mixed = new T.WebGLRenderTarget(whole.width, whole.height, { type: T.HalfFloatType, depthBuffer: false, minFilter: T.LinearFilter, magFilter: T.LinearFilter, generateMipmaps: false })
      mixed.texture.mapping = T.CubeUVReflectionMapping
      owned.push(mixed)
      blends.push({ i, whole: whole.texture, lamp: lamp.texture, mixed })
      uniforms['uProbe' + i].value = mixed.texture
    })
    if (info.suns) owned.push(pm)
    else pm.dispose()
    scene.environment = uniforms.uProbe0.value
    if (store) { await packedGroups(light, own); if (closed) release(); return }
    await Promise.all(['A', 'B', 'G', 'Vi'].filter(has).map(k => group(k, light[k] || null, own[k], fans['sun_' + k], bounces[k])))
    if (info.cast && !closed) {
      shell = (await new GLTFLoader().loadAsync(root + info.id + '_S.glb')).scene
      shell.updateMatrixWorld(true)
      cast(shell, false)
    }
    for (const k of ['A', 'B', 'Vi']) if (info.suns && groups[k]) cast(groups[k], true)
    ready.usable = true
    await Promise.all(['C', 'Vo'].filter(has).map(k => group(k, light[k] || null, own[k], fans['sun_' + k], bounces[k])))
    for (const k of ['C', 'Vo']) if (info.suns && groups[k] && !closed) cast(groups[k], true)
    if (closed) release()
  })()

  function resize(w, h) {
    if (target?.width === w && target.height === h) return
    for (const t of [target?.depthTexture, target, mirror, bloomA, bloomB, contact, held, veil]) t?.dispose()
    still.reset()
    const make = (a, b, o = {}) => new T.WebGLRenderTarget(Math.max(1, a | 0), Math.max(1, b | 0), { type: T.HalfFloatType, depthBuffer: false, ...o })
    target = make(w, h, { depthBuffer: true, samples: 4 })
    target.depthTexture = new T.DepthTexture(w, h, T.UnsignedIntType)
    contact = make(w / 2, h / 2, { minFilter: T.NearestFilter, magFilter: T.LinearFilter })
    held = make(w, h)
    veil = make(w / 4, h / 4, { type: T.UnsignedByteType })
    mirror = make(w / 2, h / 2, { depthBuffer: true, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter })
    bloomA = make(w / 8, h / 8); bloomB = make(w / 8, h / 8)
    uniforms.uMirror.value = mirror.texture
    uniforms.uSize.value.set(w, h)
  }

  const flip = new T.Matrix4(), clip = new T.Plane(new T.Vector3(0, 1, 0), 0)
  function reflect(camera, height) {
    flip.makeScale(1, -1, 1).setPosition(0, 2 * height, 0)
    const camFlip = new T.Matrix4().makeScale(1, -1, 1)
    clip.constant = -height - .004
    uniforms.uPlane.value = height
    // Mirror the scene in the floor plane. Swapping the camera's Y axis too keeps triangle winding intact; the shader flips the image back.
    mirrorCamera.projectionMatrix.copy(camera.projectionMatrix)
    mirrorCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
    mirrorCamera.matrixWorld.copy(flip).multiply(camera.matrixWorld).multiply(camFlip)
    mirrorCamera.matrixWorldInverse.copy(mirrorCamera.matrixWorld).invert()
    mirrorCamera.matrixWorldAutoUpdate = false
    if (!mirror) return
    uniforms.uMirrorOn.value = 0
    uniforms.uMirror.value = null
    const planes = renderer.clippingPlanes
    renderer.clippingPlanes = [clip]
    for (const k of ['Vo']) if (groups[k]) groups[k].visible = false
    renderer.setRenderTarget(mirror)
    renderer.clear()
    renderer.render(scene, mirrorCamera)
    for (const k of ['Vo']) if (groups[k]) groups[k].visible = true
    renderer.clippingPlanes = planes
    uniforms.uMirror.value = mirror.texture
  }

  function overlay(camera, { scene: live, layer }) {
    const { autoClear } = renderer, { background } = live, mask = camera.layers.mask
    renderer.autoClear = false
    live.background = null
    camera.layers.set(layer)
    renderer.render(live, camera)
    camera.layers.mask = mask
    live.background = background
    renderer.autoClear = autoClear
  }

  // Floors below the baked one come from the live scene, into the same picture and with shared depth.
  function beneath(camera, live, show, shadows) {
    const { autoClear } = renderer, { background } = live
    renderer.autoClear = false
    renderer.shadowMap.enabled = shadows
    live.background = null
    show(() => renderer.render(live, camera))
    live.background = background
    renderer.shadowMap.enabled = false
    renderer.autoClear = autoClear
  }

  // Drawn curtains and an open lift exist only in the live scene; hang them in the photo while they show.
  function hang(meshes, hole) {
    const now = new Set(meshes)
    for (const [mesh, twin] of hung) if (!now.has(mesh)) twin.visible = false
    for (const mesh of now) {
      let twin = hung.get(mesh)
      if (!twin) {
        const m = mesh.material, material = new T.MeshStandardMaterial({ color: m.color, roughness: 1, side: T.DoubleSide, transparent: m.transparent, opacity: m.transparent ? .7 : 1, forceSinglePass: true })
        if (m.emissive) material.emissive.copy(m.emissive)
        // Lift doors take over from the brass cylinder they are cut out of.
        if (hole?.leaves.includes(mesh)) { material.color.setRGB(.36, .215, .105); material.emissive.setHex(0); material.metalness = .94; material.roughness = .3 }
        patch(material, 'X')
        twin = new T.Mesh(mesh.geometry.clone(), material)
        twin.matrixAutoUpdate = false
        twin.renderOrder = m.transparent ? 2 : 0
        hung.set(mesh, twin)
        scene.add(twin)
      }
      twin.visible = true
      mesh.updateWorldMatrix(true, false)
      twin.matrix.copy(mesh.matrixWorld)
      twin.matrixWorld.copy(mesh.matrixWorld)
    }
    if (hole) {
      uniforms.uHole.value.set(hole.center[0], hole.center[1], hole.center[2], hole.radius)
      uniforms.uHoleWay.value.set(Math.sin(hole.yaw), Math.cos(hole.yaw), Math.cos(hole.open * hole.half))
    } else uniforms.uHole.value.w = 0
  }

  function glow(lamps, camera) {
    const eye = new T.Vector3().setFromMatrixPosition(camera.matrixWorld), on = []
    for (const [lamp, { gain, down }] of lamps || []) {
      if (!lamp.parent || lamp.intensity < .001) continue
      lamp.updateWorldMatrix(true, false)
      const p = new T.Vector3().setFromMatrixPosition(lamp.matrixWorld)
      if (p.distanceTo(eye) < 14) on.push([p, lamp, gain, down, p.distanceTo(eye)])
    }
    on.sort((a, b) => a[4] - b[4]).slice(0, LAMPS).forEach(([p, lamp, gain, down], i) => {
      uniforms.uLampAt.value[i].set(p.x, p.y, p.z, down ? 1 : 0)
      uniforms.uLampColor.value[i].set(lamp.color.r, lamp.color.g, lamp.color.b).multiplyScalar(lamp.intensity * gain)
    })
    uniforms.uLamps.value = Math.min(LAMPS, on.length)
  }

  // Bedside, floor and pendant lamps that are switched one by one.
  const lampShape = new WeakMap()
  function single(lamps, camera) {
    const eye = new T.Vector3().setFromMatrixPosition(camera.matrixWorld), near = []
    for (const [node, { room, on }] of info.lamp && lamps || []) {
      if (!node.parent) continue
      let shape = lampShape.get(node)
      if (!shape) {
        node.updateWorldMatrix(true, true)
        lampShape.set(node, shape = { ...capsule(new T.Box3().setFromObject(node)), room: roomBounds(room), floor: roomElevation(room), top: roomElevation(room) + room.height })
      }
      near.push([shape, on(), shape.a.distanceTo(eye)])
    }
    near.sort((a, b) => a[2] - b[2]).slice(0, SWITCHED).forEach(([s, level], i) => {
      uniforms.uOwnA.value[i].set(...s.a, s.radius); uniforms.uOwnB.value[i].set(...s.b, s.half); uniforms.uOwnK.value[i].set(s.power, level)
      uniforms.uOwn0.value[i].set(s.room.x - .1, s.floor - .1, s.room.z - .1); uniforms.uOwn1.value[i].set(s.room.x + s.room.width + .1, s.top + .1, s.room.z + s.room.depth + .1)
    })
    uniforms.uOwnN.value = Math.min(SWITCHED, near.length)
  }

  function shade(material, to) { quad.material = material; renderer.setRenderTarget(to); quad.render(renderer) }

  // Everything that changes the picture besides flames, water and screens.
  function stance(camera, goal) {
    const list = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, goal, grade.uniforms.exposure.value, uniforms.uBodies.value, uniforms.uLamps.value, uniforms.uCutN.value]
    for (const m of uniforms.uMove.value) list.push(...m.elements)
    for (let i = 0; i < uniforms.uBodies.value; i++) list.push(...uniforms.uBody0.value[i], ...uniforms.uBody1.value[i], uniforms.uBodyGlow.value[i])
    for (let i = 0; i < uniforms.uLamps.value; i++) list.push(...uniforms.uLampAt.value[i], ...uniforms.uLampColor.value[i])
    for (let i = 0; i < uniforms.uOwnN.value; i++) list.push(...uniforms.uOwnA.value[i], uniforms.uOwnK.value[i].y)
    for (let i = 0; i < uniforms.uCutN.value; i++) list.push(...uniforms.uCuts.value[i], ...uniforms.uCutY.value[i])
    for (const twin of hung.values()) if (twin.visible) list.push(twin.id, ...twin.matrixWorld.elements)
    list.push(...uniforms.uHole.value, ...uniforms.uHoleWay.value, ...uniforms.uSunLight.value, ...uniforms.uSunAt.value, scene.children.length, ...scene.children.map(o => +o.visible))
    return list
  }

  // Where live effects show, the picture keeps following them instead of averaging.
  function lively(camera, { scene: live, layer }) {
    const { background, overrideMaterial } = live, mask = camera.layers.mask, clear = renderer.getClearColor(new T.Color()), alpha = renderer.getClearAlpha()
    live.background = null
    live.overrideMaterial = mark
    camera.layers.set(layer)
    renderer.setRenderTarget(veil)
    renderer.setClearColor(0, 0)
    renderer.clear()
    behind.uDepth.value = target.depthTexture
    behind.uScale.value.set(1 / veil.width, 1 / veil.height)
    // The graphics card answers a frame or two later whether any of it is in sight.
    if (asking && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) { alive = !!gl.getQueryParameter(query, gl.QUERY_RESULT); asking = false }
    const ask = !asking
    if (ask) gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, query ??= gl.createQuery())
    renderer.render(live, camera)
    if (ask) { gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE); asking = true }
    renderer.setClearColor(clear, alpha)
    camera.layers.mask = mask
    live.background = background
    live.overrideMaterial = overrideMaterial
    return alive
  }

  function present(time) {
    show.uniforms.map.value = held.texture
    show.uniforms.px.value.set(1 / held.width, 1 / held.height)
    show.uniforms.time.value = time
    shade(show, null)
  }

  return {
    id: info.id, ready, loading, scene, parts,
    draw(camera, id, effects) {
      // Open ground under a high sun is far brighter than at the fixed one, so close the lens a little more.
      const glare = info.home && effects?.light?.sun && info.rooms[id]?.open ? Math.log2(Math.max(1, effects.light.sun.at.y / home.at.y)) * .55 * (1 - effects.light.sun.dark) : 0
      const above = effects?.above, all = Object.values(info.rooms).filter(r => !r.open), room = above ? { exposure: all.reduce((s, r) => s + r.exposure, 0) / all.length } : info.rooms[id] || all[0], sun = info.suns && effects?.light?.sun, toneMapping = renderer.toneMapping, exposure = grade.uniforms.exposure
      renderer.toneMapping = T.NoToneMapping
      // Eyes adapt to a room whose lamps are down. Sunlit rooms (negative exposure) are bright without them.
      const reflected = info.suns ? followSun(sun) : true, night = balance(effects?.light), lamp = info.lamp && effects?.light?.room(id)?.lamp
      const dim = lamp ? Math.max(0, 1 - Math.max(lamp.x, lamp.y, lamp.z)) : 0
      const goal = 2 ** (sun ? room.exposure - glare + sun.expose + sun.dark * .4 + dim * (room.exposure > 0 ? .9 + sun.dark * .2 : sun.dark * 1.1) : room.exposure + night * .4 + dim * (night > .5 ? 1.1 : room.exposure > 0 ? .9 : 0))
      // Rooms are exposed like their stills; ease between them as eyes would.
      exposure.value += (goal - exposure.value) * (exposure.value && Math.abs(goal - exposure.value) > goal * .004 ? .05 : 1)
      const size = renderer.getDrawingBufferSize(new T.Vector2()), mapping = toneMapping, shadows = renderer.shadowMap.needsUpdate
      renderer.toneMapping = T.NoToneMapping
      resize(size.x, size.y)
      camera.updateWorldMatrix(true, false)
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
      const wasAuto = renderer.shadowMap.enabled
      renderer.shadowMap.enabled = false
      sky.position.setFromMatrixPosition(camera.matrixWorld)
      sky.updateMatrixWorld()
      sky.visible = !above
      scene.background = above ? above.background : null
      uniforms.uCutN.value = Math.min(CUTS, above?.cuts.length || 0)
      above?.cuts.slice(0, CUTS).forEach(({ box, sill, top, wall = 0 }, i) => { uniforms.uCuts.value[i].set(...box); uniforms.uCutY.value[i].set(sill, top, wall) })
      parts.update(effects?.movers, scene, camera)
      hang(effects?.meshes, effects?.hole)
      glow(effects?.glows, camera)
      single(effects?.lamps, camera)
      const shadowed = info.suns ? castSun(performance.now()) : true
      if (info.suns) uniforms.uSunLight.value.copy(uniforms.uSunRGB.value).multiply(uniforms.uOutside.value).multiplyScalar(casters.length ? info.home.strength : 0)
      const calm = settled && reflected && shadowed && !above?.under && exposure.value === goal
      const n = Math.min(STILL, calm ? still.next(stance(camera, goal)) : (still.reset(), 0)), finish = () => {
        renderer.toneMapping = mapping
        renderer.shadowMap.enabled = wasAuto
        renderer.shadowMap.needsUpdate = shadows
      }
      // Finished and nothing alive in view: show the kept picture, without drawing the room again.
      if (n >= STILL && !(effects?.layer !== undefined && lively(camera, effects))) { present(show.uniforms.time.value); finish(); return false }
      const lens = camera.projectionMatrix.elements, straight = [lens[8], lens[9]], [jx, jy] = subpixel(n % STILL)
      lens[8] += 2 * jx / size.x; lens[9] += 2 * jy / size.y
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
      if (room.mirror) reflect(camera, room.mirror[0])
      uniforms.uMirrorOn.value = room.mirror ? 1 : 0
      uniforms.uGain.value = goal
      renderer.setRenderTarget(target)
      renderer.clear()
      renderer.render(scene, camera)
      if (above?.under) beneath(camera, effects.scene, above.under, wasAuto)
      grade.uniforms.veiled.value = 0
      if (effects?.layer !== undefined) {
        overlay(camera, effects)
        if (renderer.info.render.calls) { lively(camera, effects); grade.uniforms.veiled.value = 1 } else alive = false
      }
      const deep = camera.isPerspectiveCamera
      if (deep) {
        const u = crease.uniforms
        u.depth.value = target.depthTexture
        u.px.value.set(1 / contact.width, 1 / contact.height)
        u.lens.value.set(lens[0], lens[5], lens[8], lens[9]); u.zed.value.set(lens[10], lens[14])
        u.turn.value = n * .618034 % 1; u.taps.value = n ? 12 : 8
        shade(crease, contact)
      }
      lens[8] = straight[0]; lens[9] = straight[1]
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
      bright.uniforms.map.value = target.texture
      shade(bright, bloomA)
      for (const k of [1, 3]) {
        blur.uniforms.map.value = bloomA.texture; blur.uniforms.dir.value.set(k / bloomA.width, 0); shade(blur, bloomB)
        blur.uniforms.map.value = bloomB.texture; blur.uniforms.dir.value.set(0, k / bloomA.height); shade(blur, bloomA)
      }
      grade.uniforms.map.value = target.texture
      grade.uniforms.glow.value = bloomA.texture
      grade.uniforms.shade.value = contact.texture
      grade.uniforms.veil.value = veil.texture
      grade.uniforms.px.value.set(1 / contact.width, 1 / contact.height)
      grade.uniforms.deep.value = deep ? .95 : 0
      // Each still frame adds its share to the kept picture; the first one replaces it.
      grade.uniforms.weight.value = 1 / (n + 1)
      grade.transparent = n > 0
      grade.blending = n > 0 ? T.NormalBlending : T.NoBlending
      const { autoClear } = renderer
      renderer.autoClear = false
      shade(grade, held)
      renderer.autoClear = autoClear
      present((show.uniforms.time.value + 1) % 61)
      finish()
      // Tells a caller that draws on demand whether the picture is still easing towards its final light.
      return !settled || !reflected || !shadowed || exposure.value !== goal || calm && n < STILL
    },
    dispose() { closed = true; release() }
  }

  function free(root) {
    root.traverse(o => {
      if (!o.isMesh) return
      o.geometry.dispose()
      for (const v of Object.values(o.material)) if (v?.isTexture) v.dispose()
      o.material.dispose()
    })
  }
  function release() {
    if (query) gl.deleteQuery(query)
    store?.stop()
    free(scene)
    if (shell) free(shell)
    sunTarget?.depthTexture.dispose()
    for (const t of [...owned, sunTarget, solid, veiled, ...cut.values(), fold, black, target?.depthTexture, target, mirror, bloomA, bloomB, contact, held, veil, bright, blur, crease, grade, show, mark, mix, quad]) t?.dispose()
  }
}
