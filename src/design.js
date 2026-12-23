import {hingeAtEnd, opensOut} from './geometry.js'
import { wallPieces,slabHoles,partitionLength, largestInscribedRect, roomArea, roomBounds, roomWalls, roomContour, roomLevel, roomElevation, pointInPolygon, pointOnSegment, polygonsOverlap, openingSill, EPS } from './geometry.js'
import { decomposeDefaultFurniture } from './furnish.js'
import { isFlat } from './models.js'
import { stairCore, containsWell } from './stair.js'

export function furnishings(project, room) {
  const items = (project.items || []).filter(it => it.room === room.id)
  if (room.customFurnished || room.kind === 'empty') return items
  const defaults = decomposeDefaultFurniture(room, new Set(items.map(i => i.id)))
  return [...defaults.map(it => ({ ...it, preview: true })), ...items]
}

// Project adjacent edges onto each wall. Split at T junctions and collinear vertices.
export function sharedEdges(rooms) {
  const walls = rooms.map(roomWalls)
  const edges = []
  for (const [i, room] of rooms.entries()) {
    for (let j = i + 1; j < rooms.length; j++) {
      const other = rooms[j]
      if (roomLevel(room) !== roomLevel(other) || Math.abs(roomElevation(room)-roomElevation(other)) > EPS) continue
      for (const w of walls[i]) for (const v of walls[j]) {
        if (w.inward[0]*v.inward[0]+w.inward[1]*v.inward[1] > -1+EPS) continue
        const project = p => (p[0]-w.a[0])*w.dir[0]+(p[1]-w.a[1])*w.dir[1]
        const across = p => (p[0]-w.a[0])*w.dir[1]-(p[1]-w.a[1])*w.dir[0]
        if (Math.abs(across(v.a)) > EPS || Math.abs(across(v.b)) > EPS) continue
        const a = project(v.a), b = project(v.b)
        const lo = Math.max(0, Math.min(a,b)), hi = Math.min(w.length, Math.max(a,b))
        if (hi-lo <= EPS) continue
        const offset = t => Math.abs(t-a)
        const reverse = Math.sign(b-a)
        edges.push({room, other, w, v, lo, hi, offset})
        edges.push({room:other, other:room, w:v, v:w, lo:Math.min(offset(lo),offset(hi)),
          hi:Math.max(offset(lo),offset(hi)), offset:t => a+reverse*t})
      }
    }
  }
  return edges
}

export function resolveWalls(project, issues = []) {
  const faces = project.rooms.map(r => ({ ...r, openings: (r.openings || []).map(o => ({ ...o })) }))
  const edges = sharedEdges(faces)
  for (const room of faces) {
    const walls = roomWalls(room)
    for (const o of room.openings) {
      if (o.mirror) continue
      const warn = (text, reviewOnly=false) => issues.push({ room: room.id, text, reviewOnly })
      if (!walls[o.wall] || room.openWalls?.includes(o.wall)) {
        warn('洞口所在墙面缺失或已开放')
        continue
      }
      const end = o.offset + o.width
      const hits = edges.filter(e => e.room === room && e.w.index === o.wall && e.lo < end-EPS && e.hi > o.offset+EPS)
      if (!hits.length) continue
      const length = hits.reduce((s,e) => s+Math.min(end,e.hi)-Math.max(o.offset,e.lo),0)
      if (new Set(hits.map(e=>e.other)).size > 1 || Math.abs(length-o.width)>EPS) {
        warn('洞口 '+o.id+' 跨越共墙端点或 T 形交接，需拆分复核', true)
        continue
      }
      for (const {other,v,lo,hi,offset} of hits) {
        if (other.openWalls?.includes(v.index)) continue
        const a = offset(Math.max(lo,o.offset)), b = offset(Math.min(hi,end))
        const start = Math.max(0,Math.min(a,b)), width = Math.abs(b-a)
        const hit = other.openings.find(x => x.wall===v.index && x.offset<start+width-EPS && x.offset+x.width>start+EPS)
        if (hit) {
          if (Math.abs(hit.offset-start)<EPS && Math.abs(hit.width-width)<EPS && hit.kind===o.kind && hit.height===o.height && openingSill(hit)===openingSill(o)) hit.mirror = true
          else warn('共墙洞口冲突 · '+other.name)
        } else if (openingSill(o)+o.height > other.height+EPS) warn('洞口超出邻室高度 · '+other.name)
        else other.openings.push({ ...o, wall:v.index, width, offset:start, mirror:true })
      }
    }
  }
  return { ...project, rooms: faces }
}

