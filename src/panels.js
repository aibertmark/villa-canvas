import { $, button, el, pressed, select } from './dom.js'

export const SURFACE_NAMES = { floor: '地面', wall: '墙面', wood: '木饰面' }
export const ROUTE_NAMES = { water: '给排水', power: '强电', light: '照明', network: '弱电' }

/** 侧栏里的每个工具：标题、顶栏按钮，以及收在「更多」里时显示的短名。 */
export const TOOLS = {
  review: { title: '设计体检与预算', opener: '#review' },
  edit: { title: '平面图与户型编辑', opener: '#edit' },
  finish: { title: '材质与墙面配色', opener: '#materials' },
  furniture: { title: '软装家具与 3D 模型', opener: '#furniture' },
  photo: { title: '照片级画面', opener: '#photo' },
  calibrate: { title: '测绘尺寸联动校正', opener: '#calibrate', more: '校尺' },
  lines: { title: '水电三维管路示意', opener: '#lines', more: '水电' },
  budget: { title: 'AI 装修预算', opener: '#budget', more: '预算' },
  cad: { title: 'CAD 施工图中心（含水电）', opener: '#cad', more: '施工图' },
  blender: { title: 'Blender 3D 建模与 MCP', opener: '#blender', more: 'Blender' },
  render: { title: '渲染中心与效果图画廊', opener: '#render', more: '渲染' }
}

/** 顶栏按钮与侧栏标题跟随当前工具。没有工具时标题显示房间名。 */
export function reflectTool(tool, roomName) {
  for (const [id, { opener }] of Object.entries(TOOLS)) pressed($(opener), id === tool)
  const { title = roomName, more } = TOOLS[tool] ?? {}
  $('#heading').textContent = title
  const menu = $('#tools-more-btn')
  menu.textContent = more ? `更多·${more} ▾` : '更多 ▾'
  pressed(menu, more)
  $('.work').classList.toggle('open', tool !== '')
  $('aside').inert = tool === ''
}

/** 画面底部的操作提示。 */
export function usageHint({ tool, planar, inRoom, tracing }) {
  if (tool === 'edit') return '编辑模式：点选/拖角点 · 校准底图 · 画房间加门窗'
  if (tool === 'furniture') {
    return planar ? '2D 家具布置：按住家具拖移 · 滚轮缩放画布 · 右侧调 W/D/H 与旋转'
      : '3D 家具布置：按住家具拖移 · R 键旋转 90° · Delete 删除 · WASD 走动'
  }
  if (planar) return '点房间查看尺寸和图纸 · 滚轮缩放 · 拖动空白平移'
  if (inRoom) return '点地板脚步步进 · 点门洞脚印跨区/跨层 · 拖动环视 · WASD 漫游 · Esc 返回'
  return tracing ? '拖动查看走向 · Esc 收起线路' : '点房间进入 · WASD 平移 · Q/E 缩放 · F/C 切楼层 · 拖动旋转'
}

/** 换材范围：全屋或某个房间。 */
export function scopePicker(rooms, scope, onChange) {
  return select([['', '全屋同步'], ...rooms.map(r => [r.id, `仅 ${r.name}`])], scope, onChange, '换材应用到')
}

export function surfaceTabs(current, onChange) {
  const bar = el('div', '', 'tabs categories')
  for (const use in SURFACE_NAMES) {
    const tab = button(SURFACE_NAMES[use], () => onChange(use))
    tab.dataset.surface = use
    pressed(tab, use === current)
    bar.append(tab)
  }
  return bar
}

/** 一种材质的色卡：有贴图时显示贴图，否则用底色加示意纹理。 */
export function materialCard({ id, name, color, pattern = 'plain', texture }, chosen, onPick) {
  const chip = el('i', '', pattern)
  chip.style.background = texture ? `${color} url("/assets/${encodeURIComponent(texture)}") center / cover` : ''
  if (!texture) chip.style.backgroundColor = color
  const card = button('', onPick)
  card.dataset.material = id
  card.append(chip, el('strong', name), el('small', color.toUpperCase()))
  pressed(card, chosen)
  return card
}

const ROUTE_STATES = { verified: '已核', proposed: '建议' }
const LISTED_POINTS = 12

/** 按水、电、灯、弱电分组列出线路，选中的一条展开节点坐标。 */
export function routeList(routes, selected, { roomName, onSelect, onVerify }) {
  const nodes = []
  for (const kind in ROUTE_NAMES) {
    const group = routes.filter(route => route.kind === kind)
    if (group.length) nodes.push(el('h3', `${ROUTE_NAMES[kind]}（${group.length}）`))
    for (const route of group) {
      const open = route.id === selected
      const row = button(`${ROUTE_STATES[route.status] ?? '待核'} · ${route.name}`, () => onSelect(open ? null : route.id), 'line')
      Object.assign(row.dataset, { kind, route: route.id })
      pressed(row, open)
      nodes.push(row)
      if (open) nodes.push(routeDetail(route, roomName(route.room), onVerify))
    }
  }
  return nodes
}

function routeDetail(route, roomName, onVerify) {
  const last = route.points.length - 1
  const label = i => i === 0 ? '起点' : i === last ? '终点' : `节点 ${i}`
  const box = el('section', '', 'detail')
  box.append(el('strong', roomName), el('p', route.detail),
    el('small', `共 ${last + 1} 个正交拐点与末端点位（X / 高度 / Z 米）：`),
    ...route.points.slice(0, LISTED_POINTS).map((point, i) => el('p', `${label(i)}　${point.map(n => +n.toFixed(2)).join(' / ')} m`)))
  if (last >= LISTED_POINTS) box.append(el('small', `…其余 ${last + 1 - LISTED_POINTS} 个点位已在视图中完整绘制`))
  box.append(button(route.status === 'verified' ? '撤销复核' : '标记已复核并计量', () => onVerify(route), 'mini'))
  return box
}

/** 房间关联的图纸。图片直接显示缩略图，PDF 只给链接，都在新标签页打开。 */
export function drawingLink({ name, drawing }) {
  const url = `/assets/${encodeURIComponent(drawing)}`
  const link = Object.assign(el('a', '查看房间图纸'), { href: url, target: '_blank', rel: 'noopener' })
  if (!drawing.toLowerCase().endsWith('.pdf')) link.prepend(Object.assign(el('img'), { src: url, alt: `${name}的图纸` }))
  return link
}
