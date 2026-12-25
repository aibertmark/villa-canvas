import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { evidenceText } from '../src/clients-panel.js'
import { clientRoot, createClient } from '../src/clients.js'
import { evidence, ledger, planPack, setRevisions, setupShare, shareJob, startShare } from '../src/share/jobs.js'
import { packShare } from '../src/share/pack.js'
import { createPreview } from '../src/share/preview.js'
import { eventName, readName, verdict } from '../src/share/review.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8')), room = example.rooms[0]
const DAY = 864e5, json = async file => JSON.parse(await readFile(file, 'utf8'))

async function photo(root, text = 'lut') {
  const at = (...p) => join(root, 'private', ...p)
  await mkdir(at('photo-walk'), { recursive: true })
  await writeFile(at('project.json'), JSON.stringify(example))
  await writeFile(at('photo-walk', 'lut.bin'), gzipSync(text))
  await writeFile(at('photo-walk', 'manifest.json'), JSON.stringify({ version: 2, lut: { file: 'lut.bin', n: 1 }, sets: [{ id: 'g', rooms: { [room.id]: {} }, tex: {} }] }))
}
async function hub(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'review-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await photo(root)
  return root
}
function browser(port, id) {
  let cookie = ''
  const send = async (path, body, headers = {}) => {
    const req = http.request({ agent: false, host: '127.0.0.1', port, path: `/s/${id}${path}`, method: body ? 'POST' : 'GET', headers: { ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }), ...headers } })
    req.end(body && JSON.stringify(body))
    const [res] = await once(req, 'response'), all = []
    for await (const c of res) all.push(c)
    if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0]
    const text = Buffer.concat(all).toString()
    return { status: res.statusCode, headers: res.headers, get json() { return JSON.parse(text) } }
  }
  return { send, get cookie() { return cookie }, set cookie(v) { cookie = v } }
}

test('验收结果：期限从第一次同意算起，提过意见或链接中途停用都不会自动通过', () => {
  const t0 = Date.parse('2026-01-01T00:00:00Z'), e = (type, days) => ({ type, time: t0 + days * DAY }), at = (events, now, until, from) => verdict({ days: 7, from }, events, t0 + now * DAY, until === undefined ? Infinity : t0 + until * DAY).state
  assert.equal(at([], 100), 'waiting')
  assert.equal(at([e('agree', 3), e('agree', 0)], 6.9), 'reviewing'); assert.equal(at([e('agree', 0), e('agree', 3)], 7.1), 'auto')
  assert.equal(at([e('agree', 0), e('accept', 2)], 100), 'accepted'); assert.equal(at([e('agree', 0), e('feedback', 1), e('accept', 9)], 100), 'accepted')
  assert.equal(at([e('agree', 0), e('feedback', 6)], 100), 'changes'); assert.equal(at([e('agree', 0), e('feedback', 8)], 100), 'auto')
  assert.equal(at([e('agree', 0)], 4, 5), 'reviewing'); assert.equal(at([e('agree', 0)], 100, 5), 'stopped'); assert.equal(at([e('agree', 0)], 100, 8), 'auto')
  const reopened = new Date(t0 + 20 * DAY).toISOString()
  assert.equal(at([e('agree', 0)], 26, 40, reopened), 'reviewing'); assert.equal(at([e('agree', 0)], 28, 40, reopened), 'auto')
  const name = eventName(t0, 'agree', 'a'.repeat(32))
  assert.deepEqual(readName(name), { type: 'agree', time: t0, random: 'a'.repeat(32) }); assert.equal(readName(name.replace('agree', 'other')), null)
})

