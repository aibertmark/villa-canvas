import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../mcp/server.mjs'
import { systemProxy } from '../src/render/background.js'
import { zoneSignature } from '../src/render/photo-jobs.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const [first] = example.rooms
const zone = { label: '一层', level: 1, size: [4096, 4096, 2048], rooms: { [first.id]: [] } }
const shellOf = r => [r.contour || [r.x, r.z, r.width, r.depth], r.elevation, r.height]

async function connect(t, options) {
  const { server } = await createMcpServer(options), client = new Client({ name: 'test', version: '1.0.0' }), [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)]); t.after(() => client.close())
  const ask = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return r.isError ? { failed: r.content[0].text } : JSON.parse(r.content[0].text) }
  return { client, ask, bake: args => ask('rc_blender_and_render', args) }
}

/** Stand-ins for Blender and for the colab command. The second one keeps its open sessions in a file and never answers `exec`. */
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'photo-cloud-jobs-')), at = (...p) => join(root, 'private', ...p), log = join(root, 'calls'), open = join(root, 'sessions')
  t.after(async () => { delete process.env.COLAB_BIN; delete process.env.BLENDER_BIN; await rm(root, { recursive: true, force: true, maxRetries: 5 }) })
  for (const d of [['photo-studio', 'scene'], ['photo-walk']]) await mkdir(at(...d), { recursive: true })
  const write = (file, data) => writeFile(at(...file), typeof data === 'string' ? data : JSON.stringify(data))
  await write(['project.json'], example)
  await write(['photo-studio', 'house.json'], { house: [[0, 0], [1, 1]], recolor: [], zones: { g: zone } })
  await write(['photo-studio', 'reference.json'], { items: {}, rooms: Object.fromEntries(example.rooms.map(r => [r.id, { shell: shellOf(r) }])) })
  await write(['photo-studio', 'decor.py'], '')
  await writeFile(open, '')
  await writeFile(join(root, 'blender'), `#!/bin/sh
[ "$1" = --version ] && echo 'Blender 5.2.1' && exit 0
mkdir -p scene; echo x > scene/base.blend; echo x > scene/final.blend
for last; do :; done
case "$last" in *.blend) echo x > "$last";; esac
`, { mode: 0o755 })
  await writeFile(join(root, 'colab'), `#!/bin/sh
case "$1" in --auth=*) shift;; esac
echo "$1 $2 $3" >> '${log}'
case "$1" in
  version) echo 1.0;;
  usage) [ -f '${root}/drop' ] && rm '${root}/drop' && exit 1; echo 'Current balance: 12.50 compute units'; echo "Active assignments: $(grep -c . '${open}')";;
  sessions) while read -r n; do echo "[$n] T4"; done < '${open}';;
  new) echo "$3" >> '${open}';;
  stop) grep -v "$3" '${open}' > '${open}.new'; mv '${open}.new' '${open}';;
  exec) exec sleep 60;;
esac
`, { mode: 0o755 })
  Object.assign(process.env, { COLAB_BIN: join(root, 'colab'), BLENDER_BIN: join(root, 'blender') })
  return { root, at, write, calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n'), sessions: async () => (await readFile(open, 'utf8')).split('\n').filter(Boolean) }
}

test('从系统设置里取代理，没有开启时不设置', () => {
  assert.equal(systemProxy('<dictionary> {\n  HTTPSEnable : 1\n  HTTPSPort : 8080\n  HTTPSProxy : 127.0.0.1\n}'), 'http://127.0.0.1:8080')
  assert.equal(systemProxy('<dictionary> {\n  HTTPSEnable : 0\n  HTTPSPort : 8080\n  HTTPSProxy : 127.0.0.1\n}'), null)
})

test('云端烘焙：预演不申请显卡，没有同意不开始，停止后会话一定关闭', async t => {
  const { root, at, calls, sessions } = await project(t), { bake } = await connect(t, { root })
  // One dropped connection is not a missing sign-in.
  await writeFile(join(root, 'drop'), '')
  const plan = await bake({ action: 'photo_cloud', zones: ['g'], dryRun: true })
  assert.equal(plan.computeUnits, 12.5, plan.failed); assert.equal(plan.gpu, 'T4')
  assert.match((await bake({ action: 'photo_cloud', zones: ['x'], dryRun: true })).failed, /楼层无效/)
  assert.match((await bake({ action: 'photo_cloud', zones: ['g'] })).failed, /confirmCloud/)
  assert.ok(!(await calls()).some(c => c.startsWith('new')))

  assert.equal((await bake({ action: 'photo_cloud', zones: ['g'], confirmCloud: true })).job?.state, 'running')
  for (let i = 0; i < 150 && !(await calls()).some(c => c.startsWith('exec')); i++) await new Promise(r => setTimeout(r, 200))
  const now = await bake({ action: 'photo_cloud_status' })
  assert.equal(now.job.state, 'running', now.job.error); assert.equal((await sessions()).length, 1); assert.equal(now.warning, undefined)
  assert.match((await bake({ action: 'photo_cloud', zones: ['g'], confirmCloud: true })).failed, /已有云端烘焙/)
  const ended = await bake({ action: 'photo_cloud_stop' })
  assert.equal(ended.job.state, 'stopped', JSON.stringify(ended)); assert.equal(ended.account.activeSessions, 0)
  assert.deepEqual(await sessions(), [])
  await assert.rejects(access(at('photo-cloud', 'g', 'session.json')))
})

