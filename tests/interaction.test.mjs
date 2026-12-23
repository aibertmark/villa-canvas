import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as T from 'three'
import {appliancePresets,catalog,identify,checkConfig,sceneState,nodeList,recommend,stateFor,setState,linkedDevices} from '../src/interactions.js'
import {applianceModel,bindMotion,builtInEffects,builtInMotion,deviceBank} from '../src/appliances.js'
import {validateProject} from '../src/validate.js'
import {itemModel} from '../src/models.js'
import {furniturePresets} from '../src/furnish.js'
import {writeExperience} from '../src/interaction-panel.js'
import {navigation,mood} from '../src/walk.js'
import {visualModel} from '../src/visual.js'
function procedural(item) {
  const g=new T.Group()
  for(const v of itemModel(item)) {const m=new T.Mesh(new T.BoxGeometry(...v.size));m.position.fromArray(v.center);m.userData.finish=v.material;g.add(m)}
  builtInEffects(g,item,[])
  return g
}
const project=()=>JSON.parse(readFileSync(new URL('../example/tour.json',import.meta.url)))
test('设备识别、禁用与程序化模板',()=>{
  assert.equal(identify({name:'洗碗机 dishwasher'}),'dishwasher')
  assert.equal(identify({name:'洗衣机',interaction:{type:'none'}}),'none')
  assert.equal(identify({name:'普通茶几'}),'none')
  assert.equal(identify({name:'洗烘家政柜'}),'washer')
  for(const item of appliancePresets) {
    const type=identify(item)
    assert.equal(item.key,'device_'+type)
    // 灶具、油烟机沿用程序化柜体模型，只叠加火焰与照明效果。
    const model=applianceModel(item)||procedural(item)
    model.userData.device.update({power:true,level:100},1,.1,500)
    model.updateMatrixWorld(true)
    model.traverse(o=>assert.ok(o.matrixWorld.elements.every(Number.isFinite)))
  }
  for(const key of ['fridge','laundry','bar','oven']) {
    const item=furniturePresets.find(i=>i.key===key)
    const parts=itemModel(item)
    assert.ok(parts.some(v=>builtInMotion(item,v)),key)
    assert.equal(applianceModel({...item,_model:parts}),null)
  }
})
test('同类家电独立联动，开门停机，关闭后不自动重启',()=>{
  const a={name:'电视',interaction:{scenes:{观影:{power:false}}}},b={name:'电视'}
  assert.equal(sceneState(a,'观影').power,false)
  assert.equal(sceneState(b,'观影').power,true)
  for(const type of ['oven','dryer','washer','microwave','dishwasher']) {
    const item={name:type,interaction:{type}}
    assert.ok(catalog[type].interlock)
    const on=setState(item,stateFor(item),{power:true})
    const opened=setState(item,on,{open:true})
    assert.equal(opened.power,false)
    assert.throws(()=>setState(item,opened,{power:true}),/关门/)
    assert.equal(setState(item,opened,{open:false}).power,false)
  }
})
test('模型节点只枚举活动场景，同名节点按索引定位，拒绝截断 GLB',()=>{
  const doc={nodes:[{name:'Door'},{name:'Door'},{name:'Button'},{name:'屏幕',mesh:0}],scenes:[{nodes:[1,2,3]}]}
  const json=new TextEncoder().encode(JSON.stringify(doc))
  const nodes=nodeList(json)
  assert.deepEqual(nodes.map(n=>n.node),[1,2,3])
  assert.deepEqual(recommend(nodes,'tv').map(b=>b.action),['rotate','button','screen'])
  assert.throws(()=>nodeList(new Uint8Array([103,108,84,70])),/GLB/)
  const b={node:0,action:'rotate',axis:'y',trigger:'open',amount:90}
  const it={name:'冰箱',asset:'a.glb',interaction:{bindings:[b]}}
  assert.throws(()=>checkConfig(it,nodes),/节点/)
  b.node=1;it.interaction.bindings.push({...b,action:'slide'})
  assert.throws(()=>checkConfig(it,nodes),/冲突/)
})
test('局部铰链保留轴心且不累积误差，退出后还原模型',()=>{
  const m=new T.Group()
  m.position.set(3,1,2);m.scale.set(2,1,1)
  const motion=bindMotion(m,{axis:'y',pivot:[1,0,0],amount:90,action:'rotate'})
  for(let i=0;i<500;i++) motion.apply(1,.016,70)
  assert.ok(m.localToWorld(new T.Vector3(1,0,0)).distanceTo(new T.Vector3(5,1,2))<1e-8)
  motion.dispose()
  assert.deepEqual(m.position.toArray(),[3,1,2])
  assert.equal(m.rotation.y,0)
})
test('共享材质实例独立开关、存档、重载和释放',()=>{
  const p=project()
  const shared=new T.MeshStandardMaterial(),holders=new Map()
  p.items=['a','b'].map(id=>{
    const item={id,name:'台灯',asset:'fixture.glb',room:'parlor',position:[1,0,2],interaction:{bindings:[{node:1,action:'light',amount:2,axis:'y',trigger:'power'}]}}
    const model=new T.Mesh(new T.BoxGeometry(),shared)
    model.userData.rcNode=1
    const holder=new T.Group();holder.add(model)
    holders.set(id,{holder,model})
    return item
  })
  const start=saved=>deviceBank({p,itemHolders:holders,saved,act(){}})
  const a=start()
  a.patch(a.records.get('a'),{power:true})
  a.update(1,500)
  assert.ok(holders.get('a').model.material.emissiveIntensity>1)
  assert.equal(holders.get('b').model.material.emissiveIntensity,0)
  const snapshot=a.snapshot()
  a.dispose()
  assert.equal(holders.get('a').model.material,shared)
  p.items[1].interaction.power=true
  const b=start(snapshot)
  assert.equal(b.records.get('a').state.power,true)
  assert.equal(b.records.get('b').state.power,true)
  b.dispose()
})
test('体验快照写回只包含协议字段，旧项目保持兼容',()=>{
  const p=project()
  validateProject(p)
  const nav=navigation(visualModel(p)),doors={[nav.doors[0].id]:true}
  writeExperience(p,{units:{},settings:Object.fromEntries(p.rooms.map(r=>[r.id,mood('观影')])),doors,nav,night:true,show:false,rotate:true})
  validateProject(p)
  assert.equal(p.rooms[0].openings[0].experience.open,true)
  assert.equal(p.rooms[0].experience.k,2600)
  p.rooms[0].experience.bad=1
  assert.throws(()=>validateProject(p))
})

