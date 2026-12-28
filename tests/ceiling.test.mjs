import assert from 'node:assert/strict'
import test from 'node:test'
import { backedWalls, ceilingParts, inset } from '../src/ceiling.js'
import { pointInPolygon } from '../src/geometry.js'
import { validateProject } from '../src/validate.js'

const contour = [[0, 0], [6, 0], [6, 3], [4, 3], [4, 5], [0, 5]]
const room = extra => ({ id: 'r', name: '房', kind: 'lounge', contour, height: 3, elevation: 1, finishes: { floor: 'f', wall: 'w', wood: 'o' }, ceiling: { type: 'floating' }, ...extra })

test('悬浮边吊沿 L 形轮廓内缩，灯带藏在翻边之上', () => {
  assert.deepEqual(inset(contour, .5).map(p => p.map(v => +v.toFixed(6))), [[.5, .5], [5.5, .5], [5.5, 2.5], [3.5, 2.5], [3.5, 4.5], [.5, 4.5]])
  const parts = Object.fromEntries(ceilingParts(room()).map(p => [p.material, p]))
  for (const { positions } of Object.values(parts)) for (let i = 0; i < positions.length; i += 3) {
    assert.ok(pointInPolygon(positions[i], positions[i + 2], contour))
    assert.ok(positions[i + 1] >= 1 + 3 - .2 - 1e-9 && positions[i + 1] <= 4)
  }
  const ys = p => p.positions.filter((_, i) => i % 3 === 1)
  // The strip sits above the slab and below the rim of the lip, so it cannot be seen from the floor.
  assert.ok(Math.min(...ys(parts.led)) > Math.min(...ys(parts.plaster)))
  assert.ok(Math.max(...ys(parts.led)) < Math.max(...ys(parts.plaster)))
  assert.equal(parts.wash.alphas.length, parts.wash.positions.length / 3)
})

test('边吊避开楼梯洞口与已去除的墙，平顶房间不生成', () => {
  const hole = { x: .1, z: 1, width: 1.5, depth: 2 }
  for (const { positions } of ceilingParts(room({ _ceilingHoles: [hole] }))) for (let i = 0; i < positions.length; i += 3) {
    assert.ok(!(positions[i] > hole.x && positions[i] < hole.x + hole.width && positions[i + 2] > hole.z && positions[i + 2] < hole.z + hole.depth))
  }
  const size = r => ceilingParts(r).reduce((n, p) => n + p.positions.length, 0)
  assert.ok(size(room({ openWalls: [0] })) < size(room()))
  assert.deepEqual(ceilingParts(room({ ceiling: undefined })), [])
  const project = { version: 2, title: 't', rooms: [room()], routes: [], materials: [['f', 'floor'], ['w', 'wall'], ['o', 'wood']].map(([id, surface]) => ({ id, name: id, surface, color: '#aabbcc' })) }
  validateProject(project)
  project.rooms[0].ceiling.drop = 3
  assert.throws(() => validateProject(project), /drop/)
})

test('边吊断开处有端头封板', () => {
  // 封板是横跨整个边吊宽度的竖直面，其余竖直面都只有一小段长。
  const caps = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'plaster'); let n = 0
    for (let i = 0; i < p.length; i += 9) {
      const q = [0, 3, 6].map(k => [p[i + k], p[i + k + 2]]), area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1])
      if (Math.abs(area) < 1e-9 && Math.max(...q.flatMap(a => q.map(b => Math.hypot(a[0] - b[0], a[1] - b[1])))) > .3) n++
    }
    return n / 2 }
  assert.equal(caps(room()), 0)
  assert.equal(caps(room({ _ceilingHoles: [{ x: .1, z: 1, width: 1.5, depth: 2 }] })), 2)
  assert.equal(caps(room({ openWalls: [0] })), 2)
})

test('窄过道一侧没有墙时，边吊不打折', () => {
  // 过道净宽 1.2 米，边吊宽 .5 米：斜切收尾时内沿会越过外沿。
  const { positions: p } = ceilingParts(room({ contour: [[0, 0], [4, 0], [4, 1.2], [0, 1.2]], openWalls: [2], ceiling: { type: 'floating', width: .69, drop: .3 } })).find(v => v.material === 'plaster')
  const turns = new Set()
  for (let i = 0; i < p.length; i += 9) if ([p[i + 1], p[i + 4], p[i + 7]].every(y => Math.abs(y - 3.7) < 1e-9)) {
    const area = (p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 6] - p[i]) * (p[i + 5] - p[i + 2])
    if (Math.abs(area) > 1e-9) turns.add(Math.sign(area))
  }
  assert.equal(turns.size, 1)
})

