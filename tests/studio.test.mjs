import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {estimate} from '../src/design.js'
import {generateCadDxf,generateBoqCsv} from '../src/cad.js'
import {validateProject} from '../src/validate.js'
import {holePattern} from '../src/detail.js'
const fixture=()=>JSON.parse(readFileSync(new URL('../example/tour.json',import.meta.url)))
test('隔墙扣洞、双面损耗、玻璃单面与分层报价',()=>{
  const p=fixture()
  p.materials.find(m=>m.id==='ivory').unitPrice=80
  p.walls=[]
  const before=estimate(p).total
  p.walls=[{id:'part',name:'实墙',a:[0,0],b:[4,0],height:3,material:'ivory',openings:[{id:'door',offset:1,kind:'door',height:2,width:1}]},
    {id:'glass1',name:'玻璃',a:[0,0],b:[0,3],height:2,material:'glass',level:-1,unitPrice:200}]
  validateProject(p)
  assert.equal(estimate(p).total-before,21*80+1200)
  assert.equal(estimate(p,-1).total,1200)
  assert.match(generateBoqCsv(p),/玻璃净面积/)
  const dxf=generateCadDxf(p,{sheet:'arch'})
  for(const type of ['DIMENSION','HATCH']) assert.ok(dxf.includes('0\r\n'+type+'\r\n'))
  assert.doesNotMatch(dxf,/NaN|undefined/)
})
test('成组生成系统孔、杯孔、配合孔，保留 A 面坐标和指定面',()=>{
  const spec={part:'侧板1',face:'B',axis:'y',x:36,y:40,d:5,depth:10,count:3,pitch:160,offset:-9,spacing:45,pilot:4,pilotDepth:8}
  assert.deepEqual(holePattern({...spec,kind:'system'}).map(h=>h.y),[40,72,104])
  const hinge=holePattern({...spec,kind:'hinge'})
  assert.equal(hinge.length,9)
  assert.equal(hinge[0].d,35)
  assert.equal(hinge[1].x,27)
  assert.equal(holePattern({...spec,kind:'cam',mate:'侧板2',mateX:10,mateY:30})[3].y,190)
  assert.throws(()=>holePattern({...spec,kind:'cam',mate:spec.part}))
})

import {arrange,alignShared,serviceReport} from '../src/studio.js'
import {cabinetParts,cabinetView,visualModel} from '../src/visual.js'
import {arcPoint,roomArea,partitionLength,formatLevel} from '../src/geometry.js'

test('弧长按圆心角计，洞口扣减面积并拒绝越界',()=>{
  const p=fixture(),r=p.rooms[2],arc={center:[6.4,1.7],radius:1.3,start:50,sweep:-100}
  p.walls=[{id:'arc',name:'观景窗',a:arcPoint(arc,0),b:arcPoint(arc,1),height:2.7,material:'glass',thickness:.025,arc,unitPrice:500}]
  delete r.voids
  const area=roomArea(r)
  r.voids=[{id:'void',name:'挑空',x:.3,z:1.1,width:.9,depth:.7}]
  validateProject(p)
  assert.ok(Math.abs(roomArea(r)-area+.63)<1e-6)
  assert.ok(Math.abs(partitionLength(p.walls[0])-130*Math.PI/180)<1e-6)
  assert.match(generateCadDxf(p,{sheet:'arch',level:2}),/A-VOID/)
  r.voids[0].x=-1
  assert.throws(()=>validateProject(p))
  assert.equal(formatLevel(-1),'B1')
})

test('共墙错位允许进入修复模式，保存仍严格校验',()=>{
  const p=fixture()
  p.rooms[1].openings.push({id:'bad',kind:'door',wall:5,offset:2.3,width:.9,height:2.1})
  assert.throws(()=>validateProject(p),/冲突/)
  validateProject(p,{repair:true})
  assert.equal(alignShared(p,'parlor').length,1)
  validateProject(p)
  assert.deepEqual(alignShared(p,'parlor'),[])
})

