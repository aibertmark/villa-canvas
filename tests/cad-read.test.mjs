import assert from 'node:assert/strict'
import test from 'node:test'
import { drawings, dxf, measured, outline, poly, second, styles, text, turned } from './cad-drawings.mjs'
import { exampleProject } from './support.mjs'
import { resolveWalls } from '../src/design.js'
import { addDxfRooms } from '../src/dxf.js'
import { parseDxf } from '../src/dxf-rooms.js'
import { validateProject } from '../src/validate.js'

const kinds = read => read.rooms.flatMap(r => r.openings).reduce((n, o) => ({ ...n, [o.kind]: (n[o.kind] || 0) + 1 }), {})
const areas = read => Object.fromEntries(read.rooms.map(r => [r.name, r.area]))
const line = (layer, a, b, c, d) => ['0', 'LINE', '8', layer, '10', a, '20', b, '11', c, '21', d]
/** 放进项目后校验，再看从第一间沿着门能走到几间。 */
function walkable(read, options = {}) {
  const project = exampleProject(), issues = []
  project.version = 2
  addDxfRooms(project, read.rooms, { replace: true, thicknessMm: read.thicknessMm, ...options })
  validateProject(project)
  const model = resolveWalls(project, issues)
  assert.deepEqual(issues, [])
  const doors = model.rooms.flatMap(room => room.openings.filter(o => o.kind !== 'window').map(o => {
    const c = room.contour, a = c[o.wall], b = c[(o.wall + 1) % c.length], t = (o.offset + o.width / 2) / Math.hypot(b[0] - a[0], b[1] - a[1])
    return { room: room.id, at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }
  }))
  const seen = new Set([project.rooms[0].id])
  for (const id of seen) for (const p of doors.filter(d => d.room === id)) for (const q of doors) if (Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1]) < .02) seen.add(q.room)
  return { project, reached: seen.size }
}

const plain = Object.entries(drawings).filter(([name]) => name !== 'rooms')
for (const [name, draw] of [...plain, ['转 30 度', () => turned(drawings.layered(), 30)], ['转 17.3 度', () => turned(drawings.oneLayer(), 17.3)]]) test('CAD 读图：两居室，' + name, () => {
  const read = parseDxf(draw())
  assert.deepEqual(areas(read), { ...measured, 生活阳台: 4.56 })
  assert.deepEqual(kinds(read), { door: 6, window: 3, archway: 1 })
  assert.equal(walkable(read).reached, 7)
})
for (const [name, draw] of Object.entries(styles(second)).filter(([name]) => name !== 'rooms')) test('CAD 读图：三居室，' + name, () => {
  const read = parseDxf(draw())
  assert.deepEqual(areas(read), { 客厅: 34.55, 书房: 13.2, 主卧室: 13.94, 儿童房: 14.2, 走廊: 18.73, 客卫: 10.04, 门厅: 6.6 })
  assert.deepEqual(kinds(read), { door: 6, window: 5, archway: 1 })
  assert.ok(read.review.some(v => v.code === 'pair' && v.room === '门厅'))
  assert.equal(walkable(read, { level: 2 }).reached, 7)
})

test('CAD 读图：门窗编号里的尺寸、开门方向和需要核对的地方', () => {
  const read = parseDxf(drawings.layered()), find = (name, kind) => read.rooms.find(r => r.name === name).openings.find(o => o.kind === kind)
  assert.deepEqual([find('厨房', 'window').height, find('厨房', 'window').width], [.9, .9])
  assert.equal(find('主卧', 'door').swing, 'in')
  assert.equal(find('客餐厅', 'door').height, 2.1)
  assert.equal(read.rooms.find(r => r.name === '主卧').kind, 'sleep')
  const codes = read.review.map(v => v.code)
  for (const code of ['archway', 'height', 'dims']) assert.ok(codes.includes(code), code)
  assert.ok(!codes.includes('sill'), '有编号时窗高不用猜')
  assert.ok(parseDxf(drawings.unbroken()).review.some(v => v.code === 'slide' && v.room === '客餐厅'))
})

test('CAD 读图：只描了房间轮廓的图，家具不会变成房间', () => {
  const read = parseDxf(drawings.rooms())
  assert.deepEqual(areas(read), { 客餐厅: 29.72, 主卧: 15.59, 厨房: 6.63, 卫生间: 3.91 })
  assert.equal(read.review.filter(v => v.code === 'no_door').length, 4)
  walkable(read)
})

test('CAD 读图：一个文件里有几张图时可以选', () => {
  const read = parseDxf(drawings.several())
  assert.deepEqual(read.plans.map(p => [p.plan, p.title, p.chosen]), [[1, '天花布置图', false], [2, '原始结构图', true], [3, '开关布置图', false]])
  assert.equal(parseDxf(drawings.several(), { plan: 1 }).plans[0].chosen, true)
  assert.throws(() => parseDxf(drawings.several(), { plan: 4 }), /只有 3 张/)
})

test('CAD 读图：中文旧图、二进制图和天正对象', () => {
  // 「主卧」的 GB 码。
  const raw = Buffer.from(dxf([...outline([[0, 0, 4000, 200], [0, 3000, 4000, 3200], [0, 0, 200, 3200], [3800, 0, 4000, 3200]]).map(r => line('WALL', ...r)), text('TEXT', 2000, 1600, '@@@@')])), at = raw.indexOf('@@@@')
  Buffer.from([0xd6, 0xf7, 0xce, 0xd4]).copy(raw, at)
  const read = parseDxf(raw)
  assert.deepEqual(read.rooms.map(r => [r.name, r.area]), [['主卧', 10.08]])
  assert.throws(() => parseDxf(Buffer.from('AC1032\0\0\0')), /DWG/)
  assert.throws(() => parseDxf(Buffer.from('AutoCAD Binary DXF\r\n\x1a\0')), /二进制/)
  const foreign = parseDxf(dxf(Array.from({ length: 20 }, () => ['0', 'TCH_WALL', '8', 'WALL'])))
  assert.equal(foreign.rooms.length, 0)
  assert.match(foreign.review[0].text, /T3/)
})

