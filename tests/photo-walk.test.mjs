import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createViewer } from '../server.mjs'
import { builtInEffects, deviceBank, lamps, mover, movers, stripLights } from '../src/appliances.js'
import { capsule, movingParts, photoStudy, roomBalance, stillness, subpixel, sunVector, sunWeights } from '../src/photo-walk.js'

const slots = 40, bodies = 8
const uniformSet = () => ({
  uMove: { value: Array.from({ length: slots }, () => new T.Matrix4()) }, uBodies: { value: 0 },
  uBody0: { value: Array.from({ length: bodies }, () => new T.Vector3()) }, uBody1: { value: Array.from({ length: bodies }, () => new T.Vector3()) },
  uBodyGlow: { value: new Array(bodies).fill(0) }
})

test('照片级漫游只移动门扇自身的烘焙面，墙和门框留在原位', () => {
  const block = (w, h, d, x, y, z) => new T.BoxGeometry(w, h, d).translate(x, y, z)
  // One merged mesh, as exported: door leaf first, then a jamb and a wall that touch it.
  const leaf = block(.9, 2, .04, 0, 1, 0), size = leaf.attributes.position.count
  const baked = new T.Mesh(mergeGeometries([leaf, block(.05, 2.1, .1, .475, 1.05, 0), block(4, 3, .1, 2.5, 1.5, 0)]))
  baked.userData.baked = true
  const photo = new T.Scene(), live = new T.Scene(), door = new T.Group(), camera = new T.PerspectiveCamera()
  photo.add(baked); photo.updateMatrixWorld(true)
  door.add(new T.Mesh(block(.88, 1.98, .04, 0, 1, 0)))
  live.add(door)
  const forget = mover(door, { grow: [.02, .02, .05] }), uniforms = uniformSet(), parts = movingParts(uniforms)
  try {
    parts.update(movers, photo, camera)
    assert.equal(baked.geometry.getAttribute('part'), undefined, '关闭时不做标记')
    door.position.set(1, 0, 0)
    parts.update(movers, photo, camera)
    const part = baked.geometry.getAttribute('part').array
    assert.ok(part.slice(0, size).every(i => i === 1))
    assert.ok(part.slice(size).every(i => i === 0))
    assert.deepEqual(new T.Vector3().applyMatrix4(uniforms.uMove.value[1]).toArray(), [1, 0, 0])
    door.position.set(0, 0, 0)
    parts.update(movers, photo, camera)
    assert.deepEqual(uniforms.uMove.value[1].elements, new T.Matrix4().elements)
  } finally { forget() }
  assert.equal(movers.has(door), false)
})

test('没有对应烘焙模型的部件不占用名额', () => {
  const photo = new T.Scene(), live = new T.Scene(), uniforms = uniformSet(), parts = movingParts(uniforms), undo = []
  for (let i = 0; i < slots + 5; i++) {
    const far = new T.Group()
    far.add(new T.Mesh(new T.BoxGeometry(1, 1, 1)))
    live.add(far)
    undo.push(mover(far))
    far.position.x = 1
  }
  try {
    parts.update(movers, photo, new T.PerspectiveCamera())
    assert.ok([...parts.slots.values()].every(s => s.i === 0))
    assert.ok(uniforms.uMove.value.every(m => m.equals(new T.Matrix4())))
  } finally { for (const fn of undo) fn() }
})

test('名额用完后，关好的部件让出名额', () => {
  const n = slots + 3, block = i => new T.BoxGeometry(.4, 1, .02).translate(i, 0, 0), size = 24
  const baked = new T.Mesh(mergeGeometries(Array.from({ length: n }, (_, i) => block(i))))
  baked.userData.baked = true
  const photo = new T.Scene(), live = new T.Scene(), uniforms = uniformSet(), parts = movingParts(uniforms), camera = new T.PerspectiveCamera(), undo = [], doors = []
  photo.add(baked); photo.updateMatrixWorld(true)
  for (let i = 0; i < n; i++) { const g = new T.Group(); g.add(new T.Mesh(block(i))); live.add(g); doors.push(g); undo.push(mover(g)) }
  const number = i => baked.geometry.getAttribute('part').array[i * size]
  try {
    for (const g of doors) g.position.z = 1
    parts.update(movers, photo, camera)
    assert.equal(new Set(doors.slice(0, slots - 1).map((_, i) => number(i))).size, slots - 1)
    assert.equal(number(n - 1), 0, '名额不够时先不动')
    doors[0].position.z = 0
    parts.update(movers, photo, camera)
    assert.equal(number(0), 0)
    assert.ok(number(slots - 1) > 0, '有门关上后再试一次')
    assert.equal(new T.Vector3().applyMatrix4(uniforms.uMove.value[number(slots - 1)]).z, 1)
  } finally { for (const fn of undo) fn() }
})