// Split at every boundary intersection, including collinear segment endpoints.
function covered(a,b,rooms) {
  const dx=b[0]-a[0], dz=b[1]-a[1], dy=b[2]-a[2]
  const cuts=[0,1]
  for (const r of rooms) {
    if (dy) cuts.push((r.bottom-a[2])/dy,(r.top-a[2])/dy)
    for (const w of r.walls) {
      const x=w.a[0]-a[0], z=w.a[1]-a[1]
      const [u,v]=w.dir, det=dx*v-dz*u
      if (Math.abs(det)>EPS) {
        const s=(x*dz-z*dx)/det
        if (s>=-EPS && s<=w.length+EPS) cuts.push((x*v-z*u)/det)
      } else if (Math.abs(x*dz-z*dx)<EPS && (dx || dz)) {
        for (const p of [w.a,w.b]) cuts.push(dx ? (p[0]-a[0])/dx : (p[1]-a[1])/dz)
      }
    }
  }
  const sorted=cuts.filter(t=>t>=0 && t<=1).sort((x,y)=>x-y)
  return sorted.every((v,i)=>{
    if (!i || v-sorted[i-1]<EPS) return true
    const t=(v+sorted[i-1])/2, h=a[2]+dy*t
    return rooms.some(r=>h>=r.bottom-EPS && h<=r.top+EPS && pointInPolygon(a[0]+dx*t,a[1]+dz*t,r.contour))
  })
}

const volume = r => ({ walls:roomWalls(r), contour:roomContour(r), bottom:roomElevation(r), top:roomElevation(r)+r.height })
export function routeInside(project,route) {
  const spaces=project.rooms.map(volume)
  const pts=route.points.map(([x,y,z])=>[x,z,y])
  return pts.every((p,i)=>!i || covered(pts[i-1],p,spaces))
}

export function footprint(room,item) {
  const b=roomBounds(room), [x,,z]=item.position, a=item.rotation?.[1] || 0
  const [w,,d]=item.size || [.9,.8,.9], [sx,,sz]=item.scale || [1,1,1]
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>{
    const u=i*w*sx/2, v=j*d*sz/2
    return [b.x+x+u*Math.cos(a)+v*Math.sin(a), b.z+z-u*Math.sin(a)+v*Math.cos(a)]
  })
}

export function fits(room,item) {
  const poly=footprint(room,item), space=volume(room)
  const pts=poly.map(p=>[...p,space.bottom])
  return !slabHoles(room).some(h=>polygonsOverlap(poly,h)) && pts.every((p,i)=>covered(p,pts[(i+1)%4],[space]))
}

export function doorSweep(w, o) {
  if (o.kind !== 'door' || o.swing === 'none' || o.mirror) return []
  const sign = hingeAtEnd(o) ? -1 : 1
  const start = o.offset + (sign === -1 ? o.width : 0)
  const hinge = w.a.map((x,k)=>x + start*w.dir[k])
  const normal = opensOut(o) ? -1 : 1
  return [hinge, ...Array.from({length:25},(_,i)=>{
    const t = i*Math.PI/48
    return hinge.map((x,k)=>x+o.width*(sign*Math.cos(t)*w.dir[k]+normal*Math.sin(t)*w.inward[k]))
  })]
}

