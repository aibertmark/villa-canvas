// Cloudflare Worker：客户链接的唯一入口。R2 桶不公开，只有这里能读。
// 每个分享是一个文件夹 shares/<编号>/，share.json 写着到期时间和允许访问的文件。
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  glb: 'model/gltf-binary', bin: 'application/octet-stream' }
const base = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY' }

// 不存在、写错和已到期说同一句话，不透露链接是否有过。
const gone = () => new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>链接不可用</title><body style="font:16px/1.7 system-ui;display:grid;place-items:center;min-height:90vh;margin:0 24px"><p>这个链接已失效或不存在，请联系设计师重新获取。</p></body></html>',
  { status: 404, headers: { ...base, 'Content-Type': TYPES.html, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } })

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { ...base, Allow: 'GET, HEAD' } })
    const url = new URL(request.url), found = /^\/s\/([\w-]{22})(\/[\w./-]*)?$/.exec(url.pathname)
    if (!found) return gone()
    const [, id, rest] = found, name = rest === '/' ? 'index.html' : rest?.slice(1)
    const card = await env.SHARES.get(`shares/${id}/share.json`)
    const share = card && await card.json().catch(() => null)
    if (!share || !(Date.parse(share.expires) > Date.now())) return gone()
    if (!rest) return new Response(null, { status: 308, headers: { ...base, Location: `/s/${id}/` } })
    if (!Object.hasOwn(share.files, name)) return gone()
    const file = await env.SHARES.get(`shares/${id}/${name}`)
    if (!file) return gone()
    const page = name === 'index.html', zipped = share.files[name] === 'gzip'
    const headers = { ...base, 'Content-Type': TYPES[name.split('.').pop()] || TYPES.bin, 'Cross-Origin-Resource-Policy': 'same-origin',
      // 大文件留在客户自己的浏览器里，再次打开不必重新下载。不经公共缓存，撤销后立即失效。
      'Cache-Control': page ? 'no-store' : 'private, max-age=604800, immutable', ...(page && { 'Content-Security-Policy': share.policy }), ...(zipped && { 'Content-Encoding': 'gzip' }) }
    return new Response(request.method === 'HEAD' ? null : file.body, { headers, ...(zipped && { encodeBody: 'manual' }) })
  }
}
