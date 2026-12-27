import test from 'node:test'
import assert from 'node:assert/strict'
import { exampleProject } from './support.mjs'
import { generateCadDxf, generateCadSvg } from '../src/cad.js'
import { ceilingParts, ceilingSize } from '../src/ceiling.js'
import { routeOnLevel, routeSymbols, routeTerminals } from '../src/mep.js'

/** 一间 4×3 米的虚构房间，西南角为原点以南 3 米。 */
function home(extra = {}, routes = []) {
  const p = exampleProject()
  const room = { ...p.rooms[0], id: 'r', name: '测试间', kind: 'sleep', level: 1, elevation: 0, x: 0, z: 0, width: 4, depth: 3, height: 3, openings: [], customFurnished: true, ...extra }
  return { ...p, version: 2, rooms: [room], routes: routes.map(r => ({ room: 'r', detail: '', ...r })), items: [], walls: [] }
}
const light = {
  id: 'l1', name: '1F-L01 测试照明', kind: 'light', detail: '[规格:3×1.5mm²|负荷:0.2kW] 门旁开关、餐桌吊灯、灯槽驱动。方案点位。',
  points: [[.1, 1.7, 2.9], [.1, 2.9, 2.9], [.1, 2.9, 1], [.1, 1.3, 1], [.1, 2.9, 1], [2, 2.9, 1], [2, 2.7, 1], [2, 2.9, 1], [3.8, 2.9, 1], [3.8, 2.6, 1]]
}

test('从线路取末端点位：起点配电箱不算，用途按说明顺序对应', () => {
  const list = routeTerminals(home({}, [light]))
  assert.deepEqual(list.map(t => [t.id, t.use, t.role, t.height]), [
    ['1F-L01-1', '门旁开关', 'switch', 1.3], ['1F-L01-2', '餐桌吊灯', 'lamp', 2.7], ['1F-L01-3', '灯槽驱动', 'driver', 2.6]])
  assert.deepEqual([list[0].x, list[0].z, list[0].room], [.1, 1, 'r'])
})

test('说明与点位数目对不上时不硬套名称，只按高度判断开关与灯', () => {
  const list = routeTerminals(home({}, [{ ...light, detail: '走顶布线：开关、灯。' }]))
  assert.deepEqual(list.map(t => t.role), ['switch', 'lamp', 'point'])
  assert.ok(list.every(t => t.use.startsWith('1F-L01 测试照明')))
})

test('竖直引线取箱体或排水口高度，直线中途的停点按名称补上，通高立管单独标出', () => {
  const list = routeTerminals(home({}, [
    { id: 'box', name: '1F-P01 配电箱', kind: 'power', points: [[.1, 0, 1], [.1, 1.6, 1], [.1, 2.9, 1]] },
    { id: 'drain', name: '1F-D01 台盆排水', kind: 'water', points: [[2, .35, .1], [2, 0, .1]] },
    { id: 'riser', name: '1F-W01 冷水立管', kind: 'water', points: [[3.9, 0, .1], [3.9, 3, .1]] },
    { id: 'low', name: '1F-W02 厨房冷水', kind: 'water', detail: '水槽、洗碗机。', points: [[3.9, 2.8, .1], [1.5, 2.8, .1], [1.5, .45, .1], [1, .45, .1], [.5, .45, .1]] },
    { id: 'short', name: '1F-W03 阳台冷水', kind: 'water', detail: '水池、洗衣机。', points: [[3.9, 2.8, .1], [3.9, 2.8, 2], [3.9, .5, 2], [3.9, .5, 2.8]] }
  ]))
  const of = id => list.filter(t => t.route === id)
  assert.equal(of('box')[0].height, 1.6)
  assert.deepEqual([of('drain')[0].height, of('drain')[0].riser, of('riser')[0].riser], [.35, false, true])
  assert.deepEqual(of('low').map(t => [t.use, t.x]), [['水槽', 1], ['洗碗机', .5]])
  assert.deepEqual(of('short').map(t => [t.use, t.unmatched]), [['1F-W03 阳台冷水', true]], '位置不明的点不猜，标出待核对')
})

test('开关图与立面图只画线路里的点位，没有数据时写明未画', () => {
  const blank = home()
  assert.match(generateCadSvg(blank, { sheet: 'switch' }), /没有开关点位，未画开关/)
  const bare = generateCadSvg(blank, { sheet: 'elevation' })
  assert.match(bare, /没有水电点位数据/)
  assert.doesNotMatch(bare, /插座 H=450|开关 H=1300|吊灯 H=1160|电视背景墙/)
  const p = home({}, [light])
  const sw = generateCadSvg(p, { sheet: 'switch' })
  assert.match(sw, /1F-L01-1 +门旁开关 +H1300/)
  assert.doesNotMatch(sw, /S1单控|S2双控|灯槽驱动/)
  const elevation = generateCadSvg(p, { sheet: 'elevation' })
  assert.equal(elevation.match(/1F-L01-1 H1300/g).length, 1, '点位只落在一面墙上')
  assert.match(elevation, /另有 1 个点位不在墙面/)
})

