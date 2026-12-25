import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../mcp/server.mjs'
import { createViewer } from '../server.mjs'
import { clientOf, clientRoot, createClient, hubOf, listClients, updateClient } from '../src/clients.js'
import { loadCloudConfig, saveCloudConfig } from '../src/render/config.js'
import { onlyBake } from '../src/render/photo-jobs.js'
import { ledger, planClean, planExtend, setupShare, shareJob, shareStatus, startShare } from '../src/share/jobs.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const DAY = 864e5, later = days => new Date(Date.now() + days * DAY).toISOString()
async function hub(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clients-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'private'))
  await writeFile(join(root, 'private', 'project.json'), JSON.stringify(example))
  return root
}

test('每位客户是独立的完整项目，不带已有设计；同时新建互不覆盖', async t => {
  const root = await hub(t)
  const made = await Promise.all(['甲', '乙', '丙'].map(name => createClient(root, { name })))
  assert.equal(new Set(made.map(c => c.id)).size, 3)
  const own = await clientRoot(root, made[0].id)
  assert.equal(hubOf(own), root); assert.equal(hubOf(root), root)
  assert.equal((await clientOf(own)).name, '甲'); assert.equal(await clientOf(root), null)
  const project = await json(join(own, 'private', 'project.json'))
  assert.equal(project.rooms.length, 1); assert.ok(!example.rooms.some(r => r.id === project.rooms[0].id))
  assert.deepEqual((await readdir(own)).sort(), ['client.json', 'private', '交付', '资料'].sort())
  assert.ok((await readdir(join(root, 'private', 'clients'))).every(n => !n.startsWith('.')))

  assert.equal((await createClient(root, { name: '丁', id: 'ding' })).id, 'ding')
  await assert.rejects(createClient(root, { name: '重复', id: 'ding' }), /已被使用/)
  for (const bad of ['own', '../x', 'A', '']) await assert.rejects(createClient(root, { name: 'x', id: bad }), /编号/)
  await assert.rejects(createClient(root, { name: ' ' }), /客户名/)
  await assert.rejects(clientRoot(root, '..'), /无效/); await assert.rejects(clientRoot(root, 'nobody'), /没有编号/)
  assert.deepEqual((({ name, stage, note }) => ({ name, stage, note }))(await updateClient(root, 'ding', { stage: 'archived', note: '备注' })), { name: '丁', stage: 'archived', note: '备注' })
  await assert.rejects(updateClient(root, 'ding', { stage: 'gone' }), /阶段/)
  await writeFile(join(root, 'private', 'clients', 'ding', 'client.json'), '{')
  assert.ok((await listClients(root)).find(c => c.id === 'ding').broken)
})

test('账号设置只存在主项目，另一位客户在烘焙时不能再开始', async t => {
  const root = await hub(t), a = await clientRoot(root, (await createClient(root, { name: '甲' })).id)
  await saveCloudConfig({ visionModel: 'm1' }, { root: a })
  assert.equal((await loadCloudConfig({ root })).visionModel, 'm1')
  await assert.rejects(readFile(join(a, 'private', 'cloud-config.json')))
  await onlyBake(root)
  await mkdir(join(a, 'private', 'photo-studio'))
  await writeFile(join(a, 'private', 'photo-studio', 'job.json'), JSON.stringify({ state: 'running', pid: process.pid }))
  await assert.rejects(onlyBake(root), /「甲」正在烘焙/); await onlyBake(a)
})

