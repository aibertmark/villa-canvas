// 分享包的压缩：光照贴图和模型。解码在 src/photo-codec.js。
import { gzipSync } from 'node:zlib'
import { EPS, STOP } from '../photo-codec.js'

/** RGB9E5 展开成浮点 RGB。 */
export function openTexels(data, count = data.length) {
  const out = new Float32Array(count * 3), k = Float32Array.from({ length: 32 }, (_, e) => 2 ** (e - 24))
  for (let i = 0; i < count; i++) { const v = data[i], s = k[v >>> 27]; out[i * 3] = (v & 511) * s; out[i * 3 + 1] = (v >>> 9 & 511) * s; out[i * 3 + 2] = (v >>> 18 & 511) * s }
  return out
}

/** 一级小波：widen 的逆运算。返回低频和三组细节。 */
export function narrow(src, W, H) {
  const w = W >> 1, h = H >> 1, n = w * h, rows = new Int16Array(W * H), low = new Int16Array(n), bands = new Int16Array(n * 3)
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < h; y++) {
      const a = src[2 * y * W + x], b = y + 1 < h ? src[(2 * y + 2) * W + x] : a
      rows[(h + y) * W + x] = src[(2 * y + 1) * W + x] - ((a + b) >> 1)
    }
    for (let y = 0; y < h; y++) rows[y * W + x] = src[2 * y * W + x] + ((rows[(h + Math.max(0, y - 1)) * W + x] + rows[(h + y) * W + x] + 2) >> 2)
  }
  const across = (from, a, at, d, dt) => {
    for (let x = 0; x < w; x++) { const l = rows[from + 2 * x], r = x + 1 < w ? rows[from + 2 * x + 2] : l; d[dt + x] = rows[from + 2 * x + 1] - ((l + r) >> 1) }
    for (let x = 0; x < w; x++) a[at + x] = rows[from + 2 * x] + ((d[dt + Math.max(0, x - 1)] + d[dt + x] + 2) >> 2)
  }
  for (let y = 0; y < h; y++) {
    across(y * W, low, y * w, bands, y * w)
    across((h + y) * W, bands.subarray(n), y * w, bands.subarray(2 * n), y * w)
  }
  return { low, bands }
}

/** 把浮点 RGB 压成各层字节，第 0 层最粗。steps 由粗到细，每项是[亮度步长, 颜色步长]。 */
export function lightLayersOf(rgb, w, h, steps) {
  const n = w * h, depth = steps.length, log = v => Math.round(STOP * Math.log2(1 + v / EPS)), planes = [0, 1, 2].map(() => new Int16Array(n))
  for (let i = 0; i < n; i++) { const g = log(rgb[i * 3 + 1]); planes[0][i] = g; planes[1][i] = log(rgb[i * 3]) - g; planes[2][i] = log(rgb[i * 3 + 2]) - g }
  const layers = []
  let lows = planes, W = w, H = h
  for (let k = depth; k > 0; k--) {
    const parts = lows.map((p, c) => {
      const { low, bands } = narrow(p, W, H), step = steps[k - 1][c ? 1 : 0], small = Buffer.alloc(bands.length), large = []
      for (let i = 0; i < bands.length; i++) {
        const v = bands[i], q = Math.sign(v) * Math.floor(Math.abs(v) / step + .4)
        if (Math.abs(q) < 128) small.writeInt8(q, i); else { small.writeInt8(-128, i); large.push(q & 255, q >> 8 & 255) }
      }
      return { low, bytes: Buffer.concat([small, Buffer.from(large)]) }
    })
    layers.unshift(Buffer.concat(parts.map(p => p.bytes)))
    lows = parts.map(p => p.low)
    W >>= 1; H >>= 1
  }
  const base = new Int16Array(W * H * 3)
  lows.forEach((p, c) => { for (let i = 0; i < p.length; i++) base[c * p.length + i] = i ? p[i] - p[i - 1] : p[0] })
  layers.unshift(Buffer.from(base.buffer))
  return layers
}

export const squeeze = data => gzipSync(data, { level: 9 })

const ARRAY = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }, SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }

/** 读出 GLB 的文字部分和取数函数。 */
export function readModel(data) {
  const length = data.readUInt32LE(12), json = JSON.parse(data.toString('utf8', 20, 20 + length)), start = 28 + length
  const bytes = i => { const v = json.bufferViews[i], at = start + (v.byteOffset || 0); return data.subarray(at, at + v.byteLength) }
  const values = i => {
    const a = json.accessors[i], n = SIZE[a.type], Kind = ARRAY[a.componentType], view = json.bufferViews[a.bufferView], raw = bytes(a.bufferView), step = view.byteStride || n * Kind.BYTES_PER_ELEMENT
    const out = new Kind(a.count * n), cell = new Uint8Array(out.buffer), wide = n * Kind.BYTES_PER_ELEMENT
    for (let j = 0; j < a.count; j++) { const at = (a.byteOffset || 0) + j * step; cell.set(raw.subarray(at, at + wide), j * wide) }
    return { ...a, n, out }
  }
  return { json, bytes, values }
}

