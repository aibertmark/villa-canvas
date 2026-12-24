import test from 'node:test'
import assert from 'node:assert/strict'
import { facadeBoxes, roofClusters, roofParts } from '../src/facade.js'
import { validateProject } from '../src/validate.js'
import { readFileSync } from 'node:fs'

// 两层小楼：一层两间并排，二层只盖左间。外墙应避开共墙，门窗处开洞，二层顶出双坡屋顶。
const room = (id, x, level, extra = {}) => ({ id, name: id, x, z: 0, width: 4, depth: 6, height: 3, level, elevation: (level - 1) * 3.2, kind: 'lounge', openings: [], finishes: { floor: 'f', wall: 'w', wood: 'd' }, ...extra })
function house(facade = {}) {
  const a = room('a', 0, 1, { openings: [{ id: 'win', kind: 'window', wall: 0, offset: 1, width: 1.5, height: 1.4, sill: .9 }, { id: 'door', kind: 'door', wall: 2, offset: 1, width: 1, height: 2.4, top: 'arch' }] })
  return { version: 2, title: 't', rooms: [a, room('b', 4, 1), room('c', 0, 2)], materials: [], routes: [], facade }
}

test('外立面只贴外墙：共墙不加，门窗开洞，一层做勒脚，门窗有套', () => {
  const boxes = facadeBoxes(house())
  const a = boxes.a
  assert.ok(!a.some(b => b.wall === 1), '与 b 相邻的东墙不加外立面')
  const north = a.filter(b => b.wall === 0 && b.material === 'stucco')
  assert.ok(north.some(b => b.u1 <= 1 + 1e-9) && north.some(b => b.u0 >= 2.5 - 1e-9), '窗洞两侧有涂料')
  assert.ok(!north.some(b => b.u0 < 2.5 && b.u1 > 1 && b.y0 < 2.3 && b.y1 > .9), '窗洞内没有涂料')
  assert.ok(a.some(b => b.material === 'stone'), '一层有勒脚')
  assert.ok(a.filter(b => b.material === 'trim' && b.wall === 2).length > 10, '拱形门套沿弧线分段')
  assert.ok(!boxes.c.some(b => b.material === 'stone'), '二层不做勒脚')
})

test('一层外墙做到室外地面为止，不穿过楼板进入地下室', () => {
  const p = house()
  const yard = (elevation, z) => ({ ...room('yard', 0, 1, { kind: 'courtyard', elevation }), z, depth: 4 })
  const low = (elevation, z, wall) => Math.min(...facadeBoxes({ ...p, rooms: [...p.rooms, yard(elevation, z)] }).a.filter(b => b.wall === wall).map(b => b.y0))
  assert.equal(low(0, -4, 0), 0, '院子与室内齐平')
  assert.equal(low(-.45, 6, 2), -.45, '院子低于室内')
  assert.equal(Math.min(...facadeBoxes(p).a.filter(b => b.wall === 0).map(b => b.y0)), -.5, '没有院子时按默认深度')
})

test('双坡屋顶只盖上方无房间的部分，屋脊沿长边', () => {
  const p = house()
  const clusters = roofClusters(p)
  assert.deepEqual(clusters.map(c => c.rooms.sort()), [['b'], ['c']])
  const c = clusters.find(c => c.rooms[0] === 'c')
  assert.equal(c.alongZ, true)
  assert.ok(Math.abs(c.top - 6.2) < 1e-9)
  const parts = roofParts(p).c
  assert.deepEqual(parts.map(v => v.material).sort(), ['rafter', 'stucco', 'tile'])
  const ys = parts.find(v => v.material === 'tile').positions.filter((_, i) => i % 3 === 1)
  const ridge = 6.2 + 2 * Math.tan(25 * Math.PI / 180)
  assert.ok(Math.abs(Math.max(...ys) - ridge - .2) < 1e-6, '屋脊压瓦高于屋脊')
  assert.deepEqual(roofClusters(house({ roof: 'none' })), [])
  assert.deepEqual(facadeBoxes({ ...house(), facade: undefined }), {})
})

test('外立面参数校验', () => {
  const base = JSON.parse(readFileSync(new URL('../example/project.json', import.meta.url)))
  const v2 = { ...base, version: 2 }
  assert.doesNotThrow(() => validateProject({ ...v2, facade: { wall: '#dcc4a2', roof: 'gable', rail: 'iron', plinth: .6, pitch: 25 } }))
  assert.throws(() => validateProject({ ...v2, facade: { wall: 'beige' } }), /facade\.wall/)
  assert.throws(() => validateProject({ ...v2, facade: { pitch: 70 } }), /facade\.pitch/)
  assert.throws(() => validateProject({ ...v2, facade: { color: '#ffffff' } }), /facade/)
})
