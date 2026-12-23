import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,mkdir,rm,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {drive,driveView,storage} from '../src/render/drive.js'
import {createViewer} from '../server.mjs'

test('Drive preview rejects invalid IDs and never uploads automatically',async()=>{
  const fake={put:()=>assert.fail('unexpected upload')}
  await assert.rejects(driveView('../local',fake),/无效/)
  const load=async()=>({source:'private',project:JSON.parse(await readFile('example/project.json'))})
  await assert.rejects(drive('.', {action:'drive_save'},load,fake),/确认/)
  const summary=await drive('.',{action:'drive_save',dryRun:true},load,fake)
  assert.equal(summary.files,0)
})

const executable=spawnSync('rclone',['version']).status===0
test('isolated rclone store round trip, read-only stream, fake Flow, Colab queue',{skip:!executable},async t=>{
  const root=await mkdtemp(join(tmpdir(),'rc-drive-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const dst=join(root,'remote')+'/'
  const io=storage(dst)
  const p=JSON.parse(await readFile('example/project.json'))
  p.version=2
  p.materials[0].texture='test.png'
  const load=async()=>({source:'private',project:p})
  const local=join(root,'private/assets')
  await mkdir(local,{recursive:true})
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
  await writeFile(join(local,'test.png'),bytes)
  await writeFile(join(local,'other.png'),bytes)
  const {driveId}=await drive(root,{action:'drive_save',confirmCloud:true},load,io)
  assert.deepEqual(await readdir(join(dst,driveId,'assets')),['test.png'])
  await rm(join(root,'private'),{recursive:true})
  const request=(action,extra={})=>drive(root,{action,driveId,...extra},load,io)
  assert.equal((await request('drive_list'))[0].driveId,driveId)
  assert.equal((await request('drive_files'))[0].file,'test.png')
  const plan=await request('drive_queue',{confirmCloud:true,bakeSize:4096})
  assert.equal((await request('drive_status_job',{job:plan.job})).status,'queued')
  const scene=await io.json(driveId+'/scene-'+plan.job+'.json')
  assert.equal(scene._size,4096)
  assert.equal(scene._walk.length,p.rooms.length)
  const row=scene._walk[0]
  await io.put(driveId+'/maps.json',{revision:plan.revision,maps:[row]})
  assert.equal((await driveView(driveId,io)).project.render.walkMaps[0].field,row.field)
  const server=await createViewer({root,driveId,driveIO:io})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const url='http://127.0.0.1:'+server.address().port
  const project=await fetch(url+'/api/project')
  assert.equal(project.headers.get('x-room-read-only'),'1')
  assert.equal((await project.json()).source,'drive')
  assert.equal((await fetch(url+'/api/project',{method:'POST'})).status,405)
  assert.equal((await fetch(url+'/assets/other.png')).status,404)
  const res=await fetch(url+'/assets/test.png')
  assert.equal(res.headers.get('cache-control'),'no-store')
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes)
  let temp
  const saved=await drive(root,{driveId,action:'drive_flow',purpose:'refine',flowProject:'test',sourceFile:'test.png',
    prompt:'test',confirmCloud:true},load,io,fn=>fn(async(name,args)=>{
      if(name==='get_credits')return {authenticated:true,credits:1}
      temp=args.reference_images[0]
      assert.deepEqual(await readFile(temp),bytes)
      return {status:'completed',files:[temp]}
    },true))
  assert.deepEqual(await readFile(join(dst,driveId,'flow',saved.file)),bytes)
  await assert.rejects(readFile(temp),{code:'ENOENT'})
  await assert.rejects(readdir(local),{code:'ENOENT'})
})
