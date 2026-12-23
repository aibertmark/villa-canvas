import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { levelEntry } from '../src/geometry.js'

test('楼层入口只选本层，优先室内大房间，允许纯露台楼层', () => {
  const room = (level, width, kind) => ({level, width, kind, x:0, z:0, depth:4})
  const rooms = [room(3, 12), room(1, 20, 'courtyard'), room(1, 2), room(1, 6), room(-1, 4), room(2, 5, 'terrace')]
  assert.equal(levelEntry(rooms, 1), rooms[3])
  assert.equal(levelEntry(rooms, 2), rooms[5])
  assert.equal(levelEntry(rooms, -1), rooms[4])
  assert.equal(levelEntry(rooms, 4), undefined)
  assert.equal(levelEntry(rooms, null), rooms[0])
})
import { resolveWalls, inspectDesign, fits, routeInside } from '../src/design.js'
import { generateBoqCsv, generateCadSvg, collectCadSchedules } from '../src/cad.js'
import { validateProject } from '../src/validate.js'

function fixture(n=1) {
  const p = JSON.parse(readFileSync(new URL('../example/project.json', import.meta.url)))
  return { ...p, version:2, rooms:p.rooms.slice(0,n), routes:[] }
}

test('共享墙洞口按邻室方向反算，门表只计一次，移动后无旧洞', () => {
  const p=fixture(2)
  const door={id:'door',kind:'door',offset:1,width:.9,height:2.1,wall:1}
  p.rooms[0].openings=[door]
  const model=resolveWalls(validateProject(p))
  assert.ok(Math.abs(model.rooms[1].openings[0].offset-2.3)<1e-8)
  assert.equal(collectCadSchedules(model).openings[0].count,1)
  door.offset=1.5
  assert.ok(Math.abs(resolveWalls(p).rooms[1].openings[0].offset-1.8)<1e-8)
  assert.equal(p.rooms[1].openings,undefined)
  p.rooms[1].openings=[{...door,wall:3,offset:1.6}]
  assert.throws(()=>validateProject(p),/冲突/)
})

test('开放墙扣除墙面与踢脚，空线路不产生回路、排水或辅材',()=>{
  const p=fixture()
  p.rooms[0].openWalls=[0]
  assert.match(generateBoqCsv(p),/"37.26","13.8"/)
  assert.equal(collectCadSchedules(p).breakerSchedule.rows.length,0)
  assert.doesNotMatch(generateBoqCsv(p),/地漏|暗装接线底盒/)
})

