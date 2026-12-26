import {sceneModel} from './design.js'
import {backedWalls,ceilingParts} from './ceiling.js'
import {facadeBoxes,roofParts} from './facade.js'
import {itemModel} from './models.js'
import {stairCore,stairParts,containsWell} from './stair.js'
import {nodeSchedule} from './review.js'
import {fabrication} from './detail.js'
import {roomLevel,roomElevation,roomContour,slabHoles,pointInPolygon,largestInscribedRect,roomBounds,roomWalls,openingSill} from './geometry.js'

export const interiors={
  theme_italian:{lighting:'warm2700',fabric:'#dfd5c6',accent:'#9f5134',trim:'#b59860',radius:.045,rough:[.28,.67,.39],seats:3},
  theme_minimal:{lighting:'cool4000',fabric:'#e7e8df',accent:'#53615d',trim:'#5e6264',radius:.018,rough:[.57,.83,.52],seats:2},
  theme_wabi:{lighting:'warm2700',fabric:'#c7b397',accent:'#696b4b',trim:'#53443b',radius:.083,rough:[.73,.93,.75],seats:1},
  theme_french:{lighting:'cool4000',fabric:'#f5e9d9',accent:'#687e8d',trim:'#d1ab66',radius:.064,rough:[.43,.78,.36],seats:2}
}

// 一键风格换肤的材质色板与默认色温。
export const styleThemes = [
  { id: 'theme_italian', label: '意式轻奢', kelvin: 3000, floor: { name: '意式暖灰洞石', color: '#cfc5b7', pattern: 'travertine' }, wall: { name: '意式暖奶咖漆', color: '#e6dfd4', pattern: 'plain' }, wood: { name: '烟熏美国黑胡桃', color: '#583f2e', pattern: 'walnut' } },
  { id: 'theme_minimal', label: '极简暖白', kelvin: 4000, floor: { name: '微水泥浅米灰', color: '#dcd8d0', pattern: 'plain' }, wall: { name: '珍珠暖白艺术漆', color: '#f3f0ea', pattern: 'plain' }, wood: { name: '浅蜜白橡木', color: '#c4a682', pattern: 'oak' } },
  { id: 'theme_wabi', label: '侘寂原木', kelvin: 2700, floor: { name: '复古暖砂石纹', color: '#c6baa8', pattern: 'stone' }, wall: { name: '莱姆石肌理漆', color: '#dcd2c2', pattern: 'travertine' }, wood: { name: '做旧老榆木', color: '#7d6247', pattern: 'oak' } },
  { id: 'theme_french', label: '现代法式', kelvin: 3500, floor: { name: '鱼骨拼暖橡木', color: '#c8a77e', pattern: 'oak' }, wall: { name: '奶油象牙白', color: '#f1ece2', pattern: 'plain' }, wood: { name: '法式焦糖胡桃', color: '#6b4d37', pattern: 'walnut' } }
]
export function styleMaterials(theme) {
  return ['floor','wall','wood'].map((surface,i)=>({ id:`${theme.id}_${surface}`,surface,...theme[surface],roughness:interiors[theme.id].rough[i],
    metalness:surface==='wood'?.025:0,bumpScale:theme.id==='theme_wabi'?.044:.016,tileMeters:surface==='floor'?1.2:2,
    grainAngle:theme.id==='theme_french' && surface==='floor'?45:0 }))
}

// Components are defined once in finished metres. Parent transforms apply scale only once.
export function cabinetParts(item) {
  const n=nodeSchedule(item)
  if(n.errors.length) return []
  const c=item.cabinet, parts=[]
  const {w,h,d,height,inner,depth,face}=n
  const {board:t,plinth:p,gap:g,back:b,type}=c
  const add=(name,x,y,z,sx,sy,sz,move='fixed',pivot=0,hardware=false)=>{
    if(Math.min(sx,sy,sz)<=0) return
    parts.push({name,center:[x,y,z].map(v=>v/1000),size:[sx,sy,sz].map(v=>v/1000),move,pivot:pivot/1000,hardware})
  }
  const mid=(b-t)/2
  for(const sign of [-1,1]) add('Side',sign*(w-t)/2,p+height/2,mid,t,height,depth)
  for(let i=0;i<c.shelves+2;i++) add(i===0?'Bottom':i===c.shelves+1?'Top':'Shelf',0,p+t/2+i*(height-t)/(c.shelves+1),mid,inner,t,depth)
  add('Back',0,p+height/2,(b-d)/2,w,height,b)
  add('Plinth',0,p/2,d/2-t*1.5-Math.min(45,depth/4),w,p,t)
  for(const sign of (type==='double'?[-1,1]:[type==='right'?1:-1])) {
    const hinge=sign*(w/2-g),x=hinge-sign*face/2
    const move=type==='drawer'?'drawer':sign<0?'left':'right'
    add('Front',x,p+height/2,(d-t)/2,face,height-2*g,t,move,hinge)
    add('Handle',type==='drawer'?0:x-sign*(face/2-Math.min(40,face/4)),p+height/2,d/2+10,type==='drawer'?Math.min(145,face*.7):12,type==='drawer'?12:Math.min(145,height*.6),20,move,hinge,true)
  }
  if(type==='drawer') {
    const shop=item.shop && !fabrication(item,item.shop).errors.length ? item.shop : null
    const wall=shop?.side??Math.min(t,inner/10), bottom=shop?.bottom??Math.min(9,n.clear/10)
    const width=inner-2*(shop?.gap??Math.min(13,inner/8)), length=shop?.depth??depth*.9
    const high=shop?.height??n.clear*.75, z=d/2-t-length/2, y=p+t+(n.clear-high)/2
    add('DrawerBase',0,y+bottom/2,z,width,bottom,length,'drawer')
    for(const sign of [-1,1]) {
      add('DrawerSide',sign*(width-wall)/2,y+(high+bottom)/2,z,wall,high-bottom,length,'drawer')
      add('DrawerEnd',0,y+(high+bottom)/2,z+sign*(length-wall)/2,width-2*wall,high-bottom,wall,'drawer')
    }
  }
  return parts
}

