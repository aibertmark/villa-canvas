import {bindField} from './surface-field.js'
import * as T from 'three'
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js'
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js'
import {SSRPass} from 'three/addons/postprocessing/SSRPass.js'
import {ShaderPass} from 'three/addons/postprocessing/ShaderPass.js'
import {FXAAShader} from 'three/addons/shaders/FXAAShader.js'
import {SSAOPass} from 'three/addons/postprocessing/SSAOPass.js'
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js'

// Direct diffuse floor irradiance from discrete downlights and sampled linear strips.
// Bake in room coordinates, independent of the material's repeating surface UV.
function bake(room) {
  const points=[]
  for (const l of room.data._lights) {
    if(l.kind==='sun') continue
    const [x,y,z]=l.at
    if(l.kind==='down') points.push([x,y,z,3.2,5])
    else for(let i=0;i<10;i++) points.push([x+l.length*((i+.5)/10-.5),y,z,l.length*.22,1])
  }
  const {width,depth}=room.bounds
  const n=96, data=new Uint8Array(n*n*4)
  for(let j=0;j<n;j++) for(let i=0;i<n;i++) {
    const x=(i+.5)*width/n,z=(j+.5)*depth/n
    let power=0
    for(const [u,h,v,flux,exponent] of points) {
      const d2=(u-x)**2+(v-z)**2+h*h
      power+=flux*(h/Math.sqrt(d2))**exponent/d2
    }
    data.set([255,228,198,255].map(c=>Math.min(255,c*power*.52)),(j*n+i)*4)
  }
  const lightMap=new T.DataTexture(data,n,n)
  lightMap.magFilter=lightMap.minFilter=T.LinearFilter
  lightMap.channel=1
  lightMap.needsUpdate=true
  const geo=room.floor.geometry
  const pos=geo.attributes.position,uv=new Float32Array(pos.count*2)
  for(let i=0;i<pos.count;i++) {uv[2*i]=pos.getX(i)/width;uv[2*i+1]=-pos.getY(i)/depth}
  geo.setAttribute('uv1',new T.BufferAttribute(uv,2))
  Object.assign(room.materials.floor,{lightMap,needsUpdate:true})
}

function windowBeam(l) {
  const [nx,nz]=l.normal
  const height=l.at[1]
  const end=new T.Vector3(nx*height*1.2,-height+.015,nz*height*1.2)
  const geo=new T.CylinderGeometry(l.width*.30,l.width*.48,end.length(),28,1,true)
  const mat=new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.FrontSide,
    uniforms:{power:{value:0}},
    vertexShader:'varying vec2 v; varying vec3 vN; varying vec3 vV; void main(){ v=uv; vN=normalize(normalMatrix*normal); vec4 mv=modelViewMatrix*vec4(position,1.); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }',
    fragmentShader:'varying vec2 v; varying vec3 vN; varying vec3 vV; uniform float power; void main(){ float edge=pow(clamp(abs(dot(normalize(vN),normalize(vV))),0.,1.),2.2); float fade=smoothstep(0.,0.22,v.y)*smoothstep(1.,0.12,v.y); gl_FragColor=vec4(1.,.89,.70,power*edge*fade); }'
  })
  const mesh=new T.Mesh(geo,mat)
  mesh.position.fromArray(l.at).addScaledVector(end,.5)
  mesh.quaternion.setFromUnitVectors(new T.Vector3(0,-1,0),end.clone().normalize())
  mesh.userData.noSSAO=true
  mesh.raycast=()=>{}
  return mesh
}

/** 灯带洗亮表面的渐变。顶点透明度由几何模块给出。 */
export function washMesh({positions,alphas}) {
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geo.setAttribute('color',new T.Float32BufferAttribute(alphas.flatMap(a=>[1,1,1,a]),4))
  const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({color:0xffe2b4,vertexColors:true,transparent:true,opacity:.5,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,toneMapped:false}))
  mesh.userData.noSSAO=true
  mesh.userData.isGlass=true
  mesh.raycast=()=>{}
  return mesh
}

