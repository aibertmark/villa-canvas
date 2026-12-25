// 云端烘焙的后台任务，供 MCP 调用：预演、开始、进度、停止、换上、退回。
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readdir, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { findBlenderBinary } from '../blender.js'
import { currentJob, readJson, runJob, startJob, stopJob, toolEnv, waitJob } from './background.js'
import { findColabBinary } from './colab-cli.js'
import { loadCloudConfig } from './config.js'
import { bakeInCloud, publishCloud, restoreCloud } from './photo-cloud.js'
import { onlyBake, photoState } from './photo-jobs.js'

const home = root => path.join(root, 'private', 'photo-cloud')
const sum = list => list.reduce((a, b) => a + b, 0)

async function colab(root, args, timeout = 15000) {
  const [{ available, binary }, cfg, env] = await Promise.all([findColabBinary(), loadCloudConfig({ root }), toolEnv()])
  if (!available) throw Error('没有找到 colab 命令。请用户安装：uv tool install google-colab-cli，再在终端运行 colab sessions 完成登录。')
  // 家里的网络偶尔会断一下，这里的查询和关闭都可以重复执行。
  for (let i = 1; ; i++) {
    const { error, text } = await new Promise(done => execFile(binary, ['--auth=' + cfg.colabAuth, ...args], { env, timeout }, (error, out, err) => done({ error, text: out + err })))
    if (!error) return text
    if (i === 3) throw Error('Colab 连续三次没有正常回应，可能是没有登录或网络不通。请用户在终端运行 colab sessions 检查。')
    await new Promise(r => setTimeout(r, 1000 * i))
  }
}

/** 账号里的余额和正在计费的会话数。读不到时为 null。 */
async function account(root) {
  const text = await colab(root, ['usage']), read = re => { const m = text.match(re); return m ? Number(m[1]) : null }
  return { computeUnits: read(/balance:\s*([\d.]+)/i), activeSessions: read(/active assignments:\s*(\d+)/i) }
}

async function openSessions(root) {
  const found = []
  for (const zone of await readdir(home(root)).catch(() => [])) {
    const s = await readJson(path.join(home(root), zone, 'session.json'), null).catch(() => null)
    if (s) found.push({ zone, name: s.name, gpu: s.gpu, startedAt: s.startedAt })
  }
  return found
}

export async function cloudStatus(root, { seconds = 0, account: ask = false } = {}) {
  const job = await waitJob(home(root), seconds), photo = await photoState(root), manifest = await readJson(path.join(root, 'private', 'photo-walk', 'manifest.json'), { sets: [] })
  const zones = await Promise.all(photo.zones.map(async z => {
    const at = path.join(home(root), z.id), report = await readJson(path.join(at, 'report.json'), null), last = await readJson(path.join(at, 'published.json'), null)
    const has = report && await readJson(path.join(at, 'out', 'manifest.json'), null), shown = manifest.sets.find(s => s.id === z.id), used = Boolean(last && shown?.bakedAt === last.bakedAt)
    return { id: z.id, label: z.label, photo: z.state, cloud: !has ? null : { bakedAt: report.bakedAt, gpu: report.session?.gpu, minutes: Math.round(sum(Object.values(report.local)) / 60),
      state: used && last.report === report.bakedAt ? 'in_use' : report.sign === photo.signs[z.id] ? 'ready_to_use' : 'outdated' }, canRestore: used && Boolean(await readJson(path.join(at, 'before', 'manifest.json'), null)) }
  }))
  const open = await openSessions(root)
  return { zones, job, ...(ask && { account: await account(root).catch(e => ({ error: e.message })) }),
    ...(open.length && job?.state !== 'running' && { warning: '有云端会话没有确认关闭，可能仍在计费。请立即执行 photo_cloud_stop。', openSessions: open }) }
}

