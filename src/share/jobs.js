// 客户链接的打包、上传和撤销任务，供 MCP 调用。每次只跑一个，在独立进程里执行，调用方断开也不会中断。
// 目的地、链接记录和进度都存在 private/share/，不含登录信息。
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readdir, rename, rm, stat } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { allProjects, hubOf, updateClient } from '../clients.js'
import { currentJob, publicJob, readJson, runJob, startJob, toolEnv, waitJob, writeJson } from '../render/background.js'
import { photoStatus } from '../render/photo-jobs.js'
import { changeRevisions, clientProject, packShare, reviewDaysFor, revisionsFor, termsFor } from './pack.js'
import { createPreview } from './preview.js'
import { pushShare, putCard, revokeShare } from './publish.js'
import { REVIEW_API, readName, verdict } from './review.js'

const home = root => path.join(root, 'private', 'share')
const at = (root, name) => path.join(home(root), name)
const now = () => new Date().toISOString()
const mb = bytes => Math.round(bytes / 1e6)
const ID = /^[\w-]{22}$/
const linkOf = (place, id) => place.site ? `${place.site}/s/${id}/` : null
const DAY = 864e5, SOON = 3
// 目的地属于使用者的账号，所有客户共用主项目里的一份。
const settingsOf = root => readJson(at(hubOf(root), 'settings.json'), {})
/** 还在线上的链接一直用上传时的桶和域名，改了设置也不受影响。last 为 true 时，不在线上的也用上次的，便于收尾。 */
async function placeOf(root, id, last = false) {
  const [settings, records] = await Promise.all([settingsOf(root), readJson(at(root, 'links.json'), {})]), { bucket, site, pushed, revoked = '' } = records[id] || {}
  return bucket && (last || pushed && !(revoked > pushed)) ? { bucket, site } : settings
}

