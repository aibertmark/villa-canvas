// 把已完成的照片级楼层打成一个只读的客户分享包：private/share/<编号>/。
// 只写入列在白名单里的字段。家具模型、贴图来源、水电、备注和原始平面图都不进包。
import { createReadStream, createWriteStream, realpathSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip, gzipSync } from 'node:zlib'
import { cloneFiles } from '../../server/files.mjs'
import { contourWalls, roomArea, roomContour, roomLevel } from '../geometry.js'
import { spokenName } from '../narration.js'
import { programFiles, securityHeaders } from '../../server/web.mjs'
import { clientOf, hubOf } from '../clients.js'
import { compactSet } from './compact.js'
import { REVIEW_DAYS, REVISIONS, TERMS, fillTerms, revisionsOf } from './review.js'

const repo = path.resolve(import.meta.dirname, '../..')
const readJson = async file => JSON.parse(await readFile(file, 'utf8'))
const only = (from, names) => Object.fromEntries(names.split(' ').filter(k => from?.[k] !== undefined).map(k => [k, structuredClone(from[k])]))

const OPENING = 'kind wall offset width height sill swing leaf top glass mirror'
const LAMPS = 'down cove main k curtain sheer ac window'
const opening = (o, at, n) => ({ ...only(o, OPENING), id: `${at + 1}-${n + 1}`, ...(o.experience && { experience: only(o.experience, 'open sliding') }) })
// 踏步、平台和贴地物决定哪里能走，这几个词要留下，其余名称一律换成“陈设”。
const footing = /错层踏步|入户平台|地毯|草坪|汀步|铺装/

// 没有前院时，从最大的室内房间开始参观，不从卫生间或院子开始。
const first = rooms => rooms.toSorted((a, b) => ['bath', 'courtyard', 'terrace'].includes(a.kind) - ['bath', 'courtyard', 'terrace'].includes(b.kind) || roomArea(b) - roomArea(a))[0]

/** 有带院门的前院时，从院门内开始，面朝入户门。没有就返回 null。at、look 为平面坐标。 */
export function arrival(rooms) {
  const center = (r, o) => { const w = contourWalls(roomContour(r)).find(w => w.index === o.wall); return w && { spot: [0, 1].map(k => w.a[k] + w.dir[k] * (o.offset + o.width / 2)), inward: w.inward } }
  const doors = r => (r.openings || []).filter(o => o.kind === 'door' && o.swing !== 'none').map(o => center(r, o)).filter(Boolean)
  for (const yard of rooms.filter(r => r.kind === 'courtyard' && roomLevel(r) === 1)) {
    const [gate] = doors(yard), edges = contourWalls(roomContour(yard))
    // 入户门开在室内房间上，位置落在院子的边线上。
    const onEdge = ([x, z]) => edges.some(w => { const [u, v] = [x - w.a[0], z - w.a[1]], t = u * w.dir[0] + v * w.dir[1]; return t > 0 && t < w.length && Math.abs(u * w.inward[0] + v * w.inward[1]) < .3 })
    const front = gate && rooms.filter(r => !['courtyard', 'terrace'].includes(r.kind) && roomLevel(r) === 1).flatMap(doors).find(d => onEdge(d.spot))
    if (front) return { start: yard.id, view: { at: gate.spot.map((v, k) => v + gate.inward[k] * .9), look: front.spot } }
  }
  return null
}

