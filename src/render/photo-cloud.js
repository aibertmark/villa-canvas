// Bakes one floor of the photoreal walk on a Colab GPU. The scene is prepared here, trimmed to what that floor can see,
// and uploaded directly: no Google Drive, no plan data, no other floors' furniture.
// The result lands in private/photo-cloud/<zone>/out. It replaces nothing until it is published.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { cloneFiles } from '../../server/files.mjs'
import { findBlenderBinary } from '../blender.js'
import { loadCloudConfig } from './config.js'
import { findColabBinary } from './colab-cli.js'
import { publishZone, sunCount, zoneSignature, zoneSteps } from './photo-jobs.js'

const exec = promisify(execFile)
const thisScript = import.meta.filename
const repo = path.resolve(import.meta.dirname, '../..')
const tools = path.join(repo, 'blender')
const REMOTE = '/content/photo'
// Small parts: on a slow line six of them still arrive within the time limit of one call.
const PART = 4 << 20, PART_TIME = 300000, PATIENCE = 20 * 60000
const wait = ms => new Promise(r => setTimeout(r, ms))
const sha = data => createHash('sha256').update(data).digest('hex')
const readJson = async (file, fallback) => { try { return JSON.parse(await readFile(file, 'utf8')) } catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e } }

/** photo_shell.py must not mend toilet lids like fabric. It only needs to know where they are. */
function lids(model, rooms) {
  const found = []
  const walk = v => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    if (String(v.name ?? '').includes('马桶') && v.position && v.room in rooms) found.push({ name: '马桶', room: v.room, position: v.position })
    Object.values(v).forEach(walk)
  }
  walk(model)
  return { rooms: Object.keys(rooms).map(id => ({ id })), items: found }
}

/** The steps and settings one floor needs. Room names, notes and the plan itself stay here. */
export function cloudJob(project, house, zone) {
  const own = house.zones[zone]
  if (!own) throw Error('楼层无效。')
  const { label, ...config } = own
  const { zones, ...shared } = house
  return { steps: zoneSteps(own, 'out-' + zone, sunCount(house)).map(({ id, run }) => ({ id, run })),
    house: { ...shared, zones: { [zone]: config } }, sign: zoneSignature(project, own), label, lids: lids(project, own.rooms) }
}

/** Gives up only when nothing at all has got through for a while. A slow line is no reason to throw a finished bake away. */
export function patience(limit = PATIENCE, clock = Date.now) {
  let last = clock()
  return { moved: () => { last = clock() }, over: () => clock() - last > limit }
}

/** Runs tasks with a few workers. Every task is retried, because a home connection drops now and then. `tries` is a number or tells when to give up. */
export async function pool(tasks, width, tries = 5, pause = 2000) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next++]
      for (let i = 1; ; i++) try { await task(); break } catch (e) { if (e.name === 'AbortError' || (typeof tries === 'function' ? tries() : i >= tries)) { next = tasks.length; throw e } await wait(pause * Math.min(i, 5)) }
    }
  }))
}

/** Unpacks the result while it arrives. A part is deleted as soon as it is unpacked, so the disk holds the result only once. */
export async function receive(sums, whole, folder, get, temp = folder, width = 6, still = null) {
  const slots = sums.map(() => Promise.withResolvers()), stop = e => slots.forEach(s => s.reject(e))
  slots.forEach(s => s.promise.catch(() => {}))
  const tar = spawn('tar', ['-xzf', '-', '-C', folder], { stdio: ['pipe', 'ignore', 'pipe'] })
  let why = ''
  tar.stderr.on('data', d => { why = (why + d).slice(-300) })
  tar.stdin.on('error', () => {})
  const ended = new Promise((resolve, reject) => tar.once('error', reject).once('close', code => code ? reject(Error('解包失败：' + why)) : resolve()))
  ended.catch(stop)
  const part = i => path.join(temp, 'r' + i)
  const unpack = async () => {
    const total = createHash('sha256')
    for (const [i, { promise }] of slots.entries()) {
      const data = await promise
      total.update(data)
      await new Promise(next => tar.stdin.write(data, next))
      await rm(part(i))
    }
    tar.stdin.end()
    await ended
    if (total.digest('hex') !== whole) throw Error('下载校验失败')
  }
  const fetchAll = pool(sums.map((sum, i) => async () => {
    await get(i, part(i))
    const data = await readFile(part(i))
    if (sha(data) !== sum) throw Error('下载校验失败')
    slots[i].resolve(data)
    still?.moved()
  }), width, still?.over)
  fetchAll.catch(stop)
  try { await Promise.all([fetchAll, unpack()]) } catch (e) { tar.kill(); throw e }
}

