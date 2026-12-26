import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { arrival, clientProject, fixedSun, packShare, pageFiles, plainGlb } from '../src/share/pack.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../mcp/server.mjs'
import { createPreview } from '../src/share/preview.js'
import { pushShare, revokeShare } from '../src/share/publish.js'

const example = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url), 'utf8'))
const room = example.rooms[0], other = example.rooms.find(r => r.id !== room.id)
const secret = '内部机密'
const project = { ...example, title: secret, site: { place: secret, latitude: 1 }, floorplan: { file: secret + '.png' }, notes: secret,
  rooms: example.rooms.map(r => ({ ...r, services: { note: secret }, remark: secret, openings: (r.openings || []).map(o => ({ ...o, note: secret })) })),
  materials: example.materials.map(m => ({ ...m, name: secret, texture: secret + '.jpg', spec: secret })),
  routes: [{ id: 'r', name: secret }], cameras: [{ id: 'c', name: secret }],
  items: [{ id: secret + '1', room: room.id, name: '羊毛地毯 ' + secret, position: [0, 0, 0], size: [1, .02, 1], asset: secret + '.glb', source: 'blenderkit', sourceId: secret, spec: secret, interaction: { note: secret } },
    { id: 'b', room: other.id, name: secret, position: [0, 0, 0], size: [1, 1, 1] }] }

const glb = json => {
  let text = Buffer.from(JSON.stringify(json)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)])
  const body = Buffer.from([1, 2, 3, 4]), head = Buffer.alloc(20), bin = Buffer.alloc(8)
  head.write('glTF'); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + text.length + 12, 8); head.writeUInt32LE(text.length, 12); head.write('JSON', 16)
  bin.writeUInt32LE(4); bin.write('BIN\0', 4)
  return Buffer.concat([head, text, bin, body])
}
const model = glb({ asset: { version: '2.0', generator: secret }, nodes: [{ name: secret, mesh: 0, extras: { note: secret } }], images: [{ name: secret }], materials: [{ name: secret + ' Brass.002' }, { name: secret }] })

test('客户资料只含所选房间的白名单字段', () => {
  const p = clientProject(project, new Set([room.id]), { title: '方案一' }), text = JSON.stringify(p)
  assert.ok(!text.includes(secret)); assert.ok(!text.includes(other.id))
  assert.deepEqual(p.rooms.map(r => r.id), [room.id])
  assert.deepEqual(p.items.map(i => [i.id, i.name, i.asset]), [['i0', '地毯', undefined]])
  assert.equal(p.site, undefined); assert.equal(p.share.start, room.id)
  assert.throws(() => clientProject(project, new Set(['x']), { title: '' }))
})

test('有带院门的前院时，从院门内开始，面朝入户门', () => {
  const door = (wall, offset, extra) => ({ id: 'd' + wall + offset, kind: 'door', wall, offset, width: 1, height: 2.2, swing: 'in', ...extra })
  const hall = { id: 'hall', name: '客厅', kind: 'living', level: 1, height: 3, contour: [[0, 0], [6, 0], [6, 8], [0, 8]], openings: [door(2, 1, { swing: 'none' }), door(2, 4)] }
  const yard = { id: 'yard', name: '前院', kind: 'courtyard', level: 1, height: 3, contour: [[0, 8], [6, 8], [6, 12], [0, 12]], openings: [door(2, 3)] }
  assert.deepEqual(arrival([hall, yard]), { start: 'yard', view: { at: [2.5, 11.1], look: [1.5, 8] } })
  // 没有院门、没有入户门或没有院子时，照旧从室内开始。
  assert.equal(arrival([hall, { ...yard, openings: [] }]), null)
  assert.equal(arrival([{ ...hall, openings: [door(0, 1)] }, yard]), null)
  assert.equal(arrival([hall]), null)
  const { share } = clientProject({ ...project, rooms: [hall, yard], walls: [], items: [] }, new Set(['hall', 'yard']), { title: '方案' })
  assert.equal(share.start, 'yard'); assert.deepEqual(share.view.look, [1.5, 8])
  // 只带走默认进房视角，机位名称不外传。
  const view = { id: 'c1', name: secret, room: 'hall', position: [1, 1.5, 1], target: [3, 1.2, 4], fov: 60, entry: true }
  const { cameras } = clientProject({ ...project, rooms: [hall, yard], walls: [], items: [], cameras: [view, { ...view, id: 'c2', entry: undefined }] }, new Set(['hall']), { title: '方案' })
  assert.deepEqual(cameras, [{ id: 'view1', name: '进房视角 1', room: 'hall', position: [1, 1.5, 1], target: [3, 1.2, 4], entry: true }])
})

