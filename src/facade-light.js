import * as T from 'three'
import {pointInPolygon,roomContour,roomElevation} from './geometry.js'

// The exterior bake ships an atlas and a world-space mesh that maps to it. Viewer
// faces look up the coplanar baked triangle, so both sides may be built differently.
const PLANE=.004
// The atlas is normalised to its brightest sunlit surface. This maps it to the viewer's sun and sky.
const exposure=2.1

/** Index baked triangles. positions and uvs follow glTF conventions, in metres. */
export function bakedSurface(positions,uvs,index) {
  const count=(index?index.length:positions.length/3)/3
  const tris=[]
  const at=i=>new T.Vector3(positions[i*3],positions[i*3+1],positions[i*3+2])
  for(let t=0;t<count;t++) {
    const ids=[0,1,2].map(k=>index?index[t*3+k]:t*3+k)
    const [a,b,c]=ids.map(at),e1=b.clone().sub(a),e2=c.clone().sub(a),n=e1.clone().cross(e2)
    if(n.length()<1e-9) continue
    n.normalize()
    const d11=e1.dot(e1),d12=e1.dot(e2),d22=e2.dot(e2)
    tris.push({a,e1,e2,n,d:n.dot(a),d11,d12,d22,det:d11*d22-d12*d12,uv:ids.map(i=>[uvs[i*2],uvs[i*2+1]])})
  }
  const p=new T.Vector3()
  const bary=(t,q)=>{
    p.copy(q).sub(t.a)
    const u=p.dot(t.e1),v=p.dot(t.e2)
    const y=(t.d22*u-t.d12*v)/t.det,z=(t.d11*v-t.d12*u)/t.det
    return [1-y-z,y,z]
  }
  const project=(t,q)=>{const w=bary(t,q);return [0,1].map(k=>w[0]*t.uv[0][k]+w[1]*t.uv[1][k]+w[2]*t.uv[2][k])}
  const inside=(t,q)=>bary(t,q).every(v=>v>-.002)
  /** Atlas coordinates of a triangle's corners plus their change per metre of height, or null. */
  return function match(corners,normal,bothSides=false) {
    const mid=corners[0].clone().add(corners[1]).add(corners[2]).divideScalar(3)
    const plane=tris.filter(t=>{
      const s=t.n.dot(normal)
      return (bothSides?Math.abs(s):s)>.9995&&Math.abs(t.n.dot(mid)-t.d)<PLANE
    })
    const hit=plane.find(t=>inside(t,mid))
    if(!hit) return null
    const uv=corners.map(q=>project(hit,q))
    // Every corner must continue on the same atlas island.
    for(const [i,q] of corners.entries()) {
      const near=q.clone().lerp(mid,.02),want=project(hit,near)
      if(!plane.some(t=>inside(t,near)&&project(t,near).every((v,k)=>Math.abs(v-want[k])<.0006))) return null
      if(uv[i].some(v=>v<-.001||v>1.001)) return null
    }
    let slope=[0,0]
    if(Math.abs(normal.y)<.01) {
      const base=project(hit,mid),lift=project(hit,mid.clone().setY(mid.y+1))
      slope=[lift[0]-base[0],lift[1]-base[1]]
    }
    return {uv,slope}
  }
}

/** Write atlas attributes for one mesh. matrix is its uncut world transform. Returns matched triangles. */
export function mapMesh(geometry,matrix,match,skip=()=>false,bothSides=false) {
  const pos=geometry.attributes.position,index=geometry.index
  const map=new Float32Array(pos.count*3),slope=new Float32Array(pos.count*3),rejected=new Set()
  const total=(index?index.count:pos.count)/3
  let found=0
  for(let t=0;t<total;t++) {
    const ids=[0,1,2].map(k=>index?index.getX(t*3+k):t*3+k)
    const corners=ids.map(i=>new T.Vector3().fromBufferAttribute(pos,i).applyMatrix4(matrix))
    const normal=corners[1].clone().sub(corners[0]).cross(corners[2].clone().sub(corners[0]))
    if(normal.length()<1e-9) continue
    normal.normalize()
    const mid=corners[0].clone().add(corners[1]).add(corners[2]).divideScalar(3)
    const hit=skip(mid,normal)?null:match(corners,normal,bothSides)
    if(!hit) {for(const i of ids) rejected.add(i);continue}
    found++
    for(const [k,i] of ids.entries()) {
      map.set([hit.uv[k][0],hit.uv[k][1],1],i*3)
      slope.set([hit.slope[0],hit.slope[1],corners[k].y],i*3)
    }
  }
  for(const i of rejected) map[i*3+2]=0
  if(found) {
    geometry.setAttribute('rcFacade',new T.BufferAttribute(map,3))
    geometry.setAttribute('rcFacadeSlope',new T.BufferAttribute(slope,3))
  }
  return found
}

const outdoor=r=>['courtyard','terrace'].includes(r.kind)