/** 开始前逐项检查，任何一项不满足都不会申请显卡。 */
export async function planCloud(root, { zones, gpu }) {
  const photo = await photoState(root)
  if (photo.blocked) throw Error(photo.blocked)
  if (new Set(zones).size !== zones.length || zones.some(id => !photo.zones.some(z => z.id === id))) throw Error('楼层无效。可用：' + photo.zones.map(z => z.id).join('、'))
  if (photo.job?.state === 'running') throw Error('本机正在更新照片级画面，请等它完成或先停止。')
  if ((await currentJob(home(root)))?.state === 'running') throw Error('已有云端烘焙在进行，请用 photo_cloud_status 查看。')
  await onlyBake(root)
  if (!(await findBlenderBinary()).available) throw Error('没有找到 Blender。建模这一步在本机做，请先安装。')
  const disk = await statfs(root), free = disk.bavail * disk.bsize / 1e9, need = 1.1 + .6 * zones.length
  if (free < need) throw Error(`磁盘只剩 ${free.toFixed(1)} GB，至少需要 ${need.toFixed(1)} GB。请用户腾出空间，不要自行删除用户的文件。`)
  const { computeUnits, activeSessions } = await account(root)
  if (computeUnits !== null && computeUnits <= 0) throw Error('Colab 计算单元已用完，请用户自己充值。')
  return { zones: photo.zones.filter(z => zones.includes(z.id)).map(z => ({ id: z.id, label: z.label, photo: z.state })), gpu: gpu || (await loadCloudConfig({ root })).colabGpu, computeUnits, activeSessions, freeGb: +free.toFixed(1),
    minutes: 40 * zones.length, uploads: '精简后的这一层场景（模型、贴图、灯光）和分区设置。不上传 project.json、房间名称、备注和图纸。', cost: '消耗 Colab 计算单元，按显卡开着的时间计。', ...(activeSessions && { warning: '账号里已有其他会话在计费，请先告诉用户。' }) }
}

export const startCloud = (root, { zones, gpu }) => startJob(home(root), import.meta.filename, root, 'bake', { zones, gpu })

/** 停止任务。任务已经不在、会话却没关时，直接去关会话。 */
export async function stopCloud(root) {
  const job = await stopJob(home(root), 30)
  if (job?.state === 'running') return { job, note: '正在收尾和关闭会话，请稍后用 photo_cloud_status 确认。' }
  const failed = []
  for (const s of await openSessions(root)) {
    const active = await colab(root, ['sessions'])
    if (active.includes(`[${s.name}]`)) await colab(root, ['stop', '-s', s.name], 60000).catch(() => {})
    if ((await colab(root, ['sessions'])).includes(`[${s.name}]`)) failed.push(s.name)
    else await rm(path.join(home(root), s.zone, 'session.json'), { force: true })
  }
  if (failed.length) throw Error(`没能关闭会话 ${failed.join('、')}，仍在计费。请用户在终端运行 colab stop -s <名称>。`)
  return { job, account: await account(root).catch(e => ({ error: e.message })) }
}

async function swap(root, zone, work) {
  if ((await photoState(root)).job?.state === 'running' || (await currentJob(home(root)))?.state === 'running') throw Error('烘焙还在进行，完成后再试。')
  await work(root, zone)
  return (await cloudStatus(root)).zones.find(z => z.id === zone)
}
export const useCloud = (root, zone) => swap(root, zone, publishCloud)
export const undoCloud = (root, zone) => swap(root, zone, restoreCloud)

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename && process.argv[2] === 'run') {
  const [, , , dir, root] = process.argv
  await runJob(dir, async ({ input }, say, signal) => {
    const done = []
    for (const zone of input.zones) {
      const r = await bakeInCloud(root, zone, { gpu: input.gpu, signal, say: text => say(`${zone} ${text.trim()}`) })
      done.push({ zone, gpu: r.session.gpu, minutes: Math.round(sum(Object.values(r.local)) / 60) })
    }
    return { zones: done, next: '用 photo_cloud_status 核对会话数为 0，再征得用户同意后用 photo_cloud_use 换上。' }
  }).then(() => process.exit(0))
}
