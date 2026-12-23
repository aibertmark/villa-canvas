import { node,action,field,select,number,dialog,shape,map,saveSvg,csv } from './review-panel.js'
import { formatLevel,roomLevel,roomCentroid } from './geometry.js'
import { accessibleRoute,linkKeys,linkFields,linkIssues,activities,stairFields,fireFields,buildingReport,
  holePattern,fabrication,signature,machiningFields } from './detail.js'

function line(form,title,value='') {
  const input=field(form,title,node('input'))
  input.maxLength=100
  input.value=value
  return input
}
function numeric(form,title,value,max=100000,min=0) {
  const input=number(form,title,value??'',min,max)
  input.step='any'
  return input
}
function grid(parent) {
  const section=node('section')
  parent.append(section)
  return section
}
function table(parent,rows) {
  const t=node('table')
  for (const row of rows) {
    const tr=node('tr')
    for (const v of row) tr.append(node('td',v))
    t.append(tr)
  }
  parent.append(t)
}
function apply(change,p,fn) {
  change(()=>{p.version=2;fn()})
}
function report(download,name,rows) {
  download(name+'.csv',csv(rows),'text/csv;charset=utf-8')
}
export { detailIssues } from './detail.js'

export function accessDialog(p,change,download) {
  const {form,view}=dialog('跨层无障碍通行')
  const roomList=p.rooms.map(r=>[r.id,formatLevel(roomLevel(r))+' · '+r.name])
  const links=p.links||[]
  const from=select(form,'出发房间',roomList), to=select(form,'到达房间',roomList)
  from.value=links[0]?.a||from.value
  to.value=links.at(-1)?.b||p.rooms.find(r=>roomLevel(r)!==roomLevel(p.rooms[0]))?.id||from.value
  const opened=select(form,'柜门状态',[['0','关闭'],['1','全部展开']])
  function route() {
    form.hidden=false
    view.replaceChildren()
    const tools=grid(view)
    tools.append(action('新增跨层连接',()=>edit()))
    links.forEach(l=>tools.append(action('编辑 '+l.name,()=>edit(l))))
    view.append(node('p','按项目净宽目标 '+(p.review?.width??800)+' mm 试算。仅纳入有核查依据的电梯或单段坡道，普通楼梯不参与。水平起终点自动选取。'))
    if (from.value===to.value) return view.append(node('p','请选不同房间。'))
    const result=accessibleRoute(p,from.value,to.value,opened.value==='1')
    if (!result.steps.length) {
      for (const reason of result.reasons) view.append(node('p',reason))
      return
    }
    view.append(node('strong','找到候选路径 · 最窄估算 '+Math.min(...result.steps.map(s=>s.width))+' mm'))
    tools.append(action('导出跨层路线',()=>report(download,'accessible',[
      ['路段','估算或录入净宽 mm','水平路径 m'],...result.steps.map(s=>[s.label,s.width,s.route?.length.toFixed(2)??'跨层'])])))
    for (const step of result.steps) {
      view.append(node('h3',step.label+' · '+step.width+' mm'))
      const r=step.route
      if (!r) continue
      const {svg,poly}=map(view,r.bounds)
      r.areas.forEach(q=>poly(q,'#fafaf5'))
      r.solids.forEach(q=>poly(q,'#a2afa7'))
      shape(svg,'polyline',{points:r.path.join(' '),fill:'none',stroke:'#08735b','stroke-width':.07})
      r.ends.forEach(([cx,cy],k)=>shape(svg,'circle',{cx,cy,r:.1,fill:k?'#bd5729':'#174f40'}))
    }
    view.append(node('p','绿点出发，橙点到达。网格与实测参数联合初筛，不模拟实际轮椅转弯、门扇时序或消防疏散。'))
  }
  function edit(original) {
    const l=original||{a:from.value,b:to.value}
    form.hidden=true
    view.replaceChildren()
    const header=grid(view)
    const name=line(header,'连接名称',l.name)
    name.maxLength=80
    const kind=select(header,'连接类型',[['lift','新建或扩建电梯'],['retrofit','既有改建电梯'],['ramp','单段轮椅坡道']])
    kind.value=l.type||'lift'
    const controls=grid(view), inputs={}
    for (const [key,point,label] of [['a','start','一端'],['b','end','另一端']]) {
      const room=select(controls,label+'房间',roomList)
      room.value=l[key]
      const x=numeric(controls,label+' X 米',0,1000,-1000),z=numeric(controls,label+' Z 米',0,1000,-1000)
      function center(v) { [x.value,z.value]=v.map(n=>+n.toFixed(4)) }
      const auto=()=>center(roomCentroid(p.rooms.find(r=>r.id===room.value)))
      if (l[point]) center(l[point]); else auto()
      room.onchange=auto
      inputs[key]={room,x,z,point}
    }
    view.append(node('p','停靠点使用平面全局坐标，默认房间中心。电梯取候梯回转中心，坡道取平台点。各尺寸填两端最不利值。'))
    const dims=grid(view), meta=grid(view)
    const source=line(meta,'现场或图纸依据',l.source)
    const verified=select(meta,'现场条件',[['0','待核'],['1','已核实']])
    verified.value=l.verified?'1':'0'
    const tip=node('p')
    view.append(node('p','按 GB 55019-2021 第 2.3、2.6 节部分数值保守筛查。坡道按常规公共通行条件，未采用受限坡度例外。请另核扶手、平台占用、门槛过渡及适用性。'),tip)
    const fields={}
    function draw() {
      dims.replaceChildren()
      for (const k of linkKeys(kind.value)) fields[k]=numeric(dims,linkFields[k],fields[k]?.value??l[k])
    }
    draw()
    kind.onchange=draw
    for (const part of [controls,dims,header]) part.oninput=()=>{verified.value='0'}
    const actions=grid(view)
    actions.append(action('返回路线',route),action('应用并保存连接',()=>{
      if (!name.value.trim() || inputs.a.room.value===inputs.b.room.value) return tip.textContent='请填写名称并选择不同房间。'
      for (const el of view.querySelectorAll('input')) if (!el.reportValidity()) return
      const link={id:l.id||'link_'+crypto.randomUUID(),name:name.value.trim(),type:kind.value,verified:verified.value==='1'}
      if (source.value.trim()) link.source=source.value.trim()
      for (const [k,{room,x,z,point}] of Object.entries(inputs)) {
        link[k]=room.value
        link[point]=[+x.value,+z.value]
      }
      for (const k of linkKeys(link.type)) link[k]=+fields[k].value
      if (!original && links.length>=24) return tip.textContent='最多 24 条连接'
      apply(change,p,()=>{if(original) links[links.indexOf(original)]=link; else links.push(link);p.links=links})
      route()
    }))
    if (original) actions.append(action('删除连接',()=>{
      if (confirm('移除该跨层连接？')) {apply(change,p,()=>links.splice(links.indexOf(original),1));route()}
    }))
  }
  form.onchange=route
  route()
}

