import { wallPieces,slabHoles,contourBounds, contourWalls, roomContour, roomWalls, roomLevel, roomElevation, roomCentroid,
  openingSill, pointInPolygon, polygonsOverlap, EPS } from './geometry.js'
import { isFlat } from './models.js'
import { resolveWalls, sharedEdges, footprint, furnishings, doorSweep } from './design.js'

export const defaults = { width:800, height:2000, sill:0 }
const mm = x => Math.round(x*1000)
const clamp = (n,a,b) => Math.max(a,Math.min(b,n))
const sameFloor = (a,b) => roomLevel(a)===roomLevel(b) && Math.abs(roomElevation(a)-roomElevation(b))<EPS
const size = item => (item.size || [.9,.8,.9]).map((n,i)=>n*(item.scale?.[i] ?? 1))
const top = item => item.position[1]+size(item)[1]
const spans = (a,b) => top(a)>b.position[1] && top(b)>a.position[1]

function strip(w, from, to, left, right) {
  const at = (u,v) => w.a.map((x,i)=>x+w.dir[i]*u+w.inward[i]*v)
  return [at(from,left),at(to,left),at(to,right),at(from,right)]
}

function solidParts(w, openings, rules, left, right) {
  const parts=[]
  let cursor=0
  for (const o of [...openings].sort((a,b)=>a.offset-b.offset)) {
    if (o.kind==='window' || openingSill(o)*1000>rules.sill || o.height*1000<rules.height) continue
    if (cursor < o.offset-EPS) parts.push(strip(w,cursor,o.offset,left,right))
    cursor=Math.max(cursor,o.offset+o.width)
  }
  if (cursor<w.length-EPS) parts.push(strip(w,cursor,w.length,left,right))
  return parts
}

function partitions(project,room,rules) {
  return (project.walls || []).filter(w=>sameFloor(w,room)).flatMap(wallPieces).flatMap(w=>{
    const half=(w.thickness ?? .12)/2
    return solidParts(contourWalls([w.a,w.b])[0],w.openings || [],rules,-half,half)
  })
}

function distance(x,z,w) {
  const dx=x-w.a[0], dz=z-w.a[1]
  const u=clamp(dx*w.dir[0]+dz*w.dir[1],0,w.length)
  return Math.hypot(dx-u*w.dir[0],dz-u*w.dir[1])
}

// A four-connected grid, with a half-step safety deduction along each edge.
// Binary search finds the widest connected route between fixed sampled anchors.
export function circulation(project,from,to,rules=project.review || defaults,opened=false,anchors=[],allowCoincident=false) {
  const model=resolveWalls(project)
  const start=model.rooms.find(r=>r.id===from), end=model.rooms.find(r=>r.id===to)
  if (!start || !end || !sameFloor(start,end)) return {error:'请选择同层同标高的房间，楼梯及坡道需另核。'}
  const rooms=model.rooms.filter(r=>sameFloor(r,start))
  const areas=rooms.map(roomContour)
  const edges=sharedEdges(rooms)
  const solids=[...partitions(model,start,rules),...rooms.flatMap(slabHoles)]
  const half=(project.wallThicknessMm || 180)/2000
  for (const r of rooms) {
    for (const w of roomWalls(r)) {
      const shared=edges.filter(e=>e.room===r && e.w.index===w.index)
      // Even an open exterior edge cannot extend the walkable floor.
      const joins=shared.map(e=>({offset:e.lo,width:e.hi-e.lo,height:Infinity}))
      solids.push(...solidParts(w,joins,rules,-.001,0))
      if (!r.openWalls?.includes(w.index)) solids.push(...solidParts(w,r.openings.filter(o=>o.wall===w.index),rules,0,half))
    }
    for (const it of furnishings(model,r)) {
      if (isFlat(it) || top(it)<=0 || it.position[1]*1000>=rules.height) continue
      solids.push(footprint(r,it))
      if (opened && it.cabinet) solids.push(...sweep(r,it,1))
    }
  }
  const bounds=contourBounds(areas.flat())
  const {width,depth,x,z}=bounds
  const step=Math.max(.04,width/450,depth/450,Math.sqrt(width*depth/85000))
  const cols=Math.ceil(width/step), rows=Math.ceil(depth/step), count=cols*rows
  const point=i=>[x+(i%cols+.5)*step,z+(Math.floor(i/cols)+.5)*step]
  const result={bounds,areas,solids,step,path:[],width:0}
  if (solids.length*count>18000000) return {...result,error:'本层对象过多，请分区复核。'}
  const obstacles=solids.map(p=>({p,b:contourBounds(p),edges:contourWalls(p)}))
  const zone=areas.map(p=>({p,b:contourBounds(p)}))
  const radii=new Float64Array(count)
  const targets=[start,end].map((r,i)=>anchors[i] || roomCentroid(r))
  const nearest=[Infinity,Infinity], ids=[-1,-1]
  for (let i=0;i<count;i++) {
    const [u,v]=point(i)
    const inside=zone.findIndex(({p,b})=>u>=b.x && u<=b.maxX && v>=b.z && v<=b.maxZ && pointInPolygon(u,v,p))
    if (inside<0 || rooms[inside].height*1000<rules.height) continue
    let d=Infinity
    for (const {p,b,edges} of obstacles) {
      if (u<b.x-d || u>b.maxX+d || v<b.z-d || v>b.maxZ+d) continue
      if (u>=b.x && u<=b.maxX && v>=b.z && v<=b.maxZ && pointInPolygon(u,v,p)) { d=0; break }
      for (const w of edges) d=Math.min(d,distance(u,v,w))
    }
    if (d<=step/2) continue
    radii[i]=Math.floor(2000*(d-step/2))
    for (let k=0;k<2;k++) {
      if (rooms[inside] !== (k?end:start)) continue
      const dist=Math.hypot(u-targets[k][0],v-targets[k][1])
      if (anchors[k] && dist>step) continue
      const score=dist+(anchors[k]?0:Math.max(0,rules.width-radii[i])*5)
      if (score<nearest[k]) { nearest[k]=score; ids[k]=i }
    }
  }
  const [a,b]=ids
  if (a<0 || b<0 || (!allowCoincident && a===b)) return {...result,error:'起终点重合、被占用或空间不足，请调整选点。'}
  const parent=new Int32Array(count), queue=new Int32Array(count)
  function search(min) {
    parent.fill(-1)
    let head=0, tail=1
    queue[0]=a
    parent[a]=a
    while (head<tail) {
      const i=queue[head++]
      if (i===b) return true
      for (const j of [i-cols,i+cols,i-1,i+1]) {
        if (j<0 || j>=count || parent[j]!==-1 || radii[j]<min) continue
        if (Math.abs(j%cols-i%cols)>1) continue
        parent[j]=i
        queue[tail++]=j
      }
    }
    return false
  }
  result.ends=ids.map(point)
  result.clearances=ids.map((id,k)=>radii[id]-(anchors[k]?Math.ceil(2000*nearest[k]):0))
  let low=0, high=Math.min(radii[a],radii[b])
  while (low<high) {
    const mid=Math.ceil((low+high)/2)
    if (search(mid)) low=mid
    else high=mid-1
  }
  if (!low || !search(low)) return {...result,error:'未找到连续路径，请核对墙、门槛、净高和家具。'}
  for (let i=b;;i=parent[i]) {
    if (radii[i]===low) result.narrow=point(i)
    result.path.push(point(i))
    if (i===a) break
  }
  result.path.reverse()
  result.width=low
  result.length=(result.path.length-1)*step
  return result
}

