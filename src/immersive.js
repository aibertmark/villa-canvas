import {narration,narrationClips,narrator} from './narration.js'
import {photoManifest,photoStudy,photoWalk,roomBalance} from './photo-walk.js'
import {walkLighting} from './lighting.js'
import {deviceBank,effectLayer,glows,lamps,mover,movers,stripLights} from './appliances.js'
import {catalog} from './interactions.js'
import * as T from 'three'
import {roomLevel,roomElevation,formatLevel,roomArea,roomBounds} from './geometry.js'
import {clamp,distance,navigation,routeTo,stairPath,liftStops,presets,mood,segmentGap,slidingDoor} from './walk.js'
import {devices} from './devices.js'

function soundscape() {
  let ctx,bed,gain
  function enable() {
    if(!window.AudioContext) return false
    if(!ctx) {
      ctx=new AudioContext()
      const buf=ctx.createBuffer(1,ctx.sampleRate*3,ctx.sampleRate)
      const a=buf.getChannelData(0)
      let s=0
      for(let i=0;i<a.length;i++) a[i]=s=.97*s+.03*(Math.random()*2-1)
      bed=ctx.createBufferSource()
      bed.buffer=buf;bed.loop=true
      gain=ctx.createGain();gain.gain.value=.09
      bed.connect(gain).connect(ctx.destination);bed.start()
    }
    ctx.resume()
    return true
  }
  function tone(hz=490,d=.14) {
    if(!ctx||ctx.state!=='running') return
    const osc=ctx.createOscillator(),amp=ctx.createGain(),t=ctx.currentTime
    osc.frequency.value=hz
    osc.frequency.exponentialRampToValueAtTime(hz*.44,t+d)
    amp.gain.setValueAtTime(.07,t)
    amp.gain.exponentialRampToValueAtTime(.0001,t+d)
    osc.connect(amp).connect(ctx.destination);osc.start();osc.stop(t+d)
  }
  return {enable,tone,mute:()=>ctx?.suspend(),air:on=>{if(gain) gain.gain.value=on?.21:.075},close:()=>ctx?.close()}
}

function radar(canvas,nav,l,q,yaw,rotating,stops) {
  const c=canvas.getContext('2d'),zones=nav.zones.filter(v=>v.level===l)
  c.clearRect(0,0,400,400)
  const scale=400/Math.max(8,...zones.flatMap(v=>v.ring.map(pt=>2.12*distance(pt,q))))
  c.save();c.translate(200,200)
  if(rotating) c.rotate(yaw)
  c.scale(scale,scale);c.translate(-q[0],-q[1])
  function path(points) {
    c.beginPath()
    points.forEach(([x,z])=>c.lineTo(x,z))
  }
  for(const z of zones) {
    path(z.ring);c.fillStyle=nav.inRoom(q,l)===z.r?'#61877e':'#364d4c';c.fill()
    for(const h of z.holes) {path(h);c.fillStyle='#0e1e20';c.fill()}
  }
  for(const v of nav.boxes) if(v.level===l&&(!v.sample||nav.showSamples)) {
    c.save();c.translate(...v.center);c.rotate(-v.yaw)
    c.fillStyle='#172e2f';c.fillRect(-v.width/2,-v.depth/2,v.width,v.depth);c.restore()
  }
  c.lineWidth=3/scale
  for(const w of nav.lines) if(w.level===l) {path([w.a,w.b]);c.strokeStyle='#e1ebe6';c.stroke()}
  for(const v of nav.doors) if(v.level===l&&!v.progress) {path([v.left,v.right]);c.strokeStyle='#ffc589';c.stroke()}
  for(const s of stops) if(s.level===l) {c.fillStyle='#e1b36a';c.fillRect(s.at[0]-.16,s.at[1]-.16,.32,.32)}
  c.restore();c.save();c.translate(200,200)
  if(!rotating) c.rotate(-yaw)
  const grad=c.createLinearGradient(0,-100,0,0)
  grad.addColorStop(0,'#85fbda00');grad.addColorStop(1,'#b0ffe0aa')
  c.fillStyle=grad;path([[0,0],[-72,-100],[72,-100]]);c.fill()
  c.fillStyle='#fff';path([[0,-16],[10,10],[0,6],[-10,10]]);c.fill()
  c.restore()
}