/** 客户页面需要的项目资料。 */
export function clientProject(project, rooms, { title, sun = false }) {
  const kept = project.rooms.filter(r => rooms.has(r.id))
  if (!kept.length) throw Error('没有可分享的房间。')
  const levels = new Set(kept.map(r => r.level))
  return {
    version: 2, title, wallThicknessMm: project.wallThicknessMm, lighting: project.lighting, kelvin: project.kelvin, routes: [],
    cameras: (project.cameras || []).filter(c => c.entry && rooms.has(c.room)).map((c, i) => ({ id: 'view' + (i + 1), name: '进房视角 ' + (i + 1), ...only(c, 'room position target entry') })),
    rooms: kept.map((r, at) => ({ ...only(r, 'id kind level elevation x z width depth height finishes ceiling openWalls contour voids wallFinishes'), name: spokenName(r), customFurnished: true,
      openings: (r.openings || []).map((o, n) => opening(o, at, n)), ...(r.experience && { experience: only(r.experience, LAMPS) }) })),
    materials: project.materials.map((m, i) => ({ ...only(m, 'id surface color pattern roughness tileMeters grainAngle'), name: '材质 ' + (i + 1) })),
    walls: (project.walls || []).filter(w => levels.has(w.level ?? 1)).map((w, i) => ({ ...only(w, 'id level elevation a b height thickness material'), name: '隔墙 ' + (i + 1), openings: (w.openings || []).map((o, n) => opening(o, kept.length + i, n)) })),
    // 家具已经烘焙进画面，这里只剩占位尺寸，供行走避让。
    items: (project.items || []).filter(i => rooms.has(i.room)).map((i, n) => ({ ...only(i, 'room position rotation scale size'), id: 'i' + n, name: i.name?.match(footing)?.[0] || '陈设' })),
    render: { layout: structuredClone(project.render?.layout || {}) },
    experience: { night: false, show: true },
    share: { title, sun, ...(arrival(kept) || { start: first(kept).id }) }
  }
}

/** 重写 GLB 的文字部分：去掉模型来源名称，只留下查看器判断材质要用的词。 */
export function plainGlb(data, keep) {
  const length = data.readUInt32LE(12), json = JSON.parse(data.toString('utf8', 20, 20 + length))
  const clean = v => { if (v && typeof v === 'object') { delete v.extras; for (const k in v) clean(v[k]) } }
  clean(json)
  for (const kind of ['nodes', 'meshes', 'images', 'textures', 'samplers', 'scenes', 'accessors', 'bufferViews', 'animations', 'cameras', 'skins']) for (const v of json[kind] || []) delete v.name
  for (const m of json.materials || []) m.name = [...new Set(m.name?.match(keep) || [])].join(' ')
  json.asset = { version: '2.0' }
  let text = Buffer.from(JSON.stringify(json))
  text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)])
  const head = Buffer.alloc(20), rest = data.subarray(20 + length)
  data.copy(head, 0, 0, 8)
  head.writeUInt32LE(20 + text.length + rest.length, 8)
  head.writeUInt32LE(text.length, 12)
  head.write('JSON', 16)
  return Buffer.concat([head, text, rest])
}

/** 只保留固定日照那一层反射光。画面与完整版的默认时刻相同，体积约少三成。 */
export function fixedSun(set) {
  const i = set.suns?.findIndex(d => d.every((v, k) => Math.abs(v - set.home.at[k]) < 1e-6)) ?? -1
  if (i < 0) return { set, layer: null }
  const tex = Object.fromEntries(Object.entries(set.tex).map(([k, t]) => [k, t.layers ? { ...t, layers: 1 } : t]))
  return { set: { ...set, suns: [set.home.at], tex }, layer: i }
}

async function oneLayer(from, to, { w, h }, layer) {
  const size = w * h * 4, start = layer * size
  let at = 0
  await pipeline(createReadStream(from), createGunzip(), async function* (source) {
    for await (const chunk of source) {
      const a = Math.max(0, start - at), b = Math.min(chunk.length, start + size - at)
      if (b > a) yield chunk.subarray(a, b)
      at += chunk.length
    }
  }, createGzip({ level: 6 }), createWriteStream(to))
}

