import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { createViewer, loadProject, savePrivateProject } from '../server.mjs'
import { PNG, startServer, tempDir } from './support.mjs'

/** 单间小屋，引用一张贴图和一张图纸；spare.png 在素材目录里但没有被引用。 */
function cabin(owner) {
  return {
    version: 1,
    title: `${owner} 的小屋`,
    rooms: [{
      id: 'cabin', name: '木屋', kind: 'empty', x: 1, z: -2, width: 5, depth: 3.5, height: 2.6,
      finishes: { floor: 'plank', wall: 'lime', wood: 'cedar' }, drawing: `${owner}.png`
    }],
    materials: [
      { id: 'plank', name: '旧木板', surface: 'floor', color: '#a58763', texture: 'plank.png' },
      { id: 'lime', name: '石灰', surface: 'wall', color: '#f4f2ec' },
      { id: 'cedar', name: '雪松', surface: 'wood', color: '#8d5b3c' }
    ],
    routes: []
  }
}

async function install(root, owner) {
  const project = cabin(owner), assets = path.join(root, owner, 'assets')
  await fs.mkdir(assets, { recursive: true })
  for (const file of ['plank.png', `${owner}.png`, 'spare.png']) await fs.writeFile(path.join(assets, file), PNG)
  await fs.writeFile(path.join(root, owner, 'project.json'), JSON.stringify(project))
  return project
}

async function bothInstalled(t) {
  const root = await tempDir(t)
  return { root, example: await install(root, 'example'), personal: await install(root, 'private') }
}

describe('选择项目', () => {
  test('有个人项目就用个人项目，否则用示例，也可以指定示例', async t => {
    const root = await tempDir(t)
    const example = await install(root, 'example')
    await fs.mkdir(path.join(root, 'private'))
    const fallback = await loadProject({ root })
    assert.deepEqual([fallback.source, fallback.project], ['example', example])

    const personal = await install(root, 'private')
    const own = await loadProject({ root })
    assert.deepEqual([own.source, own.project], ['private', personal])
    const forced = await loadProject({ root, example: true })
    assert.deepEqual([forced.source, forced.project], ['example', example])
  })

  test('个人项目损坏时报错，不悄悄换成示例', async t => {
    const { root, personal } = await bothInstalled(t)
    const file = path.join(root, 'private', 'project.json')
    const damaged = { '不是 JSON': '{"version": 1,', '没有房间': JSON.stringify({ ...personal, rooms: [] }) }
    for (const [reason, content] of Object.entries(damaged)) {
      await fs.writeFile(file, content)
      await assert.rejects(loadProject({ root }), undefined, reason)
    }
    assert.equal((await loadProject({ root, example: true })).source, 'example')
  })

  test('引用的素材丢失时不启动，即使示例里有同名文件', async t => {
    for (const lost of ['plank.png', 'private.png']) {
      const { root } = await bothInstalled(t)
      await fs.writeFile(path.join(root, 'example', 'assets', lost), PNG)
      await fs.unlink(path.join(root, 'private', 'assets', lost))
      await assert.rejects(loadProject({ root }), undefined, lost)
      await assert.rejects(createViewer({ root }), undefined, lost)
    }
  })

  test('个人目录里任何一级是符号链接都拒绝', async t => {
    for (const linked of ['.', 'assets', 'project.json', 'assets/plank.png']) {
      const { root } = await bothInstalled(t)
      const original = path.join(root, 'private', linked), moved = path.join(root, 'elsewhere')
      await fs.rename(original, moved)
      const isFolder = (await fs.stat(moved)).isDirectory()
      try {
        await fs.symlink(moved, original, isFolder ? 'dir' : 'file')
      } catch (error) {
        if (error.code !== 'EPERM') throw error
        return t.skip('系统不允许创建符号链接')
      }
      await assert.rejects(loadProject({ root }), undefined, linked)
    }
  })
})

describe('读取接口', () => {
  test('只提供当前项目和它引用过的素材', async t => {
    const { root, example, personal } = await bothInstalled(t)
    for (const [source, project, stranger] of [['private', personal, 'example.png'], ['example', example, 'private.png']]) {
      const { send } = await startServer(t, { root, example: source === 'example' })
      const reply = await send('GET', '/api/project')
      assert.deepEqual([reply.status, reply.json()], [200, { source, project }])
      for (const file of ['plank.png', `${source}.png`]) {
        const asset = await send('GET', `/assets/${file}`)
        assert.equal(asset.status, 200)
        assert.ok(asset.bytes.equals(PNG))
      }
      for (const hidden of ['/assets/spare.png', `/assets/${stranger}`, '/private/project.json', '/example/project.json',
        '/private/assets/plank.png', '/assets/../project.json', '/package.json', '/server.mjs']) {
        assert.equal((await send('GET', hidden)).status, 404, hidden)
      }
    }
  })

  test('内容安全策略允许模型内嵌贴图使用的 blob 地址', async t => {
    const { root } = await bothInstalled(t)
    const { send } = await startServer(t, { root })
    const policy = (await send('GET', '/')).headers['content-security-policy'].split(/;\s*/)
    assert.ok(policy.includes("connect-src 'self' blob:"))
  })

  test('只回应本机地址加当前端口，跨站请求一律拒绝', async t => {
    const { root } = await bothInstalled(t)
    const { port, send } = await startServer(t, { root })
    const here = `127.0.0.1:${port}`
    const cases = [
      [true, {}],
      [true, { Origin: `http://${here}` }],
      [false, { Host: '127.0.0.1' }],
      [false, { Host: `127.0.0.1:${port - 1}` }],
      [false, { Host: `localhost:${port}` }],
      [false, { Host: `villa.example:${port}` }],
      [false, { Origin: 'null' }],
      [false, { Origin: `https://${here}` }],
      [false, { Origin: `http://localhost:${port}` }]
    ]
    for (const target of ['/api/project', '/assets/plank.png']) {
      for (const [welcome, headers] of cases) {
        const { status, headers: answered } = await send('GET', target, { headers })
        const label = `${target} ${JSON.stringify(headers)}`
        if (welcome) assert.equal(status, 200, label)
        else assert.equal(Math.floor(status / 100), 4, label)
        assert.ok(!('access-control-allow-origin' in answered), label)
      }
    }
  })
})

