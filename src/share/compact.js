// 把一层固定日照的照片级成品压成“起始房间先开、其余后台补齐”的小包。
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { findBlenderBinary } from '../blender.js'
import { enlarge, lightLayersOf, openTexels, packModel, readModel, squeeze } from './encode.js'

const script = path.resolve(import.meta.dirname, '../../blender/share_images.py')
const hash = data => createHash('sha1').update(data).digest('hex').slice(0, 16)
// 位置精度（米）。室外植物离得远，可以粗一些。
const GRAIN = { C: .0002, Vo: .0005 }
// 步长越小越接近原图。最细一层的误差约为亮度的 1%。
const finest = key => key.startsWith('probe') ? [8, 16] : [6, 12]

/** 用 Blender 自带的图像库批量转 WebP。没有 Blender 时返回空，沿用原图。 */
export async function toWebp(jobs) {
  const { binary } = await findBlenderBinary()
  if (!binary) return new Map()
  const folder = await mkdtemp(path.join(tmpdir(), 'share-images-')), made = new Map()
  try {
    const list = await Promise.all(jobs.map(async ({ key, data, mimeType, quality }) => {
      const from = path.join(folder, `${key}.${mimeType.split('/')[1]}`)
      await writeFile(from, data)
      return { from, to: path.join(folder, key + '-new.webp'), quality }
    }))
    // 分两批同时转，省一半时间。
    await Promise.all([0, 1].map(async half => {
      const file = path.join(folder, `list-${half}.json`)
      await writeFile(file, JSON.stringify(list.filter((_, i) => i % 2 === half)))
      await promisify(execFile)(binary, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', file], { maxBuffer: 1 << 24 })
    }))
    for (const [i, { to }] of list.entries()) { const data = await readFile(to).catch(() => null); if (data?.length) made.set(jobs[i].key, data) }
    return made
  } finally { await rm(folder, { recursive: true, force: true }) }
}

/** set 是只留一层日照的设置，read(文件名) 取原文件，clean(glb) 去掉来源名称，put(文件名, 数据) 写入分享包。返回客户端用的设置和首批文件。 */
export async function compactSet(set, { start, layer, read, clean, put, convert = toWebp }) {
  const { tex, groups } = set, beam = set.home.color, out = {}, first = []
  const texels = async (info, at = 0) => {
    const raw = gunzipSync(await read(info.file)), n = info.w * info.h
    return openTexels(new Uint32Array(raw.buffer.slice(raw.byteOffset + at * n * 4, raw.byteOffset + (at + 1) * n * 4)))
  }
  const tinted = async info => { const sun = await texels(info, layer); for (let i = 0; i < sun.length; i++) sun[i] *= beam[i % 3]; return sun }
  for (const [key, info] of Object.entries(tex)) {
    if (/^sun_|_sun$/.test(key)) continue
    let rgb = await texels(info)
    // 太阳固定不动，它的反射光直接并进同一张图。
    const sun = tex['sun_' + key] || tex[key + '_sun']
    if (sun) { const more = enlarge(await tinted(sun), sun.w, sun.h, info.w, info.h); for (let i = 0; i < rgb.length; i++) rgb[i] += more[i] }
    const depth = Math.max(0, Math.log2(Math.min(info.w, info.h)) - 6 | 0), [a, b] = finest(key)
    const steps = Array.from({ length: depth }, (_, i) => [a, b].map(v => Math.max(1, Math.round(v / 1.6 ** (depth - 1 - i)))))
    const layers = lightLayersOf(rgb, info.w, info.h, steps), split = info.w >= 2048 ? layers.length - 1 : layers.length
    rgb = null
    const files = [layers.slice(0, split), layers.slice(split)].filter(l => l.length).map((l, i) => [`${set.id}_light_${key}${i ? '_fine' : ''}.bin`, squeeze(Buffer.concat(l))])
    for (const [name, data] of files) await put(name, data)
    first.push(files[0][0])
    out[key] = { w: info.w, h: info.h, levels: info.levels, depth, steps, sizes: layers.map(l => l.length), files: files.map(f => f[0]) }
  }

  // 起始房间的范围。反射探针与房间一一对应。
  const area = set.probes?.[Object.keys(set.rooms).indexOf(start)]?.area, near = area && (p => [0, 2].every(c => p[c] > area[0][c] - .35 && p[c] < area[1][c] + .35))
  const models = [...['A', 'B', 'G', 'Vi'].map(g => [g, g, g === 'B' || g === 'Vi' ? near : null, true]), ['S', 'S', null, true], ['C', 'C', null, false],
    ...(near ? ['B', 'Vi'].map(g => [g + '_rest', g, p => !near(p), false]) : []), ['Vo', 'Vo', null, false]].filter(([, g]) => g === 'S' ? set.cast : groups.includes(g))
  const sources = new Map()
  for (const [, g] of models) if (!sources.has(g)) sources.set(g, clean(await read(`${set.id}_${g}.glb`)))

  const jobs = new Map()
  for (const data of sources.values()) {
    const { json, bytes } = readModel(data), colour = new Set()
    for (const m of json.materials || []) for (const t of [m.pbrMetallicRoughness?.baseColorTexture, m.emissiveTexture]) if (t) { const v = json.textures[t.index]; colour.add(v.source ?? v.extensions?.EXT_texture_webp?.source) }
    for (const [i, v] of (json.images || []).entries()) {
      const data = bytes(v.bufferView), key = hash(data)
      if (v.mimeType !== 'image/webp' && !jobs.has(key)) jobs.set(key, { key, data, mimeType: v.mimeType, quality: colour.has(i) ? 86 : 92 })
    }
  }
  const smaller = jobs.size ? await convert([...jobs.values()]) : new Map(), numbers = new Map()
  const image = (data, mimeType) => {
    const key = hash(data), made = smaller.get(key), use = made?.length < data.length ? { data: made, mimeType: 'image/webp' } : { data, mimeType }
    if (numbers.has(key)) return { mimeType: use.mimeType, shared: numbers.get(key) }
    numbers.set(key, numbers.size)
    return { ...use, shared: numbers.get(key) }
  }
  const parts = []
  for (const [name, g, within, early] of models) {
    let bounce = null
    if (tex['sun_' + g]) { const sun = await tinted(tex['sun_' + g]); bounce = v => [sun[v * 3], sun[v * 3 + 1], sun[v * 3 + 2]] }
    const data = packModel(sources.get(g), { grain: GRAIN[g] || .0001, channel: set.lm?.[g], within, bounce, image })
    if (!data) continue
    const file = `${set.id}_model_${name}.bin`
    await put(file, squeeze(data))
    parts.push({ group: g, file, early })
    if (early) first.push(file)
  }
  return { set: { ...set, tex: out, packed: { start: near ? start : null, parts } }, first }
}