test('没有同意就取不到设计；验收和意见连同证据存下，别的网站不能代点', async t => {
  const root = await hub(t), { id, folder } = await packShare(root, { zones: ['g'], title: '方案一', reviewDays: 7, revisions: 2 }), card = await json(join(folder, 'share.json'))
  const server = createPreview(root).listen(0, '127.0.0.1')
  await once(server, 'listening'); t.after(() => server.close())
  const { port } = server.address(), a = browser(port, id), version = card.review.version, device = { platform: 'Test', screen: '1x1', secret: 'x', gpu: 'g'.repeat(500) }
  const page = await a.send('/')
  assert.equal(page.status, 200); assert.equal(page.headers['x-share-api'], '3'); assert.equal((await a.send('/src/share/page.js')).status, 200)
  for (const p of ['/project.json', '/photo/lut.bin', '/photo/manifest.json']) assert.equal((await a.send(p)).status, 403, p)
  const first = (await a.send('/review')).json
  assert.equal(first.agreed, false); assert.equal(first.state, undefined); assert.match(first.terms.join(''), /「方案一」.*7 天内.*IP 地址/s)

  assert.equal((await a.send('/review', { action: 'accept', version, name: '甲' })).status, 403)
  for (const Origin of ['https://evil.example', 'null']) assert.equal((await a.send('/review', { action: 'agree', version }, { Origin })).status, 403)
  assert.equal((await a.send('/review', { action: 'agree', version }, { 'Content-Type': 'text/plain' })).status, 403)
  assert.equal((await a.send('/review', { action: 'agree', version: 'old' })).status, 409); assert.equal((await a.send('/review', { action: 'delete', version })).status, 400)
  assert.equal((await a.send('/review', { action: 'agree', version, pad: 'x'.repeat(210000) }).catch(e => ({ status: e.code === 'ECONNRESET' ? 413 : e }))).status, 413); assert.equal((await a.send('/project.json', { action: 'agree', version })).status, 405)
  const yes = await a.send('/review', { action: 'agree', version, device }, { 'User-Agent': 'UA' })
  assert.match(yes.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/); assert.equal(yes.json.state, 'reviewing'); assert.ok(Math.abs(yes.json.deadline - Date.now() - 7 * DAY) < 60000)
  assert.equal((await a.send('/project.json')).status, 200)
  // 凭据猜不到，也不能拿验收记录的编号来冒充。
  const forged = browser(port, id); forged.cookie = 'review=' + eventName(Date.now(), 'agree', 'b'.repeat(32))
  assert.equal((await forged.send('/project.json')).status, 403)

  assert.equal((await a.send('/review', { action: 'feedback', version, text: '  ' })).status, 400); assert.equal((await a.send('/review', { action: 'accept', version, name: '' })).status, 400)
  const said = await a.send('/review', { action: 'feedback', version, text: '柜子浅一点', room: room.id, roomName: '起居室', view: [1, 2, .3, 'x'], device })
  assert.equal(said.json.state, 'changes'); assert.deepEqual(said.json.revisions, { limit: 2, used: 1 })
  await new Promise(r => setTimeout(r, 5))
  const many = await a.send('/review', { action: 'feedback', version, notes: [{ text: '换灯', view: [1, 2, .3, .4] }, { text: ' ' }, { text: '加插座', roomName: '起居室' }], device })
  assert.deepEqual(many.json.revisions, { limit: 2, used: 2 })
  const over = await a.send('/review', { action: 'feedback', version, text: '再改一次', device })
  assert.equal(over.status, 409); assert.match(over.json.error, /2 次修改机会已经用完/)
  await new Promise(r => setTimeout(r, 5))
  const done = (await a.send('/review', { action: 'accept', version, name: '甲', device })).json
  assert.equal(done.state, 'accepted'); assert.match(done.receipt, /^[0-9A-F]{10}$/)
  assert.equal((await a.send('/review', { action: 'accept', version, name: '乙', device })).json.receipt, done.receipt)
  const saved = join(root, 'private', 'share', 'preview', 'reviews', id, version), files = (await readdir(saved)).sort()
  assert.deepEqual(files.map(f => readName(f.slice(0, -5)).type), ['agree', 'feedback', 'feedback', 'accept'])
  const [agree, feedback, second, accept] = await Promise.all(files.map(f => json(join(saved, f))))
  assert.deepEqual([agree.ip, agree.ua, agree.digest, agree.terms], ['127.0.0.1', 'UA', card.review.digest, card.review.terms]); assert.match(agree.fingerprint, /^[0-9a-f]{32}$/)
  assert.equal(agree.device.secret, undefined); assert.equal(agree.device.gpu.length, 120); assert.equal(feedback.notes[0].view, undefined); assert.equal(feedback.notes[0].roomName, '起居室')
  assert.deepEqual(second.notes.map(n => n.text), ['换灯', '加插座']); assert.deepEqual(second.notes[0].view, [1, 2, .3, .4]); assert.deepEqual([second.round, second.revisions, agree.revisions], [2, 2, 2])
  assert.equal(accept.name, '甲'); assert.equal(accept.visitor, feedback.visitor)

  // 取全部记录要有钥匙；到期后客户打不开，记录仍可取回。
  const { token } = await json(join(root, 'private', 'share', 'reviews', id + '.json')), Authorization = 'Bearer ' + token
  assert.ok(!JSON.stringify(card).includes(token))
  assert.equal((await a.send('/review/records')).status, 404); assert.equal((await a.send('/review/records', null, { Authorization: 'Bearer ' + 'x'.repeat(43) })).status, 404)
  await writeFile(join(folder, 'share.json'), JSON.stringify({ ...card, expires: new Date(0).toISOString() }))
  assert.equal((await a.send('/review')).status, 404)
  assert.equal((await a.send('/review/records', null, { Authorization })).json.records.length, 4)
})