export function buildingDialog(p,change,download) {
  const {form,view}=dialog('结构与消防复核 · 中国住宅')
  const v=p.building||{}
  form.append(node('p','按既有城市住宅装修与住宅单元分别初筛。请使用结构设计文件和整栋建筑消防图，户内通行距离不能代替疏散距离。'))
  view.append(node('h3','结构改造与资料'))
  const struct=grid(view),controls={}
  for (const [k,title] of Object.entries(activities)) {
    const s=select(struct,title,[['unknown','待核'],['yes','是'],['no','否']])
    s.value=v[k]||'unknown'
    controls[k]=s
  }
  view.append(node('h3','住宅单元安全出口'))
  const fire=grid(view)
  for (const [k,title] of Object.entries(fireFields)) {
    const input=numeric(fire,title,v[k],k==='exits'?1000:1e7)
    input.required=false
    if (k==='exits') input.step='1'
    controls[k]=input
  }
  const stairs=node('details')
  stairs.append(node('summary','室内疏散楼梯与屋面条件'))
  view.append(stairs)
  const group=grid(stairs)
  for (const [k,title] of Object.entries(stairFields)) {
    const s=select(group,title,[['unknown','待核'],['yes','是'],['no','否']])
    s.value=v[k]||'unknown'
    controls[k]=s
  }
  const source=line(grid(view),'图号、版本或审查依据',v.source)
  const result=node('article')
  view.append(result)
  function update() {
    result.replaceChildren()
    const record={}
    for (const [k,input] of Object.entries(controls)) {
      if (!input.checkValidity()) return result.append(node('p','请检查数值范围'))
      if (input.value!=='') record[k]=input.type==='number'?+input.value:input.value
    }
    if (source.value.trim()) record.source=source.value.trim()
    const rows=buildingReport(record)
    table(result,[['依据','初筛与复核事项'],...rows])
    result.append(node('p','仅核对部分禁止事项、文件、出口数量及室内楼梯部分条件。未计算承载力、抗震性能、耐火等级或疏散能力，不能作为审批或开工结论。'))
    grid(result).append(action('应用并保存审查记录',()=>{
      apply(change,p,()=>{p.building=record})
      result.append(node('p','已应用。'))
    }),action('导出审查表',()=>report(download,'building',[
      ['依据',record.source||'待补'],...Object.entries({...activities,...stairFields,...fireFields}).map(([k,title])=>[title,({yes:'是',no:'否',unknown:'待核'})[record[k]]??record[k]??'待测']),...rows])))
  }
  view.oninput=update
  update()
}