test('CAD 读图：多线墙、弧墙、斜墙和没对齐的线头', () => {
  const mline = pts => ['0', 'MLINE', '8', 'WALL', '71', '3', '72', pts.length, '73', '2', '10', pts[0][0], '20', pts[0][1], ...pts.flatMap(([x, y, mx, my]) => ['11', x, '21', y, '12', '1', '22', '0', '13', mx, '23', my, '74', '1', '41', '0', '75', '0', '74', '1', '41', '-240', '75', '0'])]
  const many = parseDxf(dxf([mline([[0, 0, -1, -1], [5000, 0, 1, -1], [5000, 4000, 1, 1], [0, 4000, -1, 1]]), text('TEXT', 2500, 2000, '书房')]))
  assert.deepEqual(many.rooms.map(r => [r.name, r.area]), [['书房', 15.91]])

  const bow = (r, x) => ['0', 'ARC', '8', 'WALL', '10', '5000', '20', '2000', '40', r, '50', '270', '51', '90']
  const round = parseDxf(dxf([...[[0, 0, 5000, 0], [0, 4000, 5000, 4000], [0, 0, 0, 4000], [-200, -200, 5000, -200], [-200, 4200, 5000, 4200], [-200, -200, -200, 4200]].map(r => line('WALL', ...r)), bow(2000), bow(2200), text('TEXT', 2500, 2000, '客厅')]))
  assert.equal(round.rooms.length, 1)
  assert.ok(Math.abs(round.rooms[0].area - (20 + Math.PI * 2)) < .1, String(round.rooms[0].area))
  walkable(round)

  let seed = 7
  const shake = v => { seed = seed * 16807 % 2147483647; return Number(v) + (seed % 9) - 4 }
  const rough = parseDxf(drawings.layered().split('\n').map((v, i, all) => i % 2 && ['10', '20', '11', '21'].includes(all[i - 1]) && all.slice(i - 8, i).includes('WALL') ? shake(v) : v).join('\n'))
  assert.equal(rough.rooms.length, 7)
  for (const r of rough.rooms) if (measured[r.name]) assert.ok(Math.abs(r.area - measured[r.name]) < .15, r.name + r.area)
  assert.equal(walkable(rough).reached, 7)
})

test('CAD 读图：关掉的图层不读，伸进房间的短墙单独成墙', () => {
  const source = dxf([...outline([[0, 0, 5000, 200], [0, 3800, 5000, 4000], [0, 0, 200, 4000], [4800, 0, 5000, 4000], [2400, 200, 2520, 1700]]).map(r => line('WALL', ...r)), poly('OLD', [[1000, 1000], [4000, 1000], [4000, 3000], [1000, 3000]]), text('TEXT', 3500, 3000, '书房')])
    .replace('0\nSECTION\n2\nBLOCKS', '0\nSECTION\n2\nTABLES\n0\nLAYER\n2\nOLD\n70\n0\n62\n-7\n0\nENDSEC\n0\nSECTION\n2\nBLOCKS')
  const read = parseDxf(source)
  assert.deepEqual(read.layers, ['WALL'])
  assert.deepEqual(read.rooms.map(r => [r.name, r.contour.length]), [['书房', 4]])
  const { project } = walkable(read)
  assert.equal(project.walls.length, 1)
  assert.equal(project.walls[0].thickness, .12)
})

test('CAD 读图：房间放到二层，接在一层顶上', () => {
  const read = parseDxf(drawings.layered()), project = exampleProject()
  project.version = 2
  addDxfRooms(project, read.rooms, { replace: true, thicknessMm: read.thicknessMm })
  assert.equal(project.wallThicknessMm, 120)
  const added = addDxfRooms(project, read.rooms, { level: 2 })
  assert.equal(added.length, 7)
  assert.ok(added.every(r => r.level === 2 && r.elevation === 2.95))
  assert.equal(addDxfRooms(project, read.rooms, { level: 2 }).length, 0)
  validateProject(project)
})

test('CAD 读图：线很多的图也很快，太密就说明原因', () => {
  let seed = 5
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647
  const noise = (layer, n, long) => Array.from({ length: n }, () => { const x = 700 + next() * 4500, y = 600 + next() * 4200; return line(layer, x, y, x + next() * long - long / 2, y + next() * long - long / 2) }).flat().join('\n')
  const crowd = (draw, extra) => draw().replace('2\nENTITIES\n', '2\nENTITIES\n' + extra + '\n'), start = Date.now()
  assert.equal(parseDxf(crowd(drawings.layered, noise('细节', 20000, 300))).rooms.length, 7)
  assert.equal(parseDxf(crowd(drawings.oneLayer, noise('0', 12000, 40))).rooms.length, 7)
  const packed = parseDxf(crowd(drawings.oneLayer, noise('0', 12000, 600)))
  assert.deepEqual([packed.rooms.length, packed.review[0].code], [0, 'crowded'])
  assert.ok(Date.now() - start < 5000)
})
