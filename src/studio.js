import {roomBounds,roomLevel,roomElevation,roomContour,EPS,pointInPolygon} from './geometry.js'
import {sharedEdges,resolveWalls,inspectDesign} from './design.js'
import {constructionReview} from './review.js'
import {detailIssues} from './detail.js'

export function moveRoom(p,r,dx,dz) {
  if (r.geometryLocked) throw Error(r.name+' 尺寸已锁定')
  const move=([x,z])=>[x+dx,z+dz]
  if(r.contour) r.contour=r.contour.map(move)
  else {r.x+=dx;r.z+=dz}
  for(const l of p.links||[]) {
    if(l.a===r.id) l.start=move(l.start)
    if(l.b===r.id) l.end=move(l.end)
    if(l.a===r.id||l.b===r.id) l.verified=false
  }
  for(const c of p.cameras||[]) if(c.room===r.id) for(const key of ['position','target']) {
    c[key][0]+=dx
    c[key][2]+=dz
  }
  for(const line of p.routes) if(line.room===r.id) {
    if (line.status==='verified') throw Error('所选房间包含已核实线路，无法自动移动')
    if(!line.points.every(([x,y,z])=>pointInPolygon(x+dx,z+dz,roomContour(r)) && y>=roomElevation(r) && y<=roomElevation(r)+r.height)) throw Error('跨房间线路需单独确认')
    for(const point of line.points) {point[0]+=dx;point[2]+=dz}
  }
}

// All operations are staged in a clone and validated as a single transaction by the editor.
export function arrange(p,ids,mode,dx=0,dz=0) {
  const rooms=p.rooms.filter(r=>ids.includes(r.id))
  if(!rooms.length || new Set(rooms.map(roomLevel)).size>1) throw Error('请选择同层房间')
  if(mode==='copy') {
    if (!dx && !dz) throw Error('请指定副本偏移')
    for(const r of rooms) {
      const copy=structuredClone(r)
      copy.id='room_'+crypto.randomUUID()
      copy.name=r.name.slice(0,75)+' 副本'
      delete copy.geometryLocked
      delete copy.measurementSource
      delete copy.housing
      moveRoom(p,copy,dx,dz)
      p.rooms.push(copy)
      for (const it of (p.items||[]).filter(i=>i.room===r.id)) p.items.push({...structuredClone(it),room:copy.id,id:'item_'+crypto.randomUUID()})
    }
    return
  }
  const along=mode.endsWith('X'),axis=along?'x':'z', size=along?'width':'depth'
  const boxes=rooms.map(r=>({r,...roomBounds(r)})).sort((a,b)=>a[axis]-b[axis])
  const min=boxes[0][axis],max=Math.max(...boxes.map(b=>b[axis]+b[size]))
  const distribute=mode.startsWith('gap')
  if(boxes.length<(distribute?3:2)) throw Error(distribute?'等距至少选择三间':'对齐至少选择两间')
  const gap=(max-min-boxes.reduce((n,b)=>n+b[size],0))/(boxes.length-1)
  if(distribute && gap<0) throw Error('跨度不足，无法等距排列')
  let cursor=min
  for(const b of boxes) {
    const target=distribute?cursor:mode.startsWith('end')?max-b[size]:mode.startsWith('center')?(min+max-b[size])/2:min
    const delta=target-b[axis]
    if(Math.abs(delta)>EPS) moveRoom(p,b.r,along?delta:0,along?0:delta)
    cursor+=b[size]+gap
  }
}