export async function bakeInCloud(root, zone, { gpu, keep = false, minutes = 180, say = () => {}, signal } = {}) {
  const studio = path.join(root, 'private', 'photo-studio'), home = path.join(root, 'private', 'photo-cloud', zone)
  await mkdir(home, { recursive: true })
  const [{ binary, available }, colab, cfg] = await Promise.all([findBlenderBinary(), findColabBinary(), loadCloudConfig({ root })])
  if (!available) throw Error('没有找到 Blender。')
  if (!colab.available) throw Error('没有找到 colab 命令，请先安装 google-colab-cli。')
  const disk = await statfs(home), free = disk.bavail * disk.bsize
  // Checked before anything is billed. The scene and the result of a floor need up to this much.
  if (free < (await readJson(path.join(home, 'session.json'), null) ? 1e9 : 1.6e9)) throw Error(`磁盘只剩 ${(free / 1e9).toFixed(1)} GB，请先腾出空间。`)
  const seconds = {}, timed = async (name, work) => { const t = Date.now(); try { return await work() } finally { seconds[name] = Math.round((Date.now() - t) / 1000); say(`${name} ${seconds[name]} s`) } }

  // Zero zones: only brings scene/final.blend up to date.
  await timed('建模', () => exec(process.execPath, [path.join(repo, 'src/render/photo-jobs.js'), 'run', root, randomUUID()], { maxBuffer: 1 << 26, signal }))
  const built = await readJson(path.join(studio, 'job.json'))
  if (built.state !== 'done') throw Error('建模没有完成：' + (built.error || built.state))
  const [project, house] = await Promise.all([readJson(path.join(root, 'private', 'project.json')), readJson(path.join(studio, 'house.json'))])
  const job = cloudJob(project, house, zone), scene = path.join(home, 'scene.blend')
  // Saving a scene twice gives different bytes. An unchanged one is kept, so a retry continues the same upload and bake.
  const age = file => stat(file).then(s => s.mtimeMs, () => 0)
  const sources = ['scene/final.blend', 'house.json'].map(f => path.join(studio, f)).concat(['photo_trim.py', 'photo_kind.py', 'photo_zone.py'].map(f => path.join(tools, f)))
  if (await age(scene) < Math.max(...await Promise.all(sources.map(age)))) await timed('精简场景', () => exec(binary, ['-b', 'scene/final.blend', '--factory-startup', '--python-exit-code', '1', '--python', path.join(tools, 'photo_trim.py'), '--', scene],
    { cwd: studio, env: { ...process.env, SET: zone, RC_ROOT: root }, maxBuffer: 1 << 26, signal }))

  const files = new Map()
  for (const n of await readdir(tools)) if (/^photo_.*\.(py|txt)$/.test(n)) files.set('tools/' + n, await readFile(path.join(tools, n)))
  files.set('photo_worker.py', await readFile(path.join(repo, 'cloud/photo_worker.py')))
  files.set('house.json', Buffer.from(JSON.stringify(job.house)))
  const sceneSum = sha(await readFile(scene))
  const id = sha(JSON.stringify([sceneSum, job.house, job.steps])).slice(0, 16)
  files.set('scene/project.json', Buffer.from(JSON.stringify(cloudJob(await readJson(path.join(studio, 'scene/project.json')), house, zone).lids)))
  files.set('job.json', Buffer.from(JSON.stringify({ id, zone, steps: job.steps })))

  const sessionFile = path.join(home, 'session.json')
  let session = await readJson(sessionFile, null)
  const temp = path.join(home, 'tmp-' + process.pid)
  await mkdir(temp, { recursive: true })
  const run = (args, timeout = 300000) => exec(colab.binary, ['--auth=' + cfg.colabAuth, ...args], { timeout, maxBuffer: 1 << 26, ...(args[0] !== 'stop' && { signal }) })
    .catch(e => { throw e.name === 'AbortError' ? e : Error(`colab ${args[0]} ${e.killed ? '超时' : '失败'}：${((e.stderr || '') + (e.stdout || '')).trim().slice(-200) || '没有返回信息'}`) })
  // Every call is short. One that hangs has lost its connection, and a retry gets through.
  const on = (cmd, ...args) => run([cmd, '-s', session.name, ...args], cmd === 'exec' ? 45000 : PART_TIME)
  /** Runs Python in the notebook kernel and returns what it printed after the marker. */
  const remote = async (code, tries = 5) => {
    const file = path.join(temp, randomUUID() + '.py')
    await writeFile(file, code)
    for (let i = 1; ; i++) try {
      const { stdout } = await on('exec', '--timeout', '40', '-f', file)
      const line = stdout.split(/\r?\n/).findLast(l => l.startsWith('PHOTO:'))
      if (!line) throw Error('Colab 没有返回结果：' + stdout.slice(-300))
      return JSON.parse(line.slice(6))
    } catch (e) { if (i >= tries || e.name === 'AbortError') throw e; await wait(4000 * i) }
  }
  const worker = action => remote(`import subprocess,sys\nprint(subprocess.run([sys.executable,'${REMOTE}/photo_worker.py','${action}'],capture_output=True,text=True).stdout)`)
  let finished = false
  try {
    // Ask the account, not the machine: a lost connection must not lead to a second, separately billed session.
    if (session && !(await run(['sessions'], 60000)).stdout.includes(`[${session.name}]`)) session = null
    if (!session) await timed('申请 GPU', async () => {
      // A paid plan does not guarantee a GPU. A T4 is slower and cheaper; its large-memory shape has the CPU cores the other steps need.
      // Several kinds may be named in order of preference, such as A100,L4.
      const wanted = (gpu || cfg.colabGpu).split(','), shapes = [...new Set([...wanted, 'T4'])].map(g => [g]).flatMap(([g]) => g === 'T4' ? [[g, '--high-mem'], [g]] : [[g]])
      for (const [i, [kind, ...more]] of shapes.entries()) {
        const name = 'photo_' + randomUUID().slice(0, 8)
        session = { name, gpu: kind, startedAt: new Date().toISOString() }
        await writeFile(sessionFile, JSON.stringify(session))
        try { await run(['new', '-s', name, '--gpu', kind, ...more], 75000); return } catch (e) {
          // The request may have gone through although the answer was late.
          await run(['stop', '-s', name], 30000).catch(() => {})
          session = null
          await rm(sessionFile, { force: true })
          if (signal?.aborted) throw e
          if (i === shapes.length - 1) throw Error('Colab 暂时没有可用的 GPU，请稍后再试。')
          say(`${[kind, ...more].join(' ')} 暂时没有，换下一种`)
        }
      }
    })
    say(`会话 ${session.name}，${session.gpu}`)

    await timed('上传', async () => {
      const have = await remote(`import os,json,hashlib
os.makedirs('${REMOTE}/tools',exist_ok=True); os.makedirs('${REMOTE}/scene',exist_ok=True); os.makedirs('${REMOTE}/up',exist_ok=True)
f='${REMOTE}/scene/final.blend'
print('PHOTO:'+json.dumps({'scene':hashlib.sha256(open(f,'rb').read()).hexdigest() if os.path.exists(f) else None,'parts':{n:hashlib.sha256(open('${REMOTE}/up/'+n,'rb').read()).hexdigest() for n in os.listdir('${REMOTE}/up')}}))`)
      const tasks = []
      const still = patience()
      for (const [name, data] of files) tasks.push(async () => {
        const file = path.join(temp, name.replace('/', '_'))
        await writeFile(file, data)
        await on('upload', file, REMOTE + '/' + name)
      })
      const parts = []
      if (have.scene !== sceneSum) {
        const { size } = await stat(scene), handle = await open(scene)
        try {
          for (let at = 0; at < size; at += PART) {
            const data = Buffer.alloc(Math.min(PART, size - at))
            await handle.read(data, 0, data.length, at)
            const name = 'p' + String(at / PART).padStart(4, '0'), sum = sha(data)
            parts.push({ name, sum, at, length: data.length })
          }
        } finally { await handle.close() }
        let sent = 0
        const todo = parts.filter(p => have.parts[p.name] !== p.sum), t = Date.now()
        for (const p of todo) tasks.push(async () => {
          const file = path.join(temp, p.name), h = await open(scene)
          try { const data = Buffer.alloc(p.length); await h.read(data, 0, p.length, p.at); await writeFile(file, data) } finally { await h.close() }
          await on('upload', file, REMOTE + '/up/' + p.name)
          await rm(file)
          still.moved()
          if (++sent % 5 === 0 || sent === todo.length) say(`  已上传 ${sent}/${todo.length} 块，${(sent * PART / 1048576 / ((Date.now() - t) / 1000)).toFixed(1)} MB/s`)
        })
      }
      await pool(tasks, 6, still.over)
      if (parts.length) {
        const ok = await remote(`import os,hashlib,json,shutil
want=${JSON.stringify(parts.map(p => p.name))}; h=hashlib.sha256(); f='${REMOTE}/scene/final.blend'
with open(f+'.tmp','wb') as out:
    for n in want:
        d=open('${REMOTE}/up/'+n,'rb').read(); h.update(d); out.write(d)
good=h.hexdigest()=='${sceneSum}'
if good: os.replace(f+'.tmp',f); shutil.rmtree('${REMOTE}/up')
print('PHOTO:'+json.dumps(good))`)
        if (!ok) throw Error('上传的场景校验不一致，请重试。')
      }
    })

    const limit = Date.now() + minutes * 60000
    let state, last = ''
    await timed('云端烘焙', async () => {
      await worker('start')
      do {
        await wait(15000)
        state = await worker('status')
        const now = `${Object.keys(state.seconds || {}).length}/${(state.total || job.steps.length) + 1} ${state.step || state.state}`
        if (now !== last) say('  ' + (last = now))
        if (state.state === 'new' && Date.now() > limit - minutes * 60000 + 180000) throw Error('云端程序没有启动。')
        if (Date.now() > limit) throw Error('超过时间上限，已停止。')
      } while (['running', 'started', 'new'].includes(state.state))
    })
    if (state.state !== 'done') {
      await on('download', REMOTE + '/worker.log', path.join(home, 'worker.log')).catch(() => {})
      throw Error(`云端在“${state.step}”出错：${state.error || state.state}`)
    }

    const out = path.join(home, 'out')
    await timed('下载', async () => {
      const { parts, sha256 } = state.result, fresh = out + '.new'
      await rm(fresh, { recursive: true, force: true })
      await mkdir(fresh)
      const t = Date.now()
      let got = 0
      await receive(parts, sha256, fresh, async (i, file) => {
        await on('download', `${REMOTE}/parts/${i}`, file)
        if (++got % 10 === 0 || got === parts.length) say(`  已下载 ${got}/${parts.length} 块，${(got * PART / 1048576 / ((Date.now() - t) / 1000)).toFixed(1)} MB/s`)
      }, temp, 6, patience())
      // The previous result goes only now, so that a failed download leaves it usable.
      await rm(out, { recursive: true, force: true })
      await rename(fresh, out)
    })
    finished = true
    const report = { zone, sign: job.sign, session, local: seconds, remote: state.seconds, notes: state.notes, bakedAt: new Date().toISOString() }
    await writeFile(path.join(home, 'report.json'), JSON.stringify(report, null, 1))
    return report
  } finally {
    await rm(temp, { recursive: true, force: true })
    // The GPU is billed until it is stopped. Only an explicit `keep` leaves a failed session open for another try.
    if (session && (finished || !keep)) {
      let stopped = false
      for (let i = 0; i < 4 && !stopped; i++) stopped = await run(['stop', '-s', session.name], 60000).then(() => true, () => wait(3000))
      if (stopped) await rm(sessionFile, { force: true })
      say(stopped ? '已关闭 Colab 会话' : `没能关闭会话 ${session.name}，请运行 colab stop -s ${session.name}`)
    }
  }
}

