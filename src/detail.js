import { formatLevel,roomLevel,roomElevation,roomContour,pointInPolygon } from './geometry.js'
import { circulation,defaults,nodeSchedule } from './review.js'

export const linkFields={
  width:'最小通行净宽 mm', height:'最小净高 mm', sill:'最大高差或门槛 mm',
  turn:'两端最小回转直径 mm', carW:'轿厢净宽 mm', carD:'轿厢净深 mm',
  run:'单段水平长 mm', cross:'横坡 %', landing:'最短平台长 mm', platform:'平台最小宽 mm'
}
export const linkKeys=type=>['width','height','sill',...(type==='ramp'?['run','cross','landing','platform']:['turn','carW','carD'])]
export function linkIssues(p,l,rules=p.review||defaults) {
  const a=p.rooms.find(r=>r.id===l.a), b=p.rooms.find(r=>r.id===l.b)
  const issues=[]
  if (!a || !b) return ['连接房间不存在']
  const rise=Math.abs(roomElevation(a)-roomElevation(b))*1000
  if (rise<.01) issues.push('请核实两端标高差')
  if (!pointInPolygon(...l.start,roomContour(a)) || !pointInPolygon(...l.end,roomContour(b))) issues.push('停靠点超出房间')
  if (!l.source || !l.verified) issues.push('连接条件或依据待核')
  if (l.width<rules.width || l.height<rules.height || l.sill>rules.sill) issues.push('净宽、净高或门槛未达到项目目标')
  if (l.type==='ramp') {
    if (rise>750.0001 || l.run+1e-5<12*rise || l.cross>2) issues.push('单段提升或坡度超出常规筛查范围')
    if (l.width<1200 || l.landing<1500 || l.platform<l.width) issues.push('坡道或平台净尺寸不足')
  } else {
    if (l.carW<1100 || l.carD<1400 || l.turn<1500) issues.push('轿厢或门前回转空间不足')
    if (l.width<(l.type==='retrofit'?800:900)) issues.push('电梯门净宽不足')
  }
  return issues
}

// Search between actual landing points. A room-level graph alone would ignore blocked approaches.
export function accessibleRoute(p,from,to,opened=false) {
  const limits=p.review || defaults
  const rooms=new Map(p.rooms.map(r=>[r.id,r]))
  const nodes=[{id:from},{id:to}], reasons=new Set()
  for (const l of p.links || []) {
    const issues=linkIssues(p,l,limits)
    if (issues.length) { reasons.add(l.name+' · '+issues.join('、')); continue }
    const i=nodes.length
    nodes.push({id:l.a,point:l.start,peer:i+1,l},{id:l.b,point:l.end,peer:i,l})
  }
  const queue=[{index:0,steps:[]}], seen=new Set([0])
  let work=0
  for (const {index,steps} of queue) {
    if (index===1) return {steps,reasons:[...reasons]}
    const a=nodes[index], r=rooms.get(a.id)
    for (const [j,b] of nodes.entries()) {
      if (seen.has(j)) continue
      const s=rooms.get(b.id)
      let step
      if (a.peer===j) step={label:a.l.name+' · '+r.name+' → '+s.name,width:a.l.width}
      else {
        if (roomLevel(r)!==roomLevel(s) || Math.abs(roomElevation(r)-roomElevation(s))>1e-8) continue
        if (++work>60) return {steps:[],reasons:['连接组合过多，请按楼层分段复核']}
        const route=circulation(p,a.id,b.id,limits,opened,[a.point,b.point],true)
        const label=formatLevel(roomLevel(r))+' · '+(r===s?r.name+' · '+(a.l?'停靠点':'出发点')+' → '+(b.l?'停靠点':'到达点'):r.name+' → '+s.name)
        const turnBlocked=[a,b].some((node,k)=>node.l && node.l.type!=='ramp' && route.clearances?.[k]<1500)
        if (turnBlocked) { reasons.add(label+' · 停靠点回转净空估算不足 1500 mm'); continue }
        if (route.error || route.width<limits.width || route.clearances.some(d=>d<limits.width)) {
          reasons.add(label+' · '+(route.error || '最窄估算 '+route.width+' mm 低于目标'))
          continue
        }
        step={label,width:Math.min(route.width,...route.clearances),route}
      }
      seen.add(j)
      queue.push({index:j,steps:[...steps,step]})
    }
  }
  return {steps:[],reasons:[...reasons,'没有找到满足输入条件的连续路径，请检查停靠点及楼层连接。']}
}

