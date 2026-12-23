import {randomUUID,createHash} from 'node:crypto'
import {readFile,writeFile,mkdir,rename,lstat,link,unlink,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {walkSignature} from '../geometry.js'
import {prepare,checkCloud} from './cloud-walk.js'

const active=s=>['packing','running'].includes(s)
const exists=f=>lstat(f).then(s=>s.isFile()&&s.size>0,()=>false)
const read=async f=>JSON.parse(await readFile(f,'utf8'))
const alive=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}}
function range(n,min,max){
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('需要 '+min+' 至 '+max+' 的整数')
  return n
}
function fingerprint(p){
  const {walkMaps,walkQuality,facadeMap,...render}=p.render||{}
  return createHash('sha256').update(JSON.stringify({...p,version:2,render,experience:undefined})).digest('hex')
}
export function decode(room,result,size=256){
  if(result?.room!==room)throw Error('房间不匹配')
  const light=Buffer.from(result.light,'base64'),probe=Buffer.from(result.probe,'base64')
  const field=size>256?Buffer.from(result.field,'base64'):null
  function png(buf){
    return buf.length>=64&&buf.length<=size*size*5+65536&&
      buf.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
      buf.readUInt32BE(16)===size&&buf.readUInt32BE(20)===size&&
      buf.subarray(-8).toString('hex')==='49454e44ae426082'
  }
  const w=Math.max(512,size)
  if(!png(light)||(field&&!png(field))||probe.length<512||probe.length>w*w*3+65536||
    !probe.subarray(0,512).toString('latin1').startsWith('#?RADIANCE\n')||
    !probe.subarray(0,512).toString('latin1').includes('\n-Y '+(w/2)+' +X '+w+'\n'))throw Error('贴图无效')
  return field?{light,probe,field}:{light,probe}
}

