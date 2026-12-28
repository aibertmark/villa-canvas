import assert from 'node:assert/strict'
import test from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { lightTexels, openModel } from '../src/photo-codec.js'
import { enlarge, lightLayersOf, openTexels, packModel, readModel } from '../src/share/encode.js'
import { compactSet } from '../src/share/compact.js'

// 平滑渐变加上几处强光，和真实的光照贴图相近。
const picture = (w, h) => { const out = new Float32Array(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[(y * w + x) * 3 + c] = .05 + .4 * x / w + .2 * (y / h) ** 2 * (c + 1) + (x === 9 && y === 5 ? 30 : 0); return out }
const off = (a, b) => { let worst = 0; for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(Math.log2((a[i] + .01) / (b[i] + .01)))); return worst }

test('光照贴图压缩后误差很小，粗层可以单独使用', () => {
  const w = 64, h = 32, rgb = picture(w, h), steps = [[1, 2], [2, 4], [4, 8]], info = { w, h, depth: 3, steps }
  const layers = lightLayersOf(rgb, w, h, steps).map(l => new Uint8Array(l)), full = lightTexels(layers, info, true)
  assert.deepEqual([full.w, full.h, full.levels, full.data.length], [64, 32, 6, 2048 + 512 + 128 + 32 + 8 + 2])
  assert.ok(off(openTexels(full.data, w * h), rgb) < .12)
  const half = lightTexels(layers.slice(0, 3), info, false)
  assert.deepEqual([half.w, half.h, half.levels, half.data.length], [32, 16, 1, 512])
  // 缩小图是上一级四个点的平均。
  const top = openTexels(full.data.subarray(0, 2048)), next = openTexels(full.data.subarray(2048, 2560)), i = 40
  const y = i >> 5, x = i & 31, mean = [0, 1, 64, 65].reduce((s, d) => s + top[((2 * y * 64) + 2 * x + d) * 3], 0) / 4
  assert.ok(Math.abs(next[i * 3] - mean) < mean * .01)
})

test('步长为 1 时几乎无损，黑色保持为黑', () => {
  const rgb = picture(16, 16); rgb.fill(0, 0, 48)
  const layers = lightLayersOf(rgb, 16, 16, [[1, 1], [1, 1]]).map(l => new Uint8Array(l)), back = openTexels(lightTexels(layers, { w: 16, h: 16, depth: 2, steps: [[1, 1], [1, 1]] }, false).data)
  assert.ok(off(back, rgb) < .03); assert.deepEqual([...back.subarray(0, 12)], new Array(12).fill(0))
})

test('放大时按像素中心取样', () => {
  const out = enlarge(Float32Array.from([0, 0, 0, 4, 4, 4]), 2, 1, 4, 1)
  assert.deepEqual([0, 1, 2, 3].map(i => out[i * 3]), [0, 1, 3, 4])
})

function model() {
  const position = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0]), normal = new Int8Array(24).fill(0), uv = Float32Array.from({ length: 12 }, (_, i) => i / 12), light = Uint16Array.from({ length: 24 }, (_, i) => 20000 + i * 900), id = Float32Array.from([0, 1, 2, 3, 4, 5]), index = Uint16Array.from([2, 1, 0, 3, 4, 5])
  for (let i = 0; i < 6; i++) normal[i * 4 + 2] = 127
  const parts = [position, normal, uv, light, id, index, Buffer.from('picture-a'), Buffer.from('picture-b!')], bufferViews = [], chunks = []
  let at = 0
  for (const [i, p] of parts.entries()) { const b = Buffer.from(p.buffer, p.byteOffset, p.byteLength), pad = Buffer.alloc((4 - b.length % 4) % 4); bufferViews.push({ buffer: 0, byteOffset: at, byteLength: b.length, ...(i === 1 && { byteStride: 4 }) }); chunks.push(b, pad); at += b.length + pad.length }
  const a = (bufferView, componentType, type, more) => ({ bufferView, componentType, type, count: 6, ...more })
  const json = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, TEXCOORD_1: 2, _LIGHT: 3, _VID: 4 }, indices: 5, material: 1 }] }],
    accessors: [a(0, 5126, 'VEC3', { min: [0, 0, 0], max: [6, 1, 0] }), a(1, 5120, 'VEC3', { normalized: true }), a(2, 5126, 'VEC2'), a(3, 5123, 'VEC4', { normalized: true }), a(4, 5126, 'SCALAR'), a(5, 5123, 'SCALAR')],
    materials: [{ name: 'unused', normalTexture: { index: 0 } }, { name: 'Brass', pbrMetallicRoughness: { baseColorTexture: { index: 1 } } }], textures: [{ source: 0 }, { source: 1 }], images: [{ bufferView: 6, mimeType: 'image/png' }, { bufferView: 7, mimeType: 'image/png' }], bufferViews, buffers: [{ byteLength: at }] }
  let text = Buffer.from(JSON.stringify(json)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)])
  const head = Buffer.alloc(20), bin = Buffer.alloc(8)
  head.write('glTF'); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + at, 8); head.writeUInt32LE(text.length, 12); head.write('JSON', 16); bin.writeUInt32LE(at); bin.write('BIN\0', 4)
  return Buffer.concat([head, text, bin, ...chunks])
}