describe('保存', () => {
  const chair = asset => ({ id: 'seat', name: '扶手椅', room: 'cabin', asset, position: [1, 0, 1] })

  test('写入前先备份旧版，引用的模型必须存在', async t => {
    const { root, personal } = await bothInstalled(t)
    await fs.writeFile(path.join(root, 'private', 'assets', 'chair.glb'), 'glTF')
    const next = { ...personal, version: 2, title: '加了椅子', items: [chair('chair.glb')] }
    const saved = await savePrivateProject(next, { root })
    assert.equal(saved.source, 'private')
    assert.ok(saved.assets.has('chair.glb'))
    assert.deepEqual((await loadProject({ root })).project, next)

    const backups = path.join(root, 'private', '.backups')
    const [backup, ...more] = await fs.readdir(backups)
    assert.equal(more.length, 0)
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(backups, backup), 'utf8')), personal)

    await assert.rejects(savePrivateProject({ ...next, items: [chair('ghost.glb')] }, { root }))
    assert.equal((await loadProject({ root })).project.title, '加了椅子')
  })

  test('重复保存和失败重试不改动毫米尺寸、斜墙和已有线路', async t => {
    const { root, personal } = await bothInstalled(t)
    const { x, z, width, depth, ...room } = personal.rooms[0]
    const measured = {
      ...personal, version: 2,
      rooms: [{ ...room, contour: [[0, 0], [5.203, 0.085], [5.203, 3.417], [0, 3.417]] }],
      routes: [{ id: 'kept', kind: 'power', name: '原有回路', room: 'cabin', detail: '已有记录', points: [[0.5, 0.3, 0.5], [4.5, 0.3, 0.5]] }]
    }
    await savePrivateProject(measured, { root })
    await savePrivateProject(measured, { root })
    const outside = structuredClone(measured)
    outside.routes[0].points[1] = [40, 0.3, 0.5]
    await assert.rejects(savePrivateProject(outside, { root }), /routes/)
    assert.deepEqual((await loadProject({ root })).project, measured)
  })

  test('网页保存立即生效，不合格的内容和示例模式都拒绝', async t => {
    const { root, example, personal } = await bothInstalled(t)
    const put = (send, project) => send('PUT', '/api/project', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) })
    const { send } = await startServer(t, { root })
    assert.equal((await put(send, { ...personal, title: '改过名字' })).status, 200)
    assert.equal((await send('GET', '/api/project')).json().project.title, '改过名字')
    assert.equal((await put(send, { ...personal, version: 7 })).status, 400)
    assert.equal((await send('GET', '/api/project')).json().project.title, '改过名字')

    const demo = await startServer(t, { root, example: true })
    assert.equal((await put(demo.send, { ...example, title: '不该写入' })).status, 405)
    assert.deepEqual((await loadProject({ root, example: true })).project, example)
  })
})

describe('上传与本机工具', () => {
  const upload = (send, name, body) => send('POST', '/api/assets', { headers: { 'X-Asset-Name': name, 'Content-Type': 'application/octet-stream' }, body })

  test('平面图可上传，DXF 会解析出房间，不安全的文件名和示例模式拒绝', async t => {
    const { root } = await bothInstalled(t)
    const { send } = await startServer(t, { root })
    const image = await upload(send, 'ground-floor.png', PNG)
    assert.deepEqual([image.status, image.json().file], [200, 'ground-floor.png'])
    assert.ok((await send('GET', '/assets/ground-floor.png')).bytes.equals(PNG))

    // 一个 5 m × 2.4 m 的闭合轮廓，坐标单位为毫米。
    const corners = [[0, 0], [5000, 0], [5000, 2400], [0, 2400]].flatMap(([x, y]) => [10, x, 20, y])
    const pairs = [0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 8, 'ROOM', 70, 1, ...corners, 0, 'ENDSEC', 0, 'EOF']
    const drawing = await upload(send, 'rooms.dxf', pairs.join('\n'))
    assert.equal(drawing.status, 200)
    assert.deepEqual(drawing.json().dxf.rooms.map(r => r.area), [12])

    assert.equal((await upload(send, '../outside.png', PNG)).status, 400)
    const demo = await startServer(t, { root, example: true })
    assert.equal((await upload(demo.send, 'ground-floor.png', PNG)).status, 405)
  })

  test('示例模式能查询 Blender 状态，但不能调用', async t => {
    const { root } = await bothInstalled(t)
    const { send } = await startServer(t, { root, example: true })
    const status = await send('GET', '/api/blender/status')
    assert.equal(status.status, 200)
    const { available, hasBlend } = status.json()
    assert.deepEqual([typeof available, hasBlend], ['boolean', false])
    for (const action of ['build', 'export-glb', 'open']) {
      const reply = await send('POST', `/api/blender/${action}`, { headers: { 'Content-Type': 'application/json' }, body: '{}' })
      assert.equal(reply.status, 405, action)
    }
  })
})