export function roomLighting(room) {
  const rig=new T.Group()
  room.root.add(rig)
  const fixtures=[],beams=[],washes=[]
  const glow=new T.MeshBasicMaterial({color:0xffebc3,toneMapped:false})
  let baked=false
  for(const l of room.data._lights) {
    if(l.kind==='sun') {
      const shaft=windowBeam(l)
      beams.push(shaft)
      rig.add(shaft)
      continue
    }
    const strip=l.kind==='cove'
    // 悬浮边吊下只保留光，不画灯具
    const hidden=Boolean(room.data._ceiling?.length)
    const lamp=new T.Mesh(strip?new T.BoxGeometry(l.length,.018,.035):new T.CylinderGeometry(.06,.06,.016,20),glow)
    lamp.position.fromArray(l.at)
    lamp.userData.fixture={room:room.data.id,kind:l.kind}
    if(!hidden) rig.add(lamp)
    const light=new T.PointLight(0xffebcf,0,Math.max(3,room.data.height*1.45),2)
    light.position.copy(lamp.position)
    // 藏光房间的光源降到边吊以下，避免在天花上留下灯斑
    light.position.y-=hidden?.75:.07
    fixtures.push({light,kind:l.kind,lamp,soft:hidden?.5:1})
    if(fixtures.length>1) lamp.material=glow.clone()
    rig.add(light)
  }
  // 藏光在天花上的渐变光晕
  for(const part of room.data._ceiling||[]) if(part.material==='wash') {
    const mesh=washMesh(part)
    mesh.position.set(-room.bounds.x,-room.elev,-room.bounds.z)
    washes.push(mesh)
    rig.add(mesh)
  }
  rig.visible=false
  return (enabled,color,daylight,controls)=>{
    rig.visible=enabled
    if(enabled && !baked && fixtures.length) { bake(room);baked=true }
    if(baked) room.materials.floor.lightMapIntensity=enabled?(1.15-daylight*.75)*(controls?(controls.down+controls.cove)/200:1):0
    if(!enabled) return
    for(const mesh of washes) {
      mesh.material.color.setHex(color)
      mesh.material.opacity=(.85-daylight*.25)*(controls?controls.cove/100:1)
    }
    for(const {light,kind,lamp,soft} of fixtures) {
      const factor=controls?controls[kind]/100:1
      lamp.material.color.setHex(color).multiplyScalar(.05+.95*factor)
      light.color.setHex(color)
      light.intensity=(1.4-daylight*.85)*factor*soft
    }
    for(const beam of beams) beam.material.uniforms.power.value=.057*daylight*(controls?.beam??1)
  }
}

/** SSRPass ships a 16-bit depth buffer. At facade distance that is about 10 cm per step, so walls show through their cladding. */
export function reflectionPass(options) {
  const pass=new SSRPass(options)
  pass.beautyRenderTarget.depthTexture.type=T.UnsignedIntType
  return pass
}

export function ambientPass(renderer,scene,camera,reflect=false) {
  const composer=new EffectComposer(renderer)
  composer.setPixelRatio(1)
  const selects=[]
  if(reflect) scene.traverse(obj=>{
    const m=obj.material
    if(obj.isMesh && m?.isMeshStandardMaterial && !m.transparent &&
      (m.metalness>.45 || m.roughness<.36 || (obj.userData.rcFloorRoomId && m.normalMap))) selects.push(obj)
  })
  const render=reflect ? reflectionPass({renderer,scene,camera,selects}) : new RenderPass(scene,camera)
  if(reflect) Object.assign(render,{opacity:.23,maxDistance:4,thickness:.09,resolutionScale:.5})
  const fxaa=new ShaderPass(FXAAShader)
  const ao=new SSAOPass(scene,camera,1,1,12),output=new OutputPass()
  ao.kernelRadius=.28
  ao.minDistance=.001
  ao.maxDistance=.13
  // SSAO 法线/深度通道排除透明窗光束与玻璃，避免透明光锥在墙面和家具上投下灰色硬边框
  const baseOverride=ao._renderOverride.bind(ao)
  ao._renderOverride=(r,mat,target,clearColor,clearAlpha)=>{
    const hidden=[]
    scene.traverse(obj=>{
      if(obj.isMesh && obj.visible && (obj.userData?.noSSAO || obj.userData?.isGlass)) {
        obj.visible=false
        hidden.push(obj)
      }
    })
    try { baseOverride(r,mat,target,clearColor,clearAlpha) }
    finally { for(const obj of hidden) obj.visible=true }
  }
  for(const pass of [render,ao,output,fxaa]) composer.addPass(pass)
  return {
    draw(w,h) {
      const scale=Math.min(1,Math.sqrt(1800000/(w*h)))
      const width=Math.round(w*scale),height=Math.round(h*scale)
      if(ao.width!==width || ao.height!==height) composer.setSize(width,height)
      fxaa.uniforms.resolution.value.set(1/width,1/height)
      const u=ao.ssaoMaterial.uniforms
      u.cameraNear.value=camera.near
      u.cameraFar.value=camera.far
      u.cameraProjectionMatrix.value.copy(camera.projectionMatrix)
      u.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse)
      composer.render()
    },
    dispose() {
      render.ssrMaterial?.dispose()
      for(const pass of [render,ao,output,fxaa,composer]) pass.dispose()
      ao.ssaoMaterial.dispose()
      ao.noiseTexture.dispose()
    }
  }
}

