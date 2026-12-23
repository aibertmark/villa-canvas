import {node,action,field,select,number,dialog,shape,map,csv} from './review-panel.js'
import {formatLevel,roomLevel,roomElevation,roomBounds,roomContour,contourBounds,arcPoint,partitionLength} from './geometry.js'
import {arrange,alignShared,serviceReport} from './studio.js'
import {validateProject} from './validate.js'

function roomOptions(p) {
  return p.rooms.map(r=>[r.id,formatLevel(roomLevel(r))+' · '+r.name])
}
function section(parent) {
  const s=node('section')
  parent.append(s)
  return s
}
function value(parent,label,n,min=-100000,max=100000) {
  const i=number(parent,label,n,min,max)
  i.step='any'
  return i
}
function transact(p,commit,dlg,edit) {
  const status=dlg.querySelector('[role=status]')
  try {
    for(const el of dlg.querySelectorAll('input')) if(!el.reportValidity()) return
    const copy=structuredClone(p)
    copy.version=2
    const changes=edit(copy)
    validateProject(copy)
    if(changes && !confirm(changes+'\n确认应用并保存？')) return
    commit(copy)
    dlg.close()
  } catch(e) {status.textContent=e.message}
}
export function batchDialog(p,commit,level) {
  const {dlg,form,view}=dialog('框选与批量编辑')
  const levels=[...new Set(p.rooms.map(roomLevel))]
  const floor=select(form,'楼层',levels.map(l=>[l,formatLevel(l)]))
  if(level!=null) floor.value=level
  function draw() {
    view.replaceChildren()
    const rooms=p.rooms.filter(r=>roomLevel(r)===+floor.value)
    const selected=new Set()
    const {svg,poly}=map(view,contourBounds(rooms.flatMap(roomContour)))
    svg.style.touchAction='none'
    const paths=rooms.map(r=>{
      const path=poly(roomContour(r),'#f7f4eb')
      const b=roomBounds(r)
      shape(svg,'text',{x:b.x+b.width/2,y:b.z+b.depth/2,'text-anchor':'middle','font-size':.25,'pointer-events':'none'},r.name)
      return path
    })
    const label=node('p')
    view.append(label)
    function refresh() {
      paths.forEach((path,i)=>path.setAttribute('fill',selected.has(rooms[i].id)?'#87c9b4':'#f7f4eb'))
      label.textContent='已选 '+selected.size+' 间。点选切换，拖框追加完整房间。副本含独立家具，机电线路和测量依据需重新确认。'
    }
    refresh()
    const rect=shape(svg,'rect',{fill:'#16755933',stroke:'#167559','stroke-width':.025,'pointer-events':'none'})
    const pos=e=>new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse())
    let start
    svg.onpointerdown=e=>{
      start={...{x:pos(e).x,y:pos(e).y},index:paths.indexOf(e.target)}
      svg.setPointerCapture(e.pointerId)
    }
    svg.onpointermove=e=>{
      if (!start) return
      const {x,y}=pos(e)
      for(const [k,v] of Object.entries({x:Math.min(x,start.x),y:Math.min(y,start.y),width:Math.abs(x-start.x),height:Math.abs(y-start.y)})) rect.setAttribute(k,v)
    }
    svg.onpointerup=e=>{
      if (!start) return
      const {x,y}=pos(e)
      if(Math.hypot(start.x-x,start.y-y)<.08) {
        const id=rooms[start.index]?.id
        if(id) selected.has(id)?selected.delete(id):selected.add(id)
      } else for(const r of rooms) if(roomContour(r).every(([u,v])=>u>=Math.min(start.x,x)&&u<=Math.max(start.x,x)&&v>=Math.min(start.y,y)&&v<=Math.max(start.y,y))) selected.add(r.id)
      start=null
      rect.setAttribute('width',0)
      refresh()
    }
    svg.onpointercancel=()=>{start=null;rect.setAttribute('width',0)}
    const bar=section(view)
    bar.append(action('全选',()=>{rooms.forEach(r=>selected.add(r.id));refresh()}),action('清空',()=>{selected.clear();refresh()}))
    const mode=select(bar,'排列方式',[['startX','左对齐'],['endX','右对齐'],['startZ','上对齐'],['endZ','下对齐'],['centerX','水平居中'],['centerZ','垂直居中'],['gapX','水平等距'],['gapZ','垂直等距']])
    const run=edit=>transact(p,commit,dlg,edit)
    bar.append(action('应用并保存排列',()=>run(q=>arrange(q,[...selected],mode.value))))
    const shift=section(view), x=value(shift,'复制偏移 X mm',5000),z=value(shift,'复制偏移 Z mm',0)
    shift.append(action('复制选中房间',()=>run(q=>arrange(q,[...selected],'copy',+x.value/1000,+z.value/1000))))
    const list=rooms.flatMap(r=>(r.openings||[]).map(o=>({r,o})))
    if(list.length) {
      const row=section(view)
      const which=select(row,'原门窗',list.map(({r,o},i)=>[i,r.name+' · '+o.id]))
      const offset=value(row,'新洞口距墙起点 mm',2000,0)
      row.append(action('复制门窗',()=>run(q=>{
        const {r,o}=list[+which.value]
        if(r.geometryLocked) throw Error('房间已锁定')
        q.rooms.find(a=>a.id===r.id).openings.push({...o,id:'op_'+crypto.randomUUID(),offset:+offset.value/1000})
      })))
    }
  }
  floor.onchange=draw
  draw()
}