test('模型里的来源名称被去掉，画面数据不变', () => {
  const out = plainGlb(model, /brass/gi), n = out.readUInt32LE(12), json = JSON.parse(out.toString('utf8', 20, 20 + n))
  assert.ok(!out.toString().includes(secret))
  assert.deepEqual(json.materials.map(m => m.name), ['Brass', ''])
  assert.equal(out.readUInt32LE(8), out.length); assert.deepEqual(out.subarray(-4), Buffer.from([1, 2, 3, 4]))
})

test('固定日照只留默认太阳方向；方向对不上时保留全部', () => {
  const set = { suns: [[1, 2], [220, 24]], home: { at: [220, 24] }, tex: { sun_A: { layers: 2 }, A: { w: 1 } } }
  const { set: one, layer } = fixedSun(set)
  assert.equal(layer, 1); assert.deepEqual(one.suns, [[220, 24]]); assert.deepEqual(one.tex, { sun_A: { layers: 1 }, A: { w: 1 } })
  assert.equal(fixedSun({ ...set, home: { at: [0, 0] } }).layer, null)
})

test('客户页面的程序文件里没有编辑器和写入接口', async () => {
  const files = await pageFiles()
  for (const name of ['src/main.js', 'src/editor.js', 'src/library.js']) assert.ok(!files.has(name), name)
  for (const name of ['src/photo-packed.js', 'src/photo-codec-worker.js', 'src/photo-codec.js']) assert.ok(files.has(name), name)
  for (const [name, text] of files) if (name.startsWith('src/') && name !== 'src/share/review-page.js') assert.doesNotMatch(text, /method:\s*'(?:PUT|POST|DELETE)'/, name)
  // 唯一能提交的地方是验收，且只提交到这个链接自己的 review。
  const review = files.get('src/share/review-page.js')
  assert.equal(review.match(/fetch\(/g).length, 1); assert.match(review, /fetch\(here, body && \{ method: 'POST'/); assert.match(review, /const here = new URL\('review', location\.href/)
})

const raw = (port, path, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method }, async res => { const all = []; for await (const c of res) all.push(c); resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(all) }) })
  req.on('error', reject); req.end()
})

