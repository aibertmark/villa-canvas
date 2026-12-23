import { checks, measures, housingReport, defaults, cabinetDefaults, circulation, cabinetReview, nodeSchedule } from './review.js'
import { footprint, resolveWalls } from './design.js'
import { roomContour, formatLevel,roomLevel, roomElevation, contourBounds } from './geometry.js'

function node(tag,text='') {
  const n=document.createElement(tag)
  n.textContent=text
  return n
}
function action(text,fn) {
  const b=node('button',text)
  b.onclick=fn
  return b
}
function field(parent,title,control) {
  const label=node('label',title)
  control.setAttribute('aria-label',title)
  label.append(control)
  parent.append(label)
  return control
}
function select(parent,title,list) {
  const s=field(parent,title,node('select'))
  for (const [id,name] of list) s.add(new Option(name,id))
  return s
}
function number(parent,title,value,min,max) {
  const input=field(parent,title,node('input'))
  Object.assign(input,{type:'number',required:true,min,max,value})
  return input
}
function dialog(title) {
  const dlg=node('dialog')
  dlg.className='study'
  const head=node('section')
  head.append(node('h2',title),action('关闭',()=>dlg.close()))
  const form=node('section'), view=node('section')
  const status=node('p','点击应用会保存整个项目，包括其他待保存修改。只读示例仅供试算。')
  status.setAttribute('role','status')
  head.append(status)
  dlg.append(head,form,view)
  document.body.append(dlg)
  dlg.onclose=()=>dlg.remove()
  dlg.showModal()
  return {dlg,form,view}
}
function shape(parent,type,attrs,text='') {
  const n=document.createElementNS('http://www.w3.org/2000/svg',type)
  for (const [k,v] of Object.entries(attrs)) n.setAttribute(k,v)
  n.textContent=text
  parent.append(n)
  return n
}
function map(view,bounds) {
  const {x,z,width,depth}=bounds
  const pad=.24
  const svg=shape(view,'svg',{xmlns:'http://www.w3.org/2000/svg',viewBox:[x-pad,z-pad,width+pad*2,depth+pad*2].join(' ')})
  const poly=(pts,fill,stroke='#75847c')=>shape(svg,'polygon',{points:pts.join(' '),fill,stroke,'stroke-width':.014})
  return {svg,poly}
}
function saveSvg(svg,name,download) {
  download(name+'.svg',new XMLSerializer().serializeToString(svg),'image/svg+xml;charset=utf-8')
}
export function csv(rows) {
  return '\ufeff'+rows.map(row=>row.map(value=>{
    const s=String(value)
    return '"'+(/^[\s]*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'
  }).join(',')).join('\r\n')
}

export function routeDialog(project,selected,change,download) {
  const {form,view}=dialog('连续通行复核')
  const rooms=project.rooms.map(r=>[r.id,formatLevel(roomLevel(r))+' · '+r.name])
  const from=select(form,'起点房间',rooms), to=select(form,'终点房间',rooms)
  if (selected) from.value=selected
  const first=project.rooms.find(r=>r.id===from.value)
  to.value=project.rooms.find(r=>r!==first && roomLevel(r)===roomLevel(first) && roomElevation(r)===roomElevation(first))?.id || from.value
  const state=select(form,'柜体状态',[[0,'关闭'],[1,'全部展开']])
  const rules=project.review || defaults
  const width=number(form,'净宽目标 mm',rules.width,100,5000)
  const height=number(form,'净高目标 mm',rules.height,100,5000)
  const sill=number(form,'门槛上限 mm',rules.sill,0,500)
  let anchors=[], pick=-1
  function update() {
    if (![width,height,sill].every(i=>i.checkValidity())) return view.replaceChildren(node('p','请填写有效整数，净宽和净高为 100–5000 mm，门槛为 0–500 mm。'))
    const limits={width:+width.value,height:+height.value,sill:+sill.value}
    const result=circulation(project,from.value,to.value,limits,state.value==='1',anchors)
    view.replaceChildren()
    const tools=node('section')
    view.append(tools)
    for (const [k,name] of ['指定起点','指定终点'].entries()) tools.append(action(pick===k?'请点图中位置':name,()=>{ pick=k; update() }))
    tools.append(action('恢复自动选点',()=>{ anchors=[]; pick=-1; update() }),action('应用并保存目标',()=>{
      change(()=>{ project.version=2; project.review=limits })
      update()
    }))
    view.append(node('p',JSON.stringify(project.review)===JSON.stringify(limits)?'目标已应用。':'试算值，应用后随项目保存。'))
    view.append(node('strong',result.error || ((result.width>=limits.width?'达到目标':'低于目标')+' · 估算最窄 '+result.width+' mm · 路径 '+result.length.toFixed(2)+' m')))
    if (from.value===to.value) view.append(node('p','同室路径请分别点击指定起点和指定终点，再在图中选点。'))
    if (!result.bounds) return
    const {svg,poly}=map(view,result.bounds)
    result.areas.forEach(p=>poly(p,'#fbfaf4'))
    result.solids.forEach(p=>poly(p,'#a2afa7'))
    if (result.path.length) {
      shape(svg,'polyline',{points:result.path.join(' '),fill:'none',stroke:'#007b67','stroke-width':.065})
      shape(svg,'circle',{cx:result.narrow[0],cy:result.narrow[1],r:.10,fill:'#df5822'})
    }
    for (const [i,p] of (result.ends || anchors).entries()) if (p) {
      shape(svg,'text',{x:p[0],y:p[1],fill:'#103f34','font-size':.29,'font-weight':700},i?'终':'起')
    }
    svg.onclick=e=>{
      if (pick<0) return
      const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse())
      anchors[pick]=[p.x,p.y]
      pick=-1
      update()
    }
    view.append(node('p','橙点为路径最窄处。网格 '+Math.round(result.step*1000)+' mm，扣除一步宽度作保守估算。按门洞全开计算，未扣门框。仅检查本层平面，不判断楼梯、坡度或法规合规性。'))
    if (result.path.length) tools.append(action('导出路径图',()=>saveSvg(svg,'path',download)))
  }
  from.onchange=to.onchange=()=>{anchors=[];pick=-1;update()}
  state.onchange=update
  for (const input of [width,height,sill]) input.oninput=update
  update()
}

