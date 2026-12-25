// Cloudflare Worker：客户链接的唯一入口。R2 桶不公开，只有这里能读。
// 每个分享是一个文件夹 shares/<编号>/，share.json 写着到期时间和允许访问的文件。
// 带验收的链接要先同意约定，才能取设计资料和画面。每次同意、验收和提意见各存一个文件，在 reviews/<编号>/<版本>/，只增不改。
import { MOST_NOTES, REVIEW_API, eventName, readName, verdict } from './review.js'

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  glb: 'model/gltf-binary', bin: 'application/octet-stream' }
const base = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY', 'X-Share-Api': REVIEW_API }

// 不存在、写错和已到期说同一句话，不透露链接是否有过。
const gone = () => new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>链接不可用</title><body style="font:16px/1.7 system-ui;display:grid;place-items:center;min-height:90vh;margin:0 24px"><p>这个链接已失效或不存在，请联系设计师重新获取。</p></body></html>',
  { status: 404, headers: { ...base, 'Content-Type': TYPES.html, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } })

const reply = (status, data, extra) => new Response(JSON.stringify(data), { status, headers: { ...base, 'Content-Type': TYPES.json, 'Cache-Control': 'no-store', ...extra } })
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
const LOCKED = /^(?:[0-9a-f]{8}\/)?(?:project\.json|photo\/.+)$/
const MOST = 1000, BODY = 200000
const short = (value, limit) => typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, limit) : ''

/** 浏览器带来的同意凭据。只认这个版本里真实存在的那一条同意记录。 */
async function agreed(request, env, folder) {
  const name = /(?:^|;\s*)review=([\w-]{20,90})(?:;|$)/.exec(request.headers.get('Cookie') || '')?.[1]
  return name && readName(name)?.type === 'agree' && await env.SHARES.head(`${folder}${name}.json`) ? name : null
}

const eventsIn = async (env, folder) => (await env.SHARES.list({ prefix: folder, limit: MOST })).objects.map(o => readName(o.key.slice(folder.length, -5))).filter(Boolean)

