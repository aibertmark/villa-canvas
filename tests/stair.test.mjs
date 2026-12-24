import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStore } from '../mcp/store.mjs'
import { createTools } from '../mcp/tools.mjs'
import { placeStair, removeStair, stairCore, stairParts, stairPlan, suggestStair, withStair } from '../src/stair.js'
import { validateProject } from '../src/validate.js'
import { visualModel } from '../src/visual.js'

// Fictional four-storey house. The top floor leaves the well uncovered.
function house() {
  const room = (id, level, elevation, x, width, kind = 'empty') => ({ id, name: id, kind, level, elevation, x, z: 0, width, depth: 9, height: 2.9, finishes: { floor: 'f', wall: 'w', wood: 'o' } })
  return { version: 2, title: '虚构四层', routes: [],
    rooms: [room('base', -1, -3.2, 0, 6), room('hall', 1, 0, 0, 6, 'open_hall'), room('second', 2, 3.4, 0, 6, 'stair'), room('third', 3, 6.6, 2, 4)],
    materials: [['f', 'floor'], ['w', 'wall'], ['o', 'wood']].map(([id, surface]) => ({ id, name: id, surface, color: '#aabbcc' })),
    render: { layout: { stairWell: { x: .1, z: 3, width: 1.9, depth: 3.2 } } } }
}

test('楼梯从最低层连续到最高层，各层踏步对位且逐级等高', () => {
  const core = stairCore(validateProject(house()))
  assert.deepEqual(core.flights.map(f => [f.from, f.to]), [[-1, 1], [1, 2], [2, 3]])
  core.flights.forEach((f, i) => {
    assert.ok(Math.abs(f.base + f.rise - core.floors[i + 1].elev) < 1e-9)
    assert.ok(f.riser <= .185 && f.riser > .15)
    assert.ok(f.angles.every((a, k) => !k || a > f.angles[k - 1]))
    // Leaves on the north-east, arrives on the south-east.
    assert.ok(core.at(f.angles[1], 1)[1] < core.center[1])
    assert.ok(core.at(f.angles.at(-2), 1)[1] > core.center[1])
  })
})

test('构件不越出梯井，电梯筒逐层相接', () => {
  const project = house(), core = stairCore(project), groups = stairParts(core), { rect } = core
  assert.deepEqual(groups.map(g => g.room), ['base', 'hall', 'second', 'third'])
  for (const { parts } of groups) {
    for (const { material, positions } of parts) {
      assert.equal(positions.length % 9, 0)
      assert.ok(positions.every(Number.isFinite))
      if (material !== 'wood') continue
      // Handrails sit on the slab edge, half their width outside the opening.
      for (let i = 0; i < positions.length; i += 3) {
        assert.ok(positions[i] >= rect.x0 - .03 && positions[i] <= rect.x1 + .03)
        assert.ok(positions[i + 2] >= rect.z0 - .03 && positions[i + 2] <= rect.z1 + .03)
      }
    }
  }
  const span = g => { const ys = g.parts.find(p => p.material === 'glass').positions.filter((_, i) => i % 3 === 1); return [Math.min(...ys), Math.max(...ys)] }
  assert.ok(span(groups[0])[0] <= -3.2 + 1e-9)
  for (let i = 1; i < groups.length; i++) assert.ok(span(groups[i - 1])[1] >= core.floors[i].elev - 1e-9)
  // The top floor has guards but no steps.
  assert.ok(!groups.at(-1).parts.some(p => p.material === 'wash'))
})

test('每级踏步都有藏光，靠墙段装扶手支架，临空段用护栏', () => {
  const core = stairCore(house()), groups = stairParts(core)
  for (const [i, flight] of core.flights.entries()) {
    const led = groups[i].parts.find(p => p.material === 'led').positions, ys = led.filter((_, k) => k % 3 === 1)
    for (let n = 1; n < flight.risers; n++) {
      const top = flight.base + flight.riser * n
      assert.ok(ys.some(y => y < top - .04 && y > top - .06), '第 ' + n + ' 级')
    }
    const wash = groups[i].parts.find(p => p.material === 'wash')
    assert.equal(wash.positions.length / 3, wash.alphas.length)
  }
  // The well stands 10 cm from the west wall. North and south are open floor.
  const { rect } = core, middle = (rect.z0 + rect.z1) / 2
  assert.equal(core.walled(0, [rect.x0 - .3, middle]), true)
  assert.equal(core.walled(0, [(rect.x0 + rect.x1) / 2, rect.z0 - .3]), false)
})