export function inspectDesign(project, clearance=.8) {
  const issues=[]
  const model=resolveWalls(project,issues)
  const core=stairCore(project)
  const swings = model.rooms.flatMap(r => {
    const walls = roomWalls(r)
    return r.openings.filter(o=>walls[o.wall]).map(o=>({ level:roomLevel(r), top:openingSill(o)+o.height, poly:doorSweep(walls[o.wall],o) }))
  }).filter(x=>x.poly.length)
  for (const room of model.rooms) {
    const warn = text => issues.push({ room:room.id,text })
    const items=furnishings(project,room).filter(it=>{
      if (!isFlat(it)) return true
      if (!fits(room,it)) warn(it.name+' 超出房间边界')
      return false
    })
    const boxes=items.map(it=>footprint(room,it))
    const walls=roomWalls(room)
    // Upper floors report the slab opening through fits(). The lowest floor has steps but no opening.
    const steps=core && roomLevel(room)===core.floors[0].level && containsWell(room,core.rect)
    const {x0,z0,x1,z1}=core?.rect || {}
    for (const [i,it] of items.entries()) {
      if (steps && polygonsOverlap(boxes[i],[[x0,z0],[x1,z0],[x1,z1],[x0,z1]])) warn(it.name+' 与楼梯占地重叠')
      // 吊顶风口、吊柜等高于门洞顶的物件不影响开门和通行。
      if (swings.some(x=>x.level===roomLevel(room) && it.position[1]<x.top && polygonsOverlap(boxes[i],x.poly))) warn(it.name+' 与门扇开启范围冲突')
      if (!fits(room,it)) warn(it.name+' 超出房间边界')
      for (let j=0;j<i;j++) {
        const top = item => item.position[1]+(item.size?.[1]??.8)*(item.scale?.[1]??1)
        if (top(it)<=items[j].position[1] || top(items[j])<=it.position[1]) continue
        if (polygonsOverlap(boxes[i],boxes[j])) warn(it.name+' 与 '+items[j].name+' 占地重叠')
      }
      for (const o of room.openings) {
        const w=walls[o.wall]
        if (!w || o.kind==='window' || it.position[1]>=openingSill(o)+o.height) continue
        const at=(u,v)=>w.a.map((x,k)=>x+(o.offset+u)*w.dir[k]+w.inward[k]*v)
        const zone=[at(0,0),at(o.width,0),at(o.width,clearance),at(0,clearance)]
        if (polygonsOverlap(boxes[i],zone)) warn(it.name+' 侵入门前预留区')
      }
    }
  }
  for (const r of project.routes) if (!routeInside(project,r)) issues.push({room:r.room,text:r.name+' 线段离开房间范围，请核查穿越路径'})
  return issues
}

// The active design stays at the root for readers that only consume one scene.
export function unpackDesign(data) {
  const { comparison, ...project } = data
  return { project, scheme: comparison?.active || 'A', other: comparison?.other || structuredClone(project) }
}

export function packDesign(project, scheme, other) {
  if (!other?.rooms.length) return project
  return { ...project, version: 2, comparison: { active: scheme, other } }
}

export function estimate(project, level = null) {
  const quantities = new Map()
  const add = (id, qty) => quantities.set(id, (quantities.get(id) || 0) + qty)
  const rooms = resolveWalls(project).rooms.filter(r => level == null || roomLevel(r) === level)
  for (const r of rooms) {
    add(r.finishes.floor, roomArea(r))
    for (const w of roomWalls(r)) {
      if (r.openWalls?.includes(w.index)) continue
      const openings = r.openings.filter(o => o.wall === w.index)
      const area = w.length * r.height - openings.reduce((sum, o) => sum + o.width * o.height, 0)
      add(r.wallFinishes?.[w.index] || r.finishes.wall, Math.max(0, area))
    }
  }
  const rows = project.materials.filter(m => quantities.has(m.id)).map(m => ({
    object: m, unit: 'm²', quantity: Number((quantities.get(m.id) * 1.05).toFixed(2))
  }))
  for (const item of project.items || []) {
    if (rooms.some(r => r.id === item.room)) rows.push({ object:item, unit:'件', quantity:1 })
  }
  for (const wall of project.walls || []) {
    if (level!=null && roomLevel(wall)!==level) continue
    const glass=wall.material==='glass'
    const material=glass?null:project.materials.find(m=>m.id===wall.material)
    const area=Math.max(0,partitionLength(wall)*wall.height-(wall.openings||[]).reduce((sum,o)=>sum+o.width*o.height,0))
    const quantity=Number((area*(glass?1:2.1)).toFixed(2))
    const inherited=wall.unitPrice==null && material?.unitPrice!=null
    rows.push({object:wall,quantity,unit:'m²',price:wall.unitPrice??material?.unitPrice,
      label:wall.name+' · '+(glass?'玻璃净面积':'隔墙双面含损耗')+(inherited?'（沿用材质单价）':'')})
  }
  const total = rows.reduce((v,r) => v + Math.round((r.price ?? r.object.unitPrice ?? 0) * r.quantity * 100), 0) / 100
  return { rows, total, missing: rows.filter(r => (r.price ?? r.object.unitPrice) == null).length }
}