export function repairDialog(p,commit) {
  const {dlg,form,view}=dialog('一键对齐共墙洞口')
  const source=select(form,'优先保留',roomOptions(p))
  view.append(node('p','以优先房间为准合并同类冲突记录。跨交接点的洞口保持宽度，平移至最近可容纳的相邻墙段。不同类型、已锁定及无可用位置时停止。'))
  view.append(action('预览并对齐',()=>transact(p,commit,dlg,q=>{
    const changes=alignShared(q,source.value)
    if(!changes.length) throw Error('无需调整共墙洞口。')
    return changes.join('\n')
  })))
}

export function geometryDialog(p,commit,selected) {
  const {dlg,form,view}=dialog('圆弧墙、落地窗与楼板洞口')
  const room=select(form,'所属房间或楼层',roomOptions(p))
  if(selected) room.value=selected
  function draw() {
    view.replaceChildren()
    const r=p.rooms.find(v=>v.id===room.value), b=roomBounds(r)
    const walls=(p.walls||[]).filter(w=>w.arc && roomLevel(w)===roomLevel(r))
    const which=select(section(view),'构件',[['new','新增'],...walls.map(w=>[w.id,w.name]),...(r.voids||[]).map(v=>[v.id,v.name])])
    const body=node('article')
    view.append(body)
    function edit() {
      body.replaceChildren()
      const old=walls.find(w=>w.id===which.value)||(r.voids||[]).find(v=>v.id===which.value)
      const head=section(body)
      const kind=select(head,'构件类型',[['arc','圆弧实体墙'],['glass','弧形落地窗'],['void','楼板洞口']])
      if(old) kind.value=old.arc?(old.material==='glass'?'glass':'arc'):'void'
      kind.disabled=!!old
      const name=field(head,'构件名称',node('input'))
      name.value=old?.name||''
      name.maxLength=80
      const box=section(body), preview=node('article')
      body.append(preview)
      const inputs={}
      function fields() {
        box.replaceChildren()
        const hole=kind.value==='void'
        const defs=hole?[['x','左距 mm',200],['z','上距 mm',200],['width','洞宽 mm',800],['depth','洞深 mm',800]]:
          [['cx','圆心全局 X mm',(old?.arc?.center[0]??(b.x+b.width/2))*1000],['cz','圆心全局 Z mm',(old?.arc?.center[1]??(b.z+b.depth/2))*1000],['radius','半径 mm',(old?.arc?.radius??1)*1000],['start','起始角 °',old?.arc?.start??0],['sweep','顺时针扫角 °',old?.arc?.sweep??90],['height','高度 mm',(old?.height??r.height)*1000],['thickness','厚度 mm',(old?.thickness??(kind.value==='glass'?.024:.12))*1000]]
        for(const [k,label,n] of defs) inputs[k]=value(box,label,hole&&old?old[k]*1000:n,-1e6,1e6)
        update()
      }
      function object() {
        const mm=k=>+inputs[k].value/1000
        const obj={...old,id:old?.id||'part_'+crypto.randomUUID(),name:name.value.trim()||kind.selectedOptions[0].text}
        if(kind.value==='void') return {...obj,x:mm('x'),z:mm('z'),width:mm('width'),depth:mm('depth')}
        const arc={center:[mm('cx'),mm('cz')],radius:mm('radius'),start:+inputs.start.value,sweep:+inputs.sweep.value}
        return {...obj,level:roomLevel(r),elevation:roomElevation(r),a:arcPoint(arc,0),b:arcPoint(arc,1),arc,height:mm('height'),thickness:mm('thickness'),material:kind.value==='glass'?'glass':old?.material||r.finishes.wall}
      }
      function update() {
        preview.replaceChildren()
        const obj=object(),{svg,poly}=map(preview,b)
        poly(roomContour(r),'#f5efe0')
        if(obj.arc) {
          const a=obj.arc
          if(a.radius>0) shape(svg,'path',{d:'M'+obj.a+' A'+a.radius+' '+a.radius+' 0 '+Number(Math.abs(a.sweep)>180)+' '+Number(a.sweep>0)+' '+obj.b,stroke:obj.material==='glass'?'#287cb6':'#345',fill:'none','stroke-width':Math.max(.03,obj.thickness)})
          preview.append(node('p','弧长 '+partitionLength(obj).toFixed(3)+' m。圆心为全局坐标，正角顺时针，按独立构件计量。'))
        } else {
          shape(svg,'rect',{x:b.x+obj.x,y:b.z+obj.z,width:Math.max(0,obj.width),height:Math.max(0,obj.depth),fill:'white',stroke:'#bc5734','stroke-width':.04})
          preview.append(node('p','相对房间包围盒左上角定位。洞口只扣本层楼板和地面，须另核结构与防护。'))
        }
      }
      box.oninput=update
      kind.onchange=fields
      fields()
      function apply(remove) {
        transact(p,commit,dlg,q=>{
          const host=q.rooms.find(v=>v.id===r.id)
          if(host.geometryLocked) throw Error('请先核对并解锁房间')
          const list=kind.value==='void'?(host.voids??=[]):(q.walls??=[])
          if(old) list.splice(list.findIndex(v=>v.id===old.id),1)
          if(!remove) list.push(object())
          if(remove) return '删除 '+old.name
        })
      }
      head.append(action('应用并保存构件',()=>apply(false)))
      if(old) head.append(action('删除构件',()=>apply(true)))
    }
    which.onchange=edit
    edit()
  }
  room.onchange=draw
  draw()
}