test('洞口切剩的短段不做，长段照留', () => {
  // 两个洞口之间只剩墙角一小块，另一头还有完整的一圈。
  const holes = [{ x: -.2, z: 1, width: 1.2, depth: .6 }, { x: 1, z: -.2, width: .8, depth: 1.2 }]
  const near = r => ceilingParts(r).filter(p => p.material !== 'wash').some(({ positions }) => {
    for (let i = 0; i < positions.length; i += 3) if (positions[i] < 1 && positions[i + 2] < 1) return true
    return false
  })
  assert.ok(near(room()))
  assert.ok(!near(room({ _ceilingHoles: holes })))
  // 切口之间够长的一段还在。
  assert.ok(near(room({ _ceilingHoles: [{ x: -.2, z: 3, width: 1.2, depth: .6 }, { x: 3, z: -.2, width: .8, depth: 1.2 }] })))
})

test('光晕沿洞边裁切，不留锯齿', () => {
  const area = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'wash'); let n = 0
    for (let i = 0; i < p.length; i += 9) n += Math.abs((p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 6] - p[i]) * (p[i + 5] - p[i + 2])) / 2
    return n }
  const hole = { x: 4.6, z: .3, width: .5, depth: .6 }, cut = ceilingParts(room({ _ceilingHoles: [hole] })).find(v => v.material === 'wash')
  assert.equal(cut.alphas.length, cut.positions.length / 3)
  assert.ok(cut.alphas.every(a => a >= 0 && a <= .95))
  // Removing exactly the overlap proves that no whole cell is dropped or kept.
  const { positions: p } = ceilingParts(room()).find(v => v.material === 'wash')
  const clip = (poly, axis, limit, sign) => poly.flatMap((a, i) => { const b = poly[(i + 1) % poly.length], u = (a[axis] - limit) * sign, v = (b[axis] - limit) * sign
    return [...(u >= 0 ? [a] : []), ...(u * v < 0 ? [a.map((c, k) => c + (b[k] - c) * u / (u - v))] : [])] })
  let overlap = 0
  for (let i = 0; i < p.length; i += 9) {
    let t = [[p[i], p[i + 2]], [p[i + 3], p[i + 5]], [p[i + 6], p[i + 8]]]
    for (const c of [[0, hole.x, 1], [0, hole.x + hole.width, -1], [1, hole.z, 1], [1, hole.z + hole.depth, -1]]) t = clip(t, ...c)
    overlap += Math.abs(t.reduce((n, a, k) => { const b = t[(k + 1) % t.length]; return n + a[0] * b[1] - b[0] * a[1] }, 0)) / 2
  }
  assert.ok(overlap > .05)
  assert.ok(Math.abs(area(room()) - area(room({ _ceilingHoles: [hole] })) - overlap) < 1e-6)
})

test('边吊内沿转角为圆弧，去除墙体的转角保持直角', () => {
  const near = (r, corner) => Math.min(...ceilingParts(r).find(p => p.material === 'plaster').positions.reduce((all, _, i, p) => (i % 3 || all.push([p[i], p[i + 2]]), all), [])
    .map(([x, z]) => Math.hypot(x - corner[0], z - corner[1])))
  const inner = d => inset(contour, .09 + d), r = room({ ceiling: { type: 'floating', width: .6, drop: .3 } })
  for (const corner of inner(.6)) assert.ok(near(r, corner) > .1)
  // 北墙去除后，西墙的边吊直着做到北边线，不斜切。
  assert.ok(near(room({ ceiling: { type: 'floating', width: .6, drop: .3 }, openWalls: [0] }), [.69, .09]) < 1e-6)
  // The rounded edge leaves no gap: slab area equals the ring plus the corner fillets, where the L-shape's one projecting corner cancels one of five.
  const plan = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'plaster'); let n = 0
    for (let i = 0; i < p.length; i += 9) if ([p[i + 1], p[i + 4], p[i + 7]].every(y => Math.abs(y - 3.7) < 1e-9)) n += Math.abs((p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 6] - p[i]) * (p[i + 5] - p[i + 2])) / 2
    return n }
  const poly = c => Math.abs(c.reduce((n, a, i) => { const b = c[(i + 1) % c.length]; return n + a[0] * b[1] - b[0] * a[1] }, 0)) / 2
  const radius = .39, fillet = (1 - Math.PI / 4) * radius ** 2
  assert.ok(Math.abs(plan(r) - (poly(inner(0)) - poly(inner(.6)) + 4 * fillet)) < .01)
})

