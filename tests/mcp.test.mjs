import assert from 'node:assert/strict'
import { drawings } from './cad-drawings.mjs'
import { once } from 'node:events'
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../mcp/server.mjs'
import { createRenderManager } from '../src/render/manager.js'
import { createViewer, savePrivateProject } from '../server.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const toolNames = ['rc_get_summary', 'rc_get_room_detail', 'rc_edit_room', 'rc_edit_opening', 'rc_edit_wall', 'rc_batch_geometry',
  'rc_set_style_and_lighting', 'rc_edit_furniture', 'rc_plan_mep', 'rc_run_audit', 'rc_measure', 'rc_check_circulation', 'rc_export_cad',
  'rc_blender_and_render', 'rc_manage_snapshots','rc_get_interactions','rc_configure_device','rc_control_devices','rc_set_experience','rc_floorplan','rc_asset_library','rc_share_link','rc_clients','rc_budget']

// Every test works on a copy of the fictional samples in a temporary directory.
async function workspace(t, sample = 'tour.json') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rc-mcp-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'example'))
  for (const name of ['project.json', 'tour.json']) await copyFile(join(repo, 'example', name), join(root, 'example', name))
  if (sample) {
    await mkdir(join(root, 'private'))
    await copyFile(join(repo, 'example', sample), join(root, 'private', 'project.json'))
  }
  return root
}

async function connect(t, options) {
  const { server, store } = await createMcpServer(options)
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  t.after(() => client.close())
  return { client, store, ...helpers(client) }
}

function helpers(client) {
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const text = result.content[0].text
    assert.ok(!result.isError, name + ' ' + JSON.stringify(args) + ' → ' + text)
    return JSON.parse(text)
  }
  const fails = async (name, args, pattern) => {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, true, name + ' 应被拒绝：' + JSON.stringify(args))
    assert.match(result.content[0].text, pattern)
  }
  return { call, fails }
}

const file = root => join(root, 'private', 'project.json')
const disk = async root => JSON.parse(await readFile(file(root), 'utf8'))
const roomOf = (p, id) => p.rooms.find(r => r.id === id)

test('stdio 进程完成握手，列出 24 个工具与只读资源，输出不混入日志', async t => {
  const root = await workspace(t)
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(repo, 'mcp', 'server.mjs'), '--tour', '--root', root], stderr: 'ignore' })
  const client = new Client({ name: 'stdio-test', version: '1.0.0' })
  const errors = []
  client.onerror = e => errors.push(e)
  await client.connect(transport)
  t.after(() => client.close())
  assert.equal(client.getServerVersion().name, 'villa-canvas')
  assert.match(client.getInstructions(), /rc_get_summary/)

  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(x => x.name).sort(), [...toolNames].sort())
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name)
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name)
    // Several clients only accept a JSON Schema subset.
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /"(?:anyOf|oneOf|allOf|\$ref|prefixItems)"/, tool.name)
  }

  const { resources } = await client.listResources()
  const uris = resources.map(r => r.uri)
  assert.ok(uris.every(uri => uri.startsWith('villa-canvas://')))
  for (const uri of ['villa-canvas://project', 'villa-canvas://summary', 'villa-canvas://rooms/parlor', 'villa-canvas://docs/data']) assert.ok(uris.includes(uri), uri)
  const project = JSON.parse((await client.readResource({ uri: 'villa-canvas://project' })).contents[0].text)
  assert.equal(project.rooms.length, 5)
  const room = JSON.parse((await client.readResource({ uri: 'villa-canvas://rooms/kitchen' })).contents[0].text)
  assert.equal(room.walls.length, 6)

  const { call } = helpers(client)
  assert.equal((await call('rc_get_summary')).readOnly, true)
  assert.deepEqual(errors, [])
})

test('只读沙盒可试算，不写盘，不累积变更，并拒绝有副作用的操作', async t => {
  const root = await workspace(t, null)
  for (const example of [true, 'tour']) {
    const { call, fails } = await connect(t, { root, example })
    const result = await call('rc_edit_room', { action: 'update', room: 'parlor', height: 3 })
    assert.equal(result.saved, false)
    assert.equal(result.readOnly, true)
    assert.equal(result.changed, true)
    assert.equal((await call('rc_get_room_detail', { room: 'parlor' })).height, example === 'tour' ? 2.8 : 2.7)
    await fails('rc_edit_room', { action: 'update', room: 'parlor', width: 9 }, /重叠/)
    for (const args of [{ action: 'save_as', title: '副本' }, { action: 'undo' }, { action: 'load', slug: 'x' }, { action: 'delete', slug: 'x', confirm: true }]) {
      await fails('rc_manage_snapshots', args, /只读/)
    }
    for (const action of ['build', 'export_glb', 'open', 'submit']) await fails('rc_blender_and_render', { action }, /只读/)
    const cad = await call('rc_export_cad', { format: 'dxf', sheet: 'arch', level: 1 })
    assert.match(cad.content, /AC1021/)
  }
  await assert.rejects(access(join(root, 'private')))
})

test('没有个人项目时读取示例，首次写入才创建 private/project.json', async t => {
  const root = await workspace(t, null)
  const { call } = await connect(t, { root })
  assert.equal((await call('rc_get_summary')).source, 'example')
  const result = await call('rc_batch_geometry', { action: 'set_project', title: '我的项目' })
  assert.equal(result.saved, true)
  assert.match(result.note, /虚构示例/)
  assert.equal((await disk(root)).title, '我的项目')
  assert.equal((await call('rc_get_summary')).source, 'private')
})

test('set_project 按城市名填写日照位置，朝向可单独修改', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const set = site => call('rc_batch_geometry', { action: 'set_project', site })
  assert.deepEqual((await set({ place: '杭州', bearing: 12 })).site, { latitude: 30.27, longitude: 120.16, timezone: 8, place: '杭州', bearing: 12 })
  assert.equal((await set({ bearing: 350 })).site.place, '杭州')
  assert.deepEqual((await call('rc_get_summary')).site, (await disk(root)).site)
  const empty = await workspace(t)
  const other = await connect(t, { root: empty })
  await other.fails('rc_batch_geometry', { action: 'set_project', site: { place: '某镇' } }, /latitude/)
})

test('写入事务：预演不落盘，校验失败不改字节也不产生备份，成功后保留旧版', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const original = await readFile(file(root), 'utf8')

  const preview = await call('rc_edit_room', { action: 'update', room: 'parlor', height: 2.9, dryRun: true })
  assert.deepEqual([preview.saved, preview.dryRun, preview.changed], [false, true, true])
  await fails('rc_edit_room', { action: 'update', room: 'parlor', width: 6 }, /重叠/)
  await fails('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', width: 5 }, /rooms\[0\].*parlor.*entry/)
  await fails('rc_edit_furniture', { action: 'add', room: 'kitchen', preset: 'sofa', asset: 'missing.glb' }, /private\/assets/)
  assert.equal(await readFile(file(root), 'utf8'), original)

  const saved = await call('rc_edit_room', { action: 'update', room: 'parlor', height: 2.9 })
  assert.equal(saved.saved, true)
  assert.equal(roomOf(await disk(root), 'parlor').height, 2.9)
  const backups = (await readdir(join(root, 'private', '.backups'))).sort()
  assert.deepEqual(backups.map(n => n.split('-')[0]), ['project', 'session'])
  assert.equal(await readFile(join(root, 'private', '.backups', backups[0]), 'utf8'), original)
  assert.deepEqual((await readdir(join(root, 'private'))).filter(n => /tmp|lock/.test(n)), [])

  const again = await call('rc_edit_room', { action: 'update', room: 'parlor', height: 2.9 })
  assert.deepEqual([again.saved, again.changed], [false, false])
})