export function cameraSet(room) {
  const rect = largestInscribedRect(room)
  const height = roomElevation(room)
  const eye = height + Math.min(1.48,room.height*.56)
  const targetY = height + Math.min(.94,room.height*.36)
  const point = (u,h,v) => [rect.x+u*rect.width,h,rect.z+v*rect.depth].map(n=>Number(n.toFixed(3)))
  return [['入口斜视',.15,.9,.61,.34],['正视',.5,.92,.5,.14],['反向',.84,.1,.4,.67]].map(([label,x,z,u,v],i)=>({
    id:'view_'+room.id.slice(0,24)+'_'+i, name:(room.name.slice(0,54)+' · '+label), room:room.id,
    position:point(x,eye,z), target:point(u,targetY,v), fov:55
  }))
}

export function optimizePlacement(room, items, clearance=.8, priority = () => 0) {
  const b=roomBounds(room), placed=[], notes=[]
  const walls=roomWalls(room)
  const blocked=(room.openings||[]).filter(o=>o.kind!=='window' && walls[o.wall]).map(o=>{
    const w=walls[o.wall]
    const at=(u,v)=>w.a.map((x,k)=>x+(o.offset+u)*w.dir[k]+w.inward[k]*v)
    return [at(0,0),at(o.width,0),at(o.width,clearance),at(0,clearance)]
  })
  for (const o of room.openings || []) {
    const sweep = walls[o.wall] && doorSweep(walls[o.wall],o)
    if (sweep?.length) blocked.push(sweep)
  }
  const area = it => (it.size?.[0] || .9)*(it.size?.[2] || .9)*(it.scale?.[0] || 1)*(it.scale?.[2] || 1)
  placed.push(...items.filter(isFlat))
  for (const item of items.filter(it=>!isFlat(it)).sort((a,b)=>priority(b)-priority(a)||area(b)-area(a))) {
    const [x,y,z]=item.position
    const candidates=[[x,z]]
    const step=Math.max(.08,Math.max(b.width,b.depth)/52)
    for (let u=step;u<b.width;u+=step) for (let v=step;v<b.depth;v+=step) candidates.push([u,v])
    const score=([u,v])=>(u-x)**2+(v-z)**2
    candidates.sort((a,b)=>score(a)-score(b))
    let accepted=false
    for (const [u,v] of candidates) {
      const trial={ ...item,position:[+u.toFixed(3),y,+v.toFixed(3)] }
      if (!fits(room,trial)) continue
      const poly=footprint(room,trial)
      if (blocked.some(ob=>polygonsOverlap(poly,ob))) continue
      if (u!==x || v!==z) notes.push(item.name+' 已移至可用位置')
      placed.push(trial)
      blocked.push(poly)
      accepted=true
      break
    }
    if (!accepted) notes.push(item.name+' 未找到合适位置，暂不摆入')
  }
  return {items:placed,notes}
}

// Standard rooms share one layout across plan, CAD, WebGL and the local Blender builder.
// The open hall retains its integrated stair/elevator assembly.
export function sceneModel(project) {
  const model = resolveWalls(project)
  const items = [...(project.items || [])]
  const ids = new Set(items.map(it => it.id))
  for (const r of model.rooms) {
    if (r.customFurnished || r.kind === 'empty' || r.kind === 'open_hall') continue
    for (const it of furnishings(project, r)) {
      if (!it.preview) continue
      let n=1
      const id=it.id
      while (ids.has(it.id)) it.id=id+'_'+n++
      ids.add(it.id)
      items.push(it)
    }
    r.customFurnished = true
  }
  return { ...model, items, walls:(project.walls||[]).flatMap(wallPieces) }
}