test('去除的墙若由隔壁的墙整面封住，边吊照常绕一圈并贴到墙面', () => {
  const box = (id, x, z, w, d, extra) => room({ id, contour: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]], ...extra })
  const a = box('a', 0, 0, 3, 3, { openWalls: [2] }), b = box('b', 0, 3, 3, 2)
  assert.deepEqual(backedWalls(a, [a, b]), { 2: { near: 0, far: 0 } })
  assert.deepEqual(backedWalls(a, [a, { ...b, openWalls: [0] }]), {})
  // 只封一半不算；通高隔墙按半个墙厚计，矮墙不算。
  assert.deepEqual(backedWalls(a, [a, box('b', 0, 3, 1.5, 2)]), {})
  const wall = height => [{ level: 1, a: [0, 3], b: [3, 3], height, thickness: .12 }]
  assert.deepEqual(backedWalls(a, [a], wall(3)), { 2: { near: .06, far: .06 } })
  assert.deepEqual(backedWalls(a, [a], wall(1.1)), {})
  // 半截隔墙接一段门头墙，也算整面封住；门头墙下沿高过边吊底面时不算。
  const beam = low => [{ level: 1, elevation: 1, a: [0, 3], b: [1, 3], height: 3, thickness: .12 }, { level: 1, elevation: 1 + low, a: [1, 3], b: [3, 3], height: 3 - low, thickness: .12 }]
  assert.deepEqual(backedWalls(a, [a], beam(2.75)), { 2: { near: .06, far: .06 } })
  assert.deepEqual(backedWalls(a, [a], beam(2.9)), {})
  const edge = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'plaster'); return Math.max(...p.filter((_, i) => i % 3 === 2)) }
  assert.ok(Math.abs(edge({ ...a, _backedWalls: { 2: { near: 0, far: 0 } } }) - 3) < 1e-6)
  // 一半厚一半薄：贴到薄的那段，不留缝。
  assert.ok(Math.abs(edge({ ...a, _backedWalls: { 2: { near: 0, far: .06 } } }) - 3) < 1e-6)
})

/** 边吊底面的三角形，平面坐标。 */
const underside = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'plaster'), low = Math.min(...p.filter((_, i) => i % 3 === 1)), list = []
  for (let i = 0; i < p.length; i += 9) if ([1, 4, 7].every(k => Math.abs(p[i + k] - low) < 1e-6)) list.push([0, 3, 6].map(k => [p[i + k], p[i + k + 2]]))
  return list }
const covers = (list, x, z) => list.filter(([a, b, c]) => { const s = [[a, b], [b, c], [c, a]].map(([p, q]) => (q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0])); return s.every(v => v > 1e-9) || s.every(v => v < -1e-9) }).length

test('放不下两条边吊的窄段做整块平吊，不重叠也不留空', () => {
  // 西南角伸出一条净宽约 1 米的死胡同；镜像后再查一次。
  const shape = [[0, 0], [5, 0], [5, 6], [-2, 6], [-2, 4.8], [0, 4.8]]
  for (const mirror of [1, -1]) {
    const contour = shape.map(([x, z]) => [x * mirror, z])
    if (mirror < 0) contour.reverse()
    const list = underside(room({ contour, ceiling: { type: 'floating', width: .6, drop: .3 } }))
    for (let x = -1.87; x < 4.9; x += .093) for (let z = .13; z < 5.9; z += .087) assert.ok(covers(list, x * mirror, z) <= 1, `${x} ${z} 重叠`)
    for (let x = -1.87; x < 0; x += .093) for (let z = 4.93; z < 5.9; z += .087) assert.equal(covers(list, x * mirror, z), 1, `${x} ${z} 露空`)
  }
})