/** 上传目的地与客户看到的网址。只存在本机。 */
export async function setupShare(root, { bucket, site }) {
  const old = await settingsOf(root)
  if (bucket !== undefined && !/^[\w-]{1,64}:[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw Error('目的地须写成 wrangler:<桶名> 或 <rclone 远端>:<桶名>。')
  if (site !== undefined) {
    const url = URL.canParse(site) && new URL(site)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('网址只写 https 域名，例如 https://view.example.com。')
    site = url.origin
  }
  const settings = { ...old, ...(bucket && { bucket }), ...(site && { site }) }
  if (old.bucket && (settings.bucket !== old.bucket || settings.site !== old.site)) for (const p of await allProjects(root)) {
    const all = await readJson(at(p.root, 'links.json'), {})
    const before = Object.values(all).filter(r => (r.pushed || r.sending) && !r.bucket)
    if (!before.length) continue
    for (const r of before) Object.assign(r, { bucket: old.bucket, site: old.site })
    await writeJson(at(p.root, 'links.json'), all)
  }
  await writeJson(at(hubOf(root), 'settings.json'), settings)
  return settings
}

/** 上传工具是否装好并登录。不返回账户信息。 */
export async function checkShare(root) {
  const { bucket, site } = await settingsOf(root)
  if (!bucket) return { ready: false, reason: '还没有设置目的地，请先用 setup 填写 bucket 和 site。' }
  const direct = bucket.startsWith('wrangler:'), name = direct ? 'wrangler' : 'rclone'
  const args = direct ? ['whoami'] : ['listremotes']
  const env = await toolEnv()
  const { error, text } = await new Promise(done => execFile(direct ? process.env.WRANGLER || name : name, args, { env, cwd: tmpdir(), timeout: 40000 }, (error, out, err) => done({ error, text: `${out}${err}` })))
  if (error?.code === 'ENOENT') return { ready: false, tool: name, reason: direct ? '没有找到 wrangler。请用户安装：npm install -g wrangler，再运行 wrangler login。' : '没有找到 rclone，请用户先安装。' }
  if (error?.killed) return { ready: false, tool: name, reason: name + ' 没有及时回应，请检查网络后重试。' }
  if (direct && (error || /not authenticated|not logged in/i.test(text))) return { ready: false, tool: name, reason: 'wrangler 没有登录。请用户自己在终端运行 wrangler login。' }
  if (!direct && (error || !text.split('\n').includes(bucket.split(':')[0] + ':'))) return { ready: false, tool: name, reason: `rclone 里没有名为 ${bucket.split(':')[0]} 的远端。` }
  return { ready: Boolean(site), tool: name, bucket, site: site || null, ...(!site && { reason: '还没有设置客户网址 site。' }) }
}

export const shareJob = (root, seconds) => waitJob(home(root), seconds)

const bookOf = (root, id) => readJson(at(root, `reviews/${id}.json`), null)
/** 一条链接的验收情况。rounds 是上传过的各个版本，每个版本单独计算。没有上传过带验收的版本时返回 null。 */
async function reviewOf(root, id, { rounds = [], reviewSynced } = {}, ends) {
  if (!rounds.length) return null
  const { records = [] } = await bookOf(root, id) || {}, current = rounds.at(-1)
  const seen = (round, last) => {
    const events = records.filter(r => r.event?.design === round.version).map(r => ({ ...readName(r.key.split('/')[1].slice(0, -5)), event: r.event })).filter(e => e.type)
    const result = verdict(round, events, Date.now(), Date.parse(round.closed || (last ? ends : '')) || Infinity), iso = t => t ? new Date(t).toISOString() : null
    const accept = events.find(e => e.type === 'accept')
    return { version: round.version, days: round.days, pushed: round.pushed, state: result.state, start: iso(result.start), deadline: iso(result.deadline), at: iso(result.at), ...(accept && { name: accept.event.name, receipt: accept.random.slice(0, 10).toUpperCase() }),
      feedback: events.filter(e => e.type === 'feedback').flatMap(e => (e.event.notes || [e.event]).map(n => ({ time: iso(e.time), name: e.event.name, room: n.room, roomName: n.roomName, text: n.text, ...(n.view && { view: n.view }) }))) }
  }
  return { ...seen(current, true), synced: reviewSynced || null,
    // 旧版链接没有次数限制。
    ...(Number.isInteger(current.revisions) && { revisions: { limit: current.revisions, used: records.filter(r => r.event?.type === 'feedback').length } }), earlier: rounds.slice(0, -1).map(r => seen(r, false)).reverse() }
}

/** 完整的验收证据，含 IP 和设备信息。只给本机页面保存用，不经 MCP 返回。 */
export async function evidence(root, id) {
  if (!ID.test(id || '')) throw Error('分享编号无效。')
  const record = (await readJson(at(root, 'links.json'), {}))[id], book = await bookOf(root, id)
  if (!record || !book?.records?.length) throw Error('这个链接还没有验收记录。')
  return { link: id, title: record.title, site: record.site || null, synced: record.reviewSynced || null, rounds: record.rounds || [], result: await reviewOf(root, id, record, record.liveExpires), records: book.records }
}

/** 一个项目里的全部链接，包括已经清理、只剩记录的。 */
async function linksOf(root) {
  const [settings, records, names] = await Promise.all([settingsOf(root), readJson(at(root, 'links.json'), {}), readdir(home(root)).catch(() => [])])
  const links = [], now = Date.now()
  for (const id of new Set([...names, ...Object.keys(records)].filter(n => ID.test(n)))) {
    const card = await readJson(at(root, id + '/share.json'), null), known = records[id]
    const { title = null, zones = [], packed = '', pushed = '', revoked = '', cleaned = '', liveExpires } = known || {}
    if (!card && !known) continue
    const online = Boolean(pushed) && !(revoked > pushed), fresh = packed > pushed && packed > revoked, ends = online ? liveExpires || card?.expires : card?.expires || liveExpires
    const over = !(Date.parse(ends) > now)
    const state = !known ? 'unknown' : cleaned ? 'cleaned' : !card ? 'missing' : revoked > pushed && !fresh ? 'revoked' : over ? 'expired' : !online ? 'packed' : packed > pushed ? 'update_ready' : 'live'
    const daysLeft = ['live', 'update_ready'].includes(state) ? Math.ceil((Date.parse(ends) - now) / DAY) : null
    links.push({ id, title, zones, state, url: linkOf(known?.bucket && known.pushed ? known : settings, id), expires: ends || null, daysLeft, packed: packed || null, pushed: pushed || null, revoked: revoked || null, ...(cleaned && { cleaned }), review: await reviewOf(root, id, known, known?.revoked > pushed ? known.revoked : ends),
      // 已到期但另有一份还没上传的新包时，不能当垃圾清掉。
      // 还没上传的包可以改修改次数。
      ...(card?.review?.content && fresh && { draftRevisions: card.review.revisions }),
      canExtend: Boolean(card) && online && !fresh, canClean: Boolean(card) && (state === 'revoked' || state === 'expired' && !(fresh && Date.parse(card.expires) > now)) })
  }
  return links.sort((a, b) => String(b.packed).localeCompare(String(a.packed)))
}

export async function shareStatus(root) {
  const [settings, links, manifest, photo] = await Promise.all([settingsOf(root), linksOf(root),
    readJson(path.join(root, 'private', 'photo-walk', 'manifest.json'), { sets: [] }), photoStatus(root).catch(() => ({ zones: [] }))])
  return { settings: { bucket: settings.bucket || null, site: settings.site || null }, links,
    zones: manifest.sets.map(s => ({ id: s.id, rooms: Object.keys(s.rooms), photo: photo.zones.find(z => z.id === s.id)?.state || 'unknown' })), job: publicJob(await currentJob(home(root))) }
}

const sizeOf = async folder => {
  const files = (await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])).filter(e => e.isFile())
  return (await Promise.all(files.map(e => stat(path.join(e.parentPath, e.name)).then(s => s.size, () => 0)))).reduce((a, b) => a + b, 0)
}