export const machiningFields={edge:'封边厚 mm',gap:'导轨单侧预留 mm',side:'抽箱板厚 mm',bottom:'外贴底板厚 mm',depth:'抽箱外深 mm',height:'抽箱外高 mm'}
export function fabrication(item,m) {
  const n=nodeSchedule(item), errors=[...n.errors], rows=[...n.rows]
  const {edge,gap,side,bottom,depth,height}=m
  if (item.cabinet.type==='drawer') {
    const w=n.inner-2*gap
    if (!bottom || !side || !gap || height>n.clear || depth>n.depth || height<=bottom || w<=2*side || depth<=2*side) errors.push('抽箱外形、板厚或导轨预留超出可用空间')
    rows.push(['抽箱侧板',depth,height-bottom,side,2],['抽箱前后板',w-2*side,height-bottom,side,2],['抽箱底板',w,depth,bottom,1])
  }
  const parts=[]
  let tape=0
  for (const [name,x,y,t,count] of rows) {
    for(let i=1;i<=count;i++) {
      const id=name+i
      const mask=m.edges[id] || '0000'
      const [left,right,up,down]=[...mask].map(Number)
      const coreX=x-(left+right)*edge,coreY=y-(up+down)*edge
      const length=(left+right)*y+(up+down)*x
      if (coreX<=0 || coreY<=0) errors.push(id+' 封边扣减超过板件尺寸')
      if (length && !edge) errors.push(id+' 请填写封边厚度')
      parts.push({id,x,y,t,mask,coreX,coreY,length,left:left*edge,up:up*edge})
      tape+=length
    }
  }
  const holes=[]
  for (const h of m.holes) {
    const part=parts.find(q=>q.id===h.part)
    if (!part) { errors.push(h.part+' 找不到对应板件'); continue }
    const x=h.x-part.left,y=h.y-part.up,r=h.d/2
    if (Math.min(x,y,part.coreX-x,part.coreY-y)<r || h.depth>part.t) errors.push(h.part+' 孔位超出基材或孔深超板厚')
    if (holes.some(o=>o.part===h.part && Math.hypot(h.x-o.x,h.y-o.y)<(h.d+o.d)/2 && (o.face===h.face || o.depth+h.depth>part.t))) errors.push(h.part+' 孔位相交')
    holes.push({...h,coreX:x,coreY:y})
  }
  // An edge bore belongs to its cam. Coordinates start at the bare core edge, Z from A.
  for(const h of holes) {
    if(!h.bore) continue
    const part=parts.find(q=>q.id===h.part)
    const {edge,d,depth,z}=h.bore, r=d/2
    const [dx,dy]=({左:[1,0],右:[-1,0],上:[0,1],下:[0,-1]})[edge]
    const x=dx===1?0:dx===-1?part.coreX:h.coreX
    const y=dy===1?0:dy===-1?part.coreY:h.coreY
    const span=dx?part.coreX:part.coreY
    const along=dx?Math.min(y,part.coreY-y):Math.min(x,part.coreX-x)
    if(![d,depth,z].every(Number.isFinite)||Math.min(d,depth,z)<=0||Math.min(along,z,part.t-z)<r ||
       depth>span || depth<Math.hypot(h.coreX-x,h.coreY-y) || (h.face==='A'?z:part.t-z)>h.depth)
      errors.push(h.part+' 板端孔越界或未到偏心轮中心线')
    h.entry=[x,y]
    h.end=[x+dx*depth,y+dy*depth]
    for(const o of holes) {
      if(o===h || o.part!==h.part) continue
      const t=Math.max(0,Math.min(depth,(o.coreX-x)*dx+(o.coreY-y)*dy))
      if((o.face==='A'?z:part.t-z)<o.depth+r && Math.hypot(x+dx*t-o.coreX,y+dy*t-o.coreY)<r+o.d/2)
        errors.push(h.part+' 板端孔与其他孔相交')
      if(o.entry && Math.abs(z-o.bore.z)<r+o.bore.d/2 &&
          [0,1].every(i=>Math.max(Math.min(h.entry[i],h.end[i]),Math.min(o.entry[i],o.end[i]))<
            Math.min(Math.max(h.entry[i],h.end[i]),Math.max(o.entry[i],o.end[i]))+r+o.bore.d/2))
        errors.push(h.part+' 板端孔路径重叠')
    }
  }
  if (holes.length && !m.source) errors.push('请填写厂家型号及孔位图版本')
  if (m.signature && m.signature!==signature(item)) errors.push('柜体参数已变化，请重新核对孔位和封边')
  if (Object.keys(m.edges).some(k=>!parts.some(q=>q.id===k))) errors.push('存在失效的封边板件，请重新配置')
  return {parts,holes,tape,errors}
}
export function signature(item) {
  const c=item.cabinet
  return JSON.stringify([item.size,item.scale||[1,1,1],c.type,c.board,c.back,c.plinth,c.shelves,c.gap,c.travel])
}

