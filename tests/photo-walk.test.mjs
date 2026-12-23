import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createViewer } from '../server.mjs'
import { builtInEffects, mover, movers } from '../src/appliances.js'
import { movingParts, roomBalance } from '../src/photo-walk.js'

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

test('照片级素材只开放清单目录内的固定类型', async t => {
  const root = await mkdtemp(join(tmpdir(), 'photo-walk-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const source of ['example', 'private']) {
    await mkdir(join(root, source, 'assets'), { recursive: true })
    await copyFile(new URL('../example/project.json', import.meta.url), join(root, source, 'project.json'))
  }
  await mkdir(join(root, 'private', 'photo-walk'))
  await writeFile(join(root, 'private', 'photo-walk', 'manifest.json'), '{"sets":[]}')
  await writeFile(join(root, 'private', 'photo-walk', 'notes.txt'), 'x')
  const load = (port, path) => new Promise((ok, no) => get({ host: '127.0.0.1', port, path }, res => { res.resume(); ok(res.statusCode) }).on('error', no))
  for (const example of [false, true]) {
    const server = await createViewer({ root, example })
    await new Promise(ready => server.listen(0, '127.0.0.1', ready))
    const { port } = server.address()
    try {
      assert.equal(await load(port, '/photo/manifest.json'), example ? 404 : 200)
      for (const path of ['/photo/notes.txt', '/photo/missing.glb', '/photo/../project.json', '/photo/%2e%2e/project.json', '/photo/']) assert.notEqual(await load(port, path), 200)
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