test('模型压缩后形状、光照和贴图都能还原，没用到的数据不带走', () => {
  const store = [], webp = Buffer.from('small'), image = (data, type, uses) => { assert.equal(data.toString(), 'picture-b!'); assert.deepEqual(uses, ['baseColorTexture']); return { data: webp, mimeType: 'image/webp', shared: 0 } }
  const packed = packModel(model(), { grain: .0001, bounce: v => [v, 0, 0], image }), glb = readModel(Buffer.from(openModel(new Uint8Array(packed), store)))
  const p = glb.json.meshes[0].primitives[0], position = glb.values(p.attributes.POSITION), index = glb.values(p.indices).out
  assert.deepEqual(Object.keys(p.attributes), ['POSITION', 'NORMAL', 'TEXCOORD_0', '_LIGHT'])
  assert.deepEqual([...index], [0, 1, 2, 3, 4, 5])
  assert.deepEqual([...position.out].map(v => Math.round(v * 1e3) / 1e3), [0, 1, 0, 1, 0, 0, 0, 0, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0])
  assert.deepEqual([...glb.values(p.attributes.NORMAL).out.subarray(0, 3)], [0, 0, 127])
  // 第 0 个顶点原来是 2 号，反射光加上 2。
  const lit = glb.values(p.attributes._LIGHT).out[0] / 65535
  assert.ok(Math.abs(lit ** 3 * 20 - ((20000 + 8 * 900) / 65535) ** 3 * 20 - 2) < .03)
  assert.deepEqual(glb.json.materials.map(m => m.name), ['Brass'])
  assert.deepEqual(glb.json.textures, [{ extensions: { EXT_texture_webp: { source: 0 } } }])
  assert.equal(glb.bytes(glb.json.images[0].bufferView).toString(), 'small'); assert.equal(Buffer.from(store[0]).toString(), 'small')
})

test('按位置切开，两份合起来是全部；共用贴图只带一次', () => {
  let sent = 0
  const image = () => sent++ ? { mimeType: 'image/webp', shared: 0 } : { data: Buffer.from('once'), mimeType: 'image/webp', shared: 0 }
  const near = packModel(model(), { grain: .001, within: p => p[0] < 3, image }), rest = packModel(model(), { grain: .001, within: p => p[0] >= 3, image }), store = []
  const glbs = [near, rest].map(b => readModel(Buffer.from(openModel(new Uint8Array(b), store))))
  assert.deepEqual(glbs.map(g => g.json.accessors[0].count), [3, 3]); assert.deepEqual(glbs.map(g => g.json.accessors[0].min[0]), [0, 5])
  assert.equal(glbs[1].bytes(glbs[1].json.images[0].bufferView).toString(), 'once')
  assert.throws(() => openModel(new Uint8Array(rest), []), /缺少共用贴图/)
  assert.equal(packModel(model(), { grain: .001, within: () => false, image }), null)
})

test('相连的面整块归到一份，不从中间切开', () => {
  const joined = model(), image = () => ({ data: Buffer.from('once'), mimeType: 'image/webp', shared: 0 })
  readModel(joined).bytes(5).writeUInt16LE(1, 6) // 第二个面改用第一个面的顶点，两个面连成一块，外框中心在 x = 3
  const count = within => { const b = packModel(joined, { grain: .001, within, image }); return b && readModel(Buffer.from(openModel(new Uint8Array(b), []))).json.accessors.at(-1).count }
  assert.deepEqual([count(p => p[0] < 2.9), count(p => p[0] >= 2.9)], [null, 6])
})

test('整层压缩：反射光并入主图，起始房间的文件排在最前', async () => {
  const flat = (n, e) => gzipSync(Buffer.from(new Uint32Array(n).fill((e << 27 | 256 << 18 | 256 << 9 | 256) >>> 0).buffer)) // 每个点都是 2^(e-16)
  const files = { 'z_A.bin': flat(64 * 64, 15), 'z_sun.bin': Buffer.from(flat(2 * 32 * 32, 14)), 'z_vi.bin': flat(2 * 8, 15), 'z_B.glb': model(), 'z_Vi.glb': model() }, put = {}
  const set = { id: 'z', rooms: { bed: {}, study: {} }, groups: ['B', 'Vi'], lm: { B: 0 }, home: { at: [0, 1], color: [1, 0, 0] }, suns: [[0, 1]], probes: [{ area: [[0, 0, 0], [2, 3, 2]] }, { area: [[4, 0, 0], [7, 3, 2]] }],
    tex: { A: { file: 'z_A.bin', w: 64, h: 64, levels: 7 }, sun_A: { file: 'z_sun.bin', w: 32, h: 32, layers: 1 }, sun_Vi: { file: 'z_vi.bin', w: 8, h: 1, layers: 1 } } }
  const made = await compactSet(set, { start: 'bed', layer: 1, read: async f => files[f], clean: d => d, put: async (n, d) => { put[n] = d }, convert: async jobs => new Map(jobs.map(j => [j.key, Buffer.from('w')])) })
  assert.deepEqual(Object.keys(made.set.tex), ['A'])
  assert.deepEqual(made.first, ['z_light_A.bin', 'z_model_B.bin', 'z_model_Vi.bin'])
  assert.deepEqual(made.set.packed, { start: 'bed', parts: [{ group: 'B', file: 'z_model_B.bin', early: true }, { group: 'Vi', file: 'z_model_Vi.bin', early: true }, { group: 'B', file: 'z_model_B_rest.bin', early: false }, { group: 'Vi', file: 'z_model_Vi_rest.bin', early: false }] })
  const info = made.set.tex.A, raw = new Uint8Array(gunzipSync(put['z_light_A.bin'])), layers = info.sizes.map((n, i) => { const at = info.sizes.slice(0, i).reduce((a, b) => a + b, 0); return raw.subarray(at, at + n) })
  const [r, g] = openTexels(lightTexels(layers, info, true).data)
  assert.ok(Math.abs(r - .75) < .01 && Math.abs(g - .5) < .01, `${r} ${g}`)
})
