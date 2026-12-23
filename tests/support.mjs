// 各测试共用：临时目录、虚构示例、测试服务和请求。
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createViewer } from '../server.mjs'

/** 1×1 像素的有效 PNG。 */
export const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415478da63308a09000001a200dfb2a423740000000049454e44ae426082', 'hex')

const exampleText = await readFile(path.join(import.meta.dirname, '../example/project.json'), 'utf8')
export const exampleProject = () => JSON.parse(exampleText)

export async function tempDir(t) {
  const made = await mkdtemp(path.join(os.tmpdir(), 'villa-canvas-'))
  t.after(() => rm(made, { recursive: true, force: true }))
  // macOS 的临时目录是链接，而服务拒绝经过链接的路径。
  return realpath(made)
}

/** 在随机端口启动服务，返回 send(方法, 路径, { headers, body })。 */
export async function startServer(t, options) {
  const server = await createViewer(options)
  await new Promise((ready, failed) => server.once('error', failed).listen(0, '127.0.0.1', ready))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address()
  const send = (method, target, { headers, body } = {}) => new Promise((resolve, reject) => {
    // 直接用 http 模块，才能改写 Host 并保留路径里的 ../。
    const outgoing = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false, timeout: 5000 }, async reply => {
      try {
        const bytes = Buffer.concat(await reply.toArray())
        resolve({ status: reply.statusCode, headers: reply.headers, bytes, json: () => JSON.parse(bytes) })
      } catch (error) { reject(error) }
    })
    outgoing.on('timeout', () => outgoing.destroy(new Error(`${method} ${target} 超时`)))
    outgoing.on('error', reject)
    outgoing.end(body)
  })
  return { port, send }
}