test('客户项目默认 7 天验收；内容没变不用重新确认，变了就要', async t => {
  const root = await hub(t), own = await clientRoot(root, (await createClient(root, { name: '甲' })).id)
  await photo(own)
  assert.equal((await planPack(root, { zones: ['g'] })).review, null); assert.equal((await planPack(own, { zones: ['g'] })).review.days, 7)
  await assert.rejects(planPack(own, { zones: ['g'], reviewDays: 61 }), /0 到 60/)
  const { id, folder } = await packShare(own, { zones: ['g'] }), card = () => json(join(folder, 'share.json')), one = await card()
  assert.equal(one.review.days, 7); assert.match(await readFile(join(folder, 'index.html'), 'utf8'), /data-review/)
  await packShare(own, { zones: ['g'], update: id, days: 30 })
  assert.equal((await card()).review.version, one.review.version)
  await packShare(own, { zones: ['g'], update: id, renew: true })
  assert.notEqual((await card()).review.digest + (await card()).review.version, one.review.digest + one.review.version)
  await photo(own, 'changed'); await packShare(own, { zones: ['g'], update: id })
  assert.notEqual((await card()).review.digest, one.review.digest)
  await writeFile(join(root, 'private', 'share', 'terms.txt'), '第一条 {days} 天\n\n第二条\n').catch(async () => { await mkdir(join(root, 'private', 'share')); await writeFile(join(root, 'private', 'share', 'terms.txt'), '第一条 {days} 天\n\n第二条\n') })
  assert.deepEqual((await planPack(own, { zones: ['g'], reviewDays: 3 })).review.terms.slice(0, 2), ['第一条 3 天', '第二条'])
  assert.match((await planPack(own, { zones: ['g'], revisions: 4 })).review.terms[2], /最多可以提 4 次修改/)
  await packShare(own, { zones: ['g'], update: id, reviewDays: 0 })
  assert.equal((await card()).review, undefined); assert.doesNotMatch(await readFile(join(folder, 'index.html'), 'utf8'), /data-review/)
})

