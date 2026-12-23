import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateProject } from '../src/validate.js'
import { resolveWalls, sharedEdges } from '../src/design.js'
import { cabinetDefaults, defaults, circulation, sweep, nodeSchedule, cabinetReview, constructionReview, housingReport } from '../src/review.js'
import { csv } from '../src/review-panel.js'

function fixture() {
  const p=JSON.parse(readFileSync(new URL('../example/project.json',import.meta.url)))
  p.version=2
  p.rooms=p.rooms.slice(0,2)
  p.routes=[]
  p.items=[]
  p.rooms.forEach((r,i)=>Object.assign(r,{kind:'empty',width:4,depth:4,x:i*4,z:0}))
  p.rooms[0].openings=[{id:'pass',wall:1,kind:'door',offset:1.5,width:1,height:2.1}]
  return p
}
const route=p=>circulation(p,'parlor','bedroom')
const cabinet=()=>({id:'cab',name:'边柜',room:'parlor',size:[1.2,1.8,.6],position:[2,0,.5],cabinet:{...cabinetDefaults}})

test('共墙分段后洞口连续、投影宽度守恒且不写回',()=>{
  const p=fixture()
  const r=p.rooms[1]
  r.contour=[[4,0],[8,0],[8,4],[4,4],[4,2]]
  for (const k of ['x','z','width','depth']) delete r[k]
  assert.equal(sharedEdges(p.rooms).length,4)
  const model=resolveWalls(validateProject(p))
  assert.deepEqual(model.rooms[1].openings.map(o=>o.width),[.5,.5])
  assert.equal(r.openings,undefined)
  assert.ok(route(p).width>=900)
})

test('跨 T 形交接的同一洞口保留原件并报告，不猜测两套门',()=>{
  const p=fixture()
  p.rooms[1].depth=2
  p.rooms.push({...p.rooms[1],id:'extra',z:2})
  const warnings=[]
  const model=resolveWalls(validateProject(p),warnings)
  assert.match(warnings[0].text,/T 形/)
  assert.equal(model.rooms[2].openings.length,0)
  assert.ok(route(p).error)
})

test('通行估算保守且支持指定同室端点，阻止无门、窗、过高门槛及跨层',()=>{
  const p=fixture()
  const a=route(p)
  assert.ok(a.width>900 && a.width<=1000 && a.narrow)
  assert.ok(circulation(p,'parlor','parlor',defaults,false,[[1,2],[3,2]]).length>1.9)
  const o=p.rooms[0].openings[0]
  o.sill=.02
  assert.ok(route(p).error)
  assert.ok(circulation(p,'parlor','bedroom',{...defaults,sill:20}).width)
  o.sill=0
  o.height=1.9
  assert.ok(route(p).error)
  o.height=2.1
  o.kind='window'
  assert.ok(route(p).error)
  p.rooms[0].openings=[]
  assert.ok(route(p).error)
  p.rooms[1].level=2
  assert.match(route(p).error,/同层/)
})

test('隔墙与独立家具阻断通行，高处物体不阻断',()=>{
  const p=fixture()
  p.walls=[{id:'partition',name:'隔墙',a:[3,0],b:[3,4],height:2.5}]
  assert.ok(route(p).error)
  p.walls=[]
  p.items=[{...cabinet(),size:[.5,1.8,4],position:[3,0,2]}]
  assert.ok(route(p).error)
  p.items[0].position[1]=2.2
  assert.ok(route(p).width)
})

test('抽屉开闭影响路径，旋转后行程方向与柜前一致',()=>{
  const p=fixture()
  const c=cabinet()
  c.position=[3.5,0,2]
  c.rotation=[0,Math.PI/2,0]
  c.cabinet.type='drawer'
  p.items=[c]
  const poly=sweep(p.rooms[0],c,.5)[0]
  assert.ok(Math.abs(poly[2][0]-4)<1e-8)
  assert.deepEqual(sweep(p.rooms[0],c,0),[])
  c.position=[3.5,0,1]
  c.rotation=[0,0,0]
  c.cabinet.travel=1300
  assert.ok(route(p).width)
  assert.ok(circulation(p,'parlor','bedroom',defaults,true).error)
})

test('双扇、铰链、抽屉碰撞与高度过滤',()=>{
  const p=fixture(), c=cabinet()
  p.items=[c,{id:'box',room:'parlor',name:'箱子',position:[1.6,0,1.1],size:[.2,.4,.2]}]
  assert.equal(sweep(p.rooms[0],c).length,2)
  for (const type of ['left','double','drawer']) {
    c.cabinet.type=type
    assert.ok(cabinetReview(resolveWalls(p),p.rooms[0],c).issues.some(i=>i.includes('箱子')))
  }
  c.cabinet.type='right'
  assert.equal(sweep(p.rooms[0],c)[0][0][0],2.6)
  p.items[1].position[1]=2
  assert.deepEqual(cabinetReview(resolveWalls(p),p.rooms[0],c).issues,[])
})

test('板件尺寸、数量、非正净空与异常行程',()=>{
  const c=cabinet(), n=nodeSchedule(c)
  assert.equal(n.inner,1164)
  assert.equal(n.depth,573)
  assert.equal(n.face,597)
  assert.equal(n.rows.at(-1)[4],2)
  c.cabinet.type='drawer'
  c.cabinet.shelves=0
  c.cabinet.travel=600
  assert.match(nodeSchedule(c).errors[0],/导轨/)
  c.size[0]=.03
  assert.match(nodeSchedule(c).errors[0],/板厚/)
})

test('规范记录缺失与阈值边界，禁止混用不同用途字段',()=>{
  const p=fixture()
  p.rooms[0].housing={use:'bedroom',area:5,width:1799}
  assert.ok(constructionReview(p).some(i=>i.text.includes('未达到')))
  assert.deepEqual(housingReport({use:'threshold',sill:15}).map(x=>x.status),['达到本项数值','待测'])
  assert.equal(housingReport({use:'bedroom',area:3.499})[0].status,'未达到')
  validateProject(p)
  p.rooms[0].housing.delta=10
  assert.throws(()=>validateProject(p))
})

test('规则及柜体配置持久化校验，清单转义公式和引号',()=>{
  const p=fixture()
  p.review={...defaults}
  p.items=[cabinet()]
  validateProject(JSON.parse(JSON.stringify(p)))
  p.review.width=-1
  assert.throws(()=>validateProject(p))
  p.review.width=800
  p.items[0].cabinet.type='unknown'
  assert.throws(()=>validateProject(p))
  assert.ok(csv([['=2+1','a"b']]).includes(`"'=2+1","a""b"`))
})