test('并发写入不丢失更新，多个 Server 实例也不例外', async t => {
  const root = await workspace(t)
  const servers = await Promise.all([1, 2, 3].map(() => connect(t, { root })))
  await Promise.all(Array.from({ length: 12 }, (_, i) =>
    servers[i % 3].call('rc_set_style_and_lighting', { action: 'upsert_material', material: 'mat' + i, name: '并发材质 ' + i, surface: 'wall', color: '#abcdef' })))
  const ids = (await disk(root)).materials.map(m => m.id)
  for (let i = 0; i < 12; i++) assert.ok(ids.includes('mat' + i), 'mat' + i)
  await assert.rejects(savePrivateProject(await disk(root), { root, expectedRevision: 'private-0000000000000000' }), e => e.status === 409)
})

test('非法参数在接触项目前被拦截', async t => {
  const root = await workspace(t)
  const { fails } = await connect(t, { root })
  const before = await readFile(file(root), 'utf8')
  for (const [name, args, pattern] of [
    ['rc_edit_room', { action: 'explode', room: 'parlor' }, /Invalid/],
    ['rc_edit_room', { action: 'update', room: 'parlor', hieght: 3 }, /hieght/],
    ['rc_edit_room', { action: 'update', room: 'parlor', height: '3' }, /Invalid/],
    ['rc_edit_room', { action: 'update', room: 'parlor', height: 99 }, /Invalid|Too big/],
    ['rc_edit_room', { action: 'delete', room: 'parlor', height: 3 }, /不接受参数 height/],
    ['rc_edit_room', { action: 'move', room: 'parlor' }, /dx.*dz/],
    ['rc_edit_room', { action: 'update', room: '不存在' }, /可用房间/],
    ['rc_edit_room', { action: 'update', room: 'kitchen', width: 3 }, /多边形/],
    ['rc_edit_room', { action: 'update', room: 'parlor', locked: true }, /measurementSource/],
    ['rc_edit_opening', { action: 'delete', opening: 'entry' }, /room 与 partition/],
    ['rc_edit_opening', { action: 'delete', room: 'kitchen', opening: 'entry' }, /邻室 parlor/],
    ['rc_edit_wall', { action: 'add', type: 'arc', room: 'parlor', center: [2, 2], radius: 1 }, /startDeg/],
    ['rc_set_style_and_lighting', { action: 'set_lighting', kelvin: 1500 }, /Invalid|Too small/],
    ['rc_set_style_and_lighting', { action: 'set_finishes', floor: 'ivory' }, /用途不匹配/],
    ['rc_set_style_and_lighting', { action: 'delete_material', material: 'ivory' }, /材质库中没有这种材质/],
    ['rc_plan_mep', { action: 'set_services', room: 'parlor', air: { drop: 300 } }, /缺少参数/],
    ['rc_export_cad', { format: 'pdf' }, /Invalid/],
    ['rc_export_cad', { format: 'dxf', sheet: 'demolition' }, /基准/],
    ['rc_blender_and_render', { action: 'submit', backend: 'modal' }, /confirmCloud/],
    ['rc_blender_and_render', { action: 'submit', camera: 'nope' }, /机位/],
    ['rc_manage_snapshots', { action: 'restore', file: '../../project.json' }, /不合法/],
    ['rc_manage_snapshots', { action: 'load', slug: '../escape' }, /Invalid/],
    ['rc_manage_snapshots', { action: 'delete', slug: 'plan' }, /confirm/]
  ]) await fails(name, args, pattern)
  assert.equal(await readFile(file(root), 'utf8'), before)
})

test('已锁定房间拒绝任何工具改动尺寸，解锁后恢复', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  await call('rc_edit_room', { action: 'update', room: 'parlor', measurementSource: '虚构测量', locked: true })
  for (const [name, args] of [
    ['rc_edit_room', { action: 'update', room: 'parlor', height: 3 }],
    ['rc_edit_room', { action: 'update', room: 'parlor', height: 3, locked: false }],
    ['rc_edit_room', { action: 'delete', room: 'parlor' }],
    ['rc_edit_room', { action: 'move', room: 'parlor', dx: 0, dz: -1 }],
    ['rc_edit_opening', { action: 'delete', room: 'parlor', opening: 'entry' }],
    ['rc_batch_geometry', { action: 'calibrate', roomTargets: [{ room: 'parlor', width: 5 }] }]
  ]) await fails(name, args, /锁定/)
  await call('rc_set_style_and_lighting', { action: 'set_finishes', rooms: ['parlor'], wall: 'moss' })
  await call('rc_edit_room', { action: 'update', room: 'parlor', locked: false })
  await call('rc_edit_room', { action: 'update', room: 'parlor', height: 3 })
})

test('空间观测返回方位、共墙映射与 A/B 摘要', async t => {
  const root = await workspace(t)
  const { call } = await connect(t, { root })
  const summary = await call('rc_get_summary', { level: 1 })
  assert.deepEqual(summary.levels.map(l => l.label), ['1F'])
  const lounge = summary.levels[0].rooms.find(r => r.id === 'parlor')
  assert.deepEqual(lounge.walls, ['0北 4.8m', '1东 4.1m', '2南 4.8m', '3西 4.1m'])
  assert.equal(lounge.area, 19.68)
  assert.equal(summary.lighting.kelvin, 3500)
  const detail = await call('rc_get_room_detail', { room: 'L 形厨房' })
  assert.equal(detail.id, 'kitchen')
  const shared = detail.walls.flatMap(w => w.openings).find(o => o.id === 'entry')
  assert.equal(shared.mirrored, true)
  assert.ok(detail.walls.find(w => w.index === shared.wall).neighbors.some(n => n.room === 'parlor'))
})

