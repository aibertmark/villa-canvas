import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {z} from 'zod'
import {catalog,actions,sounds,deviceTypes,deviceInfo,checkConfig,moods,identify,stateFor,setState,sceneState,supported,stamp,nodeList,recommend,linkedDevices} from '../src/interactions.js'
import {mood} from '../src/walk.js'
import {find,findRoom} from './describe.mjs'

const name=z.string().min(1).max(80)
const toggle=z.boolean().optional()
const percent=z.number().int().min(0).max(100).optional()
const state={power:toggle,open:toggle,level:percent}
const sceneRule=z.strictObject({scene:z.enum(moods),...state})
const binding=z.strictObject({
  node:z.number().int().min(-1).max(49999).describe('GLB 默认场景节点编号，-1 为整体'),
  action:z.enum(actions),axis:z.enum(['x','y','z']),trigger:z.enum(['power','open']),
  amount:z.number().min(-1440).max(1440).describe('旋转角度、每秒角度、平移米数或发光强度'),
  pivot:z.array(z.number().min(-100).max(100)).length(3).optional().describe('节点局部转轴原点 [x,y,z]'),
  color:z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()
})
export function inventory(p) {
  return {templates:Object.values(catalog),actions,sounds,scenes:moods,experience:p.experience||{},
    devices:(p.items||[]).map(deviceInfo),rooms:p.rooms.map(r=>({room:r.id,name:r.name,environment:r.experience||{},
      doors:(r.openings||[]).filter(o=>o.kind==='door').map(o=>({id:o.id,...o.experience}))})),
    note:'项目配置与已写回的状态。浏览器临时操作和本地视频文件不在项目中。默认软装先用 rc_edit_furniture 的 unpack_defaults 拆分。'}
}
async function inspectAsset(store,asset) {
  if(!asset) return []
  const {source,assets}=await store.view()
  if(!assets.has(asset)||!/^[-a-zA-Z0-9_]+\.gl(?:b|tf)$/i.test(asset)) throw Error('请先将模型保存为本项目的家具资产')
  return nodeList(await readFile(path.join(store.root,source,'assets',asset)))
}
function applyState(item,patch) {
  if(item.cabinet) {
    if(patch.open===undefined||patch.level!==undefined||patch.power!==undefined) throw Error('定制柜只支持 open')
    item.cabinetState=stamp({open:patch.open})
    return
  }
  item.interaction=stamp({...item.interaction,...setState(item,stateFor(item),patch)})
}
export function interactionTools(store,{define,edit,common,readOnlyHint,itemOf}) {
  const write=Object.keys(common)
  define('rc_get_interactions',{
    title:'设备目录、模板和模型节点',annotations:readOnlyHint,
    description:'读取项目内设备、房间环境、交互模板和场景。指定 item 时返回该模型默认场景的节点编号、名称和建议绑定。配置模型前先检查节点。',
    shape:{item:name.optional(),room:name.optional(),scheme:common.scheme,offset:z.number().int().min(0).max(50000).optional()},
    run:async args=>{
      const {project:p}=await store.view(args.scheme)
      if(args.item) {
        const item=itemOf(p,args.item),nodes=await inspectAsset(store,item.asset),start=args.offset||0
        return {...deviceInfo(item),nodeCount:nodes.length,nodes:nodes.slice(start,start+200),suggestions:recommend(nodes,identify(item))}
      }
      const out=inventory(p)
      if(args.room) {
        const r=findRoom(p,args.room)
        out.rooms=out.rooms.filter(x=>x.room===r.id)
        out.devices=out.devices.filter(x=>x.room===r.id)
      }
      return out
    }
  })
  define('rc_configure_device',{
    title:'设备交互与节点绑定',shared:write,
    description:'配置模板、声音、动画绑定及五种场景下的设备规则。bindings 和 scenes 分别整组替换，传空数组清除。执行前可 dryRun。',
    shape:{item:name,type:z.enum(deviceTypes).optional(),sound:z.enum(sounds).optional(),bindings:z.array(binding).max(24).optional(),
      scenes:z.array(sceneRule).max(5).optional(),...state,...common},
    actions:{
      configure:{about:'更新指定属性。type 为 none 时停用交互',need:['item'],may:['type','sound','bindings','scenes',...Object.keys(state)],run:args=>edit(args,async p=>{
        const item=itemOf(p,args.item)
        if(item.cabinet) throw Error('定制柜用 rc_control_devices 控制')
        const c={...item.interaction}
        if(args.type==='none') {
          if(['sound','bindings','scenes',...Object.keys(state)].some(k=>args[k]!==undefined)) throw Error('停用时不接受动作')
          item.interaction=stamp({type:'none'})
        } else {
          for(const k of ['type','sound','bindings',...Object.keys(state)]) if(args[k]!==undefined) c[k]=args[k]
          if(args.scenes) {
            c.scenes={}
            for(const {scene,...patch} of args.scenes) {
              if(c.scenes[scene]||!Object.keys(patch).length) throw Error('场景规则重复或为空')
              c.scenes[scene]=patch
            }
          }
          item.interaction=stamp(c)
          if(!supported(item)) throw Error('未识别设备，请指定 type')
          checkConfig(item,c.bindings?.length?await inspectAsset(store,item.asset):undefined)
        }
        return {device:deviceInfo(item)}
      })},
      auto_bind:{about:'按模型零件名称生成绑定，覆盖原绑定',need:['item'],may:['type'],run:args=>edit(args,async p=>{
        const item=itemOf(p,args.item)
        const nodes=await inspectAsset(store,item.asset),type=args.type||identify(item)
        const bindings=recommend(nodes,type)
        if(!bindings.length) throw Error('未找到可识别的零件，请手工绑定')
        item.interaction=stamp({...item.interaction,type,bindings})
        return {device:deviceInfo(item)}
      })},
      reset:{about:'清除配置，恢复名称识别',need:['item'],run:args=>edit(args,p=>{
        const item=itemOf(p,args.item)
        delete item.interaction;delete item.cabinetState
        return {device:deviceInfo(item)}
      })}
    }
  })
  define('rc_control_devices',{
    title:'逐件或成组控制虚拟设备',
    description:'按家具 ID 设置 power、open 和 level。支持同类设备独立控制。定制柜仅支持 open。灶具点火时同房间油烟机自动开启（烟灶联动），本批已显式指定的烟机除外。整批校验后同时保存，dryRun 可预演。仅控制虚拟项目。',
    shape:{commands:z.array(z.strictObject({item:name,...state})).min(1).max(512),...common},
    run:args=>edit(args,p=>{
      const seen=new Set()
      const devices=args.commands.map(({item:id,...patch})=>{
        if(seen.has(id)||!Object.keys(patch).length) throw Error('设备重复或没有控制参数')
        seen.add(id)
        const item=itemOf(p,id)
        applyState(item,patch)
        return deviceInfo(item)
      })
      const linked=[]
      for(const {item:id,...patch} of args.commands) for(const hood of linkedDevices(p.items||[],itemOf(p,id),patch)) {
        if(seen.has(hood.id)||stateFor(hood).power) continue
        seen.add(hood.id)
        applyState(hood,{power:true})
        linked.push(deviceInfo(hood))
      }
      return {devices,...(linked.length?{linked,note:'烟灶联动：已同时开启同房间油烟机'}:{})}
    })
  })
  const env={main:percent,down:percent,cove:percent,k:z.number().int().min(2000).max(6500).optional(),curtain:toggle,sheer:toggle,window:toggle,tv:toggle,ac:toggle,fridge:toggle,bar:toggle}
  const options={night:toggle,show:toggle,rotate:toggle,autoTour:toggle}
  function patch(target,args,keys) {
    const values=Object.fromEntries(keys.filter(k=>args[k]!==undefined).map(k=>[k,args[k]]))
    if(!Object.keys(values).length) throw Error('缺少状态参数')
    target.experience=stamp({...target.experience,...values})
    return {experience:target.experience}
  }
  define('rc_set_experience',{
    title:'场景联动与漫游设置',shared:write,
    description:'调整房间灯光、窗帘、样件、房门和导览设置。room 中 tv/ac/fridge/bar 控制体验样件，独立家具用 rc_control_devices。视频文件、全屏、音频授权和头显连接仅在浏览器内选择。',
    shape:{room:name.optional(),wall:name.optional(),opening:name.optional(),scene:z.enum(moods).optional(),open:toggle,sliding:toggle,...options,...env,...common},
    actions:{
      scene:{about:'全屋或指定房间应用预设和设备自定义规则。仅全屋会修改昼夜',need:['scene'],may:['room'],run:args=>edit(args,p=>{
        const rooms=args.room?[findRoom(p,args.room)]:p.rooms
        for(const r of rooms) r.experience=stamp(mood(args.scene))
        if(!args.room) p.experience=stamp({...p.experience,night:['睡眠','观影','回家'].includes(args.scene)})
        const devices=[]
        for(const i of p.items||[]) if(rooms.some(r=>r.id===i.room)&&supported(i)) {
          applyState(i,sceneState(i,args.scene));devices.push(deviceInfo(i))
        }
        if(args.scene==='离家') for(const r of [...rooms,...(args.room?[]:p.walls||[])]) for(const o of r.openings||[]) if(o.kind==='door') o.experience=stamp({...o.experience,open:false})
        return {scene:args.scene,rooms:rooms.map(r=>r.id),devices}
      })},
      room:{about:'设置本房间灯光百分比、色温 K、帘和窗开合',need:['room'],may:Object.keys(env),run:args=>edit(args,p=>patch(findRoom(p,args.room),args,Object.keys(env)))},
      door:{about:'指定 room 或独立墙 wall 及门洞编号，设置开合和推拉',need:['opening'],may:['room','wall','open','sliding'],run:args=>edit(args,p=>{
        if(!!args.room===!!args.wall) throw Error('必须只指定 room 或 wall 之一')
        const host=args.room?findRoom(p,args.room):find(p.walls,args.wall,'独立墙')
        const o=find(host.openings,args.opening,'洞口')
        if(o.kind!=='door') throw Error('请指定门洞')
        return patch(o,args,['open','sliding'])
      })},
      options:{about:'夜景、显示体验样件、地图旋转、进入后自动导览',may:Object.keys(options),run:args=>edit(args,p=>patch(p,args,Object.keys(options)))}
    }
  })
}
