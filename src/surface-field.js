import * as T from 'three'

// The bake stores a tiled 3D grid in a lossless RGBA image. Work in world
// coordinates so the Blender and viewer meshes need not share topology.
const header = `
uniform sampler2D rcField;
uniform vec3 rcOrigin, rcSpan;
uniform float rcOn, rcTile, rcPower, rcFloor;
vec4 rcLayer(vec2 uv, float h) {
  vec2 tile=vec2(mod(h,8.),floor(h/8.));
  return texture2D(rcField,(tile+(uv*(rcTile-1.)+.5)/rcTile)/8.);
}
`
const apply = `
vec3 rcWorld=cameraPosition-vViewPosition*mat3(viewMatrix);
vec3 rcPoint=(rcWorld-rcOrigin)/rcSpan;
if(rcOn>.5 && all(greaterThanEqual(rcPoint,vec3(-.001))) && all(lessThanEqual(rcPoint,vec3(1.001)))){
  vec3 p=clamp(rcPoint,0.,1.);
  float h=p.y*63.;
  vec4 f=mix(rcLayer(p.xz,floor(h)),rcLayer(p.xz,ceil(h)),fract(h));
  if(f.a>.05){
    float contact=clamp((f.a-.25)/.75,0.,1.);
    reflectedLight.directDiffuse*=1.-.45*rcPower;
    reflectedLight.indirectDiffuse*=mix(.45,1.,contact);
    reflectedLight.indirectSpecular*=mix(.7,1.,contact);
    reflectedLight.indirectDiffuse+=diffuseColor.rgb*(4.*f.rgb*f.rgb)*rcPower*(1.-rcFloor)*RECIPROCAL_PI;
  }
}
`

// Three.js reuses compiled programs without calling onBeforeCompile again, so a patch that is
// removed and reinstalled keeps the uniforms of an earlier room. Patch each material once and
// let every room write to the same uniforms.
const params={
  rcOn:{value:0},rcField:{value:null},rcTile:{value:1},rcPower:{value:1},
  rcOrigin:{value:new T.Vector3()},rcSpan:{value:new T.Vector3(1,1,1)}
}
const floors=new WeakMap()
let current=null

function patch(mat){
  if(floors.has(mat)) return floors.get(mat)
  const floor={value:0},before=mat.onBeforeCompile,cache=mat.customProgramCacheKey,key=cache.call(mat)
  mat.customProgramCacheKey=()=>key+'-rc-field-v2'
  mat.onBeforeCompile=function(shader,renderer){
    before.call(this,shader,renderer)
    Object.assign(shader.uniforms,params,{rcFloor:floor})
    shader.fragmentShader=header+shader.fragmentShader.replace('#include <aomap_fragment>','#include <aomap_fragment>\n'+apply)
  }
  mat.needsUpdate=true
  floors.set(mat,floor)
  return floor
}

export function bindField(scene,room,texture,size){
  const {x,z,width,depth}=room.bounds,token={}
  current=token
  params.rcOn.value=1
  params.rcField.value=texture
  params.rcTile.value=size/8
  params.rcPower.value=1
  params.rcOrigin.value.set(x,room.elev,z)
  params.rcSpan.value.set(width,room.data.height,depth)
  function attach(obj){
    if(!obj.isMesh)return
    for(const mat of Array.isArray(obj.material)?obj.material:[obj.material]){
      if(!mat?.isMeshStandardMaterial||mat.opacity<.5||mat.transmission>0)continue
      patch(mat).value=mat===room.materials.floor?1:0
    }
  }
  scene.traverse(attach)
  let checked=performance.now()
  return {
    update(daylight){
      if(current!==token)return
      params.rcPower.value=daylight
      if(performance.now()-checked>1000){scene.traverse(attach);checked=performance.now()}
    },
    dispose(){
      if(current!==token)return
      current=null
      params.rcOn.value=0
      params.rcField.value=null
    }
  }
}