test('户型、门窗与独立墙编辑', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const { room } = await call('rc_edit_room', { action: 'create', id: 'study', name: '新书房', kind: 'work', x: 0, z: 5, width: 4, depth: 3, height: 2.8 })
  assert.equal(room, 'study')
  await call('rc_edit_room', { action: 'update', room, voids: [{ x: 1, z: 1, width: 1, depth: 1 }], wallFinishes: [{ wall: 0, material: 'walnut' }], stylePreset: 'theme_wabi', openWalls: [2] })
  let saved = roomOf(await disk(root), room)
  assert.equal(saved.voids.length, 1)
  assert.deepEqual([saved.wallFinishes, saved.openWalls, saved.stylePreset, saved.finishes.floor], [{ 0: 'walnut' }, [2], 'theme_wabi', 'theme_wabi_floor'])
  // Reshaping keeps the void at the same place in the building.
  await call('rc_edit_room', { action: 'update', room, contour: [[-1, 5], [4, 5], [4, 8], [-1, 8]] })
  saved = roomOf(await disk(root), room)
  assert.equal(saved.voids[0].x, 2)
  await fails('rc_edit_room', { action: 'update', room, contour: [[-1, 5], [4, 5], [4, 7], [2, 8], [-1, 8]] }, /wallMap/)
  await call('rc_edit_room', { action: 'update', room, contour: [[-1, 5], [4, 5], [4, 7], [2, 8], [-1, 8]], wallMap: [0, 1, 3, 4] })
  assert.deepEqual(roomOf(await disk(root), room).openWalls, [3])
  await call('rc_edit_room', { action: 'move', room, dx: 0, dz: 1 })
  assert.equal(roomOf(await disk(root), room).contour[0][1], 6)

  const { opening } = await call('rc_edit_opening', { action: 'add', room, kind: 'window', wall: 0, offset: .5, width: 1, height: 1.2 })
  await call('rc_edit_opening', { action: 'update', room, opening: opening.id, width: 1.2, sill: .8 })
  assert.equal((await call('rc_edit_opening', { action: 'update', room, opening: opening.id, glass: 'frosted', dryRun: true })).opening.glass, 'frosted')
  await fails('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', glass: 'frosted' }, /仅用于窗/)
  assert.equal((await call('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', leaf: 'iron', dryRun: true })).opening.leaf, 'iron')
  assert.equal((await call('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', leaf: 'hidden', dryRun: true })).opening.leaf, 'hidden')
  await fails('rc_edit_opening', { action: 'update', room, opening: opening.id, leaf: 'iron' }, /仅用于门/)
  assert.equal((await call('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', top: 'arch', dryRun: true })).opening.top, 'arch')
  await fails('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', top: 'arch', width: 1.5, height: 1 }, /半圆拱/)
  const copy = await call('rc_edit_opening', { action: 'copy', room, opening: opening.id, offset: 2 })
  await fails('rc_edit_opening', { action: 'move', room, opening: copy.opening.id, offset: .6 }, /重叠/)
  await call('rc_edit_opening', { action: 'move', room, opening: copy.opening.id, offset: 3 })
  await fails('rc_edit_room', { action: 'update', room, openWalls: [0] }, /removeOpenings/)
  await call('rc_edit_opening', { action: 'delete', room, opening: copy.opening.id })
  assert.deepEqual(roomOf(await disk(root), room).openings.map(o => [o.width, o.sill]), [[1.2, .8]])

  const { wall } = await call('rc_edit_wall', { action: 'add', type: 'straight', room, a: [0, 8], b: [2, 8], thickness: .1 })
  await call('rc_edit_opening', { action: 'add', partition: wall.id, kind: 'door', offset: .5, width: .8, height: 2.1, swing: 'in' })
  await call('rc_edit_wall', { action: 'update', wall: wall.id, b: [2.5, 8], unitPrice: 120 })
  const arc = await call('rc_edit_wall', { action: 'add', type: 'arc_window', room, center: [1, 8], radius: 1, startDeg: 0, sweepDeg: 90 })
  assert.equal(arc.wall.material, 'glass')
  await call('rc_edit_wall', { action: 'update', wall: arc.wall.id, sweepDeg: 60 })
  await fails('rc_edit_wall', { action: 'update', wall: arc.wall.id, a: [0, 0] }, /弧墙/)
  let project = await disk(root)
  assert.equal(project.walls.find(w => w.id === wall.id).openings.length, 1)
  assert.equal(project.walls.find(w => w.id === arc.wall.id).arc.sweep, 60)
  await call('rc_edit_wall', { action: 'delete', wall: arc.wall.id })
  await call('rc_edit_room', { action: 'delete', room })
  project = await disk(root)
  assert.ok(!project.rooms.some(r => r.id === room) && !project.walls.some(w => w.id === arc.wall.id))
})

test('批量几何：复制、对齐、共墙合并、联动校尺与跨层连接', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const copied = await call('rc_batch_geometry', { action: 'arrange', rooms: ['library'], mode: 'copy', dx: 6, dz: 1 })
  const copy = copied.rooms.find(r => r.created).id
  await call('rc_batch_geometry', { action: 'arrange', rooms: ['library', copy], mode: 'startZ' })
  assert.equal(roomOf(await disk(root), copy).z, 0)
  await fails('rc_batch_geometry', { action: 'arrange', rooms: ['library', 'parlor'], mode: 'startX' }, /同层/)

  const result = await call('rc_batch_geometry', { action: 'calibrate', roomTargets: [{ room: 'parlor', width: 5 }] })
  assert.ok(result.changes.some(c => c.id === 'parlor' && c.newWidth === 5))
  assert.equal(roomOf(await disk(root), 'kitchen').contour[0][0], 5)
  await fails('rc_batch_geometry', { action: 'calibrate' }, /overall/)

  const broken = await disk(root)
  roomOf(broken, 'kitchen').openings.push({ id: 'clash', kind: 'door', wall: 5, offset: 2.3, width: .9, height: 2.1 })
  await writeFile(file(root), JSON.stringify(broken))
  await fails('rc_set_style_and_lighting', { action: 'set_lighting', kelvin: 3000 }, /align_shared/)
  const aligned = await call('rc_batch_geometry', { action: 'align_shared', preferRoom: 'parlor' })
  assert.equal(aligned.changes.length, 1)

  await fails('rc_batch_geometry', { action: 'set_link', type: 'ramp', from: 'hall1', to: 'hall2', start: [-2, 1], end: [-2, 1] }, /缺少参数/)
  const moved = await call('rc_batch_geometry', { action: 'set_link', link: 'lift01', width: 900 })
  assert.equal(moved.link.verified, false)
  assert.equal((await call('rc_check_circulation', { from: 'hall1', to: 'hall2' })).passes, false)
  await call('rc_batch_geometry', { action: 'set_link', link: 'lift01', verified: true, source: '虚构复核' })
  assert.equal((await call('rc_check_circulation', { from: 'hall1', to: 'hall2' })).passes, true)
  await call('rc_batch_geometry', { action: 'delete_link', link: 'lift01' })
  await call('rc_batch_geometry', { action: 'set_project', wallThicknessMm: 200, review: { width: 900, height: 2000, sill: 0 } })
  assert.equal((await disk(root)).wallThicknessMm, 200)
})