test('灯罩和灯带换算成发光体，逐灯开关与房间灯带分开', () => {
  const box = (w, h, d) => new T.Box3(new T.Vector3(-w / 2, -h / 2, -d / 2), new T.Vector3(w / 2, h / 2, d / 2))
  const globe = capsule(box(.12, .12, .12)), strip = capsule(box(1.4, .004, .026))
  assert.ok(Math.abs(globe.radius - .06) < 1e-6 && globe.a.equals(globe.b) && globe.half === 0)
  assert.ok(Math.abs(strip.b.x - strip.a.x - 1.374) < 1e-6 && strip.half === .7)

  const lit = name => new T.Mesh(new T.BoxGeometry(.1, .1, .1), new T.MeshStandardMaterial({ name, emissive: 0xffffff, emissiveIntensity: 6 }))
  const holders = new Map(), add = (item, mesh) => { const model = new T.Group(); mesh.userData.rcNode = 0; model.add(mesh); holders.set(item.id, { item, roomId: 'r', holder: new T.Group(), model }); return mesh }
  const items = [{ id: 'a', name: '床头壁灯', room: 'r', asset: 'a.glb', interaction: { power: true, bindings: [{ node: 0, action: 'light', trigger: 'power', axis: 'y', amount: 1.5 }] } }, { id: 'c', name: '衣柜', room: 'r', asset: 'c.glb' }]
  const globeMesh = add(items[0], lit('suite_globe')), led = add(items[1], lit('suite_led')), before = led.material
  let cove = 1
  const bank = deviceBank({ p: { rooms: [{ id: 'r' }], items }, itemHolders: holders, act() {}, texture: null }), strips = stripLights({ itemHolders: holders, level: () => cove })
  bank.update(0, 0); strips.update()
  assert.equal(lamps.get(globeMesh).on(), 1)
  assert.equal(led.material.emissiveIntensity, 6)
  bank.patch(bank.records.get('a'), { power: false }); cove = 0
  for (let i = 0; i < 60; i++) bank.update(.1, 0)
  strips.update()
  assert.ok(lamps.get(globeMesh).on() < .001 && globeMesh.material.emissiveIntensity < .001)
  assert.equal(led.material.emissiveIntensity, 0)
  strips.dispose(); bank.dispose()
  assert.equal(led.material, before)
  assert.equal(lamps.size, 0)
})

test('水从模型的龙头口流出', () => {
  const g = new T.Group(), tip = new T.Mesh(new T.BoxGeometry(.04, .1, .04))
  tip.name = 'tip'
  tip.position.set(-.03, 1.1, .01)
  g.add(tip)
  builtInEffects(g, { name: '水槽台面柜', size: [1, .9, .6] }, [])
  const jet = g.children.at(-1), box = new T.Box3().setFromObject(jet)
  g.userData.device.update({ power: true, level: 80 }, 0, 0, 0)
  assert.equal(jet.visible, true)
  assert.ok(Math.abs(box.max.y - 1.054) < .002 && Math.abs(box.min.y - .904) < .002)
  assert.ok(Math.abs(jet.position.x + .03) < .001 && Math.abs(jet.position.z - .01) < .001)
})