test('任务意外中断后会提醒会话可能仍在计费，停止时补关', async t => {
  const { root, at, write, sessions } = await project(t), { bake } = await connect(t, { root })
  await mkdir(at('photo-cloud', 'g'), { recursive: true })
  await write(['photo-cloud', 'g', 'session.json'], { name: 'photo_left', gpu: 'T4', startedAt: 'x' })
  await write(['photo-cloud', 'job.json'], { job: 'x', state: 'running', pid: 2 ** 30 })
  await writeFile(join(root, 'sessions'), 'photo_left\nmine\n')
  const now = await bake({ action: 'photo_cloud_status', account: true })
  assert.equal(now.job.state, 'interrupted'); assert.match(now.warning, /计费/); assert.equal(now.account.activeSessions, 2)
  await bake({ action: 'photo_cloud_stop' })
  assert.deepEqual(await sessions(), ['mine'])
  assert.equal((await bake({ action: 'photo_cloud_status' })).warning, undefined)
})

test('换上云端成品后可以退回原来的画面', async t => {
  const { root, at, write } = await project(t), { bake } = await connect(t, { root }), sign = zoneSignature(example, zone)
  await write(['photo-walk', 'manifest.json'], { version: 2, lut: { file: 'lut.bin' }, sets: [{ id: 'g', sign, bakedAt: 'before' }] })
  for (const n of ['g_A.glb', 'g_old.bin', 'lut.bin']) await write(['photo-walk', n], 'old')
  assert.match((await bake({ action: 'photo_cloud_undo', zones: ['g'] })).failed, /没有可退回/)
  await mkdir(at('photo-cloud', 'g', 'out'), { recursive: true })
  await write(['photo-cloud', 'g', 'out', 'manifest.json'], { version: 2, lut: { file: 'lut.bin' }, sets: [{ id: 'g' }] }); await write(['photo-cloud', 'g', 'out', 'g_A.glb'], 'new')
  await write(['photo-cloud', 'g', 'report.json'], { sign, bakedAt: 'cloud', local: { 云端烘焙: 1200 }, session: { gpu: 'T4' } })
  const state = async () => { const { zones: [z] } = await bake({ action: 'photo_cloud_status' }); return [z.cloud.state, z.canRestore] }
  assert.deepEqual(await state(), ['ready_to_use', false])
  for (let i = 0; i < 2; i++) assert.equal((await bake({ action: 'photo_cloud_use', zones: ['g'] })).zones[0].canRestore, true)
  assert.deepEqual(await state(), ['in_use', true]); assert.equal(await readFile(at('photo-walk', 'g_A.glb'), 'utf8'), 'new')
  assert.equal((await bake({ action: 'photo_cloud_undo', zones: ['g'] })).zones[0].cloud.state, 'ready_to_use')
  assert.deepEqual((await readdir(at('photo-walk'))).sort(), ['g_A.glb', 'g_old.bin', 'lut.bin', 'manifest.json'])
  assert.equal(await readFile(at('photo-walk', 'g_A.glb'), 'utf8'), 'old')
  assert.deepEqual(JSON.parse(await readFile(at('photo-walk', 'manifest.json'), 'utf8')).sets, [{ id: 'g', sign, bakedAt: 'before' }])
})

test('云端与链接的做法可由工具和资源读取，里面的每条示例都能被工具接受', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cloud-guide-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'example'))
  for (const n of ['project.json', 'tour.json']) await writeFile(join(root, 'example', n), JSON.stringify(example))
  const { client, ask } = await connect(t, { root, example: true }), { guide } = await ask('rc_share_link', { action: 'guide' })
  assert.equal((await client.readResource({ uri: 'villa-canvas://docs/cloud-delivery' })).contents[0].text, guide)
  assert.match(client.getInstructions(), /cloud-delivery/)
  const samples = [...guide.matchAll(/\{"action":[^`\n]*\}/g)].map(([text]) => JSON.parse(text.replace('<编号>', 'a'.repeat(22)).replace('<子域名>', 'view.example.com')))
  assert.ok(samples.length >= 12)
  // The sandbox checks the arguments first and then refuses the action itself.
  for (const s of samples) assert.match((await ask(s.action === 'list' ? 'rc_clients' : s.action.startsWith('photo_') ? 'rc_blender_and_render' : 'rc_share_link', s)).failed, /^当前为只读示例模式/, JSON.stringify(s))
  const { tools } = await client.listTools(), known = tools.flatMap(x => x.inputSchema.properties.action?.enum || [])
  for (const [, name] of guide.matchAll(/`(photo_[a-z_]+)`/g)) assert.ok(known.includes(name), name)
})