test('材质、连续色温、单价与 A/B 方案互不串写', async t => {
  const root = await workspace(t)
  const { call } = await connect(t, { root })
  await call('rc_set_style_and_lighting', { action: 'set_lighting', lighting: 'night', kelvin: 2875 })
  let project = await disk(root)
  assert.deepEqual([project.lighting, project.kelvin, project.comparison], ['night', 2875, undefined])
  // 外立面：开启后写入颜色与屋顶参数并返回坡屋顶分区，关闭后移除。
  const facade = await call('rc_set_style_and_lighting', { action: 'set_facade', facade: 'on', facadeWall: '#dcc4a2', rail: 'iron', pitch: 30 })
  assert.equal(facade.facade.wall, '#dcc4a2')
  assert.ok(facade.roofs.length >= 1 && facade.roofs.every(r => r.ridge > r.eave))
  assert.deepEqual((await disk(root)).facade, { wall: '#dcc4a2', rail: 'iron', pitch: 30 })
  await call('rc_set_style_and_lighting', { action: 'set_facade', facade: 'off' })
  assert.equal((await disk(root)).facade, undefined)

  await call('rc_set_style_and_lighting', { action: 'apply_style', stylePreset: 'theme_french', scheme: 'B' })
  project = await disk(root)
  assert.deepEqual([project.kelvin, project.comparison.active, project.comparison.other.kelvin], [2875, 'A', 3500])
  assert.equal(roomOf(project.comparison.other, 'parlor').stylePreset, 'theme_french')
  assert.equal(roomOf(project, 'parlor').stylePreset, undefined)

  await call('rc_set_style_and_lighting', { action: 'switch_scheme', to: 'B' })
  project = await disk(root)
  assert.deepEqual([project.kelvin, project.comparison.active, project.comparison.other.kelvin], [3500, 'B', 2875])
  assert.equal((await call('rc_get_summary', { scheme: 'A' })).lighting.kelvin, 2875)

  const { material } = await call('rc_set_style_and_lighting', { action: 'upsert_material', name: '虚构石材', surface: 'floor', color: '#aabbcc', pattern: 'marble', unitPrice: 200, spec: '600×600' })
  await call('rc_set_style_and_lighting', { action: 'set_finishes', rooms: ['parlor'], floor: material.id })
  const row = (await call('rc_run_audit')).estimate.rows.find(r => r.id === material.id)
  assert.deepEqual([row.quantity, row.subtotal], [20.66, 4132])
  await call('rc_set_style_and_lighting', { action: 'set_price', target: 'item', id: 'cabinet01', unitPrice: 3000 })
  const cleared = await call('rc_set_style_and_lighting', { action: 'upsert_material', material: material.id, clear: ['unitPrice'] })
  assert.equal(cleared.material.unitPrice, undefined)
  await call('rc_set_style_and_lighting', { action: 'copy_scheme', to: 'A' })
  project = await disk(root)
  assert.deepEqual(project.comparison.other.rooms, project.rooms)
})

test('装修预算：查看、改价、加项、A/B 分开保存并导出 Excel', async t => {
  const root = await workspace(t), { call, fails } = await connect(t, { root })
  const first = await call('rc_budget', { action: 'show' })
  assert.ok(first.total.low < first.total.mid && first.total.mid < first.total.high)
  assert.match(first.note, /不是报价/)
  assert.equal((await disk(root)).budget, undefined)
  const { sections: [surface] } = await call('rc_budget', { action: 'show', section: 'surface' })
  assert.ok(surface.items.every(i => i.quantity > 0 && i.rates.length === 3))

  const preview = await call('rc_budget', { action: 'set_item', id: 'sofa', price: 9000, dryRun: true })
  assert.deepEqual([preview.saved, preview.item.rates], [false, [9000, 9000, 9000]])
  assert.equal((await disk(root)).budget, undefined)
  await call('rc_budget', { action: 'set_item', id: 'sofa', low: 5000, mid: 8000, high: 12000, note: '门店报价' })
  const added = await call('rc_budget', { action: 'add_item', section: 'civil', name: '虚构扩建', unit: '项', quantity: 1, price: 50000 })
  assert.equal(added.item.amounts[0], 50000)
  await call('rc_budget', { action: 'set_options', region: 1.1, scheme: 'B' })
  let project = await disk(root)
  assert.deepEqual([project.budget.lines.sofa.rates, project.budget.region, project.comparison.other.budget.region], [[5000, 8000, 12000], undefined, 1.1])

  await fails('rc_budget', { action: 'set_item', id: 'sofa', low: 5 }, /一起给出/)
  await fails('rc_budget', { action: 'set_item', id: 'sofa', low: 5, mid: 4, high: 6 }, /从低到高/)
  await fails('rc_budget', { action: 'set_item', id: 'sofa', name: '改名' }, /不能改/)
  await fails('rc_budget', { action: 'set_item', id: 'ghost', quantity: 1 }, /没有编号/)
  await fails('rc_budget', { action: 'remove_item', id: 'sofa' }, /只能删除自己添加的/)

  const { file: made } = await call('rc_budget', { action: 'export' })
  assert.match(made, /^private\/exports\/budget-A-.*\.xlsx$/)
  assert.deepEqual([...(await readFile(join(root, made))).subarray(0, 2)], [0x50, 0x4b])
  await call('rc_budget', { action: 'remove_item', id: added.item.id })
  await call('rc_budget', { action: 'set_item', id: 'sofa', clear: ['rates', 'note'] })
  project = await disk(root)
  assert.equal(project.budget, undefined)
  assert.deepEqual((await call('rc_budget', { action: 'show' })).total, first.total)
})

test('AI 核算：先取资料，再预演和一次写入', async t => {
  const root = await workspace(t), { call, fails } = await connect(t, { root })
  const { task, data } = await call('rc_budget', { action: 'review', city: '虚构市', brief: '控制总价' })
  assert.match(task, /只输出一个 JSON 对象/)
  assert.deepEqual([data.city, data.request], ['虚构市', '控制总价'])
  const [first] = data.items.filter(i => !i.fixed && i.rates[0] > 100), rates = first.rates.map(v => Math.round(v * 1.2))
  const advice = { region: { value: 1.1, reason: '测试' }, items: [{ id: first.id, rates, reason: '测试' }, { id: 'ghost', rates }], missing: [{ section: 'civil', name: '虚构加固', unit: '项', quantity: 1, rates: [1000, 2000, 3000], reason: '测试' }], notes: ['说明'] }
  const trial = await call('rc_budget', { action: 'apply', advice, dryRun: true })
  assert.deepEqual([trial.saved, trial.applied.length, trial.dropped.length], [false, 3, 1])
  assert.equal((await disk(root)).budget, undefined)
  const saved = await call('rc_budget', { action: 'apply', advice })
  assert.ok(saved.total.mid > saved.before.mid)
  const { budget } = await disk(root)
  assert.deepEqual([budget.region, budget.lines[first.id].rates, budget.extra[0].name], [1.1, rates, '虚构加固'])
  const twice = await call('rc_budget', { action: 'apply', advice: { missing: [{ ...advice.missing[0], name: '厨卫防水' }] }, dryRun: true })
  assert.deepEqual([twice.applied.length, twice.changed], [0, false])
  assert.match(twice.dropped[0], /相近/)
  await fails('rc_budget', { action: 'apply' }, /advice/)
})