test('SVG 实际尺寸随比例变化，保持原始毫米坐标',()=>{
  const p=fixture()
  const widths=[50,100].map(paperScale=>{
    const svg=generateCadSvg(p,{sheet:'arch',paperScale})
    const [,mm,units]=svg.match(/width="([\d.]+)mm".*?viewBox="0 0 ([\d.]+)/)
    assert.ok(Math.abs(mm*paperScale-units)<.1)
    return +mm
  })
  assert.equal(widths[0],2*widths[1])
})

test('凹口外的家具与穿越凹口的线段均提示，未经复核不计量',()=>{
  const p=fixture(), room=p.rooms[0]
  for (const k of ['x','z','width','depth']) delete room[k]
  room.contour=[[0,0],[4,0],[4,1],[1,1],[1,3],[0,3]]
  room.customFurnished=true
  p.items=[{id:'desk',name:'桌',room:room.id,position:[3,0,2],size:[.7,.6,.4]}]
  const line={id:'route',room:room.id,name:'示例',kind:'light',detail:'测试',points:[[.5,1,2.5],[3.5,1,.5]]}
  p.routes=[line]
  assert.equal(fits(room,p.items[0]),false)
  assert.equal(routeInside(p,line),false)
  assert.equal(inspectDesign(p).length,2)
  assert.match(generateBoqCsv(p),/未计量/)
  line.status='verified'
  assert.throws(()=>validateProject(p),/中段/)
  line.points.splice(1,0,[.5,1,.5])
  assert.equal(routeInside(validateProject(p),line),true)
})

import { packDesign, unpackDesign, estimate } from '../src/design.js'
import { sheetTitles } from '../src/cad.js'
test('两案独立往返、墙面价格按开放边扣减，拒绝嵌套比选',()=>{
  const {project,other}=unpackDesign(fixture())
  project.rooms[0].wallFinishes={0:'ivory'}
  project.rooms[0].openWalls=[1]
  project.materials.find(m=>m.id==='ivory').unitPrice=100
  const saved=validateProject(JSON.parse(JSON.stringify(packDesign(project,'B',other))))
  const pair=unpackDesign(saved)
  assert.equal(pair.scheme,'B')
  assert.equal(pair.other.rooms[0].wallFinishes,undefined)
  assert.equal(estimate(pair.project).total,4253)
  assert.equal(estimate(pair.other).total,0)
  saved.comparison.other.comparison={}
  assert.throws(()=>validateProject(saved),/嵌套/)
})
test('图册按单页预览并保留最外侧实测轴线',()=>{
  const p=fixture(4)
  p.rooms[1].width=3.605
  assert.ok(sheetTitles(p,{}).length>4)
  const svg=generateCadSvg(p,{page:0})
  assert.match(svg,/总宽 9005/)
  assert.doesNotMatch(svg,/>3604<|配电箱水电施工明细总表/)
})

import { cameraSet, sceneModel, optimizePlacement, furnishings } from '../src/design.js'
import { pointInPolygon, roomContour } from '../src/geometry.js'
test('机位位于凹多边形内部，场景构建只派生一套家具并保留原数据',()=>{
  const p=fixture()
  const r=p.rooms[0]
  const original=structuredClone(p)
  const model=sceneModel(p)
  assert.deepEqual(model.items, furnishings(p,r))
  assert.equal(model.rooms[0].customFurnished,true)
  assert.deepEqual(p,original)
  r.contour=[[0,0],[6,0],[6,1],[2,1],[2,4],[0,4]]
  const views=cameraSet(r)
  assert.equal(views.length,3)
  for (const {position:[x,,z]} of views) assert.ok(pointInPolygon(x,z,roomContour(r)))
})
test('自动布置保留尺寸，避让凹口与门前，无法摆入时明确提示',()=>{
  const p=fixture()
  const r=p.rooms[0]
  r.contour=[[0,0],[4,0],[4,1],[2,1],[2,4],[0,4]]
  r.customFurnished=true
  r.openings=[{wall:0,kind:'door',width:1,offset:0}]
  const a={id:'a',name:'桌',room:r.id,size:[.6,.8,.5],position:[3,0,3]}
  const bad={...a,id:'bad',size:[5,.8,5]}
  const result=optimizePlacement(r,[a,{...a,id:'b'},bad])
  assert.equal(result.items.length,2)
  assert.ok(result.notes.some(n=>n.includes('暂不摆入')))
  assert.deepEqual(result.items[0].size,a.size)
  assert.deepEqual(inspectDesign({...p,items:result.items}),[])
})

test('门扇真实扇区与预留矩形分别检测，右铰链和无门扇生效',()=>{
  const p=fixture()
  const room=p.rooms[0]
  room.customFurnished=true
  const door={id:'entry',kind:'door',offset:1,width:1,height:2.1,wall:0,swing:'right'}
  room.openings=[door]
  p.items=[{id:'stand',room:room.id,name:'小柜',position:[1.9,0,.87],size:[.1,.8,.1]}]
  assert.match(inspectDesign(p,.6)[0].text,/门扇/)
  door.swing='left'
  assert.equal(inspectDesign(p,.6).length,0)
  door.swing='none'
  assert.equal(inspectDesign(p,.6).length,0)
})

test('立面逐房间分页，长墙保持全长，跨楼层选房不重复',()=>{
  const p=fixture(2)
  p.rooms[0].width=10
  Object.assign(p.rooms[1],{level:2,elevation:3})
  const opts={sheet:'elevation',elevationRoomId:p.rooms[0].id}
  assert.equal(sheetTitles(p,{sheet:'elevation'}).length,2)
  assert.equal(sheetTitles(p,opts).length,1)
  assert.match(generateCadSvg(p,opts),/宽 10000mm/)
})

import { calibrateProjectDimensions } from '../src/calibrate.js'
test('实测轮廓锁定阻止间接平移和直接修改，未锁定房间可精调 1 mm',()=>{
  const p=fixture(2)
  p.rooms[1].geometryLocked=true
  const shift=calibrateProjectDimensions(p,{rooms:{parlor:{width:5.401}}})
  assert.equal(shift.ok,false)
  assert.match(shift.validationError,/锁定/)
  const edit=calibrateProjectDimensions(p,{rooms:{bedroom:{height:3.1}},conflictPolicy:'prefer-local'})
  assert.equal(edit.ok,false)
  delete p.rooms[1].geometryLocked
  const ok=calibrateProjectDimensions(p,{rooms:{parlor:{width:5.401}}})
  assert.equal(ok.ok,true)
  assert.equal(ok.project.rooms[0].width,5.401)
  assert.equal(ok.changedCount,2)
})
test('校尺失败不丢失、缩小既有洞口',()=>{
  const p=fixture()
  p.rooms[0].openings=[{id:'wide',kind:'door',offset:.5,width:3,height:2.1,wall:0}]
  const result=calibrateProjectDimensions(p,{rooms:{parlor:{width:2.5}}})
  assert.equal(result.ok,false)
  assert.equal(result.project.rooms[0].openings[0].width,3)
  assert.equal(p.rooms[0].openings[0].offset,.5)
})

test('进阶样板在异形厨房推导共墙门，保留窗台和楼层', async () => {
  const { loadProject } = await import('../server.mjs')
  const { project, source } = await loadProject({ example: 'tour' })
  assert.equal(source, 'example')
  const [, kitchen, study] = resolveWalls(project).rooms
  assert.equal(kitchen.contour.length, 6)
  assert.equal(kitchen.openings.find(o => o.kind === 'window').sill, .95)
  assert.equal(kitchen.openings.find(o => o.kind === 'door').wall, 5)
  assert.equal(study.level, 2)
})

test('高于门洞顶的吊顶风口、吊柜不计入门扇与门前预留区',()=>{
  const p=fixture()
  const room=p.rooms[0]
  room.customFurnished=true
  room.openings=[{id:'entry',kind:'door',offset:1,width:1,height:2.1,wall:0,swing:'in'}]
  const vent={id:'vent',room:room.id,name:'中央空调线性出风口',position:[1.5,2.4,.3],size:[1,.05,.14]}
  p.items=[vent]
  assert.equal(inspectDesign(p).length,0)
  vent.position[1]=2.0
  assert.ok(inspectDesign(p).some(v=>/门扇|门前/.test(v.text)),'低于门顶仍须报警')
})