/** 链接台账：主项目和所有客户的链接放在一起，并列出要处理的事。 */
export async function ledger(root) {
  const links = [], jobs = []
  for (const p of await allProjects(root)) {
    const job = publicJob(await currentJob(home(p.root)))
    if (job) jobs.push({ client: p.id, ...job })
    for (const link of await linksOf(p.root)) links.push({ client: p.id, clientName: p.name, ...link, ...(link.canClean && { mb: mb(await sizeOf(at(p.root, link.id))) }) })
  }
  const line = (l, text) => ({ client: l.client, clientName: l.clientName, id: l.id, title: l.title, text })
  return { links, jobs, reminders: [
    ...links.filter(l => l.daysLeft !== null && l.daysLeft <= SOON).sort((a, b) => a.daysLeft - b.daysLeft).map(l => line(l, `还有 ${l.daysLeft} 天到期，需要时请延期`)),
    ...links.flatMap(l => {
      const r = l.review
      if (!r || !['live', 'update_ready', 'expired'].includes(l.state)) return []
      if (r.state === 'changes') return line(l, `客户提了 ${r.feedback.length} 条修改意见` + (r.revisions ? `，修改次数已用 ${r.revisions.used}/${r.revisions.limit}` : ''))
      if (r.state === 'stopped') return line(l, '验收期没走完链接就到期了，不能算自动通过，请延期')
      if (r.state === 'reviewing' && Date.parse(r.deadline) > Date.parse(l.expires)) return line(l, '链接会在验收期结束前到期，请先延期')
      if (r.state === 'waiting' && l.state !== 'expired' && Date.now() - Date.parse(r.pushed) > SOON * DAY) return line(l, '客户还没有同意约定，验收期没有开始，请联系客户')
      return []
    }),
    ...links.filter(l => l.canClean).map(l => line(l, (l.state === 'expired' ? '已到期' : '已撤销') + `，文件还占 ${l.mb} MB，可以清理`))
  ] }
}

