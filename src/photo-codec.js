// 客户分享包里的光照贴图和模型的解码。只做整数运算，浏览器和 Node 结果一致。
// 光照贴图：亮度取对数，做多级小波，粗层在前、细层在后，每层单独存放。

/** 对数刻度：每档亮度 STOP 级，EPS 以下接近线性。 */
export const STOP = 128, EPS = .002

/** 一级逆小波（5/3 提升）。low 是上一级结果，bands 依次是横、竖、斜三组细节。 */
export function widen(low, w, h, bands) {
  const W = w * 2, H = h * 2, n = w * h, out = new Int16Array(W * H), rows = new Int16Array(W * H)
  // 横向：每行由低频一半和高频一半合成。
  const across = (a, at, d, dt, to) => {
    let before = d[dt], even = a[at] - ((before + before + 2) >> 2)
    for (let x = 0; x < w; x++) {
      const next = x + 1 < w ? a[at + x + 1] - ((d[dt + x] + d[dt + x + 1] + 2) >> 2) : even
      rows[to + 2 * x] = even
      rows[to + 2 * x + 1] = d[dt + x] + ((even + next) >> 1)
      even = next
    }
  }
  for (let y = 0; y < h; y++) {
    across(low, y * w, bands, y * w, y * W)
    across(bands.subarray(n), y * w, bands.subarray(2 * n), y * w, (h + y) * W)
  }
  // 纵向。
  for (let y = 0; y < h; y++) {
    const up = (h + Math.max(0, y - 1)) * W, here = (h + y) * W, to = 2 * y * W, from = y * W
    for (let x = 0; x < W; x++) out[to + x] = rows[from + x] - ((rows[up + x] + rows[here + x] + 2) >> 2)
  }
  for (let y = 0; y < h; y++) {
    const here = (h + y) * W, a = 2 * y * W, b = y + 1 < h ? a + 2 * W : a, to = a + W
    for (let x = 0; x < W; x++) out[to + x] = rows[here + x] + ((out[a + x] + out[b + x]) >> 1)
  }
  return out
}

/** 取出一层的系数：一个字节一个，放不下的用 -128 占位，真值排在后面。 */
export function coefficients(bytes, count, step) {
  const small = new Int8Array(bytes.buffer, bytes.byteOffset, count), out = new Int16Array(count)
  let at = count
  for (let i = 0; i < count; i++) {
    let v = small[i]
    if (v === 0) continue
    if (v === -128) { v = (bytes[at] | bytes[at + 1] << 8) << 16 >> 16; at += 2 }
    out[i] = v * step
  }
  return { out, used: at }
}

const table = (() => {
  let made
  return () => {
    if (made) return made
    const n = 32 * STOP, value = new Float32Array(n), exponent = new Uint8Array(n), scale = new Float32Array(32)
    for (let e = 0; e < 32; e++) scale[e] = 2 ** (24 - e)
    for (let i = 0; i < n; i++) {
      const v = value[i] = Math.min(65408, EPS * (2 ** (i / STOP) - 1))
      let e = v > 0 ? Math.max(0, Math.floor(Math.log2(v)) + 16) : 0
      if (Math.round(v * scale[e]) > 511) e++
      exponent[i] = Math.min(31, e)
    }
    return made = { n, value, exponent, scale }
  }
})()

const pack = (r, g, b, scale) => {
  const top = Math.max(r, g, b)
  let e = top > 0 ? Math.max(0, Math.floor(Math.log2(top)) + 16) : 0
  if (top * scale[e] + .5 > 511.99) e++
  if (e > 31) e = 31
  const k = scale[e]
  return ((e << 27) | (Math.min(511, b * k + .5 | 0) << 18) | (Math.min(511, g * k + .5 | 0) << 9) | Math.min(511, r * k + .5 | 0)) >>> 0
}