// 一列整数：与前一个求差，正负交错，再按字节分开。
function column(ints, count, n) {
  const codes = new Uint32Array(count * n)
  let top = 0
  for (let c = 0; c < n; c++) for (let j = 0, last = 0; j < count; j++) { const v = ints[j * n + c], d = v - last; last = v; const z = codes[c * count + j] = (d << 1 ^ d >> 31) >>> 0; if (z > top) top = z }
  return planes(codes, count, n, top)
}
function planes(codes, count, n, top) {
  const width = top > 0xffffff ? 4 : top > 0xffff ? 3 : top > 255 ? 2 : 1, out = Buffer.alloc(count * n * width)
  for (let c = 0; c < n; c++) for (let k = 0; k < width; k++) for (let j = 0; j < count; j++) out[(c * width + k) * count + j] = codes[c * count + j] >>> 8 * k
  return { width, out }
}

/** 按外框中心决定每一块相连的面归哪一批。整块不拆：漫游按相连的整块认门扇，切开的门套会被当成门扇带走。 */
function piecesWithin(position, index, within) {
  const count = position.length / 3, parent = Int32Array.from({ length: count }, (_, i) => i), boxes = new Map(), chosen = new Map()
  const top = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i }
  for (let i = 0; i < index.length; i += 3) { const a = top(index[i]); parent[top(index[i + 1])] = a; parent[top(index[i + 2])] = a }
  for (const v of index) {
    const k = top(v)
    let b = boxes.get(k)
    if (!b) boxes.set(k, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
    for (let c = 0; c < 3; c++) { const x = position[v * 3 + c]; if (x < b[c]) b[c] = x; if (x > b[c + 3]) b[c + 3] = x }
  }
  for (const [k, b] of boxes) chosen.set(k, within([0, 1, 2].map(c => (b[c] + b[c + 3]) / 2)))
  return Uint8Array.from({ length: count }, (_, i) => chosen.get(top(i)) ? 1 : 0)
}

/** 压缩一组模型，没有面时返回 null。grain 是位置精度（米），channel 是光照贴图坐标的编号，within(中心点) 决定保留哪些相连的整块，
 * bounce(顶点号) 给出并入顶点光照的反射光，image(字节, 类型, 用途) 返回 { mimeType, data?, shared? }。 */
