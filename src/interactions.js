// Shared by the viewer, validator and stdio MCP server. No executable actions in project data.
export const presets={
  回家:[80,65,85,3200,true,false,true],
  会客:[100,90,100,4000,true,false,true],
  观影:[0,16,0,2600,false,true,true],
  睡眠:[0,5,0,2100,false,false,true],
  离家:[0,0,0,3500,false,false,false]
}
export function mood(name) {
  const [down,cove,main,k,curtain,tv,ac]=presets[name]
  return {down,cove,main,k,curtain,sheer:curtain,tv,ac,fridge:false,bar:false,window:false}
}

const entries=[
  ['tv','电视',/影音投影墙|电视|television|smart.?tv|\btv\b|^tv[ \d]/i,[1.45,.84,.09],'screen'],
  ['ac','空调',/空调|出风口|air.?condition|^ac\b/i,[.88,.3,.23],'vent'],
  ['hob','灶具',/灶台|燃气灶|电磁炉|灶具|cooktop|\bhob\b|\bstove\b/i,[.78,.06,.46],'flame'],
  ['hood','油烟机',/油烟机|烟机|range.?hood/i,[.9,.5,.5],'hood'],
  ['bar','迷你吧',/酒柜|迷你吧|水吧|mini.?bar/i,[.72,.96,.48],'door'],
  ['fridge','冰箱',/冰箱|fridge|refrigerator/i,[.75,1.8,.68],'door'],
  ['washer','洗衣机',/洗烘|家政柜|洗衣机|washer(?!.*dish)|washing.?machine/i,[.6,.86,.62],'drum'],
  ['dryer','烘干机',/烘干机|干衣机|dryer/i,[.6,.86,.62],'drum'],
  ['dishwasher','洗碗机',/洗碗机|dish.?washer/i,[.6,.83,.59],'door'],
  ['microwave','微波炉',/微波炉|microwave/i,[.54,.34,.43],'heat'],
  ['oven','烤箱',/蒸烤|烤箱|烤炉|oven/i,[.6,.59,.57],'heat'],
  ['coffee','咖啡机',/咖啡机|coffee.?maker|espresso|coffee.?machine/i,[.32,.42,.4],'pour'],
  ['water','饮水机',/饮水机|water.?dispens/i,[.33,1.08,.36],'pour'],
  ['purifier','空气净化器',/空气净化|air.?purifier/i,[.34,.72,.32],'vent'],
  ['fan','风扇',/风扇|电扇|\bfan\b|ceiling.?fan/i,[.48,1.15,.42],'spin'],
  ['toilet','智能马桶',/马桶|坐便|toilet|bidet/i,[.42,.76,.72],'lid'],
  ['faucet','感应水龙头',/洗手台|水槽台面|龙头|faucet|水嘴/i,[.16,.32,.23],'pour'],
  ['shower','花洒',/淋浴房|花洒|shower.?head/i,[.34,2.12,.4],'pour'],
  ['lamp','灯具',/吊灯|落地灯|台灯|壁灯|lamp/i,[.34,1.56,.34],'light'],
  ['custom','自定义',null,[1,1,1],'custom'],
  ['none','无交互',null,[1,1,1],'none']
]
// Place specific matches ahead of generic aliases.
const patterns=entries.filter(e=>e[2]).sort((a,b)=>Number(b[0]==='dishwasher')-Number(a[0]==='dishwasher'))
export const catalog=Object.fromEntries(entries.map(([type,label,,size,effect])=>[type,{type,label,size,effect,
  openable:['door','drum','heat','lid'].includes(effect)||type==='custom',
  interlock:['drum','heat'].includes(effect)||type==='dishwasher'}]))
export const deviceTypes=Object.keys(catalog)
export const actions=['rotate','slide','spin','light','screen','button']
export const sounds=['auto','silent','click','motor','water','chime']
export const moods=Object.keys(presets)
export const stateKeys=['power','open','level']
export const roomKeys=['main','down','cove','k','curtain','sheer','window','tv','ac','bar','fridge']
export const appliancePresets=Object.values(catalog).filter(v=>!['custom','none','lamp'].includes(v.type))
  .map(v=>({key:'device_'+v.type,name:v.label,size:v.size}))