export function shopDialog(p,change,download) {
  const {form,view}=dialog('五金与板件加工')
  const items=(p.items||[]).filter(i=>i.cabinet)
  if (!items.length) return view.append(node('p','先在「柜体开启与节点」中应用柜体设置。'))
  const pick=select(form,'柜体',items.map(i=>[i.id,p.rooms.find(r=>r.id===i.room).name+' · '+i.name]))
  function load(reset=false) {
    view.replaceChildren()
    const item=items.find(i=>i.id===pick.value)
    const m=structuredClone(!reset && item.shop || {edge:1,gap:0,side:0,bottom:0,depth:0,height:0,holes:[],edges:{},signature:signature(item)})
    if (m.signature!==signature(item)) {
      view.append(node('p','尺寸或柜体设置已变化。旧孔位已暂停导出，重配并应用后覆盖旧记录。'),action('重新配置',()=>load(true)))
      return
    }
    const drawer=item.cabinet.type==='drawer'
    view.append(node('p','以 A 面左上角为统一原点，X 沿第一尺寸向右，Y 沿第二尺寸向下。B 面也用 A 面投影坐标。单件编号独立，不自动镜像。'))
    if (drawer) view.append(node('p','单抽箱按侧板包前后板、底板外贴计算。请按导轨图填写预留和抽箱外尺寸。'))
    const sizes=grid(view)
    const source=line(sizes,'厂家型号及图纸版本',m.source)
    const dims={}
    for (const [k,title] of Object.entries(machiningFields)) if (drawer || k==='edge') dims[k]=numeric(sizes,title,m[k],10000)
    const bar=grid(view)
    const parts=select(bar,'板件编号',fabrication(item,m).parts.map(q=>[q.id,q.id]))
    const checks=['左','右','上','下'].map(side=>{
      const input=field(bar,side+'封边',node('input'))
      input.type='checkbox'
      return input
    })
    const holes=grid(view)
    const face=select(holes,'钻孔面',[['A','A'],['B','B']])
    const point={}
    for (const [k,label] of [['x','X mm'],['y','Y mm'],['d','孔径 mm'],['depth','深度 mm']]) point[k]=numeric(holes,label,'',100000,k==='x'||k==='y'?0:.01)
    const batch=node('details')
    batch.append(node('summary','批量孔位模板 · 系统孔 / 铰链 / 三合一'))
    view.append(batch)
    const options=grid(batch)
    const template=select(options,'孔位模板',[['system','32 mm 系统孔'],['hinge','35 mm 铰链杯与固定孔'],['cam','三合一偏心轮与预埋孔']])
    const axis=select(options,'排列方向',[['y','沿 Y'],['x','沿 X']])
    const count=numeric(options,'组数',4,128,1)
    count.step='1'
    const params=grid(batch), message=node('p')
    batch.append(message)
    function configure() {
      params.replaceChildren()
      const type=template.value
      const values={}
      if(type!=='system') values.pitch=numeric(params,'组距 mm',type==='cam'?128:200,10000,.1)
      if(type==='hinge') {
        values.spacing=numeric(params,'固定孔间距',45,500,.01)
        values.offset=numeric(params,'垂直排列轴偏移',-9.5,500,-500)
      }
      if(type==='cam') {
        values.mate=select(params,'配合板',fabrication(item,m).parts.map(q=>[q.id,q.id]))
        if(values.mate.value===parts.value) values.mate.selectedIndex=1
        values.edge=select(params,'板端进刀边',[['左','左'],['右','右'],['上','上'],['下','下']])
        values.boreD=numeric(params,'横孔径 mm',8,100,.01)
        values.boreDepth=numeric(params,'横孔深 mm',40,10000,.01)
        values.boreZ=numeric(params,'横孔中心距 A 面 mm',9,100,.01)
        values.mateX=numeric(params,'配合孔 X',32)
        values.mateY=numeric(params,'配合孔 Y',32)
      }
      if(type!=='system') {
        values.pilot=numeric(params,'配合孔径',type==='cam'?8:3,100,.01)
        values.pilotDepth=numeric(params,'配合孔深',type==='cam'?10:8,100,.01)
      }
      if(!point.x.value) point.x.value=37
      if(!point.y.value) point.y.value=64
      point.d.value=type==='system'?5:type==='cam'?15:35
      point.depth.value=type==='system'?10:12
      message.textContent='沿用上方板件、面和起始坐标。参数为示例，请按厂家图修改。三合一横孔从扣封边后的基材边起算。'
      params.append(action('校验并批量添加',()=>{
        try {
          const data={part:parts.value,face:face.value,kind:type,axis:axis.value}
          for(const [k,input] of Object.entries({...point,...values,count})) {
            if(!input.reportValidity()) return
            data[k]=(k==='mate'||k==='edge')?input.value:+input.value
          }
          const added=holePattern(data)
          const holes=[...m.holes,...added]
          if(holes.length>256) throw Error('合计不能超过 256 孔')
          const errors=fabrication(item,{...m,holes}).errors
          if(errors.length) throw Error([...new Set(errors)].join(' / '))
          m.holes=holes
          message.textContent='已试排 '+added.reduce((n,h)=>n+(h.bore?2:1),0)+' 孔，点应用加工记录保存。'
          draw()
        } catch(err) {message.textContent=err.message}
      }))
    }
    template.onchange=configure
    batch.ontoggle=()=>{if(batch.open && !params.children.length) configure()}
    const result=node('article')
    view.append(result)
    function draw() {
      result.replaceChildren()
      for (const [k,input] of Object.entries(dims)) {
        if (!input.checkValidity()) return result.append(node('p','请检查尺寸输入。'))
        m[k]=+input.value
      }
      if (source.value.trim()) m.source=source.value.trim()
      else delete m.source
      const data=fabrication(item,m), part=data.parts.find(q=>q.id===parts.value)
      const round=n=>Number(n.toFixed(4))
      const partRows=[['板件','成品 X','成品 Y','厚','左右上下','基材 X','基材 Y','封边长'],...data.parts.map(q=>[q.id,q.x,q.y,q.t,'边 '+q.mask,round(q.coreX),round(q.coreY),q.length])]
      const holeRows=[['板件','面','成品 X','成品 Y','基材 X','基材 Y','孔径','深度','横孔边','入口基材 X','入口基材 Y','距 A 面','横孔径','横孔深'],...data.holes.map(h=>[h.part,h.face,h.x,h.y,round(h.coreX),round(h.coreY),h.d,h.depth,...(h.bore?[h.bore.edge,...h.entry.map(round),h.bore.z,h.bore.d,h.bore.depth]:[])])]
      const actions=grid(result)
      result.append(node('strong',data.errors.join(' / ')||'封边净长 '+round(data.tape/1000)+' m · '+m.holes.reduce((n,h)=>n+(h.bore?2:1),0)+' 孔'))
      const pad=Math.max(part.x,part.y)*.1
      const svg=shape(result,'svg',{xmlns:'http://www.w3.org/2000/svg',viewBox:[-pad,-pad,part.x+pad*2,part.y+pad*2].join(' ')})
      shape(svg,'rect',{x:0,y:0,width:part.x,height:part.y,fill:'#c59157',stroke:'#345249'})
      if (part.coreX>0 && part.coreY>0) shape(svg,'rect',{x:part.left,y:part.up,width:part.coreX,height:part.coreY,fill:'#fcf7eb',stroke:'#345249'})
      shape(svg,'text',{x:0,y:-pad*.28,'font-size':pad*.32},part.id+' '+part.x+' × '+part.y+' mm · A 面投影')
      data.holes.forEach((h,i)=>{
        if (h.part!==part.id) return
        if(h.bore) shape(svg,'line',{x1:h.entry[0]+part.left,y1:h.entry[1]+part.up,x2:h.end[0]+part.left,y2:h.end[1]+part.up,stroke:'#856dcc','stroke-width':h.bore.d})
        shape(svg,'circle',{cx:h.x,cy:h.y,r:h.d/2,fill:h.face==='A'?'#007565':'#bd5321'})
        shape(svg,'text',{x:h.x+h.d/2,y:h.y,'font-size':pad*.26},h.face+(i+1))
      })
      m.holes.forEach((h,i)=>result.append(action('移除 '+(i+1)+' · '+h.part+' '+h.face+' ('+h.x+', '+h.y+') Ø'+h.d+' 深'+h.depth,()=>{m.holes.splice(i,1);draw()})))
      result.append(node('p','单位 mm。封边按成品边长统计，不含损耗。孔位必须来自对应五金图，厂方需核对基准面、避让、刀具与公差。'))
      if (data.errors.length) return
      table(result,partRows)
      if (m.holes.length) table(result,holeRows)
      actions.append(action('应用并保存加工记录',()=>{
        apply(change,p,()=>{item.shop=structuredClone(m)})
        actions.append(node('p','已应用。'))
      }),action('导出加工复核表',()=>report(download,'parts',[[item.name,m.source||'未录孔位','mm','A 面左上原点','封边厚',m.edge],['封边净长 mm',round(data.tape)],...Object.keys(dims).filter(k=>k!=='edge').map(k=>[machiningFields[k],m[k]]),...partRows,...holeRows])),
      action('本件孔位 SVG',()=>saveSvg(svg,'holes',download)))
    }
    function show() {
      const mask=m.edges[parts.value]||'0000'
      checks.forEach((input,i)=>{input.checked=mask[i]==='1'})
      draw()
    }
    parts.onchange=show
    checks.forEach(input=>input.onchange=()=>{
      m.edges[parts.value]=checks.map(i=>+i.checked).join('')
      draw()
    })
    holes.append(action('添加孔位',()=>{
      if (!Object.values(point).every(i=>i.reportValidity())) return
      if (m.holes.length>=256) return result.prepend(node('p','最多 256 孔'))
      const h={part:parts.value,face:face.value}
      for (const k of Object.keys(point)) h[k]=+point[k].value
      m.holes.push(h)
      draw()
    }))
    sizes.oninput=draw
    show()
  }
  pick.onchange=()=>load()
  load()
}
