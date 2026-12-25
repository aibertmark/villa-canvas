import {hingeAtEnd, opensOut} from './geometry.js'
import {isFlat} from './models.js'
import {roomLevel,roomElevation,roomContour,roomBounds,roomWalls,slabHoles,openingSill,pointInPolygon} from './geometry.js'

export const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
export const along=(w,u,v=0)=>w.a.map((x,i)=>x+w.dir[i]*u+w.inward[i]*v)
/** 一步能跨上的高差，略高于一级踏步。 */
const stride=.2
export const clamp=(v,a,b)=>Math.min(b,Math.max(a,v))
export function segmentGap([x,z],[a,b],[c,d]) {
  const dx=c-a,dz=d-b,t=clamp(((x-a)*dx+(z-b)*dz)/(dx*dx+dz*dz||1),0,1)
  return Math.hypot(x-a-dx*t,z-b-dz*t)
}
export {mood,presets} from './interactions.js'
export function stairPath(core,flight,up=true) {
  const {angles,base,riser,rise}=flight
  const point=(v,y)=>[...core.local(core.edge+.38,v),y]
  const path=[point(-core.dir*(core.half+core.rIn)/2,base)]
  for(let i=1;i<angles.length;i++) {
    const s=(angles[i-1]+angles[i])/2
    path.push([...core.at(s,(core.rIn+core.reach(s))/2),base+i*riser])
  }
  path.push(point(core.dir*(core.half+core.rIn)/2,base+rise))
  return up?path:path.reverse()
}
export function liftStops(p) {
  const c=p._stair
  if(c && c.style.elevator!=='none') return c.floors.map(f=>({...f,at:c.local(.53,0),exit:c.local(1.07,0),center:c.center}))
  const stops=[]
  const links=(p.links||[]).filter(l=>['lift','retrofit'].includes(l.type))
  const group=new Map()
  for(const link of links) {
    const ids=new Set([link.a,link.b,...(group.get(link.a)||[]),...(group.get(link.b)||[])])
    for(const id of ids) group.set(id,ids)
  }
  for(const l of links) {
    for(const [id,at] of [[l.a,l.start],[l.b,l.end]]) {
      const r=p.rooms.find(r=>r.id===id)
      if(r&&!stops.some(s=>s.room===id)) {
        const b=roomBounds(r),sign=at[0]<b.x+b.width/2?1:-1
        stops.push({room:id,shaft:group.get(id),at,exit:[at[0]+sign*.62,at[1]],center:[at[0]-sign*.52,at[1]],level:roomLevel(r),elev:roomElevation(r)})
      }
    }
  }
  return stops.sort((a,b)=>a.elev-b.elev)
}