function detail(view,item,n) {
  const svg=shape(view,'svg',{xmlns:'http://www.w3.org/2000/svg',viewBox:'0 0 780 400'})
  const scale=Math.min(295/n.h,640/(n.w+n.d))
  const rect=(x,y,w,h,fill='#e1d4bb')=>shape(svg,'rect',{x,y,width:w,height:h,fill,stroke:'#253e35','stroke-width':1})
  const label=(x,y,s)=>shape(svg,'text',{x,y,'font-size':14,fill:'#203b32'},s)
  const c=item.cabinet, t=c.board*scale, w=n.w*scale, d=n.d*scale, h=n.height*scale
  const side=110+w
  label(25,24,item.name+' · 立面与侧剖示意（mm）')
  rect(25,50,w,h,'white')
  rect(25,50,t,h)
  rect(25+w-t,50,t,h)
  for (let i=0;i<=c.shelves+1;i++) rect(25+t,50+i*(h-t)/(c.shelves+1),w-2*t,t)
  rect(25,50+h,w,c.plinth*scale,'#a59076')
  rect(side,50,d,h,'white')
  rect(side,50,t,h,'#a6beb0')
  rect(side+d-c.back*scale,50,c.back*scale,h)
  for (let i=0;i<=c.shelves+1;i++) rect(side+t,50+i*(h-t)/(c.shelves+1),n.depth*scale,t)
  label(25,368,'宽 '+n.w+' × 高 '+n.h)
  label(Math.max(side,210),368,'深 '+n.d+' · 内深 '+n.depth+' · 层净高 '+n.clear.toFixed(1))
  label(25,390,'板厚 '+c.board+' · 背板 '+c.back+' · 踢脚 '+c.plinth+' · 缝 '+c.gap+' · 方案复核用')
  return svg
}