test('分享链接：只读、只给清单内的文件、到期和撤销后失效', async t => {
  const root = await mkdtemp(join(tmpdir(), 'share-')), at = (...p) => join(root, 'private', ...p)
  await mkdir(at('photo-walk'), { recursive: true })
  await writeFile(at('project.json'), JSON.stringify(project))
  const layers = Buffer.concat([Buffer.alloc(16, 1), Buffer.alloc(16, 2)])
  for (const [n, d] of [['g_A.glb', model], ['g_sun_A.bin', gzipSync(layers)], ['lut.bin', gzipSync('lut')], ['g_old.bin', 'left over'], ['u_A.glb', model]]) await writeFile(at('photo-walk', n), d)
  const set = id => ({ id, rooms: { [id === 'g' ? room.id : other.id]: {} }, sign: secret, bakedAt: secret, suns: [[0, 1], [2, 3]], home: { at: [2, 3] }, tex: { sun_A: { file: id + '_sun_A.bin', w: 2, h: 2, layers: 2 } } })
  await writeFile(at('photo-walk', 'manifest.json'), JSON.stringify({ version: 2, lut: { file: 'lut.bin', n: 1 }, sets: [set('g'), set('u')] }))
  await assert.rejects(packShare(root, { zones: ['x'] }), /还没有/)
  await assert.rejects(packShare(root, { zones: ['g'], days: 0 }), /有效天数/)
  const { id, folder } = await packShare(root, { zones: ['g'], title: '方案一', days: 7 })
  assert.match(id, /^[\w-]{22}$/)
  assert.deepEqual((await readdir(join(folder, 'photo'))).sort(), ['g_A.glb', 'g_sun_A.bin', 'lut.bin', 'manifest.json'])
  assert.deepEqual(gunzipSync(await readFile(join(folder, 'photo', 'g_sun_A.bin'))), Buffer.alloc(16, 2))
  for (const name of await readdir(folder, { recursive: true })) {
    const data = await readFile(join(folder, name)).catch(() => null)
    if (data) for (const d of [data, data[0] === 31 ? gunzipSync(data) : data]) assert.ok(!d.includes(secret) && !d.includes(root), name)
  }

  const server = createPreview(root).listen(0, '127.0.0.1')
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }) })
  await once(server, 'listening')
  const { port } = server.address(), get = (p, m) => raw(port, `/s/${id}${p}`, m)
  const page = await get('/')
  assert.equal(page.status, 200); assert.match(page.headers['content-security-policy'], /^default-src 'none'; script-src 'self' 'sha256-[^;]+; style-src [^;]+; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob:; frame-ancestors 'none'/)
  assert.doesNotMatch(page.headers['content-security-policy'], /https:/); assert.equal(page.headers['cache-control'], 'no-store'); assert.match(page.headers['x-robots-tag'], /noindex/)
  assert.equal((await get('')).headers.location, `/s/${id}/`)
  const data = await get('/project.json')
  assert.equal(data.headers['content-encoding'], 'gzip'); assert.equal(JSON.parse(gunzipSync(data.body)).title, '方案一')
  assert.equal((await get('/photo/g_sun_A.bin')).headers['content-encoding'], undefined)
  assert.equal((await get('/photo/g_A.glb', 'HEAD')).body.length, 0)
  for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await get('/project.json', m)).status, 405)
  for (const p of ['/share.json', '/photo/', '/photo/../share.json', '/%2e%2e/x', '/constructor', '/photo/u_A.glb', '/api/project']) assert.equal((await get(p)).status, 404, p)
  for (const p of ['/', '/s/', '/s/' + 'A'.repeat(22) + '/', '/s/' + id.slice(1) + '/']) assert.equal((await raw(port, p)).status, 404, p)
  // 更新同一个链接：编号和到期时间不变，文件换到新目录。
  const card = JSON.parse(await readFile(join(folder, 'share.json'), 'utf8'))
  const again = await packShare(root, { zones: ['g'], title: '方案二', update: id }), html = (await get('/')).body.toString(), base = html.match(/src="\.\/([0-9a-f]{8})\/src\/share\/page\.js"/)[1]
  assert.deepEqual([again.id, again.expires], [id, card.expires])
  assert.match(html, new RegExp(`"three":"\\./${base}/vendor/`))
  assert.equal(JSON.parse(gunzipSync((await get(`/${base}/project.json`)).body)).title, '方案二')
  assert.equal((await get('/project.json')).status, 404); assert.equal((await get('/stale.json')).status, 404)
  assert.ok(JSON.parse(await readFile(join(folder, 'stale.json'), 'utf8')).includes('photo/g_A.glb'))
  await assert.rejects(packShare(root, { zones: ['g'], update: 'z'.repeat(22) }), /无法更新/)
  assert.deepEqual(await readdir(join(root, 'private', 'share')), [id])
  await writeFile(join(folder, 'share.json'), JSON.stringify({ ...card, expires: new Date(Date.now() - 1000).toISOString() }))
  assert.equal((await get('/')).status, 404); assert.equal((await get(`/${base}/photo/g_A.glb`)).status, 404)
  await writeFile(join(folder, 'share.json'), JSON.stringify({ ...card, expires: 'never' }))
  assert.equal((await get('/')).status, 404)
  await rm(join(folder, 'share.json'))
  assert.equal((await get(`/${base}/project.json`)).status, 404)
})