test('窄段平吊贴到薄隔墙的墙面', () => {
  const contour = [[0, 0], [5, 0], [5, 6], [-2, 6], [-2, 4.8], [0, 4.8]]
  const south = extra => Math.max(...underside(room({ contour, ceiling: { type: 'floating', width: .6, drop: .3 }, ...extra })).flat().filter(p => p[0] < -.5).map(p => p[1]))
  assert.ok(Math.abs(south({}) - 5.91) < 1e-6)
  assert.ok(Math.abs(south({ openWalls: [2], _backedWalls: { 2: { near: .06, far: .06 } } }) - 5.94) < 1e-6)
})

test('边吊在洞口断开时端头垂直于墙', () => {
  const box = [[0, 0], [6, 0], [6, 8], [0, 8]], hole = { x: .1, z: 3, width: 1.8, depth: 2 }
  const west = underside(room({ contour: box, ceiling: { type: 'floating', width: .6, drop: .3 }, _ceilingHoles: [hole] })).flat().filter(([x, z]) => x < .7 && z < 3)
  const last = x => Math.max(...west.filter(p => Math.abs(p[0] - x) < 1e-6).map(p => p[1]))
  assert.ok(last(.09) > 2.8 && Math.abs(last(.09) - last(.69)) < 1e-6)
})

test('指定的墙不做边吊，边吊在墙面处齐平收口', () => {
  // L 形房间凸进来的体块：东侧墙（下标 3）不绕边吊，北侧那条做到体块东墙面为止。
  const low = r => { const { positions: p } = ceilingParts(r).find(v => v.material === 'plaster'), out = []
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i + 1] - 3.8) < 1e-9) out.push([p[i], p[i + 2]])
    return out }
  const beside = r => low(r).some(([x, z]) => x > 3.4 && x < 3.9 && z > 3.3 && z < 4.5)
  assert.ok(beside(room()))
  const bare = room({ ceiling: { type: 'floating', bare: [3] } })
  assert.ok(!beside(bare))
  assert.ok(Math.abs(Math.min(...low(bare).filter(([x, z]) => z > 2.4 && z < 2.92 && x > 3).map(([x]) => x)) - 3.91) < .02)
})

test('凹进去的窄段按 slot 决定做整块平吊', () => {
  // 北侧凹位净宽 1.92 米，两条边吊之间剩 .52 米。
  const shape = [[2, 0], [4.1, 0], [4.1, 4], [0, 4], [0, 1.6], [2, 1.6]]
  const covered = slot => { const { positions: p } = ceilingParts(room({ contour: shape, ceiling: { type: 'floating', width: .7, drop: .3, ...(slot && { slot }) } })).find(v => v.material === 'plaster')
    for (let i = 0; i < p.length; i += 9) if ([1, 4, 7].every(k => Math.abs(p[i + k] - 3.7) < 1e-9)) {
      const t = [0, 3, 6].map(k => [p[i + k], p[i + k + 2]]), side = (a, b) => (b[0] - a[0]) * (1 - a[1]) - (b[1] - a[1]) * (3.05 - a[0]), v = [side(t[0], t[1]), side(t[1], t[2]), side(t[2], t[0])]
      if (v.every(x => x > 1e-9) || v.every(x => x < -1e-9)) return true
    }
    return false }
  assert.equal(covered(), false)
  assert.equal(covered(.6), true)
})

test('窄段两侧墙一样长时，边吊仍与墙平行', () => {
  // 西侧中段凹进去，凹位上下两面墙都是 2 米长。
  const shape = [[0, 1], [2, 1], [2, 0], [6, 0], [6, 5], [2, 5], [2, 2.4], [0, 2.4]]
  const { positions: p } = ceilingParts(room({ contour: shape, ceiling: { type: 'floating', width: .6, drop: .3 } })).find(v => v.material === 'led')
  assert.ok(Math.min(...p.filter((_, i) => i % 3 === 0)) > 2.5)
  for (let i = 0; i < p.length; i += 3) if (p[i + 2] > 1.2 && p[i + 2] < 3.8 && p[i] < 4) assert.ok(p[i] < 2.7)
})