export function walkJobs(store,setup=prepare){
  const root=store.root,dir=join(root,'private','walk-jobs'),assets=join(root,'private','assets')
  const lock=join(dir,'active')
  const file=id=>join(dir,id+'.json')
  async function get(id){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('任务 ID 无效')
    const j=await read(file(id))
    if(active(j.state)&&!alive(j.pid))j.state='interrupted'
    return j
  }
  async function list(){
    const names=await readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e})
    return (await Promise.all(names.filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).map(n=>get(n.slice(0,-5))))).sort((a,b)=>b.created-a.created)
  }
  async function attach(j,t,result,signal){
    const maps=decode(t.room,result,j.bakeSize),base='cloud'+j.samples+'-'+randomUUID()
    const row={room:t.room,signature:t.signature,light:base+'.png',probe:base+'.hdr'}
    const files=[]
    try{
      if(maps.field) Object.assign(row,{field:base+'-field.png',bakeSize:j.bakeSize})
      for(const key of Object.keys(maps)){
        const path=join(assets,row[key])
        await writeFile(path,maps[key],{flag:'wx',mode:0o600})
        files.push(path)
      }
      await store.transact(({project:p})=>{
        signal.throwIfAborted()
        if(fingerprint(p)!==j.scene)throw Error('场景已变化')
        p.render??={}
        p.render.walkMaps=[...(p.render.walkMaps||[]).filter(m=>m.room!==t.room),row]
      },{scheme:j.scheme})
      Object.assign(t,row)
    }catch(e){await Promise.allSettled(files.map(f=>unlink(f)));throw e}
  }
  async function start(a,parent){
    if(a.scheme!==undefined&&!['A','B'].includes(a.scheme))throw Error('方案无效')
    const {source,project:p,scheme}=await store.view(a.scheme)
    if(source!=='private')throw Error('需要已保存项目')
    const bakeSize=a.bakeSize??2048
    if(![256,2048,4096].includes(bakeSize))throw Error('无效光照尺寸')
    const j={bakeSize,id:randomUUID(),pid:process.pid,created:Date.now(),scheme,backend:a.backend||'colab-cli',
      samples:range(a.samples??16,1,128),seconds:range(a.seconds??600,30,3600),parallel:range(a.parallel??1,1,8),
      retries:range(a.retries??1,0,3),rate:range(a.rate,1,1000000),budget:range(a.budget,1,100000000),
      reserved:parent?.reserved||0,parent:parent?.id,scene:fingerprint(p),tasks:[],skipped:0,done:0}
    if(parent&&parent.scene!==j.scene)throw Error('场景已变化，请重新估算')
    const rooms=p.rooms.filter(r=>parent?parent.tasks.some(t=>t.room===r.id&&t.state!=='ready'):!a.room||a.room===r.id)
    if(!rooms.length)throw Error('没有符合条件的房间')
    for(const r of rooms){
      const signature=walkSignature(p,r,bakeSize)
      const old=p.render?.walkMaps?.find(m=>m.room===r.id)
      if(!a.force&&(old?.bakeSize??256)===bakeSize&&(bakeSize===256||old?.field&&await exists(join(assets,old.field)))&&old?.signature===signature&&old.light.startsWith('cloud'+j.samples+'-')&&
          await exists(join(assets,old.light))&&await exists(join(assets,old.probe))){j.skipped++;continue}
      j.tasks.push({room:r.id,signature,attempts:0,state:'pending'})
    }
    j.reserve=Math.ceil(j.rate*j.seconds/3600)
    j.firstPass=j.tasks.length*j.reserve
    if(a.dryRun===true||!j.tasks.length)return {...j,state:j.tasks.length?'preview':'current'}
    if(a.confirmCloud!==true)throw Error('请确认上传完整场景和云费用 confirmCloud')
    if(j.reserved+j.reserve>j.budget)throw Error('预算不足')
    await mkdir(dir,{recursive:true,mode:0o700})
    await mkdir(assets,{recursive:true})
    if(!(await lstat(dir)).isDirectory()||!(await lstat(assets)).isDirectory())throw Error('目录无效')
    const owner=join(dir,j.id+'.owner')
    await writeFile(owner,JSON.stringify({id:j.id,pid:j.pid}),{flag:'wx',mode:0o600})
    try{
      await link(owner,lock)
    }catch(e){
      if(e.code!=='EEXIST')throw e
      const current=await read(lock)
      if(alive(current.pid))throw Error('已有任务 '+current.id)
      await link(owner,join(dir,current.id+'.claimed'))
      if((await read(lock)).id!==current.id)throw Error('任务状态已改变')
      await unlink(lock)
      await link(owner,lock)
    }finally{await unlink(owner).catch(()=>{})}
    let pending=Promise.resolve()
    function save(state){
      if(state)j.state=state
      j.done=j.tasks.filter(t=>t.state==='ready').length
      const json=JSON.stringify(j),dst=file(j.id)
      pending=pending.then(async()=>{
        await writeFile(dst+'.tmp',json,{mode:0o600})
        await rename(dst+'.tmp',dst)
      })
      return pending
    }
    const ctl=new AbortController(),signal=ctl.signal,queue=[...j.tasks]
    let cloud,limited=false,stale=false
    async function worker(){
      while(queue.length&&!signal.aborted){
        const t=queue.shift()
        for(let i=0;i<=j.retries&&!signal.aborted;i++){
          if(fingerprint((await store.view(scheme)).project)!==j.scene){stale=true;ctl.abort();return}
          if(signal.aborted)return
          if(j.reserved+j.reserve>j.budget){limited=true;return}
          j.reserved+=j.reserve
          t.state='running';t.attempts++
          await save()
          try{
            const timeout=AbortSignal.timeout(j.seconds*1000)
            const data=await cloud.run(t.room,AbortSignal.any([signal,timeout]))
            timeout.throwIfAborted()
            await attach(j,t,data,signal)
            t.state='ready'
            break
          }catch(e){
            if(e.session){j.warning=e.message;ctl.abort()}
            if(e.message==='场景已变化'){stale=true;ctl.abort()}
            t.state=signal.aborted?'cancelled':'failed'
            if(i<j.retries&&!signal.aborted)await delay(1000*(i+1),undefined,{signal}).catch(()=>{})
          }
        }
        await save()
      }
    }
    async function run(){
      const timer=setInterval(async()=>{if(await exists(file(j.id)+'.stop'))ctl.abort()},400)
      try{
        cloud=await setup(root,p,j,signal)
        await save('running')
        const settled=await Promise.allSettled(Array.from({length:Math.min(j.parallel,queue.length)},worker))
        if(settled.some(r=>r.status==='rejected'))j.error='调度或写入失败'
      }catch(e){j.error=e.message.slice(0,160)}
      finally{
        clearInterval(timer)
        if(cloud)await cloud.close().catch(()=>{j.warning='请检查临时存储对象'})
        await save(stale?'stale':signal.aborted?'cancelled':limited?'budget':
          j.error||j.tasks.some(t=>t.state!=='ready')?'failed':'completed')
      }
    }
    try{
      if(parent&&(await list()).some(r=>r.parent===parent.id))throw Error('请选择最新续跑任务')
      await save('packing')
    }catch(e){await unlink(lock);throw e}
    void run().catch(()=>{}).finally(()=>unlink(lock).catch(()=>{}))
    return structuredClone(j)
  }
  return async a=>{
    if(store.example)throw Error('示例只读')
    if(a.backend&&!['colab-cli','modal','runpod'].includes(a.backend))throw Error('云后端无效')
    if(a.action==='check')return checkCloud(root,a.backend||'colab-cli')
    if(a.action==='list')return (await list()).slice(0,20)
    if(a.action==='start')return start(a)
    const job=await get(a.job)
    if(a.action==='status')return job
    if(a.action==='cancel'){
      if(active(job.state))await writeFile(file(job.id)+'.stop','1',{mode:0o600})
      return job
    }
    if(a.action==='resume'){
      if(active(job.state))throw Error('任务仍在运行')
      return start({...job,bakeSize:job.bakeSize??256,force:true,budget:a.budget??job.budget,dryRun:a.dryRun,confirmCloud:a.confirmCloud},job)
    }
    throw Error('未知操作')
  }
}
