import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import * as T from 'three'
import {bakedSurface,mapMesh} from '../src/facade-light.js'
import {facadeSignature} from '../src/geometry.js'
import {validateProject,collectProjectAssets} from '../src/validate.js'
import {drive,driveView} from '../src/render/drive.js'

// A baked 4 x 2 m wall facing +Z at z=1, as two triangles covering a quarter of the atlas.
const corners=[[0,0,1],[4,0,1],[4,2,1],[0,2,1]]
const uv=[[0,.5],[.5,.5],[.5,0],[0,0]]
const order=[0,1,2,0,2,3]
const match=bakedSurface(order.flatMap(i=>corners[i]),order.flatMap(i=>uv[i]))
const box=(w,h,d,x,y,z)=>({geo:new T.BoxGeometry(w,1,d),at:new T.Matrix4().compose(new T.Vector3(x,y,z),new T.Quaternion(),new T.Vector3(1,h,1))})

test('a viewer wall built differently samples the same atlas position',()=>{
  const {geo,at}=box(1,2,.2,2.5,1,.9)
  assert.equal(mapMesh(geo,at,match),2)
  const map=geo.attributes.rcFacade,slope=geo.attributes.rcFacadeSlope,pos=geo.attributes.position
  let seen=0
  for(let i=0;i<map.count;i++) {
    const p=new T.Vector3().fromBufferAttribute(pos,i).applyMatrix4(at)
    if(geo.attributes.normal.getZ(i)<.5) {assert.equal(map.getZ(i),0);continue}
    seen++
    assert.equal(map.getZ(i),1)
    assert.ok(Math.abs(map.getX(i)-p.x/8)<1e-6&&Math.abs(map.getY(i)-(.5-p.y/4))<1e-6)
    // Cutting the wall to 1 m must read the light that was baked at 1 m.
    const cut=map.getY(i)+slope.getY(i)*(1-slope.getZ(i))
    assert.ok(Math.abs(cut-.25)<1e-6)
  }
  assert.equal(seen,4)
})

test('faces beyond the bake, on another plane, turned away or facing a room stay live',()=>{
  for(const v of [box(2,2,.2,4,1,.9),box(1,2,.2,2,1,.95),box(1,2,.2,2,1,1.1)]) {
    assert.equal(mapMesh(v.geo,v.at,match),0)
    assert.equal(v.geo.attributes.rcFacade,undefined)
  }
  const roof=box(1,2,.2,2,1,1.1)
  assert.equal(mapMesh(roof.geo,roof.at,match,undefined,true),2)
  const inner=box(1,2,.2,2,1,.9)
  assert.equal(mapMesh(inner.geo,inner.at,match,()=>true),0)
})

const example=async()=>{
  const p=JSON.parse(await readFile('example/project.json'))
  p.version=2
  p.facade={wall:'#d8b98f'}
  return p
}

test('the exterior row is validated, listed and invalidated by shell changes only',async()=>{
  const p=await example()
  const signature=facadeSignature(p)
  p.render={facadeMap:{light:'facade-a.png',model:'facade-a.glb',size:4096,range:3.2,signature}}
  validateProject(p)
  const names=collectProjectAssets(p)
  assert.ok(names.has('facade-a.png')&&names.has('facade-a.glb'))
  p.rooms[0].name='renamed'
  p.items=[]
  assert.equal(facadeSignature(p),signature)
  p.rooms[0].height+=.1
  assert.notEqual(facadeSignature(p),signature)
  p.render.facadeMap.size=3000
  assert.throws(()=>validateProject(p),/分辨率/)
})

test('Drive queues the exterior with a full house and serves a matching result',async()=>{
  const p=await example(),files=new Map()
  const driveId='11111111-2222-4333-8444-555555555555',dir=driveId+'/'
  files.set(dir+'project.json',p)
  const io={json:async n=>structuredClone(files.get(n)),put:async(n,v)=>{files.set(n,structuredClone(v))},
    list:async()=>[...files.keys()].map(k=>({Name:k.slice(dir.length)}))}
  const queue=extra=>drive('.',{action:'drive_queue',driveId,confirmCloud:true,...extra},null,io)
  const one=await queue({room:p.rooms[0].id})
  assert.equal(one.facade,undefined)
  assert.equal(files.get(dir+'scene-'+one.job+'.json')._shell,undefined)
  const all=await queue()
  assert.equal(all.facade,true)
  const shell=files.get(dir+'scene-'+all.job+'.json')._shell
  files.set(dir+'maps.json',{revision:all.revision,maps:[],facade:{...shell,size:4096,range:2}})
  assert.deepEqual((await driveView(driveId,io)).project.render.facadeMap,{...shell,size:4096,range:2})
  files.get(dir+'maps.json').facade.signature='0'
  await assert.rejects(driveView(driveId,io),/签名不匹配/)
})

test('an interrupted upload names its snapshot and can be resumed once',async()=>{
  const project=await example(),load=async()=>({source:'private',project})
  const puts=[],io={list:async()=>[],put:async()=>{throw Error('offline')}}
  const save=extra=>drive('.',{action:'drive_save',confirmCloud:true,...extra},load,io)
  const error=await save().then(()=>null,e=>e)
  const resumeId=error.message.match(/resumeId=([0-9a-f-]{36})/)[1]
  io.put=async n=>{puts.push(n)}
  assert.equal((await save({resumeId})).driveId,resumeId)
  assert.deepEqual(puts,[resumeId+'/project.json'])
  io.list=async()=>[{Name:'project.json'}]
  await assert.rejects(save({resumeId}),/已上传完成/)
  await assert.rejects(save({resumeId:'../x'}),/无效/)
})
