import assert from 'node:assert/strict'
import { access, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../mcp/server.mjs'
import { loadProject, savePrivateProject } from '../server.mjs'
import { clientRoot, createClient } from '../src/clients.js'
import { boundsSize, centreGlb, glbBounds, readGlb } from '../src/glb.js'
import { collectModels, downloadModel, editModel, findModels, inspectModel, modelAsset, plainName, saveThumb, useModel } from '../src/model-library.js'
import { exampleProject, startServer, tempDir } from './support.mjs'

/** 一个方盒模型。at 是方盒底面中心的位置。 */
function box([w, h, d], { at = [0, 0, 0], material = 0, node = {}, ...more } = {}) {
  const text = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, ...node }], materials: [{}],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...(material !== null && { material }) }] }],
    accessors: [{ componentType: 5126, count: 8, type: 'VEC3', min: [at[0] - w / 2, at[1], at[2] - d / 2], max: [at[0] + w / 2, at[1] + h, at[2] + d / 2] }], ...more }))
  const body = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]), head = Buffer.alloc(20)
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + body.length, 8); head.writeUInt32LE(body.length, 12); head.writeUInt32LE(0x4e4f534a, 16)
  return Buffer.concat([head, body])
}
const item = (id, name, asset, more = {}) => ({ id, name, room: more.room, position: [2, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1], size: [1, 1, 1], source: 'local', asset, ...more })

/** 主项目摆了 files 里的模型。 */
async function hub(t, files, items) {
  const root = await tempDir(t), project = { ...exampleProject(), version: 2 }, room = project.rooms[0]
  await mkdir(path.join(root, 'private', 'assets'), { recursive: true })
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(root, 'private', 'assets', name), bytes)
  project.items = items(room)
  await savePrivateProject(project, { root })
  return { root, room }
}
async function connect(t, root) {
  const { server } = await createMcpServer({ root }), client = new Client({ name: 'test', version: '1.0.0' }), [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  t.after(() => client.close())
  const raw = (name, args) => client.callTool({ name, arguments: args })
  return { raw, call: async (name, args) => { const r = await raw(name, args); assert.ok(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text) } }
}

test('量出模型的真实外框，偏离原点的摆正后节点编号不变', () => {
  const turned = box([2, 1, 1], { node: { rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] } })
  assert.deepEqual(boundsSize(glbBounds(readGlb(turned).json)), [2, 2, 4])
  const away = box([1, 1, 1], { at: [5, 2, -3] }), fixed = centreGlb(away), { json } = readGlb(fixed), at = glbBounds(json)
  assert.deepEqual([at.min, at.max], [[-.5, 0, -.5], [.5, 1, .5]])
  assert.equal(json.nodes[0].mesh, 0); assert.deepEqual(json.scenes[0].nodes, [1])
  assert.equal(centreGlb(fixed), fixed)
})

test('核对不过的说明原因：坏文件、没有材质、贴图在外面、没有网格', () => {
  assert.match(inspectModel(Buffer.from('nope')).reason, /GLB/)
  assert.match(inspectModel(box([1, 1, 1]).subarray(0, 60)).reason, /不完整/)
  assert.match(inspectModel(box([1, 1, 1], { material: null })).reason, /材质/)
  assert.match(inspectModel(box([1, 1, 1], { images: [{ uri: 'wood.png' }] })).reason, /贴图/)
  assert.match(inspectModel(box([1, 1, 1], { scenes: [{ nodes: [] }] })).reason, /网格/)
  assert.deepEqual(inspectModel(box([2, .01, 3])).size, [2, .05, 3], '太薄的按项目允许的最小尺寸登记')
  assert.equal(plainName('羊毛地毯 客厅'), '羊毛地毯'); assert.equal(plainName('Oak Dining Table'), 'Oak Dining Table')
})