test('链接台账：提醒、延期只换到期时间、只清理到期或撤销的', async t => {
  const root = await hub(t), log = join(root, 'log'), sent = join(root, 'sent')
  t.after(() => { delete process.env.WRANGLER })
  await writeFile(join(root, 'fake'), `#!/bin/sh\necho "$3 $4" >> '${log}'\n[ "$3" = put ] && cp "$6" '${sent}'\nexit 0\n`, { mode: 0o755 })
  process.env.WRANGLER = join(root, 'fake')
  const a = await clientRoot(root, (await createClient(root, { name: '甲' })).id), share = join(a, 'private', 'share')
  const ids = Object.fromEntries(['soon', 'far', 'over', 'revoked', 'fresh', 'local', 'halfway'].map((k, i) => [k, k.padEnd(21, '_') + i]))
  const past = later(-30), cards = { soon: 2, far: 20, over: -1, revoked: 5, fresh: 9, local: 5, halfway: -1 }, records = {}
  for (const [k, days] of Object.entries(cards)) {
    await mkdir(join(share, ids[k]), { recursive: true })
    await writeFile(join(share, ids[k], 'share.json'), JSON.stringify({ version: 1, expires: later(days), policy: 'p', files: { 'index.html': '' } }))
    await writeFile(join(share, ids[k], 'index.html'), 'x')
    records[ids[k]] = { title: k, zones: ['g'], packed: past, ...(!['local', 'halfway'].includes(k) && { pushed: later(-29) }) }
  }
  records[ids.revoked].revoked = later(-2)
  Object.assign(records[ids.fresh], { packed: later(-1), liveExpires: later(-3) })
  records[ids.halfway].sending = later(-29)
  await writeFile(join(share, 'links.json'), JSON.stringify(records))
  await setupShare(root, { bucket: 'wrangler:old-bucket', site: 'https://old.invalid' })
  await setupShare(root, { bucket: 'wrangler:new-bucket', site: 'https://new.invalid' })

  const book = await ledger(root), of = k => book.links.find(l => l.id === ids[k])
  assert.deepEqual(Object.keys(cards).map(k => of(k).state), ['live', 'live', 'expired', 'revoked', 'expired', 'packed', 'expired'])
  assert.equal(of('soon').daysLeft, 2); assert.equal(of('soon').clientName, '甲'); assert.match(of('soon').url, /^https:\/\/old\.invalid/)
  assert.match(of('local').url, /^https:\/\/new\.invalid/)
  assert.deepEqual(book.reminders.map(r => r.title).sort(), ['halfway', 'over', 'revoked', 'soon'])

  await assert.rejects(planExtend(a, { id: ids.fresh, days: 5 }), /重新 pack/); await assert.rejects(planExtend(a, { id: ids.local, days: 5 }), /不在线上/)
  await assert.rejects(planExtend(a, { id: ids.revoked, days: 5 }), /不在线上/); await assert.rejects(planExtend(a, { id: ids.far, days: 365 }), /一年/)
  for (const days of [0, 1.5, '3', undefined]) await assert.rejects(planExtend(a, { id: ids.soon, days }), /整数/)
  for (const k of ['soon', 'fresh', 'local']) await assert.rejects(planClean(a, { ids: [ids[k]] }), /不能清理/)

  // 域名打不开（.invalid），任务照常完成，只说明没能核对。
  const run = async (action, input) => { await startShare(a, action, input); const job = await shareJob(a, 30); assert.equal(job.state, 'done', job.error); return job.result }
  const before = Date.parse(of('soon').expires)
  await run('extend', { id: ids.soon, days: 10 })
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), [`put old-bucket/shares/${ids.soon}/share.json`])
  const card = await json(join(share, ids.soon, 'share.json'))
  assert.equal(Date.parse(card.expires), before + 10 * DAY); assert.deepEqual(await json(sent), card); assert.equal(card.policy, 'p')
  const back = await run('extend', { id: ids.over, days: 3 })
  assert.ok(Math.abs(Date.parse(back.expires) - Date.now() - 3 * DAY) < 60000)

  await rm(log)
  await run('clean', { ids: (await planClean(a, {})).links.map(l => l.id) })
  const calls = (await readFile(log, 'utf8')).trim().split('\n')
  assert.equal(calls[0].startsWith('delete '), true); assert.ok(calls.every(c => c.includes(ids.halfway)))
  assert.deepEqual((await readdir(share)).filter(n => n.length === 22).sort(), [ids.soon, ids.far, ids.over, ids.fresh, ids.local].sort())
  const left = (await shareStatus(a)).links
  assert.equal(left.find(l => l.id === ids.revoked).state, 'cleaned'); assert.equal(left.find(l => l.id === ids.revoked).title, 'revoked')

  // 上传失败时本机仍是原来的到期时间。
  process.env.WRANGLER = join(root, 'missing')
  const kept = await readFile(join(share, ids.far, 'share.json'), 'utf8')
  await startShare(a, 'extend', { id: ids.far, days: 5 })
  assert.match((await shareJob(a, 30)).error, /没有找到 wrangler/); assert.equal(await readFile(join(share, ids.far, 'share.json'), 'utf8'), kept)
})