export function identify(item) {
  if(item.cabinet) return 'cabinet'
  if(item.interaction?.type) return item.interaction.type
  for(const label of [item.name,item.asset,item.spec]) {
    const type=label&&patterns.find(v=>v[2].test(String(label).replace(/[_-]+/g,' ')))?.[0]
    if(type) return type
  }
  return 'none'
}
export function supported(item) {
  const type=identify(item)
  return type!=='none'&&type!=='cabinet'
}
export function stateFor(item) {
  const c=item.interaction||{}
  return {power:c.power??false,open:c.open??false,level:c.level??80}
}
export function setState(item,current,patch) {
  const type=identify(item)
  const next={...current,...patch}
  // A saved off scene may have faded the display to zero.
  if(type==='tv' && patch.power===true && patch.level===undefined && next.level===0) next.level=80
  const canOpen=catalog[type]?.openable||item.interaction?.bindings?.some(b=>b.trigger==='open')
  if(!supported(item)) throw Error('请先为此物件配置设备模板')
  if(next.open&&!canOpen) throw Error(item.name+' 没有开合动作')
  if(next.open&&next.power&&catalog[type].interlock) {
    if(patch.open===true&&patch.power!==true) next.power=false
    else throw Error(item.name+' 请先关门再启动')
  }
  if(!Number.isInteger(next.level)||next.level<0||next.level>100||typeof next.power!=='boolean'||typeof next.open!=='boolean') throw Error('设备状态参数无效')
  return next
}
export function sceneState(item,name) {
  const type=identify(item),base=mood(name)
  const power=type==='tv'?base.tv:type==='ac'?base.ac:type==='lamp'?['回家','会客'].includes(name):type==='purifier'?name!=='离家':type==='fridge'
  return setState(item,{power,open:false,level:name==='睡眠'?20:80},item.interaction?.scenes?.[name]||{})
}
/** 烟灶联动：同一房间的灶具点火时，未停用的油烟机随之开启。熄火后烟机保持运转，由用户关闭。 */
export function linkedDevices(items,item,patch) {
  if(identify(item)!=='hob'||patch.power!==true) return []
  return items.filter(i=>i!==item&&i.room===item.room&&!i.preview&&identify(i)==='hood')
}
export function deviceInfo(item) {
  const type=identify(item)
  return {id:item.id,room:item.room,name:item.name,type,matched:item.cabinet?'cabinet':item.interaction?.type?'manual':'auto',
    ...(supported(item)?{state:stateFor(item),config:item.interaction||{},template:catalog[type].label}:{}),asset:item.asset,cabinetState:item.cabinetState}
}
export function stamp(target) {target.stamp=globalThis.crypto.randomUUID();return target}
export function checkConfig(item,nodes) {
  const config=item.interaction
  if(!config) return
  if(item.cabinet) return checkConfig({...item,cabinet:undefined},nodes)
  if(!supported(item)) {
    if(Object.keys(config).some(k=>!['type','stamp'].includes(k))) throw Error('未启用交互，不能配置设备动作')
    return
  }
  setState(item,stateFor(item),{})
  for(const name of Object.keys(config.scenes||{})) sceneState(item,name)
  const seen=new Set()
  for(const b of config.bindings||[]) {
    if(b.node>=0&&(!item.asset||nodes&&!nodes.some(n=>n.node===b.node))) throw Error('绑定的模型节点不存在')
    const key=b.node+':'+(['rotate','slide','spin'].includes(b.action)?'motion':b.action)
    if(seen.has(key)) throw Error('同一节点的动作重复或运动冲突')
    seen.add(key)
    if(b.action==='screen'&&b.trigger!=='power') throw Error('屏幕动作请绑定电源')
    if(b.action==='light'&&(b.amount<=0||b.amount>20)) throw Error('发光强度应大于 0 且不超过 20')
    if(b.action==='screen'&&identify(item)!=='tv') throw Error('屏幕动作需要电视模板')
    if(b.action==='slide'&&Math.abs(b.amount)>10) throw Error('滑动距离不能超过 10 米')
    if(b.action!=='button'&&b.amount===0) throw Error('动作幅度不能为 0')
  }
}
export function nodeList(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let data=bytes
  if(view.byteLength>=4&&view.getUint32(0,true)===0x46546c67) {
    if(view.byteLength<20||view.getUint32(4,true)!==2||view.getUint32(16,true)!==0x4e4f534a||view.getUint32(8,true)!==bytes.byteLength) throw Error('无效 GLB 2.0 文件')
    const length=view.getUint32(12,true)
    if(length>bytes.length-20) throw Error('GLB JSON 数据不完整')
    data=bytes.subarray(20,20+length)
  }
  if(data.length>16*1024*1024) throw Error('模型描述超过 16 MB')
  const doc=JSON.parse(new TextDecoder().decode(data))
  if(!Array.isArray(doc.nodes)||doc.nodes.length>50000) throw Error('模型节点清单无效')
  const active=new Set(),stack=[...(doc.scenes?.[doc.scene??0]?.nodes||[])]
  while(stack.length) {
    const n=stack.pop()
    if(active.has(n)||!doc.nodes[n]) continue
    active.add(n)
    for(const k of doc.nodes[n].children||[]) stack.push(k)
  }
  return doc.nodes.map((n,node)=>({node,name:String(n.name||'节点 '+node).slice(0,100),mesh:Number.isInteger(n.mesh)})).filter(n=>!doc.scenes?.length||active.has(n.node))
}
export function recommend(nodes,type) {
  const out=[]
  for(const {node,name,mesh} of nodes) {
    const binding={node,action:'rotate',axis:'y',amount:-95,trigger:'open'}
    if(/button|switch|按键|按钮/i.test(name)) Object.assign(binding,{action:'button',trigger:'power'})
    else if(type==='tv'&&mesh&&/screen|屏幕|display/i.test(name)) Object.assign(binding,{action:'screen',trigger:'power'})
    else if(/drum|blade|扇叶|滚筒/i.test(name)) Object.assign(binding,{action:'spin',axis:'z',amount:240,trigger:'power'})
    else if(/door|hinge|lid|柜门|门扇|盖板/i.test(name)) Object.assign(binding,{axis:/lid|盖板/i.test(name)||['oven','dishwasher'].includes(type)?'x':'y'})
    else if(/drawer|抽屉/i.test(name)) Object.assign(binding,{action:'slide',axis:'z',amount:.35})
    else if(mesh&&/led|bulb|灯泡|指示灯/i.test(name)) Object.assign(binding,{action:'light',trigger:'power',amount:2})
    else continue
    out.push(binding)
    if(out.length===24) break
  }
  return out
}