// A per-tour cache. Only the active room has its analytical downlight map
// replaced. The scene is shared with the editor, so restore it on exit.
export function walkLighting({renderer,scene,camera,quality,settings,entries,message}) {
  const original=scene.environment, exposure=renderer.toneMappingExposure
  const ratio=renderer.getPixelRatio()
  const maps=new Map(entries.map(e=>[e.room,e]))
  const textures=new Map(), saved=new Map()
  let active,level,post,closed=false,restoreFloor
  const channels=new Uint8Array(256*256*4)
  for(let y=0;y<256;y++) for(let x=0;x<256;x++) {
    const yarn=((x>>2)+(y>>2))%2 ? x : y
    const v=128+60*Math.sin(yarn*Math.PI/2)+18*Math.sin(x*17+y*31)
    channels.set([v,v,v,255],(y*256+x)*4)
  }
  const weave=new T.DataTexture(channels,256,256)
  weave.wrapS=weave.wrapT=T.RepeatWrapping
  weave.repeat.set(5,5)
  weave.generateMipmaps=true
  weave.minFilter=T.LinearMipmapLinearFilter
  weave.needsUpdate=true

  function finishes(enable) {
    if(!enable) {
      for(const [m,props] of saved) {Object.assign(m,props);m.needsUpdate=true}
      saved.clear()
      return
    }
    scene.traverse(obj=>{
      const m=obj.material
      if(!m?.isMeshStandardMaterial || saved.has(m)) return
      const key=obj.userData.finish
      const cloth=['fabric','linen','taupe','rug'].includes(key)
      if(!cloth && !obj.userData.isGlass && m.metalness<.48) return
      saved.set(m,{bumpMap:m.bumpMap,bumpScale:m.bumpScale,roughness:m.roughness,envMapIntensity:m.envMapIntensity})
      if(cloth && !m.bumpMap) {
        m.bumpMap=weave
        m.bumpScale=.007
      } else if(!cloth) {
        m.roughness=obj.userData.isGlass ? .065 : Math.min(.32,m.roughness)
        m.envMapIntensity=1.55
      }
      m.needsUpdate=true
    })
  }

  async function texture(file,environment) {
    if(!file) return null
    if(!textures.has(file)) textures.set(file,(async()=>{
      try {
        let loader
        if(!environment) loader=new T.TextureLoader()
        else if(/\.exr$/i.test(file)) loader=new (await import('three/addons/loaders/EXRLoader.js')).EXRLoader()
        else loader=new (await import('three/addons/loaders/HDRLoader.js')).HDRLoader()
        const map=await loader.loadAsync('/assets/'+encodeURIComponent(file))
        if(closed) {map.dispose();return null}
        if(environment) map.mapping=T.EquirectangularReflectionMapping
        else {map.channel=1;map.colorSpace=T.SRGBColorSpace}
        return map
      } catch {
        if(!closed) message('光照素材缺失，使用实时照明')
        return null
      }
    })())
    return textures.get(file)
  }

  const background=scene.background,backgroundPower=scene.backgroundIntensity,rotation=scene.backgroundRotation.y
  let panorama
  if(settings.walkSky) texture(settings.walkSky,true).then(map=>{panorama=map})
  let generation=0,indirect,probe,direct,field
  function change(room,next) {
    const token=++generation
    // Bound HD memory to the current room plus the persistent panorama.
    for(const [name,pending] of textures) if(name!==settings.walkSky){
      textures.delete(name)
      pending.then(map=>map?.dispose())
    }
    restoreFloor?.()
    field?.dispose();field=null
    restoreFloor=null
    scene.environment=original
    indirect=probe=direct=null
    active=room
    if(next!=='high' && post) {post.dispose();post=null}
    if(level!==next) {
      finishes(false)
      if(next!=='standard') finishes(true)
      level=next
    }
    quality.title='实时照明'
    quality.dataset.lighting='live'
    if(next==='standard') return
    const row=maps.get(room.data.id)
    const file=row?.probe||settings.hdri
    if(!file) return
    quality.dataset.lighting='loading'
    Promise.all([texture(file,true),texture(row?.light,false),texture(row?.field,false)]).then(([env,map,volume])=>{
      if(closed||token!==generation) return
      probe=env
      if(volume&&volume.image.width===row.bakeSize&&volume.image.height===row.bakeSize){
        volume.flipY=false
        volume.colorSpace=T.NoColorSpace
        volume.generateMipmaps=false
        volume.minFilter=T.LinearFilter
        volume.needsUpdate=true
        field=bindField(scene,room,volume,row.bakeSize)
      }
      if(map){
        const geo=room.floor.geometry
        if(!geo.attributes.uv1){
          const pos=geo.attributes.position,uv=new T.BufferAttribute(new Float32Array(pos.count*2),2)
          for(let i=0;i<pos.count;i++) uv.setXY(i,pos.getX(i)/room.bounds.width,-pos.getY(i)/room.bounds.depth)
          geo.setAttribute('uv1',uv)
        }
        const mat=room.materials.floor
        const prior=mat.lightMap,power=mat.lightMapIntensity
        restoreFloor=()=>{mat.lightMap=prior;mat.lightMapIntensity=power;mat.needsUpdate=true}
        direct=prior
        mat.lightMap=indirect=map
        mat.needsUpdate=true
      }
      quality.dataset.lighting=field&&env&&map?'surfaces':env&&map?'baked':env?'environment':'live'
      quality.title=field?'已加载全表面光照与接触阴影':env&&map?'已加载房间反射和间接光':'实时照明'
    })
  }

  return {
    draw(room,daylight,night,xr,study=null) {
      const next=xr?'standard':quality.value==='photo'?'high':quality.value
      if(room!==active||next!==level) change(room,next)
      if(!xr) {
        const scale=next==='balanced'?Math.min(1,ratio):ratio
        if(renderer.getPixelRatio()!==scale) renderer.setPixelRatio(scale)
      }
      renderer.toneMappingExposure=level==='standard'?exposure:night?1.14:.86
      scene.background=panorama && level!=='standard' && !night && !study?panorama:background
      scene.backgroundIntensity=scene.background===background?backgroundPower:.72
      scene.backgroundRotation.y=scene.background===background?rotation:1.2
      if(scene.background===background) background.set(study?study.backdrop:night?0x1a2937:0xc6deeb)
      field?.update(daylight)
      if(probe) {
        scene.environment=probe
        const gain=maps.has(room.data.id)?1:settings.hdriStrength??1
        scene.environmentIntensity=gain*(.14+.52*daylight)
      }
      if(indirect) {
        const floor=room.materials.floor
        const useFixture=night && direct
        floor.lightMap=useFixture?direct:indirect
        if(!useFixture) floor.lightMapIntensity=1.3*daylight
      }
      if(level==='high'){
        try {
          post??=ambientPass(renderer,scene,camera,true)
          post.draw(innerWidth*ratio,innerHeight*ratio)
          return
        } catch {
          quality.value='balanced'
          message('环境光遮蔽不可用，已切换均衡画质')
          renderer.setRenderTarget(null)
        }
      }
      renderer.render(scene,camera)
    },
    dispose(){
      closed=true
      restoreFloor?.()
      field?.dispose();field=null
      finishes(false)
      post?.dispose()
      scene.environment=original
      scene.background=background
      scene.backgroundIntensity=backgroundPower
      scene.backgroundRotation.y=rotation
      renderer.toneMappingExposure=exposure
      renderer.setPixelRatio(ratio)
      for(const task of textures.values()) task.then(map=>map?.dispose())
      weave.dispose()
    }
  }
}