test('上传、取回、更新、延期、撤销：台账跟着验收走，记录不会丢', async t => {
  const hubRoot = await hub(t), root = await clientRoot(hubRoot, (await createClient(hubRoot, { name: '甲' })).id), cloud = join(hubRoot, 'cloud'), old = join(hubRoot, 'old-program')
  await photo(root)
  t.after(() => { delete process.env.WRANGLER; delete process.env.NODE_OPTIONS })
  // 假的上传工具写进一个文件夹，假的网络把测试域名接到同一份访问程序。
  await writeFile(join(hubRoot, 'fake'), `#!/bin/sh\nf='${cloud}/private/share/'"\${4#test-bucket/shares/}"\n[ "$3" = put ] && mkdir -p "$(dirname "$f")" && cp "$6" "$f"\n[ "$3" = delete ] && rm -f "$f"\nexit 0\n`, { mode: 0o755 })
  await writeFile(join(hubRoot, 'net.mjs'), `import { existsSync } from 'node:fs'
    import worker from ${JSON.stringify(new URL('../src/share/worker.js', import.meta.url).href)}
    import { folderBucket } from ${JSON.stringify(new URL('../src/share/preview.js', import.meta.url).href)}
    globalThis.fetch = async (url, init) => existsSync(${JSON.stringify(old)}) ? new Response('', { status: 404 }) : worker.fetch(new Request(url, init), { SHARES: folderBucket(${JSON.stringify(cloud)}) })`)
  process.env.WRANGLER = join(hubRoot, 'fake'); process.env.NODE_OPTIONS = '--import ' + join(hubRoot, 'net.mjs')
  await setupShare(root, { bucket: 'wrangler:test-bucket', site: 'https://share.invalid' })
  const job = async (action, input) => { await startShare(root, action, input); return shareJob(root, 40) }, run = async (...a) => { const j = await job(...a); assert.equal(j.state, 'done', j.error); return j.result }
  const link = async () => (await ledger(hubRoot)).links[0], book = () => json(join(root, 'private', 'share', 'links.json')), edit = async fn => { const all = await book(); fn(Object.values(all)[0]); await writeFile(join(root, 'private', 'share', 'links.json'), JSON.stringify(all)) }

  const { id, reviewDays } = await run('pack', { zones: ['g'], title: '方案一', days: 14 })
  assert.equal(reviewDays, 7); assert.equal((await link()).review, null)
  // 上传前可以改次数，约定跟着变，档案也记住；上传后就不能直接改。
  const cardNow = () => json(join(root, 'private', 'share', id, 'share.json')), before = (await cardNow()).review
  assert.equal(before.revisions, 1); assert.equal((await link()).draftRevisions, 1)
  await assert.rejects(setRevisions(root, { id, revisions: 21 }), /0 到 20/); await setRevisions(root, { id, revisions: 0 })
  assert.match((await cardNow()).review.terms.join(''), /不能在页面里提修改意见/); await setRevisions(root, { id, revisions: 1 })
  assert.deepEqual((await cardNow()).review.terms, before.terms); assert.equal((await cardNow()).review.digest, before.digest)
  await writeFile(old, ''); assert.match((await job('push', { id })).error, /版本太旧/); await rm(old)
  await run('push', { id }); assert.equal((await link()).review.state, 'waiting'); assert.equal((await link()).draftRevisions, undefined)
  await assert.rejects(setRevisions(root, { id, revisions: 3 }), /已经上传/)

  const server = createPreview(cloud).listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close())
  const a = browser(server.address().port, id), version = (await a.send('/review')).json.version
  await a.send('/review', { action: 'agree', version }); await a.send('/review', { action: 'feedback', version, text: '柜子浅一点', roomName: '起居室' })
  assert.deepEqual((await run('sync', {})).news.map(n => n.type), ['agree', 'feedback']); assert.deepEqual((await run('sync', {})).news, [])
  assert.equal((await link()).review.feedback[0].text, '柜子浅一点'); assert.match((await ledger(hubRoot)).reminders[0].text, /1 条修改意见，修改次数已用 1\/1/)
  const text = evidenceText(await evidence(root, id))
  assert.match(text, /IP：127\.0\.0\.1/); assert.match(text, /柜子浅一点/); assert.match(text, /当时显示的约定/); assert.match(text, /第 1 次修改，共可提 1 次/)
  assert.ok(!JSON.stringify(await ledger(hubRoot)).includes((await json(join(root, 'private', 'share', 'reviews', id + '.json'))).token))

  // 改了设计再上传：客户要重新同意，旧版的意见还看得到。
  await photo(root, 'changed'); await run('pack', { zones: ['g'], title: '方案一', id }); await run('push', { id })
  assert.equal((await a.send('/review')).json.agreed, false)
  let now = await link(); assert.equal(now.review.state, 'waiting'); assert.equal(now.review.earlier[0].feedback.length, 1)
  const latest = (await a.send('/review')).json.version; await a.send('/review', { action: 'agree', version: latest }); await run('sync', {})
  // 换了新版，次数不清零。
  assert.deepEqual((await a.send('/review')).json.revisions, { limit: 1, used: 1 }); assert.equal((await a.send('/review', { action: 'feedback', version: latest, text: '还要改' })).status, 409)
  assert.equal((await link()).review.state, 'reviewing')

  // 验收期没走完就到期：不算通过，延期后重新给足 7 天。
  const past = new Date(Date.now() - 1000).toISOString(), local = join(root, 'private', 'share', id, 'share.json'), online = join(cloud, 'private', 'share', id, 'share.json')
  for (const f of [local, online]) await writeFile(f, JSON.stringify({ ...await json(f), expires: past }))
  await edit(r => { r.liveExpires = past }); assert.equal((await link()).review.state, 'stopped')
  await run('extend', { id, days: 10 })
  now = (await link()).review; assert.equal(now.state, 'reviewing'); assert.ok(Date.parse(now.deadline) - Date.now() > 6.99 * DAY)
  assert.equal((await a.send('/review')).json.deadline, Date.parse(now.deadline))

  await a.send('/review', { action: 'accept', version: (await a.send('/review')).json.version, name: '甲' })
  await run('revoke', { id })
  assert.equal((await a.send('/')).status, 404); assert.deepEqual(await readdir(join(cloud, 'private', 'share', id), { recursive: true }).then(all => all.filter(f => f.includes('.'))), ['share.json'])
  assert.deepEqual((await run('sync', {})).news.map(n => n.type), ['accept'])
  await run('clean', { ids: [id] }); now = await link()
  assert.equal(now.state, 'cleaned'); assert.equal(now.review.state, 'accepted'); assert.equal(now.review.name, '甲')
})