// Input is the resolved scene model, including mirrored openings and preview furniture.
export function navigation(p) {
  const lines=[],openings=[],boxes=[],zones=[],ramps=[],radius=.19
  function wall(r,w,ops,thick) {
    const level=roomLevel(r),y0=roomElevation(r),y1=y0+(r.height??3)
    let cursor=0
    const solid=end=>{if(end>cursor) lines.push({level,a:along(w,cursor),b:along(w,end),thick,y0,y1})}
    for(const o of [...ops].sort((a,b)=>a.offset-b.offset)) {
      const left=along(w,o.offset),right=along(w,o.offset+o.width)
      const center=along(w,o.offset+o.width/2)
      const id='opening:'+JSON.stringify([level,...center.map(v=>Math.round(v*1000))])
      const previous=openings.findIndex(v=>v.id===id)
      const entry={id,o,w,level,r,left,right,center}
      if(previous<0) openings.push(entry)
      else if(openings[previous].o.mirror&&!o.mirror) openings[previous]=entry
      if(o.kind==='window'||openingSill(o)>.05||o.height<1.7) continue
      solid(o.offset+.04)
      cursor=o.offset+o.width-.04
    }
    solid(w.length)
  }
  for(const r of p.rooms) {
    const level=roomLevel(r),b=roomBounds(r)
    zones.push({r,level,b,ring:roomContour(r),holes:slabHoles(r)})
    for(const w of roomWalls(r)) if(!r.openWalls?.includes(w.index))
      wall(r,w,(r.openings||[]).filter(o=>o.wall===w.index),(p.wallThicknessMm??180)/2000)
    for(const it of p.items||[]) {
      if(it.room!==r.id||it.position[1]>1.72||isFlat(it)) continue
      const [width,height,depth]=(it.size||[.6,1,.6]).map((v,i)=>v*(it.scale?.[i]??1))
      if(height<.045) continue
      boxes.push({level,center:[b.x+it.position[0],b.z+it.position[2]],width,depth,yaw:it.rotation?.[1]||0})
    }
  }
  for(const w of p.walls||[]) {
    const length=distance(w.a,w.b)
    if(!length) continue
    const dir=w.a.map((v,i)=>(w.b[i]-v)/length)
    wall(w,{...w,length,dir,inward:[-dir[1],dir[0]]},w.openings||[],(w.thickness||.1)/2)
  }
  const doors=openings.filter(v=>v.o.kind==='door')
  // 错层踏步当作坡道：沿模型 +Z 方向从所在房间地面升高 size[1]，高端向外延伸一段接上层楼面。
  for(const it of p.items||[]) {
    if(!/错层踏步|入户平台/.test(it.name||'')) continue
    const r=p.rooms.find(v=>v.id===it.room)
    if(!r) continue
    const b=roomBounds(r),[w,h,d]=(it.size||[1,1,1]).map((v,i)=>v*(it.scale?.[i]??1))
    ramps.push({name:it.name,level:roomLevel(r),center:[b.x+it.position[0],b.z+it.position[2]],yaw:it.rotation?.[1]||0,
      width:w,depth:d,low:roomElevation(r)+it.position[1],rise:h,reach:.35,
      platform:/入户平台/.test(it.name)})
  }
  // 坡道局部坐标：u 横向，v 沿上坡方向，从低端 0 到高端 depth。
  const onRamp=(q,l)=>{
    for(const v of ramps) if(v.level===l) {
      const dx=q[0]-v.center[0],dz=q[1]-v.center[1],c=Math.cos(v.yaw),s=Math.sin(v.yaw)
      const u=dx*c-dz*s,t=dx*s+dz*c+v.depth/2
      if(Math.abs(u)<=v.width/2&&t>=0&&t<=v.depth+(v.platform?0:v.reach)) return {ramp:v,u,t}
    }
    return null
  }
  const inRoom=(q,l)=>zones.find(v=>v.level===l&&pointInPolygon(...q,v.ring))?.r
  /** 某点脚下的标高：在踏步上按位置插值，否则取所在房间地面。 */
  function floor(q,l) {
    const hit=onRamp(q,l)
    if(hit) return hit.ramp.low+hit.ramp.rise*(hit.ramp.platform?1:clamp(hit.t/hit.ramp.depth,0,1))
    const r=inRoom(q,l)
    return r?roomElevation(r):null
  }
  const adjacent=(a,b)=>a!=null&&b!=null&&Math.abs(a-b)<stride
  function clear(q,l,ignoreDoors=false,pad=radius) {
    const zone=zones.find(v=>v.level===l&&pointInPolygon(...q,v.ring))
    if(!zone) return false
    const [x,z]=q
    if(zone.holes.some(([a,,b])=>x>a[0]-pad&&x<b[0]+pad&&z>a[1]-pad&&z<b[1]+pad)) return false
    const well=p._stair?.rect
    if(well&&x>well.x0-pad&&x<well.x1+pad&&z>well.z0-pad&&z<well.z1+pad) return false
    // 墙只在与人体高度范围重叠时阻挡：踏步顶端脚下的矮墙（低于一级踏步高度）不挡，上层护栏照常挡。
    const feet=floor(q,l)??roomElevation(zone.r)
    for(const v of lines) if(v.level===l&&v.y1>feet+.2&&v.y0<feet+1.8&&segmentGap(q,v.a,v.b)<pad+v.thick) return false
    // 已打开（或正在打开）的门扇不挡人，避免被转过来的门扇夹住。
    if(!ignoreDoors) for(const v of doors) if(!v.giveWay) {
      if(v.level===l&&segmentGap(q,...doorSegment(v,v.progress||0))<pad+.025) return false
    }
    // 家具之间可以侧身通过，比贴着墙和门框走窄一些。
    const slim=Math.min(pad,.14)
    for(const v of boxes) if(v.level===l) {
      if(v.sample&&!nav.showSamples) continue
      const dx=x-v.center[0],dz=z-v.center[1],c=Math.cos(v.yaw),s=Math.sin(v.yaw)
      if(Math.abs(dx*c-dz*s)<v.width/2+slim&&Math.abs(dx*s+dz*c)<v.depth/2+slim) return false
    }
    return true
  }
  function spawn(r,near) {
    const b=roomBounds(r),l=roomLevel(r),center=near||[b.x+b.width/2,b.z+b.depth/2]
    const step=Math.max(.16,Math.max(b.width,b.depth)/70)
    let best=null,min=Infinity
    for(let u=.2;u<b.width;u+=step) for(let v=.2;v<b.depth;v+=step) {
      const q=[u+b.x,v+b.z],d=distance(q,center)
      if(d<min&&inRoom(q,l)===r&&clear(q,l)) { best=q;min=d }
    }
    return best
  }
  function move(q,l,dx,dz) {
    const steps=Math.ceil(Math.hypot(dx,dz)/.07)
    for(let i=0;i<steps;i++) {
      for(const a of [[dx/steps,0],[0,dz/steps]]) {
        const next=[q[0]+a[0],q[1]+a[1]]
        if(clear(next,l)&&adjacent(floor(next,l),floor(q,l))) q=next
      }
    }
    return q
  }
  /** 与 move 相同，但正面顶到门框、墙角或家具边时，向能绕过去的一侧滑开。 */
  function glide(q,l,dx,dz) {
    const want=Math.hypot(dx,dz)
    if(!want) return q
    const ux=dx/want,uz=dz/want,next=move(q,l,dx,dz)
    const gain=(from,to)=>(to[0]-from[0])*ux+(to[1]-from[1])*uz
    if(gain(q,next)>want*.5) return next
    const open=[true,true]
    for(let s=.06;s<.4;s+=.06) for(const k of [0,1]) {
      if(!open[k]) continue
      const sign=k?-1:1,side=[q[0]-uz*s*sign,q[1]+ux*s*sign]
      if(!clear(side,l)||!adjacent(floor(side,l),floor(q,l))) {open[k]=false;continue}
      if(gain(side,move(side,l,ux*.3,uz*.3))>.26) return move(q,l,-uz*want*sign,ux*want*sign)
    }
    return next
  }
  const side=(a,b,q)=>(b[0]-a[0])*(q[1]-a[1])-(b[1]-a[1])*(q[0]-a[0])
  const crosses=(a,b,c,d)=>side(a,b,c)*side(a,b,d)<0&&side(c,d,a)*side(c,d,b)<0
  /** 沿 [ux,uz] 方向再走 reach 米内会遇到、且另一侧有房间的门。 */
  function doorAhead(q,l,[ux,uz],reach=1.25) {
    let hit=null,near=reach
    for(const v of doors) if(v.level===l) {
      const n=v.w.inward,off=(q[0]-v.center[0])*n[0]+(q[1]-v.center[1])*n[1],toward=ux*n[0]+uz*n[1]
      if(off*toward>=0||Math.abs(toward)<.35) continue
      const d=Math.abs(off/toward),u=(q[0]+ux*d-v.center[0])*v.w.dir[0]+(q[1]+uz*d-v.center[1])*v.w.dir[1]
      if(d>=near||Math.abs(u)>v.o.width/2+.22) continue
      const past=Math.sign(off)*-.45
      if(!inRoom([v.center[0]+n[0]*past,v.center[1]+n[1]*past],l)) continue
      if(lines.some(w=>w.level===l&&crosses(q,v.center,w.a,w.b))) continue
      near=d;hit=v
    }
    return hit
  }
  const nav={zones,lines,boxes,openings,doors,ramps,inRoom,floor,clear,spawn,move,glide,doorAhead,showSamples:true}
  return nav
}
/** 隐形门：无框无拉手，门扇沿用墙面饰面，四周只留细缝。 */
export const hiddenGap=.003
/** 默认推拉：指定玻璃门扇，或未指定木门/铁艺时无平开门扇或宽 1.55 m 以上。 */
export const slidingDoor=o=>o.leaf==='glass'||(!['wood','iron','hidden'].includes(o.leaf)&&(o.swing==='none'||o.width>=1.55))
export function doorSegment(v,f) {
  const {o,w}=v,sign=hingeAtEnd(o)?-1:1
  const u=o.offset+(sign<0?o.width:0)
  if(v.sliding) return [0,1].map(k=>along(w,o.offset+o.width*(k+f)))
  return [along(w,u),along(w,u+sign*o.width*Math.cos(f*Math.PI/2),(opensOut(o)?-1:1)*o.width*Math.sin(f*Math.PI/2))]
}

// Grid path for the guided tour. No direct interpolation through blocked cells.
export function routeTo(nav,start,r) {
  const level=roomLevel(r),goal=nav.spawn(r)
  if(!goal) return null
  const queue=[{q:start}],seen=new Set(),step=.16
  for(let n=0;n<queue.length&&n<9000;n++) {
    const node=queue[n]
    if(distance(node.q,goal)<step) {
      const path=[]
      for(let v=node;v;v=v.prev) path.push(v.q)
      return path.reverse()
    }
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const q=[node.q[0]+dx*step,node.q[1]+dz*step],key=q.map(u=>Math.round(u/step)).join(',')
      if(seen.has(key)) continue
      seen.add(key)
      if(nav.clear(q,level)&&Math.abs(nav.floor(q,level)-nav.floor(node.q,level))<stride) queue.push({q,prev:node})
    }
  }
  return null
}