test('保存项目时自动收进主项目，新客户能直接用，内容相同的只留一份', async t => {
  const lamp = { type: 'lamp', bindings: [{ node: 0, action: 'light', trigger: 'power', amount: 1, axis: 'y' }] }
  const { root } = await hub(t, { 'a.glb': box([2, .8, 1]), 'b.glb': box([2, .8, 1]), 'lamp.glb': box([.4, .5, .4]), 'raw.glb': box([1, 1, 1], { material: null }) }, room => [
    item('s1', '米白沙发 客厅', 'a.glb', { room: room.id, source: 'blenderkit', sourceId: 'abc', position: [room.width / 2, 0, .5] }),
    item('s2', '米白沙发 书房', 'b.glb', { room: room.id, scale: [1.2, 1, 1] }),
    item('l1', '餐厅吊灯 1', 'lamp.glb', { room: room.id, position: [2, room.height - .5, 2], size: [.4, .5, .4], interaction: { ...lamp, power: true, stamp: 'x' } }),
    item('r1', '灰盒子', 'raw.glb', { room: room.id })])
  const found = await findModels(root)
  assert.deepEqual(found.items.map(m => [m.name, m.type, m.size, m.uses]).sort(), [['米白沙发', 'sofa', [2, .8, 1], 2], ['餐厅吊灯', 'light', [.4, .5, .4], 1]].sort())
  assert.deepEqual(found.skipped, [{ name: '灰盒子', reason: '有的部分没有材质，会显示成灰色' }])
  assert.deepEqual((await findModels(root, { query: 'sofa' })).items.map(m => m.name), ['米白沙发'])
  assert.equal((await readdir(path.join(root, 'private', 'library'))).filter(n => n.endsWith('.glb')).length, 2)

  const own = await clientRoot(root, (await createClient(root, { name: '甲' })).id), light = (await findModels(own, { type: 'light' })).items[0]
  const plan = await useModel(own, light.id, { plan: true })
  await assert.rejects(access(path.join(own, 'private', 'assets', plan.file)), '只看不复制')
  const used = await useModel(own, light.id)
  assert.deepEqual(used.item.interaction, lamp, '开关动作带走，当时的开关状态不带')
  assert.equal(used.mount.ceiling, .5)
  assert.ok((await stat(path.join(own, 'private', 'assets', used.file))).size > 0)
  assert.ok(!JSON.stringify(await findModels(own)).includes('own'), '不说来自哪个项目')

  // 新客户用过的也收进来，主项目看得到。
  const { project } = await loadProject({ root: own }), room = project.rooms[0]
  await writeFile(path.join(own, 'private', 'assets', 'new.glb'), box([1.2, .45, .6]))
  project.version = 2
  project.items = [item('t1', '圆茶几', 'new.glb', { room: room.id, size: [1.2, .45, .6] })]
  await savePrivateProject(project, { root: own })
  assert.ok((await findModels(root, { refresh: false })).items.some(m => m.name === '圆茶几'))
  await assert.rejects(access(path.join(own, 'private', 'library')), '客户项目里不另建一份')

  // 同时检查不互相覆盖。
  await Promise.all(Array.from({ length: 4 }, () => collectModels(root)))
  assert.equal((await findModels(root)).total, 3)
})

test('背面靠墙摆过的才算朝向核实；改名和隐藏不影响已有摆放', async t => {
  const { root } = await hub(t, { 'good.glb': box([2, .8, 1]), 'loose.glb': box([1.8, .8, 1]) }, room => [
    item('g', '靠墙沙发', 'good.glb', { room: room.id, size: [2, .8, 1], position: [room.width / 2, 0, .5] }),
    item('l', '居中沙发', 'loose.glb', { room: room.id, size: [1.8, .8, 1], position: [room.width / 2, 0, room.depth / 2] })])
  const facing = Object.fromEntries((await findModels(root)).items.map(m => [m.name, m.facing]))
  assert.deepEqual(facing, { 靠墙沙发: 'checked', 居中沙发: 'unsure' })
  const { id } = (await findModels(root, { query: '居中' })).items[0]
  assert.equal((await editModel(root, id, { name: '北欧大床' })).type, 'bed')
  await editModel(root, id, { hidden: true })
  assert.equal((await findModels(root)).total, 1); assert.equal((await findModels(root, { hidden: true })).items[0].name, '北欧大床')
  await assert.rejects(editModel(root, id, { name: ' ' }), /名称/); await assert.rejects(useModel(root, '../x'), /编号/); await assert.rejects(useModel(root, 'ffffffffffff'), /没有这个模型/)
  await assert.rejects(modelAsset(root, '../project.json'), /没有/); await assert.rejects(modelAsset(root, 'models.json'), /没有/)
  await assert.rejects(saveThumb(root, id, Buffer.from('<svg>')), /JPEG/)
  // 模型库出问题时，项目照样能保存。
  await writeFile(path.join(root, 'private', 'library', 'models.json'), '{')
  await savePrivateProject(exampleProject(), { root })
})

test('下载时按文件量尺寸、摆正，并记下许可和作者', async t => {
  const { root, room } = await hub(t, {}, () => []), real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  const bytes = box([1.5, .7, .8], { at: [3, 1, 0] })
  globalThis.fetch = async url => String(url).endsWith('.glb') ? new Response(bytes, { headers: { 'content-length': String(bytes.length) } }) : Response.json({ filePath: 'https://public.blenderkit.com/x/model.glb' })
  const got = await downloadModel(root, 'blenderkit', { assetId: 'abc-123', name: 'Oak table', dimensions: [9, 9, 9], downloadUrl: 'https://www.blenderkit.com/api/v1/downloads/abc/', license: 'royalty_free', author: ' Someone ' })
  assert.deepEqual(got.dimensions, [1.5, .7, .8])
  const { project } = await loadProject({ root })
  project.items = [item('t', '橡木桌', got.file, { room: room.id, size: got.dimensions, source: 'blenderkit', sourceId: 'abc-123' })]
  await savePrivateProject(project, { root })
  const [m] = (await findModels(root)).items
  assert.match(m.license, /免版税/); assert.equal(m.author, 'Someone'); assert.match(m.page, /abc-123/)
})