export function immerse({p,exterior,rooms,scene,renderer,canvas,id,sky,sun,lamp,kelvinToColor,itemHolders,toggleCabinet,animateCabinets,finish,initial}) {
  const nav=navigation(p),stops=liftStops(p),core=p._stair
  const key='rc.walk.2.'+JSON.stringify([p.title,initial.scheme,p.rooms.map(r=>[r.id,r.name,roomLevel(r)])])
  let saved={}
  try {saved=JSON.parse(localStorage.getItem(key))||{}}catch{}
  const version=JSON.stringify([p.experience,p.rooms.map(r=>[r.experience,r.openings?.map(o=>o.experience)]),p.walls?.map(w=>w.openings?.map(o=>o.experience)),p.items.map(i=>i.cabinetState)])
  const restore=saved.version===version||(!saved.version&&!p.experience&&!p.rooms.some(r=>r.experience))
  const settings=Object.create(null),doors=Object.assign(Object.create(null),restore?saved.doors:null)
  for(const v of nav.doors) if(v.o.experience) {
    doors[v.id]??=v.o.experience.open
    doors[v.id+'slide']??=v.o.experience.sliding
  }
  for(const item of p.items) if(item.cabinetState) doors['cab:'+item.id]??=item.cabinetState.open
  for(const r of p.rooms) settings[r.id]={...mood('回家'),k:initial.kelvin||3500,...r.experience,...(restore?saved.rooms?.[r.id]:{})}
  let night=(restore?saved.night:null)??p.experience?.night??initial.night,borrowedDay=false,show=(restore?saved.show:null)??p.experience?.show??true,rotate=p.experience?.rotate??true
  let room=p.rooms.find(r=>r.id===id)||p.rooms[0],pos,yaw=0,pitch=-.06
  let tour=null,trip=null,carAt=stops.find(s=>s.level===saved.car)||stops[0],sound=false,closed=false,xr
  const modal=document.createElement('dialog')
  modal.className=p.share?'rc-tour client':'rc-tour'
  modal.setAttribute('aria-label','沉浸体验')
  modal.innerHTML=`
    <div class="rt-screen"></div>
    <div class="rt-top"><button data-do="exit" aria-label="退出">← 退出</button><select aria-label="漫游房间"></select>
      <select aria-label="漫游画质" class="rt-quality"><option value="standard">普通</option><option value="balanced">写实 · 均衡</option><option value="high">写实 · 高</option></select>
      <button data-do="auto">自动导览</button><button data-do="sun" hidden>日照</button><button data-do="controls">空间控制</button></div>
    <button class="rt-map" title="切换朝向跟随或北向固定"><canvas width="400" height="400"></canvas><span></span></button>
    <div class="rt-dot"></div><div class="rt-note" role="status"></div>
    <div class="rt-pad"><i></i></div>
    <button class="rt-use" hidden></button>
    <div class="rt-bottom"><span>WASD 移动　拖动环视　E 互动</span><button data-do="lock">自由环视</button><button data-do="audio">音效</button><button data-do="full">全屏</button><button data-do="vr">VR</button></div>
    <section class="rt-controls" hidden><div class="rt-head"><strong>空间控制</strong><button data-do="controls">关闭</button></div>
    <div class="rt-moods"></div><div class="rt-range"></div><div class="rt-objects"></div>
    <label class="rt-file">电视 · 选择本地视频<input type="file" accept="video/*"></label>
    <div class="rt-units"></div><div class="rt-transit"></div><div class="rt-options"></div><small>状态自动保存在本浏览器。写回项目后可通过 MCP 读取。视频仅本次使用。</small></section>
    <div class="rt-caption"></div><div class="rt-fade"></div>`
  const $=s=>modal.querySelector(s),panel=$('.rt-controls'),pick=$('select'),hint=$('.rt-use')
  const abort=new AbortController()
  const on=(el,type,fn,cap=false)=>el.addEventListener(type,fn,{signal:abort.signal,capture:cap})
  const audio=soundscape()
  const voice=narrator({clips:p.share?null:narrationClips(),player:new Audio()})
  const camera=new T.PerspectiveCamera(70,1,.035,500),rig=new T.Group()
  rig.add(camera);scene.add(rig)
  // 客户提意见时，页面用它取得所在房间和视角。
  modal.where=()=>pos&&{room:room.id,name:room.name,view:[pos[0],pos[1],yaw,pitch].map(v=>+v.toFixed(2))}
  const parent=canvas.parentNode
  const keys=new Set(),pace=[0,0]
  let seen=null
  let stick=[0,0]
  // 刚走完楼梯时先松开方向，再走近才会接着上下楼。
  let climb=true
  let noticeUntil=0,near,prev=performance.now(),stepTravel=0,lastMap=0
  const message=text=>{ $('.rt-note').textContent=text;noticeUntil=performance.now()+3000 }
  function save() {
    try {
      localStorage.setItem(key,JSON.stringify({version,units:bank.snapshot(),rooms:settings,doors,night:night||borrowedDay,show,car:carAt?.level}))
    } catch {message('浏览器未允许保存，本次体验仍可继续')}
  }
  const setShow=()=>{nav.showSamples=show}
  const shaft=(a,b)=>!a?.shaft||a.shaft===b?.shaft
  const routes=s=>stops.filter(v=>v!==s&&shaft(s,v))
  const world=devices({scene,p,rooms,nav,stops,settings,doors,act,itemHolders})
  const bank=deviceBank({p,itemHolders,saved:saved.units,act,texture:world.texture})
  bank.update(0,0)
  const strips=stripLights({itemHolders,level:id=>Math.min(1.5,settings[id].cove/Math.max(8,p.rooms.find(r=>r.id===id).experience?.cove??mood('回家').cove))})
  // 照片级画面的灯光与日光分开烘焙，按各房间当前设置相对烘焙时的设置折算。
  const curtained=new Set(world.targets.filter(v=>v.key==='curtain').map(v=>v.r.id))
  const roomLight=id=>settings[id]&&roomBalance(settings[id],{...settings[id],...photo.bakedAt(id)},{kelvinToColor,curtained:curtained.has(id)})
  const shut=[]
  for(const {cabinet:c,holder} of itemHolders.values()) if(c) for(const pivot of c.groups.values()) {
    const z=pivot.position.z,turn=pivot.rotation.y
    if(c.progress) {if(pivot===c.groups.get('drawer')) pivot.position.z=0;pivot.rotation.y=0}
    shut.push(mover(pivot,{inside:holder}))
    pivot.position.z=z;pivot.rotation.y=turn
  }
  setShow()
  for(const [key,e] of itemHolders) if(e.cabinet&&!!e.cabinet.target!==!!doors['cab:'+key]) toggleCabinet(key)
  function spawn(r,near) {return nav.spawn(r,near)}
  const eye=r=>Math.min(1.58,r.height-.18)
  // 分享包里写明的到访位置：从院门内望向入户门。
  // 机位标了 entry 的，是这间房的默认进房视角。
  const arrival=r=>{
    if(r.id===p.share?.start&&p.share.view) return p.share.view
    const c=p.cameras?.find(c=>c.entry&&c.room===r.id)
    if(!c) return null
    const run=Math.hypot(c.target[0]-c.position[0],c.target[2]-c.position[2])
    return {at:[c.position[0],c.position[2]],look:[c.target[0],c.target[2]],pitch:clamp(Math.atan2(c.target[1]-roomElevation(r)-eye(r),run),-.6,.4)}
  }
  const entrance=r=>{
    if(arrival(r)) return arrival(r).at
    const b=roomBounds(r)
    const tv=p.items.find(i=>i.room===r.id&&/电视|tv/i.test(i.name))
    return tv?[b.x+b.width-tv.position[0],b.z+b.depth-tv.position[2]]:undefined
  }
  const requested=room
  pos=spawn(room,entrance(room))
  if(!pos) {
    room=p.rooms.find(r=>(pos=spawn(r)))
    if(!room) {strips.dispose();bank.dispose();world.dispose();rig.removeFromParent();throw Error('没有可用的安全落脚点，请检查房间与家具间距')}
  }
  for(const r of p.rooms) pick.add(new Option(formatLevel(roomLevel(r))+' · '+r.name,r.id))
  if(!p.share) for(const [key,label] of [['@south','南立面'],['@north','北立面']]) pick.add(new Option('观察 · '+label,key))
  document.body.append(modal)
  $('.rt-screen').append(canvas)
  modal.showModal()
  const level=()=>roomLevel(room)
  let base=roomElevation(room)
  const forward=(from,to)=>Math.atan2(from[0]-to[0],from[1]-to[1])
  function faceRoom() {
    if(arrival(room)) {yaw=forward(pos,arrival(room).look);pitch=arrival(room).pitch??-.02;return}
    const b=roomBounds(room),center=[b.x+b.width/2,b.z+b.depth/2]
    const tv=p.items.find(i=>i.room===room.id&&/电视|tv/i.test(i.name))
    yaw=forward(pos,tv?[b.x+tv.position[0],b.z+tv.position[2]]:center)
    pitch=-.11
  }
  function change(r) {
    if(world.video.src) {
      if(settings[r.id].tv) world.video.play().catch(()=>{})
      else world.video.pause()
    }
    room=r;pick.value=r.id;base=roomElevation(r)
    controls()
  }
  function go(r,at,quiet=false) {
    const to=spawn(r,at||entrance(r))
    if(!to) {if(!quiet) message('目标房间没有安全落脚点');pick.value=room.id;return false}
    pos=to;change(r);faceRoom()
    $('.rt-fade').animate([{opacity:1},{opacity:0}],{duration:430})
    return true
  }
  // A camera only, never a new walkable point. Keep the navigator at its last safe pose.
  let observation=null
  const backdrop=new T.Group()
  const horizon=new T.Mesh(new T.SphereGeometry(185,48,24),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,uniforms:{day:{value:1}},
    vertexShader:'varying vec3 v; void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec3 v;uniform float day;
      void main(){
        vec3 ray=normalize(v);
        float h=smoothstep(-.1,.85,ray.y);
        vec3 color=mix(vec3(.96,.88,.72),vec3(.12,.37,.72),sqrt(h));
        color+=vec3(1.,.81,.58)*pow(max(dot(ray,normalize(vec3(-.56,1.,.42))),0.),22.)*.62;
        gl_FragColor=vec4(mix(vec3(.012,.021,.048),color,day),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }))
  // Blend the edge of the exterior apron into the panorama. This mesh is
  // only a visual surround and is excluded from walking and picking.
  const paving=document.createElement('canvas')
  paving.width=paving.height=512
  const ctx=paving.getContext('2d')
  ctx.fillStyle='#807565'
  ctx.fillRect(0,0,512,512)
  for(let j=0;j<8;j++) for(let i=-1;i<4;i++){
    const shade=155+Math.round(7*Math.cos(i*17+j*57))
    ctx.fillStyle='rgb('+shade+','+(shade-9)+','+(shade-24)+')'
    ctx.fillRect(i*128+(j%2)*64+1,j*64+1,127,63)
  }
  const diffuse=new T.CanvasTexture(paving)
  diffuse.colorSpace=T.SRGBColorSpace
  diffuse.wrapS=diffuse.wrapT=T.RepeatWrapping
  diffuse.anisotropy=4
  const ground=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshStandardMaterial({map:diffuse,roughness:.86,transparent:true}))
  ground.material.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec2 edge=min(vUv,vec2(1.)-vUv);
      diffuseColor.a*=smoothstep(0.,.14,min(edge.x,edge.y));
      #include <opaque_fragment>
    `)
  }
  ground.material.defines={...ground.material.defines,USE_UV:''}
  ground.userData.noSSAO=true
  ground.rotation.x=-Math.PI/2
  ground.receiveShadow=true
  backdrop.add(horizon,ground)
  backdrop.visible=false
  scene.add(backdrop)
  function endView(){
    if(!observation) return
    const last=observation
    observation=null
    backdrop.visible=false
    yaw=last.yaw;pitch=last.pitch
    change(last.room)
    for(const el of modal.querySelectorAll('.rt-map,.rt-pad,[data-do="controls"],[data-do="vr"]')) el.hidden=false
    $('.rt-bottom span').textContent='WASD 移动　拖动环视　E 互动'
  }
  function observe(key,r){
    const outer=key.startsWith('@'),south=key==='@south'
    const visible=rooms.filter(v=>v.level>=1)
    if(!visible.length) visible.push(...rooms)
    const minX=Math.min(...visible.map(v=>v.bounds.x)),maxX=Math.max(...visible.map(v=>v.bounds.maxX))
    const minZ=Math.min(...visible.map(v=>v.bounds.z)),maxZ=Math.max(...visible.map(v=>v.bounds.maxZ))
    const top=Math.max(...visible.map(v=>v.elev+v.data.height))+1
    const cx=(minX+maxX)/2,edge=south?maxZ:minZ
    const dist=Math.max(5,top*.78,(maxX-minX)/camera.aspect)
    if(outer){
      r=visible.reduce((a,b)=>Math.abs(a.center.z-edge)<Math.abs(b.center.z-edge)?a:b).data
    }
    const b=roomBounds(r)
    const point=outer ? [cx,top*.46,edge+(south?dist:-dist)] :
      [b.x+b.width*.12,roomElevation(r)+Math.min(1.65,r.height*.7),b.z+b.depth*.84]
    backdrop.visible=outer
    ground.scale.set(maxX-minX+12,maxZ-minZ+14,1)
    diffuse.repeat.set(ground.scale.x/3.2,ground.scale.y/3.2)
    horizon.material.uniforms.day.value=night?0:1
    backdrop.position.set(cx,Math.min(...visible.map(v=>v.elev))-.06,(minZ+maxZ)/2)
    observation={room,yaw,pitch,point,outer}
    change(r)
    pick.value=key
    yaw=outer?(south?0:Math.PI):forward([point[0],point[2]],[b.x+b.width*.6,b.z+b.depth*.45])
    pitch=outer?-.04:-.25
    panel.hidden=true;near=null;hint.hidden=true
    for(const el of modal.querySelectorAll('.rt-map,.rt-pad,[data-do="controls"],[data-do="vr"]')) el.hidden=true
    $('.rt-bottom span').textContent='固定观察点　拖动环视　Esc 返回'
    message(outer?'外立面观察':'没有安全落脚点，已切换至观察视角')
  }
  function stopTour() {
    voice.stop()
    tour=null;$('.rt-caption').textContent='';$('[data-do=auto]').textContent='自动导览'
  }
  function narrate() {
    const lines=narration(room,tour.step=(tour.step??-1)+1),visit=tour
    $('.rt-caption').textContent=lines.join('')
    // 没有语音时按阅读速度停留，有语音时念完再走。
    const size=lines.join('').length,stay=visit.wait=Math.max(9,size*.4)
    // 静音或语音瞬间结束时，仍留出看清画面的时间。
    voice.say(lines,()=>{if(tour===visit) visit.wait=Math.min(visit.wait,Math.max(1.2,size*.18-(stay-visit.wait)))})
  }
  function guide(dt) {
    if(tour.wait>0) {yaw-=dt*.16;tour.wait-=dt;return}
    if(!tour.path) {
      const next=tour.rooms.shift()
      if(!next) {stopTour();message('导览结束');return}
      const path=roomLevel(next)===level()?routeTo(nav,pos,next):null
      // 造景天井等无法进入的房间在导览中直接跳过。
      if(!path) {if(go(next,null,true)) narrate();return}
      tour.path=path
    }
    const to=tour.path[0],d=distance(pos,to)
    if(d<.045) {
      tour.path.shift()
      if(!tour.path.length) {tour.path=null;narrate()}
      return
    }
    const a=forward(pos,to)-yaw
    yaw+=Math.atan2(Math.sin(a),Math.cos(a))*Math.min(1,dt*6)
    const delta=to.map((v,i)=>(v-pos[i])*Math.min(1,dt*1.05/d))
    const next=nav.move(pos,level(),...delta)
    if(distance(pos,next)<.00001) {stopTour();message('路径受阻，导览已暂停')}
    pos=next
  }

  function act(r,k,trigger) {
    if(trip) return
    stopTour()
    const t=settings[r.id]
    if(k.startsWith('unit:')) {
      const v=bank.records.get(k.slice(5))
      if(!v) return
      const key=trigger|| (catalog[v.type].openable?'open':'power')
      try {
        bank.patch(v,{[key]:!v.state[key]})
        const sound=v.config.sound||'auto'
        const tone={click:630,motor:120,water:330,chime:950,auto:key==='open'?180:510}
        if(sound!=='silent') audio.tone(tone[sound],key==='open'?.32:.17)
        message(v.item.name+' · '+(key==='open'?(v.state.open?'已打开':'已关闭'):(v.state.power?'已启动':'已停机')))
        save();controls()
      } catch(error) {message(error.message)}
      return
    }
    if(k==='lift') return callLift()
    if(k==='tv'&&world.video.src) {
      if(t.tv) world.video.pause()
      else world.video.play().catch(()=>message('视频播放失败'))
    }
    if(k.startsWith('opening:')) {
      const v=nav.doors.find(v=>v.id===k)
      if(!doors[k]&&v&&!v.sliding&&distance(pos,v.center)<.65) message('请留意门扇开启方向')
      if(doors[k]&&v&&segmentGap(pos,v.left,v.right)<.24) return message('请先走出门框再关门')
      doors[k]=!doors[k]
      audio.tone(165,.35)
    } else if(k.startsWith('cab:')) {
      if(toggleCabinet(k.slice(4))) doors[k]=!!itemHolders.get(k.slice(4)).cabinet.target
    } else {
      if(!t) return
      if(k==='power') {
        const val=t.down||t.main||t.cove?0:85
        t.down=t.main=t.cove=val
      } else if(['down','cove','main'].includes(k)) t[k]=t[k]?0:90
      else t[k]=!t[k]
      audio.tone(['bar','fridge'].includes(k)?180:640)
    }
    save();controls()
  }
  function btn(where,name,fn,pressed) {
    const b=document.createElement('button')
    b.textContent=name
    if(pressed!==undefined) b.setAttribute('aria-pressed',String(!!pressed))
    b.onclick=fn;where.append(b)
    return b
  }
  const options=$('.rt-options')
  function controls() {
    const t=settings[room.id],area=$('.rt-range'),items=$('.rt-objects'),transit=$('.rt-transit')
    area.replaceChildren();items.replaceChildren();transit.replaceChildren();options.replaceChildren()
    for(const [k,label] of [['main','吊灯'],['down','筒灯'],['cove','灯带'],['k','色温']]) {
      const row=document.createElement('label'),slider=document.createElement('input'),value=document.createElement('output')
      slider.type='range';slider.setAttribute('aria-label',label)
      slider.min=k==='k'?2000:0;slider.max=k==='k'?6500:100;slider.step=k==='k'?100:1
      slider.value=t[k]
      const read=()=>value.textContent=t[k]+(k==='k'?' K':'%')
      read()
      slider.oninput=()=>{t[k]=+slider.value;read()}
      slider.onchange=()=>{save();controls()}
      row.append(label,slider,value);area.append(row)
    }
    btn(items,night?'切换白天':'切换夜晚',()=>{night=!night;borrowedDay=false;save();controls()})
    btn(items,'灯光总开关',()=>act(room,'power'),t.main||t.down||t.cove)
    const available=k=>world.targets.some(v=>v.r===room&&v.key===k&&(show||!v.sample))
    for(const [k,label] of Object.entries({curtain:'布帘',sheer:'纱帘',window:'窗扇',tv:'电视',ac:'空调',bar:'迷你吧',fridge:'冰箱'})) {
      if(available(k)) btn(items,label,()=>act(room,k),t[k])
    }
    for(const v of nav.doors) if(v.level===level()&&(v.r===room||room.openings?.some(o=>o.id===v.o.id)||segmentGap(pos,v.left,v.right)<1.6)) {
      btn(items,(v.sliding?'推拉门':'平开门')+' '+v.o.id,()=>act(room,v.id),doors[v.id])
      btn(items,'改为'+(v.sliding?'平开':'推拉'),()=>{
        v.sliding=!v.sliding;doors[v.id+'slide']=v.sliding;v.pose(v.progress);save();controls()
      })
    }
    for(const [id,e] of itemHolders) if(e.cabinet&&e.roomId===room.id) btn(items,e.item.name,()=>act(room,'cab:'+id),e.cabinet.target)
    $('.rt-file').hidden=!available('tv')
    for(const f of core?.flights||[]) if(f.from===level()||f.to===level()) {
      const up=f.from===level()
      btn(transit,(up?'步行上楼 · ':'步行下楼 · ')+formatLevel(up?f.to:f.from),()=>stairs(f,up))
    }
    const units=$('.rt-units')
    units.replaceChildren()
    for(const v of bank.records.values()) {
      if(v.room!==room) continue
      const row=document.createElement('article')
      row.dataset.device=v.item.id
      const title=document.createElement('strong')
      title.textContent=v.item.name+' · '+v.item.id
      row.append(title)
      // 只有门和抽屉的柜子没有电源和强度。
      const still=v.type==='custom'&&v.bound?.length&&!v.bound.some(b=>b.trigger==='power'||b.action==='spin')
      for(const key of still?['open']:['power','open']) {
        if(key==='open'&&!catalog[v.type].openable&&!v.bound?.some(b=>b.trigger==='open')) continue
        btn(row,key==='power'?'电源':'开合',()=>act(room,'unit:'+v.item.id,key),v.state[key])
      }
      const range=document.createElement('input'),output=document.createElement('output')
      range.type='range';range.min=0;range.max=100;range.value=v.state.level
      range.setAttribute('aria-label',v.item.name+' 强度')
      output.textContent=range.value+'%'
      range.oninput=()=>{v.state.level=+range.value;output.textContent=range.value+'%'}
      range.onchange=save
      if(!still) row.append(range,output)
      if(v.type==='tv'&&(!v.item.asset||v.bound?.some(b=>b.action==='screen'))) {
        const label=document.createElement('label'),input=document.createElement('input')
        input.type='file';input.accept='video/*'
        input.onchange=async()=>{
          if(!input.files[0]) return
          try {await bank.play(v,input.files[0]);save();controls()}
          catch {message('视频无法播放，请更换格式')}
        }
        label.append('本机视频',input);row.append(label)
      }
      if(v.item.asset&&(!v.bound?.length||v.missing.length||v.type==='tv'&&!v.bound.some(b=>b.action==='screen'))) {
        const note=document.createElement('small')
        note.textContent=v.entry.model?'部分动作没有可用节点，请在家具面板绑定。':'等待模型载入'
        row.append(note)
      }
      units.append(row)
    }
    if(initial.commit) btn(options,'写回项目与 MCP',async()=>{
      if(trip||!confirm('将设备和环境状态随当前项目的全部修改一起保存？')) return
      const ok=await initial.commit({units:bank.snapshot(),settings,doors,nav,night:night||borrowedDay,show,rotate})
      message(ok?'已写入本机项目':'未写入，请检查项目保存提示')
    })
    const s=stopHere()
    if(s&&routes(s).length) {
      btn(transit,s.open?'关闭电梯门':'呼叫电梯',callLift)
      if(s.open) for(const to of routes(s)) btn(transit,'乘梯至 '+formatLevel(to.level),()=>ride(s,to))
    }
    if(!p.share) btn(options,'体验样件',()=>{
      show=!show;setShow()
      if(!nav.clear(pos,level())) pos=spawn(room)||pos
      save();controls()
    },show)
    btn(options,'恢复初始',()=>{
      bank.reset()
      for(const r of p.rooms) Object.assign(settings[r.id],mood('回家'),{k:initial.kelvin||3500})
      for(const v of nav.doors) {v.sliding=slidingDoor(v.o);v.pose(0)}
      for(const k of Object.keys(doors)) delete doors[k]
      for(const [id,e] of itemHolders) if(e.cabinet?.target) toggleCabinet(id)
      night=initial.night;borrowedDay=false;show=true;setShow();save();controls()
    })
  }
  for(const name of Object.keys(presets)) btn($('.rt-moods'),name,()=>{
    if(trip) return
    bank.scene(name)
    night=['睡眠','观影','回家'].includes(name);borrowedDay=false
    for(const r of p.rooms) Object.assign(settings[r.id],mood(name))
    if(name==='离家') for(const v of nav.doors) if(v.level!==level()||segmentGap(pos,v.left,v.right)>.24) doors[v.id]=false
    if(world.video.src) {
      if(settings[room.id].tv) world.video.play().catch(()=>{})
      else world.video.pause()
    }
    message('全屋 · '+name);save();controls()
  })
  function stopHere() {return stops.find(s=>s.level===level()&&s.room===room.id)||stops.find(s=>s.level===level())}
  function park(s) {if(s) world.car.position.set(s.center[0],s.elev,s.center[1])}
  park(carAt)
  function callLift() {
    const s=stopHere()
    if(!s||trip) return
    stopTour()
    if(s.open) {s.open=false;controls();return}
    for(const v of stops) v.open=false
    if(!shaft(s,carAt)) park(s)
    if(distance(pos,s.at)>1.2||room.id!==s.room) {
      if(!go(p.rooms.find(r=>r.id===s.room),s.exit)) return
    }
    yaw=forward(pos,s.at)
    const start=world.car.position.clone(),end=new T.Vector3(s.center[0],s.elev,s.center[1])
    const duration=.7+Math.abs(start.y-end.y)/2
    message('电梯到站中')
    trip={duration,step:f=>world.car.position.lerpVectors(start,end,f),end:()=>{
      carAt=s;s.open=true;save();audio.tone(940,.42);controls();panel.hidden=false;message('电梯已到，请选择楼层')
      $('.rt-transit').scrollIntoView({block:'nearest'})
    }}
  }
  function ride(s,to) {
    if(trip||!s.open) return
    const dest=p.rooms.find(r=>r.id===to.room),exit=spawn(dest,to.exit)
    if(!exit) return message('目标层没有可用落脚点')
    stopTour();panel.hidden=true
    const start=pos,dy=to.elev-s.elev,duration=3.6+Math.abs(dy)/1.5
    const mix=(a,b,t)=>a.map((x,i)=>x+(b[i]-x)*t)
    trip={duration,step:f=>{
      const t=f*duration
      if(t<1) {
        pos=mix(start,s.center,t)
        yaw=forward(s.center,s.exit)+Math.PI*(1-t)
      } else {
        s.open=false
        const a=clamp((t-1.65)/(duration-3.3),0,1)
        const h=a*a*(3-2*a)
        trip.inCar=a>0&&a<1
        base=s.elev+dy*h
        pos=mix(s.center,to.center,h)
        world.car.position.set(pos[0],base,pos[1])
        if(t>duration-1.65) {
          to.open=true
          pos=mix(to.center,exit,clamp(t-duration+1,0,1))
          yaw=forward(to.center,to.exit)
        }
      }
      $('.rt-caption').textContent='电梯 · '+formatLevel(s.level)+' → '+formatLevel(to.level)
    },end:()=>{
      pos=exit;carAt=to;change(dest);park(to);audio.tone(950,.32);save();message('已到 '+formatLevel(to.level))
    }}
  }
  function stairs(f,up) {
    if(trip) return
    stopTour()
    const path=stairPath(core,f,up)
    const start=core.floors.find(v=>v.level===level()),end=core.floors.find(v=>v.level===(up?f.to:f.from))
    const dest=p.rooms.find(r=>r.id===end.room),exit=spawn(dest,path.at(-1))
    if(!exit) return message('请检查楼梯出口空间')
    if(!go(p.rooms.find(r=>r.id===start.room),path[0])) return
    panel.hidden=true
    path[0]=[...pos,base];path[path.length-1]=[...exit,end.elev]
    let previous=-1
    trip={duration:(path.length-1)*.43,step:f=>{
      const t=f*(path.length-1),i=Math.min(path.length-2,Math.floor(t)),a=path[i],b=path[i+1],u=t-i
      pos=[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u]
      base=a[2]+(b[2]-a[2])*u*u*(3-2*u)
      const next=path[i+2]||b
      yaw=forward(a,b)+Math.atan2(Math.sin(forward(b,next)-forward(a,b)),Math.cos(forward(b,next)-forward(a,b)))*u
      pitch=up?-.12:-.5
      if(i!==previous) {audio.tone(104);previous=i}
      $('.rt-caption').textContent=(up?'上楼':'下楼')+' · '+(i+1)+' / '+(path.length-1)
    },end:()=>{pos=exit;change(dest);pitch=-.1;message('已到 '+formatLevel(level()))}}
  }
  function transit(dt) {
    const a=trip
    a.time=(a.time||0)+dt
    const f=Math.min(1,a.time/a.duration)
    a.step(f)
    if(f>=1) {trip=null;$('.rt-caption').textContent='';a.end()}
  }
  function nearby() {
    let best=1.65,hit
    const add=(q,label,fn)=>{
      const d=distance(q,pos)
      if(d<best) {best=d;hit={label,fn}}
    }
    for(const v of nav.doors) if(v.level===level()) add(v.center,doors[v.id]?'关门':'开门',()=>act(v.r,v.id))
    for(const v of world.targets) {
      if(room!==v.r||v.key.startsWith('opening:')||v.key==='lift') continue
      let visible=true
      for(let o=v.obj;o;o=o.parent) if(!o.visible) visible=false
      if(!visible) continue
      const at=v.obj.getWorldPosition(new T.Vector3())
      add([at.x,at.z],v.label,v.action)
    }
    for(const v of bank.records.values()) if(v.room===room) {
      const q=v.holder.getWorldPosition(new T.Vector3())
      add([q.x,q.z],v.item.name,()=>act(room,'unit:'+v.item.id))
    }
    for(const [id,e] of itemHolders) if(e.roomId===room.id&&e.cabinet) {
      const v=e.holder.getWorldPosition(new T.Vector3())
      add([v.x,v.z],e.item.name,()=>act(room,'cab:'+id))
    }
    const s=stopHere()
    if(s&&routes(s).length) add(s.at,s.open?'选择楼层':'呼叫电梯',()=>{
      if(!s.open) callLift()
      else {panel.hidden=false;$('.rt-transit').scrollIntoView({block:'nearest'})}
    })
    for(const f of core?.flights||[]) if(f.from===level()||f.to===level()) {
      const up=f.from===level()
      add(stairPath(core,f,up)[0],up?'步行上楼':'步行下楼',()=>stairs(f,up))
    }
    near=hit;hint.hidden=!hit||!panel.hidden||!!trip||!!tour
    if(hit) hint.textContent=(touch()?'':'E　')+hit.label
  }
  const ray=new T.Raycaster()
  function use(x,y) {
    if(observation) return
    ray.setFromCamera({x,y},camera)
    const hits=ray.intersectObjects(scene.children,true)
    for(const h of hits) {
      const chain=[]
      for(let v=h.object;v;v=v.parent) chain.push(v)
      if(chain.some(v=>!v.visible)) continue
      const fixture=h.object.userData.fixture
      if(fixture) return act(p.rooms.find(r=>r.id===fixture.room),fixture.kind)
      const obj=chain.find(v=>typeof v.userData.use==='function')||chain.find(v=>v.userData.rcItemId)
      if(obj?.userData.use) return obj.userData.use()
      if(obj?.userData.rcItemId&&itemHolders.get(obj.userData.rcItemId)?.cabinet) return act(room,'cab:'+obj.userData.rcItemId)
      if(h.object.isMesh&&!h.object.material.transparent) break
    }
  }
  function look(dx,dy) {
    if(trip) return
    yaw-=dx;pitch=clamp(pitch-dy,-1.32,1.32)
  }
  const surface=$('.rt-screen')
  // 手指在左下区域按下，移动圈就到手指处。其余地方拖动画面为环视。
  const pad=$('.rt-pad'),reach=46
  let hold=null
  const touch=()=>pad.getBoundingClientRect().width>0
  function onPad(e) {
    const b=pad.getBoundingClientRect()
    if(!b.width) return false
    if(e.clientX>b.left-12&&e.clientX<b.right+12&&e.clientY>b.top-12&&e.clientY<b.bottom+12) return true
    return e.pointerType!=='mouse'&&e.clientX<innerWidth*.46&&e.clientY>innerHeight*.45
  }
  function steer(e) {
    const h=hold
    let x=e.clientX-h.at[0],y=e.clientY-h.at[1],d=Math.hypot(x,y)
    h.far=Math.max(h.far,d)
    // 手指拖得很远时圈跟着走，回推立即反向。
    if(d>reach*1.5) {
      const over=1-reach*1.5/d
      h.at=[h.at[0]+x*over,h.at[1]+y*over]
      x-=x*over;y-=y*over;d=reach*1.5
    }
    const k=1/Math.max(reach,d)
    stick=d<5?[0,0]:[x*k,y*k]
    pad.style.translate=(h.at[0]-h.rest[0])+'px '+(h.at[1]-h.rest[1])+'px'
    pad.firstChild.style.transform='translate('+x*k*32+'px,'+y*k*32+'px)'
  }
  function release() {
    hold=null;stick=[0,0]
    pad.classList.remove('on')
    pad.style.translate=pad.firstChild.style.transform=''
  }
  // 触屏滑动时画面跟着手指走，松手后顺势再转一点。鼠标拖动仍是朝拖动的方向看。
  let drag,spin=null
  on(surface,'pointerdown',e=>{
    e.stopPropagation()
    if(document.pointerLockElement) return
    surface.setPointerCapture(e.pointerId)
    if(!hold&&onPad(e)) {
      const b=pad.getBoundingClientRect()
      hold={id:e.pointerId,at:[e.clientX,e.clientY],rest:[b.left+b.width/2,b.top+b.height/2],far:0,time:performance.now()}
      pad.classList.add('on')
      steer(e)
    } else if(!drag) {drag={id:e.pointerId,x:e.clientX,y:e.clientY,far:0,time:e.timeStamp,v:[0,0]};spin=null}
  },true)
  on(surface,'pointermove',e=>{
    e.stopPropagation()
    if(document.pointerLockElement) return
    if(hold?.id===e.pointerId) return steer(e)
    if(drag?.id!==e.pointerId) return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y,k=e.pointerType==='mouse'?.004:-.0055
    const gap=Math.max(.004,(e.timeStamp-drag.time)/1000)
    Object.assign(drag,{x:e.clientX,y:e.clientY,far:drag.far+Math.abs(dx)+Math.abs(dy),time:e.timeStamp,
      v:[dx,dy].map((d,i)=>drag.v[i]*.6+clamp(d*k/gap,-3,3)*.4)})
    look(dx*k,dy*k)
  },true)
  function lift(e,tap) {
    const h=hold?.id===e.pointerId&&hold
    const still=h?h.far<9&&performance.now()-h.time<350:drag?.id===e.pointerId&&drag.far<7
    if(h) release()
    else if(drag?.id===e.pointerId) {
      if(tap&&!still&&e.pointerType!=='mouse'&&e.timeStamp-drag.time<60) spin=drag.v
      drag=null
    }
    if(tap&&still) use(e.clientX/innerWidth*2-1,1-e.clientY/innerHeight*2)
  }
  on(surface,'pointerup',e=>{
    e.stopPropagation()
    if(document.pointerLockElement) use(0,0)
    else lift(e,true)
  },true)
  on(surface,'lostpointercapture',e=>lift(e,false),true)
  on(surface,'pointercancel',e=>lift(e,false),true)
  on(surface,'click',e=>e.stopPropagation(),true)
  on(surface,'wheel',e=>{e.preventDefault();e.stopPropagation()},true)
  on(document,'mousemove',e=>{if(document.pointerLockElement===surface) look(e.movementX*.002,e.movementY*.002)})
  on(window,'keydown',e=>{
    e.stopImmediatePropagation()
    if(e.key==='Escape') {
      e.preventDefault()
      if(document.pointerLockElement) document.exitPointerLock()
      else if(!panel.hidden) panel.hidden=true
      else if(observation) endView()
      else close()
      return
    }
    if(['INPUT','SELECT'].includes(e.target.tagName)) return
    if(observation) return
    if(e.code==='KeyE'&&!e.repeat&&!trip&&!tour) near?.fn()
    if(e.code==='KeyM'&&!e.repeat) panel.hidden=!panel.hidden
    keys.add(e.code)
  },true)
  on(window,'keyup',e=>keys.delete(e.code),true)
  on(window,'blur',()=>{keys.clear();release()})
  on(modal,'cancel',e=>{e.preventDefault();close()})
  hint.onclick=()=>near?.fn()
  $('.rt-map').onclick=()=>{rotate=!rotate}
  pick.onchange=()=>{
    if(trip) {pick.value=room.id;return}
    const key=pick.value
    stopTour();endView()
    const dest=p.rooms.find(r=>r.id===key)
    if(!dest || !go(dest,null,true)){
      if(xr) {pick.value=room.id;return}
      observe(key,dest)
    }
  }
  $('.rt-file input').onchange=async e=>{
    const file=e.target.files[0]
    if(!file) return
    try {await world.play(file);settings[room.id].tv=true;save();controls()}
    catch {message('视频无法播放，请选择浏览器支持的本地视频')}
  }
  const actions={
    exit:close,controls:()=>{panel.hidden=!panel.hidden},
    sun:()=>{
      initial.sunlight.toggle()
    },
    auto:()=>{
      if(trip) return
      endView()
      if(tour) return stopTour()
      panel.hidden=true
      tour={rooms:p.rooms.filter(r=>r!==room).sort((a,b)=>Number(roomLevel(b)===level())-Number(roomLevel(a)===level()))}
      $('[data-do=auto]').textContent='停止导览';narrate()
    },
    lock:async()=>{await surface.requestPointerLock()},
    full:async()=>{if(document.fullscreenElement) await document.exitFullscreen();else await document.documentElement.requestFullscreen()},
    audio:()=>{
      sound=!sound
      if(sound) sound=audio.enable()
      else audio.mute()
      $('[data-do=audio]').setAttribute('aria-pressed',String(sound))
      if(sound) audio.tone()
    },
    vr:async()=>{
      if(!navigator.xr||!await navigator.xr.isSessionSupported('immersive-vr')) return message('需要支持 WebXR 的浏览器与 VR 头显')
      if(xr) return xr.end()
      const session=await navigator.xr.requestSession('immersive-vr',{optionalFeatures:['local-floor']})
      if(closed) return session.end()
      xr=session
      renderer.xr.enabled=true
      renderer.xr.setReferenceSpaceType('local')
      on(session,'select',()=>{
        if(trip) return
        const s=stopHere()
        if(s?.open&&distance(pos,s.at)<1.8&&routes(s).length) {
          const next=routes(s).find(v=>v.level>level())||routes(s)[0]
          return ride(s,next)
        }
        near?.fn()
      })
      on(session,'end',()=>{xr=null;renderer.xr.enabled=false;resize()})
      await renderer.xr.setSession(session)
    }
  }
  for(const b of modal.querySelectorAll('[data-do]')) b.onclick=async()=>{
    try {await actions[b.dataset.do]()}catch {message('当前设备或浏览器不支持此操作，或授权已取消')}
  }
  function resize() {
    if(xr) return
    camera.aspect=innerWidth/innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth,innerHeight,false)
  }
  on(window,'resize',resize)
  function walk(dt) {
    let turn=0,[dx,dz]=stick,direction=yaw
    if(xr) {
      for(const hand of xr.inputSources) {
        const axes=hand.gamepad?.axes
        if(!axes?.length) continue
        const [u,v]=axes.slice(-2).map(a=>Math.abs(a)<.17?0:a)
        if(hand.handedness==='left') {dx+=u;dz+=v}
        else turn+=u
      }
      const gaze=renderer.xr.getCamera().getWorldDirection(new T.Vector3())
      direction=Math.atan2(-gaze.x,-gaze.z)
    }
    const down=s=>Number(keys.has(s))
    look((turn+down('ArrowRight')-down('ArrowLeft'))*dt*1.9,(down('ArrowDown')-down('ArrowUp'))*dt*1.45)
    dx+=down('KeyD')-down('KeyA')
    dz+=down('KeyS')-down('KeyW')
    const push=Math.hypot(dx,dz),c=Math.cos(direction),s=Math.sin(direction)
    // 移动圈推到底走得快一些，起步和停下都有过渡。
    const rate=1.52*(1+.5*clamp((Math.hypot(...stick)-.9)/.1,0,1))/Math.max(1,push),ease=Math.min(1,dt*12)
    pace[0]+=((dx*c+dz*s)*rate-pace[0])*ease
    pace[1]+=((dz*c-dx*s)*rate-pace[1])*ease
    if(!push) {
      climb=true
      if(Math.hypot(...pace)<.05) {pace.fill(0);return}
    } else {
      stopTour()
      const way=[(dx*c+dz*s)/push,(dz*c-dx*s)/push]
      if(climb&&push>.5&&takeStairs(way)) return
      const v=nav.doorAhead(pos,level(),way)
      if(v&&!doors[v.id]) {doors[v.id]=true;audio.tone(165,.35);controls()}
    }
    for(const v of nav.doors) v.giveWay=!!doors[v.id]
    const next=nav.stroll(pos,level(),pace[0]*dt,pace[1]*dt)
    stepTravel+=distance(pos,next)
    if(stepTravel>.66) {audio.tone(115,.13);stepTravel=0}
    pos=next
  }
  /** 朝楼梯起步方向走到楼梯口时直接上下楼。 */
  function takeStairs(way) {
    for(const f of core?.flights||[]) if(f.from===level()||f.to===level()) {
      const up=f.from===level(),[a,b]=stairPath(core,f,up),d=distance(a,b)
      if(distance(pos,a)>.6||((b[0]-a[0])*way[0]+(b[1]-a[1])*way[1])/d<.7) continue
      const end=core.floors.find(v=>v.level===(up?f.to:f.from))
      if(!p.rooms.some(r=>r.id===end?.room)) continue
      stairs(f,up)
      if(trip) {pace.fill(0);climb=false;return true}
    }
    return false
  }
  function frame(now) {
    if(closed) return
    const dt=clamp((now-prev)/1000,0,.09)
    prev=now
    if(spin) {
      look(spin[0]*dt,spin[1]*dt)
      spin=spin.map(v=>v*Math.exp(-dt/.07))
      if(Math.hypot(...spin)<.02) spin=null
    }
    if(trip) transit(dt)
    else if(!observation) {
      walk(dt)
      if(tour) guide(dt)
      const next=nav.inRoom(pos,level())
      if(next&&next!==room) change(next)
      // 走在错层踏步上时脚下标高连续变化。
      base=nav.floor(pos,level())??base
    }
    // 视线稍慢半拍跟上脚步，绕家具和上台阶时画面不顿挫。换房、乘梯和上楼时直接到位。
    const height=base+eye(room)
    if(xr||trip||observation||!seen||distance(seen,pos)>.6||Math.abs(seen[2]-height)>.7) seen=[...pos,height]
    else seen=[...pos,height].map((v,i)=>v+(seen[i]-v)*Math.exp(-dt/(i<2?.07:.12)))
    rig.position.set(seen[0],seen[2],seen[1])
    if(observation) rig.position.fromArray(observation.point)
    rig.rotation.y=yaw
    if(!xr) {camera.position.set(0,0,0);camera.rotation.set(pitch,0,0)}
    if(bank.update(dt,now)) controls()
    strips.update()
    world.update(dt,now,room,show,[...bank.records.values()].some(v=>v.type==='tv'&&v.state.power))
    const carClosed=!!trip?.inCar
    for(const v of rooms) v.root.visible=!carClosed
    world.enclose(carClosed)
    animateCabinets(now)
    const t=settings[room.id]
    const machines=[...bank.records.values()].filter(v=>v.room===room)
    audio.air((t.ac&&!machines.some(v=>v.type==='ac')&&show)||machines.some(v=>v.state.power&&v.config.sound!=='silent'&&['ac','fan','purifier','washer','dryer','dishwasher','water','coffee','shower','faucet','hob','hood'].includes(v.type)))
    const study=xr?null:initial.sunlight?.value()
    const dusk=study?study.day<.2:night
    const daylight=(study?study.day:night?0:1)*(observation?.outer?1:(t.curtain?1:.16)*(t.sheer?1:.68)*(t.window?1:.92))
    const col=kelvinToColor(t.k)
    sky.intensity=.24+(quality.value==='standard'?1.47:.94)*daylight
    sun.intensity=.13+1.94*daylight
    scene.environmentIntensity=.12+daylight*.32
    if(scene.background.isColor) scene.background.set(study?study.backdrop:night?0x1a2937:0xc6deeb)
    initial.followSun?.(study?.direction)
    if(!!study!==sunny) {
      sunny=!!study
      if(!study) sun.color.copy(plainSun)
      $('[data-do=sun]').setAttribute('aria-pressed',String(sunny))
      modal.classList.toggle('sunny',sunny)
    }
    if(study) {
      sky.intensity=.12+(quality.value==='standard'?1:.62)*daylight
      sun.color.set(study.sun)
      sun.intensity=4.2*study.direct
      scene.environmentIntensity=.05+.25*daylight
    }
    if(backdrop.visible) horizon.material.uniforms.day.value=study?study.day:night?0:1
    lamp.color.copy(col)
    const rm=rooms.find(v=>v.data===room)
    lamp.position.copy(rm.center)
    lamp.position.y=rm.elev+room.height*(room.ceiling?.5:1)-(room.ceiling?0:.35)
    lamp.intensity=t.main*.046
    for(const v of rooms) {
      v.lightRig(v===rm,col.getHex(),daylight,study?{...settings[v.data.id],beam:0}:settings[v.data.id])
    }
    horizon.visible=!p.render?.walkSky||night||!!study||quality.value==='standard'
    if(now-shadowTime>150) {shadowTime=now;renderer.shadowMap.needsUpdate=true}
    exterior?.set(study||night||xr||quality.value==='standard'?0:1,1)
    const wanted=photo&&quality.value==='photo'&&!observation?.outer&&!xr&&!trip
    const live=!wanted?'':photo.covers(room.id)?study?photo.follows(room.id)?'':'这里的照片级画面还不能跟随日照，先显示实时画面':night&&!photo.dims(room.id)?'这一区域还没有照片级夜景，先显示实时画面':'':'这里还没有照片级画面，先显示实时画面'
    if(live!==liveNote) {liveNote=live;if(live) message(live)}
    if(wanted&&!live&&photo.ready(room.id)) {
      photo.draw(camera,room.id,{scene,layer:effectLayer,movers,glows,lamps,...world.fittings(),light:{night,room:roomLight,sun:photoStudy(study)}})
      modal.dataset.photo='on'
    }
    else {
      // 客户版：这个房间还没到齐，由页面盖住并显示进度。
      if(p.share&&wanted&&!live&&modal.dataset.photo==='on') modal.dataset.photo='wait'
      lighting.draw(rm,daylight,dusk,xr,study)
    }
    if(now-lastMap>80) {
      lastMap=now
      radar($('.rt-map canvas'),nav,level(),pos,yaw,rotate,stops)
      $('.rt-map span').textContent=formatLevel(level())+' · '+(rotate?'朝向跟随':'北向固定')
      if(now>noticeUntil) $('.rt-note').textContent=''
      if(!observation) nearby()
    }
  }
  const quality=$('.rt-quality')
  quality.value=initial.quality||p.render?.walkQuality||'standard'
  const lighting=walkLighting({renderer,scene,camera,quality,settings:p.render||{},entries:initial.walkMaps||[],message})
  let photo,liveNote=''
  photoManifest().then(info=>{
    if(closed||!info?.sets?.some(s=>p.rooms.some(r=>r.id in s.rooms))) return
    quality.add(new Option('照片级','photo'))
    quality.value='photo'
    photo=photoWalk({renderer,info,failed(err){
      if(closed) return
      console.error(err)
      modal.dataset.photo='failed'
      message('这一区域的照片级画面载入失败，已使用实时画面')
    }})
    // The baked light is a sunset, so start in daylight without changing the saved setting.
    if(night) {night=false;borrowedDay=true;controls()}
    if(!p.share) message('正在载入照片级画面…')
    if(!p.share) fetch('/api/photo').then(r=>r.ok?r.json():null).then(state=>{
      const old=state?.zones?.filter(z=>z.state==='stale').map(z=>z.label)
      if(!closed&&old?.length) message(old.join('、')+'的设计已改动，照片级画面还是旧的，可在「照片级」里更新')
    }).catch(()=>{})
  })
  const wasFull=!!document.fullscreenElement
  const initialShadows=renderer.shadowMap.autoUpdate
  renderer.shadowMap.autoUpdate=false
  renderer.shadowMap.needsUpdate=true
  let shadowTime=0,sunny=false
  const plainSun=sun.color.clone()
  if(initial.sunlight) {
    initial.sunlight.mount(modal)
    $('[data-do=sun]').hidden=false
  }
  function close() {
    if(closed) return
    closed=true;save();stopTour()
    abort.abort()
    if(document.pointerLockElement===surface) document.exitPointerLock()
    if(!wasFull&&document.fullscreenElement) document.exitFullscreen().catch(()=>{})
    renderer.setAnimationLoop(null)
    lighting.dispose()
    photo?.dispose()
    initial.sunlight?.mount()
    sun.color.copy(plainSun)
    diffuse.dispose()
    backdrop.removeFromParent()
    for(const m of [ground,horizon]) {m.geometry.dispose();m.material.dispose()}
    renderer.shadowMap.autoUpdate=initialShadows;renderer.shadowMap.needsUpdate=true
    if(xr) xr.end().catch(()=>{})
    renderer.xr.enabled=false
    audio.close();for(const fn of shut) fn();strips.dispose();bank.dispose();world.dispose();rig.removeFromParent()
    parent.append(canvas);modal.close();modal.remove()
    finish()
  }
  change(room);faceRoom();resize()
  if(requested!==room && !xr) observe(requested.id,requested)
  if(touch()&&!observation) {message('左下圈行走，推到底走得快；在画面上滑动环视');noticeUntil+=5000}
  renderer.setAnimationLoop(frame)
  if(p.experience?.autoTour) actions.auto()
  return close
}