test('顶层梯口紧靠墙时扶手上墙并补平窄缝，露台栏杆边仍用玻璃护栏', () => {
  const terrace = openings => {
    const project = house()
    project.rooms.push({ ...project.rooms[3], id: 'deck', name: 'deck', kind: 'terrace', x: 0, z: 6.5, width: 2, depth: 2, openings })
    project.rooms[3] = { ...project.rooms[3], x: 2, width: 4 }
    return project
  }
  const window = [{ id: 'w', kind: 'window', wall: 0, offset: .5, width: 1, height: 1.2, sill: .9 }]
  // 梯口南侧（z = 6.2）的构件顶点。
  const beside = (project, material, z0, z1) => {
    const p = stairParts(stairCore(project)).at(-1).parts.find(q => q.material === material)?.positions || []
    return p.filter((_, i) => i % 3 === 0).map((x, i) => [x, p[i * 3 + 1], p[i * 3 + 2]]).filter(v => v[0] < 1.6 && v[2] > z0 && v[2] < z1)
  }
  assert.equal(stairCore(terrace([])).wallBeside(1), null)
  assert.ok(beside(terrace([]), 'glass', 6.1, 6.3).length)
  const walled = terrace(window)
  assert.ok(Math.abs(stairCore(walled).wallBeside(1) - .3) < 1e-9)
  assert.equal(beside(walled, 'glass', 6.1, 6.3).length, 0)
  assert.ok(beside(walled, 'metal', 6.35, 6.51).length)
  const floor = beside(walled, 'wood', 6.19, 6.51).filter(v => Math.abs(v[1] - 6.6) < 1e-9).map(v => v[2])
  assert.ok(Math.min(...floor) < 6.21 && Math.max(...floor) > 6.49)
})

test('平面标注：中间层北上南下，镜像后互换，首末层只有单向', () => {
  const project = house()
  const labels = level => stairPlan(stairCore(project), level).labels.map(l => [l.text, l.to, l.at[1] < 4.6 ? '北' : '南'])
  assert.deepEqual(labels(1), [['上', 2, '北'], ['下', -1, '南']])
  assert.deepEqual(labels(-1), [['上', 1, '北']])
  assert.deepEqual(labels(3), [['下', 2, '南']])
  project.render.layout.stairDirection = 'south-up'
  assert.deepEqual(labels(1), [['上', 2, '南'], ['下', -1, '北']])
})

test('楼梯穿过的天花开洞，未设置梯井的项目不受影响', () => {
  const model = visualModel(house())
  assert.deepEqual(model.rooms.filter(r => r._ceilingHoles).map(r => r.id), ['base', 'hall', 'second'])
  assert.equal(model._stair.groups.length, 4)
  const plain = house()
  delete plain.render
  assert.equal(visualModel(plain)._stair, undefined)
  const bad = house()
  bad.render.layout.stairWell.facing = 'up'
  assert.throws(() => validateProject(bad), /facing/)
})

test('四个朝向都能摆放，构件随梯井旋转，出入口与上楼侧一致', () => {
  for (const [facing, width, depth, sides] of [['east', 1.9, 3.2, ['north', 'south']], ['west', 1.9, 3.2, ['north', 'south']], ['south', 3.2, 1.9, ['east', 'west']], ['north', 3.2, 1.9, ['east', 'west']]]) {
    for (const upSide of sides) {
      const project = house()
      // Open the top floor fully so every orientation lands inside a room.
      Object.assign(project.rooms[3], { x: 0, width: 6 })
      placeStair(project, { well: { x: 1, z: 3, width, depth, facing }, upSide })
      validateProject(project)
      const core = stairCore(project), { rect } = core, steps = stairParts(core)[0].parts.find(p => p.material === 'wood').positions
      assert.equal(core.upSide, upSide)
      const xs = steps.filter((_, i) => i % 3 === 0), zs = steps.filter((_, i) => i % 3 === 2)
      for (const [got, want] of [[Math.min(...xs), rect.x0], [Math.max(...xs), rect.x1], [Math.min(...zs), rect.z0], [Math.max(...zs), rect.z1]]) assert.ok(Math.abs(got - want) < 1e-6, facing)
      const [ux, uz] = stairPlan(core, 1).labels[0].at, [dx, dz] = stairPlan(core, 1).labels[1].at
      const actual = upSide === 'north' ? uz < dz : upSide === 'south' ? uz > dz : upSide === 'east' ? ux > dx : ux < dx
      assert.ok(actual, facing + ' ' + upSide)
    }
  }
  assert.throws(() => placeStair(house(), { upSide: 'east' }), /不能从东侧/)
})