test('MCP：有客户后必须写明项目，写入只落在那位客户里', async t => {
  const root = await hub(t), { server } = await createMcpServer({ root }), client = new Client({ name: 'test', version: '1.0.0' }), [x, y] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(x), client.connect(y)]); t.after(() => client.close())
  const ask = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return r.isError ? { failed: r.content[0].text } : JSON.parse(r.content[0].text) }
  assert.equal((await ask('rc_get_summary')).inProject, undefined)
  const made = await ask('rc_clients', { action: 'create', name: '甲' }), before = await readFile(join(root, 'private', 'project.json'), 'utf8')
  assert.match((await ask('rc_get_summary')).failed, new RegExp(`own.*${made.id}（甲）`))
  assert.match((await ask('rc_get_summary', { client: 'nobody' })).failed, /没有编号/)
  assert.match((await ask('rc_get_summary', { client: made.id })).inProject, /甲/)
  const saved = await ask('rc_edit_room', { client: made.id, action: 'update', room: 'room_1', name: '书房' })
  assert.equal(saved.saved, true, saved.failed)
  assert.equal((await json(join(root, 'private', 'clients', made.id, 'private', 'project.json'))).rooms[0].name, '书房')
  assert.equal(await readFile(join(root, 'private', 'project.json'), 'utf8'), before)
  assert.equal((await ask('rc_get_summary', { client: 'own' })).inProject, 'own')
  const list = await ask('rc_clients', { action: 'list' })
  assert.equal(list.clients[0].name, '甲'); assert.deepEqual(list.reminders, [])
})

test('网页：新建、打开客户项目，互相看不到对方的内容', async t => {
  const root = await hub(t), viewer = await createViewer({ root })
  viewer.listen(0, '127.0.0.1'); await once(viewer, 'listening')
  t.after(() => { viewer.close(); viewer.closeAllConnections() })
  const base = 'http://127.0.0.1:' + viewer.address().port
  const send = (body, method = 'POST', at = base) => fetch(at + '/api/clients', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const made = await (await send({ action: 'create', name: '甲' })).json()
  const go = await fetch(base + '/client/' + made.id, { redirect: 'manual' }), there = go.headers.get('location').slice(0, -1)
  assert.equal(go.status, 302); assert.notEqual(there, base)
  assert.equal((await fetch(base + '/client/' + made.id, { redirect: 'manual' })).headers.get('location').slice(0, -1), there)
  const inside = await (await fetch(there + '/api/project')).json()
  assert.deepEqual([inside.client.name, inside.project.rooms.length], ['甲', 1]); assert.equal((await (await fetch(base + '/api/project')).json()).client, undefined)
  assert.equal((await fetch(there + '/client/own', { redirect: 'manual' })).headers.get('location'), base + '/')
  assert.equal((await (await fetch(there + '/api/clients')).json()).here, made.id)
  assert.equal((await send({ id: made.id, stage: 'delivered' }, 'PUT')).status, 200)
  assert.equal((await send({ action: 'push', client: made.id })).status, 400); assert.equal((await send({ action: 'extend', client: '../..', id: 'x', days: 3 })).status, 400)
  assert.equal((await fetch(base + '/client/nobody')).status, 404)
  // 从另一个本机窗口只能打开首页，不能读接口。
  const cross = async (path, extra) => { const [res] = await once(get(there + path, { headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', ...extra } }), 'response'); res.resume(); return { status: res.statusCode } }
  assert.equal((await cross('/')).status, 200); assert.equal((await cross('/api/project')).status, 403); assert.equal((await cross('/', { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
})