export function alignShared(p,prefer) {
  const changes=[]
  const edges=sharedEdges(p.rooms)
  const rooms=[...p.rooms].sort((a,b)=>Number(b.id===prefer)-Number(a.id===prefer))
  for(const r of rooms) for(const o of r.openings||[]) {
    const adjacent=edges.filter(e=>e.room===r && e.w.index===o.wall)
    const hits=adjacent.filter(e=>e.hi>o.offset+EPS && e.lo<o.offset+o.width-EPS)
    if(!hits.length) continue
    const spans=[]
    for(const e of adjacent.sort((a,b)=>a.lo-b.lo)) {
      const prev=spans.at(-1)
      if (prev && prev.other===e.other && Math.abs(prev.hi-e.lo)<EPS) prev.hi=e.hi
      else spans.push({...e})
    }
    const candidates=spans.filter(e=>e.hi-e.lo>=o.width-EPS && e.hi>o.offset+EPS && e.lo<o.offset+o.width-EPS)
      .map(e=>({...e,pos:Math.max(e.lo,Math.min(o.offset,e.hi-o.width))}))
      .filter(e=>!r.openings.some(q=>q!==o && q.wall===o.wall && q.offset<e.pos+o.width-EPS && q.offset+q.width>e.pos+EPS))
      .sort((a,b)=>Math.abs(a.pos-o.offset)-Math.abs(b.pos-o.offset))
    const best=candidates[0]
    if(!best) throw Error(r.name+' 洞宽无法完整容纳，请人工调整')
    if(Math.abs(best.pos-o.offset)>EPS) {
      if(r.geometryLocked) throw Error(r.name+' 已锁定')
      changes.push(r.name+' '+o.id+' 平移 '+Math.round((best.pos-o.offset)*1000)+' mm')
      o.offset=best.pos
    }
    for(const e of adjacent.filter(e=>e.other===best.other && e.hi>o.offset+EPS && e.lo<o.offset+o.width-EPS)) {
      const a=e.offset(Math.max(o.offset,e.lo)), b=e.offset(Math.min(e.hi,o.offset+o.width))
      const neighbor=e.other
      const duplicates=(neighbor.openings||[]).filter(q=>q.wall===e.v.index && q.offset<Math.max(a,b)-EPS && q.offset+q.width>Math.min(a,b)+EPS)
      if(duplicates.length>1) throw Error('同处存在多个洞口，请人工确认')
      const q=duplicates[0]
      if(!q) continue
      if(Math.abs(q.offset-Math.min(a,b))<EPS && Math.abs(q.width-o.width)<EPS && q.kind===o.kind && q.height===o.height && q.sill===o.sill) continue
      if(q.kind!==o.kind || neighbor.geometryLocked) throw Error(neighbor.name+' 已锁定或洞口类型不同，请人工核对')
      changes.push(neighbor.name+' '+q.id+' 改为跟随 '+r.name+' '+o.id+'，移除邻侧独立记录')
      neighbor.openings=neighbor.openings.filter(v=>v!==q)
    }
  }
  const issues=[]
  resolveWalls(p,issues)
  if(issues.length) throw Error(issues[0].text)
  return changes
}

export function serviceReport(room) {
  const s=room.services
  if (!s) return []
  const rows=[]
  const push=(name,description,risk=false)=>rows.push({name,description,risk})
  if (s.air) {
    const a=s.air
    const spare=a.drop-Math.max(a.unit+a.clearance,a.duct+a.insulation*2,a.vent)
    push('暖通吊顶','下返 '+a.drop+' mm · 完成净高 '+Math.round(room.height*1000-a.drop)+' mm · 余量 '+spare+' mm',spare<0 || a.drop>=room.height*1000)
    if (a.unit+a.clearance>a.drop) push('室内机','机身与检修预留超出吊顶',true)
    if (a.duct+2*a.insulation>a.drop) push('风管','含保温高度超出吊顶',true)
    if (a.vent>a.drop) push('风口','风口箱超出吊顶',true)
  }
  if (s.drain) {
    const d=s.drain
    const fall=d.length*d.slope/100
    const bottom=d.start-fall
    const margin=bottom-d.diameter+d.recess
    const actual=(d.start-d.outlet)/d.length*100
    push('排水坡度','实算 '+actual.toFixed(2)+'% · 目标落差 '+fall.toFixed(1)+' mm · 目标末端管顶 '+bottom.toFixed(1)+' mm',actual+EPS<d.slope)
    push('地漏','篦面 '+d.grate+' mm · 接管管顶 '+d.start+' mm',d.grate>0 || d.start>=d.grate)
    const free=Math.min(margin,d.outlet-d.diameter+d.recess)
    push('沉箱','底标高 −'+d.recess+' mm · 最小余量 '+free.toFixed(1)+' mm',free<0)
  }
  return rows
}

const criticalText=/冲突|重叠|超出|侵入|低于|超过|相交|禁止项|未满足|不足|无安全出口|跨越共墙|缺失|错误|失效/
/** 汇总全部体检规则并分级，供体检面板与 MCP 共用。 */
export function auditProject(p,clearance=.8) {
  const issues=[...inspectDesign(p,clearance),...constructionReview(p),...detailIssues(p)]
  for(const r of p.rooms) for(const row of serviceReport(r)) if(row.risk) issues.push({room:r.id,services:true,text:row.name+' · '+row.description})
  const isCritical=i=>Boolean(i.services)||criticalText.test(i.text)
  return {critical:issues.filter(isCritical),info:issues.filter(i=>!isCritical(i))}
}