export function fixtureLayout(room) {
  if(['courtyard','terrace'].includes(room.kind)) return []
  const b=roomBounds(room),r=largestInscribedRect(room)
  const at=(x,z)=>[r.x-b.x+x*r.width,room.height-.045,r.z-b.z+z*r.depth]
  const list=[]
  for(const x of [.24,.76]) for(const z of [.24,.76]) list.push({kind:'down',at:at(x,z)})
  for(const z of [.07,.93]) list.push({kind:'cove',at:at(.5,z),length:r.width*.8})
  for(const w of roomWalls(room)) for(const o of room.openings||[]) {
    if(o.kind!=='window'||o.wall!==w.index||o.mirror) continue
    const [x,z]=w.a.map((v,i)=>v+w.dir[i]*(o.offset+o.width/2)+w.inward[i]*.18)
    list.push({kind:'sun',at:[x-b.x,openingSill(o)+o.height*.65,z-b.z],normal:w.inward,width:o.width})
  }
  return list
}

// Cabinet assets are tied to a particular cut list. After edits use the live
// fabrication geometry until an asset matching the new dimensions is supplied.
export function cabinetAssetKey(item) {
  const {type,travel,board,back,plinth,shelves,gap}=item.cabinet
  return ['cab-v1',...item.size,...(item.scale||[1,1,1]),type,travel,board,back,plinth,shelves,gap].join(':')
}

export function visualModel(p) {
  const model=sceneModel(p)
  for(const r of model.rooms) {
    r._style=interiors[r.stylePreset]
    r._lights=fixtureLayout(r)
  }
  const core=stairCore(p)
  if(core) {
    const {x0,z0,x1,z1}=core.rect
    model._stair={...core,groups:stairParts(core)}
    const leaving=new Set(core.flights.map(f=>f.from))
    // The flight passes through the ceiling of every room it leaves.
    for(const r of model.rooms) if(leaving.has(roomLevel(r)) && containsWell(r,core.rect)) r._ceilingHoles=[{x:x0,z:z0,width:x1-x0,depth:z1-z0}]
  }
  for(const r of model.rooms) if(r.ceiling && r.openWalls?.length) {const backed=backedWalls(r,model.rooms,p.walls);if(Object.keys(backed).length) r._backedWalls=backed}
  for(const r of model.rooms) if(r.ceiling) r._ceiling=ceilingParts(r,(p.wallThicknessMm||180)/2000)
  // 外立面盒体与坡屋顶三角面按房间挂载，楼层显隐与剖切随房间。
  const skin=facadeBoxes(model),roofs=roofParts(model)
  for(const r of model.rooms) {if(skin[r.id]?.length) r._facade=skin[r.id];if(roofs[r.id]) r._roof=roofs[r.id]}
  model.items=model.items.map(it=>it.cabinet?{...it,_parts:cabinetParts(it),_cabAsset:!!it.asset && it.sourceId===cabinetAssetKey(it)}:{...it,_model:itemModel(it)})
  return model
}

export function cabinetView(room,item) {
  const bounds=roomBounds(room), elevation=roomElevation(room)
  const [x,y,z]=item.position, yaw=item.rotation?.[1]||0
  const [w,h,d]=item.size.map((v,k)=>v*(item.scale?.[k]||1))
  const [ux,uz]=[Math.sin(yaw),Math.cos(yaw)]
  const target=[bounds.x+x+ux*d/2,elevation+y+h/2,bounds.z+z+uz*d/2]
  const eye=elevation+Math.min(room.height-.2,Math.max(1.15,y+h*.62))
  for(const factor of [1.15,1,.85,.7,.55,.4]) for(const side of [.18,-.18,0]) {
    const dist=Math.max(1.25,h,w)*factor
    const u=target[0]+dist*(ux+side*uz),v=target[2]+dist*(uz-side*ux)
    if(pointInPolygon(u,v,roomContour(room)) && !slabHoles(room).some(h=>pointInPolygon(u,v,h))) {
      return {room:room.id,position:[u,eye,v],target,fov:Math.max(50,Math.min(94,2*Math.atan(.63*h/dist)*180/Math.PI))}
    }
  }
  return null
}
