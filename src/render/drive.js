import {spawn} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,rm,lstat} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pipeline} from 'node:stream/promises'
import {validateProject,collectProjectAssets} from '../validate.js'
import {visualModel} from '../visual.js'
import {facadeSignature,walkSignature} from '../geometry.js'
import {flow} from './flow.js'

const key=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const asset=/^[a-z0-9][a-z0-9_-]{0,95}\.(png|jpe?g|webp|pdf|dxf|glb|gltf|hdr|exr)$/i
const picture=/^[a-z0-9][a-z0-9_-]{0,95}\.(png|jpe?g|webp)$/i
const digest=s=>createHash('sha256').update(s).digest('hex')
const binary=process.env.RC_RCLONE||['/usr/local/bin/rclone','/opt/homebrew/bin/rclone'].find(existsSync)||'rclone'
const remote=process.env.RC_DRIVE_REMOTE||'roomcanvas'
const base=remote+':RoomCanvas/'
function id(value){
  if(typeof value!=='string'||!key.test(value))throw Error('Drive 快照 ID 无效')
  return value
}
// Network failures come first: rclone also reports them while refreshing a token.
const reasons=[
  [/no such host|i\/o timeout|connection (refused|reset)|network is unreachable|TLS handshake|context deadline exceeded|proxyconnect/i,'无法连接 Google，请检查网络或代理'],
  [/address already in use|failed to start auth webserver/i,'授权端口被占用，请先结束其他 rclone 授权窗口'],
  [/access_denied/i,'Google 授权被拒绝，请重新授权并点击允许'],
  [/insufficient ?(authentication scopes|permission)/i,'Google Drive 权限不足，请重新授权'],
  [/empty token|invalid_grant|couldn't fetch token|token expired|config reconnect|invalid credentials|\b401\b/i,'Google Drive 授权未完成或已失效，请点击「授权 Google Drive」重新授权'],
  [/storageQuotaExceeded|storage quota/i,'Google Drive 空间不足'],
  [/rateLimitExceeded|quota exceeded/i,'Google Drive 请求过于频繁，请稍后重试'],
  [/(directory|object|file) not found/i,'Drive 中找不到所需文件']
]
export function driveError(log){
  const lines=log.split('\n').map(s=>s.trim()).filter(Boolean)
  const line=lines.findLast(s=>/CRITICAL|ERROR|Failed|error/.test(s))||lines.at(-1)||''
  const detail=line.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /,'')
    .replace(/https?:\/\/\S+/g,'[链接]')
    .replace(/ya29\.[\w.-]+|1\/\/[\w-]+|((?:access_token|refresh_token|client_secret|code|state)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi,(_,k)=>(k||'')+'[已隐藏]')
    .slice(0,240)
  const reason=reasons.find(([test])=>test.test(log))?.[1]||'Drive 访问失败'
  return Error(reason+(detail?'（rclone：'+detail+'）':''))
}
async function command(args,input,output,{timeout=1800000,started}={}){
  const proc=spawn(binary,args,{stdio:['pipe','pipe','pipe'],timeout})
  let log=''
  proc.stderr.setEncoding('utf8').on('data',part=>{log=(log+part).slice(-8192)})
  const exit=new Promise((resolve,reject)=>{
    proc.once('error',()=>reject(Error('无法启动 rclone')))
    proc.once('close',code=>code===0?resolve():reject(driveError(log)))
  })
  started?.(proc)
  proc.stdin.on('error',()=>{})
  proc.stdin.end(input)
  try{
    const collect=async()=>{
      let n=0
      const chunks=[]
      for await(const part of proc.stdout){
        if((n+=part.length)>32*1024*1024)throw Error('Drive 元数据过大')
        chunks.push(part)
      }
      return Buffer.concat(chunks).toString('utf8')
    }
    const [value]=await Promise.all([output?pipeline(proc.stdout,output):collect(),exit])
    return value
  }finally{if(proc.exitCode===null)proc.kill()}
}
let streams=0
const pending=[]
export function storage(prefix=base){
  const path=name=>prefix+name
  const cat=name=>command(['cat',path(name)])
  return {
    live:prefix===base,
    json:async name=>JSON.parse(await cat(name)),
    put:(name,value)=>command(['rcat',path(name)],JSON.stringify(value)),
    upload:(src,name)=>command(['copyto',src,path(name),'--immutable']),
    download:(name,dst)=>command(['copyto',path(name),dst,'--max-transfer','32M']),
    copy:(dir,names,target)=>command(['copy',dir,path(target),'--files-from-raw','-','--immutable','--no-traverse','--transfers','8'],names.join('\n')+'\n',undefined,{timeout:0}),
    list:async name=>JSON.parse(await command(['lsjson',path(name),'--max-depth','1'])),
    async stream(name,res){
      if(streams>=5)await new Promise(resolve=>pending.push(resolve))
      streams++
      try{
        if(!res.destroyed)await command(['cat',path(name),'--buffer-size','1M'],undefined,res)
      }finally{streams--;pending.shift()?.()}
    }
  }
}

async function configured(){
  if(!/^[a-zA-Z0-9_-]+$/.test(remote))throw Error('RC_DRIVE_REMOTE 名称无效')
  const names=await command(['listremotes','--long'])
  const found=names.split('\n').find(line=>line.startsWith(remote+':'))
  if(found&&!found.trim().match(/:\s+drive$/))throw Error('同名远端不是 Google Drive，请检查 RC_DRIVE_REMOTE')
  return !!found
}

// rclone waits on one fixed local port, so a new attempt must replace the previous one.
let signing
async function authorize(){
  const previous=signing
  const attempt=signing={cancelled:false}
  if(previous){
    previous.cancelled=true
    previous.proc?.kill()
    await previous.done
  }
  attempt.done=(async()=>{
    // `create` leaves the remote behind when sign-in is abandoned. `update` signs in again and keeps its options.
    const args=await configured()
      ?['config','update',remote,'config_is_local=true','config_refresh_token=true']
      :['config','create',remote,'drive','scope=drive','config_is_local=true']
    if(attempt.cancelled)throw Error('cancelled')
    const limit=300000,begun=Date.now()
    try{await command(args,undefined,undefined,{timeout:limit,started:proc=>{attempt.proc=proc}})}
    catch(err){
      if(Date.now()-begun>=limit)throw Error('等待 Google 授权超时，请重新点击「授权 Google Drive」')
      throw err
    }
  })().then(()=>null,err=>err)
  const err=await attempt.done
  if(signing===attempt)signing=undefined
  if(attempt.cancelled)throw Error('已改用新的授权请求')
  if(err)throw err
}

export async function driveView(value,io=storage()){
  const dir=id(value)+'/'
  if(io.live&&!await configured())throw Error('请先连接 Google Drive')
  const raw=await io.json(dir+'project.json')
  const project=validateProject(raw)
  const files=await io.list(dir)
  if(files.some(f=>f.Name==='maps.json')){
    const result=await io.json(dir+'maps.json')
    if(result.revision!==digest(JSON.stringify(raw)))throw Error('Drive 项目与烘焙版本不匹配')
    project.version=2
    for(const row of result.maps){
      const room=project.rooms.find(r=>r.id===row.room)
      if(!room||row.signature!==walkSignature(project,room,row.bakeSize))throw Error('Drive 光照签名不匹配')
      project.render??={}
      project.render.walkMaps=[...(project.render.walkMaps||[]).filter(m=>m.room!==row.room),row]
    }
    if(result.facade){
      if(result.facade.signature!==facadeSignature(project))throw Error('Drive 外立面光照签名不匹配')
      project.render??={}
      project.render.facadeMap=result.facade
    }
    validateProject(project)
  }
  const assets=collectProjectAssets(project)
  for(const name of assets)if(!asset.test(name))throw Error('Drive 素材名无效')
  return {project,source:'drive',revision:digest(JSON.stringify(project)),assets,
    stream:(name,res)=>{
      if(!assets.has(name))throw Error('素材未登记')
      return io.stream(dir+'assets/'+name,res)
    }}
}

async function files(io,dir){
  const rows=await io.list(dir)
  const names=[]
  for(const part of ['assets','flow']){
    if(!rows.some(f=>f.Name===part&&f.IsDir))continue
    for(const f of await io.list(dir+part))if(!f.IsDir&&picture.test(f.Name)&&f.Size<=32*1024*1024)
      names.push({file:f.Name,path:dir+part+'/'+f.Name})
  }
  return names
}

async function driveFlow(io,dir,a,connect){
  if(!a.flowProject||!a.prompt?.trim()||!['refine','art','reference'].includes(a.purpose))throw Error('请先选择 Flow 项目、填写提示词')
  const all=await files(io,dir)
  const refs=a.referenceAssets??[]
  if(!Array.isArray(refs)||refs.length>3)throw Error('最多三张参考图')
  const select=[...new Set([...refs,...(a.purpose==='refine'?[a.sourceFile]:[])])]
  const chosen=select.map(n=>{
    const item=all.find(v=>v.file===n)
    if(!item)throw Error('Drive 图片不存在')
    return item
  })
  if(a.dryRun===true)return {submitted:false,driveId:a.driveId,purpose:a.purpose,prompt:a.prompt,reference_images:select,aspect:a.purpose==='art'?'1:1':'16:9'}
  if(a.confirmCloud!==true)throw Error('需要确认 Drive 文件传输及 Flow 计费')
  const tmp=await mkdtemp(join(tmpdir(),'room-flow-'))
  try{
    for(const part of ['assets','renders'])await mkdir(join(tmp,'private',part),{recursive:true})
    for(const item of chosen){
      if(refs.includes(item.file))await io.download(item.path,join(tmp,'private/assets',item.file))
      if(item.file===a.sourceFile)await io.download(item.path,join(tmp,'private/renders',item.file))
    }
    const row=await flow(tmp,{...a,action:'flow_image'},connect)
    try{await io.upload(join(tmp,'private/assets',row.file),dir+'flow/'+row.file)}
    catch{throw Error('Flow 已生成，写回 Drive 失败。请从 Flow 项目取回，避免重复计费')}
    return {file:row.file,url:'/drive-image/'+a.driveId+'/'+row.file}
  }finally{await rm(tmp,{recursive:true,force:true})}
}

export async function drive(root,a,load,io=storage(),connect){
  if(a.action==='drive_status'){
    const ready=await configured()
    if(ready)await command(['lsf',remote+':','--dirs-only','--max-depth','1','--include','/RoomCanvas/'])
    return {ready,remote}
  }
  if(a.action==='drive_connect'){
    if(a.confirmCloud!==true)throw Error('请确认打开 Google 授权页')
    await authorize()
    return drive(root,{action:'drive_status'},load)
  }
  if(io.live&&a.action!=='drive_save'&&!await configured())throw Error('请先连接 Google Drive')
  if(a.action==='drive_list'){
    if(io.live&&!(await command(['lsf',remote+':','--dirs-only','--max-depth','1'])).split('\n').includes('RoomCanvas/'))return []
    const folders=(await io.list('')).filter(f=>key.test(f.Name)&&f.IsDir)
    return folders.map(f=>({driveId:f.Name,modified:f.ModTime,url:'/drive/'+f.Name})).sort((a,b)=>b.modified.localeCompare(a.modified))
  }
  if(a.action==='drive_save'){
    const {source,project}=await load()
    if(source!=='private')throw Error('请先保存本地项目')
    const names=[...collectProjectAssets(project)]
    if(names.some(n=>!asset.test(n)))throw Error('素材路径不合法')
    const folder=join(root,'private/assets')
    let bytes=0
    for(const name of names){
      const stat=await lstat(join(folder,name))
      if(!stat.isFile())throw Error('不支持符号链接')
      bytes+=stat.size
    }
    const summary={title:project.title,rooms:project.rooms.length,files:names.length,bytes}
    if(a.resumeId)id(a.resumeId)
    if(a.dryRun===true)return summary
    if(a.confirmCloud!==true)throw Error('需确认上传项目和全部引用素材')
    if(io.live&&!await configured())throw Error('请先连接 Google Drive')
    // project.json is written last, so a snapshot without it is an interrupted upload.
    const driveId=a.resumeId||randomUUID(),dir=driveId+'/'
    if(a.resumeId&&(await io.list(dir)).some(f=>f.Name==='project.json'))throw Error('该快照已上传完成，请新建快照')
    try{
      if(names.length)await io.copy(folder,names,dir+'assets')
      await io.put(dir+'project.json',project)
    }catch(err){throw Error('上传未完成，可传 resumeId='+driveId+' 续传：'+err.message)}
    return {...summary,driveId,url:'/drive/'+driveId}
  }
  const dir=id(a.driveId)+'/'
  if(a.action==='drive_jobs')return (await io.list(dir)).filter(v=>/^state-[a-f0-9-]{36}\.json$/.test(v.Name))
    .map(v=>({job:v.Name.slice(6,-5),modified:v.ModTime})).sort((a,b)=>b.modified.localeCompare(a.modified))
  if(a.action==='drive_add_image'){
    if(typeof a.sourceFile!=='string'||!picture.test(a.sourceFile))throw Error('底图名称无效')
    const folder=join(root,'private/renders')
    if(!(await lstat(folder)).isDirectory())throw Error('底图目录无效')
    const source=join(folder,a.sourceFile)
    const st=await lstat(source)
    if(!st.isFile()||st.size>32*1024*1024)throw Error('底图无效')
    if(a.dryRun===true)return {file:a.sourceFile,bytes:st.size}
    if(a.confirmCloud!==true)throw Error('请确认上传底图')
    const file='render-'+randomUUID()+a.sourceFile.slice(a.sourceFile.lastIndexOf('.'))
    await io.upload(source,dir+'flow/'+file)
    return {file,url:'/drive-image/'+a.driveId+'/'+file}
  }
  if(a.action==='drive_files')return (await files(io,dir)).map(({file,path})=>({file,path,url:'/drive-image/'+a.driveId+'/'+file}))
  if(a.action==='drive_flow')return driveFlow(io,dir,a,connect)
  if(a.action==='drive_status_job')return io.json(dir+'state-'+id(a.job)+'.json')
  if(a.action!=='drive_queue')throw Error('未知 Drive 操作')
  const project=validateProject(await io.json(dir+'project.json'))
  const revision=digest(JSON.stringify(project))
  const size=a.bakeSize??2048,samples=a.samples??16
  if(![2048,4096].includes(size)||!Number.isInteger(samples)||samples<1||samples>128)throw Error('烘焙参数无效')
  const rooms=project.rooms.filter(r=>!a.room||r.id===a.room)
  if(!rooms.length)throw Error('未找到房间')
  const shell=!a.room&&!!project.facade
  const plan={driveId:a.driveId,revision,size,samples,rooms:rooms.map(r=>r.id),...(shell?{facade:true}:{})}
  if(a.dryRun===true)return plan
  if(a.confirmCloud!==true)throw Error('请确认写入 Colab 队列')
  const job=randomUUID()
  const entries=rooms.map((r,i)=>({room:r.id,bakeSize:size,signature:walkSignature(project,r,size),
    light:'walk-'+job+'-'+i+'.png',field:'field-'+job+'-'+i+'.png',probe:'walk-'+job+'-'+i+'.hdr'}))
  await io.put(dir+'scene-'+job+'.json',{...visualModel(project),_walk:entries,_samples:samples,_size:size,
    ...(shell?{_shell:{light:'facade-'+job+'.png',model:'facade-'+job+'.glb',signature:facadeSignature(project)}}:{})})
  await io.put(dir+'state-'+job+'.json',{...plan,job,status:'queued',done:0})
  return {...plan,job,status:'queued'}
}
