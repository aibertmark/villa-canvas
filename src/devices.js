import {identify} from './interactions.js'
import {mover} from './appliances.js'
import * as T from 'three'
import {roomBounds,roomLevel,roomElevation,roomWalls,openingSill} from './geometry.js'
import {along,doorSegment,distance,clamp,slidingDoor} from './walk.js'

const group=(parent,[x,z],y=0,yaw=0)=>{
  const g=new T.Group()
  parent.add(g)
  g.position.set(x,y,z)
  g.rotation.y=yaw
  return g
}
function box(g,w,h,d,x,y,z,color) {
  const m=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color,roughness:.55}))
  m.position.set(x,y,z)
  m.castShadow=true
  g.add(m)
  return m
}
// 圆弧壳体：theta 从 +Z 起算、朝 +X 为正，与 three 圆柱一致。
function shell(g,r,h,y,from,len,color,thick=.025) {
  const mat=new T.MeshStandardMaterial({color,roughness:.4,metalness:.45,side:T.DoubleSide})
  const out=new T.Group()
  for(const k of [0,thick]) {
    const m=new T.Mesh(new T.CylinderGeometry(r+k,r+k,h,Math.max(6,Math.ceil(len/.08)),1,true,from,len),mat)
    m.position.y=y;m.castShadow=true;out.add(m)
  }
  g.add(out)
  return out
}
function drape(g,width,h,z,sheer) {
  const mat=new T.MeshStandardMaterial({color:sheer?0xfff7eb:0x948374,roughness:1,side:T.DoubleSide,transparent:sheer,opacity:sheer?.46:1})
  const folds=[-1,1].map(sign=>{
    const geo=new T.PlaneGeometry(width/2,h,96,1)
    const pos=geo.attributes.position
    for(let i=0;i<pos.count;i++) {
      const u=pos.getX(i)/(width/2)
      pos.setXYZ(i,(u-sign*.5)*width/2,pos.getY(i),.025*Math.sin(14*Math.PI*u))
    }
    geo.computeVertexNormals()
    const m=new T.Mesh(geo,mat)
    m.position.set(sign*width/2,h/2+.02,z)
    m.castShadow=!sheer
    g.add(m)
    return m
  })
  return f=>folds.forEach(m=>m.scale.x=1-.9*f)
}