test('家具增删移转、拆解优化、布局规划与定制柜加工', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const defaults = (await call('rc_get_room_detail', { room: 'parlor' })).furniture
  assert.ok(defaults.every(f => f.default))
  await fails('rc_edit_furniture', { action: 'update', item: defaults[0].id, rotationDeg: 90 }, /unpack_defaults/)
  const { items } = await call('rc_edit_furniture', { action: 'unpack_defaults', room: 'parlor' })
  assert.equal(items.length, defaults.length)
  const { item } = await call('rc_edit_furniture', { action: 'add', room: 'parlor', preset: 'lamp', position: [.4, 0, .4] })
  const updated = await call('rc_edit_furniture', { action: 'update', item: item.id, rotationDeg: 45, scale: [1.2, 1, 1.2] })
  assert.equal(updated.item.rotationDeg, 45)
  const copy = await call('rc_edit_furniture', { action: 'copy', item: item.id, position: [1, 0, 1], toRoom: 'kitchen' })
  await call('rc_edit_furniture', { action: 'delete', items: [item.id, copy.item.id] })
  const before = (await call('rc_run_audit', { room: 'parlor', includeEstimate: false })).counts.critical
  await call('rc_edit_furniture', { action: 'delete', items: [items.find(i => /盆栽/.test(i.name)).id] })
  await call('rc_edit_furniture', { action: 'optimize', room: 'parlor' })
  assert.ok((await call('rc_run_audit', { room: 'parlor', includeEstimate: false })).counts.critical < before)
  await fails('rc_edit_furniture', { action: 'plan', room: 'parlor', brief: '增加书桌' }, /replaceExisting/)
  const plan = await call('rc_edit_furniture', { action: 'plan', room: 'parlor', brief: '不要电视，增加落地灯', replaceExisting: true })
  assert.equal(plan.engine, 'local-nlp')
  assert.ok(!plan.items.some(i => /电视/.test(i.name)))
  await call('rc_edit_furniture', { action: 'restore_defaults', room: 'parlor' })

  const cabinet = await call('rc_edit_furniture', { action: 'set_cabinet', item: 'cabinet01', cabinet: { shelves: 3 } })
  assert.equal(cabinet.cabinet.shelves, 3)
  await fails('rc_edit_furniture', { action: 'set_cabinet', item: 'cabinet01', cabinet: { shelves: 40, board: 60 } }, /板厚|层数/)
  const pattern = { kind: 'system', part: '侧板1', face: 'A', x: 37, y: 64, count: 4, axis: 'y', d: 5, depth: 10 }
  await fails('rc_edit_furniture', { action: 'add_holes', item: 'cabinet01', pattern }, /厂家型号/)
  await call('rc_edit_furniture', { action: 'set_shop', item: 'cabinet01', shop: { source: '虚构五金图 v1', edge: 1, edges: [{ part: '侧板1', mask: '1000' }] } })
  const shop = await call('rc_edit_furniture', { action: 'add_holes', item: 'cabinet01', pattern })
  assert.deepEqual([shop.added, shop.holes], [4, 4])
  await fails('rc_edit_furniture', { action: 'add_holes', item: 'cabinet01', pattern: { ...pattern, x: 0 } }, /孔位超出/)
  await fails('rc_edit_furniture', { action: 'add_holes', item: 'cabinet01', pattern: { ...pattern, kind: 'hinge' } }, /pitch/)
  const resized = await call('rc_edit_furniture', { action: 'update', item: 'cabinet01', size: [1.5, 2.2, .6] })
  assert.match(resized.hint, /clear_shop/)
  await call('rc_edit_furniture', { action: 'clear_shop', item: 'cabinet01' })
  await call('rc_edit_furniture', { action: 'remove_cabinet', item: 'cabinet01' })
  assert.equal((await disk(root)).items.find(i => i.id === 'cabinet01').cabinet, undefined)
})

test('机电生成、线路复核保护与暖通排水', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const generated = await call('rc_plan_mep', { action: 'generate', brief: '起居室增加电动窗帘插座' })
  assert.equal(generated.engine, 'local-nlp')
  assert.ok(generated.generated > 0)
  assert.ok((await disk(root)).routes.every(r => r.status === 'proposed'))
  const points = [[1, .3, 1], [2, .3, 1]]
  const { route, insideRooms } = await call('rc_plan_mep', { action: 'upsert_route', kind: 'power', room: 'parlor', name: '测试插座', detail: '虚构', points })
  assert.equal(insideRooms, true)
  await call('rc_plan_mep', { action: 'set_status', routes: [route.id], status: 'verified' })
  await fails('rc_plan_mep', { action: 'generate' }, /replaceVerified/)
  await fails('rc_batch_geometry', { action: 'calibrate', roomTargets: [{ room: 'parlor', width: 5 }], recomputeMep: true }, /已核实/)
  assert.ok((await call('rc_plan_mep', { action: 'schedule' })).rows.some(r => r.id === route.id))
  await call('rc_plan_mep', { action: 'delete_routes', routes: [route.id] })
  const services = await call('rc_plan_mep', { action: 'set_services', room: 'kitchen', air: { drop: 400 } })
  assert.equal(services.report.some(r => r.name === '风管'), false)
  await call('rc_plan_mep', { action: 'set_services', room: 'kitchen', clear: ['drain'] })
  assert.deepEqual(Object.keys(roomOf(await disk(root), 'kitchen').services), ['air'])
})

test('体检分级与同层通行', async t => {
  const root = await workspace(t)
  const { call } = await connect(t, { root })
  const audit = await call('rc_run_audit', { infoLimit: 2 })
  assert.ok(audit.critical.some(i => /吊顶/.test(i.text)))
  assert.equal(audit.info.length, 2)
  assert.equal(audit.infoOmitted, audit.counts.info - 2)
  assert.equal(audit.estimate.rows.find(r => r.id === 'arc').unitPrice, 500)
  const route = await call('rc_check_circulation', { from: 'parlor', to: 'kitchen', fromPoint: [1.4, 2.1], toPoint: [6.2, 1.8], width: 500 })
  assert.equal(route.mode, 'same_floor')
  assert.ok(route.narrowestMm >= 500 && route.passes)
  assert.ok(route.path.length >= 2)
  const different = await call('rc_check_circulation', { from: 'parlor', to: 'library' })
  assert.deepEqual([different.mode, different.passes], ['accessible', false])
  // 同层不同标高：经台阶步行，结果标明不是无障碍；摘要与房间详情反映外立面、门扇样式和拱顶。
  await call('rc_edit_room', { action: 'update', room: 'kitchen', elevation: -0.45 })
  const steps = await call('rc_check_circulation', { from: 'parlor', to: 'kitchen' })
  assert.deepEqual([steps.mode, steps.accessible], ['steps', false])
  assert.ok(steps.passes ? steps.via.length >= 0 : /台阶/.test(steps.reason))
  assert.equal((await call('rc_get_summary', {})).facade.enabled, false)
  await call('rc_set_style_and_lighting', { action: 'set_facade', facade: 'on' })
  assert.ok(Array.isArray((await call('rc_get_summary', {})).facade.roofs))
  await call('rc_edit_opening', { action: 'update', room: 'parlor', opening: 'entry', leaf: 'iron', top: 'arch' })
  const entry = (await call('rc_get_room_detail', { room: 'parlor' })).walls.flatMap(w => w.openings).find(o => o.id === 'entry')
  assert.deepEqual([entry.leaf, entry.top], ['iron', 'arch'])
  // Newly introduced clashes come back with the edit itself.
  const risky = await call('rc_edit_furniture', { action: 'add', room: 'kitchen', name: '测试箱', size: [1, 1, 1], position: [1, 0, 3.5], dryRun: true })
  assert.ok(risky.newRisks.some(x => /测试箱.*重叠|重叠/.test(x)))
})

