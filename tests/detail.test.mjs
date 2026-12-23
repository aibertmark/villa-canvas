import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateProject } from '../src/validate.js'
import { accessibleRoute,linkIssues,buildingReport,signature,fabrication } from '../src/detail.js'
const fixture=()=>JSON.parse(readFileSync(new URL('../example/tour.json',import.meta.url)))
const run=p=>accessibleRoute(p,'hall1','hall2')
const shop=item=>({signature:signature(item),edge:1,gap:13,side:15,bottom:8,depth:470,height:180,edges:{},holes:[]})

test('跨层逐段验算、反向、未核连接与被占的停靠点',()=>{
  const p=validateProject(fixture()), link=p.links[0]
  assert.equal(run(p).steps.length,3)
  assert.equal(accessibleRoute(p,'hall2','hall1').steps[1].width,950)
  link.verified=false
  assert.equal(run(p).steps.length,0)
  link.verified=true
  p.items.push({id:'block',name:'占位',room:'hall1',position:[1.2,0,1.6],size:[1,1,1]})
  assert.equal(run(p).steps.length,0)
  p.items.pop()
  link.start=[-3.1,1.5]
  assert.match(run(p).reasons.join(),/回转/)
  link.start=[0,9]
  assert.match(run(p).reasons.join(),/停靠点/)
})

test('不同楼层电梯接驳，缺停靠不得跳层',()=>{
  const p=fixture()
  p.rooms.push({...p.rooms.at(-1),id:'third',level:3,elevation:6,openings:[]})
  assert.equal(accessibleRoute(p,'hall1','third').steps.length,0)
  p.links.push({...p.links[0],id:'second',a:'hall2',b:'third'})
  assert.equal(accessibleRoute(validateProject(p),'hall1','third').steps.length,5)
})

test('新建和改造电梯、单段坡道边界与净高',()=>{
  const p=fixture(),l=p.links[0]
  l.width=800
  assert.match(linkIssues(p,l).join(),/电梯门/)
  l.type='retrofit'
  assert.deepEqual(linkIssues(p,l),[])
  p.rooms.at(-1).elevation=.75
  const ramp={...l,type:'ramp',width:1200,platform:1200,run:9000,cross:2,landing:1500}
  assert.deepEqual(linkIssues(p,ramp),[])
  for (const patch of [{height:1999},{run:8999},{cross:2.1},{landing:1499},{platform:1199}]) assert.ok(linkIssues(p,{...ramp,...patch}).length)
  p.rooms.at(-1).elevation=.751
  assert.ok(linkIssues(p,{...ramp,run:10000}).length)
})

test('独立板件扣封边，孔位由成品 A 面换算至基材',()=>{
  const p=fixture(),it=p.items[0],m=shop(it)
  m.edges['门板1']='1011'
  m.source='虚构孔位图'
  m.holes=[{part:'门板1',face:'A',x:50,y:40,d:8,depth:10}]
  it.shop=m
  validateProject(p)
  const data=fabrication(it,m)
  const part=data.parts.find(q=>q.id==='门板1')
  assert.equal(part.coreX,part.x-1)
  assert.equal(part.coreY,part.y-2)
  assert.equal(data.tape,part.y+2*part.x)
  assert.deepEqual([data.holes[0].coreX,data.holes[0].coreY],[49,39])
  assert.deepEqual(data.errors,[])
})

test('边界、穿透、对钻相交、缺图与尺寸变化',()=>{
  const it=fixture().items[0],m=shop(it)
  const h={part:'侧板1',face:'A',x:20,y:20,d:8,depth:10}
  m.holes=[h]
  assert.match(fabrication(it,m).errors.join(),/厂家/)
  m.source='虚构孔位图'
  for (const patch of [{x:2},{depth:19},{part:'不存在'}]) {
    m.holes=[{...h,...patch}]
    assert.ok(fabrication(it,m).errors.length)
  }
  m.holes=[h,{...h,face:'B'}]
  assert.match(fabrication(it,m).errors.join(),/相交/)
  m.holes[1].depth=7
  assert.deepEqual(fabrication(it,m).errors,[])
  it.size[1]-=.01
  assert.match(fabrication(it,m).errors.join(),/参数已变化/)
})

test('外贴底抽箱侧包前后、厚度与装配范围',()=>{
  const it=fixture().items[0]
  Object.assign(it.cabinet,{type:'drawer',shelves:0})
  const m=shop(it), data=fabrication(it,m)
  assert.deepEqual(data.errors,[])
  assert.equal(data.parts.find(q=>q.id==='抽箱前后板1').x,1600-36-26-30)
  assert.equal(data.parts.find(q=>q.id==='抽箱侧板1').y,172)
  for (const patch of [{bottom:0},{height:3000},{depth:900},{gap:800}]) assert.ok(fabrication(it,{...m,...patch}).errors.length)
})

test('住宅单元双出口触发边界和资料缺失',()=>{
  const report=v=>buildingReport({height:27,area:650,distance:15,exits:1,...v}).flat().join()
  assert.match(report({}),/未触发/)
  assert.match(report({height:54,distance:10}),/未触发/)
  for (const v of [{area:650.01},{height:54.01},{height:27.01},{distance:15.01}]) assert.match(report(v),/数量不足/)
  assert.match(report({height:55,exits:2}),/仅数量达到/)
  assert.match(report({height:undefined}),/待补/)
  assert.match(report({expand:'yes',design:'yes'}),/禁止项/)
  assert.match(report({frame:'yes'}),/抗震/)
  assert.match(report({load:'yes'}),/缺设计方案/)
})

test('复核数据随 A/B 保存，非法字段、错误房间与孔位拒绝写入',()=>{
  const p=fixture()
  p.building={expand:'no',height:27,area:600,exits:1}
  p.items[0].shop=shop(p.items[0])
  p.comparison={active:'A',other:fixture()}
  validateProject(JSON.parse(JSON.stringify(p)))
  for(const patch of [x=>x.building.exits=.1,x=>x.links[0].a='gone',x=>x.links[0].type='stairs',x=>x.items[0].shop.edges['门板1']='1',x=>x.items[0].shop.holes.push({})]) {
    const q=structuredClone(p)
    patch(q)
    assert.throws(()=>validateProject(q))
  }
})

test('住宅室内疏散楼梯高度分界、前室户门和屋面连通',()=>{
  const report=v=>buildingReport({indoor:'yes',adjacent:'no',integrity:59,single:'yes',...v}).flat().join()
  assert.doesNotMatch(report({height:21}),/封闭楼梯间/)
  assert.match(report({height:21,adjacent:'yes'}),/封闭楼梯间/)
  assert.match(report({height:21.01}),/封闭楼梯间/)
  assert.doesNotMatch(report({height:27}),/单梯户门/)
  assert.match(report({height:33}),/单梯户门/)
  assert.match(report({height:33.01,vestibule:'yes'}),/乙级/)
  assert.match(report({height:54,roof:'yes',multi:'yes'}),/经屋面连通/)
  assert.doesNotMatch(report({height:54.01}),/单梯户门/)
})