/** Loads the exterior bake and blends it into the existing materials. */
export function facadeLight({row,project,rooms,customWalls,ready,fail}) {
  const blank=new T.DataTexture(new Uint8Array(4),1,1)
  blank.needsUpdate=true
  const uniforms={rcFacadeMap:{value:blank},rcFacadePower:{value:0},rcFacadeGain:{value:0}}
  const patched=new Set()
  let closed=false,loaded=false,want=[0,1],texture=null
  function patch(mat) {
    if(!mat?.isMeshStandardMaterial||mat.transparent||patched.has(mat)) return
    patched.add(mat)
    const before=mat.onBeforeCompile,cache=mat.customProgramCacheKey,key=cache.call(mat)
    mat.customProgramCacheKey=()=>key+'-rc-facade-v1'
    mat.onBeforeCompile=function(shader,renderer) {
      before.call(this,shader,renderer)
      Object.assign(shader.uniforms,uniforms)
      // Section cuts shorten walls by scaling them, so follow the real height.
      shader.vertexShader='attribute vec3 rcFacade, rcFacadeSlope;\nvarying vec3 vFacade;\n'+shader.vertexShader
        .replace('#include <project_vertex>',`#include <project_vertex>
vFacade=vec3(rcFacade.xy+rcFacadeSlope.xy*((modelMatrix*vec4(transformed,1.)).y-rcFacadeSlope.z),rcFacade.z);`)
      shader.fragmentShader='uniform sampler2D rcFacadeMap;\nuniform float rcFacadePower, rcFacadeGain;\nvarying vec3 vFacade;\n'+shader.fragmentShader
        .replace('#include <aomap_fragment>',`#include <aomap_fragment>
float rcBaked=rcFacadePower*step(.999,vFacade.z);
vec3 rcLight=texture2D(rcFacadeMap,vFacade.xy).rgb;
reflectedLight.directDiffuse*=1.-rcBaked;
reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,diffuseColor.rgb*rcLight*rcLight*rcFacadeGain,rcBaked);`)
    }
    mat.needsUpdate=true
  }
  const entries=[]
  for(const room of rooms) {
    const sections=new Map(room.sectionParts.map(p=>[p.mesh,p]))
    for(const mesh of room.shell) entries.push({mesh,part:sections.get(mesh),bothSides:mesh.userData.roof===true})
  }
  for(const wall of customWalls) {
    const sections=new Map(wall.sectionParts.map(p=>[p.mesh,p]))
    if(wall.data.id) for(const [mesh] of wall.meshes) entries.push({mesh,part:sections.get(mesh)})
  }
  const used=entries.filter(v=>!v.mesh.userData.isGlass)
  // Patch before any room lighting does, so it wraps and later restores this version.
  for(const {mesh} of used) patch(mesh.material)
  const indoor=project.rooms.filter(r=>!outdoor(r)).map(r=>({c:roomContour(r),y:roomElevation(r),h:r.height}))
  const facesRoom=(mid,n)=>{
    const x=mid.x+n.x*.12,y=mid.y+n.y*.12,z=mid.z+n.z*.12
    return indoor.some(r=>y>r.y&&y<r.y+r.h&&pointInPolygon(x,z,r.c))
  }
  function apply() {
    uniforms.rcFacadePower.value=loaded?want[0]:0
    uniforms.rcFacadeGain.value=exposure*want[1]
  }
  async function load() {
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js')
    const [gltf,image]=await Promise.all([
      new GLTFLoader().loadAsync('/assets/'+encodeURIComponent(row.model)),
      new T.TextureLoader().loadAsync('/assets/'+encodeURIComponent(row.light))])
    if(closed) {image.dispose();return}
    let mesh
    gltf.scene.updateMatrixWorld(true)
    gltf.scene.traverse(o=>{if(o.isMesh) mesh??=o})
    if(!mesh?.geometry.attributes.uv||image.image.width!==row.size) {image.dispose();throw Error('invalid exterior bake')}
    const geo=mesh.geometry.applyMatrix4(mesh.matrixWorld)
    const match=bakedSurface(geo.attributes.position.array,geo.attributes.uv.array,geo.index?.array)
    let found=0
    for(const {mesh:m,part,bothSides} of used) {
      const y=m.position.y,s=m.scale.y
      if(part) {m.scale.y=part.y1-part.y0;m.position.y=(part.y0+part.y1)/2}
      m.updateWorldMatrix(true,false)
      // Tops of walls are buried under the storey above until a section exposes them.
      const skip=part?(mid,n)=>Math.abs(n.y)>.99||facesRoom(mid,n):facesRoom
      found+=mapMesh(m.geometry,m.matrixWorld.clone(),match,skip,bothSides)
      m.position.y=y;m.scale.y=s
      m.updateWorldMatrix(true,false)
    }
    geo.dispose()
    if(!found) {image.dispose();throw Error('exterior bake does not match')}
    texture=image
    texture.flipY=false
    texture.colorSpace=T.NoColorSpace
    // Islands sit close together, so mipmaps would mix light from unrelated faces.
    texture.generateMipmaps=false
    texture.minFilter=T.LinearFilter
    texture.needsUpdate=true
    uniforms.rcFacadeMap.value=texture
    loaded=true
    apply()
    ready(found)
  }
  load().catch(()=>{if(!closed) fail()})
  return {
    /** power 0 keeps live lighting, 1 uses the bake. gain matches the active exposure. */
    set(power,gain=1) {want=[power,gain];apply()},
    get loaded() {return loaded},
    dispose() {closed=true;texture?.dispose();blank.dispose()}
  }
}