const cardOf = async (root, id) => {
  if (!ID.test(id || '')) throw Error('分享编号无效，请从 status 的 links 里取。')
  const card = await readJson(at(root, id + '/share.json'), null)
  if (!card) throw Error('本机没有这个分享包。')
  return card
}

/** 修改次数记在客户档案里，下次打包继续用。 */
const rememberRevisions = async (root, revisions) => { if (revisions !== undefined && hubOf(root) !== root) await updateClient(root, path.basename(root), { revisions }) }
/** 上传前改这个分享包的修改次数。已经上传的版本客户已同意过，不能改，须重新打包。 */
export async function setRevisions(root, { id, revisions }) {
  const card = await cardOf(root, id), { pushed = '', packed = '' } = (await readJson(at(root, 'links.json'), {}))[id] || {}
  if ((await currentJob(home(root)))?.state === 'running') throw Error('正在处理链接，请等当前任务完成。')
  if (!(packed > pushed)) throw Error('这一版已经上传，客户看到的次数不能直接改。请重新 pack 并写明 revisions，再上传。')
  const next = await changeRevisions(root, card, revisions)
  if (next !== card) await writeJson(at(root, id + '/share.json'), next)
  await rememberRevisions(root, revisions)
  return { id, revisions: next.review.revisions, terms: next.review.terms, note: '只改了本机的分享包，上传后对客户生效。' }
}

/** 打包前先看客户会看到什么。 */
export async function planPack(root, { zones, title = '设计方案', days, sun = false, id, reviewDays, revisions }) {
  const before = id === undefined ? undefined : await cardOf(root, id), asks = reviewDaysFor(root, reviewDays, before), most = await revisionsFor(root, revisions, before)
  if (days !== undefined && !(days > 0 && days <= 365)) throw Error('有效天数须在 1 到 365 之间。')
  const { zones: known } = await shareStatus(root)
  const picked = zones.map(z => known.find(k => k.id === z) || (() => { throw Error(`${z} 还没有照片级画面。可分享的楼层：${known.map(k => k.id).join('、') || '无'}。`) })())
  const project = await readJson(path.join(root, 'private', 'project.json'), null)
  if (!project) throw Error('还没有个人项目。')
  const client = clientProject(project, new Set(picked.flatMap(z => z.rooms)), { title, sun })
  const old = picked.filter(z => z.photo !== 'ready').map(z => z.id)
  return { title, zones, clientSees: client.rooms.map(r => r.name), startRoom: client.rooms.find(r => r.id === client.share.start).name, sun,
    review: asks ? { days: asks, revisions: most, terms: await termsFor(root, { title, days: asks, revisions: most }), note: '修改次数在上传前可以改，用完后客户只能验收。客户要先同意这些约定才能进入。到期没有回应记为自动通过，是否有效还取决于双方事先的约定。' } : null,
    ...(old.length && { warning: `${old.join('、')} 的照片级画面不是最新或无法确认，客户看到的可能与当前设计不同。` }) }
}

export async function planPush(root, id) {
  const card = await cardOf(root, id), settings = await placeOf(root, id)
  if (!settings.bucket || !settings.site) throw Error('还没有设置目的地，请先用 setup 填写 bucket 和 site。')
  let bytes = 0
  for (const name of Object.keys(card.files)) bytes += (await stat(at(root, `${id}/${name}`)).catch(() => { throw Error('本机这个分享包的文件不全，请带上原编号 id 重新 pack 后再上传。') })).size
  return { id, bucket: settings.bucket, url: linkOf(settings, id), expires: card.expires, files: Object.keys(card.files).length, mb: mb(bytes), review: card.review ? { days: card.review.days, revisions: card.review.revisions ?? null } : null, note: '没有密码，拿到链接的人都能看。' + (card.review ? '客户须先同意约定，验收期从同意时开始。' : '') }
}

export async function planRevoke(root, id) {
  await cardOf(root, id)
  const settings = await placeOf(root, id, true)
  if (!settings.bucket) throw Error('还没有设置目的地，请先用 setup 填写 bucket。')
  return { id, bucket: settings.bucket, url: linkOf(settings, id), note: '撤销后链接立即失效，并删除线上文件。已经下载到客户浏览器里的画面无法收回。' }
}

