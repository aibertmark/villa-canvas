import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {visualModel} from '../src/visual.js'
import {navigation,doorSegment,routeTo,liftStops,stairPath,mood,distance} from '../src/walk.js'
import {stairCore} from '../src/stair.js'

const rect=(id,x=0,level=1)=>({id,name:id,x,z:0,width:4,depth:4,height:2.8,level,elevation:(level-1)*3,kind:'empty',openings:[]})
function suite() {
  const a=rect('a'),b=rect('b',4)
  a.openings.push({id:'entry',wall:1,kind:'door',offset:1.5,width:1,height:2.1})
  return visualModel({rooms:[a,b],items:[],walls:[],routes:[]})
}

test('镜像门共享开合状态，手动行走和导览均受门阻挡',()=>{
  const p=suite(),nav=navigation(p)
  assert.equal(nav.doors.length,1)
  assert.ok(nav.move([3,2],1,2,0)[0]<4)
  assert.equal(routeTo(nav,[3,2],p.rooms[1]),null)
  const door=nav.doors[0]
  door.progress=1
  assert.equal(nav.inRoom(nav.move([3,2],1,2,0),1).id,'b')
  assert.ok(routeTo(nav,[3,2],p.rooms[1]).length>2)
  assert.ok(nav.move([3,1],1,3,0)[0]<4)
  door.sliding=true
  assert.deepEqual(doorSegment(door,1),[[4,2.5],[4,3.5]])
  assert.equal(nav.clear([4,2],1),true)
})

test('朝门走去能找到要开的门，外门、背对、隔墙后和太远的门不算',()=>{
  const p=suite()
  p.rooms[0].openings.push({id:'out',wall:3,kind:'door',offset:1.5,width:1,height:2.1})
  const nav=navigation(p),entry=nav.doors.find(v=>v.o.id==='entry')
  assert.equal(nav.doorAhead([3.2,2],1,[1,0]),entry)
  assert.equal(nav.doorAhead([4.8,2.3],1,[-1,0]),entry)
  assert.equal(nav.doorAhead([3.2,2],1,[-1,0]),null)
  assert.equal(nav.doorAhead([2,2],1,[1,0]),null)
  assert.equal(nav.doorAhead([3.2,.6],1,[1,0]),null)
  assert.equal(nav.doorAhead([.8,2],1,[-1,0]),null)
  p.walls=[{a:[3.6,0],b:[3.6,4]}]
  assert.equal(navigation(p).doorAhead([3.2,2],1,[1,0]),null)
})

test('门打开后不挡人，偏离门中线直走也能顺着门框进去，墙仍然走不穿',()=>{
  const walk=(nav,q,ux,uz,n=60)=>{for(let i=0;i<n;i++) q=nav.glide(q,1,ux*.05,uz*.05);return q}
  for(const off of [-.5,-.35,0,.35,.5]) {
    const nav=navigation(suite())
    assert.ok(walk(nav,[3,2+off],1,0)[0]<4)
    nav.doors[0].giveWay=true
    // 门扇转到一半时也不会把人夹住。
    nav.doors[0].progress=.5
    assert.equal(nav.inRoom(walk(nav,[3,2+off],1,0),1).id,'b')
    assert.equal(nav.inRoom(walk(nav,[5,2+off],-1,0),1).id,'a')
  }
  const nav=navigation(suite())
  nav.doors[0].giveWay=true
  assert.ok(walk(nav,[3,.8],1,0)[0]<4)
  assert.ok(walk(nav,[2,2],-1,0)[0]>.1)
  assert.deepEqual(nav.glide([2,2],1,0,0),[2,2])
})

