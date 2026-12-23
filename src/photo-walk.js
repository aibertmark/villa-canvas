// Photoreal walk. Cycles light is baked per texel or per vertex; albedo, reflections and the grade run live.
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

const root = '/photo/', PARTS = 40, BODIES = 8, LAMPS = 4, CUTS = 12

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

async function lightTexture(info) {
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

// Doors, drawers and window sashes are moved as baked. A part owns every connected piece of the
// closed model that lies wholly inside its own box, so frames and walls stay where they are.
export function movingParts(uniforms) {
  const slots = new Map(), islands = new WeakMap(), users = new Map(), v = new T.Vector3(), box = new T.Box3()
  const at = new T.Matrix4(), inverse = new T.Matrix4()
  let used = 0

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
    const area = closedBox(object, rest, info.grow), slot = { i: used < PARTS - 1 ? used + 1 : 0, count: 0 }
    slots.set(object, slot)
    if (!slot.i) return slot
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
      part.needsUpdate = true
      mesh.frustumCulled = false
    }
    if (slot.count) used++
    else slot.i = 0
    return slot
  }

  return {
    slots,
    update(movers, scene, camera) {
      const bodies = []
      for (const [object, info] of movers || []) {
        const parent = object.parent
        if (!parent) continue
        let slot = slots.get(object)
        object.updateMatrix()
        const e = object.matrix.elements, r = info.rest.elements
        if (e.every((x, i) => Math.abs(x - r[i]) < 1e-5)) {
          if (slot?.i) uniforms.uMove.value[slot.i].identity()
          continue
        }
        object.updateWorldMatrix(true, true)
        at.multiplyMatrices(parent.matrixWorld, info.rest)
        slot ||= claim(object, at.clone(), info, scene)
        if (!slot.i) continue
        at.multiplyMatrices(parent.matrixWorld, info.rest).invert()
        uniforms.uMove.value[slot.i].multiplyMatrices(object.matrixWorld, at)
        if (info.inside && !bodies.some(b => b[0] === info.inside)) bodies.push([info.inside, info])
      }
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
    bakedAt: id => setOf(id)?.rooms[id].light,
    // True when the baked picture for this room can be drawn now. Starts loading it otherwise.
    ready(id) {
      const set = setOf(id)
      if (!set || broken.has(set.id)) return false
      if (current?.id === set.id) {
        if (waiting) { waiting.dispose(); waiting = null }
        return current.ready.usable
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
      return true
    },
    // effects: live meshes on one layer (flames, water, screens) drawn into the baked picture with correct depth.
    draw(camera, id, effects) { return current?.draw(camera, id, effects) },
    get area() { return current },
    get loading() { return (waiting || current)?.loading },
    dispose() { waiting?.dispose(); current?.dispose(); waiting = current = null }
  }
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
  const scene = new T.Scene(), ready = { usable: false }, probes = info.probes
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
    uLamps: { value: 0 }, uLampAt: { value: Array.from({ length: LAMPS }, () => new T.Vector4()) }, uLampColor: { value: Array.from({ length: LAMPS }, () => new T.Vector3()) }
  }
  const parts = movingParts(uniforms), hung = new Map()
  const mirrors = Object.values(info.rooms).map(r => r.mirror).filter(Boolean)
  const owned = [], groups = {}, mirrorCamera = new T.PerspectiveCamera()
  mirrorCamera.matrixAutoUpdate = false
  let closed = false, target, mirror, bloomA, bloomB

  function patch(material, group, map, lampMap) {
    // Group X: things without baked light (drawn curtains). They take their light from the room probe.
    const vertex = group[0] === 'V', live = group === 'X', glass = group === 'G', floor = mirrors.some(m => material.name.includes(m[1])), brass = !live && !glass && /brass/i.test(material.name)
    const seeThrough = glass || material.transmission > 0 || /glass|cristal/i.test(material.name)
    if (material.transmission) material.transmission = 0
    if (live) ; else if (seeThrough) Object.assign(material, { transparent: true, depthWrite: false, metalness: 0, roughness: .03, opacity: 1 })
    else if (/亚麻/.test(material.name)) Object.assign(material, { transparent: true, opacity: .8, side: T.DoubleSide, forceSinglePass: true })
    else if (material.transparent) Object.assign(material, { transparent: false, alphaTest: .45 })
    const lm = { value: map }, own = { value: lampMap }, outside = group === 'C' || group === 'Vo'
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms, { uLight: lm, uOwn: own })
      shader.vertexShader = (vertex ? 'attribute vec4 _light,_lamp;varying vec3 vLight,vOwn;' : live ? '' : 'attribute vec2 lmuv;varying vec2 vLm;') + `attribute float part;uniform mat4 uMove[${PARTS}];varying float vMoved;varying vec3 vWp;\n` +
        shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
          vec4 placed=modelMatrix*vec4(transformed,1.);
          vMoved=0.;
          if(part>.5){vec4 rest=placed;placed=uMove[int(part+.5)]*placed;vMoved=min(1.,length(placed.xyz-rest.xyz)*12.);mvPosition=viewMatrix*placed;gl_Position=projectionMatrix*mvPosition;}
          vWp=placed.xyz;` + (vertex ? 'vLight=_light.rgb*_light.rgb*_light.rgb*20.;vOwn=_lamp.rgb*_lamp.rgb*_lamp.rgb*20.;' : live ? '' : 'vLm=lmuv;'))
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
          if(part>.5){mat3 view=mat3(viewMatrix),turn=view*mat3(uMove[int(part+.5)])*transpose(view);
          transformedNormal=turn*transformedNormal;
          #ifdef USE_TANGENT
          transformedTangent=turn*transformedTangent;
          #endif
          }`)
        .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_COLOR_ALPHA\nvColor.rgb*=vColor.rgb;vColor.a=1.;\n#elif defined(USE_COLOR)\nvColor*=vColor;\n#endif')
      const light = glass ? 'vec3(0.)' : live ? '(mirrored(normal,normal,1.)*.75+mirrored(-normal,-normal,1.)*.35)' : vertex ? 'vLight' : 'texture2D(uLight,vLm).rgb'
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
          (vertex ? 'varying vec3 vLight,vOwn;' : live ? '' : 'varying vec2 vLm;uniform sampler2D uLight,uOwn;') + 'uniform vec3 uOutside,uHoleWay;uniform vec4 uHole;' + `uniform int uCutN;uniform vec4 uCuts[${CUTS}];uniform vec3 uCutY[${CUTS}];` + 'uniform sampler2D uMirror;uniform vec2 uSize;uniform float uMirrorOn,uPlane,uGain;' +
          `varying float vMoved;uniform int uBodies,uLamps;uniform vec3 uBody0[${BODIES}],uBody1[${BODIES}],uLampColor[${LAMPS}];uniform float uBodyGlow[${BODIES}];uniform vec4 uLampAt[${LAMPS}];`)
        .replace('#include <lights_fragment_maps>', `
          vec3 up=normalize((viewMatrix*vec4(-.25,.75,.6,0.)).xyz);
          float relief=clamp(1.+1.1*(dot(normal,up)-dot(nonPerturbedNormal,up)),.45,1.6);
          ${brass ? 'vec2 way=vWp.xz-uHole.xz;float off=length(way);if(uHole.w>0.&&abs(off-uHole.w)<.07&&vWp.y>uHole.y+.01&&vWp.y<uHole.y+2.08&&dot(way/off,uHoleWay.xy)>uHoleWay.z) discard;' : ''}
          vec3 lit=${light};
          ${lamp && `vec3 own=${lamp},day,lamp;balance(day,lamp);
          lit=lit*${outside ? 'uOutside' : 'day'}+own*lamp;`}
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
          irradiance+=lit*PI*relief;
          // A probe cannot see what stands on the surface, so reflections fade where no light arrives. Metals bake no light.
          float open=mix(smoothstep(0.,.2,max(lit.r,max(lit.g,lit.b))*uGain),1.,step(.5,metalnessFactor));
          radiance+=mirrored(normal,geometryViewDir,material.roughness)*open;
          ${floor ? 'if(uMirrorOn>.5&&abs(vWp.y-uPlane)<.02) radiance=textureLod(uMirror,vec2(gl_FragCoord.x/uSize.x,1.-gl_FragCoord.y/uSize.y),2.6).rgb;' : ''}`)
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {vec3 day,lamp;balance(day,lamp);totalEmissiveRadiance*=lamp;}`)
      if (seeThrough) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
          float fr=.04+.96*pow(1.-clamp(abs(dot(normal,geometryViewDir)),0.,1.),5.);
          gl_FragColor=vec4(mirrored(normal,geometryViewDir,.03),clamp(fr,0.,1.)*.85+.015);`)
    }
    material.customProgramCacheKey = () => ['photo', probes.length, live ? 'X' : outside ? 'O' + group[0] : group[0], !!lampMap, floor, brass, seeThrough].join()
  }

  async function group(name, map, lampMap) {
    const gltf = await new GLTFLoader().loadAsync(root + info.id + '_' + name + '.glb')
    if (closed) return free(gltf.scene)
    const seen = new Set(), channel = info.lm[name]
    gltf.scene.traverse(o => {
      if (!o.isMesh) return
      o.matrixAutoUpdate = false
      o.userData.baked = true
      const g = o.geometry
      if (channel >= 0) g.setAttribute('lmuv', g.getAttribute(channel ? 'uv' + channel : 'uv'))
      if (!seen.has(o.material)) { seen.add(o.material); patch(o.material, name, map, lampMap) }
      for (const k of ['map', 'normalMap', 'roughnessMap']) if (o.material[k]) o.material[k].anisotropy = 8
      if (name === 'G') o.renderOrder = 3
      else if (o.material.transparent) o.renderOrder = 2
    })
    gltf.scene.updateMatrixWorld(true)
    groups[name] = gltf.scene
    scene.add(gltf.scene)
  }

  const sky = new T.Mesh(new T.SphereGeometry(300, 32, 16), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, uniforms: { map: { value: null }, tint: uniforms.uSky },
    vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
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
  const grade = pass(`precision highp sampler3D;uniform sampler2D map,glow;uniform sampler3D lut;uniform float exposure,n,time;
    void main(){vec3 c=(texture2D(map,vUv).rgb+.07*texture2D(glow,vUv).rgb)*exposure;
    vec3 s=clamp((log2(max(c,1e-6))+10.)/16.,0.,1.);
    vec3 o=texture(lut,s*(n-1.)/n+.5/n).rgb;
    vec2 q=vUv*2.-1.;o*=1.-.14*pow(clamp(dot(q,q)*.5,0.,1.),1.4);
    float d=fract(sin(dot(gl_FragCoord.xy+time,vec2(12.9898,78.233)))*43758.5453)-.5;
    gl_FragColor=vec4(o+d*.010,1.);}`, { map: { value: null }, glow: { value: null }, lut: { value: null }, exposure: { value: 0 }, n: { value: lut.n }, time: { value: 0 } })

  const mix = pass('uniform sampler2D whole,lamp;uniform vec3 day,lit;void main(){vec3 a=texture2D(whole,vUv).rgb,b=texture2D(lamp,vUv).rgb;gl_FragColor=vec4(a*day+b*lit,1.);}',
    { whole: { value: null }, lamp: { value: null }, day: { value: null }, lit: { value: null } })
  const blends = [], names = Object.keys(info.rooms), one = new T.Vector3(1, 1, 1), want = new T.Vector3()
  let settled = false, dusk = null

  // Moonlight stands in for the sun at night: the same directions, faint and blue.
  function balance(light) {
    if (!info.lamp) return 0
    const night = light?.night ? 1 : 0, step = dusk === null ? 1 : .08
    dusk = dusk === null ? night : dusk + (night - dusk) * step
    if (Math.abs(night - dusk) < .002) dusk = night
    const moon = (k, r, g, b) => want.set(1 + (r - 1) * night, 1 + (g - 1) * night, 1 + (b - 1) * night).multiplyScalar(k)
    let moved = dusk === null || !settled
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
    ease(uniforms.uSky.value, moon(1, .010, .015, .022))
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
    const [far, table, ...maps] = await Promise.all([lightTexture(info.tex.far), bytes(lut.file), ...maplike.map(k => lightTexture(info.tex['lm_' + k] || info.tex[k])), ...probes.map(p => lightTexture(info.tex[p.tex])),
      ...(info.lamp ? [...maplike.map(k => info.tex['lamp_' + k] ? lightTexture(info.tex['lamp_' + k]) : null), ...probes.map(p => lightTexture(info.tex[p.tex + '_lamp']))] : [])])
    owned.push(far, ...maps.filter(Boolean))
    if (closed) return release()
    const light = Object.fromEntries(maplike.map((k, i) => [k, maps[i]])), views = maps.slice(maplike.length, maplike.length + probes.length)
    const extra = maps.slice(maplike.length + probes.length), own = Object.fromEntries(maplike.map((k, i) => [k, extra[i]])), lampViews = extra.slice(maplike.length)
    far.wrapS = T.RepeatWrapping
    sky.material.uniforms.map.value = far
    const cube = new T.Data3DTexture(new Uint16Array(table), lut.n, lut.n, lut.n)
    Object.assign(cube, { format: T.RGBAFormat, type: T.HalfFloatType, minFilter: T.LinearFilter, magFilter: T.LinearFilter, needsUpdate: true })
    grade.uniforms.lut.value = cube
    owned.push(cube)
    const pm = new T.PMREMGenerator(renderer)
    views.forEach((view, i) => {
      const [whole, lamp] = [view, lampViews[i]].map(v => {
        if (!v) return null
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
    pm.dispose()
    scene.environment = uniforms.uProbe0.value
    await Promise.all(['A', 'B', 'G', 'Vi'].filter(has).map(k => group(k, light[k] || null, own[k])))
    ready.usable = true
    await Promise.all(['C', 'Vo'].filter(has).map(k => group(k, light[k] || null, own[k])))
    if (closed) release()
  })()

  function resize(w, h) {
    if (target?.width === w && target.height === h) return
    for (const t of [target, mirror, bloomA, bloomB]) t?.dispose()
    const make = (a, b, o = {}) => new T.WebGLRenderTarget(Math.max(1, a | 0), Math.max(1, b | 0), { type: T.HalfFloatType, depthBuffer: false, ...o })
    target = make(w, h, { depthBuffer: true, samples: 4 })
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

  function shade(material, to) { quad.material = material; renderer.setRenderTarget(to); quad.render(renderer) }

  return {
    id: info.id, ready, loading, scene, parts,
    draw(camera, id, effects) {
      const above = effects?.above, all = Object.values(info.rooms), room = above ? { exposure: all.reduce((s, r) => s + r.exposure, 0) / all.length } : info.rooms[id] || all[0], toneMapping = renderer.toneMapping, exposure = grade.uniforms.exposure
      renderer.toneMapping = T.NoToneMapping
      // Eyes adapt to a room whose lamps are down. Sunlit rooms (negative exposure) are bright without them.
      const night = balance(effects?.light), lamp = info.lamp && effects?.light?.room(id)?.lamp
      const dim = lamp ? Math.max(0, 1 - Math.max(lamp.x, lamp.y, lamp.z)) : 0
      const goal = 2 ** (room.exposure + night * .4 + dim * (night > .5 ? 1.1 : room.exposure > 0 ? .9 : 0))
      // Rooms are exposed like their stills; ease between them as eyes would.
      exposure.value += (goal - exposure.value) * (exposure.value ? .05 : 1)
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
      if (room.mirror) reflect(camera, room.mirror[0])
      uniforms.uMirrorOn.value = room.mirror ? 1 : 0
      uniforms.uGain.value = goal
      renderer.setRenderTarget(target)
      renderer.clear()
      renderer.render(scene, camera)
      if (above?.under) beneath(camera, effects.scene, above.under, wasAuto)
      if (effects?.layer !== undefined) overlay(camera, effects)
      bright.uniforms.map.value = target.texture
      shade(bright, bloomA)
      for (const k of [1, 3]) {
        blur.uniforms.map.value = bloomA.texture; blur.uniforms.dir.value.set(k / bloomA.width, 0); shade(blur, bloomB)
        blur.uniforms.map.value = bloomB.texture; blur.uniforms.dir.value.set(0, k / bloomA.height); shade(blur, bloomA)
      }
      grade.uniforms.map.value = target.texture
      grade.uniforms.glow.value = bloomA.texture
      grade.uniforms.time.value = (grade.uniforms.time.value + 1) % 61
      shade(grade, null)
      renderer.toneMapping = mapping
      renderer.shadowMap.enabled = wasAuto
      renderer.shadowMap.needsUpdate = shadows
      // Tells a caller that draws on demand whether the picture is still easing towards its final light.
      return !settled || Math.abs(goal - exposure.value) > goal * .004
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
    free(scene)
    for (const t of [...owned, target, mirror, bloomA, bloomB, bright, blur, grade, mix, quad]) t?.dispose()
  }
}