const linkIn = async (root, id) => {
  await cardOf(root, id)
  return (await linksOf(root)).find(l => l.id === id)
}

/** 延期从原到期时间算起；已经到期的从现在算起。 */
export async function planExtend(root, { id, days }) {
  if (!(Number.isInteger(days) && days > 0 && days <= 365)) throw Error('延长天数须是 1 到 365 之间的整数。')
  const link = await linkIn(root, id)
  if (link.state === 'update_ready' || link.state === 'expired' && !link.canExtend) throw Error('这个链接有一份还没上传的新包。请带上新的有效天数重新 pack，再 publish。')
  if (!link.canExtend) throw Error('这个链接不在线上，不能延期。请重新打包并上传。')
  const until = Math.max(Date.now(), Date.parse(link.expires)) + days * DAY
  if (until > Date.now() + 365 * DAY) throw Error('到期时间不能超过一年以后。')
  return { id, title: link.title, url: link.url, from: link.expires, expires: new Date(until).toISOString(), note: '网址和画面不变，只改到期时间。' }
}

/** 清理已到期或已撤销的链接：删掉线上文件和本机的分享包，台账里的记录留着。设计和照片级画面不动。 */
export async function planClean(root, { ids }) {
  const links = await linksOf(root), picked = ids?.length ? [...new Set(ids)].map(id => links.find(l => l.id === id) || (() => { throw Error('没有编号为 ' + id + ' 的链接。') })()) : links.filter(l => l.canClean)
  const bad = picked.filter(l => !l.canClean)
  if (bad.length) throw Error(`「${bad[0].title || bad[0].id}」还没有到期或撤销，不能清理。`)
  if (!picked.length) throw Error('没有需要清理的链接。')
  return { links: await Promise.all(picked.map(async l => ({ id: l.id, title: l.title, state: l.state, expires: l.expires, mb: mb(await sizeOf(at(root, l.id))) }))),
    note: '删除后这些网址不能再恢复，要再发给客户就得重新打包，网址也会变。设计和照片级画面不受影响。' }
}

/** 哪些链接可能有新的验收记录。撤销后也能取，所以最后一次取回早于撤销的也算。 */
async function planSync(root, { ids } = {}) {
  const records = await readJson(at(root, 'links.json'), {}), stopped = r => r.rounds?.at(-1).closed
  const picked = Object.keys(records).filter(id => ID.test(id) && records[id].rounds?.length && records[id].site && (ids?.length ? ids.includes(id) : !stopped(records[id]) || !(records[id].reviewSynced > stopped(records[id]))))
  if (!picked.length) throw Error('没有需要取回验收记录的链接。')
  return picked
}

/** 从线上取回一条链接的全部验收记录。只增加，不删改本机已有的。返回新增的记录。 */
async function pullReview(root, id) {
  const { site } = (await readJson(at(root, 'links.json'), {}))[id], book = await bookOf(root, id)
  if (!book?.token) throw Error('本机没有这个链接的取记录钥匙。')
  const all = []
  for (let after = '', more = true; more;) {
    const res = await fetch(`${site}/s/${id}/review/records?after=${encodeURIComponent(after)}`, { headers: { Authorization: 'Bearer ' + book.token }, signal: AbortSignal.timeout(20000) }).catch(() => { throw Error('没能连上线上的访问程序，请检查网络后重试。') })
    if (!res.ok) throw Error(`线上没有返回验收记录（${res.status}）。`)
    const page = await res.json()
    all.push(...page.records.filter(r => r.event && readName(r.key.split('/')[1]?.slice(0, -5) || '')))
    after = page.records.at(-1)?.key || ''
    more = page.more && Boolean(after)
  }
  const known = new Set(book.records.map(r => r.key)), fresh = all.filter(r => !known.has(r.key))
  if (fresh.length) await writeJson(at(root, `reviews/${id}.json`), { ...book, records: [...book.records, ...fresh].sort((a, b) => a.key < b.key ? -1 : 1) })
  return fresh
}

