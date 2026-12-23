import {dialog,node,action,field,select,number} from './review-panel.js'
import {catalog,checkConfig,deviceTypes,identify,moods,nodeList,recommend,roomKeys,stamp,stateFor,supported} from './interactions.js'
import {validateProject} from './validate.js'
import {slidingDoor} from './walk.js'

export async function interactionPanel(p,item,apply) {
  const {dlg,form,view}=dialog('设备交互 · '+item.name)
  const status=dlg.querySelector('[role=status]')
  const old=item.interaction||{}
  const kind=select(form,'交互模板',[['auto','自动识别 · '+catalog[identify({...item,interaction:undefined})].label],...deviceTypes.map(k=>[k,catalog[k].label])])
  kind.value=old.type||'auto'
  const sound=select(form,'操作音效',[['auto','自动'],['silent','静音'],['motor','电机'],['water','流水'],['click','按键'],['chime','提示音']])
  sound.value=old.sound||'auto'
  const initial=stateFor(item)
  const bool=(row,label,v)=>{const s=select(row,label,[['0','关闭'],['1','开启']]);s.value=String(+v);return s}
  const power=bool(form,'初始电源',initial.power),open=bool(form,'初始开合',initial.open)
  const level=number(form,'强度 %',initial.level,0,100)
  const resolved=()=>kind.value==='auto'?identify({...item,interaction:undefined}):kind.value
  view.append(node('h3','场景联动'),node('p','保留默认会跟随内置场景。针对本设备设置例外，可以让同一房间的两台设备各自响应。'))
  const rules=moods.map(name=>{
    const row=node('section'),rule=old.scenes?.[name]||{}
    view.append(row)
    row.append(node('strong',name))
    const option=(key,label)=>{
      const s=select(row,name+label,[['','跟随默认'],['1','开启'],['0','关闭']])
      if(key in rule) s.value=String(+rule[key])
      return s
    }
    const power=option('power','电源'),open=option('open','开合')
    const level=number(row,name+'强度 %',rule.level??'',0,100)
    level.required=false;level.placeholder='跟随默认'
    return ()=>[name,{...(power.value?{power:power.value==='1'}:{}),...(open.value?{open:open.value==='1'}:{}),...(level.value?{level:+level.value}:{})}]
  })
  const hint=node('p'),toolbar=node('section'),parts=node('article')
  view.append(node('h3','模型零件与动作'),hint,toolbar,parts)
  const nodes=[]
  if(item.asset) {
    hint.textContent='正在读取模型节点…'
    try {
      const res=await fetch('/assets/'+encodeURIComponent(item.asset))
      if(!res.ok) throw Error('无法读取模型')
      nodes.push(...nodeList(new Uint8Array(await res.arrayBuffer())))
    } catch(err) {hint.textContent=err.message+'，可关闭面板并检查文件。';return}
  }
  hint.textContent=(item.asset?'默认场景共 '+nodes.length+' 个节点。':'当前为程序化模型，可绑定整体。')+'旋转使用度，连续旋转使用度/秒，平移使用米。转轴坐标相对于节点局部原点。屏幕绑定需要电视模板。'
  let automatic=old.bindings===undefined
  const rows=new Map()
  function add(b={node:-1,action:'rotate',axis:'y',trigger:'open',amount:90}) {
    if(rows.size>=24) {status.textContent='最多配置 24 个动作';return}
    const container=node('fieldset'),top=node('section'),bottom=node('section')
    container.append(top,bottom);parts.append(container)
    const target=select(top,'模型节点',[[-1,'整体'],...nodes.map(n=>[n.node,'#'+n.node+' '+n.name])])
    if(b.node!==-1&&!nodes.some(n=>n.node===b.node)) target.add(new Option('失效节点 '+b.node,b.node))
    target.value=String(b.node)
    const motion=select(top,'动作',[['rotate','旋转'],['slide','平移'],['spin','连续旋转'],['light','发光'],['screen','电视屏幕'],['button','按钮']])
    motion.value=b.action
    const trigger=select(top,'触发条件',[['open','开合'],['power','电源']])
    trigger.value=b.trigger
    const axis=select(top,'轴向',['x','y','z'].map(k=>[k,k.toUpperCase()]))
    axis.value=b.axis
    const amount=number(top,'幅度',b.amount,-1440,1440)
    amount.step='any'
    const pivot=['X','Y','Z'].map((s,i)=>{
      const v=number(bottom,'转轴 '+s,b.pivot?.[i]??0,-100,100)
      v.step='any';return v
    })
    const color=field(bottom,'发光颜色',node('input'))
    color.type='color';color.value=b.color||'#ffe3ab'
    bottom.append(action('移除此动作',()=>{automatic=false;rows.delete(container);container.remove()}))
    container.oninput=()=>{automatic=false}
    motion.onchange=()=>{
      automatic=false
      amount.value=({rotate:90,slide:.35,spin:240,light:2,button:1,screen:1})[motion.value]
      trigger.value=['rotate','slide'].includes(motion.value)?'open':'power'
    }
    rows.set(container,()=>({node:+target.value,action:motion.value,axis:axis.value,amount:+amount.value,trigger:trigger.value,pivot:pivot.map(n=>+n.value),color:color.value}))
  }
  function populate(list) {rows.clear();parts.replaceChildren();list.forEach(add)}
  populate(old.bindings??recommend(nodes,resolved()))
  toolbar.append(action('新增动作',()=>{automatic=false;add()}),action('按节点名称推荐',()=>{
    const list=recommend(nodes,resolved())
    if(!list.length) {status.textContent='未识别到独立零件，请手动选择节点。';return}
    automatic=false;populate(list)
  }))
  kind.onchange=()=>{if(automatic) populate(recommend(nodes,resolved()))}
  const commit=action('应用设备交互',()=>{
    try {
      if(![...dlg.querySelectorAll('input')].every(el=>el.reportValidity())) return
      const config={sound:sound.value,power:power.value==='1',open:open.value==='1',level:+level.value}
      if(kind.value!=='auto') config.type=kind.value
      if(!automatic) config.bindings=[...rows.values()].map(fn=>fn())
      config.scenes=Object.fromEntries(rules.map(fn=>fn()).filter(([,v])=>Object.keys(v).length))
      const copy=structuredClone(p)
      copy.version=2
      const candidate=copy.items.find(i=>i.id===item.id)
      if(kind.value==='none') candidate.interaction=stamp({type:'none'})
      else {
        if(resolved()==='none') throw Error('无法自动识别，请选择模板或自定义。')
        candidate.interaction=stamp(config)
      }
      checkConfig(candidate,nodes)
      validateProject(copy)
      apply(()=>{p.version=2;item.interaction=candidate.interaction})
    } catch(error) {status.textContent=error.message}
  })
  dlg.firstChild.insertBefore(commit,status)
  view.append(action('清除配置并恢复自动识别',()=>{apply(()=>{delete item.interaction});dlg.close()}))
}

export function writeExperience(project,{units,settings,doors,nav,night,show,rotate}) {
  project.version=2
  project.experience=stamp({...project.experience,night,show,rotate})
  for(const r of project.rooms) {
    const state=settings[r.id]
    if(state) r.experience=stamp(Object.fromEntries(roomKeys.map(k=>[k,state[k]])))
  }
  for(const i of project.items||[]) {
    if(i.cabinet) i.cabinetState=stamp({open:!!doors['cab:'+i.id]})
    else if(supported(i)&&units[i.id]) i.interaction=stamp({...i.interaction,...units[i.id].state})
  }
  for(const v of nav.doors) {
    const owners=v.w.index===undefined?project.walls:project.rooms
    const o=owners?.find(r=>r.id===v.r.id)?.openings?.find(o=>o.id===v.o.id)
    if(o) o.experience=stamp({open:!!doors[v.id],sliding:v.sliding??slidingDoor(v.o)})
  }
  validateProject(project)
}