test('CAD 导出为带唯一文件名的 DXF、SVG 与 CSV', async t => {
  const root = await workspace(t)
  const { call } = await connect(t, { root })
  for (const [format, pattern] of [['dxf', /AC1021[\s\S]*EOF/], ['svg', /^<svg/], ['csv', /工程量/]]) {
    const [a, b] = [await call('rc_export_cad', { format }), await call('rc_export_cad', { format })]
    assert.notEqual(a.file, b.file)
    assert.match(a.file, /^private\/exports\//)
    assert.match(await readFile(join(root, a.file), 'utf8'), pattern)
  }
  const inline = await call('rc_export_cad', { format: 'svg', sheet: 'elevation', room: 'parlor', page: 0, inline: true })
  assert.match(inline.content, /^<svg/)
})

test('渲染调度查询、机位与跨进程任务状态', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  const { cameras } = await call('rc_blender_and_render', { action: 'add_cameras', room: 'parlor' })
  assert.equal(cameras.length, 3)
  await mkdir(join(root, 'private', 'renders'))
  const entry = (id, pid) => ({ id, pid, backend: 'mock', status: 'running', progress: 10, createdAt: new Date().toISOString() })
  await writeFile(join(root, 'private', 'renders', 'jobs.json'), JSON.stringify([entry('alive', process.ppid), entry('dead', 2 ** 30)]))
  const { jobs } = await call('rc_blender_and_render', { action: 'jobs' })
  assert.deepEqual(jobs.map(j => [j.id, j.status, j.pid]), [['alive', 'running', undefined], ['dead', 'failed', undefined]])
  await fails('rc_blender_and_render', { action: 'cancel', job: 'alive' }, /另一进程/)
  // A second manager must keep entries written by the first one.
  const manager = createRenderManager({ root, backends: [] })
  await manager.recordExternalJob({ id: 'mine', status: 'completed' })
  assert.deepEqual((await call('rc_blender_and_render', { action: 'jobs' })).jobs.map(j => j.id), ['mine', 'alive', 'dead'])
  const status = await call('rc_blender_and_render', { action: 'status' })
  assert.deepEqual(status.backends.map(b => b.id), ['local-metal', 'modal', 'runpod', 'colab-cli', 'colab-drive'])
  assert.equal('binary' in status.blender, false)
})

test('方案库、撤销恢复，以及损坏项目的回滚', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  await call('rc_manage_snapshots', { action: 'save_as', title: '原始方案', slug: 'origin' })
  await fails('rc_manage_snapshots', { action: 'save_as', title: '原始方案', slug: 'origin' }, /已存在/)
  await call('rc_edit_room', { action: 'update', room: 'parlor', name: '改名一' })
  await call('rc_edit_room', { action: 'update', room: 'parlor', name: '改名二' })
  await call('rc_manage_snapshots', { action: 'undo' })
  assert.equal(roomOf(await disk(root), 'parlor').name, '改名一')
  await call('rc_manage_snapshots', { action: 'undo' })
  assert.equal(roomOf(await disk(root), 'parlor').name, '改名二')
  const { projects, backups, sessionBackup } = await call('rc_manage_snapshots', { action: 'list' })
  assert.deepEqual(projects.map(p => p.slug), ['origin'])
  assert.ok(backups.some(b => b.file === sessionBackup))

  await writeFile(file(root), '{ broken')
  await fails('rc_get_summary', {}, /JSON/)
  await call('rc_manage_snapshots', { action: 'restore', file: sessionBackup })
  assert.equal(roomOf(await disk(root), 'parlor').name, '起居室')
  await call('rc_manage_snapshots', { action: 'load', slug: 'origin' })
  assert.equal((await disk(root)).title, '原始方案')
  await call('rc_manage_snapshots', { action: 'delete', slug: 'origin', confirm: true })
  assert.deepEqual((await call('rc_manage_snapshots', { action: 'list' })).projects, [])
})