/** 从客户页面出发，找出真正用到的程序文件。 */
export async function pageFiles() {
  const disk = new Map([...programFiles].map(([url, file]) => [url.slice(1), path.join(repo, file)]))
  for (const name of ['page.js', 'page.css', 'review-page.js']) disk.set('src/share/' + name, path.join(repo, 'src/share', name))
  const found = new Map(), queue = ['src/share/page.js', 'src/share/page.css', 'src/style.css']
  while (queue.length) {
    const url = queue.pop()
    if (found.has(url)) continue
    if (!disk.has(url)) throw Error(`页面引用了没有登记的文件：${url}`)
    const text = await readFile(disk.get(url), 'utf8')
    found.set(url, text)
    if (url.endsWith('.js')) for (const [, name] of text.matchAll(/new Worker\(new URL\('([^']+)'/g)) queue.push(path.posix.join(path.posix.dirname(url), name))
    if (url.endsWith('.js')) for (const [, name] of text.matchAll(/(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w*{][^'"]*?from\s*)?['"]([^'"\n]+)['"]/g))
      queue.push(name === 'three' ? 'vendor/three.module.js' : name.startsWith('three/addons/') ? 'vendor/addons/' + name.slice(13) : path.posix.join(path.posix.dirname(url), name))
  }
  return found
}

/** 这次打包的验收期限，0 表示不验收。没写时：更新沿用原来的，客户项目默认 7 天，自己的项目默认不验收。 */
export function reviewDaysFor(root, asked, old) {
  const days = asked ?? (old ? old.review?.days ?? 0 : hubOf(root) === root ? 0 : REVIEW_DAYS)
  if (!Number.isInteger(days) || days < 0 || days > 60) throw Error('验收期限须是 0 到 60 之间的整数天，0 表示不需要验收。')
  return days
}
/** 客户最多可以提几次修改。没写时用客户档案里设的次数，再没有就沿用这条链接原来的，都没有就是 1 次。 */
export async function revisionsFor(root, asked, old) {
  return revisionsOf(asked ?? (await clientOf(root))?.revisions ?? old?.review?.revisions ?? REVISIONS)
}
const designDigest = (content, days, terms, revisions) => createHash('sha256').update(JSON.stringify([content, days, terms, revisions])).digest('hex')
const versionOf = digest => new Date().toISOString().replace(/\D/g, '') + '-' + digest.slice(0, 8)
/** 还没上传的包可以直接改修改次数，不必重新打包。约定里的次数跟着变，所以算新版本。 */
export async function changeRevisions(root, card, revisions) {
  const { review } = card
  if (!review?.content) throw Error('这个分享包不带验收，或是旧版本打的包，请重新 pack。')
  revisionsOf(revisions)
  if (review.revisions === revisions) return card
  const terms = await termsFor(root, { title: review.title, days: review.days, revisions }), digest = designDigest(review.content, review.days, terms, revisions)
  return { ...card, review: { ...review, version: versionOf(digest), digest, revisions, terms } }
}
/** 约定的文字。主项目的 private/share/terms.txt 每行一条，可以换掉默认内容。 */
export async function termsFor(root, { title, days, revisions }) {
  const own = await readFile(path.join(hubOf(root), 'private', 'share', 'terms.txt'), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e })
  const lines = own.split('\n').map(t => t.trim()).filter(Boolean)
  if (lines.length > 20 || lines.some(t => t.length > 600)) throw Error('private/share/terms.txt 最多 20 条，每条最多 600 字。')
  return fillTerms(lines.length ? lines : TERMS, { title, days, revisions })
}

/** update 填已有编号时更新那个链接：编号不变，没写 days 就沿用原来的到期时间。renew 为 true 时即使内容没变也要客户重新验收。 */
export async function packShare(root, { zones, title = '设计方案', days, sun = false, say = () => {}, convert, update, reviewDays, revisions, renew = false }) {
  const all = path.join(root, 'private', 'share')
  if (update !== undefined && !/^[\w-]{22}$/.test(update)) throw Error('分享编号无效。')
  const old = update && await readJson(path.join(all, update, 'share.json')).catch(() => { throw Error('本机没有这个分享包的清单，无法更新。') })
  const expires = old && days === undefined ? old.expires : new Date(Date.now() + (days ??= 14) * 864e5).toISOString()
  if (days !== undefined && !(days > 0 && days <= 365)) throw Error('有效天数须在 1 到 365 之间。')
  const asks = reviewDaysFor(root, reviewDays, old), rounds = await revisionsFor(root, revisions, old)
  const photo = path.join(root, 'private', 'photo-walk')
  const [project, manifest] = await Promise.all([readJson(path.join(root, 'private', 'project.json')), readJson(path.join(photo, 'manifest.json'))])
  const sets = zones.map(z => { const s = manifest.sets.find(s => s.id === z); if (!s) throw Error(`${z} 还没有照片级画面。`); return s })
  const rooms = new Set(sets.flatMap(s => Object.keys(s.rooms)))
  const client = clientProject(project, rooms, { title, sun })
  const id = update || randomBytes(16).toString('base64url'), home = path.join(all, update ? '.' + randomBytes(6).toString('hex') : id)
  // 浏览器会把文件存七天。更新时换一个目录，新旧文件不会混用。
  const base = update ? randomBytes(4).toString('hex') + '/' : ''
  const files = {}, put = async (plain, data, zip = false) => {
    const name = plain === 'index.html' ? plain : base + plain
    await mkdir(path.dirname(path.join(home, name)), { recursive: true })
    await writeFile(path.join(home, name), zip ? gzipSync(data) : data)
    files[name] = zip ? 'gzip' : ''
  }
  // 已压缩的贴图原样使用。磁盘支持时只建引用，不多占空间。
  const share = async file => { await cloneFiles(path.join(photo, file), path.join(home, base, 'photo', file)); files[base + 'photo/' + file] = '' }
  try {
    await mkdir(path.join(home, base, 'photo'), { recursive: true })
    for (const [name, text] of await pageFiles()) await put(name, text, true)
    const mirrors = sets.flatMap(s => Object.values(s.rooms).map(r => r.mirror?.[1])).filter(Boolean).map(RegExp.escape ?? (t => t.replace(/[^\w一-龥]/g, '\\$&')))
    const keep = new RegExp(['brass', 'glass', 'cristal', '亚麻', 'foliage', '[叶瓣枫草]', '灌木', 'maple', ...mirrors].join('|'), 'gi')
    const out = [], first = []
    for (const original of sets) {
      const { set, layer } = sun ? { set: original, layer: null } : fixedSun(original)
      const { sign, bakedAt, ...shown } = set
      // 日照固定时全部压缩。要让客户拖动日照，就得带上各方向的反射光，仍用原来的格式。
      if (layer !== null && set.lm && set.groups) {
        const made = await compactSet(shown, { start: client.share.start, layer, convert, read: f => readFile(path.join(photo, f)), clean: d => plainGlb(d, keep), put: (n, d) => { if (files[base + 'photo/' + n] !== undefined) throw Error('文件重名：' + n); return put('photo/' + n, d) } })
        out.push(made.set)
        // 其他楼层走到时才下载，不算进门前要等的。
        if (client.share.start in set.rooms) first.push(...made.first.map(n => 'photo/' + n))
        say(`${set.id} 已压缩`)
        continue
      }
      out.push(shown)
      for (const name of (await readdir(photo)).filter(n => n.startsWith(set.id + '_') && n.endsWith('.glb'))) await put('photo/' + name, plainGlb(await readFile(path.join(photo, name)), keep), true)
      for (const t of Object.values(original.tex)) {
        if (t.layers && layer !== null) { await oneLayer(path.join(photo, t.file), path.join(home, base, 'photo', t.file), t, layer); files[base + 'photo/' + t.file] = '' }
        else await share(t.file)
      }
      say(`${set.id} 已整理`)
    }
    await share(manifest.lut.file)
    await put('photo/manifest.json', JSON.stringify({ version: manifest.version, lut: manifest.lut, sets: out }), true)
    client.share.floors = Object.fromEntries(sets.flatMap(s => Object.keys(s.rooms).map(r => [r, s.id])))
    client.share.bytes = Object.fromEntries(await Promise.all(Object.keys(files).filter(f => f.startsWith(base + 'photo/')).map(async f => [f.slice(base.length), (await stat(path.join(home, f))).size])))
    // 进门前要等的文件；没有分批时就是全部。
    client.share.first = first.length === 0 || out.some(s => !s.packed) ? Object.keys(client.share.bytes) : ['photo/' + manifest.lut.file, ...first]
    await put('project.json', JSON.stringify(client), true)
    const html = (await readFile(path.join(repo, 'src/share/index.html'), 'utf8')).replaceAll('"./', '"./' + base).replace('<body class="share">', asks ? '<body class="share" data-review>' : '<body class="share">')
    await put('index.html', html)
    const policy = securityHeaders(html)['Content-Security-Policy'].replace(/ https:\/\/[^\s;]+/g, '')
    const card = { version: 1, expires, policy, files }
    if (asks) {
      const terms = await termsFor(root, { title, days: asks, revisions: rounds }), book = path.join(all, 'reviews', id + '.json')
      // 版本号认内容：设计、约定或期限变了，客户要重新确认；原样重新打包则不用。
      const sum = createHash('sha256')
      for (const f of Object.keys(files).filter(f => f.startsWith(base + 'photo/') || f === base + 'project.json').sort()) sum.update(f.slice(base.length)).update(await readFile(path.join(home, f)))
      const content = sum.digest('hex'), digest = designDigest(content, asks, terms, rounds), same = !renew && old?.review?.digest === digest
      const { token = randomBytes(32).toString('base64url'), ...kept } = await readJson(book).catch(e => { if (e.code === 'ENOENT') return {}; throw e })
      await mkdir(path.dirname(book), { recursive: true })
      await writeFile(book, JSON.stringify({ token, records: [], ...kept }, null, 1), { mode: 0o600 })
      card.review = { version: same ? old.review.version : versionOf(digest), content, digest, title, days: asks, revisions: rounds, terms,
        ...(same && old.review.from && { from: old.review.from }), reader: createHash('sha256').update(token).digest('hex') }
    }
    await writeFile(path.join(home, 'share.json'), JSON.stringify(card))
    if (update) {
      // 旧文件等新文件上传完再删，清单先记在本机。
      const before = await readJson(path.join(all, id, 'stale.json')).catch(() => [])
      await writeFile(path.join(home, 'stale.json'), JSON.stringify([...new Set([...before, ...Object.keys(old.files)])].filter(f => !(f in files))))
      await rm(path.join(all, id), { recursive: true, force: true })
      await rename(home, path.join(all, id))
    }
    const size = names => names.reduce((sum, n) => sum + client.share.bytes[n], 0)
    return { id, folder: path.join(all, id), expires: card.expires, bytes: size(Object.keys(client.share.bytes)), first: size(client.share.first), reviewDays: asks, ...(asks && { revisions: rounds }) }
  } catch (e) { await rm(home, { recursive: true, force: true }); throw e }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [root, zones, ...flags] = process.argv.slice(2), value = name => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
  if (!root || !zones) { console.error('用法：npm run share:pack -- <项目目录> <楼层,楼层> [--title=名称] [--days=14] [--sun] [--review=验收天数] [--revisions=修改次数] [--update=已有编号]'); process.exit(1) }
  await packShare(path.resolve(root), { zones: zones.split(','), title: value('title'), days: value('days') === undefined ? undefined : Number(value('days')), update: value('update'), reviewDays: value('review') === undefined ? undefined : Number(value('review')), revisions: value('revisions') === undefined ? undefined : Number(value('revisions')), sun: flags.includes('--sun'), say: console.log })
    .then(r => console.log(`分享包 ${r.id}\n${r.folder}\n先载入 ${Math.round(r.first / 1e6)} MB，共 ${Math.round(r.bytes / 1e6)} MB，${r.expires.slice(0, 10)} 到期`), e => { console.error(e.message); process.exitCode = 1 })
}