/** action 为 pack、push、extend、revoke、clean 或 sync（取回验收记录）。立即返回，进度用 shareJob 查询。 */
export async function startShare(root, action, input) {
  await ({ pack: () => planPack(root, input), push: () => planPush(root, input.id), revoke: () => planRevoke(root, input.id), extend: () => planExtend(root, input), clean: () => planClean(root, input), sync: () => planSync(root, input) })[action]()
  return startJob(home(root), import.meta.filename, root, action, input)
}

/** 真正打开一次链接，确认线上状态。网络不通时只说明没查到。 */
async function online(url, wanted) {
  for (let i = 0; i < 3; i++) {
    const status = await fetch(url, { signal: AbortSignal.timeout(10000) }).then(async r => { await r.body?.cancel(); return r.status }, () => 0)
    if (status === wanted) return true
    if (!status) return null
    if (i === 2) return false
    await new Promise(r => setTimeout(r, 2000))
  }
}

async function work(root, { action, input }, say) {
  const record = async (id, fields) => { const all = await readJson(at(root, 'links.json'), {}); all[id] = { ...all[id], ...fields }; await writeJson(at(root, 'links.json'), all) }
  if (action === 'pack') {
    const settings = await settingsOf(root)
    say('正在打包和压缩')
    const { zones, title, days, sun, id: update, reviewDays, revisions } = input, { pushed, revoked } = (await readJson(at(root, 'links.json'), {}))[update] || {}
    const made = await packShare(root, { zones, title, days, sun, update, say, reviewDays, revisions, renew: revoked > pushed })
    await rememberRevisions(root, revisions)
    await record(made.id, { title: title || '设计方案', zones, packed: now() })
    return { id: made.id, expires: made.expires, firstMb: mb(made.first), totalMb: mb(made.bytes), url: linkOf(update ? await placeOf(root, update) : settings, made.id), reviewDays: made.reviewDays, revisions: made.revisions, online: false, next: '先用 preview 在本机查看，用户同意后再 publish。' }
  }
  // 停止提供某个版本时记下时间，之后不再计算它的验收期。
  // 链接早已到期的，以到期时间为准。
  const endOf = expires => new Date(Math.min(Date.now(), Date.parse(expires) || Infinity)).toISOString()
  const closeRound = async id => { const { rounds, liveExpires } = (await readJson(at(root, 'links.json'), {}))[id] || {}; if (rounds?.length && !rounds.at(-1).closed) { rounds.at(-1).closed = endOf(liveExpires); await record(id, { rounds }) } }
  const pull = async id => { const time = now(), fresh = await pullReview(root, id); await record(id, { reviewSynced: time }); return fresh }
  if (action === 'sync') {
    const news = [], failed = []
    for (const id of await planSync(root, input)) {
      say('正在取回验收记录')
      const { title } = (await readJson(at(root, 'links.json'), {}))[id]
      try { for (const { event } of await pull(id)) news.push({ id, title, type: event.type, time: event.time, ...(event.name && { name: event.name }), ...(event.type === 'feedback' && { roomName: event.roomName, text: event.text }) }) } catch (e) { failed.push({ id, title, error: e.message }) }
    }
    if (failed.length && !news.length) throw Error(failed[0].error)
    return { news, failed }
  }
  if (action === 'clean') {
    // 执行前再核对一次，期间被延期或重新打包的不会误删。
    const { links } = await planClean(root, input), records = await readJson(at(root, 'links.json'), {})
    for (const [i, { id, title, mb: size }] of links.entries()) {
      say(`正在清理 ${i + 1} / ${links.length}`)
      const { pushed = '', sending = '', revoked = '' } = records[id] || {}, place = await placeOf(root, id, true)
      // 上传到一半失败的也可能在桶里留有文件。
      if ([pushed, sending].some(t => t && t > revoked)) { await revokeShare(root, id, place.bucket); await record(id, { revoked: now() }); await closeRound(id) }
      await rm(at(root, id), { recursive: true, force: true })
      await record(id, { cleaned: now(), title })
      links[i] = { id, title, mb: size }
    }
    return { cleaned: links, mb: links.reduce((sum, l) => sum + l.mb, 0) }
  }
  const { id } = input, settings = await placeOf(root, id, action === 'revoke'), url = linkOf(settings, id)
  if (action === 'extend') {
    const { expires } = await planExtend(root, input), card = await cardOf(root, id), { rounds, liveExpires } = (await readJson(at(root, 'links.json'), {}))[id] || {}
    // 验收期没走完链接就到期了：客户有一段时间打不开，恢复后重新给足天数。
    if (card.review && rounds?.length && Date.parse(liveExpires || card.expires) <= Date.now()) {
      say('正在取回验收记录')
      await pull(id)
      if ((await reviewOf(root, id, { rounds }, liveExpires || card.expires)).state === 'stopped') card.review.from = rounds.at(-1).from = now()
    }
    const next = at(root, `.extend-${id}.json`)
    say('正在延期')
    try {
      await writeJson(next, { ...card, expires })
      await putCard(id, settings.bucket, next)
      await rename(next, at(root, id + '/share.json'))
    } finally { await rm(next, { force: true }) }
    await record(id, { liveExpires: expires, ...(rounds && { rounds }) })
  } else if (action === 'push') {
    const { review, expires } = await cardOf(root, id)
    if (review) {
      const api = await fetch(settings.site + '/s/', { signal: AbortSignal.timeout(15000) }).then(async r => { await r.body?.cancel(); return r.headers.get('X-Share-Api') || '' }, () => null)
      if (api === null) throw Error('没能连上线上的访问程序，无法确认它是否支持验收。请检查网络后重试。')
      if (api !== REVIEW_API) throw Error('线上的访问程序版本太旧，不支持现在的验收规则，请先更新它（见说明的“更新访问程序”），或用 reviewDays: 0 重新打包成不带验收的链接。')
    }
    await record(id, { sending: now(), bucket: settings.bucket, site: settings.site })
    await pushShare(root, id, settings.bucket, say)
    const { rounds = [], liveExpires } = (await readJson(at(root, 'links.json'), {}))[id], last = rounds.at(-1), time = now()
    if (last && last.version !== review?.version) last.closed ??= endOf(liveExpires)
    if (review && (last?.version !== review.version || last.closed)) rounds.push({ version: review.version, days: review.days, ...(Number.isInteger(review.revisions) && { revisions: review.revisions }), ...(review.from && { from: review.from }), pushed: time })
    await record(id, { pushed: time, liveExpires: expires, ...(rounds.length && { rounds }) })
  } else { say('正在撤销'); await revokeShare(root, id, settings.bucket); await record(id, { revoked: now() }); await closeRound(id) }
  say('正在检查链接')
  const ok = url && await online(url, action === 'revoke' ? 404 : 200)
  return { id, url, ...(action === 'extend' && { expires: (await cardOf(root, id)).expires }), checked: ok ? (action === 'revoke' ? '链接已失效。' : '链接已能打开。') : ok === false ? '链接状态与预期不符，请在浏览器里核对。' : '没能从这台电脑访问链接，请在浏览器里核对。' }
}

const previews = new Map()
/** 在本机打开分享包，访问检查与线上相同。随调用它的程序一起关闭。 */
export async function previewShare(root, id) {
  await cardOf(root, id)
  if (!previews.has(root)) {
    const server = createPreview(root).listen(0, '127.0.0.1')
    await once(server, 'listening')
    server.unref()
    previews.set(root, server.address().port)
  }
  return { id, url: `http://127.0.0.1:${previews.get(root)}/s/${id}/`, note: '只有这台电脑能打开，MCP 断开后失效。' }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename && process.argv[2] === 'run') await runJob(process.argv[3], (job, say) => work(process.argv[4], job, say)).then(() => process.exit(0))