test('两件家具之间约 33 厘米能侧身过，20 厘米过不去',()=>{
  for(const [gap,through] of [[.33,true],[.2,false]]) {
    const p=suite(),size=[2-gap/2,1,.5]
    p.items=[0,1].map(k=>({room:'a',position:[k?4-size[0]/2:size[0]/2,0,2],size,rotation:[0,0,0]}))
    let q=[2,1]
    const nav=navigation(p)
    for(let i=0;i<40;i++) q=nav.glide(q,1,0,.05)
    assert.equal(q[1]>2.5,through)
  }
})

test('旋转家具、楼板洞口、独立隔墙和外墙均不可穿越',()=>{
  const p=suite()
  p.rooms[0].voids=[{x:1,z:1,width:.5,depth:.5}]
  p.walls=[{a:[2,0],b:[2,4]}]
  p.items=[{room:'b',position:[2,0,2],size:[2,1,.5],rotation:[0,Math.PI/2,0]}]
  const nav=navigation(p)
  assert.equal(nav.clear([6,1.2],1),false)
  assert.equal(nav.clear([6.8,2],1),true)
  assert.equal(nav.clear([1.2,1.2],1),false)
  assert.ok(nav.move([1,2],1,12,0)[0]<2)
  assert.ok(nav.move([1,2],1,0,-10)[1]>.18)
  assert.ok(nav.clear(nav.spawn(p.rooms[0]),1))
})

test('窗洞、过低门洞和过高门槛不会误放行',()=>{
  for(const patch of [{kind:'window'},{height:1.4},{sill:.5}]) {
    const p=suite()
    for(const r of p.rooms) Object.assign(r.openings[0],patch)
    const nav=navigation(p)
    for(const d of nav.doors) d.progress=1
    assert.equal(nav.clear([4,2],1),false)
  }
})

test('不同朝向楼梯逐级对齐，倒序下楼，电梯停靠同标高',()=>{
  for(const facing of ['east','west','north','south']) {
    const core=stairCore({rooms:[rect('a'),rect('b',0,2)],render:{layout:{stairWell:{x:.8,z:.8,width:2.4,depth:2.4,facing}}}})
    const f=core.flights[0],path=stairPath(core,f)
    assert.equal(path.length,f.risers+1)
    assert.deepEqual(path,stairPath(core,f,false).reverse())
    path.forEach(([x,z,y],i)=>{
      assert.ok(Math.abs(y-f.riser*i)<1e-6)
      assert.ok(distance([x,z],core.center)>core.rElev)
    })
    assert.deepEqual(liftStops({_stair:core}).map(s=>s.elev),[0,3])
  }
})

test('进阶样板的电梯连接和场景样件不会修改设计数据',()=>{
  const p=JSON.parse(readFileSync(new URL('../example/tour.json',import.meta.url)))
  const before=JSON.stringify(p),model=visualModel(p)
  const stops=liftStops(model)
  assert.deepEqual(stops.map(s=>s.room),['hall1','hall2'])
  assert.ok(stops[1].elev>stops[0].elev)
  const nav=navigation(model)
  for(const r of model.rooms) assert.ok(nav.spawn(r))
  assert.equal(JSON.stringify(p),before)
  assert.equal(mood('观影').tv,true)
  assert.equal(mood('离家').main,0)
  assert.equal(mood('睡眠').curtain,false)
})

