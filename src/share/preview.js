// 上线前在本机查看分享包：用同一份 worker.js，只是把 R2 换成本机文件夹。
// 预览里点的同意和验收只存在 private/share/preview/，不会混进真实记录。
import http from 'node:http'
import { createReadStream, realpathSync } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import worker from './worker.js'

/** 按 R2 的接口读写本机文件夹。 */
export function folderBucket(root) {
  const home = path.join(root, 'private', 'share')
  const at = key => key.startsWith('shares/') ? path.join(home, key.slice(7)) : path.join(home, 'preview', key)
  const isFile = file => stat(file).then(s => s.isFile(), () => false)
  return {
    async get(key) {
      const file = at(key)
      if (!await isFile(file)) return null
      return { json: async () => JSON.parse(await readFile(file, 'utf8')), get body() { return Readable.toWeb(createReadStream(file)) } }
    },
    head: async key => await isFile(at(key)) ? { key } : null,
    async put(key, text) {
      await mkdir(path.dirname(at(key)), { recursive: true })
      await writeFile(at(key), text, { mode: 0o600 })
    },
    async list({ prefix, limit = 1000, startAfter = '' }) {
      const found = (await readdir(at(prefix), { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile())
      const keys = found.map(e => prefix + path.relative(at(prefix), path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort().filter(k => k > startAfter)
      return { objects: keys.slice(0, limit).map(key => ({ key })), truncated: keys.length > limit }
    }
  }
}

export function createPreview(root) {
  const env = { SHARES: folderBucket(root) }
  return http.createServer(async (req, res) => {
    try {
      // 只认本机地址，防止其他网站借域名解析访问。
      if (req.headers.host !== '127.0.0.1:' + req.socket.localPort) return res.writeHead(403).end()
      const body = req.method === 'POST' ? Readable.toWeb(req) : undefined
      const headers = new Headers(Object.entries(req.headers).filter(([k, v]) => typeof v === 'string' && !['connection', 'transfer-encoding'].includes(k)))
      headers.set('CF-Connecting-IP', req.socket.remoteAddress)
      const answer = await worker.fetch(new Request('http://' + req.headers.host + req.url, { method: req.method, headers, body, duplex: 'half' }), env)
      res.writeHead(answer.status, Object.fromEntries(answer.headers))
      if (answer.body) Readable.fromWeb(answer.body).on('error', () => res.destroy()).pipe(res)
      else res.end()
    } catch { if (!res.headersSent) res.writeHead(400); res.end() }
  })
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [root = '.', port = '4180'] = process.argv.slice(2)
  createPreview(path.resolve(root)).listen(Number(port), '127.0.0.1', () => console.log(`分享预览：http://127.0.0.1:${port}/s/<编号>/`))
}
