import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createViewer } from '../server.mjs'
import { designKey, photoPanel, span } from '../src/photo-panel.js'
import { changedOutline, photoStatus, startPhoto, stopPhoto, zoneSignature, zoneSteps } from '../src/render/photo-jobs.js'

// 有 Python 环境时会真的开始烘焙，测试里去掉。
delete process.env.PHOTO_PYTHON
const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const [first, second] = example.rooms
const zone = { label: '一层', level: 1, size: [4096, 4096, 2048], rooms: { [first.id]: [] } }
const item = { id: 'lamp', name: '灯', room: first.id, asset: 'lamp.glb', size: [1, 1, 1], position: [1, 0, 1], rotation: [0, 0, 0] }
const design = change => { const p = { ...structuredClone(example), items: [structuredClone(item)] }; change?.(p); return p }
const shellOf = r => [r.contour || [r.x, r.z, r.width, r.depth], r.elevation, r.height]

test('只有影响画面的改动才会让楼层过期', () => {
  const sign = zoneSignature(design(), zone), after = change => zoneSignature(design(change), zone)
  assert.equal(after(p => { p.rooms[0].name = '新名字'; p.items[0].name = '落地灯'; p.lighting = 'night'; p.kelvin = 4000 }), sign)
  assert.equal(after(p => { p.items[0].position[0] += 1e-7 }), sign)
  assert.notEqual(after(p => { p.items[0].position[0] += .1 }), sign)
  assert.notEqual(after(p => { p.items[0].asset = 'other.glb' }), sign)
  assert.notEqual(after(p => { p.rooms[0].finishes.floor = 'something_else' }), sign)
  // Another zone's furniture is not this zone's business.
  assert.equal(after(p => { p.items.push({ ...item, id: 'far', room: second.id }) }), sign)
})

test('房间轮廓、标高或层高改动会被识别，要求重新设置', () => {
  const reference = { rooms: Object.fromEntries(example.rooms.map(r => [r.id, { shell: shellOf(r) }])) }
  assert.deepEqual(changedOutline(design(), reference), [])
  assert.deepEqual(changedOutline(design(p => { p.rooms[0].height += .1 }), reference), [first.id])
  assert.deepEqual(changedOutline(design(p => { p.rooms.pop() }), reference), [example.rooms.at(-1).id])
})

test('天光、各方向阳光和灯光分开计算，最后才打包', () => {
  const ids = zoneSteps(zone, 'out').map(s => s.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(['sky-A', 'sun-A', 'lamp-A', 'cast'].every(id => ids.includes(id)))
  // 每个太阳方向一张贴图，数量跟着配置走。
  const layers = zoneSteps(zone, 'out', 5).find(s => s.id === 'sun-A').run[1]
  assert.equal(layers.length, 1 + 5)
  assert.deepEqual(ids.slice(-3), ['shell', 'export', 'pack'])
})

async function project(t, set) {
  const root = await mkdtemp(join(tmpdir(), 'photo-jobs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'example'), { recursive: true })
  await copyFile(new URL('../example/project.json', import.meta.url), join(root, 'example', 'project.json'))
  const studio = join(root, 'private', 'photo-studio')
  await mkdir(join(studio, '.venv', 'bin'), { recursive: true })
  await mkdir(join(root, 'private', 'photo-walk'))
  const write = (file, data) => writeFile(join(root, 'private', file), JSON.stringify(data))
  await write('project.json', example)
  if (set) {
    await write('photo-studio/house.json', { zones: { g: zone } })
    await write('photo-studio/reference.json', { items: {}, rooms: Object.fromEntries(example.rooms.map(r => [r.id, { shell: shellOf(r) }])) })
    await writeFile(join(studio, '.venv', 'bin', 'python'), '#!/bin/sh\n')
    await chmod(join(studio, '.venv', 'bin', 'python'), 0o755)
  }
  return { root, write }
}

test('没有配置时说明原因并拒绝启动，过期与最新状态按签名判断', async t => {
  const empty = await project(t, false)
  assert.equal((await photoStatus(empty.root)).ready, false)
  await assert.rejects(startPhoto(empty.root), /缺少照片级所需的 Python/)
  const { root, write } = await project(t, true)
  assert.equal((await photoStatus(root)).zones[0].state, 'missing')
  await write('photo-walk/manifest.json', { version: 2, sets: [{ id: 'g', sign: zoneSignature(example, zone), rooms: {} }] })
  const now = await photoStatus(root)
  assert.equal(now.ready, true)
  assert.equal(now.zones[0].state, 'ready')
  assert.deepEqual(now.zones[0].rooms, [first.id])
  await assert.rejects(startPhoto(root), /已经是最新/)
  await assert.rejects(startPhoto(root, ['nope']), /楼层无效/)
  await assert.rejects(stopPhoto(root), /没有正在进行/)
  // A job whose process is gone is reported as interrupted, never as running.
  await write('photo-studio/job.json', { id: 'x', pid: 2 ** 22 + 1, state: 'running', zones: ['g'], done: 1, total: 3 })
  assert.equal((await photoStatus(root)).job.state, 'interrupted')
  const taller = structuredClone(example); taller.rooms[0].height += .2
  await write('project.json', taller)
  const blocked = await photoStatus(root)
  assert.equal(blocked.ready, false)
  assert.match(blocked.reason, /标高或层高/)
})

test('照片级接口只在个人项目中开放，写操作拒绝跨站请求', async t => {
  const { root } = await project(t, true)
  for (const demo of [false, true]) {
    const server = await createViewer({ root, example: demo })
    await new Promise(ready => server.listen(0, '127.0.0.1', ready))
    const at = 'http://127.0.0.1:' + server.address().port + '/api/photo'
    try {
      const got = await fetch(at)
      if (demo) { assert.deepEqual((await got.json()).zones, []); assert.equal((await fetch(at, { method: 'DELETE' })).status, 405); continue }
      assert.equal((await got.json()).zones[0].id, 'g')
      const foreign = await fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.test' }, body: '{}' })
      assert.equal(foreign.status, 403)
      assert.equal((await fetch(at, { method: 'DELETE' })).status, 409)
    } finally { server.close(); server.closeAllConnections() }
  }
})

test('3D 实景只在画面与设计一致时使用照片级', async () => {
  const zones = [{ id: 'g', state: 'ready', rooms: [first.id], bakedAt: 'a' }, { id: 'u', state: 'stale', rooms: [second.id], bakedAt: 'b' }]
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ ready: true, zones, job: null }))
  try {
    const panel = photoPanel({ el: () => ({}), button: () => ({}), notify() {}, redraw() {}, active: () => false, dirty: () => false })
    const p = design()
    assert.equal(panel.rooms(p, null, 'v1', true), null)
    await new Promise(r => setTimeout(r, 10))
    const rooms = panel.rooms(p, null, 'v1', true)
    assert.deepEqual([...rooms], [first.id])
    assert.equal(rooms.version, 'a,b')
    p.lighting = 'night'
    assert.ok(panel.rooms(p, null, 'v1', false))
    p.items[0].position[0] += .5
    assert.equal(panel.rooms(p, null, 'v1', false), null)
    p.items[0].position[0] = item.position[0]
    assert.ok(panel.rooms(p, null, 'v1', false))
    assert.equal(panel.rooms(p, { [first.id]: { floor: 'trial' } }, 'v1', false), null)
  } finally { globalThis.fetch = real }
  assert.notEqual(designKey(design()), designKey(design(p => { p.items = [] })))
  assert.equal(span(20), '1 分钟')
  assert.equal(span(5400), '1 小时 30 分钟')
})