test('上传最后才放行链接，撤销只删这一个分享', { skip: spawnSync('rclone', ['version']).error && '没有安装 rclone' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'share-push-')), id = 'a'.repeat(22), near = 'b'.repeat(22), bucket = join(root, 'bucket')
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'private', 'share', id, 'photo'), { recursive: true }); await mkdir(join(bucket, 'shares', near), { recursive: true })
  const card = days => writeFile(join(root, 'private', 'share', id, 'share.json'), JSON.stringify({ expires: new Date(Date.now() + days * 864e5), files: { 'photo/x.bin': '' } }))
  await writeFile(join(root, 'private', 'share', id, 'photo', 'x.bin'), 'x'); await writeFile(join(bucket, 'shares', near, 'share.json'), '{}')
  await card(-1); await assert.rejects(pushShare(root, id, bucket), /已到期/)
  await card(1); await pushShare(root, id, bucket)
  assert.deepEqual((await readdir(join(bucket, 'shares', id))).sort(), ['photo', 'share.json'])
  await writeFile(join(bucket, 'shares', id, 'gone.bin'), 'old'); await writeFile(join(root, 'private', 'share', id, 'stale.json'), '["gone.bin"]')
  await pushShare(root, id, bucket)
  assert.deepEqual((await readdir(join(bucket, 'shares', id))).sort(), ['photo', 'share.json'])
  assert.ok(!(await readdir(join(root, 'private', 'share', id))).includes('stale.json'))
  await assert.rejects(revokeShare(root, '../' + near, bucket), /编号无效/); await assert.rejects(revokeShare(root, '', bucket), /编号无效/)
  await revokeShare(root, id, bucket)
  assert.deepEqual(await readdir(join(bucket, 'shares')), [near])
  assert.ok((await readdir(join(root, 'private', 'share', id))).includes('share.json'))
})

test('用 wrangler 上传时 share.json 排最后，撤销时最先删', async t => {
  const root = await mkdtemp(join(tmpdir(), 'share-wrangler-')), id = 'c'.repeat(22), home = join(root, 'private', 'share', id), log = join(root, 'log')
  t.after(() => { delete process.env.WRANGLER; return rm(root, { recursive: true, force: true }) })
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'share.json'), JSON.stringify({ expires: new Date(Date.now() + 864e5), files: { 'index.html': '', 'photo/x.bin': '' } }))
  await mkdir(join(home, 'photo')); await writeFile(join(home, 'photo', 'x.bin'), 'x')
  await assert.rejects(pushShare(root, id, 'wrangler:b'), /文件不全/); await writeFile(join(home, 'index.html'), '')
  await writeFile(join(root, 'fake'), `#!/bin/sh\necho "$3 $4" >> '${log}'\n`, { mode: 0o755 })
  process.env.WRANGLER = join(root, 'fake')
  await pushShare(root, id, 'wrangler:b'); await revokeShare(root, id, 'wrangler:b')
  const calls = (await readFile(log, 'utf8')).trim().split('\n'), at = n => `b/shares/${id}/${n}`
  assert.deepEqual(calls.slice(0, 2), ['put ' + at('photo/x.bin'), 'put ' + at('index.html')])
  assert.deepEqual(calls.slice(2, 4), ['put ' + at('share.json'), 'delete ' + at('share.json')])
  assert.equal(calls.length, 6)
})

