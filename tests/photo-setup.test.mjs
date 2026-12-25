import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { clientRoot, createClient } from '../src/clients.js'
import { photoStatus } from '../src/render/photo-jobs.js'
import { autoHouse, photoSetup, viewHeight } from '../src/render/photo-setup.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const room = (id, kind, x, z, width, depth, more) => ({ id, name: id, kind, x, z, width, depth, height: 2.8, finishes: {}, openings: [], ...more })
const flat = change => {
  const p = { version: 2, name: '公寓', kelvin: 4000, materials: [{ id: 'shiny', surface: 'floor', roughness: .1 }], items: [],
    rooms: [room('living', 'lounge', 0, 0, 6, 5), room('bath', 'bath', 0, 0, 2, 2, { finishes: { floor: 'shiny' } }), room('balcony', 'terrace', 0, 5, 6, 1.5)] }
  change?.(p)
  return p
}

test('按户型推出分区：小房间在前，阳台算露天，抛光地面有倒影，曝光留给打包时测量', () => {
  const house = autoHouse(flat()), zone = house.zones.f1
  assert.deepEqual(Object.keys(house.zones), ['f1']); assert.equal(house.auto, true)
  assert.deepEqual(Object.keys(zone.rooms), ['bath', 'living', 'balcony']); assert.deepEqual(zone.open, ['balcony']); assert.equal(zone.yard, true)
  assert.deepEqual(zone.mirror, { bath: 'RC_Mat_shiny' }); assert.equal(zone.rooms.living[6], null); assert.equal(zone.stair, null)
  // y 向北，等于项目的 −z。
  assert.deepEqual(zone.rooms.living.slice(0, 4), [0, -5, 6, 0]); assert.equal(zone.extra.length, 1)
  // 灯的颜色是烘焙时定的，不跟项目色温走，网页再按滑块换算。
  assert.equal(zone.light.living.k, 3000)
  const [x, y] = zone.rooms.living[7]; assert.ok(x > 0 && x < 6 && y > -5 && y < 0)
})

test('反射探针避开高柜，曝光和楼高可以指定', () => {
  const at = p => autoHouse(p).zones.f1.rooms.living[7], tall = { id: 'case', name: '柜', room: 'living', size: [1, 2.4, 1], position: [at(flat())[0], 0, -at(flat())[1]], rotation: [0, 0, 0] }
  const moved = at(flat(p => { p.items.push(tall) })); assert.ok(Math.hypot(moved[0] - tall.position[0], -moved[1] - tall.position[2]) > .6)
  assert.equal(viewHeight(flat()), 24); assert.equal(viewHeight(flat(p => { p.rooms.push(room('yard', 'courtyard', 6, 0, 3, 5)) })), 0); assert.equal(viewHeight(flat(), { view: 60 }), 60)
  const house = autoHouse(flat(), { view: 0, ev: { living: .2 }, sun: [200, 30] })
  assert.deepEqual(house.zones.f1.ev, { living: .2 }); assert.deepEqual(house.sun, [200, 30]); assert.ok(house.zones.f1.farGround); assert.equal(autoHouse(flat()).zones.f1.farGround, undefined)
})

test('多层房子每层一个分区，数值都有效', () => {
  const house = autoHouse(example), text = JSON.stringify(house), rooms = Object.values(house.zones).flatMap(z => Object.keys(z.rooms))
  assert.deepEqual(rooms.toSorted(), example.rooms.map(r => r.id).toSorted()); assert.ok(!text.includes('NaN'))
  for (const z of Object.values(house.zones)) for (const r of Object.values(z.rooms)) assert.ok(r.every((v, i) => i === 6 ? v === null : i === 7 ? v.every(Number.isFinite) : Number.isFinite(v)))
})

test('手工配置原样使用；客户项目自动配置，借用主项目的 Python', async t => {
  const hub = await realpath(await mkdtemp(join(tmpdir(), 'photo-setup-')))
  t.after(() => rm(hub, { recursive: true, force: true }))
  const own = await clientRoot(hub, (await createClient(hub, { name: '甲' })).id), dir = join(own, 'private', 'photo-studio'), bin = join(hub, 'private', 'photo-studio', '.venv', 'bin')
  await writeFile(join(own, 'private', 'project.json'), JSON.stringify(flat()))
  const before = process.env.PHOTO_PYTHON; delete process.env.PHOTO_PYTHON; t.after(() => { if (before) process.env.PHOTO_PYTHON = before })
  assert.match((await photoStatus(own)).reason, /Python/)
  await mkdir(bin, { recursive: true }); await writeFile(join(bin, 'python'), '#!/bin/sh\n'); await chmod(join(bin, 'python'), 0o755)
  const status = await photoStatus(own); assert.equal(status.ready, true); assert.equal(status.auto, true); assert.deepEqual(status.zones.map(z => [z.id, z.state]), [['f1', 'missing']])
  // 轮廓改了，自动配置跟着变，不要求重新设置。
  await writeFile(join(own, 'private', 'project.json'), JSON.stringify(flat(p => { p.rooms[0].width = 7 }))); assert.equal((await photoStatus(own)).ready, true)
  assert.equal((await photoSetup(own)).house.zones.f1.rooms.living[2], 7)
  await mkdir(dir, { recursive: true }); const hand = { version: 1, zones: { mine: { label: '一层', level: 1, size: [4096, 4096, 2048], rooms: { living: [] } } } }
  await writeFile(join(dir, 'house.json'), JSON.stringify(hand)); const set = await photoSetup(own)
  assert.deepEqual(set.house, hand); assert.equal(set.auto, false); assert.equal(set.reference, null); assert.match((await photoStatus(own)).reason, /reference\.json/)
})