export function servicesDialog(p,commit,download) {
  const {dlg,form,view}=dialog('暖通与排水标高')
  const room=select(form,'机电房间',roomOptions(p))
  function draw() {
    view.replaceChildren()
    const r=p.rooms.find(q=>q.id===room.value)
    view.append(node('p','试算值需按设备图修改。长度单位 mm，点位相对房间左上角，排水标高相对完成面。'))
    const groups={}
    for (const [key,title,labels] of [
      ['air','中央空调与吊顶',[['x','室内机 X',600],['z','室内机 Z',600],['vx','风口 X',1000],['vz','风口 Z',800],['drop','吊顶下返',300],['unit','机身高度',220],['clearance','安装检修预留',100],['duct','管高',160],['insulation','单侧保温',20],['vent','风口箱高',200]]],
      ['drain','地漏与沉箱',[['x','地漏 X',500],['z','地漏 Z',500],['length','水平管长',2000],['slope','设计坡度 %',1],['start','起点管顶',-80],['outlet','接驳管顶',-100],['diameter','管外径',50],['grate','地漏篦面',-5],['recess','沉箱深度',250]]]
    ]) {
      const toggle=field(section(view),title,node('input'))
      toggle.type='checkbox'
      toggle.checked=!!r.services?.[key]
      const area=section(view), inputs={}
      for(const [id,label,n] of labels) inputs[id]=value(area,label,r.services?.[key]?.[id]??n)
      groups[key]={area,toggle,inputs}
    }
    const status=node('article')
    view.append(status)
    function update() {
      const services={}
      status.replaceChildren()
      for(const [key,{area,toggle,inputs}] of Object.entries(groups)) {
        area.hidden=!toggle.checked
        if(toggle.checked) services[key]=Object.fromEntries(Object.entries(inputs).map(([k,i])=>[k,+i.value]))
      }
      const rows=serviceReport({...r,services})
      for(const row of rows) status.append(node('p',(row.risk?'⚠ ':'')+row.name+' · '+row.description))
      status.append(node('p','按同一吊顶分区的垂直空间与单段管线计算。目标坡度由项目指定。'))
      const bar=section(status)
      bar.append(action('应用并保存机电参数',()=>transact(p,commit,dlg,q=>{q.rooms.find(i=>i.id===r.id).services=services})),
        action('导出机电复核表',()=>download('services.csv',csv([['房间','项目','计算结果','状态'],...rows.map(row=>[r.name,row.name,row.description,row.risk?'需复核':'试算'])]),'text/csv')))
    }
    view.oninput=update
    update()
  }
  room.onchange=draw
  draw()
}
