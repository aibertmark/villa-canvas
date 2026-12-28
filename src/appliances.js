import * as T from 'three'
import {catalog,identify,supported,stateFor,setState,sceneState,recommend,linkedDevices} from './interactions.js'

const rad=Math.PI/180
// Flames, water, air and running screens also sit on this layer, so the photo view can draw them over its baked picture.
// Parts that open. The photo walk moves the matching baked geometry: object -> {rest, inside?, glow?}.
// rest is the closed local matrix the bake was made with, inside is the body whose interior is revealed.
export const movers=new Map()
export function mover(object,info={}) {
  object.updateMatrix()
  movers.set(object,{rest:object.matrix.clone(),...info})
  return ()=>movers.delete(object)
}
// Small lights that switch on in the walk, also shown in the photo view: light -> {gain, down?}.
export const glows=new Map()
// Lamps with a switch of their own. The photo view has their light baked in and scales it: glowing part -> {on, room}.
// on() is the present brightness as a multiple of the one the bake was made with.
export const lamps=new Map()
export const effectLayer=7
const effect=o=>{o.traverse(v=>v.layers.enable(effectLayer));return o}
const charcoal=0x263138, ivory=0xe1e4de, steel=0x9fa9aa, brass=0xb69365
function group(parent,x=0,y=0,z=0) {
  const g=new T.Group()
  g.position.set(x,y,z)
  if(parent) parent.add(g)
  return g
}
function part(g,geo,color,x,y,z) {
  const m=new T.Mesh(geo,new T.MeshStandardMaterial({color,roughness:.36,metalness:color===steel||color===brass?.52:.04}))
  m.position.set(x,y,z)
  g.add(m)
  return m
}
const box=(g,c,w,h,d,x,y,z)=>part(g,new T.BoxGeometry(w,h,d),c,x,y,z)
const disk=(g,c,r,d,x,y,z)=>{
  const m=part(g,new T.CylinderGeometry(r,r,d,36),c,x,y,z)
  m.rotation.x=Math.PI/2
  return m
}