/** Shows a cloud bake in the walk. The files are copied, so the download stays available for comparison. */
export async function publishCloud(root, zone) {
  const home = path.join(root, 'private', 'photo-cloud', zone), live = path.join(root, 'private', 'photo-walk'), report = await readJson(path.join(home, 'report.json'), null)
  if (!report) throw Error('这一层还没有云端成品。')
  const [project, house] = await Promise.all([readJson(path.join(root, 'private', 'project.json')), readJson(path.join(root, 'private', 'photo-studio', 'house.json'))])
  if (zoneSignature(project, house.zones[zone]) !== report.sign) throw Error('设计在云端烘焙之后改过，这份成品已过期。')
  const copy = path.join(home, 'publish')
  await rm(copy, { recursive: true, force: true })
  await cloneFiles(path.join(home, 'out'), copy)
  // The floor it replaces is kept, so that restoreCloud can bring it back. A second publish keeps the first copy.
  const before = path.join(home, 'before'), shown = await readJson(path.join(live, 'manifest.json'), null), old = shown?.sets.find(s => s.id === zone)
  const last = await readJson(path.join(home, 'published.json'), null)
  if (old && old.bakedAt !== last?.bakedAt) {
    await rm(before, { recursive: true, force: true })
    await mkdir(before, { recursive: true })
    for (const n of await readdir(live)) if (n.startsWith(zone + '_') || n === shown.lut?.file) await cloneFiles(path.join(live, n), path.join(before, n))
    await writeFile(path.join(before, 'manifest.json'), JSON.stringify({ ...shown, sets: [old] }))
  }
  await publishZone(root, zone, copy, report.sign, Object.keys(house.zones))
  const now = (await readJson(path.join(live, 'manifest.json'))).sets.find(s => s.id === zone)
  await writeFile(path.join(home, 'published.json'), JSON.stringify({ bakedAt: now.bakedAt, report: report.bakedAt }))
}