test('MCP 写入经 SSE 通知查看器，过期页面的保存返回 409 且不覆盖', async t => {
  const root = await workspace(t)
  const { call } = await connect(t, { root })
  const viewer = await createViewer({ root })
  viewer.listen(0, '127.0.0.1')
  await once(viewer, 'listening')
  t.after(() => { viewer.closeAllConnections(); viewer.close() })
  const { port } = viewer.address()
  const origin = 'http://127.0.0.1:' + port

  const denied = await new Promise((resolve, reject) => request({ host: '127.0.0.1', port, path: '/api/events', headers: { Origin: 'https://example.com' } }, r => { r.resume(); resolve(r.statusCode) }).on('error', reject).end())
  assert.equal(denied, 403)

  const loaded = await fetch(origin + '/api/project')
  const revision = loaded.headers.get('x-room-revision')
  const { project } = await loaded.json()
  const controller = new AbortController()
  const stream = await fetch(origin + '/api/events', { signal: controller.signal })
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  async function nextEvent(name) {
    const deadline = setTimeout(() => controller.abort(), 5000)
    try {
      for (;;) {
        const hit = new RegExp('event: ' + name + '\\ndata: (.*)\\n\\n').exec(buffer)
        if (hit) { buffer = buffer.slice(hit.index + hit[0].length); return JSON.parse(hit[1]) }
        buffer += (await reader.read()).value
      }
    } finally { clearTimeout(deadline) }
  }
  assert.equal((await nextEvent('project')).revision, revision)

  const written = await call('rc_set_style_and_lighting', { action: 'set_lighting', kelvin: 4200 })
  assert.equal((await nextEvent('project')).revision, written.revision)
  const put = (body, match) => fetch(origin + '/api/project', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': match }, body: JSON.stringify(body) })
  const stale = await put(project, revision)
  assert.equal(stale.status, 409)
  assert.equal(stale.headers.get('x-room-revision'), written.revision)
  assert.equal((await disk(root)).kelvin, 4200)
  const fresh = await put({ ...project, version: 2, kelvin: 3000 }, written.revision)
  assert.equal(fresh.status, 200)
  assert.equal((await nextEvent('project')).revision, fresh.headers.get('x-room-revision'))

  // Handlers that read the server-side copy must see external writes without a page reload.
  await call('rc_edit_room', { action: 'update', room: 'parlor', name: '外部改名' })
  assert.match(await (await fetch(origin + '/api/cad/export?format=csv')).text(), /外部改名/)
  await nextEvent('project')
  await writeFile(file(root), '{ broken')
  assert.match((await nextEvent('invalid')).error, /JSON/)
  await reader.cancel()

  const sample = await createViewer({ root, example: true })
  sample.listen(0, '127.0.0.1')
  await once(sample, 'listening')
  t.after(() => { sample.closeAllConnections(); sample.close() })
  assert.equal((await fetch('http://127.0.0.1:' + sample.address().port + '/api/events')).status, 204)
})

test('交互设备 MCP 逐件操作、场景例外、批次原子性及 A/B 隔离',async t=>{
  const root=await workspace(t)
  const {client,call,fails}=await connect(t,{root})
  for(const id of ['tv1','tv2','oven1']) await call('rc_edit_furniture',{action:'add',room:'kitchen',id,preset:id==='oven1'?'device_oven':'device_tv'})
  const before=await readFile(file(root),'utf8')
  await call('rc_control_devices',{commands:[{item:'tv1',power:true}],dryRun:true})
  await fails('rc_control_devices',{commands:[{item:'tv1',power:true},{item:'oven1',power:true,open:true}]},/关门/)
  await fails('rc_control_devices',{commands:[{item:'tv1',power:true},{item:'tv1',power:false}]},/重复/)
  assert.equal(await readFile(file(root),'utf8'),before)
  await call('rc_configure_device',{action:'configure',item:'tv2',scenes:[{scene:'观影',power:false}],sound:'silent'})
  await call('rc_set_experience',{action:'scene',scene:'观影'})
  const info=async(item,scheme='A')=>call('rc_get_interactions',{item,scheme})
  assert.equal((await info('tv1')).state.power,true)
  assert.equal((await info('tv2')).state.power,false)
  await call('rc_control_devices',{scheme:'B',commands:[{item:'tv1',power:false},{item:'oven1',level:30},{item:'cabinet01',open:true}]})
  assert.equal((await info('tv1')).state.power,true)
  assert.equal((await info('tv1','B')).state.power,false)
  assert.equal((await info('cabinet01','B')).cabinetState.open,true)
  // 烟灶联动：点火带起同房间烟机；同批显式指定的烟机状态优先。
  for(const [id,preset] of [['hob1','device_hob'],['hood1','device_hood']]) await call('rc_edit_furniture',{action:'add',room:'kitchen',id,preset})
  const fired=await call('rc_control_devices',{commands:[{item:'hob1',power:true,level:60}]})
  assert.deepEqual(fired.linked.map(v=>v.id),['hood1'])
  assert.equal((await info('hood1')).state.power,true)
  await call('rc_control_devices',{commands:[{item:'hob1',power:false},{item:'hood1',power:false}]})
  const quiet=await call('rc_control_devices',{commands:[{item:'hob1',power:true},{item:'hood1',power:false}]})
  assert.equal(quiet.linked,undefined)
  assert.equal((await info('hood1')).state.power,false)
  await call('rc_set_experience',{action:'room',room:'parlor',k:2700,window:true,curtain:false})
  await call('rc_set_experience',{action:'door',room:'parlor',opening:'entry',open:true,sliding:true})
  await call('rc_set_experience',{action:'options',night:true,show:false,autoTour:true})
  const data=JSON.parse((await client.readResource({uri:'villa-canvas://interactions'})).contents[0].text)
  assert.equal(data.experience.autoTour,true)
  assert.equal(data.rooms[0].environment.k,2700)
  assert.equal(data.rooms[0].doors[0].sliding,true)
  assert.ok(data.templates.length>=16)
  await call('rc_configure_device',{action:'reset',item:'tv2'})
  assert.equal((await info('tv2')).matched,'auto')
})

test('交互 MCP 检查模型节点与只读边界',async t=>{
  const root=await workspace(t)
  await mkdir(join(root,'private/assets'))
  await writeFile(join(root,'private/assets/unit.gltf'),JSON.stringify({asset:{version:'2.0'},nodes:[{name:'lid'},{name:'button'}],scenes:[{nodes:[0,1]}]}))
  const {call,fails}=await connect(t,{root})
  await call('rc_edit_furniture',{action:'add',room:'kitchen',preset:'device_fridge',asset:'unit.gltf',id:'unit'})
  const info=await call('rc_get_interactions',{item:'unit'})
  assert.equal(info.nodeCount,2)
  const result=await call('rc_configure_device',{action:'auto_bind',item:'unit'})
  assert.equal(result.device.config.bindings.length,2)
  await fails('rc_configure_device',{action:'configure',item:'unit',bindings:[{node:99,action:'slide',trigger:'open',axis:'x',amount:.46}]},/节点/)
  await fails('rc_configure_device',{action:'configure',item:'unit',bindings:[{node:0,action:'slide',trigger:'open',axis:'x',amount:12}]},/距离/)
  const ro=await connect(t,{root,example:'tour'})
  const trial=await ro.call('rc_control_devices',{commands:[{item:'cabinet01',open:true}]})
  assert.equal(trial.saved,false)
  assert.equal(trial.readOnly,true)
})

test('原始结构基准、机位、环境光、复核资料、导入素材与需同意的云端动作', async t => {
  const root = await workspace(t)
  const { call, fails } = await connect(t, { root })
  // 原始结构基准：锁定后覆盖须明确同意。
  assert.equal((await call('rc_manage_snapshots', { action: 'baseline_status' })).exists, false)
  assert.equal((await call('rc_manage_snapshots', { action: 'lock_baseline' })).saved, true)
  assert.equal((await call('rc_manage_snapshots', { action: 'baseline_status' })).exists, true)
  await fails('rc_manage_snapshots', { action: 'lock_baseline' }, /replaceBaseline/)
  assert.equal((await call('rc_manage_snapshots', { action: 'lock_baseline', replaceBaseline: true })).replaced, true)
  // 机位：新建、改名、列出、删除。
  const cam = (await call('rc_blender_and_render', { action: 'add_camera', position: [1, 1.6, 1], target: [3, 1.2, 3], name: '客厅对角', room: 'parlor', fov: 55 })).camera
  await call('rc_blender_and_render', { action: 'update_camera', camera: cam.id, name: '客厅对角 二' })
  assert.ok((await call('rc_blender_and_render', { action: 'list_cameras' })).cameras.some(c => c.id === cam.id && c.name === '客厅对角 二'))
  // 默认进房视角每间只有一个。
  await call('rc_blender_and_render', { action: 'update_camera', camera: cam.id, entry: true })
  const next = (await call('rc_blender_and_render', { action: 'add_camera', position: [1, 1.6, 1], target: [2, 1.2, 3], room: 'parlor', entry: true })).camera
  assert.deepEqual((await disk(root)).cameras.filter(c => c.entry).map(c => c.id), [next.id])
  await call('rc_blender_and_render', { action: 'delete_camera', camera: next.id })
  // 单间吊顶：指定不做边吊的墙。
  await call('rc_set_style_and_lighting', { action: 'set_ceiling', ceiling: 'floating', rooms: ['parlor'], bareWalls: [1], slot: .6 })
  assert.deepEqual((await disk(root)).rooms.find(r => r.id === 'parlor').ceiling.bare, [1])
  await fails('rc_set_style_and_lighting', { action: 'set_ceiling', ceiling: 'floating', bareWalls: [1] }, /只指定一个房间/)
  await call('rc_blender_and_render', { action: 'delete_camera', camera: cam.id })
  assert.ok(!(await disk(root)).cameras?.some(c => c.id === cam.id))
  // 环境光强度与清除。
  assert.equal((await call('rc_blender_and_render', { action: 'set_environment', hdriStrength: 1.5 })).render.hdriStrength, 1.5)
  assert.equal((await call('rc_blender_and_render', { action: 'set_environment', hdri: 'none' })).render.hdri, null)
  // 复核资料按项合并并返回结论。
  const building = await call('rc_batch_geometry', { action: 'set_building', building: { frame: 'no', expand: 'no', height: 12, source: '原设计图' } })
  assert.equal(building.building.frame, 'no')
  assert.ok(building.report.length > 0)
  await fails('rc_batch_geometry', { action: 'set_building', building: { frame: 'maybe' } }, /Invalid/)
  // 导入本机素材。
  const src = join(root, 'Floor Plan.png')
  await writeFile(src, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  assert.equal((await call('rc_edit_furniture', { action: 'import_asset', sourcePath: src })).file, 'floor-plan.png')
  await fails('rc_edit_furniture', { action: 'import_asset', sourcePath: 'relative.png' }, /绝对路径/)
  await fails('rc_edit_furniture', { action: 'import_asset', sourcePath: join(root, 'x.exe') }, /仅支持/)
  // 云端与外网动作缺少同意参数时直接拒绝，不联网。
  await fails('rc_blender_and_render', { action: 'enhance', sourceFile: 'a.png', confirmCloud: false }, /confirmCloud/)
  await fails('rc_blender_and_render', { action: 'enhance', sourceFile: 'a.png', confirmCloud: true, referenceAssets: ['a.png', 'b.png', 'c.png', 'd.png'] }, /Too big|最多|3/)
  await fails('rc_floorplan', { action: 'analyze', file: 'floor-plan.png', allowCloudAI: false }, /allowCloudAI/)
  await fails('rc_asset_library', { action: 'download', source: 'polyhaven', assetId: 'brick_wall', confirmDownload: false }, /confirmDownload/)
  // DXF 在本机读成房间：先预演，换掉整个户型要写明。
  const dxf = join(root, 'plan.dxf'), pairs = (...rows) => rows.flat().join('\n')
  await writeFile(dxf, pairs(['0', 'SECTION', '2', 'ENTITIES', '0', 'LWPOLYLINE', '8', 'A', '70', '1'], ...[[0, 0], [5000, 0], [5000, 4000], [0, 4000]].map(([x, y]) => ['10', x, '20', y]), ['0', 'TEXT', '8', 'T', '10', '2500', '20', '2000', '40', '200', '1', '主卧', '0', 'ENDSEC', '0', 'EOF']))
  const plan = (await call('rc_edit_furniture', { action: 'import_asset', sourcePath: dxf })).file
  await fails('rc_floorplan', { action: 'import_dxf', file: plan }, /replaceExisting=true/)
  const seen = await call('rc_floorplan', { action: 'import_dxf', file: plan, replaceExisting: true, dryRun: true })
  assert.equal(seen.unit, 'mm'); assert.deepEqual(seen.rooms.map(r => [r.name, r.kind, r.area]), [['主卧', 'sleep', 20]])
  assert.ok(!(await readFile(file(root), 'utf8')).includes('dxf_1'))
  await call('rc_floorplan', { action: 'import_dxf', file: plan, replaceExisting: true })
  assert.deepEqual(JSON.parse(await readFile(file(root), 'utf8')).rooms.map(r => r.id), ['dxf_1'])
  // 双线墙图纸连门窗一起读，多张图可以选，再放一份到二层。
  const flat = join(root, 'flat.dxf')
  await writeFile(flat, drawings.several())
  const several = (await call('rc_edit_furniture', { action: 'import_asset', sourcePath: flat })).file
  const read = await call('rc_floorplan', { action: 'import_dxf', file: several, replaceExisting: true })
  assert.equal(read.rooms.length, 7); assert.equal(read.wallThicknessMm, 120)
  assert.deepEqual(read.plans.map(p => p.chosen), [false, true, false])
  assert.ok(read.review.some(v => v.code === 'archway'))
  assert.equal(read.rooms.flatMap(r => r.openings).length, 10)
  assert.equal((await call('rc_floorplan', { action: 'import_dxf', file: several, plan: 1, level: 2 })).rooms.length, 7)
  await fails('rc_floorplan', { action: 'import_dxf', file: several, plan: 9, dryRun: true }, /只有 3 张/)
  await fails('rc_floorplan', { action: 'import_dxf', file: several, layers: ['TEXT'], dryRun: true }, /没有围出房间/)
  await fails('rc_edit_furniture', { action: 'import_asset', sourcePath: join(root, 'x.dwg') }, /DWG/)
  // 识图结果核验在本地完成。
  const audit = await call('rc_floorplan', { action: 'audit', data: { rooms: [{ id: 'a', name: '客厅', x: 0, z: 0, width: 4, depth: 3, height: 30 }] } })
  assert.ok(audit.ok && audit.warnings.some(w => w.code === 'abnormal_height'))
})

test('漫游画质与烘焙预演不依赖本机 Blender，沙盒禁止真实烘焙', async t=>{
  const root=await workspace(t)
  const {call,fails}=await connect(t,{root})
  const tool='rc_blender_and_render'
  const before=await disk(root)
  const preview=await call(tool,{action:'bake_walk',room:'parlor',dryRun:true})
  assert.deepEqual(preview.rooms,['parlor'])
  assert.equal(preview.baked,false)
  assert.deepEqual(await disk(root),before)
  await fails(tool,{action:'bake_walk',samples:129,dryRun:true},/128/)
  await call(tool,{action:'set_walk_quality',quality:'balanced'})
  const state=await call(tool,{action:'walk_status'})
  assert.equal(state.quality,'balanced')
  assert.ok(state.rooms.every(r=>r.state==='missing'))
  const sandbox=await connect(t,{root,example:true})
  await sandbox.fails(tool,{action:'bake_walk'},/只读/)
  await assert.rejects(access(join(root,'private','assets')))
})

test('漫游贴图只接受受管文件，房间几何改动标记烘焙过期', async t=>{
  const {walkSignature}=await import('../src/geometry.js')
  const {validateProject,collectProjectAssets}=await import('../src/validate.js')
  const root=await workspace(t)
  const p=await disk(root),r=p.rooms[0]
  const m=p.materials[0]
  m.normalMap='norm.jpg'
  m.roughnessMap='rough.png'
  const row={room:r.id,signature:walkSignature(p,r),light:'bounce.png',probe:'probe.hdr'}
  p.render={...p.render,walkMaps:[row]}
  validateProject(p)
  const files=collectProjectAssets(p)
  for(const f of ['norm.jpg','rough.png','bounce.png','probe.hdr']) assert.ok(files.has(f))
  r.experience={down:50}
  assert.equal(walkSignature(p,r),row.signature)
  r.height+=.1
  assert.notEqual(walkSignature(p,r),row.signature)
  delete r.experience
  const invalid=structuredClone(p)
  invalid.render.walkMaps[0].probe='../outside.hdr'
  assert.throws(()=>validateProject(invalid),/probe/)
  m.normalMap='../outside.png'
  assert.throws(()=>validateProject(p),/normalMap/)
})

// 有 Python 环境时会真的开始烘焙，测试里去掉。
delete process.env.PHOTO_PYTHON
test('照片级做法可由工具和资源读取，缺环境时说明原因且不启动', async t => {
  const root = await workspace(t)
  const { client, call, fails } = await connect(t, { root })
  const { guide } = await call('rc_blender_and_render', { action: 'photo_guide' })
  for (const part of ['## 流程', '## 踩过的坑', '## 验收', '## 新户型']) assert.ok(guide.includes(part), part)
  const { contents } = await client.readResource({ uri: 'villa-canvas://docs/photoreal' })
  assert.equal(contents[0].text, guide)
  assert.match(client.getInstructions(), /photo_guide/)
  assert.equal((await call('rc_blender_and_render', { action: 'photo_status' })).ready, false)
  assert.deepEqual((await call('rc_blender_and_render', { action: 'photo_update', dryRun: true })).zones, ['f1', 'f2'])
  await fails('rc_blender_and_render', { action: 'photo_update' }, /缺少照片级所需的 Python/)
  await fails('rc_blender_and_render', { action: 'photo_stop' }, /没有正在进行/)
})