/** 把已解开的各层合成 RGB9E5 贴图，mips 为真时连同各级缩小图。layers[i] 是第 i 层的字节，0 为最粗。 */
export function lightTexels(layers, { w, h, depth, steps }, mips) {
  const cw = w >> depth, ch = h >> depth, n0 = cw * ch, used = layers.length - 1
  let planes, W = cw, H = ch
  {
    const base = new Int16Array(layers[0].buffer.slice(layers[0].byteOffset, layers[0].byteOffset + n0 * 6))
    // 最粗一层按行差分存放。
    planes = [0, 1, 2].map(c => { const p = base.subarray(c * n0, (c + 1) * n0); for (let i = 1; i < n0; i++) p[i] += p[i - 1]; return p })
  }
  for (let k = 1; k <= used; k++) {
    const n = W * H, [fine, tint] = steps[k - 1]
    let bytes = layers[k]
    planes = planes.map((low, c) => {
      const { out, used } = coefficients(bytes, n * 3, c ? tint : fine)
      bytes = bytes.subarray(used)
      return widen(low, W, H, out)
    })
    W *= 2; H *= 2
  }
  const [G, R, B] = planes, { n: top, value, exponent, scale } = table(), clip = v => v < 0 ? 0 : v >= top ? top - 1 : v
  let count = W * H
  if (mips) for (let a = W, b = H; a > 1 && b > 1;) { a >>= 1; b >>= 1; count += a * b }
  const out = new Uint32Array(count)
  for (let i = 0, n = W * H; i < n; i++) {
    const g = clip(G[i]), r = clip(G[i] + R[i]), b = clip(G[i] + B[i]), e = exponent[r > g ? r > b ? r : b : g > b ? g : b], k = scale[e]
    out[i] = (e << 27) | ((value[b] * k + .5 | 0) << 18) | ((value[g] * k + .5 | 0) << 9) | (value[r] * k + .5 | 0)
  }
  let levels = 1
  if (mips) {
    let a = W >> 1, b = H >> 1, at = W * H, from
    if (a && b) {
      from = new Float32Array(a * b * 3)
      for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) {
        const i = 2 * y * W + 2 * x, to = (y * a + x) * 3
        let r = 0, g = 0, l = 0
        for (const j of [i, i + 1, i + W, i + W + 1]) { r += value[clip(G[j] + R[j])]; g += value[clip(G[j])]; l += value[clip(G[j] + B[j])] }
        from[to] = r / 4; from[to + 1] = g / 4; from[to + 2] = l / 4
      }
    }
    while (a >= 1 && b >= 1 && from) {
      for (let i = 0, n = a * b; i < n; i++) out[at + i] = pack(from[i * 3], from[i * 3 + 1], from[i * 3 + 2], scale)
      at += a * b
      levels++
      if (a < 2 || b < 2) break
      const na = a >> 1, nb = b >> 1
      for (let y = 0; y < nb; y++) for (let x = 0; x < na; x++) for (let c = 0; c < 3; c++) {
        const i = (2 * y * a + 2 * x) * 3 + c
        from[(y * na + x) * 3 + c] = (from[i] + from[i + 3] + from[i + a * 3] + from[i + a * 3 + 3]) / 4
      }
      a = na; b = nb
    }
  }
  return { data: out, w: W, h: H, levels }
}

const KIND = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }
const pad = n => (4 - n % 4) % 4

/** 还原成标准 GLB。pictures 收集各组共用的贴图：先打开的组带来，后面的组按编号取。 */
export function openModel(bytes, pictures = []) {
  const view = new DataView(bytes.buffer, bytes.byteOffset), length = view.getUint32(0, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))), { streams } = json
  delete json.streams
  let at = 4 + length
  const parts = [], views = json.bufferViews = []
  let size = 0
  const add = (data, more) => { views.push({ buffer: 0, byteOffset: size, byteLength: data.byteLength, ...more }); parts.push([size, data]); size += data.byteLength + pad(data.byteLength); return views.length - 1 }
  json.accessors.forEach((a, i) => {
    const { n, width, step = 1, from, order } = streams[i], count = a.count, stride = n === 3 && a.componentType !== 5126 ? 4 : n, out = new KIND[a.componentType](count * stride)
    for (let c = 0; c < n; c++) {
      const planes = Array.from({ length: width }, (_, k) => bytes.subarray(at + k * count, at + (k + 1) * count))
      at += width * count
      let last = 0
      for (let j = 0; j < count; j++) {
        let v = planes[0][j]
        if (width > 1) v |= planes[1][j] << 8
        if (width > 2) v |= planes[2][j] << 16
        if (width > 3) v |= planes[3][j] << 24
        if (order) { out[j] = last - v; if (v === 0) last++; continue }
        last += v >>> 1 ^ -(v & 1)
        out[j * stride + c] = from ? from[c] + last * step : last * step
      }
    }
    a.bufferView = add(new Uint8Array(out.buffer), stride > n ? { byteStride: out.BYTES_PER_ELEMENT * stride } : {})
  })
  for (const image of json.images || []) {
    const { size, shared } = image
    if (size !== undefined) {
      const data = bytes.subarray(at, at + size)
      at += size
      if (shared !== undefined) pictures[shared] = data.slice()
      image.bufferView = add(data)
    } else if (pictures[shared]) image.bufferView = add(pictures[shared])
    else throw Error('缺少共用贴图')
    delete image.size
    delete image.shared
  }
  json.buffers = [{ byteLength: size }]
  let text = new TextEncoder().encode(JSON.stringify(json))
  const head = 20 + text.length + pad(text.length), out = new Uint8Array(head + 8 + size), o = new DataView(out.buffer)
  out.fill(32, 20 + text.length, head)
  out.set(text, 20)
  ;[0x46546c67, 2, out.length, head - 20, 0x4e4f534a].forEach((v, i) => o.setUint32(i * 4, v, true))
  o.setUint32(head, size, true)
  o.setUint32(head + 4, 0x004e4942, true)
  for (const [p, data] of parts) out.set(data, head + 8 + p)
  return out.buffer
}