test('立面按离地高度画柜体，地毯与风口不上立面', () => {
  const p = home()
  const item = (id, name, y, size) => ({ id, name, room: 'r', position: [2, y, .3], size })
  p.items = [item('a', '吊柜', 1.5, [1, .7, .35]), item('b', '羊毛地毯', 0, [2, .02, 1]), item('c', '空调出风口', 2.6, [1, .05, .14])]
  const svg = generateCadSvg(p, { sheet: 'elevation' })
  assert.match(svg, /吊柜 700/)
  assert.doesNotMatch(svg, /羊毛地毯|空调出风口/)
})

test('天花图用真实边吊宽度，窄房间标收窄后的尺寸，风口按摆放位置画', () => {
  const p = home({ width: 2, ceiling: { type: 'floating', width: .69, drop: .32 } })
  p.kelvin = 3000
  p.items = [{ id: 'v', name: '新风出风口', room: 'r', position: [1, 2.7, .3], size: [.42, .05, .13] }]
  const size = ceilingSize(p.rooms[0])
  // 西边吊直段靠近房间中线的顶点，最靠里的一个就是内沿
  const flatPart = ceilingParts(p.rooms[0]).find(q => q.material === 'plaster').positions, points = []
  for (let i = 0; i < flatPart.length; i += 3) if (flatPart[i] < 1 && flatPart[i + 2] < 1.5) points.push([flatPart[i], flatPart[i + 2]])
  const middle = Math.max(...points.map(q => q[1])), inner = Math.max(...points.filter(q => q[1] > middle - .001).map(q => q[0]))
  assert.ok(size.width < .69 && Math.abs(inner - .09 - size.width) < .02, '标注宽度应与模型一致')
  const svg = generateCadSvg(p, { sheet: 'ceiling' })
  assert.ok(svg.includes(`边吊宽 ${Math.round(size.width * 1000)} 下挂 320 底 H2680`))
  assert.match(svg, /新风</)
  assert.match(svg, /3000K 暗藏/)
  assert.doesNotMatch(svg, /二级吊顶完成面|AC 送\/回风口|2700K/)
  const flat = generateCadSvg(home(), { sheet: 'ceiling' })
  assert.doesNotMatch(flat, /边吊宽 \d/)
  assert.match(flat, /筒灯为默认位置/)
})

test('照明回路已有顶棚灯位时，不再画默认筒灯', () => {
  assert.doesNotMatch(generateCadSvg(home({}, [light]), { sheet: 'ceiling' }), /筒灯为默认位置/)
  for (const sheet of ['ceiling', 'switch', 'elevation']) assert.doesNotMatch(generateCadDxf(home({}, [light]), { sheet }), /NaN|undefined|Infinity/)
})

test('庭院下沉使楼层高度重叠时，线路仍只算自己的楼层，跨层立管两层都算', () => {
  const p = home({}, [])
  const room = p.rooms[0]
  p.rooms = [room, { ...room, id: 'yard', kind: 'courtyard', z: 3, elevation: -.45, height: 2 }, { ...room, id: 'base', level: -1, elevation: -3.2, height: 3 }]
  const make = (id, at, points) => ({ id, name: id, kind: 'power', detail: '', room: at, points })
  p.routes = [make('low', 'base', [[1, -1.5, 1], [1, -.4, 1], [3, -.4, 1], [3, -2.8, 1]]), make('up', 'r', [[1, 1, 1], [1, 2.8, 1], [2, 2.8, 1]]), make('riser', 'base', [[.1, -3.2, 1], [.1, 2, 1]])]
  const on = level => p.routes.filter(r => routeOnLevel(p, r, level)).map(r => r.id)
  assert.deepEqual([on(1), on(-1)], [['up', 'riser'], ['low', 'riser']])
  assert.deepEqual(routeSymbols(p, 1).map(q => q.route.id), ['up', 'riser'])
  assert.equal(routeSymbols(p, 1)[1].risers.length, 1)
})

test('贴近吊顶的灯、长引线末端都有点位符号，转折处与点位分开', () => {
  const lamp = { ...light, points: [...light.points.slice(0, 6), [2, 2.88, 1], [2, 2.9, 1], [3.8, 2.9, 1], [3.8, .4, 1]] }
  const [q] = routeSymbols(home({}, [lamp]), 1)
  assert.deepEqual(q.terminals.map(t => [t.use, t.index]), [['门旁开关', 3], ['餐桌吊灯', 6], ['灯槽驱动', 9]])
  assert.equal(q.risers.length, 0, '直落到点位的长引线不画成立管')
  assert.deepEqual(q.corners, [1])
  assert.ok(q.lines.every(l => l.ceiling))
  const drawn = generateCadDxf(home({}, [lamp]), { sheet: 'mep' })
  assert.ok(drawn.includes('E-LIGHT'))
})