export const activities={
  frame:'改动主体或承重结构',expand:'扩大承重墙原门窗',balcony:'拆连接阳台的砖或混凝土墙',
  load:'增加楼面荷载超设计或规范',design:'有原设计或相应资质单位方案',seismic:'已做抗震鉴定及设计'
}
export const stairFields={
  indoor:'设室内疏散楼梯',adjacent:'疏散楼梯与电梯井相邻',closed:'封闭楼梯间',smoke:'防烟楼梯间',
  vestibule:'有户门开向防烟或合用前室',rated:'上述户门均为乙级或更高防火门',
  single:'该单元每层仅一部疏散楼梯',roof:'疏散楼梯通至屋面',multi:'多个住宅单元',connected:'疏散楼梯经屋面连通'
}

function stairReport(v,add) {
  const ref='GB 55037-2022 §7.3.2'
  const unknown=k=>!v[k] || v[k]==='unknown'
  const need=k=>{
    if (v[k]!=='yes') add(ref,stairFields[k]+' · '+(unknown(k)?'待核':'未满足，请专业复核'))
  }
  if (unknown('indoor')) return add(ref,'室内疏散楼梯情况待核')
  if (v.indoor==='no') return
  const h=v.height
  if (h==null) return add(ref,'建筑高度待核')
  if (h>33) {
    need('smoke')
    if (unknown('vestibule')) add(ref,'前室户门情况待核')
    if (v.vestibule==='yes') need('rated')
  } else if (h>21 || v.adjacent==='yes') {
    if (v.integrity==null) add(ref,'户门耐火完整性待核')
    else if (v.integrity<60) need('closed')
  } else if (unknown('adjacent') && !(v.integrity>=60)) add(ref,'电梯井与疏散楼梯相邻关系待核')
  if (h>27 && h<=54) {
    if (unknown('single')) add(ref,'各层楼梯数量待核')
    if (v.single==='yes') {
      if (!(v.integrity>=60)) add(ref,'单梯户门耐火完整性不足 60 min 或未提供')
      need('roof')
    }
  }
  if (v.roof!=='no' && v.multi!=='no') {
    if (v.multi==='yes' && v.roof==='yes') need('connected')
    else add(ref,'核对住宅单元数量与屋面通达情况')
  }
}