// Local +Z is the operating face. All parts are authored in metres before item scale.
export function applianceModel(item) {
  const type=identify(item)
  if(item._model&&/电视背景墙|影音投影墙|家政柜|洗烘|酒柜|水吧|蒸烤|嵌入式双门冰箱|淋浴房|洗手台|水槽台面|洗碗机/.test(item.name)) return null
  if(['hob','hood'].includes(type)||/出风口|回风口/.test(item.name)) return null
  if(!supported(item)||item.asset||['custom','lamp'].includes(type)||type==='tv'&&/电视柜/.test(item.name)) return null
  const [w,h,d]=item.size||catalog[type].size
  const g=group(),z=d/2,fx=catalog[type].effect,a=[]
  const lid=group(g)
  let screen
  const led=(x,y,z)=>{
    const m=box(g,0x203138,w*.1,h*.022,.01,x,y,z)
    a.push(s=>m.material.emissive.setHex(s.power?0x75efbe:0))
  }
  const glow=(m,c=0xff9b42)=>a.push(s=>m.material.emissive.setHex(c).multiplyScalar(s.power?s.level/65:0))
  if(type==='tv') {
    box(g,0x161d21,w,h,d,0,h/2,0)
    screen=box(g,0x080b10,w*.982,h*.964,.005,0,h/2,z+.003)
  } else if(fx==='drum') {
    box(g,ivory,w,h,d*.93,0,h/2,-d*.035)
    box(g,charcoal,w*.88,h*.095,.02,0,h*.89,z-.03)
    led(w*.32,h*.89,z-.012)
    const r=Math.min(w*.36,h*.31)
    disk(g,steel,r,.04,0,h*.44,z-.026)
    const drum=group(g,0,h*.44,z)
    disk(drum,charcoal,r*.85,.008,0,0,0)
    for(let i=0;i<3;i++) {
      const fin=group(drum)
      fin.rotation.z=i*2*Math.PI/3
      box(fin,steel,r*.42,r*.105,.012,r*.57,0,.012)
    }
    a.push((s,f,dt)=>{if(s.power) drum.rotation.z+=dt*s.level*.065})
    lid.position.set(-r,h*.44,z+.03)
    part(lid,new T.TorusGeometry(r*.91,r*.094,10,48),charcoal,r,0,0)
    const glass=disk(lid,0x648597,.84*r,.012,r,0,.005)
    Object.assign(glass.material,{transparent:true,opacity:.32})
    a.push((s,f)=>{lid.rotation.y=-1.88*f})
  } else if(fx==='spin') {
    disk(g,charcoal,w*.39,.04,0,.02,0).rotation.x=0
    box(g,steel,w*.065,h*.74,.05,0,h*.38,0)
    const rotor=group(g,0,h-w*.53,.05)
    for(let i=0;i<5;i++){
      const blade=group(rotor)
      blade.rotation.z=i*2*Math.PI/5
      const m=part(blade,new T.SphereGeometry(1,20,10),ivory,w*.245,0,0)
      m.scale.set(w*.21,w*.09,w*.04);m.rotation.z=.26
    }
    disk(rotor,brass,w*.09,w*.13,0,0,0)
    part(rotor.parent,new T.TorusGeometry(w*.48,w*.018,8,48),steel,0,h-w*.53,.05)
    a.push((s,f,dt)=>{if(s.power) rotor.rotation.z+=dt*s.level*.16})
  } else if(fx==='vent') {
    box(g,ivory,w,h,d,0,h/2,0)
    const y=h*(type==='ac'?.19:.78)
    box(g,charcoal,w*.87,h*.22,.015,0,y,z)
    for(let i=0;i<4;i++) {
      const flap=box(g,steel,w*.84,h*.045,.024,0,y+(i-1.5)*h*.05,z+.01)
      a.push((s,f,dt,now)=>{flap.rotation.x=s.power?.84+.23*Math.sin(now*.001):0})
    }
    led(w*.34,h*.59,z+.01)
  } else if(fx==='pour') {
    const tap=type==='faucet'||type==='shower',height=tap?h*.9:h*.73
    box(g,tap?steel:charcoal,tap?w*.18:w,h,tap?d*.2:d*.42,0,h/2,-d*.27)
    box(g,tap?steel:ivory,w,tap?h*.055:h*.24,d,0,height,0)
    if(!tap) {
      box(g,steel,w,h*.07,d,0,h*.04,0)
      const cup=disk(g,ivory,w*.24,h*.27,0,h*.215,d*.23)
      cup.rotation.x=0
      led(w*.29,height,z+.01)
    }
    const water=group(g,0,height-h*(tap?.03:.12),d*.23)
    const n=type==='shower'?9:1,len=tap?h*.83:h*.28
    for(let i=0;i<n;i++) {
      const flow=box(water,type==='coffee'?0x814421:0x80c5e2,.009,len,.009,(i-(n-1)/2)*w*.1,-len/2,0)
      Object.assign(effect(flow).material,{transparent:true,opacity:.8})
    }
    a.push((s,f,dt,now)=>{water.visible=s.power;water.scale.y=.98+.03*Math.sin(now*.044);water.scale.x=.8+s.level*.003})
  } else if(fx==='lid') {
    box(g,ivory,w*.86,h,d*.24,0,h/2,-d*.38)
    const bowl=part(g,new T.SphereGeometry(1,32,20),ivory,0,h*.3,d*.08)
    bowl.scale.set(w*.48,h*.3,d*.41)
    disk(g,0x86c4cd,w*.31,.02,0,h*.6,d*.09).rotation.x=0
    lid.position.set(0,h*.63,-d*.24)
    box(lid,ivory,w,.038,d*.7,0,0,d*.35)
    led(w*.25,h*.81,-d*.24)
    a.push((s,f)=>{lid.rotation.x=-f*1.55})
  } else {
    const side=['fridge','bar','microwave'].includes(type)
    const shell=type==='bar'?0x653f2b:steel
    box(g,shell,w,h,d*.06,0,h/2,-d*.47)
    for(const i of [-1,1]) {
      box(g,shell,.032,h,d,i*(w/2-.016),h/2,0)
      box(g,shell,w,.032,d,0,h/2+i*(h/2-.016),0)
    }
    for(let i=1;i<=2;i++) box(g,steel,w*.92,.013,d*.89,0,h*i/3,0)
    const light=box(g,ivory,w*.84,.016,d*.75,0,h-.047,0)
    if(fx==='heat') glow(light)
    else a.push((s,f)=>light.material.emissive.setHex(0xffdfaa).multiplyScalar(f))
    if(['bar','fridge'].includes(type)) for(let i=0;i<3;i++) for(let j=-1;j<2;j++) {
      const x=j*w*.24,y=h*i/3+.026
      const bottle=disk(g,j?0x416253:0x9c623c,w*.064,.15,x,y+.075,.04)
      bottle.rotation.x=0
      disk(g,brass,w*.028,.05,x,y+.17,.04).rotation.x=0
    }
    lid.position.set(side?-w/2:0,side?h/2:0,z)
    const cx=side?w/2:0,cy=side?0:h/2
    const face=box(lid,fx==='heat'?charcoal:shell,w,h,.033,cx,cy,0)
    if(fx==='heat') {glow(face,0x562703);Object.assign(face.material,{transparent:true,opacity:.88})}
    box(lid,brass,side?.026:w*.72,side?h*.5:.032,.055,cx+(side?w*.41:0),cy+(side?0:h*.39),.043)
    const indicator=box(lid,0x232623,w*.13,.016,.01,cx-w*.31,cy+h*.38,.021)
    glow(indicator,0x82ead9)
    a.push((s,f)=>{if(side) lid.rotation.y=-f*1.81;else lid.rotation.x=f*1.52})
  }
  g.userData.device={screen,update:(...args)=>a.forEach(fn=>fn(...args))}
  const s=stateFor(item)
  g.userData.device.update(s,+s.open,0,0)
  return g
}