const rect=(id,x,z,width=4,depth=2)=>({id,name:id,x,z,width,depth,height:2.8,openings:[]})
test('T 形交接按最小位移修复，保留门宽',()=>{
  const p={rooms:[rect('a',0,0,4,4),rect('b',4,0),rect('c',4,2)],walls:[]}
  const door={id:'door',wall:1,offset:1.5,width:1,height:2.1,kind:'door'}
  p.rooms[0].openings.push(door)
  assert.equal(alignShared(p,'a').length,1)
  assert.equal(Math.abs(door.offset-1.5),.5)
  assert.equal(door.width,1)
})

test('框选后等净距、对齐、复制并保护锁定尺寸',()=>{
  const p={rooms:[rect('a',0,0),rect('b',6,1),rect('c',16,0)],routes:[],items:[]}
  const ids=['a','b','c']
  arrange(p,ids,'gapX')
  assert.equal(p.rooms[1].x,8)
  p.rooms[1].geometryLocked=true
  assert.throws(()=>arrange(p,ids,'startZ'),/锁定/)
  delete p.rooms[1].geometryLocked
  arrange(p,ids,'startZ')
  assert.equal(p.rooms[1].z,0)
  arrange(p,['a'],'copy',0,4)
  assert.equal(p.rooms[3].z,4)
  assert.notEqual(p.rooms[3].id,'a')
})

test('柜门双铰、层板、踢脚与抽箱在同一构件模型中生成',()=>{
  const p=fixture(),it=p.items.find(i=>i.cabinet)
  const parts=cabinetParts(it)
  assert.deepEqual(parts.filter(v=>v.name==='Front').map(v=>v.move),['left','right'])
  assert.equal(parts.filter(v=>v.name==='Shelf').length,2)
  assert.ok(parts.some(v=>v.name==='Plinth'))
  assert.ok(cabinetView(p.rooms.find(r=>r.id===it.room),it))
  it.cabinet.type='drawer'
  it.cabinet.shelves=0
  assert.equal(cabinetParts(it).filter(v=>v.move==='drawer').length,7)
  assert.ok(visualModel(p).items.find(i=>i.id===it.id)._parts.length)
})

test('检出机身与风管高度不足、排水欠坡和沉箱不足',()=>{
  const room={height:2.8,services:{air:{unit:250,clearance:100,vent:180,drop:300,duct:260,insulation:30},drain:{length:2500,diameter:50,grate:-5,recess:150,start:-100,outlet:-110,slope:1}}}
  assert.deepEqual(serviceReport(room).filter(r=>r.risk).map(r=>r.name),['暖通吊顶','室内机','风管','排水坡度','沉箱'])
  room.services.air.drop=400
  Object.assign(room.services.drain,{recess:250,outlet:-125})
  assert.ok(serviceReport(room).every(r=>!r.risk))
})

import {fabrication,signature} from '../src/detail.js'
test('三合一横孔使用基材边坐标，校验进刀深度和板厚',()=>{
  const p=fixture(),it=p.items.find(i=>i.cabinet)
  const holes=holePattern({part:'侧板1',face:'A',kind:'cam',axis:'y',x:37,y:80,d:15,depth:12,count:2,pitch:120,mate:'侧板2',mateX:37,mateY:80,pilot:8,pilotDepth:10,edge:'左',boreD:8,boreDepth:40,boreZ:9})
  const m=it.shop={signature:signature(it),edge:1,gap:13,side:15,bottom:8,depth:470,height:180,edges:{'侧板1':'1010'},holes,source:'测试图'}
  validateProject(p)
  const output=fabrication(it,m)
  assert.deepEqual(output.errors,[])
  assert.deepEqual(output.holes[0].entry,[0,79])
  assert.deepEqual(output.holes[0].end,[40,79])
  holes[0].bore.depth=30
  assert.match(fabrication(it,m).errors.join(),/板端孔/)
  holes[0].bore.z=1
  holes[0].bore.depth=40
  assert.match(fabrication(it,m).errors.join(),/板端孔/)
})