test('拖动时洞口跟随，压墙自动吸附，过远则拒绝且不改原项目', () => {
  const project = house()
  project.rooms[3].x = 3
  project.rooms[3].width = 3
  placeStair(project, { well: { x: 1, z: 3 } })
  const before = JSON.stringify(project)
  const moved = withStair(project, { well: { x: .5, z: 4 } })
  assert.deepEqual(moved.rooms[1].voids.map(v => [v.id, v.x, v.z]), [['stairwell', .5, 4]])
  const snapped = withStair(project, { well: { x: -.1 } }).render.layout.stairWell
  assert.ok(snapped.x > 0 && snapped.x < .1)
  assert.throws(() => withStair(project, { well: { x: 2 } }), /third/)
  assert.throws(() => withStair(project, { well: { x: 20 } }), /不在任何房间/)
  assert.equal(JSON.stringify(project), before)
  removeStair(project)
  assert.ok(project.rooms.every(r => !r.voids))
  assert.ok(suggestStair(project))
})

test('MCP 设置梯井时只在中间各层楼板开洞，可重复执行并保留其他洞口', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rc-stair-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'private'))
  const project = house()
  delete project.render
  project.rooms[1].voids = [{ id: 'other', name: '其他', x: 4, z: 1, width: 1, depth: 1 }]
  await writeFile(join(root, 'private', 'project.json'), JSON.stringify(project))
  const tool = createTools(createStore({ root })).find(x => x.name === 'rc_batch_geometry')
  for (const depth of [3, 3.2]) {
    const result = await tool.run({ action: 'set_stair', well: { x: .1, z: 3, width: 1.9, depth }, upSide: 'north', elevatorStyle: 'square-glass' })
    assert.deepEqual(result.opened, ['hall', 'second'])
    assert.deepEqual([result.stair.upSide, result.stair.style.elevatorStyle, result.stair.flights.length], ['north', 'square-glass', 3])
  }
  await assert.rejects(tool.run({ action: 'set_stair', well: { x: 1.5 } }), /third/)
  const saved = JSON.parse(await readFile(join(root, 'private', 'project.json'), 'utf8'))
  assert.deepEqual(saved.rooms.map(r => (r.voids || []).map(v => v.id)), [[], ['other', 'stairwell'], ['stairwell'], []])
  assert.equal(saved.rooms[2].voids[0].depth, 3.2)
  await tool.run({ action: 'remove_stair' })
  const auto = await tool.run({ action: 'set_stair' })
  assert.equal(auto.saved, true)
  assert.ok(auto.stair.well.x >= 0)
})

test('弧形玻璃木梯：外沿收成圆弧，踢面同踏步，实板电梯带可替换的门', async () => {
  const { stairCore, stairParts } = await import('../src/stair.js')
  const room = (id, level, elevation) => ({ id, name: id, kind: 'lounge', level, elevation, x: 0, z: 0, width: 6, depth: 8, height: 3, openings: [], finishes: {} })
  const project = { rooms: [room('a', 1, 0), room('b', 2, 3.2)], render: { layout: { stairStyle: 'curved_glass', elevatorStyle: 'bronze-panel', stairWell: { x: .1, z: 2, width: 1.84, depth: 3.2 } } } }
  const core = stairCore(project), [ground] = stairParts(core)
  const kinds = new Set(ground.parts.map(p => p.material))
  for (const k of ['wood', 'bronze', 'amber', 'liftdoor', 'glass', 'led']) assert.ok(kinds.has(k), k)
  assert.ok(!kinds.has('plaster') || ground.parts.find(p => p.material === 'plaster').positions.every((v, i, all) => i % 3 || Math.hypot(v - core.center[0], all[i + 2] - core.center[1]) <= core.rElev))
  const wood = ground.parts.find(p => p.material === 'wood').positions
  for (let i = 0; i < wood.length; i += 3) assert.ok(Math.hypot(wood[i] - core.center[0], wood[i + 2] - core.center[1]) < core.round + .01)
})