export function devices({scene,p,rooms,nav,stops,settings,doors,act,itemHolders}) {
  const root=group(scene,[0,0]),targets=[],motions=[],forget=[],curtains=[],lights=[],samples=[],hidden=[]
  const video=document.createElement('video')
  video.loop=true
  video.muted=true
  video.playsInline=true
  const film=new T.VideoTexture(video)
  film.colorSpace=T.SRGBColorSpace
  const art=document.createElement('canvas')
  art.width=640;art.height=360
  const ctx=art.getContext('2d'),texture=new T.CanvasTexture(art)
  texture.colorSpace=T.SRGBColorSpace
  function target(obj,r,key,label) {
    const action=()=>act(r,key)
    obj.userData.use=action
    targets.push({obj,r,key,label,action})
  }
  function animate(check,apply) {
    let f=+!!check()
    apply(f)
    motions.push(dt=>{
      const next=clamp(f+(check()?1:-1)*dt*1.8,0,1)
      if(next!==f) {f=next;apply(f*f*(3-2*f))}
    })
  }
  // 场景里的静态门扇由下面可开合的门扇代替，退出时恢复。
  const walkable=new Set(nav.doors.map(v=>v.o.id))
  const flush=new Map()
  scene.traverse(m=>{if(m.isMesh&&walkable.has(m.userData.doorId)&&m.visible) {
    hidden.push(m);m.visible=false
    flush.set(m.userData.doorId,[...(flush.get(m.userData.doorId)||[]),m])
  }})
  // 实板电梯的静态门同样换成可开合的弧形门。
  scene.traverse(m=>{if(m.userData.liftDoor&&m.visible) {hidden.push(m);m.visible=false}})
  // 门 ID 只在房间内唯一，按位置认领本扇门的静态门扇。
  const flushLeaf=v=>{
    const at=new T.Vector3(),found=(flush.get(v.o.id)||[]).map(m=>{m.getWorldPosition(at);return {m,d:Math.hypot(at.x-v.center[0],at.z-v.center[1]),dy:Math.abs(at.y-roomElevation(v.r)-v.o.height/2)}})
    return found.filter(x=>x.d<.3&&x.dy<.5).sort((a,b)=>a.d-b.d)[0]?.m
  }
  for(const v of nav.doors) {
    v.sliding=doors[v.id+'slide']??slidingDoor(v.o)
    const y=roomElevation(v.r),g=group(root,v.left,y)
    const h=v.o.height-.06,w=v.o.width-.075
    // 门扇样式与三维视图一致：铁艺栅条、玻璃推拉或木门。
    if(v.o.leaf==='iron') {
      const iron=0x2f2924
      for(const x of [-w/2+.022,w/2-.022]) box(g,.045,h,.03,x,h/2+.01,0,iron)
      for(const yy of [.07,h/2,h-.04]) box(g,w-.09,.05,.03,0,yy+.01,0,iron)
      const n=Math.max(3,Math.round(w/.12))
      for(let i=1;i<n;i++) box(g,.018,h-.1,.02,-w/2+w*i/n,h/2+.01,0,iron)
    } else if(v.o.leaf==='hidden') {
      const still=flushLeaf(v),[a,b]=doorSegment(v,0)
      const at=still?.getWorldPosition(new T.Vector3())
      // 门扇偏到墙面一侧，沿用墙面材质与纹理位置。
      const dx=(b[0]-a[0])/v.o.width,dz=(b[1]-a[1])/v.o.width
      const off=at?(at.x-v.center[0])*-dz+(at.z-v.center[1])*dx:0
      const leaf=new T.Mesh(still?still.geometry.clone():new T.BoxGeometry(w,1,.04),still?still.material:new T.MeshStandardMaterial({color:0x6b4a33,roughness:.6}))
      leaf.scale.y=still?still.scale.y:h
      leaf.position.set(0,leaf.scale.y/2+.003,off)
      leaf.castShadow=leaf.receiveShadow=true
      g.add(leaf)
    } else if(slidingDoor(v.o)) {
      const pane=box(g,w,h,.012,0,h/2+.01,0,0xc0e1ed)
      pane.material.transparent=true;pane.material.opacity=.22;pane.castShadow=false
      for(const x of [-w/2+.015,w/2-.015]) box(g,.03,h,.03,x,h/2+.01,0,0x2f2924)
      for(const yy of [.015,h-.015]) box(g,w,.03,.03,0,yy+.01,0,0x2f2924)
    } else if(v.o.top==='arch') {
      // 拱形木门扇：竖条逼近半圆顶，开启时仍保持拱形。
      const n=16,r=w/2,spring=h-r
      for(let i=0;i<n;i++) {
        const x=-w/2+w*(i+.5)/n,top=spring+Math.sqrt(Math.max(0,r*r-x*x))
        box(g,w/n+.001,top,.043,x,top/2+.01,0,0x986b4b)
      }
      for(const sign of [-1,1]) box(g,.14,.035,.085,w*.34,1,sign*.055,0xc29a56)
    } else {
      box(g,w,h,.043,0,h/2+.01,0,0x986b4b)
      for(const sign of [-1,1]) {
        box(g,w*.82,h*.8,.008,0,h*.54,sign*.023,0x83593e)
        box(g,.14,.035,.085,w*.34,1,sign*.055,0xc29a56)
      }
    }
    target(g,v.r,v.id,'房门')
    const pose=f=>{
      v.progress=f
      const [a,b]=doorSegment(v,f)
      g.position.set((a[0]+b[0])/2,y,(a[1]+b[1])/2)
      g.rotation.y=-Math.atan2(b[1]-a[1],b[0]-a[0])
    }
    v.pose=pose
    // 照片级画面里的门扇在墙厚中间，厚度方向多找一些。
    pose(0);forget.push(mover(g,{grow:[.03,.03,.16]}))
    animate(()=>doors[v.id],pose)
  }
  for(const v of nav.openings) {
    if(v.o.kind!=='window') continue
    const r=p.rooms.find(q=>q.id===v.r.id)
    if(!r) continue
    const t=settings[r.id],o=v.o
    const g=group(root,along(v.w,o.offset+o.width/2,.14),roomElevation(r),Math.atan2(v.w.inward[0],v.w.inward[1]))
    const h=Math.min(r.height-.08,openingSill(o)+o.height+.15)
    const panel=group(g,[0,0])
    const pane=box(panel,o.width-.07,o.height-.08,.015,0,openingSill(o)+o.height/2,-.06,0xc0e1ed)
    pane.material.transparent=true;pane.material.opacity=o.glass==='frosted'?.88:.22
    if(o.glass==='frosted') pane.material.color.setHex(0xe9eef0)
    pane.castShadow=false
    box(panel,.034,o.height,.035,o.width/2-.04,openingSill(o)+o.height/2,-.05,0x433d37)
    target(panel,r,'window','窗扇')
    forget.push(mover(panel,{grow:[.02,.02,.2]}))
    animate(()=>t.window,f=>panel.position.x=-o.width*.77*f)
    const original=rooms.find(q=>q.data===r)?.meshes.filter(([m])=>m.userData.windowId===o.id)||[]
    for(const [m] of original) {hidden.push(m);m.visible=false}
    for(const key of ['sheer','curtain']) {
      const rail=group(g,[0,0])
      target(rail,r,key,key==='sheer'?'纱帘':'布帘')
      animate(()=>t[key],drape(rail,o.width+.14,h,key==='sheer'?.04:.12,key==='sheer'))
      curtains.push(...rail.children)
    }
  }
  for(const r of p.rooms) {
    if(['courtyard','terrace'].includes(r.kind)) continue
    const b=roomBounds(r),e=roomElevation(r),t=settings[r.id],level=roomLevel(r)
    const walls=roomWalls(r).filter(w=>!r.openWalls?.includes(w.index))
    const occupied=[]
    const anchor=(width,y,depth=.14)=>{
      for(const w of walls) for(let u=.28+width/2;u<w.length-width/2-.18;u+=.16) {
        if((r.openings||[]).some(o=>o.wall===w.index&&o.offset<u+width/2+.12&&o.offset+o.width>u-width/2-.12)) continue
        const q=along(w,u,.14+depth/2)
        if(occupied.some(([pt,d])=>distance(q,pt)<(d+width)/2+.1)) continue
        if(![-.4,0,.4].every(s=>nav.clear(along(w,u+s*width,.24+depth),level,false,.08))) continue
        occupied.push([q,width])
        return group(root,q,e+y,Math.atan2(w.inward[0],w.inward[1]))
      }
    }
    const sw=anchor(.12,1.15,.02)
    if(sw) {
      box(sw,.13,.17,.028,0,0,0,0xfaf7ef)
      const rocker=box(sw,.085,.12,.012,0,0,.02,0xddd2bd)
      target(sw,r,'power','墙壁开关')
      animate(()=>t.main||t.down||t.cove,f=>rocker.rotation.x=(f-.5)*.34)
    }
    const items=p.items.filter(it=>it.room===r.id)
    // Fully furnished GLB rooms should not acquire demo appliances or collision boxes.
    const fitted=!!p.share || items.length>0 && items.every(i=>!i.preview && i.asset)
    const placed=type=>items.some(i=>!i.preview&&identify(i)===type)
    const tv=items.find(i=>i.preview&&identify(i)==='tv')
    const screen=fitted||placed('tv')?null:tv?group(root,[b.x+tv.position[0],b.z+tv.position[2]],e+tv.position[1],tv.rotation?.[1]||0):anchor(1.32,1.42)
    if(screen) {
      const [w,h,d]=tv?.size||[2,0,.04]
      if(tv?.scale) screen.scale.set(...tv.scale)
      if(!tv) {box(screen,1.31,.76,.04,0,0,0,0x151515);samples.push(screen)}
      // 专用模型自带屏幕，直接贴合其位置与尺寸
      const face=tv?._model?.find(v=>v.material==='screen')
      const panel=face?box(screen,face.size[0],face.size[1],.008,face.center[0],face.center[1],face.center[2]+.008,0x0f151a)
        :box(screen,w*.635,tv ? .79:.71,.01,0,tv?h+.65:0,tv?-.25*d+.028:.03,0x0f151a)
      target(panel,r,'tv','电视')
      const off=panel.material,on=new T.MeshBasicMaterial({map:texture,toneMapped:false})
      motions.push(()=>{panel.material=t.tv?on:off;on.map=video.readyState>=2?film:texture})
      screen.userData.cleanup=()=>{off.dispose();on.dispose()}
    }
    const units=[]
    if(!fitted&&!placed('ac')) {
      const ac=anchor(.88,Math.min(r.height-.22,2.28))
      if(ac) {samples.push(ac);units.push(ac)}
    }
    for(const ac of units) {
      box(ac,.88,.27,.2,0,0,0,0xf9f7f0)
      const flap=box(ac,.78,.07,.05,0,-.08,.103,0xbdb9ae)
      const led=box(ac,.055,.014,.01,.31,.035,.105,0x222222)
      animate(()=>t.ac,f=>{flap.rotation.x=f*1.23;led.material.emissive.setHex(f>.4?0x41ae9c:0)})
      target(ac,r,'ac','空调')
    }
    for(const key of ['bar','fridge']) {
      // 整面水吧酒柜保留原造型，不替换为小型迷你吧
      if(key==='bar'&&items.some(i=>i._model&&/水吧|酒柜|吧台/.test(i.name))) continue
      const bar=key==='bar',w=bar?.66:.58,h=bar?.93:1.65,d=.43
      if(fitted||placed(key)) continue
      const units=[]
      {
        const g=anchor(w,0,d)
        if(!g) continue
        samples.push(g);units.push(g)
        nav.boxes.push({level,width:w,depth:d,center:[g.position.x,g.position.z],yaw:g.rotation.y,sample:true})
      }
      for(const g of units) {
        const color=bar?0x463630:0xb3b1a9
        box(g,w,h,.04,0,h/2,-d/2,color)
        for(const s of [-1,1]) box(g,.033,h,d,s*(w/2-.017),h/2,0,color)
        for(let j=0;j<=3;j++) {
          box(g,w,.027,d,0,.02+j*(h-.04)/3,0,color)
          if(j===3) continue
          for(let i=-1;i<=1;i++) {
            const y=.04+j*(h-.04)/3
            box(g,.09,.16,.09,i*.15,y+.08,.04,i?0x375a44:0xa8794c)
            box(g,.04,.065,.04,i*.15,y+.19,.04,0xb79969)
          }
        }
        const leaf=group(g,[-w/2,d/2])
        box(leaf,w,h,.04,w/2,h/2,0,color)
        box(leaf,.024,h*.34,.05,w-.06,h*.57,.04,0xcba35f)
        animate(()=>t[key],f=>leaf.rotation.y=-f*1.72)
        target(g,r,key,bar?'迷你吧':'冰箱')
      }
    }
    const center=r._lights.filter(l=>l.kind==='down')
    // 藏光房间见光不见灯，不添加吊灯
    if(!fitted&&center.length&&!r.ceiling) {
      const pos=[0,2].map(i=>center.reduce((s,l)=>s+l.at[i],0)/center.length)
      const g=group(root,[b.x+pos[0],b.z+pos[1]],e+r.height-.28)
      box(g,.018,.24,.018,0,.16,0,0x6d5744)
      const shade=box(g,.54,.09,.26,0,0,0,0xd1bda4)
      lights.push({r,shade})
      target(g,r,'main','吊灯')
    }
  }
  for(const t of targets) {
    for(let v=t.obj;v;v=v.parent) if(samples.includes(v)) t.sample=true
  }
  // 井道造型决定门与轿厢：圆柱井用贴壁弧形门和圆轿厢，方井按井道面宽配平开对开门。
  const shaft=p._stair?.style.elevator, round=!!p._stair&&shaft!=='none'&&shaft!=='square-glass'
  const square=!!p._stair&&shaft==='square-glass', R=p._stair?.rElev??.5
  const facing=stops[0]?Math.atan2(stops[0].at[0]-stops[0].center[0],stops[0].at[1]-stops[0].center[1]):0
  const car=group(root,[0,0],0,facing),landings=[]
  if(round) {
    const disc=(y,h,color)=>{const m=new T.Mesh(new T.CylinderGeometry(R-.03,R-.03,h,48),new T.MeshStandardMaterial({color,roughness:.55}));m.position.y=y;car.add(m);return m}
    disc(-.025,.05,0x645348);disc(2.1,.08,0xb3a286)
  } else {
    box(car,.95,.05,.95,0,-.025,0,0x645348)
    box(car,.95,.08,.95,0,2.1,0,0xb3a286)
  }
  for(const s of stops) {
    const yaw=Math.atan2(s.at[0]-s.center[0],s.at[1]-s.center[1])
    const cab=group(root,s.center,s.elev,yaw)
    if(!p._stair||shaft==='none') {
      box(cab,1.06,2.19,.045,0,1.09,-.5,0x514337)
      for(const sign of [-1,1]) box(cab,.04,2.19,1,sign*.52,1.09,0,0x766450)
      nav.boxes.push({level:s.level,center:s.center,width:1.04,depth:1,yaw})
    }
    const room=p.rooms.find(r=>r.id===s.room)
    if(round) {
      // 两扇弧形门贴着玻璃井外侧，各占门洞一半，开门时沿井壁绕圆心滑开。
      const half=Math.PI/4,landing={center:[s.center[0],s.elev,s.center[1]],radius:R,yaw,half,open:0,leaves:[]}
      landings.push(landing)
      for(const sign of [-1,1]) {
        const pivot=group(cab,[0,0])
        const leaf=shell(pivot,R+.012,2.08,1.04,sign>0?0:-half,half,shaft==='bronze-panel'?0x8c6244:0x9d8974)
        if(shaft==='bronze-panel') leaf.children[0].material.emissive.setHex(0x1c1008)
        forget.push(mover(pivot,{grow:[.03,.03,.03]}))
        landing.leaves.push(...leaf.children)
        animate(()=>s.open,f=>{landing.open=f;pivot.rotation.y=sign*f*(half+.04)})
        target(leaf.children[0],room,'lift','电梯')
        leaf.children[1].userData.use=leaf.children[0].userData.use
      }
      // 召唤按钮装在门洞一侧的井壁立柱上。
      const button=group(cab,[0,0],0,half+.14)
      box(button,.08,.16,.04,0,1.15,R+.05,0xd7c6ae)
    } else {
      const g=group(root,s.at,s.elev,yaw)
      const face=square?R*Math.SQRT1_2:.53, width=square?R*Math.SQRT2/2-.01:.47
      g.position.set(s.center[0]+Math.sin(yaw)*(face+.02),s.elev,s.center[1]+Math.cos(yaw)*(face+.02))
      for(const sign of [-1,1]) {
        const leaf=box(g,width,2.08,.035,sign*width/2,1.04,0,0x9d8974)
        animate(()=>s.open,f=>leaf.position.x=sign*(width/2+f*width*.98))
        target(leaf,room,'lift','电梯')
      }
      box(g,.10,.16,.07,width+.08,1.15,0,0xd7c6ae)
    }
  }
  car.visible=!!stops.length
  const interior=group(car,[0,0])
  if(round) {
    // 轿厢内壁留出门洞，带一圈扶手与竖向灯带。
    const wall=shell(interior,R-.06,2.1,1.05,Math.PI/4+.02,Math.PI*1.5-.04,0x79695a,.012)
    wall.children.forEach(m=>m.material.emissive.setHex(0x392c21))
    shell(interior,R-.1,.035,.87,Math.PI/4+.1,Math.PI*1.5-.2,0xceab78,.02)
    for(const a of [Math.PI*.75,Math.PI,Math.PI*1.25]) {
      const light=box(interior,.022,1.98,.01,Math.sin(a)*(R-.075),1.05,Math.cos(a)*(R-.075),0xffe5a9)
      light.rotation.y=a
      light.material.emissive.setHex(0xffdda2)
    }
  } else for(let j=0;j<4;j++) {
    const side=group(interior,[0,0],0,j*Math.PI/2)
    const wall=box(side,.96,2.1,.025,0,1.05,-.465,0x79695a)
    wall.material.emissive.setHex(0x392c21)
    box(side,.89,.035,.055,0,.87,-.425,0xceab78)
    const light=box(side,.022,1.98,.01,.39,1.05,-.447,0xffe5a9)
    light.material.emissive.setHex(0xffdda2)
  }
  const enclose=on=>{interior.visible=on}
  enclose(false)
  // 照片级画面里没有的部件：拉上的窗帘，以及开着门的电梯（门扇、轿厢和门洞）。
  function fittings() {
    const meshes=curtains.filter(m=>m.scale.x>.12),hole=landings.find(v=>v.open>0)
    if(hole) {meshes.push(...hole.leaves);car.traverse(m=>{if(m.isMesh) meshes.push(m)})}
    return {meshes,hole}
  }
  function update(dt,now,room,show,screenOn) {
    for(const m of samples) m.visible=show
    for(const apply of motions) apply(dt)
    if(screenOn||(settings[room.id].tv&&video.readyState<2)) {
      const g=ctx.createLinearGradient(0,0,0,360)
      g.addColorStop(0,'#224866');g.addColorStop(1,'#ffc994')
      ctx.fillStyle=g;ctx.fillRect(0,0,640,360)
      ctx.fillStyle='#fff2c7';ctx.beginPath();ctx.arc(430,158+Math.sin(now/4700)*38,46,0,Math.PI*2);ctx.fill()
      for(let i=0;i<4;i++) {
        ctx.fillStyle=['#859597','#527680','#375469','#123445'][i]
        ctx.beginPath();ctx.moveTo(0,360)
        for(let x=0;x<=640;x+=4) ctx.lineTo(x,190+i*35+28*Math.sin(x/91+i+now/5200)+8*Math.cos(x/33-i))
        ctx.lineTo(640,360);ctx.fill()
      }
      texture.needsUpdate=true
    }
    for(const {r,shade} of lights) shade.material.emissive.setHex(0xffdaaa).multiplyScalar(settings[r.id].main/50)
  }
  let url
  function play(file) {
    if(url) URL.revokeObjectURL(url)
    video.src=url=URL.createObjectURL(file)
    return video.play()
  }
  function dispose() {
    for(const fn of forget) fn()
    video.pause()
    if(url) URL.revokeObjectURL(url)
    root.removeFromParent()
    for(const m of hidden) m.visible=true
    root.traverse(o=>{o.userData.cleanup?.();o.geometry?.dispose();o.material?.dispose()})
    texture.dispose();film.dispose()
  }
  return {root,car,targets,fittings,update,play,video,dispose,enclose,texture}
}