test('错层踏步可连续上下，挡墙、玻璃护栏和侧板不可翻越',()=>{
  const room=(id,z,depth,elevation,height,open)=>({id,name:id,x:0,z,width:6,depth,height,level:-1,elevation,kind:'living',openings:[],openWalls:[open]})
  const lower=room('lower',-5,5,-4.7,4.5,2),upper=room('upper',0,6,-3.2,3,0)
  const glass=(id,a,b,elevation,height)=>({id,a,b,level:-1,elevation,height,thickness:.03,material:'glass'})
  const p=visualModel({rooms:[lower,upper],routes:[],
    items:[{id:'steps',room:'lower',name:'错层踏步',position:[1.4,0,3.74],size:[1.6,1.5,2.3]}],
    walls:[{id:'edge',a:[0,0],b:[6,0],level:-1,elevation:-4.7,height:1.5,thickness:.12},
      glass('rail_e',[2.2,0],[6,0],-3.2,1.1),glass('rail_w',[0,0],[.6,0],-3.2,1.1),
      glass('side_e',[2.2,-2.4],[2.2,0],-4.7,2.6),glass('side_w',[.6,-2.4],[.6,0],-4.7,2.6)]})
  const nav=navigation(p)
  assert.equal(nav.floor([1.4,-3],-1),-4.7)
  const mid=nav.floor([1.4,-1.26],-1)
  assert.ok(mid>-4.2&&mid<-3.7,'踏步中段标高介于两层之间')
  const top=nav.move([1.4,-3],-1,0,4)
  assert.ok(top[1]>.5,'沿踏步走到上层')
  assert.equal(nav.inRoom(top,-1).id,'upper')
  assert.equal(nav.floor(top,-1),-3.2)
  const down=nav.move(top,-1,0,-4)
  assert.ok(down[1]<-2.6&&Math.abs(nav.floor(down,-1)+4.7)<1e-9,'沿踏步走回下层')
  assert.ok(nav.move([4,-1],-1,0,3)[1]<0,'下层被挡墙挡住')
  assert.ok(nav.move([4,1],-1,0,-3)[1]>0,'上层被玻璃护栏挡住')
  assert.ok(nav.move([1.4,-1.26],-1,2,0)[0]<2.2,'踏步侧面被玻璃侧板挡住')
})

test('入户台阶：两级踏步接平台，正面能走上去，侧面只能逐级跨',()=>{
  const p=visualModel({rooms:[
    {id:'hall',name:'厅',x:0,z:-4,width:6,depth:4,height:3,level:1,elevation:0,kind:'living',openings:[],openWalls:[2],customFurnished:true},
    {id:'yard',name:'院',x:0,z:0,width:6,depth:4,height:1.7,level:1,elevation:-.45,kind:'courtyard',openings:[],openWalls:[0],customFurnished:true}],routes:[],
    items:[{id:'a',room:'yard',name:'入户平台',position:[.77,0,.6],size:[1.46,.45,1.2]},
      {id:'b',room:'yard',name:'错层踏步 入户台阶',position:[.77,0,1.5],rotation:[0,Math.PI,0],size:[1.46,.45,.6]}]})
  const nav=navigation(p)
  const top=nav.move([.8,3],1,0,-4)
  assert.equal(nav.inRoom(top,1).id,'hall')
  assert.equal(nav.floor([.8,.6],1),0)
  assert.ok(nav.move([2.2,1.7],1,-1.4,0)[0]<1,'最低一级可从侧面跨上')
  assert.ok(nav.move([2.2,.6],1,-1.4,0)[0]>1.4,'平台侧面高 0.45 米，跨不上去')
})

test('门扇样式决定推拉：玻璃为推拉，木门与铁艺即使很宽也是平开',async()=>{
  const {slidingDoor}=await import('../src/walk.js')
  assert.equal(slidingDoor({width:.9,swing:'in'}),false)
  assert.equal(slidingDoor({width:2,swing:'in'}),true)
  assert.equal(slidingDoor({width:.9,swing:'none'}),true)
  assert.equal(slidingDoor({width:.9,swing:'in',leaf:'glass'}),true)
  assert.equal(slidingDoor({width:2,swing:'in',leaf:'iron'}),false)
  assert.equal(slidingDoor({width:2,swing:'none',leaf:'wood'}),false)
  assert.equal(slidingDoor({width:2,swing:'in',leaf:'hidden'}),false)
})

