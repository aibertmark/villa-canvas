import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { cloudJob, patience, pool, publishCloud, receive } from '../src/render/photo-cloud.js'
import { zoneSteps } from '../src/render/photo-jobs.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const [first, second] = example.rooms
const zone = room => ({ label: '机密楼层名', level: 1, size: [4096, 4096, 2048], rooms: { [room.id]: [] } })
const house = { version: 1, house: [[0, 0], [1, 1]], recolor: [], zones: { g: zone(first), u: zone(second) } }

test('云端任务只带一层的步骤和分区，不带户型资料', () => {
  const job = cloudJob(example, house, 'g'), sent = JSON.stringify([job.house, job.steps])
  assert.deepEqual(job.steps.map(s => s.run), zoneSteps(house.zones.g, 'out-g', 12).map(s => s.run))
  assert.deepEqual(Object.keys(job.house.zones), ['g'])
  for (const secret of ['机密楼层名', first.name, second.id]) assert.ok(!sent.includes(secret), secret)
  const wc = { name: '客人的智能马桶', room: first.id, position: [1, 0, 2], size: [1, 1, 1] }
  const { lids } = cloudJob({ ...example, items: [wc, { ...wc, room: second.id }, { ...wc, name: '沙发' }] }, house, 'g')
  assert.deepEqual(lids, { rooms: [{ id: first.id }], items: [{ name: '马桶', room: first.id, position: [1, 0, 2] }] })
  assert.throws(() => cloudJob(example, house, 'x'))
})

test('传输断开会重试，一直失败才报错', async () => {
  let calls = 0
  const done = []
  await pool([async () => { if (++calls < 3) throw Error('断开'); done.push(1) }, async () => { done.push(2) }], 2, 5, 1)
  assert.deepEqual(done.sort(), [1, 2])
  await assert.rejects(pool([async () => { throw Error('一直断开') }], 1, 2, 1), /一直断开/)
  // On a slow line the number of tries does not matter as long as something gets through now and then.
  let time = 0, tries = 0
  const still = patience(100, () => time)
  await pool([async () => { time += 60; if (++tries % 2) still.moved(); if (tries < 9) throw Error('慢') }], 1, still.over, 0)
  assert.equal(tries, 9)
  await assert.rejects(pool([async () => { time += 60; throw Error('没有进展') }], 1, still.over, 0), /没有进展/)
})

test('成品边下载边解包，分块用完即删，损坏时报错', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'photo-receive-')), sum = d => createHash('sha256').update(d).digest('hex')
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const d of ['src', 'temp', 'out', 'bad']) await mkdir(join(dir, d))
  const body = randomBytes(300000)
  await writeFile(join(dir, 'src', 'g_A.glb'), body)
  await promisify(execFile)('tar', ['-czf', join(dir, 'all.tar'), '-C', join(dir, 'src'), '.'])
  const all = await readFile(join(dir, 'all.tar')), parts = []
  for (let at = 0; at < all.length; at += 50000) parts.push(all.subarray(at, at + 50000))
  let dropped = 0
  // Later parts arrive first and one download fails once.
  const get = async (i, file) => { await new Promise(r => setTimeout(r, (parts.length - i) * 5)); if (i === 2 && !dropped++) throw Error('断开'); await writeFile(file, parts[i]) }
  await receive(parts.map(sum), sum(all), join(dir, 'out'), get, join(dir, 'temp'), 3)
  assert.deepEqual(await readFile(join(dir, 'out', 'g_A.glb')), body)
  assert.deepEqual(await readdir(join(dir, 'temp')), [])
  await assert.rejects(receive(parts.map(sum), 'other', join(dir, 'bad'), get, join(dir, 'temp'), 3), /校验失败/)
})

test('云端程序逐步记录进度，出错后从断点继续', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'photo-cloud-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'tools'))
  // Stands in for installing Blender and for the baking scripts.
  const driver = `
import sys, pathlib
sys.path.insert(0, ${JSON.stringify(new URL('../cloud', import.meta.url).pathname)})
import photo_worker as w
w.install = lambda: None
broken = pathlib.Path(w.HERE / 'broken')
def command(zone, step):
    with open(w.HERE / 'calls', 'a') as f: f.write(step[0] + ' ')
    if step[0] == 'b' and broken.exists(): raise RuntimeError('坏了')
    out = w.HERE / 'out-g'; out.mkdir(exist_ok=True); (out / 'x.bin').write_bytes(b'1' * 99)
    return []
w.command = command
w.run()
`
  await writeFile(join(dir, 'job.json'), JSON.stringify({ id: 'j', zone: 'g', steps: [{ id: '1', run: [['a']] }, { id: '2', run: [['b']] }] }))
  await writeFile(join(dir, 'broken'), '')
  const go = async () => { await promisify(execFile)('python3', ['-B', '-c', driver], { env: { ...process.env, PHOTO_DIR: dir } }); return JSON.parse(await readFile(join(dir, 'progress.json'), 'utf8')) }
  const failed = await go()
  assert.equal(failed.state, 'failed'); assert.equal(failed.step, '2'); assert.match(failed.error, /坏了/)
  await rm(join(dir, 'broken'))
  const done = await go()
  assert.equal(done.state, 'done'); assert.equal(done.result.parts.length, 1)
  assert.equal(await readFile(join(dir, 'calls'), 'utf8'), 'a b b ')
})

test('云端成品只在设计没有改动时才换上，并保留下载的原件', async t => {
  const root = await mkdtemp(join(tmpdir(), 'photo-publish-')), at = (...p) => join(root, 'private', ...p)
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const d of [['photo-studio'], ['photo-walk'], ['photo-cloud', 'g', 'out']]) await mkdir(at(...d), { recursive: true })
  const write = (file, data) => writeFile(at(...file), typeof data === 'string' ? data : JSON.stringify(data))
  await write(['project.json'], example); await write(['photo-studio', 'house.json'], house)
  await write(['photo-walk', 'manifest.json'], { version: 2, lut: {}, sets: [{ id: 'g' }, { id: 'u', sign: 'keep' }] })
  await write(['photo-walk', 'g_old.bin'], 'old')
  await write(['photo-cloud', 'g', 'out', 'manifest.json'], { version: 2, lut: {}, sets: [{ id: 'g' }] })
  await write(['photo-cloud', 'g', 'out', 'g_A.glb'], 'new')
  await assert.rejects(publishCloud(root, 'g'), /还没有云端成品/)
  await write(['photo-cloud', 'g', 'report.json'], { sign: 'other' })
  await assert.rejects(publishCloud(root, 'g'), /已过期/)
  assert.ok((await readdir(at('photo-walk'))).includes('g_old.bin'))
  await write(['photo-cloud', 'g', 'report.json'], { sign: cloudJob(example, house, 'g').sign })
  await publishCloud(root, 'g')
  assert.deepEqual((await readdir(at('photo-walk'))).sort(), ['g_A.glb', 'manifest.json'])
  const { sets } = JSON.parse(await readFile(at('photo-walk', 'manifest.json'), 'utf8'))
  assert.deepEqual(sets.map(s => [s.id, Boolean(s.sign)]), [['g', true], ['u', true]])
  assert.ok((await readdir(at('photo-cloud', 'g', 'out'))).includes('g_A.glb'))
})
