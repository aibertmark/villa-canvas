import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {readFile,writeFile,unlink,stat} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {findBlenderBinary} from '../blender.js'
import {visualModel} from '../visual.js'
import {loadCloudConfig} from './config.js'
import {findColabBinary} from './colab-cli.js'

const exec=promisify(execFile)
const repo=join(import.meta.dirname,'../..')
const validBucket=()=>/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(process.env.RC_BAKE_BUCKET||'')
export async function checkCloud(root,backend){
  const cfg=await loadCloudConfig({root})
  const local=(await findBlenderBinary()).available
  if(backend==='colab-cli'){
    const cli=await findColabBinary()
    if(!cli.available)return {local,ready:false,message:'未检测到 Colab CLI'}
    try{
      await exec(cli.binary,['--auth='+cfg.colabAuth,'sessions'],{timeout:15000})
      return {local,ready:local&&cfg.colabGpu!=='CPU',message:'Colab 会话查询成功 · '+cfg.colabGpu}
    }catch{return {local,ready:false,message:'Colab 会话查询失败，请核对登录与网络'}}
  }
  const aws=await exec('aws',['--version'],{timeout:5000}).then(()=>true,()=>false)
  const endpoint=backend==='modal'?Boolean(cfg.modalApiToken&&/^https:\/\//.test(cfg.modalEndpointUrl)):
    Boolean(cfg.runpodApiKey&&/^[\w-]+$/.test(cfg.runpodEndpointId))
  const missing=[!endpoint&&'端点或密钥',!validBucket()&&'RC_BAKE_BUCKET',!aws&&'AWS CLI'].filter(Boolean)
  return {local,ready:local&&!missing.length,message:missing.length?'缺少 '+missing.join('、'):'本机配置齐全，远程 Worker 未验证'}
}

async function request(url,key,signal,data){
  const res=await fetch(url,{signal,redirect:'error',method:data?'POST':'GET',headers:{
    Authorization:'Bearer '+key,'Content-Type':'application/json'},body:data&&JSON.stringify(data)})
  if(!res.ok)throw Error('HTTP '+res.status)
  let bytes=0
  const chunks=[]
  for await(const chunk of res.body){
    if((bytes+=chunk.length)>4194304)throw Error('结果过大')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}

export async function dispatch(cfg,backend,payload,signal){
  if(backend==='modal')return request(cfg.modalEndpointUrl,cfg.modalApiToken,signal,payload)
  const base='https://api.runpod.ai/v2/'+cfg.runpodEndpointId
  const token=cfg.runpodApiKey
  const {id}=await request(base+'/run',token,signal,{input:payload,policy:{executionTimeout:payload.seconds*1000}})
  if(typeof id!=='string'||!/^[-\w]+$/.test(id))throw Error('提交失败')
  let finished=false
  try{
    while(true){
      const job=await request(base+'/status/'+id,token,signal)
      if(['IN_QUEUE','IN_PROGRESS'].includes(job.status)){await delay(2500,undefined,{signal});continue}
      finished=true
      if(job.status==='COMPLETED')return job.output
      throw Error('任务失败')
    }
  }finally{
    if(!finished)await request(base+'/cancel/'+id,token,AbortSignal.timeout(8000),{}).catch(()=>{})
  }
}

export async function collectResult(meta,room,size,download){
  if(meta?.room!==room||meta.size!==size)throw Error('云端结果不匹配')
  const result={room}
  for(const key of size===256?['light','probe']:['light','probe','field']){
    const bytes=await download(key)
    if(createHash('sha256').update(bytes).digest('hex')!==meta[key])throw Error('下载校验失败')
    result[key]=bytes
  }
  return result
}

async function colab(cfg,scene,room,seconds,signal,size){
  const cli=await findColabBinary()
  const name='rc_'+randomUUID().slice(0,8)
  const run=(cmd,...args)=>exec(cli.binary,['--auth='+cfg.colabAuth,cmd,'-s',name,...args],
    {signal:cmd==='stop'?undefined:signal,timeout:cmd==='stop'?30000:seconds*1000,maxBuffer:8388608})
  const tmp=scene+name
  try{
    await run('new','--gpu',cfg.colabGpu)
    let count=0
    const sha=createHash('sha256')
    for await(const chunk of createReadStream(scene,{highWaterMark:8388608,signal})){
      sha.update(chunk)
      await writeFile(tmp,chunk,{mode:0o600})
      await run('upload',tmp,'/content/part-'+count++)
    }
    for(const file of ['render_scene.py','bake_walk.py','build_scene.py'])
      await run('upload',join(repo,'blender',file),'/content/'+file)
    await run('exec','--timeout','0','--env','RC_ROOM='+room,'--env','RC_COUNT='+count,
      '--env','RC_DIGEST='+sha.digest('hex'),'--env','RC_SECONDS='+seconds,'-f',join(repo,'cloud/colab_render_worker.py'))
    await unlink(tmp)
    await run('download','/content/result.json',tmp)
    const meta=JSON.parse(await readFile(tmp,'utf8'))
    return await collectResult(meta,room,size,async key=>{
      const length=rangeBytes(meta[key+'Bytes'])
      const chunks=[]
      for(let i=0;i<Math.ceil(length/4194304);i++){
        await unlink(tmp)
        await run('download','/content/'+key+'-'+i,tmp)
        const bytes=await readFile(tmp)
        if(bytes.length!==Math.min(4194304,length-i*4194304))throw Error('下载不完整')
        chunks.push(bytes)
      }
      return Buffer.concat(chunks)
    })
  }finally{
    await unlink(tmp).catch(()=>{})
    await run('stop').catch(()=>{throw Object.assign(Error('检查 Colab 会话 '+name),{session:name})})
  }
}

function rangeBytes(n){
  if(!Number.isSafeInteger(n)||n<1||n>96*1024*1024)throw Error('结果尺寸无效')
  return n
}

export async function prepare(root,p,job,signal){
  const check=await checkCloud(root,job.backend)
  if(!check.ready)throw Error(check.local?check.message:'缺少 Blender')
  const cfg=await loadCloudConfig({root})
  const blender=await findBlenderBinary()
  const base=join(root,'private','.walkcloud-'+job.id)
  const scene=base+'.blend',walkKey='rc-walk/'+job.id+'.blend'
  const uri='s3://'+process.env.RC_BAKE_BUCKET+'/'+walkKey
  let uploaded=false,digest
  async function close(){
    for(const ext of ['.blend','.blend1','.json'])await unlink(base+ext).catch(()=>{})
    if(uploaded)await exec('aws',['s3','rm',uri],{timeout:60000})
  }
  try{
    await writeFile(base+'.json',JSON.stringify({...visualModel(p),_size:job.bakeSize,_samples:job.samples,_walk:job.tasks.map(t=>t.room)}),{flag:'wx',mode:0o600})
    await exec(blender.binary,['-b','--factory-startup','--disable-autoexec','--python-exit-code','1','-P',
      join(repo,'blender/bake_walk.py'),'--',base+'.json','pack'],{signal,timeout:900000,maxBuffer:33554432})
    if(job.backend!=='colab-cli'){
      const hash=createHash('sha256')
      for await(const part of createReadStream(scene,{signal}))hash.update(part)
      digest=hash.digest('hex')
      uploaded=true
      await exec('aws',['s3','cp',scene,uri,'--sse','AES256','--only-show-errors'],{signal,timeout:900000})
    }
    return {close,async run(room,abort){
      if(job.backend==='colab-cli')return colab(cfg,scene,room,job.seconds,abort,job.bakeSize)
      const resultKey='rc-walk/'+randomUUID()
      const remote='s3://'+process.env.RC_BAKE_BUCKET+'/'+resultKey+'/'
      const tmp=base+'-'+randomUUID()
      try{
        const meta=await dispatch(cfg,job.backend,{room,walkKey,digest,seconds:job.seconds,resultKey},abort)
        return await collectResult(meta,room,job.bakeSize,async key=>{
          await exec('aws',['s3','cp',remote+key,tmp,'--only-show-errors'],{signal:abort,timeout:180000})
          rangeBytes((await stat(tmp)).size)
          return readFile(tmp)
        })
      }finally{
        await unlink(tmp).catch(()=>{})
        await exec('aws',['s3','rm',remote,'--recursive','--only-show-errors'],{timeout:60000})
          .catch(()=>{job.warning='请检查临时存储对象'})
      }
    }}
  }catch{
    await close().catch(()=>{job.warning='请检查临时存储对象'})
    throw Error('场景打包或上传失败')
  }
}
