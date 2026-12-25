// CAD 图导入：房间名的判断，以及把读出的房间放进项目。读图在 dxf-read.js 和 dxf-rooms.js。
import { polygonsOverlap, roomContour, roomElevation, roomLevel } from './geometry.js'

const KINDS = [['bath', /卫|浴|厕|洗手|bath|toilet|\bwc\b/i], ['sleep', /卧|客房|bed/i], ['terrace', /阳台|露台|balcony|terrace/i], ['lounge', /客|起居|living/i], ['kitchen', /厨|kitchen/i],
  ['dining', /餐|dining/i], ['work', /书房|工作|study|office/i], ['courtyard', /院|花园|garden|yard/i]]
/** 按房间名猜用途。 */
export const kindOf = name => KINDS.find(([, test]) => name && test.test(name))?.[0] || 'empty'
/** 是不是房间名。家具、材料和尺寸说明不算。 */
export const roomWord = name => name.length <= 20 && !/图|说明|标高|柜|床|门(?!厅)|窗|墙|管|梁|比例|设计|审|日期/.test(name) && (kindOf(name) !== 'empty' || /玄关|门厅|过道|走廊|走道|衣帽|储藏|储物|库房|洗衣|家政|设备|保姆|茶|影音|健身|娱乐|棋牌|多功能|车库|地下室|电梯|楼梯|前室|大厅|厅$|廊$|房$|室$|间$|hall|foyer|entry|corridor|closet|storage|laundry|garage/i.test(name))

/**
 * 把读出的空间加进项目，和同层已有房间重叠的跳过。replace 时先清掉旧户型、家具和线路。返回新增的房间。
 * level 是楼层，二层以上放在下面一层的顶上。thicknessMm 是图上量出的墙厚。
 */
export function addDxfRooms(project, candidates, { replace = false, level = 1, thicknessMm = 0 } = {}) {
  const pick = surface => project.materials.find(m => m.surface === surface)?.id, rooms = replace ? [] : [...project.rooms], added = [], walls = replace ? [] : [...project.walls || []]
  const same = rooms.filter(r => roomLevel(r) === level), below = rooms.filter(r => roomLevel(r) < level)
  const elevation = same.length ? roomElevation(same[0]) : below.length ? Math.round((Math.max(...below.map(r => roomElevation(r) + r.height)) + .15) * 1000) / 1000 : level < 0 ? level * 3 : (level - 1) * 3
  for (const c of candidates) {
    if (rooms.some(r => roomLevel(r) === level && polygonsOverlap(c.contour, roomContour(r), 1e-6))) continue
    let n = rooms.length + 1
    while (rooms.some(r => r.id === 'dxf_' + n)) n++
    const room = { id: 'dxf_' + n, name: c.name, kind: c.kind || 'empty', height: c.height || 2.8, contour: c.contour, finishes: { floor: pick('floor'), wall: pick('wall'), wood: pick('wood') }, openings: structuredClone(c.openings || []), ...(level !== 1 && { level, elevation }) }
    for (const w of c.walls || []) {
      let k = walls.length + 1
      while (walls.some(o => o.id === 'dxf_wall_' + k)) k++
      walls.push({ id: 'dxf_wall_' + k, name: c.name + '隔墙', ...w, ...(level !== 1 && { level, elevation }) })
    }
    rooms.push(room)
    added.push(room)
  }
  if (!added.length) return added
  project.version = 2
  project.rooms = rooms
  if (walls.length || project.walls) project.walls = walls
  if (thicknessMm && (replace || rooms.length === added.length)) project.wallThicknessMm = thicknessMm
  if (replace) { project.items = []; project.routes = []; delete project.links }
  return added
}