export const cabinetDefaults = { type:'double', travel:400, board:18, back:9, plinth:80, shelves:2, gap:2 }

// Local +Z is the front. Each polygon covers the entire motion up to the slider value.
export function sweep(room,item,progress=1) {
  const {type,travel}=item.cabinet
  const [a,,c,d]=footprint(room,item)
  const [width,,depth]=size(item)
  const at=(u,v)=>d.map((x,i)=>x+(c[i]-x)*u/width+(d[i]-a[i])*v/depth)
  const f=clamp(progress,0,1)
  if (!f) return []
  if (type==='drawer') return [[d,c,at(width,travel*f/1000),at(0,travel*f/1000)]]
  function leaf(right) {
    const radius=width/(type==='double'?2:1)
    return [right?c:d,...Array.from({length:37},(_,i)=>{
      const angle=f*i*Math.PI/72
      const x=radius*Math.cos(angle)
      return at(right?width-x:x,radius*Math.sin(angle))
    })]
  }
  return type==='double' ? [leaf(false),leaf(true)] : [leaf(type==='right')]
}

export function nodeSchedule(item) {
  const {board:t,back,plinth,shelves,gap,type,travel}=item.cabinet
  const [w,h,d]=size(item).map(mm)
  const inner=w-2*t, height=h-plinth, depth=d-back-t
  const n=type==='double'?2:1
  const face=(w-(n+1)*gap)/n
  const clear=(height-(shelves+2)*t)/(shelves+1)
  const errors=[]
  if (Math.min(inner,depth,clear,face,height-2*gap)<=0) errors.push('板厚、层数或缝隙超过柜体可用尺寸')
  if (type==='drawer' && shelves) errors.push('单抽屉不应包含固定层板')
  if (type==='drawer' && travel>depth) errors.push('抽屉行程超过柜内深度，请核导轨')
  if (item.rotation?.[0] || item.rotation?.[2]) errors.push('柜体存在倾斜，需核对实际投影')
  const rows=[
    ['侧板',height,depth,t,2],['顶底板',inner,depth,t,2],['层板',inner,depth,t,shelves],
    ['外贴背板',height,w,back,1],['踢脚前板',w,plinth,t,plinth?1:0],
    [type==='drawer'?'抽面':'门板',height-2*gap,face,t,n]
  ].filter(r=>r[4])
  return {w,h,d,inner,height,depth,clear,face,rows,errors}
}