async function review(request, env, id, share, url) {
  const plan = share.review, folder = `reviews/${id}/${plan.version}/`, mine = await agreed(request, env, folder)
  // 修改次数按整条链接算，设计更新后不清零。旧链接没有这个设置，不限次数。
  const limit = Number.isInteger(plan.revisions) ? plan.revisions : null, asked = async () => limit === null ? 0
    : (await env.SHARES.list({ prefix: `reviews/${id}/`, limit: MOST })).objects.filter(o => readName(o.key.split('/').pop().slice(0, -5))?.type === 'feedback').length
  const used = await asked(), about = { version: plan.version, title: plan.title, days: plan.days, terms: plan.terms, ...(limit !== null && { revisions: { limit, used } }) }
  const now = Date.now()
  const status = (events, extra) => {
    const { state, deadline, at } = verdict(plan, events, now, Date.parse(share.expires)), done = state === 'accepted' && events.find(e => e.type === 'accept')
    return { ...about, agreed: true, state, deadline, at, ...(done && { receipt: done.random.slice(0, 10).toUpperCase() }), ...extra }
  }
  if (request.method !== 'POST') return reply(200, mine ? status(await eventsIn(env, folder)) : { ...about, agreed: false })

  // 只接受这个页面自己发来的请求，别的网站不能替客户点。
  if (request.headers.get('Origin') !== url.origin || !/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return reply(403, { error: '请在原页面里操作。' })
  if (Number(request.headers.get('Content-Length')) > BODY) return reply(413, { error: '内容太长。' })
  const text = await request.text()
  let input = null
  try { if (text.length <= BODY) input = JSON.parse(text) } catch { /* handled below */ }
  if (!input || typeof input !== 'object') return reply(400, { error: '内容无法识别。' })
  if (input.version !== plan.version) return reply(409, { error: '设计已经更新，请刷新页面查看新版。' })
  const { action } = input
  if (!['agree', 'accept', 'feedback'].includes(action)) return reply(400, { error: '没有这个操作。' })
  if (action !== 'agree' && !mine) return reply(403, { error: '请刷新页面，先同意查看与验收约定。' })
  const events = await eventsIn(env, folder)
  if (action === 'agree' && mine || action === 'accept' && events.some(e => e.type === 'accept')) return reply(200, status(events))
  if (events.length >= MOST - 1) return reply(429, { error: '操作次数过多，请联系设计方。' })

  const name = short(input.name, 40), spot = n => ({ text: short(n?.text, 2000), room: short(n?.room, 64), roomName: short(n?.roomName, 40), ...(Array.isArray(n?.view) && n.view.length === 4 && n.view.every(Number.isFinite) && { view: n.view }) })
  const notes = (Array.isArray(input.notes) ? input.notes.slice(0, MOST_NOTES) : [input]).map(spot).filter(n => n.text)
  if (action === 'accept' && !name) return reply(400, { error: '请填写姓名。' })
  if (action === 'feedback' && limit !== null && used >= limit) return reply(409, { error: limit ? `${limit} 次修改机会已经用完，不能再提修改。如有问题请联系设计方。` : '这份设计不能在页面里提修改意见，请直接联系设计方。' })
  if (action === 'feedback' && !notes.length) return reply(400, { error: '请写下修改意见。' })
  const random = hex(crypto.getRandomValues(new Uint8Array(16))), key = eventName(now, action, random), ua = short(request.headers.get('User-Agent') || '', 400)
  const device = Object.fromEntries(['platform', 'languages', 'timezone', 'screen', 'ratio', 'touch', 'cores', 'gpu'].map(k => [k, short(input.device?.[k], 120)]))
  const { country, region, city, asOrganization } = request.cf || {}
  const event = { type: action, time: new Date(now).toISOString(), share: id, design: plan.version, digest: plan.digest, visitor: (await sha256(mine || key)).slice(0, 16),
    ip: request.headers.get('CF-Connecting-IP') || '', place: [country, region, city].filter(Boolean).join(' '), network: asOrganization || '', ua, device, fingerprint: (await sha256(ua + JSON.stringify(device))).slice(0, 32),
    // 同意时把看到的约定原文一起存下。
    ...(action === 'agree' ? { days: plan.days, terms: plan.terms, ...(limit !== null && { revisions: limit }) } : { name }),
    ...(action === 'feedback' && { notes, ...(limit !== null && { round: used + 1, revisions: limit }) }) }
  await env.SHARES.put(`${folder}${key}.json`, JSON.stringify(event))
  const age = Math.max(60, Math.min(34e6, Math.ceil((Date.parse(share.expires) - now) / 1000)))
  return reply(200, status([...events, readName(key)], { sent: true, ...(limit !== null && action === 'feedback' && { revisions: { limit, used: used + 1 } }) }), action === 'agree' && { 'Set-Cookie': `review=${key}; Path=/s/${id}/; Max-Age=${age}; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}` })
}

/** 设计方取回全部记录。凭打包时生成的钥匙，桶里只存它的摘要。到期和撤销后仍可取。 */
async function records(request, env, id, share, url) {
  const key = /^Bearer ([\w-]{43})$/.exec(request.headers.get('Authorization') || '')?.[1]
  if (!key || await sha256(key) !== share.review.reader) return gone()
  const page = await env.SHARES.list({ prefix: `reviews/${id}/`, limit: 100, startAfter: `reviews/${id}/` + short(url.searchParams.get('after') || '', 140) })
  const found = await Promise.all(page.objects.map(async o => ({ key: o.key.slice(`reviews/${id}/`.length), event: await (await env.SHARES.get(o.key))?.json().catch(() => null) })))
  return reply(200, { records: found, more: page.truncated })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), found = /^\/s\/([\w-]{22})(\/[\w./-]*)?$/.exec(url.pathname), read = request.method === 'GET' || request.method === 'HEAD'
    if (!read && !(request.method === 'POST' && found?.[2] === '/review')) return new Response(null, { status: 405, headers: { ...base, Allow: 'GET, HEAD' } })
    if (!found) return gone()
    const [, id, rest] = found, name = rest === '/' ? 'index.html' : rest?.slice(1)
    const card = await env.SHARES.get(`shares/${id}/share.json`)
    const share = card && await card.json().catch(() => null)
    if (share?.review && name === 'review/records' && read) return records(request, env, id, share, url)
    if (!share || !(Date.parse(share.expires) > Date.now())) return gone()
    if (share.review && name === 'review') return review(request, env, id, share, url)
    if (!read) return gone()
    if (!rest) return new Response(null, { status: 308, headers: { ...base, Location: `/s/${id}/` } })
    if (!Object.hasOwn(share.files, name)) return gone()
    if (share.review && LOCKED.test(name) && !await agreed(request, env, `reviews/${id}/${share.review.version}/`)) return reply(403, { error: '请先同意查看与验收约定。' })
    const file = await env.SHARES.get(`shares/${id}/${name}`)
    if (!file) return gone()
    const page = name === 'index.html', zipped = share.files[name] === 'gzip'
    const headers = { ...base, 'Content-Type': TYPES[name.split('.').pop()] || TYPES.bin, 'Cross-Origin-Resource-Policy': 'same-origin',
      // 大文件留在客户自己的浏览器里，再次打开不必重新下载。不经公共缓存，撤销后立即失效。
      'Cache-Control': page ? 'no-store' : 'private, max-age=604800, immutable', ...(page && { 'Content-Security-Policy': share.policy }), ...(zipped && { 'Content-Encoding': 'gzip' }) }
    return new Response(request.method === 'HEAD' ? null : file.body, { headers, ...(zipped && { encodeBody: 'manual' }) })
  }
}