// Keep built-in cabinetry intact. Only movable faces are separated before static meshes merge.
export function builtInMotion(item,part) {
  const [w,,d]=item.size||[.9,.8,.9], [x,y,z]=part.center
  const type=identify(item)
  if(type==='fridge'&&/双门/.test(item.name)&&z>d/2-.024) {
    const sign=x<0?-1:1
    return {pivot:[sign*w/2,0,d/2],axis:'y',angle:sign*1.73}
  }
  if(type==='oven'&&/蒸烤/.test(item.name)&&z>d/2-.021&&y>.715&&y<1.71) {
    return {pivot:[0,y>1.21?1.22:.72,d/2],axis:'x',angle:1.42}
  }
  if(type==='bar'&&/水吧|酒柜/.test(item.name)&&part.material==='wood'&&z>d/2-.02&&y<.86) {
    const width=part.size[0]
    return {pivot:[x-width/2,0,d/2],axis:'y',angle:-1.5}
  }
  if(type==='dishwasher'&&/洗碗机/.test(item.name)&&!/水槽/.test(item.name)&&z>d/2-.025&&y>.09&&y<item.size?.[1]-.06&&['wood','metal'].includes(part.material)) {
    return {pivot:[0,.1,d/2],axis:'x',angle:1.45}
  }
  if(type==='washer'&&part.shape==='cylinder'&&part.axis==='z'&&part.size[0]>.29) {
    return {pivot:[x-.2,y,d/2],axis:'y',angle:-1.6}
  }
}
/** 模型里按名称标出的零件，返回各自在模型坐标中的包围盒。spout_1 出水口、drain_1 落水处、burner_1 灶眼、hood_light 烟机照明。 */
function marks(g,name) {
  g.updateMatrixWorld(true)
  const inside=new T.Matrix4().copy(g.matrixWorld).invert(),found=[]
  g.traverse(o=>{if(new RegExp('^'+name+'(_\\d+)?$').test(o.name)) found.push(o)})
  return found.sort((a,b)=>a.name.localeCompare(b.name)).map(o=>new T.Box3().setFromObject(o).applyMatrix4(inside))
}
// Where water leaves the real model, in item coordinates: [x, y, z, fall]. Falls back to the drawn-in shape.
function outlets(g,item,type) {
  const [w,h,d]=item.size||[.9,.8,.9],sink=/水槽/.test(item.name)
  if(type==='shower') return [-.1,-.05,0,.05,.1].flatMap(x=>[-.07,0,.07].map(z=>[x,h-.06,z,h-.1]))
  g.updateMatrixWorld(true)
  const inside=new T.Matrix4().copy(g.matrixWorld).invert()
  const at=name=>{const o=g.getObjectByName(name);return o&&new T.Box3().setFromObject(o).applyMatrix4(inside)}
  const spouts=marks(g,'spout'),drains=marks(g,'drain')
  if(spouts.length) return spouts.map((b,i)=>[(b.min.x+b.max.x)/2,b.min.y,(b.min.z+b.max.z)/2,Math.max(.03,b.min.y-(drains[i]?.max.y??b.min.y-.12))])
  const tip=at('tip'),tap=at('FAUCET'),brass=at('brass')
  if(tip) return [[(tip.min.x+tip.max.x)/2,tip.min.y+.004,(tip.min.z+tip.max.z)/2,sink?tip.min.y-h:.19]]
  if(tap) return [-1,1].map(s=>[s*(tap.max.x-.02),1.006,-.068,.13])
  if(brass) return [[0,1.072,-.052,.21]]
  if(g.getObjectByName('Cylinder005')) return [[w*.04,1.02,-.065,.1]]
  if(type==='bar') return [[w/2-.36,1.16,.01,.245]]
  return (sink?[-w*.14]:w>1.35?[-w/4,w/4]:[0]).map(x=>[x,sink?h+.34:1.06,-d/2+(sink?.25:.21),sink?.33:.1])
}
// Soft-edged streak for moving air, so the sheets never read as cards.
let streak
function wisp() {
  if(streak) return streak
  const n=32,data=new Uint8Array(n*n*4)
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const u=(x+.5)/n*2-1,v=(y+.5)/n*2-1
    data.fill(255*(1-u*u)**2*(1-v*v),(y*n+x)*4,(y*n+x)*4+4)
  }
  streak=new T.DataTexture(data,n,n)
  streak.magFilter=streak.minFilter=T.LinearFilter
  streak.needsUpdate=true
  return streak
}
export function builtInEffects(g,item,moving) {
  const [w,h,d]=item.size||[.9,.8,.9],type=identify(item),animations=[]
  for(const {pivot,axis,angle} of moving) animations.push((s,f)=>{pivot.rotation[axis]=angle*f})
  if(type==='washer'&&/家政柜|洗烘/.test(item.name)) {
    for(const i of [0,1]) {
      const rotor=group(g,-w/2+.62*(i+.5),.42,d/2+.028)
      for(let j=0;j<3;j++) {
        const blade=group(rotor)
        blade.rotation.z=j*2*Math.PI/3
        box(blade,steel,.068,.018,.006,.104,0,0)
      }
      animations.push((s,f,dt)=>{rotor.visible=f<.1;if(s.power) rotor.rotation.z+=dt*s.level*.06})
    }
  }
  if(['shower','faucet'].includes(type)||type==='bar'&&/水吧/.test(item.name)) {
    const water=new T.MeshBasicMaterial({color:0xc4dde6,transparent:true,opacity:.62,depthWrite:false}),thin=type==='shower'?.0022:.0055
    for(const [x,y,z,fall] of outlets(g,item,type)) {
      const jet=effect(new T.Mesh(new T.CylinderGeometry(thin,thin*.8,fall,8,1,true),water))
      jet.position.set(x,y-fall/2,z);g.add(jet)
      jet.visible=false
      animations.push((s,f,dt,now=0)=>{jet.visible=s.power;jet.scale.x=jet.scale.z=(.5+s.level*.006)*(1+.12*Math.sin(now*.03+x*90+z*50))})
    }
  }
  if(type==='hob') {
    // 每个灶眼一圈蓝色火苗，顶端偏橙，强度随火力变化。
    const real=!!g.getObjectByName('burner_cap'),own=marks(g,'burner'),burners=own.length?own.map(b=>(b.min.x+b.max.x)/2):real?[-.293,.293]:/灶台/.test(item.name)?[-.2,.2]:[-w*.25,w*.25],top=own.length?own[0].max.y-.006:real?h+.034:/灶台/.test(item.name)?h+.036:h+.026
    const flame=new T.MeshBasicMaterial({color:0x4f8dff,transparent:true,opacity:.85,depthWrite:false})
    const tip=new T.MeshBasicMaterial({color:0xff9a3c,transparent:true,opacity:.75,depthWrite:false})
    const light=new T.PointLight(0x6f9bff,0,1.2,2)
    light.position.set(burners.reduce((n,x)=>n+x,0)/burners.length,top+.12,.01);g.add(light);glows.set(light,{gain:.05})
    for(const x of burners) {
      const fire=group(g,x,top,own.length?(own[0].min.z+own[0].max.z)/2:real?-.129:/灶台/.test(item.name)?.01:0)
      for(let i=0;i<14;i++) {
        const a=i/14*Math.PI*2,tongue=group(fire,Math.cos(a)*.055,0,Math.sin(a)*.055)
        const blue=new T.Mesh(new T.ConeGeometry(.009,.04,6),flame);blue.position.y=.02;tongue.add(blue)
        const end=new T.Mesh(new T.ConeGeometry(.005,.02,6),tip);end.position.y=.048;tongue.add(end)
        tongue.userData.phase=i*1.7
        effect(tongue)
      }
      fire.visible=false
      animations.push((s,f,dt,now=0)=>{
        fire.visible=s.power
        if(!s.power) return
        const k=.45+s.level*.0075
        fire.children.forEach(t=>t.scale.set(1,k*(.85+.25*Math.sin(now*.02+t.userData.phase)),1))
      })
    }
    animations.push((s,f,dt,now=0)=>{light.intensity=s.power?(.25+s.level*.006)*(1+.08*Math.sin(now*.03)):0})
  }
  if(type==='hood') {
    // 烟机照明与运转：灯带点亮，吸风口下方有轻微气流。
    // 柜底常亮灯带不受影响，另在吸风面板下加一块照明面。
    const hood=/灶台|油烟机/.test(item.name)&&w>1.2?Math.min(.9,w*.45):w
    const panel=new T.Mesh(new T.BoxGeometry(hood-.2,.004,Math.max(.06,d-.2)),new T.MeshStandardMaterial({color:0x2a2522,emissive:0,roughness:.4}))
    const at=marks(g,'hood_light')[0],cx=at?(at.min.x+at.max.x)/2:0
    panel.position.set(cx,-.012,0);g.add(panel)
    animations.push(s=>panel.material.emissive.setHex(s.power?0xfff1d6:0).multiplyScalar(s.level/60))
    const lamp=new T.SpotLight(0xfff1d6,0,1.6,Math.PI/3,.6,1.5)
    lamp.position.set(cx,-.02,0);lamp.target.position.set(cx,-1,0);g.add(lamp,lamp.target);glows.set(lamp,{gain:.16,down:1})
    effect(panel)
    animations.push(s=>{lamp.intensity=s.power?s.level*.03:0})
  }
  if(type==='ac'&&/出风口/.test(item.name)) {
    // 出风示意：风口下方几缕淡蓝气流向下飘散。
    const air=group(g,0,0,0),mat=new T.MeshBasicMaterial({color:0xbfe3f5,transparent:true,opacity:0,depthWrite:false,side:T.DoubleSide,alphaMap:wisp()})
    const n=Math.max(3,Math.round(w/.35))
    for(let i=0;i<n;i++) {
      const sheet=new T.Mesh(new T.PlaneGeometry(.2,.55),mat)
      sheet.position.set(-w/2+(i+.5)*w/n,-.3,d*.15);sheet.rotation.x=-.35
      sheet.userData.phase=i*.9;air.add(effect(sheet))
    }
    air.visible=false
    animations.push((s,f,dt,now=0)=>{
      air.visible=s.power
      if(!s.power) return
      mat.opacity=.07+s.level*.0008
      air.children.forEach(m=>{const t=((now*.0006+m.userData.phase)%1);m.position.y=-.12-t*.5;m.scale.y=.6+t*.8})
    })
  }
  if(['oven','fridge','washer'].includes(type)) g.traverse(o=>{
    if(o.userData.finish==='screen'||o.userData.finish==='glow') {
      animations.push(s=>o.material.emissive.setHex(s.power?0xffab57:0).multiplyScalar(s.level/70))
    }
  })
  if(animations.length) g.userData.device={update:(...args)=>animations.forEach(fn=>fn(...args))}
}
// Transform a single glTF node without changing the source model or sibling instances.
export function bindMotion(node,b) {
  const p=node.position.clone(),q=node.quaternion.clone(),axis=new T.Vector3()
  axis[b.axis]=1
  const pivot=new T.Vector3(...(b.pivot||[0,0,0])).multiply(node.scale)
  let angle=0
  return {
    apply(f,dt,level) {
      if(b.action==='slide') {node.position.copy(p).addScaledVector(axis.clone().applyQuaternion(q),b.amount*f);return}
      if(b.action==='spin') angle=(angle+b.amount*rad*f*dt*level/100)%(Math.PI*2)
      else angle=b.amount*rad*f
      node.quaternion.copy(q).multiply(new T.Quaternion().setFromAxisAngle(axis,angle))
      node.position.copy(p).add(pivot.clone().applyQuaternion(q)).sub(pivot.clone().applyQuaternion(node.quaternion))
    },
    dispose(){node.position.copy(p);node.quaternion.copy(q)}
  }
}