export function cabinetReview(model,room,item,progress=1) {
  const polys=sweep(room,item,progress)
  const issues=new Set(nodeSchedule(item).errors)
  const blocks=partitions(model,room,{height:Infinity,sill:0})
  const obstructions=[...blocks]
  const swings=[]
  for (const r of model.rooms.filter(r=>sameFloor(r,room))) {
    const walls=roomWalls(r)
    for (const o of r.openings || []) {
      if (!walls[o.wall]) continue
      const poly=doorSweep(walls[o.wall],o)
      if (poly.length && openingSill(o)<top(item) && openingSill(o)+o.height>item.position[1]) swings.push(poly)
    }
    for (const it of furnishings(model,r)) {
      if (isFlat(it) || (!it.preview && it.id===item.id) || !spans(item,it)) continue
      const box=footprint(r,it)
      blocks.push(box)
      if (polys.some(p=>polygonsOverlap(p,box))) issues.add('开启碰到 '+it.name)
      if (it.cabinet && sweep(r,it).some(q=>polys.some(p=>polygonsOverlap(p,q)))) issues.add('同时开启与 '+it.name+' 冲突')
    }
  }
  const walls=roomWalls(room)
  const half=(model.wallThicknessMm || 180)/2000
  for (const w of walls) {
    if (!room.openWalls?.includes(w.index)) {
      const wall=strip(w,0,w.length,0,half)
      blocks.push(wall)
      obstructions.push(wall)
    }
  }
  if (polys.some(p=>p.some(([x,z])=>!pointInPolygon(x,z,roomContour(room))))) issues.add('开启越过房间边界')
  if (polys.some(p=>swings.some(q=>polygonsOverlap(p,q)))) issues.add('与房门开启范围冲突')
  if (polys.some(p=>obstructions.some(q=>polygonsOverlap(p,q)))) issues.add('开启侵入墙体或隔断')
  if (top(item)>room.height+EPS) issues.add('安装顶标高超过层高')
  return {polys,blocks,swings,issues:[...issues]}
}

export function constructionReview(project,rules=project.review || defaults) {
  const model=resolveWalls(project)
  const issues=[]
  const warn=(r,text)=>issues.push({room:r.id,text})
  for (const r of model.rooms) {
    for (const entry of housingReport(r.housing)) if (entry.status!=='达到本项数值') warn(r,entry.text)
    if (r.housing && !r.housing.source) warn(r,'条文记录缺少测量依据')
    if (!r.measurementSource) warn(r,'缺少尺寸依据')
    if (!r.geometryLocked) warn(r,'尺寸尚未锁定')
    if (mm(r.height)<rules.height) warn(r,'房间高度低于项目净高目标')
    for (const o of r.openings) {
      if (o.mirror || o.kind==='window') continue
      if (o.width*1000<rules.width) warn(r,o.id+' 洞宽 '+mm(o.width)+' mm 低于目标')
      if (o.height*1000<rules.height) warn(r,o.id+' 洞高低于目标')
      if (openingSill(o)*1000>rules.sill) warn(r,o.id+' 门槛超过目标')
    }
    for (const it of furnishings(model,r)) {
      if (it.cabinet) for (const msg of cabinetReview(model,r,it).issues) warn(r,it.name+' · '+msg)
      else if (/柜/.test(it.name)) warn(r,it.name+' 需指定开启方式'+(it.preview?'（先拆解默认家具）':''))
    }
  }
  for (const e of sharedEdges(model.rooms)) {
    if (e.room.id<e.other.id && !!e.room.openWalls?.includes(e.w.index)!==!!e.other.openWalls?.includes(e.v.index)) {
      warn(e.room,'与 '+e.other.name+' 共墙仅一侧开放 · '+mm(e.hi-e.lo)+' mm')
    }
  }
  for (const route of project.routes) if (route.status!=='verified') issues.push({room:route.room,text:route.name+' 线路未复核'})
  return issues
}

// Explicitly selected measurements only. Never infer a room's legal use from its furniture preset.
export const checks = {
  bedroom:['卧室','4.1.1',{area:5,width:1800}],
  combined:['兼起居室的卧室','4.1.1',{area:9,width:1800}],
  kitchen:['厨房','4.1.4',{area:3.5}],
  bathroom:['三件卫生器具集中卫生间','4.1.6',{area:2.5}],
  entrance:['套内入口过道','4.1.13',{width:1100}],
  livingPath:['卧室或起居室过道','4.1.13',{width:1000}],
  servicePath:['厨卫或贮藏室过道','4.1.13',{width:900}],
  threshold:['户门','4.1.12',{sill:15,delta:15}]
}
export const measures = {area:'使用面积 m²',width:'短边或过道净宽 mm',sill:'门槛高度 mm',delta:'内外高差 mm'}
export function housingReport(record) {
  if (!record) return []
  const [name,clause,criteria]=checks[record.use]
  return Object.entries(criteria).map(([key,limit])=>{
    const value=record[key]
    const max=key==='sill' || key==='delta'
    const status=value==null?'待测':(max?value<=limit:value>=limit)?'达到本项数值':'未达到'
    return {status,text:'GB 55038-2025 §'+clause+' '+name+' · '+measures[key]+' '+(value??'—')+' / '+(max?'≤':'≥')+limit+' · '+status}
  })
}