export function cabinetDialog(project,change,download) {
  const {form,view}=dialog('柜体开启与节点')
  const items=(project.items || []).filter(i=>i.size).sort((a,b)=>Number(!!b.cabinet)-Number(!!a.cabinet))
  if (!items.length) return view.append(node('p','请先添加独立柜体，或拆解默认家具并录入尺寸。'))
  const selectItem=select(form,'独立家具',items.map(i=>[i.id,project.rooms.find(r=>r.id===i.room).name+' · '+i.name]))
  function load() {
    while (form.children.length>1) form.lastChild.remove()
    const original=items.find(i=>i.id===selectItem.value)
    const room=project.rooms.find(r=>r.id===original.room)
    const c={...cabinetDefaults,...original.cabinet}
    const type=select(form,'开启方式',[['left','左铰'],['right','右铰'],['double','对开'],['drawer','单抽屉']])
    type.value=c.type
    const fields={}
    for (const [k,title,min,max] of [['travel','行程 mm',1,2000],['board','板厚 mm',1,100],['back','背板 mm',1,100],['plinth','踢脚 mm',0,500],['shelves','层板数',0,40],['gap','门缝 mm',0,30]]) fields[k]=number(form,title,c[k],min,max)
    const slider=field(form,'开启进度',node('input'))
    Object.assign(slider,{type:'range',min:0,max:100,value:100})
    const model=resolveWalls(project)
    function update() {
      view.replaceChildren()
      fields.travel.disabled=type.value!=='drawer'
      fields.shelves.disabled=type.value==='drawer'
      if (!Object.values(fields).every(i=>i.checkValidity())) return view.append(node('p','请检查输入范围。'))
      const cabinet={type:type.value}
      for (const [k,input] of Object.entries(fields)) cabinet[k]=input.disabled?c[k]:+input.value
      if (cabinet.type==='drawer') cabinet.shelves=0
      const item={...original,cabinet}
      const n=nodeSchedule(item), check=cabinetReview(model,room,item,+slider.value/100)
      const tools=node('section')
      const apply=action('应用并保存到家具',()=>{
        change(()=>{original.cabinet=cabinet})
        load()
      })
      apply.disabled=!!n.errors.length
      tools.append(apply)
      if (original.cabinet) tools.append(action('移除柜体设置',()=>{if (original.shop && !confirm('同时移除该家具的孔位和封边记录？')) return; change(()=>{delete original.shop;delete original.cabinet;delete original.cabinetState}); load()}))
      view.append(tools,node('p',original.cabinet?'已应用。':'试算中，修改后请点应用。'))
      view.append(node('strong','开启 '+slider.value+'% · '+(check.issues.join(' / ') || '当前范围未发现碰撞')))
      const area=roomContour(room), box=footprint(room,item)
      const {poly}=map(view,contourBounds([...area,...check.polys.flat(),...box]))
      poly(area,'#faf9f5')
      check.blocks.forEach(p=>poly(p,'#a7b4ac'))
      check.swings.forEach(p=>poly(p,'#f2cc9788'))
      poly(box,'#325c50')
      check.polys.forEach(p=>poly(p,check.issues.length?'#dc633a99':'#62bca588'))
      view.append(node('p','深绿为柜体，扇形或矩形表示开启扫掠。柜前为模型局部 +Z。'))
      if (n.errors.length) return
      const drawing=detail(view,item,n)
      const rows=[['部件','长 mm','宽 mm','厚 mm','件数'],...n.rows]
      const table=node('table')
      for (const row of rows) {
        const tr=node('tr')
        row.forEach(v=>tr.append(node('td',v)))
        table.append(tr)
      }
      view.append(table,node('p','按全盖、外贴背板、等距层板估算。抽屉仅计抽面，未计抽箱、封边、铰链、滑轨及连接件。应用后可在体检的「五金与板件加工」中深化，不能直接下料。'))
      tools.append(action('节点 SVG',()=>saveSvg(drawing,'cabinet',download)),action('板件 CSV',()=>download('cabinet.csv',csv([[item.name,'方案估算，未计五金及封边'],...rows]),'text/csv')))
    }
    type.onchange=slider.oninput=update
    Object.values(fields).forEach(i=>i.oninput=update)
    update()
  }
  selectItem.onchange=load
  load()
}

export function housingDialog(project,change,download) {
  const {form,view}=dialog('住宅条文复核 · GB 55038-2025')
  const room=select(form,'关联房间',project.rooms.map(r=>[r.id,r.name]))
  const use=select(form,'复核对象',[['','请选择'],...Object.entries(checks).map(([k,v])=>[k,v[0]])])
  function load() {
    const r=project.rooms.find(r=>r.id===room.value)
    use.value=r.housing?.use || ''
    function draw() {
      view.replaceChildren()
      const info=node('p','中国住宅项目部分条文的数值初筛。请先确认项目适用范围。每间关联一个复核对象，切换后应用会替换原记录。使用完成面实测值，改图后需重新核尺。')
      const link=node('a','查阅公开条文')
      link.href='https://ghzrzyw.beijing.gov.cn/biaozhunguanli/bzzl/202506/P020250609570099619169.pdf#page=7'
      link.target='_blank'
      link.rel='noopener noreferrer'
      view.append(info,link)
      const tools=node('section')
      view.append(tools)
      tools.append(action('导出各房间条文记录',()=>{
        const rows=project.rooms.flatMap(q=>q.housing?housingReport(q.housing).map(i=>[q.name,i.text,q.housing.source || '待补']):[[q.name,'未指定','']])
        download('housing.csv',csv([['房间','条文初筛','依据'],...rows]),'text/csv')
      }))
      if (r.housing) tools.append(action('移除记录',()=>{change(()=>{delete r.housing});load()}))
      if (!use.value) return
      const values=r.housing?.use===use.value?r.housing:{}
      const fields=node('section'), status=node('article')
      view.append(fields,status)
      const inputs={}
      for (const k of Object.keys(checks[use.value][2])) {
        const i=number(fields,measures[k],values[k]??'',0,100000)
        i.required=false
        i.step='any'
        inputs[k]=i
      }
      const source=field(fields,'测量依据或日期',node('input'))
      source.maxLength=100
      source.value=values.source || ''
      function update() {
        const record={use:use.value}
        if (source.value.trim()) record.source=source.value.trim()
        status.replaceChildren()
        for (const [k,i] of Object.entries(inputs)) {
          if (!i.checkValidity()) return status.append(node('p','请检查数值范围'))
          if (i.value!=='') record[k]=+i.value
        }
        for (const i of housingReport(record)) status.append(node('p',i.text))
        status.append(action('应用并保存复核记录',()=>{
          change(()=>{project.version=2;r.housing=record})
          load()
        }))
        if (JSON.stringify(record)===JSON.stringify(r.housing)) status.append(node('p','已应用。'))
      }
      fields.oninput=update
      update()
    }
    use.onchange=draw
    draw()
  }
  room.onchange=load
  load()
}

export {node,action,field,select,number,dialog,shape,map,saveSvg}