test('照片级素材与导览配音只开放清单目录内的固定类型', async t => {
  const root = await mkdtemp(join(tmpdir(), 'photo-walk-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const source of ['example', 'private']) {
    await mkdir(join(root, source, 'assets'), { recursive: true })
    await copyFile(new URL('../example/project.json', import.meta.url), join(root, source, 'project.json'))
  }
  await mkdir(join(root, 'private', 'photo-walk'))
  await writeFile(join(root, 'private', 'photo-walk', 'manifest.json'), '{"sets":[]}')
  await writeFile(join(root, 'private', 'photo-walk', 'notes.txt'), 'x')
  await mkdir(join(root, 'private', 'narration'))
  const clip = 'a1b2c3d4e5f6a7b8c9d0.m4a'
  for (const name of ['index.json', clip, 'notes.txt']) await writeFile(join(root, 'private', 'narration', name), '{}')
  const load = (port, path) => new Promise((ok, no) => get({ host: '127.0.0.1', port, path }, res => { res.resume(); ok(res.statusCode) }).on('error', no))
  for (const example of [false, true]) {
    const server = await createViewer({ root, example })
    await new Promise(ready => server.listen(0, '127.0.0.1', ready))
    const { port } = server.address()
    try {
      assert.equal(await load(port, '/photo/manifest.json'), example ? 404 : 200)
      for (const name of ['index.json', clip]) assert.equal(await load(port, '/narration/' + name), example ? 404 : 200)
      for (const path of ['/narration/notes.txt', '/narration/../project.json', '/narration/%2e%2e/project.json', '/photo/notes.txt', '/photo/missing.glb', '/photo/../project.json', '/photo/%2e%2e/project.json', '/photo/']) assert.notEqual(await load(port, path), 200)
    } finally { server.close(); server.closeAllConnections() }
  }
})

test('照片级灯光按烘焙时的设置折算，关灯为零，拉窗帘只减日光', () => {
  const kelvinToColor = k => ({ r: 1, g: k / 4000, b: k / 5000 }), baked = { down: 40, cove: 60, main: 20, k: 3000, curtain: true, sheer: true }
  const at = (change, curtained = true) => roomBalance({ ...baked, ...change }, baked, { kelvinToColor, curtained })
  assert.deepEqual(at({}).lamp.toArray(), [1, 1, 1])
  assert.equal(at({}).day, 1)
  assert.deepEqual(at({ down: 0, cove: 0, main: 0 }).lamp.toArray(), [0, 0, 0])
  assert.ok(at({ down: 20, cove: 30, main: 10 }).lamp.x === .5)
  assert.ok(at({ k: 4000 }).lamp.z > 1)
  assert.ok(at({ down: 100, cove: 100, main: 100 }).lamp.x <= 2)
  const closed = at({ curtain: false })
  assert.ok(closed.day < .5)
  assert.deepEqual(closed.lamp.toArray(), [1, 1, 1])
  assert.equal(at({ curtain: false }, false).day, 1)
})

test('阳光在烘焙过的方向上取精确结果，方向之间平滑过渡', () => {
  const baked = [[220, 24], [180, 33], [105, 14], [255, 14]].map(sunVector)
  const exact = sunWeights(baked, sunVector([105, 14]))
  assert.ok(exact[2] > .9999)
  const between = sunWeights(baked, sunVector([200, 28]))
  assert.ok(Math.abs(between.reduce((a, b) => a + b) - 1) < 1e-9)
  assert.ok(between[0] > .3 && between[1] > .3 && between[2] < .02)
  // 平面上方为 -Z，方位角顺时针：西南的太阳在 -X、+Z 一侧。
  const { x, y, z } = sunVector([220, 24])
  assert.ok(x < 0 && y > 0 && z > 0)
})

test('照片级画面按日照条的太阳取光，关闭日照时用定稿阳光', () => {
  assert.equal(photoStudy(null), null)
  const low = photoStudy({ direction: { x: .9, y: -.2, z: .1 }, altitude: -8 })
  assert.ok(low.at.y > 0 && Math.abs(low.at.length() - 1) < 1e-9)
  assert.deepEqual(low.beam, [0, 0, 0])
})

test('停住后的画面逐帧错开不到一个像素，一动就从头开始', () => {
  const spots = Array.from({ length: 48 }, (_, n) => subpixel(n))
  assert.deepEqual(spots[0], [0, 0])
  assert.ok(spots.every(([x, y]) => Math.abs(x) <= .5 && Math.abs(y) <= .5))
  assert.equal(new Set(spots.map(String)).size, 48)
  for (const axis of [0, 1]) assert.ok(Math.abs(spots.reduce((sum, p) => sum + p[axis], 0) / 48) < .03)
  const still = stillness()
  assert.deepEqual([still.next([1, 2]), still.next([1, 2]), still.next([1, 2 + 1e-7])], [0, 1, 2])
  assert.equal(still.next([1, 2.01]), 0)
  assert.equal(still.next([1, 2.01]), 1)
  assert.equal(still.next([1, 2.01, 5]), 0)
  still.reset()
  assert.equal(still.next([1, 2.01, 5]), 0)
})
