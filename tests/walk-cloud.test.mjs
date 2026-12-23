import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,copyFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {createStore} from '../mcp/store.mjs'
import {walkJobs,decode} from '../src/render/walk-jobs.js'
import {dispatch} from '../src/render/cloud-walk.js'

function maps(room,size=256){
  const light=Buffer.alloc(100),probe=Buffer.alloc(600)
  light.write('89504e470d0a1a0a','hex')
  light.writeUInt32BE(size,16)
  light.writeUInt32BE(size,20)
  light.write('49454e44ae426082',92,'hex')
  probe.write('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y '+Math.max(256,size/2)+' +X '+Math.max(512,size)+'\n')
  return {room,...(size>256?{field:light.toString('base64')}:{}),light:light.toString('base64'),probe:probe.toString('base64')}
}
test('cloud transport uses the selected endpoint without GPU requests',async t=>{
  const data=maps('r')
  t.mock.method(globalThis,'fetch',async url=>Response.json(url.endsWith('/run')?{id:'abc'}:
    url.includes('/status/')?{status:'COMPLETED',output:data}:data))
  for(const backend of ['modal','runpod']){
    const result=await dispatch({modalEndpointUrl:'https://example.invalid',runpodEndpointId:'test'},backend,{seconds:60},new AbortController().signal)
    assert.deepEqual(result,data)
  }
  assert.throws(()=>decode('other',data))
  assert.throws(()=>decode('r',{...data,light:''}))
})

test('preview, approval, retry budget, resume and incremental reuse with fake worker',async t=>{
  const root=await mkdtemp(join(tmpdir(),'rc-walk-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  await mkdir(join(root,'private'))
  await copyFile('example/project.json',join(root,'private/project.json'))
  const store=createStore({root})
  let calls=0
  const run=walkJobs(store,async()=>({run:async room=>{
    if(!calls++)throw Error('simulated')
    return maps(room)
  },close:async()=>{}}))
  const args={action:'start',bakeSize:256,rate:60,budget:10}
  const preview=await run({...args,dryRun:true})
  assert.equal(preview.firstPass,preview.tasks.length*10)
  await assert.rejects(run(args),/confirmCloud/)
  assert.equal(calls,0)
  async function finish(job){
    for(let i=0;i<150;i++){
      await delay(30)
      const j=await run({action:'status',job:job.id})
      if(!['running','packing'].includes(j.state))return j
    }
    assert.fail('mock timeout')
  }
  args.room=preview.tasks[0].room
  const limited=await finish(await run({...args,confirmCloud:true}))
  assert.equal(limited.state,'budget')
  const resumed=await finish(await run({action:'resume',job:limited.id,budget:20,confirmCloud:true}))
  assert.equal(resumed.state,'completed')
  assert.equal(resumed.reserved,20)
  assert.equal((await run({...args,dryRun:true})).skipped,1)
  const hd=walkJobs(store,async(_root,_project,job)=>({
    run:async room=>maps(room,job.bakeSize),close:async()=>{}
  }))
  const done=await finish(await hd({...args,bakeSize:2048,confirmCloud:true}))
  assert.equal(done.state,'completed')
  const row=(await store.view()).project.render.walkMaps.find(m=>m.room===args.room)
  assert.equal(row.bakeSize,2048)
  assert.match(row.field,/-field\.png$/)
  assert.equal((await hd({...args,bakeSize:2048,dryRun:true})).skipped,1)
  assert.equal((await hd({...args,bakeSize:4096,dryRun:true})).skipped,0)
})