test('灶具点火、油烟机照明、厨房龙头与中央空调出风口统一按名称识别',()=>{
  assert.equal(identify({name:'灶台地柜'}),'hob')
  assert.equal(identify({name:'嵌入式燃气灶'}),'hob')
  assert.equal(identify({name:'吊柜油烟机'}),'hood')
  assert.equal(identify({name:'水槽台面柜'}),'faucet')
  assert.equal(identify({name:'水槽台面柜（含洗碗机）'}),'dishwasher')
  assert.equal(identify({name:'中央空调线性出风口'}),'ac')
  const dish={name:'嵌入式洗碗机',size:[.6,.9,.6]};dish._model=itemModel(dish)
  assert.equal(applianceModel(dish),null,'嵌入式洗碗机沿用木门板造型')
  assert.equal(itemModel(dish).filter(v=>builtInMotion(dish,v)).length,2,'门板与拉手一起下翻')
  assert.ok(!itemModel({name:'水槽台面柜',size:[1,.9,.6]}).some(v=>v.material==='steel'&&v.size[1]>.5),'单独水槽柜不再画洗碗机门板')
  for(const [name,size,hidden] of [['灶台地柜',[1.5,.9,.6],'fire'],['吊柜油烟机',[1.5,.75,.36]],['中央空调线性出风口',[1.6,.03,.14],'air']]) {
    const item={name,size}
    assert.equal(applianceModel(item),null,name+' 保留原有造型')
    const g=procedural(item)
    assert.ok(g.userData.device,name)
    const lit=()=>{let on=0;g.traverse(o=>{if(o.visible&&(o.isLight?o.intensity>0:o.material?.emissive?.getHex()>0||o.material?.opacity>0&&o.material?.isMeshBasicMaterial)) on++});return on}
    g.userData.device.update({power:false,level:80},0,.1,0)
    const off=lit()
    g.userData.device.update({power:true,level:80},0,.1,900)
    assert.ok(lit()>off,name+' 开启后有可见效果')
  }
})

test('烟灶联动：点火时同房间烟机自动开启，熄火不关烟机，别的房间不受影响',()=>{
  const hob={id:'h',room:'k',name:'灶台地柜'},hood={id:'o',room:'k',name:'吊柜油烟机'},other={id:'x',room:'b',name:'油烟机'}
  const items=[hob,hood,other]
  assert.deepEqual(linkedDevices(items,hob,{power:true}),[hood])
  assert.deepEqual(linkedDevices(items,hob,{power:false}),[])
  assert.deepEqual(linkedDevices(items,hob,{level:50}),[])
  assert.deepEqual(linkedDevices(items,hood,{power:true}),[])
})

test('关机场景亮度为零时可从投影机恢复画面，手动亮度保留',()=>{
  const item={id:'screen',room:'cinema',name:'影音投影墙',size:[3,2,.3],interaction:{type:'tv',power:false,level:0}}
  item._model=itemModel(item)
  const mount={id:'projector',room:item.room,name:'吊装投影机',size:[.35,.32,.3]}
  const p={rooms:[{id:item.room}],items:[item,mount]}
  const model=procedural(item),holder=new T.Group(),lens=new T.Group()
  const itemHolders=new Map([[item.id,{holder,model}],[mount.id,{holder:lens}]])
  const bank=deviceBank({p,itemHolders,texture:new T.Texture(),act:(_,key)=>bank.patch(bank.records.get(key.slice(5)),{power:true})})
  const r=bank.records.get(item.id)
  bank.update(.1,0)
  lens.userData.use()
  bank.update(.1,1)
  assert.equal(r.state.level,80)
  assert.ok(model.children.some(c=>c.material?.map&&c.material.color.r>0))
  bank.patch(r,{level:35,power:false})
  bank.patch(r,{power:true})
  assert.equal(r.state.level,35)
  bank.dispose()
  assert.equal(lens.userData.use,undefined)
})