export const fireFields={integrity:'户门最低耐火完整性 min',height:'建筑高度 m',area:'单元最大层建筑面积 m²',distance:'最远户门至最近安全出口 m',exits:'单元每层出口数最小值'}
export function buildingReport(v) {
  const rows=[]
  const add=(ref,info)=>rows.push([ref,info])
  const ref='住宅室内装饰装修管理办法 §5'
  for (const key of ['expand','balcony','frame','load']) {
    const code=key==='load'?'住宅室内装饰装修管理办法 §7':ref
    if (!v[key] || v[key]==='unknown') add(code,activities[key]+' · 待核')
    else if (v[key]==='yes') {
      if (['expand','balcony'].includes(key)) add(code,activities[key]+' · 禁止项，停止该项并复核')
      else add(code,activities[key]+(v.design==='yes'?' · 核查方案范围及资质':' · 缺设计方案确认，不得据此施工'))
    }
  }
  if (v.frame==='yes') add('GB 55022-2021 §5.3.2',v.seismic==='yes'?'核验抗震鉴定和设计文件':'待补抗震鉴定和设计')
  const fire='GB 55037-2022 §7.3.1'
  const {height:h,area,distance:d,exits}=v
  const missing=['height','area','distance','exits'].filter(k=>v[k]==null)
  if (missing.length) add(fire,'待补 '+missing.map(k=>fireFields[k]).join('、'))
  const triggers=[]
  if (area>650) triggers.push('单层面积')
  if (h>54) triggers.push('建筑高度')
  if (h!=null && h<=54 && d>(h<=27?15:10)) triggers.push('疏散距离')
  if (triggers.length) add(fire,triggers.join('、')+' 触发每层至少两个安全出口 · '+(exits==null?'待核数量':exits<2?'数量不足':'仅数量达到'))
  else if (!missing.length) add(fire,'未触发本条双出口条件，其他疏散要求待核')
  stairReport(v,add)
  if (exits===0) add(fire,'记录显示无安全出口，立即核实')
  if (!v.source) add('资料','缺图纸版本和复核依据')
  return rows
}

// All coordinates are A-face projections. Cam and stud holes belong to separate parts.
export function holePattern({kind,part,face,x,y,count,pitch,axis,d,depth,spacing,offset,pilot,pilotDepth,mate,mateX,mateY,edge,boreD,boreDepth,boreZ}) {
  if (!Number.isInteger(count)||count<1||count>128) throw Error('数量须为 1–128 的整数')
  const row=[]
  const put=(id,u,v,diameter,deep)=>row.push({part:id,face,x:+u.toFixed(4),y:+v.toFixed(4),d:diameter,depth:deep})
  for(let i=0;i<count;i++) {
    const step=i*(kind==='system'?32:pitch)
    const u=x+(axis==='x'?step:0), v=y+(axis==='y'?step:0)
    put(part,u,v,kind==='hinge'?35:d,depth)
    if(kind==='hinge') for (const sign of [-1,1]) {
      const delta=sign*spacing/2
      put(part,u+(axis==='x'?delta:offset),v+(axis==='y'?delta:offset),pilot,pilotDepth)
    }
    if(kind==='cam') {
      if(edge) row.at(-1).bore={edge,d:boreD,depth:boreDepth,z:boreZ}
      if(part===mate) throw Error('请选择另一块配合板')
      put(mate,mateX+(axis==='x'?step:0),mateY+(axis==='y'?step:0),pilot,pilotDepth)
    }
  }
  if(row.some(h=>![h.x,h.y,h.d,h.depth].every(Number.isFinite)||Math.min(h.d,h.depth)<.01||Math.min(h.x,h.y)<0)) throw Error('模板参数无效或生成了负坐标')
  return row
}

export function detailIssues(p) {
  const issues=[]
  for (const link of p.links || []) for (const s of linkIssues(p,link)) issues.push({room:link.a,text:link.name+' · '+s})
  for (const item of p.items || []) if (item.shop) {
    for (const text of fabrication(item,item.shop).errors) issues.push({room:item.room,text:item.name+' · '+text})
  }
  if (p.building) for (const row of buildingReport(p.building)) if (!/未触发|仅数量达到/.test(row[1])) issues.push({text:row.join(' · ')})
  return issues
}