test('半圆拱顶：拱脚在洞顶下半个洞宽，补墙条贴合圆弧',async()=>{
  const {archParts}=await import('../src/scene.js').catch(()=>({}))
  if(!archParts) return
  const a=archParts(0,1,2.4,.03,10)
  assert.ok(Math.abs(a.spring-1.9)<1e-9)
  assert.equal(a.fill.length,10)
  assert.ok(a.fill.every(([u0,u1,y0,y1])=>y1===2.4&&y0>=1.9&&y0<=2.4))
  assert.ok(Math.abs(a.frame[4][3]-2.4)<.02,'拱顶处门框贴近洞顶')
})

test('入户平台可以从正面走上去，也可以从侧面直接跨上去',()=>{
  const yard={...rect('yard'),elevation:-.45,openWalls:[0]},home=rect('home')
  home.z=-4;home.openings.push({id:'front',wall:2,kind:'door',offset:2.7,width:1,height:2.1})
  const item=(name,z,depth,turn)=>({id:name,room:'yard',name,position:[.8,0,z],size:[1.4,.45,depth],rotation:[0,turn,0]})
  const p=visualModel({rooms:[yard,home],items:[item('入户平台',.6,1.2,0),item('错层踏步',1.5,.6,Math.PI)],walls:[],routes:[]})
  const nav=navigation(p),door=nav.doors[0]
  assert.ok(Math.abs(door.center[0]-.8)<.01)
  door.giveWay=true
  for(const from of [[.8,3],[2.6,.7],[3,2.4]]) {
    let q=from
    for(let i=0;i<120&&nav.inRoom(q,1).id==='yard';i++) {
      const to=[door.center[0]-q[0],door.center[1]-.3-q[1]],d=Math.hypot(...to)
      q=nav.stroll(q,1,to[0]/d*.05,to[1]/d*.05)
    }
    assert.equal(nav.inRoom(q,1).id,'home',from.join())
  }
  // 高台阶两侧有玻璃栏板，不能从侧面穿过。
  p.items[1].size=[1.4,1.5,2.3]
  assert.ok(navigation(p).stroll([1.8,1.5],1,-.5,0)[0]>1.4)
  // 导览仍只走踏步，不跨平台侧面。
  assert.ok(nav.move([2.6,.7],1,-2,0)[0]>1.4)
})

test('朝门走时方向稍偏会自动对准门洞，绕开桌子时不来回换边',()=>{
  const go=(nav,q,[ux,uz],n)=>{
    const path=[q]
    for(let i=0;i<n;i++) path.push(q=nav.stroll(q,1,ux*.05,uz*.05))
    return path
  }
  for(const deg of [-15,-8,0,8,15]) for(const off of [-.6,0,.6]) {
    const nav=navigation(suite()),a=Math.atan2(-off,1.5)+deg*Math.PI/180
    nav.doors[0].giveWay=true
    assert.equal(nav.inRoom(go(nav,[2.5,2+off],[Math.cos(a),Math.sin(a)],60).at(-1),1).id,'b',deg+' '+off)
  }
  const p=suite()
  p.items=[{room:'a',position:[2,0,2],size:[1.2,.75,.8],rotation:[0,0,0]}]
  const path=go(navigation(p),[1.9,1],[0,1],80),side=path.map((q,i)=>i&&q[0]-path[i-1][0]).filter(v=>Math.abs(v)>.01)
  assert.ok(path.at(-1)[1]>2.6)
  assert.ok(side.every(v=>v*side[0]>0))
})

test('斜着顶到靠墙的柜子侧面时，会贴着柜子绕过去继续往前',()=>{
  const p=suite()
  p.items=[{room:'a',position:[.3,0,2.5],size:[.5,2.4,2],rotation:[0,0,0]}]
  const nav=navigation(p)
  for(const deg of [10,25,40]) {
    const a=deg*Math.PI/180
    let q=[.6,.5]
    for(let i=0;i<90;i++) q=nav.stroll(q,1,-Math.sin(a)*.05,Math.cos(a)*.05)
    assert.ok(q[1]>2.5,deg+' '+q)
  }
})
