import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {homedir} from 'node:os'
import {join,basename,isAbsolute} from 'node:path'
import {randomUUID} from 'node:crypto'
import {lstat,readFile,writeFile,mkdir,readdir} from 'node:fs/promises'

const styles={
  art:'Create a standalone fine art print for an Italian quiet luxury villa. Edge to edge artwork only, no frame, no interior, no typography.',
  reference:'Create a photorealistic Italian quiet luxury architectural design reference. Use natural stone, walnut and restrained lighting.',
  refine:'Refine the first image into an architectural photograph. Preserve its exact camera, geometry, openings and furniture placement. Other images are style references only. Italian quiet luxury.'
}
const imageName=/^[a-z0-9][a-z0-9_-]{0,150}\.(?:png|jpe?g|webp)$/i
const outputName=/^flow-(art|reference|refine)-[a-f0-9-]{36}\.(?:png|jpg|webp)$/
const regular=async path=>{
  const s=await lstat(path)
  if(!s.isFile()||s.size<12||s.size>32*1024*1024)throw Error('图片文件无效或超过 32 MB')
}
async function directory(path){
  if(!(await lstat(path)).isDirectory())throw Error('素材目录无效')
}
export async function withFlow(run){
  const binary=process.env.RC_GFLOW_MCP||join(homedir(),'.local','bin','gflow')
  const client=new Client({name:'villa-canvas',version:'1.0.0'})
  const args=['mcp','run']
  if(process.env.RC_GFLOW_NO_SPEND==='1')args.push('--no-spend')
  const transport=new StdioClientTransport({command:binary,args,stderr:'ignore'})
  try{
    await client.connect(transport)
    const {tools}=await client.listTools()
    const enabled=process.env.RC_GFLOW_NO_SPEND!=='1'&&tools.some(t=>t.name==='gflow_generate_image')
    return await run(async(name,args={})=>{
      const r=await client.callTool({name:'gflow_'+name,arguments:args},undefined,{timeout:600000})
      const v=r.structuredContent??JSON.parse(r.content[0].text)
      if(r.isError||['error','failed'].includes(v.status))throw Error('Flow 请求失败，请在 Flow 查看状态，避免重复提交')
      return v
    },enabled)
  }finally{await client.close()}
}

let busy=false
export async function flow(root,a,connect=withFlow){
  const folder=join(root,'private'),assets=join(folder,'assets')
  await directory(folder)
  if(a.action==='flow_gallery'){
    await directory(assets)
    return (await readdir(assets)).filter(n=>outputName.test(n)).map(file=>({file,url:'/assets/'+file}))
  }
  if(a.action==='flow_status')return connect(async(call,enabled)=>{
    const auth=await call('auth_status')
    if(auth.status!=='authenticated')return {authenticated:false,enabled:false,projects:[]}
    const v=await call('list_projects',{limit:50})
    return {authenticated:true,enabled,projects:v.projects.map(p=>({id:p.project_id,title:p.title}))}
  })
  if(a.action!=='flow_image'||!Object.hasOwn(styles,a.purpose))throw Error('请选择 Flow 用途')
  if(!/^[a-zA-Z0-9_-]{1,120}$/.test(a.flowProject||'')||typeof a.flowProject!=='string')throw Error('请选择 Flow 项目')
  if(typeof a.prompt!=='string'||!a.prompt.trim()||a.prompt.length>1000)throw Error('请输入 1 到 1000 字提示词')
  const files=[]
  async function add(dir,name){
    if(typeof name!=='string'||!imageName.test(name))throw Error('参考图片文件名无效')
    const path=join(folder,dir)
    await directory(path)
    await regular(join(path,name))
    files.push(join(path,name))
  }
  if(a.purpose==='refine')await add('renders',a.sourceFile)
  const refs=a.referenceAssets??[]
  if(!Array.isArray(refs)||refs.length>3)throw Error('参考图最多 3 张')
  for(const name of refs)await add('assets',name)
  const args={project:a.flowProject,prompt:styles[a.purpose]+'\n'+a.prompt.trim(),model:'nano2',
    aspect:a.purpose==='art'?'1:1':'16:9',provider:'flow',count:1,wait:true,
    ...(files.length?{reference_images:files}:{})}
  if(a.dryRun===true)return {...args,reference_images:files.map(f=>basename(f)),submitted:false}
  if(a.confirmCloud!==true)throw Error('需要确认图片上传及可能的额度消耗')
  if(busy)throw Error('已有 Flow 任务运行中')
  busy=true
  try{
    await mkdir(assets,{recursive:true})
    await directory(assets)
    return await connect(async(call,enabled)=>{
      if(!enabled)throw Error('Flow 生成功能未开放')
      const status=await call('get_credits',{refresh:true})
      if(!status.authenticated||!(Number(status.credits)>0))throw Error('额度不足或无法核实，已停止')
      let output
      try{
        const v=await call('generate_image',args)
        output=v.files?.[0]
        if(v.status!=='completed'||typeof output!=='string'||!isAbsolute(output))throw Error()
        await regular(output)
        const bytes=await readFile(output)
        const ext=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
          bytes[0]===255&&bytes[1]===216?'jpg':bytes.toString('ascii',8,12)==='WEBP'?'webp':null
        if(!ext)throw Error()
        const file='flow-'+a.purpose+'-'+randomUUID()+'.'+ext
        await writeFile(join(assets,file),bytes,{flag:'wx',mode:0o600})
        return {file,url:'/assets/'+file}
      }catch{throw Error('Flow 未返回可导入图片，可能已计费。请先检查 Flow 项目，系统不会自动重试')}
    })
  }finally{busy=false}
}