test('MCP：打包、预览、上传、更新和撤销，改变线上内容前必须确认', async t => {
  const root = await mkdtemp(join(tmpdir(), 'share-mcp-')), at = (...p) => join(root, 'private', ...p), log = join(root, 'log')
  t.after(() => { delete process.env.WRANGLER; return rm(root, { recursive: true, force: true }) })
  await mkdir(at('photo-walk'), { recursive: true })
  await writeFile(at('project.json'), JSON.stringify(example))
  for (const [n, d] of [['g_A.glb', model], ['lut.bin', gzipSync('lut')]]) await writeFile(at('photo-walk', n), d)
  await writeFile(at('photo-walk', 'manifest.json'), JSON.stringify({ version: 2, lut: { file: 'lut.bin', n: 1 }, sets: [{ id: 'g', rooms: { [room.id]: {} }, tex: {} }] }))
  await writeFile(join(root, 'fake'), `#!/bin/sh\n[ "$1" = whoami ] && echo 'You are logged in as someone-private' && exit 0\necho "$3 $4" >> '${log}'\n`, { mode: 0o755 })
  process.env.WRANGLER = join(root, 'fake')
  const { server } = await createMcpServer({ root }), client = new Client({ name: 'test', version: '1.0.0' }), [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)]); t.after(() => client.close())
  const ask = async args => { const r = await client.callTool({ name: 'rc_share_link', arguments: args }); return r.isError ? { failed: r.content[0].text } : JSON.parse(r.content[0].text) }
  const finish = async args => { const r = await ask(args); assert.equal(r.job?.state, 'running', r.failed); const { job } = await ask({ action: 'status', waitSeconds: 30 }); assert.equal(job.state, 'done', job.error); return job.result }
  const state = async () => (await ask({ action: 'status' })).links[0]?.state, calls = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)

  assert.match((await ask({ action: 'check' })).reason, /setup/)
  for (const bad of [{ bucket: '/tmp/x' }, { bucket: 'wrangler:../x' }, { site: 'http://a.example' }, { site: 'https://a.example/x' }]) assert.ok((await ask({ action: 'setup', ...bad })).failed)
  assert.match((await ask({ action: 'pack', zones: ['x'] })).failed, /可分享的楼层：g/)
  assert.ok((await ask({ action: 'pack', zones: ['g'], dryRun: true })).clientSees.length)
  assert.equal((await ask({ action: 'status' })).job, null)
  const { id, online } = await finish({ action: 'pack', zones: ['g'], title: '方案一', days: 7 })
  assert.equal(online, false); assert.equal(await state(), 'packed')
  const page = await fetch((await ask({ action: 'preview', id })).url)
  assert.equal(page.status, 200); assert.match(await page.text(), /page\.js/)

  assert.match((await ask({ action: 'publish', id, confirmOnline: true })).failed, /目的地/)
  await ask({ action: 'setup', bucket: 'wrangler:test-bucket', site: 'https://share.invalid' })
  const ready = await ask({ action: 'check' })
  assert.equal(ready.ready, true); assert.doesNotMatch(JSON.stringify(ready), /someone-private/)
  assert.equal((await ask({ action: 'publish', id, dryRun: true })).url, `https://share.invalid/s/${id}/`)
  for (const action of ['publish', 'revoke']) for (const extra of [{}, { confirmOnline: false }]) assert.match((await ask({ action, id, ...extra })).failed, /confirmOnline/)
  assert.deepEqual(await calls(), [])
  await finish({ action: 'publish', id, confirmOnline: true })
  assert.equal((await calls()).at(-1), `put test-bucket/shares/${id}/share.json`); assert.equal(await state(), 'live')

  // 更新后还没上传就撤销：线上的旧文件也要删掉。
  assert.equal((await finish({ action: 'pack', zones: ['g'], id })).id, id)
  assert.equal(await state(), 'update_ready')
  await finish({ action: 'revoke', id, confirmOnline: true })
  assert.ok((await calls()).includes(`delete test-bucket/shares/${id}/project.json`)); assert.equal(await state(), 'revoked')

  await writeFile(at('share', 'job.lock'), String(process.pid))
  assert.match((await ask({ action: 'pack', zones: ['g'] })).failed, /已有一个/)
  await writeFile(at('share', 'job.json'), JSON.stringify({ job: 'x', state: 'running', pid: 2 ** 30 }))
  assert.equal((await ask({ action: 'status' })).job.state, 'interrupted')
  const sandbox = await createMcpServer({ root, example: true }), other = new Client({ name: 'test', version: '1.0.0' }), [c, d] = InMemoryTransport.createLinkedPair()
  await Promise.all([sandbox.server.connect(c), other.connect(d)]); t.after(() => other.close())
  assert.match((await other.callTool({ name: 'rc_share_link', arguments: { action: 'status' } })).content[0].text, /只读/)
})

test('封面的提示和报错不会被主程序的小屏样式隐藏', async () => {
  const css = await readFile(new URL('../src/share/page.css', import.meta.url), 'utf8')
  assert.match(css, /\.share-cover #hint\{display:block;overflow:visible;white-space:normal;color:/)
})