test('MCP 搜得到、直接摆放和替换，预演不复制文件', async t => {
  const { root } = await hub(t, { 'sofa.glb': box([2, .8, 1]), 'rug.glb': box([2, .01, 3]), 'lamp.glb': box([.4, .5, .4]) }, room => [
    item('s', '米白沙发', 'sofa.glb', { room: room.id }), item('r', '羊毛地毯', 'rug.glb', { room: room.id }), item('l', '圆吊灯', 'lamp.glb', { room: room.id, size: [.4, .5, .4], position: [2, room.height - .5, 2] })])
  const own = await clientRoot(root, (await createClient(root, { name: '乙' })).id), { call, raw } = await connect(t, own), room = (await loadProject({ root: own })).project.rooms[0]
  const id = Object.fromEntries((await call('rc_asset_library', { action: 'search', source: 'library' })).items.map(m => [m.name, m.id]))
  await call('rc_edit_furniture', { action: 'add', room: room.id, model: id.圆吊灯, dryRun: true })
  await assert.rejects(access(path.join(own, 'private', 'assets', `lib_${id.圆吊灯}.glb`)))
  const lamp = (await call('rc_edit_furniture', { action: 'add', room: room.id, model: id.圆吊灯 })).item
  assert.equal(lamp.position[1], Math.round((room.height - .5) * 1000) / 1000)
  const rows = await call('rc_edit_furniture', { action: 'furnish_room', room: room.id, replaceExisting: true, layout: [{ model: id.羊毛地毯, position: [2, 0, 2] }, { model: id.米白沙发, position: [2, 0, 1] }] })
  assert.deepEqual(rows.checkFacing, ['米白沙发'])
  const { project } = await loadProject({ root: own }), rug = project.items.find(i => i.name === '羊毛地毯')
  const swapped = (await call('rc_edit_furniture', { action: 'update', item: rug.id, model: id.米白沙发, name: '大沙发' })).item
  assert.deepEqual([swapped.name, swapped.size, swapped.position], ['大沙发', [2, .8, 1], [2, 0, 2]])
  for (const bad of [{ size: [1, 1, 1] }, { asset: 'x.glb' }]) assert.ok((await raw('rc_edit_furniture', { action: 'add', room: room.id, model: id.米白沙发, ...bad })).isError)
  assert.equal((await call('rc_asset_library', { action: 'edit', source: 'library', assetId: id.米白沙发, name: '奶油沙发' })).name, '奶油沙发')
  assert.match((await raw('rc_asset_library', { action: 'download', source: 'library', assetId: id.米白沙发, confirmDownload: true })).content[0].text, /不用下载/)
})

test('网页接口能列出、放入、存缩略图；示例模式看不到个人模型', async t => {
  const { root } = await hub(t, { 'sofa.glb': box([2, .8, 1]) }, room => [item('s', '米白沙发', 'sofa.glb', { room: room.id })])
  const { send } = await startServer(t, { root }), api = '/api/library/models', post = (url, body) => send('POST', api + url, { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) })
  const [m] = (await send('GET', api + '?q=' + encodeURIComponent('沙发'))).json().items
  const used = await post('/use', { id: m.id })
  assert.equal(used.status, 200); assert.equal((await send('GET', '/assets/' + used.json().file)).status, 200)
  assert.equal((await send('GET', `${api}/${m.id}.jpg`)).status, 404)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  assert.equal((await post(`/${m.id}.jpg`, jpeg)).status, 200); assert.deepEqual((await send('GET', `${api}/${m.id}.jpg`)).bytes, jpeg)
  assert.equal((await send('GET', `${api}/${m.id}.glb`)).status, 200); assert.equal((await send('GET', api + '/models.json')).status, 404)
  assert.equal((await post('/edit', { id: m.id, hidden: true })).json().hidden, true)
  await mkdir(path.join(root, 'example'))
  await writeFile(path.join(root, 'example', 'project.json'), JSON.stringify(exampleProject()))
  const shown = await startServer(t, { root, example: true })
  assert.equal((await shown.send('GET', api)).json().total, 0); assert.equal((await shown.send('GET', `${api}/${m.id}.glb`)).json().total, 0); assert.equal((await shown.send('POST', api + '/use', { body: '{}' })).status, 405)
})