export function packModel(data, { grain, channel, within, bounce, image }) {
  const { json, bytes, values } = readModel(data), accessors = [], streams = [], chunks = [], taken = new Set()
  const store = (a, s, ints, codes) => {
    const { width, out } = codes || column(ints, a.count, s.n)
    accessors.push(a); streams.push({ ...s, width }); chunks.push(out)
    return accessors.length - 1
  }
  const coords = m => { const found = new Set(); const walk = (o, key = '') => { if (!o || typeof o !== 'object') return; if ('index' in o && /exture/i.test(key)) found.add(o.extensions?.KHR_texture_transform?.texCoord ?? o.texCoord ?? 0); for (const k in o) walk(o[k], k) }; walk(m); return found }
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    if (p.targets || taken.has(p.attributes.POSITION)) throw Error('模型结构不支持压缩。')
    taken.add(p.attributes.POSITION)
    const position = values(p.attributes.POSITION), all = p.indices === undefined ? Uint32Array.from({ length: position.count }, (_, i) => i) : values(p.indices).out
    const keep = within && piecesWithin(position.out, all, within), index = keep ? all.filter(v => keep[v]) : all
    if (!index.length) { p.empty = true; continue }
    // 顶点按首次使用的先后重排，没用到的丢掉。
    const place = new Int32Array(position.count).fill(-1), order = [], codes = new Uint32Array(index.length)
    let top = 0
    index.forEach((v, i) => { if (place[v] < 0) { codes[i] = 0; place[v] = order.push(v) - 1 } else { codes[i] = order.length - place[v]; if (codes[i] > top) top = codes[i] } })
    const count = order.length, uv = coords(json.materials?.[p.material]), next = {}
    if (channel !== undefined) uv.add(channel)
    // 镂空的叶子投影时按第一组坐标取透明度。
    if (['MASK', 'BLEND'].includes(json.materials?.[p.material]?.alphaMode)) uv.add(0)
    const pick = (a, f) => { const out = new Int32Array(count * a.n); for (let j = 0; j < count; j++) for (let c = 0; c < a.n; c++) out[j * a.n + c] = f(a.out[order[j] * a.n + c], c); return out }
    const vid = p.attributes._VID !== undefined && bounce ? values(p.attributes._VID).out : null
    for (const [name, i] of Object.entries(p.attributes)) {
      if (name === '_VID' || /^TEXCOORD_/.test(name) && !uv.has(Number(name.slice(9)))) continue
      const a = name === 'POSITION' ? position : values(i)
      if (name === 'POSITION') {
        const from = [0, 1, 2].map(c => a.min?.[c] ?? 0), ints = pick(a, (v, c) => Math.round((v - from[c]) / grain)), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
        ints.forEach((v, j) => { const x = from[j % 3] + v * grain; min[j % 3] = Math.min(min[j % 3], x); max[j % 3] = Math.max(max[j % 3], x) })
        next[name] = store({ componentType: 5126, count, type: a.type, min, max }, { n: 3, step: grain, from }, ints)
      } else if (/^TEXCOORD_/.test(name)) {
        const step = Number(name.slice(9)) === channel ? 1 / 32768 : 1 / 8192
        if (a.componentType !== 5126) throw Error('贴图坐标须为浮点。')
        next[name] = store({ componentType: 5126, count, type: a.type }, { n: 2, step }, pick(a, v => Math.round(v / step)))
      } else if (name === '_LIGHT' || name === '_LAMP') {
        if (a.componentType !== 5123) throw Error('顶点光照格式不支持压缩。')
        const add = name === '_LIGHT' && vid, ints = new Int32Array(count * 3), level = v => Math.min(1023, Math.round(65535 / 64 * Math.cbrt(v / 20)))
        for (let j = 0; j < count; j++) {
          const more = add ? bounce(vid[order[j]]) : null
          for (let c = 0; c < 3; c++) ints[j * 3 + c] = level((a.out[order[j] * a.n + c] / 65535) ** 3 * 20 + (more ? more[c] : 0))
        }
        next[name] = store({ componentType: 5123, normalized: true, count, type: 'VEC3' }, { n: 3, step: 64 }, ints)
      } else {
        if (a.componentType === 5126 || a.componentType === 5125) throw Error(`不支持压缩 ${name}。`)
        next[name] = store({ componentType: a.componentType, count, type: a.type, ...(a.normalized && { normalized: true }) }, { n: a.n }, pick(a, v => v))
      }
    }
    p.attributes = next
    p.indices = store({ componentType: count > 65535 ? 5125 : 5123, count: index.length, type: 'SCALAR' }, { n: 1, order: true }, null, planes(codes, index.length, 1, top))
  }
  for (const mesh of json.meshes) mesh.primitives = mesh.primitives.filter(p => !p.empty)
  if (!json.meshes.some(m => m.primitives.length)) return null
  // 只带走还用得到的材质和贴图。
  const gather = (list = []) => { const at = new Map(), out = []; return { out, take: i => { if (!at.has(i)) at.set(i, out.push(list[i]) - 1); return at.get(i) } } }
  const materials = gather(json.materials), textures = gather(json.textures), roles = new Map(), pictures = []
  for (const mesh of json.meshes) for (const p of mesh.primitives) if (p.material !== undefined) p.material = materials.take(p.material)
  const relink = (o, key = '') => {
    if (!o || typeof o !== 'object') return
    if ('index' in o && /exture/i.test(key)) { o.index = textures.take(o.index); roles.set(o.index, [...roles.get(o.index) || [], key]) }
    for (const k in o) relink(o[k], k)
  }
  relink(materials.out)
  const images = gather(json.images), uses = []
  textures.out.forEach((t, i) => {
    t.from = images.take(t.source ?? t.extensions?.EXT_texture_webp?.source)
    ;(uses[t.from] ||= []).push(...roles.get(i))
  })
  images.out.forEach((v, i) => { const made = image(bytes(v.bufferView), v.mimeType, uses[i]); pictures.push(made); images.out[i] = { mimeType: made.mimeType, ...(made.data && { size: made.data.length }), ...(made.shared !== undefined && { shared: made.shared }) } })
  // WebP 贴图要写在扩展里。
  for (const t of textures.out) {
    const source = t.from
    delete t.from; delete t.source; delete t.extensions
    if (images.out[source].mimeType === 'image/webp') { t.extensions = { EXT_texture_webp: { source } }; json.extensionsUsed = [...new Set([...json.extensionsUsed || [], 'EXT_texture_webp'])] } else t.source = source
  }
  for (const [k, { out }] of Object.entries({ materials, textures, images })) if (out.length) json[k] = out; else delete json[k]
  delete json.bufferViews; delete json.buffers
  Object.assign(json, { accessors, streams })
  const text = Buffer.from(JSON.stringify(json)), head = Buffer.alloc(4)
  head.writeUInt32LE(text.length)
  return Buffer.concat([head, text, ...chunks, ...pictures.filter(v => v.data).map(v => v.data)])
}

/** 双线性放大到目标尺寸，与显卡取样的位置一致。 */
export function enlarge(rgb, w, h, W, H) {
  const out = new Float32Array(W * H * 3), place = (i, n, N) => { const x = Math.min(n - 1, Math.max(0, (i + .5) * n / N - .5)), a = Math.floor(x); return [a, Math.min(n - 1, a + 1), x - a] }
  const xs = Array.from({ length: W }, (_, i) => place(i, w, W))
  for (let y = 0; y < H; y++) {
    const [a, b, t] = place(y, h, H)
    for (let x = 0; x < W; x++) {
      const [l, r, s] = xs[x]
      for (let c = 0; c < 3; c++) {
        const p = i => rgb[i * 3 + c]
        out[(y * W + x) * 3 + c] = (p(a * w + l) * (1 - s) + p(a * w + r) * s) * (1 - t) + (p(b * w + l) * (1 - s) + p(b * w + r) * s) * t
      }
    }
  }
  return out
}
