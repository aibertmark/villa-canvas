import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises'
import {flow} from '../src/render/flow.js'
import {collectResult} from '../src/render/cloud-walk.js'
import {decode,walkJobs} from '../src/render/walk-jobs.js'
import {createStore} from '../mcp/store.mjs'
import {collectProjectAssets,validateProject} from '../src/validate.js'
import {walkSignature} from '../src/geometry.js'
import {bindField} from '../src/surface-field.js'
import * as T from 'three'

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'rc-hd-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  await mkdir(join(root,'private/assets'),{recursive:true})
  await mkdir(join(root,'private/renders'))
  return root
}

test('Flow only sends a confirmed request when the credit check succeeds',async t=>{
  const root=await setup(t)
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
  const out=join(root,'fake.png')
  await writeFile(out,bytes)
  await writeFile(join(root,'private/renders/base.png'),bytes)
  let credits=0,calls=0
  const connect=run=>run(async(name,args)=>{
    if(name==='get_credits')return {authenticated:true,credits}
    assert.equal(name,'generate_image')
    calls++
    assert.equal(args.provider,'flow')
    assert.equal(args.count,1)
    assert.equal(args.reference_images[0],join(root,'private/renders/base.png'))
    return {status:'completed',files:[out]}
  },true)
  const a={action:'flow_image',purpose:'refine',sourceFile:'base.png',flowProject:'mock',prompt:'Italian'}
  assert.equal((await flow(root,{...a,dryRun:true},connect)).submitted,false)
  await assert.rejects(flow(root,a,connect),/确认/)
  a.confirmCloud=true
  await assert.rejects(flow(root,a,connect),/额度/)
  await assert.rejects(flow(root,{...a,sourceFile:'../base.png'},connect),/文件名/)
  credits=1
  assert.equal(calls,0)
  const saved=await flow(root,a,connect)
  assert.equal(calls,1)
  assert.deepEqual(await readFile(join(root,'private/assets',saved.file)),bytes)
  assert.deepEqual(await flow(root,{action:'flow_gallery'},connect),[saved])
})

test('HD result requires a matching room, checksum, resolution, field and panorama',async()=>{
  for(const size of [2048,4096]){
    const png=Buffer.alloc(100)
    png.write('89504e470d0a1a0a','hex')
    png.writeUInt32BE(size,16)
    png.writeUInt32BE(size,20)
    png.write('49454e44ae426082',92,'hex')
    const probe=Buffer.alloc(600)
    probe.write('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y '+size/2+' +X '+size+'\n')
    const files={light:png,field:png,probe}
    const meta={room:'test',size}
    for(const [k,v] of Object.entries(files))meta[k]=createHash('sha256').update(v).digest('hex')
    const result=await collectResult(meta,'test',size,async k=>files[k])
    assert.deepEqual(decode('test',result,size),files)
    assert.throws(()=>decode('test',result,256))
    await assert.rejects(collectResult(meta,'test',size,async()=>png),/校验/)
  }
})

test('full surface previews leave the store unchanged and invalidate across rooms',async t=>{
  const root=await setup(t)
  const raw=await readFile('example/project.json','utf8')
  await writeFile(join(root,'private/project.json'),raw)
  const store=createStore({root})
  const run=walkJobs(store,()=>assert.fail('preview cannot launch'))
  const args={action:'start',rate:60,budget:999,dryRun:true}
  assert.equal((await run(args)).bakeSize,2048)
  await assert.rejects(run({...args,bakeSize:1024}),/尺寸/)
  const {project:p}=await store.view()
  p.version=2
  const r=p.rooms[0],signature=walkSignature(p,r,2048)
  p.render={...p.render,walkMaps:[{room:r.id,light:'floor.png',field:'field.png',probe:'probe.hdr',signature,bakeSize:2048}]}
  validateProject(p)
  assert.ok(collectProjectAssets(p).has('field.png'))
  p.rooms.at(-1).height+=.2
  assert.notEqual(walkSignature(p,r,2048),signature)
  assert.equal(await readFile(join(root,'private/project.json'),'utf8'),raw)
})

test('changing rooms updates surface light in programs three.js has already compiled',()=>{
  const scene=new T.Scene(),m=new T.MeshStandardMaterial(),floor=new T.MeshStandardMaterial()
  let hooks=0
  m.onBeforeCompile=()=>{hooks++}
  scene.add(new T.Mesh(new T.BoxGeometry(),m),new T.Mesh(new T.BoxGeometry(),floor))
  const room=(x,floorMat)=>({bounds:{x,z:0,width:4,depth:5},elev:2,data:{height:3},materials:{floor:floorMat}})
  const compile=mat=>{const s={fragmentShader:'#include <aomap_fragment>',uniforms:{}};mat.onBeforeCompile(s);return s}
  const a=new T.Texture(),b=new T.Texture()
  const first=bindField(scene,room(0),a,2048)
  // Three.js compiles once, then keeps these uniforms for as long as the cache key is unchanged.
  const {uniforms}=compile(m),ground=compile(floor).uniforms,key=m.customProgramCacheKey()
  assert.equal(hooks,1)
  first.update(.5)
  assert.equal(uniforms.rcPower.value,.5)
  assert.equal(uniforms.rcTile.value,256)
  assert.equal(uniforms.rcField.value,a)
  first.dispose()
  assert.equal(uniforms.rcOn.value,0)
  assert.equal(uniforms.rcField.value,null)
  const second=bindField(scene,room(7,floor),b,4096)
  assert.equal(m.customProgramCacheKey(),key)
  assert.equal(uniforms.rcOn.value,1)
  assert.equal(uniforms.rcField.value,b)
  assert.equal(uniforms.rcTile.value,512)
  assert.equal(uniforms.rcOrigin.value.x,7)
  assert.deepEqual([uniforms.rcFloor.value,ground.rcFloor.value],[0,1])
  // A late clean-up of the previous room must not switch off the current one.
  first.dispose()
  assert.equal(uniforms.rcOn.value,1)
  second.dispose()
  assert.equal(uniforms.rcOn.value,0)
})
