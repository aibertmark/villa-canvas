import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describeIssues, fileChecks, qaKinds } from '../src/render/asset-qa.js'
import { createRenderManager, normalizeRegion } from '../src/render/manager.js'

test('normalizeRegion accepts fractions and rejects bad boxes', () => {
  assert.equal(normalizeRegion(null), null)
  assert.equal(normalizeRegion([0, 0, 1, 1]), null)
  assert.deepEqual(normalizeRegion([0.25, 0.1, 0.75, 0.6]), [0.25, 0.1, 0.75, 0.6])
  assert.deepEqual(normalizeRegion([0.123456, 0, 0.5, 0.5]), [0.1235, 0, 0.5, 0.5])
  for (const bad of [[0.5, 0, 0.4, 1], [0, 0, 0.01, 1], [-0.1, 0, 1, 1], [0, 0, 1], 'x', [0, 0, 1, 'a']]) {
    assert.throws(() => normalizeRegion(bad), /局部区域/)
  }
})

test('render jobs carry projection and region', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'rc-qa-'))
  try {
    let seen = null
    const backend = {
      id: 'mock', name: 'Mock', kind: 'local', description: '',
      detect: async () => ({ available: true }),
      run: async job => { seen = job; return {} }
    }
    await mkdir(path.join(root, 'private'), { recursive: true })
    await writeFile(path.join(root, 'private', 'scene.blend'), 'x')
    const mgr = createRenderManager({ root, backends: [backend] })
    await assert.rejects(() => mgr.submitJob({ backend: 'mock', projection: 'panorama', width: 1280, height: 720 }), /2 倍/)
    await assert.rejects(() => mgr.submitJob({ backend: 'mock', projection: 'panorama', engine: 'eevee', width: 2048, height: 1024 }), /Cycles/)
    await assert.rejects(() => mgr.submitJob({ backend: 'mock', projection: 'fisheye' }), /画面类型/)
    const pano = await mgr.submitJob({ backend: 'mock', projection: 'panorama', width: 2048, height: 1024, samples: 8 })
    assert.equal(pano.projection, 'panorama')
    const part = await mgr.submitJob({ backend: 'mock', width: 960, height: 540, samples: 8, region: [0.2, 0.2, 0.6, 0.5], baseJob: pano.id })
    assert.deepEqual(part.region, [0.2, 0.2, 0.6, 0.5])
    assert.equal(part.baseJob, pano.id)
    assert.equal(part.projection, 'perspective')
    const plain = await mgr.submitJob({ backend: 'mock', width: 960, height: 540, samples: 8, baseJob: pano.id })
    assert.equal(plain.region, undefined)
    assert.equal(plain.baseJob, undefined, 'a base job only makes sense with a region')
    // Let the background runs finish writing jobs.json before the folder goes away.
    for (let i = 0; i < 200; i++) {
      if ((await mgr.listJobs()).every(j => !['queued', 'running'].includes(j.status))) break
      await new Promise(r => setTimeout(r, 10))
    }
    await new Promise(r => setTimeout(r, 50))
    assert.ok(seen)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fileChecks finds missing, broken and heavy assets', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rc-qa-'))
  try {
    await writeFile(path.join(dir, 'chair.glb'), Buffer.concat([Buffer.from('glTF'), Buffer.alloc(20)]))
    await writeFile(path.join(dir, 'fake.glb'), 'not a model at all')
    await writeFile(path.join(dir, 'oak.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
    await writeFile(path.join(dir, 'bad.jpg'), 'nope')
    const project = {
      rooms: [{ id: 'r1', name: '客厅' }],
      items: [
        { id: 'a', name: '椅子', room: 'r1', asset: 'chair.glb' },
        { id: 'b', name: '沙发', room: 'r1', asset: 'gone.glb' },
        { id: 'c', name: '茶几', room: 'r1', asset: 'fake.glb' },
        { id: 'd', name: '灯', room: 'r1' }
      ],
      materials: [{ id: 'm1', texture: 'oak.png', normalMap: 'bad.jpg', roughnessMap: 'lost.png' }],
      render: { hdri: 'sky.hdr' }
    }
    const issues = await fileChecks(project, dir)
    const kinds = issues.map(i => i.kind + ':' + (i.file || '')).sort()
    assert.deepEqual(kinds, ['broken_asset:fake.glb', 'broken_file:bad.jpg', 'missing_asset:gone.glb', 'missing_file:lost.png', 'missing_file:sky.hdr'])
    const named = describeIssues(project, issues)
    const sofa = named.find(i => i.file === 'gone.glb')
    assert.equal(sofa.roomName, '客厅')
    assert.deepEqual(sofa.itemNames, ['沙发'])
    assert.equal(sofa.severity, 'error')
    assert.equal(sofa.title, qaKinds.missing_asset)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('describeIssues names scene issues and falls back to ids', () => {
  const project = { rooms: [{ id: 'r1', name: '书房' }], items: [{ id: 'i1', name: '书桌', room: 'r1' }] }
  const [a, b] = describeIssues(project, [
    { kind: 'z_fighting', severity: 'warn', items: ['i1'], areaM2: 0.4 },
    { kind: 'no_uv', severity: 'warn', room: 'ghost', objects: ['x'] }
  ])
  assert.equal(a.roomName, '书房')
  assert.deepEqual(a.itemNames, ['书桌'])
  assert.equal(b.roomName, 'ghost')
  assert.equal(b.title, qaKinds.no_uv)
})
