// 把分享包传到私有 R2 桶，或撤销一个链接。目的地写 wrangler:<桶> 时用 wrangler 的登录，其余交给 rclone。
// 登录和密钥都由这两个工具自己保管，这里不读取。
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { pool } from '../render/photo-cloud.js'

const exec = promisify(execFile)
const rclone = (...args) => exec('rclone', args, { maxBuffer: 1 << 24 }).catch(e => { throw Error('rclone 失败：' + (e.stderr || e.message).trim().split('\n').at(-1)) })
const wrangler = (...args) => exec(process.env.WRANGLER || 'wrangler', ['r2', 'object', ...args, '--remote'], { maxBuffer: 1 << 24, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  .catch(e => { throw Error(e.code === 'ENOENT' ? '没有找到 wrangler。请先在终端安装：npm install -g wrangler，再运行 wrangler login。' : 'wrangler 失败：' + ((e.stderr || '') + (e.stdout || '') || e.message).trim().slice(-300)) })
const viaWrangler = to => to.startsWith('wrangler:') && to.slice(9)
const checked = (id, bucket) => {
  if (!/^[\w-]{22}$/.test(id || '')) throw Error('分享编号无效。')
  if (!bucket || bucket.startsWith('-')) throw Error('请写明目的地，例如 villa-r2:villa-shares。')
  return `${bucket}/shares/${id}`
}

/** share.json 最后上传：文件没传完时，新链接打不开，更新中的链接仍是旧画面。更新完再删旧文件。 */
export async function pushShare(root, id, bucket, say = () => {}) {
  const to = checked(id, bucket), from = path.join(root, 'private', 'share', id)
  const { expires, files } = JSON.parse(await readFile(path.join(from, 'share.json'), 'utf8'))
  if (!(Date.parse(expires) > Date.now())) throw Error('这个分享包已到期，请重新打包。')
  await Promise.all(Object.keys(files).map(f => access(path.join(from, f)))).catch(() => { throw Error('本机这个分享包的文件不全，请用原编号重新打包后再上传。') })
  const direct = viaWrangler(to), last = ['index.html', 'share.json'], old = path.join(from, 'stale.json')
  const stale = JSON.parse(await readFile(old, 'utf8').catch(() => '[]'))
  if (direct) {
    let sent = 0
    const total = new Set([...Object.keys(files), 'share.json']).size
    const send = name => async () => { await wrangler('put', `${direct}/${name}`, '--file', path.join(from, name)); say(`已上传 ${++sent} / ${total}`) }
    await pool(Object.keys(files).filter(f => !last.includes(f)).map(send), 4, 4)
    for (const name of last) if (name === 'share.json' || name in files) await send(name)()
    await pool(stale.map(name => () => wrangler('delete', `${direct}/${name}`)), 4, 4)
  } else {
    say('正在上传')
    const skip = [...last, 'stale.json'].flatMap(f => ['--exclude', '/' + f])
    await rclone('copy', from, to, ...skip, '--transfers', '8', '--s3-no-check-bucket')
    await rclone('check', from, to, ...skip, '--one-way')
    for (const name of last) if (name === 'share.json' || name in files) await rclone('copyto', path.join(from, name), `${to}/${name}`, '--s3-no-check-bucket')
    for (const name of stale) await rclone('deletefile', `${to}/${name}`)
  }
  await rm(old, { force: true })
}

/** 只换线上的 share.json，用来延期。画面文件不动。 */
export async function putCard(id, bucket, file) {
  const to = checked(id, bucket), direct = viaWrangler(to)
  if (direct) await wrangler('put', `${direct}/share.json`, '--file', file)
  else await rclone('copyto', file, `${to}/share.json`, '--s3-no-check-bucket')
}

/**
 * 先让链接立即失效，再清理其余文件。本机的分享包保留。
 * 没有验收的链接直接删 share.json。有验收的换成一份只剩取记录钥匙摘要的空清单，之后仍能取回验收记录。
 */
export async function revokeShare(root, id, bucket) {
  const at = checked(id, bucket), direct = viaWrangler(at), stub = path.join(root, 'private', 'share', `.closed-${id}.json`)
  const { review } = JSON.parse(await readFile(path.join(root, 'private', 'share', id, 'share.json'), 'utf8').catch(() => '{}'))
  if (review) {
    await writeFile(stub, JSON.stringify({ version: 1, expires: new Date(0).toISOString(), files: {}, review: { version: review.version, reader: review.reader } }))
    try { await putCard(id, bucket, stub) } finally { await rm(stub, { force: true }) }
  }
  if (direct) {
    if (!review) await wrangler('delete', `${direct}/share.json`)
    // wrangler 不能列出文件，按本机那份清单删除。
    const from = path.join(root, 'private', 'share', id)
    const { files } = JSON.parse(await readFile(path.join(from, 'share.json'), 'utf8').catch(() => { throw Error('链接已失效。本机没有这个分享包，桶里的其余文件请到 Cloudflare 后台删除。') }))
    // 重新打包后还没上传就撤销时，线上仍是旧文件，它们记在 stale.json 里。
    const stale = JSON.parse(await readFile(path.join(from, 'stale.json'), 'utf8').catch(() => '[]'))
    await pool([...new Set([...Object.keys(files), ...stale])].map(name => () => wrangler('delete', `${direct}/${name}`)), 4, 4)
    return rm(path.join(from, 'stale.json'), { force: true })
  }
  // 上次删到一半时，再执行一次要能接着删完。
  const missing = e => { if (!/not found|doesn't exist/i.test(e.message)) throw e }
  if (review) return void await rclone('delete', at, '--exclude', '/share.json').catch(missing)
  await rclone('deletefile', at + '/share.json').catch(missing)
  await rclone('purge', at).catch(missing)
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [action, ...rest] = process.argv.slice(2)
  const work = action === 'push' && rest.length === 3 ? () => pushShare(path.resolve(rest[0]), rest[1], rest[2]) : action === 'revoke' && rest.length === 3 ? () => revokeShare(path.resolve(rest[0]), rest[1], rest[2]) : null
  if (!work) { console.error('用法：share:publish -- push <项目目录> <编号> <远端:桶>\n      share:publish -- revoke <项目目录> <编号> <远端:桶>'); process.exit(1) }
  await work().then(() => console.log(action === 'push' ? '已上传，链接现在可以打开。' : '已撤销，链接已失效。'), e => { console.error(e.message); process.exitCode = 1 })
}
