// 上线前在本机查看分享包：用同一份 worker.js，只是把 R2 换成本机文件夹。
import http from 'node:http'
import { createReadStream, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import worker from './worker.js'

/** 按 R2 的读取接口读 private/share。 */
export const folderBucket = root => ({
  async get(key) {
    const file = path.join(root, 'private', 'share', key.replace(/^shares\//, ''))
    if (!await stat(file).then(s => s.isFile(), () => false)) return null
    return { json: async () => JSON.parse(await readFile(file, 'utf8')), get body() { return Readable.toWeb(createReadStream(file)) } }
  }
})

export function createPreview(root) {
  const env = { SHARES: folderBucket(root) }
  return http.createServer(async (req, res) => {
    try {
      const answer = await worker.fetch(new Request('http://127.0.0.1' + req.url, { method: req.method }), env)
      res.writeHead(answer.status, Object.fromEntries(answer.headers))
      if (answer.body) Readable.fromWeb(answer.body).on('error', () => res.destroy()).pipe(res)
      else res.end()
    } catch { res.writeHead(400).end() }
  })
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [root = '.', port = '4180'] = process.argv.slice(2)
  createPreview(path.resolve(root)).listen(Number(port), '127.0.0.1', () => console.log(`分享预览：http://127.0.0.1:${port}/s/<编号>/`))
}