/** Puts back the floor that publishCloud replaced. */
export async function restoreCloud(root, zone) {
  const home = path.join(root, 'private', 'photo-cloud', zone), before = path.join(home, 'before'), live = path.join(root, 'private', 'photo-walk', 'manifest.json')
  const [kept, last, shown, house] = await Promise.all([readJson(path.join(before, 'manifest.json'), null), readJson(path.join(home, 'published.json'), null), readJson(live, { sets: [] }), readJson(path.join(root, 'private', 'photo-studio', 'house.json'))])
  if (!kept || shown.sets.find(s => s.id === zone)?.bakedAt !== last?.bakedAt) throw Error('这一层现在用的不是云端成品，没有可退回的画面。')
  const { sign, bakedAt } = kept.sets[0]
  await publishZone(root, zone, before, sign, Object.keys(house.zones))
  const now = await readJson(live)
  now.sets.find(s => s.id === zone).bakedAt = bakedAt
  await writeFile(live + '.tmp', JSON.stringify(now, null, 1))
  await rename(live + '.tmp', live)
  await rm(path.join(home, 'published.json'), { force: true })
}

if (process.argv[1] && path.resolve(process.argv[1]) === thisScript) {
  const [, , root, zone, ...rest] = process.argv, flags = rest.filter(a => a.startsWith('--')), gpu = rest.find(a => !a.startsWith('--'))
  const swap = flags.includes('--use') ? publishCloud : flags.includes('--undo') ? restoreCloud : null
  const work = swap ? swap(path.resolve(root), zone).then(() => console.log(swap === publishCloud ? '已换上云端成品。' : '已退回原来的画面。')) : bakeInCloud(path.resolve(root), zone, { gpu, keep: flags.includes('--keep'), say: text => console.log(new Date().toTimeString().slice(0, 8), text) })
  work.then(() => process.exit(0), e => { console.error('失败：' + e.message); process.exit(1) })
}