const glowing=o=>o.isMesh&&/led|glow/i.test(o.material?.name)&&o.material.emissive?.getHex()>0
/** Light strips built into furniture dim and switch with the room's cove lights. level(roomId) is a multiple of the saved setting. */
export function stripLights({itemHolders,level}) {
  const seen=new Map(),sets=new Map()
  return {
    update() {
      for(const [id,e] of itemHolders) {
        if(!e.model||seen.get(id)===e.model) continue
        seen.set(id,e.model)
        if(identify(e.item)==='lamp') continue
        e.model.traverse(o=>{
          if(!glowing(o)) return
          const key=e.roomId+':'+o.material.uuid
          if(!sets.has(key)) sets.set(key,{room:e.roomId,prev:o.material,own:o.material.clone(),full:o.material.emissiveIntensity,meshes:[]})
          const s=sets.get(key)
          s.meshes.push(o);o.material=s.own
        })
      }
      for(const s of sets.values()) s.own.emissiveIntensity=s.full*level(s.room)
    },
    dispose(){for(const s of sets.values()) {for(const o of s.meshes) o.material=s.prev;s.own.dispose()}sets.clear();seen.clear()}
  }
}

export function deviceBank({p,itemHolders,saved,act,texture}) {
  const records=new Map()
  for(const item of p.items||[]) {
    if(item.preview||!supported(item)) continue
    const entry=itemHolders.get(item.id)
    if(!entry) continue
    const type=identify(item),config=item.interaction||{},room=p.rooms.find(r=>r.id===item.room)
    const signature=JSON.stringify([type,item.asset,config])
    const cached=saved?.[item.id]
    const state=stateFor(item)
    if(cached?.signature===signature) {
      try {Object.assign(state,setState(item,state,cached.state))}catch{}
    }
    const record={entry,item,type,config,room,state,signature,holder:entry.holder,missing:[],dispose:[],updates:[],f:+state.open,enabled:+state.power}
    records.set(item.id,record)
  }
  function attach(r) {
    const {entry,item,holder,state,room,config,type,updates,dispose}=r
    const model=entry.model||entry.styled
    if(!model||model===r.model) return
    for(const fn of dispose.splice(0).reverse()) fn()
    updates.length=0;r.missing=[];r.model=model
    const setUse=(node,trigger)=>{
      const prev=node.userData.use
      node.userData.use=()=>act(room,'unit:'+item.id,trigger)
      dispose.push(()=>{if(prev) node.userData.use=prev;else delete node.userData.use})
    }
    setUse(holder,catalog[type].openable?'open':'power')
    if(type==='tv' && /影音投影墙/.test(item.name)) {
      const screens=[...records.values()].filter(v=>v.room===room && /影音投影墙/.test(v.item.name))
      if(screens.length===1) for(const unit of p.items) {
        const mount=itemHolders.get(unit.id)?.holder
        if(unit.room===room.id && /吊装投影机/.test(unit.name) && mount && !records.has(unit.id)) {
          setUse(mount,'power')
          const lens=new T.PointLight(0xdbeaff,0,1)
          lens.position.set(-unit.size[0]*.22,unit.size[1]*.23,unit.size[2]/2+.04)
          mount.add(lens)
          updates.push(()=>{lens.intensity=state.power?state.level*.005:0})
          dispose.push(()=>lens.removeFromParent())
        }
      }
    }
    const animated=model.userData.device
    if(animated?.update) {
      updates.push((dt,now)=>animated.update(state,r.f,dt,now))
      dispose.push(()=>{const s=stateFor(item);animated.update(s,+s.open,0,0)})
    }
    const nodes=new Map()
    model.traverse(o=>{if(Number.isInteger(o.userData.rcNode)) nodes.set(o.userData.rcNode,o)})
    const bindings=config.bindings??recommend([...nodes].map(([node,o])=>({node,name:o.name,mesh:o.isMesh})),type)
    r.bound=bindings
    const videoScreen=mesh=>{
      const backup=mesh.material
      const active=new T.MeshBasicMaterial({map:texture,toneMapped:false,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-8})
      const off=new T.MeshBasicMaterial({color:0x10171a})
      updates.push(()=>{active.map=r.video?.readyState>=2?r.film:texture;active.color.setScalar(state.level/80);mesh.material=state.power?active:off;mesh.layers[state.power?'enable':'disable'](effectLayer)})
      dispose.push(()=>{mesh.material=backup;mesh.layers.disable(effectLayer);active.dispose();off.dispose()})
    }
    if(animated?.screen&&!bindings.some(b=>b.action==='screen')) videoScreen(animated.screen)
    if(type==='tv'&&!animated?.screen&&!item.asset&&!bindings.some(b=>b.action==='screen')) {
      const [w,h,d]=item.size||[2,.48,.45]
      const face=item._model?.find(v=>v.material==='screen'||v.material==='linen')
      const mesh=face?box(model,0x111111,face.size[0],face.size[1],.008,face.center[0],face.center[1],face.center[2]+.008)
        :box(model,0x111111,w*.635,.79,.01,0,h+.65,-d*.25+.03)
      dispose.push(()=>{mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose()})
      videoScreen(mesh)
    }
    // Brightness as a multiple of the saved setting, which is the one a bake is made with.
    const was=stateFor(item),bright=()=>Math.min(2,r.enabled*state.level/Math.max(5,was.power?was.level:80))
    const switched=node=>{lamps.set(node,{room,on:bright});dispose.push(()=>lamps.delete(node))}
    if(type==='lamp'&&item.asset&&!bindings.some(b=>b.action==='light')) model.traverse(o=>{
      if(!glowing(o)) return
      const prev=o.material,own=o.material=prev.clone(),full=prev.emissiveIntensity
      updates.push(()=>{own.emissiveIntensity=full*bright()})
      switched(o)
      dispose.push(()=>{o.material=prev;own.dispose()})
    })
    for(const b of bindings) {
      const node=b.node===-1?model:nodes.get(b.node)
      if(!node) {r.missing.push(b.node);continue}
      if(b.action==='button'||!bindings.some(v=>v.node===b.node&&v.action==='button')) setUse(node,b.trigger)
      if(['rotate','slide','spin'].includes(b.action)) {
        const forget=b.action==='spin'?null:mover(node,{inside:holder,glow:()=>state.power?r.f*state.level/100:0})
        if(forget) dispose.push(forget)
        const motion=bindMotion(node,b)
        updates.push(dt=>motion.apply(b.trigger==='power'?r.enabled:r.f,dt,state.level))
        dispose.push(motion.dispose)
      } else if(b.action==='screen'||b.action==='light') {
        let count=0
        node.traverse(o=>{
          if(!o.isMesh) return
          count++
          if(b.action==='screen') return videoScreen(o)
          const prev=o.material,mats=[prev].flat().map(m=>m.clone())
          o.material=Array.isArray(prev)?mats:mats[0]
          updates.push(()=>{for(const m of mats) {
            if(m.emissive) {m.emissive.set(b.color||'#ffe3ab');m.emissiveIntensity=Math.abs(b.amount)*(b.trigger==='open'?r.f:r.enabled)*state.level/100}
          }})
          dispose.push(()=>{o.material=prev;mats.forEach(m=>m.dispose())})
        })
        if(!count) r.missing.push(b.node)
        if(b.action==='light'&&type==='lamp'&&b.trigger==='power') switched(node)
      }
    }
    if(type==='lamp'&&!item.asset) model.traverse(o=>{
      if(!o.isMesh||!o.material?.emissive||o.material.emissive.getHex()===0) return
      const original=o.material.emissiveIntensity
      updates.push(()=>{o.material.emissiveIntensity=state.power?state.level/60:0})
      dispose.push(()=>{o.material.emissiveIntensity=original})
    })
    if(type==='lamp'||type==='custom'&&!bindings.length) {
      const lamp=new T.PointLight('#ffe0ae',0,3)
      const glow=item._model?.find(v=>v.material==='glow')
      if(glow) lamp.position.set(...glow.center)
      else lamp.position.y=(item.size?.[1]||1)*.85
      model.add(lamp)
      updates.push(()=>{lamp.visible=state.power;lamp.intensity=state.level*.045})
      dispose.push(()=>lamp.removeFromParent())
    }
  }
  function release(r) {
    if(!r.video) return
    r.video.pause();URL.revokeObjectURL(r.video.src);r.film.dispose();r.video=null
  }
  function patch(r,values) {
    Object.assign(r.state,setState(r.item,r.state,values))
    for(const item of linkedDevices([...records.values()].map(v=>v.item),r.item,values)) {
      const hood=records.get(item.id)
      if(hood&&!hood.state.power) Object.assign(hood.state,setState(hood.item,hood.state,{power:true}))
    }
    if(r.video) {
      if(r.state.power) r.video.play().catch(()=>{})
      else r.video.pause()
    }
  }
  return {
    records,patch,
    scene(name){for(const r of records.values()) patch(r,sceneState(r.item,name))},
    reset(){for(const r of records.values()) patch(r,stateFor(r.item))},
    snapshot(){return Object.fromEntries([...records].map(([id,r])=>[id,{signature:r.signature,state:{...r.state}}]))},
    async play(r,file) {
      release(r)
      const v=r.video=document.createElement('video')
      v.loop=true;v.muted=true;v.playsInline=true
      r.film=new T.VideoTexture(v);r.film.colorSpace=T.SRGBColorSpace
      v.src=URL.createObjectURL(file)
      try {await v.play();Object.assign(r.state,setState(r.item,r.state,{power:true}))}catch(e){release(r);throw e}
    },
    update(dt,now) {
      let changed=false
      for(const r of records.values()) {
        if(r.model&&r.entry.model&&r.entry.model!==r.model) changed=true
        attach(r)
        r.f=T.MathUtils.damp(r.f,+r.state.open,8,dt)
        r.enabled=T.MathUtils.damp(r.enabled,+r.state.power,8,dt)
        for(const fn of r.updates) fn(dt,now)
      }
      return changed
    },
    dispose(){for(const r of records.values()){release(r);for(const fn of r.dispose.reverse()) fn()}}
  }
}
