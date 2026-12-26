// Rebuilds the photoreal walk from the saved project: scene → decor → per zone prepare, bake sun and lamps, pack, publish.
// The work runs in its own process, so a page reload or a server restart does not interrupt it.
// Every step records a key made of its inputs. A stopped job continues where it left off, and a script change
// repeats only the steps after it.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, statfs, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { findBlenderBinary } from '../blender.js'
import { allProjects, hubOf } from '../clients.js'
import { currentJob } from './background.js'
import { visualModel } from '../visual.js'
import { photoSetup } from './photo-setup.js'

const thisScript = import.meta.filename
const tools = path.resolve(import.meta.dirname, '../../blender')
const START_MB = 3000, STOP_MB = 600
const hash = (...parts) => createHash('sha256').update(parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join('\n')).digest('hex').slice(0, 16)
const studio = root => path.join(root, 'private', 'photo-studio')
const output = root => path.join(root, 'private', 'photo-walk')
const readJson = (file, fallback) => readFile(file, 'utf8').then(JSON.parse).catch(e => { if (e.code === 'ENOENT') return fallback; throw e })
const exists = file => stat(file).then(s => s.isFile() && s.size > 0, () => false)
const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' } }
const freeMb = async dir => { const s = await statfs(dir); return Math.floor(s.bavail * s.bsize / 1048576) }
const fail = (message, status = 400) => Object.assign(new Error(message), { status })
async function writeJson(file, data) {
  const temp = file + '.' + process.pid + '.tmp'
  await writeFile(temp, JSON.stringify(data, null, 1), { mode: 0o600 })
  await rename(temp, file)
}

/** What a zone's picture depends on. Switches, sliders, names and notes are live in the browser and do not count. */
export function zoneSignature(project, zone) {
  const ids = new Set([...Object.keys(zone.rooms), ...(zone.outdoor || [])])
  const round = v => typeof v === 'number' ? +v.toFixed(4) : v
  const rooms = project.rooms.filter(r => ids.has(r.id)).map(({ name, experience, services, customFurnished, notes, ...r }) => r)
  const items = (project.items || []).filter(i => ids.has(i.room))
    .map(i => [i.id, i.room, i.asset, i.size, i.scale, i.position, i.rotation, i.cabinet])
    .sort((a, b) => a[0] < b[0] ? -1 : 1)
  const walls = (project.walls || []).filter(w => (w.level ?? 1) === zone.level).map(({ name, ...w }) => w)
  const used = JSON.stringify([rooms, walls])
  const materials = (project.materials || []).filter(m => used.includes('"' + m.id + '"')).map(({ name, spec, unitPrice, ...m }) => m)
  return hash(JSON.stringify([rooms, items, walls, materials, project.facade, project.render?.layout, project.wallThicknessMm], (k, v) => round(v)))
}

/** The zones, probes and exposure are set by hand for one floor plan. A changed outline needs a new setup, not a rebake. */
export function changedOutline(project, reference) {
  const out = []
  const rooms = new Map(project.rooms.map(r => [r.id, r]))
  for (const [id, { shell }] of Object.entries(reference.rooms || {})) {
    const r = rooms.get(id)
    if (!r) out.push(id)
    else if (JSON.stringify([r.contour || [r.x, r.z, r.width, r.depth], r.elevation, r.height]) !== JSON.stringify(shell)) out.push(id)
  }
  for (const id of rooms.keys()) if (!reference.rooms?.[id]) out.push(id)
  return out
}

/** One Python environment serves every client: the project's own if it has one, else the main project's. */
async function pythonOf(root) {
  const all = [process.env.PHOTO_PYTHON, ...[root, hubOf(root)].map(r => path.join(studio(r), '.venv', 'bin', 'python'))].filter(Boolean)
  for (const file of all) if (await exists(file)) return file
  return null
}

async function jobOf(root) {
  const job = await readJson(path.join(studio(root), 'job.json'), null)
  if (job?.state === 'running' && !alive(job.pid)) job.state = 'interrupted'
  return job
}
const publicJob = job => job && { id: job.id, state: job.state, zones: job.zones, zone: job.zone, step: job.step, done: job.done, total: job.total,
  leftSeconds: job.leftSeconds, startedAt: job.startedAt, finishedAt: job.finishedAt || null, error: job.error || null }

/** 一台电脑同时只烘焙一个项目，另一位客户的也算。 */
export async function onlyBake(root) {
  for (const p of await allProjects(root)) {
    if (p.root === root) continue
    if ((await jobOf(p.root))?.state === 'running' || (await currentJob(path.join(p.root, 'private', 'photo-cloud')))?.state === 'running') throw fail(`「${p.name}」正在烘焙，请等它完成后再开始。`, 409)
  }
}

/** For the other jobs: also why a bake is impossible anywhere (`blocked`), and what each floor's picture depends on (`signs`). */
export async function photoState(root) {
  const { dir, house, reference, project, auto } = await photoSetup(root)
  if (!house || !reference || !project) {
    const reason = project && !auto ? '照片级配置不完整，缺少 reference.json。' : '还没有户型，先把平面图录入项目。'
    return { ready: false, reason, blocked: reason, zones: [], job: null }
  }
  const manifest = await readJson(path.join(output(root), 'manifest.json'), { sets: [] })
  const [job, state] = await Promise.all([jobOf(root), readJson(path.join(dir, 'state.json'), {})])
  const known = new Set(project.rooms.map(r => r.id))
  const zones = Object.entries(house.zones).filter(([, z]) => Object.keys(z.rooms).some(id => known.has(id))).map(([id, z]) => {
    const set = manifest.sets.find(s => s.id === id)
    return { id, label: z.label, rooms: [...Object.keys(z.rooms)], bakedAt: set?.bakedAt || null,
      state: !set ? 'missing' : set.sign === zoneSignature(project, z) ? 'ready' : 'stale',
      minutes: Math.round(estimate(state, id) / 60) }
  })
  let reason = null
  // An automatic setup follows the plan. One made by hand has to be redone by hand.
  const outline = auto ? [] : changedOutline(project, reference)
  if (!zones.length) reason = '这个项目还没有照片级配置。'
  else if (outline.length) reason = '房间的轮廓、标高或层高改了（' + outline.map(id => project.rooms.find(r => r.id === id)?.name || id).join('、') + '），需要先重新设置照片级分区，不能直接更新。'
  // A cloud bake builds here but does not need the local Python.
  const blocked = reason
  if (!reason && !await pythonOf(root)) reason = '缺少照片级所需的 Python 环境，安装方法见 README。'
  return { ready: !reason, reason, blocked, auto, signs: Object.fromEntries(zones.map(z => [z.id, zoneSignature(project, house.zones[z.id])])), zones, job: publicJob(job) }
}

export const photoStatus = async root => { const { blocked, signs, ...shown } = await photoState(root); return shown }

export async function startPhoto(root, ids) {
  const status = await photoStatus(root)
  if (!status.ready) throw fail(status.reason)
  if (status.job?.state === 'running') throw fail('照片级画面正在更新，请等它完成或先停止。', 409)
  await onlyBake(root)
  const wanted = ids?.length ? ids : status.zones.filter(z => z.state !== 'ready').map(z => z.id)
  if (!wanted.length) throw fail('照片级画面已经是最新的。')
  if (new Set(wanted).size !== wanted.length || wanted.some(id => !status.zones.some(z => z.id === id))) throw fail('楼层无效。')
  if (!(await findBlenderBinary()).available) throw fail('没有找到 Blender，请先安装。', 503)
  await mkdir(studio(root), { recursive: true, mode: 0o700 })
  const free = await freeMb(studio(root))
  if (free < START_MB) throw fail('磁盘只剩 ' + (free / 1024).toFixed(1) + ' GB，至少需要 3 GB 才能更新。', 507)
  const dir = studio(root), id = randomUUID()
  const log = await open(path.join(dir, 'job.log'), 'w', 0o600)
  try {
    const child = spawn(process.execPath, [thisScript, 'run', root, id, ...wanted], { detached: true, stdio: ['ignore', log.fd, log.fd] })
    child.on('error', () => {})
    child.unref()
  } finally { await log.close() }
  for (let i = 0; i < 100; i++) {
    const job = await jobOf(root)
    if (job?.id === id) return publicJob(job)
    await new Promise(r => setTimeout(r, 100))
  }
  throw fail('更新没有启动，原因见 private/photo-studio/job.log。', 500)
}

export async function stopPhoto(root) {
  const job = await jobOf(root)
  if (job?.state !== 'running') throw fail('没有正在进行的更新。', 409)
  await writeFile(path.join(studio(root), 'stop-' + job.id), '')
  for (let i = 0; i < 100; i++) {
    const now = await jobOf(root)
    if (now?.state !== 'running') return publicJob(now)
    await new Promise(r => setTimeout(r, 100))
  }
  return publicJob(await jobOf(root))
}

// ---- Steps ----
const scripts = async names => (await Promise.all(names.map(n => readFile(path.join(tools, n), 'utf8')))).join('\n')
const draft = Boolean(process.env.PHOTO_DRAFT)
const spp = n => String(draft ? Math.max(4, n >> 3) : n)

/** Seconds measured on an Apple M4 at full quality. Real times replace them after the first run. */
const SECONDS = { build: 30, decor: 60, prep: 90, 'flip-B': 60, 'flip-A': 60, 'flip-V': 60, far: 60, cast: 15, 'sky-A': 280, 'sky-B': 115, 'sky-C': 30, 'sky-Vi': 150, 'sky-Vo': 90, 'sky-probe': 80,
  'one-Vi': 150, 'one-Vo': 90, 'sun-A': 620, 'sun-B': 390, 'sun-C': 120, 'sun-V': 60, 'sun-probe': 150,
  'lamp-A': 2100, 'lamp-B': 790, 'lamp-C': 30, 'lamp-Vi': 350, 'lamp-Vo': 100, 'lamp-probe': 130, shell: 60, export: 30, pack: 40, publish: 2 }
const sum = list => list.reduce((a, b) => a + b, 0)
function estimate(state, zone) {
  return sum(Object.entries(SECONDS).map(([k, s]) => state.seconds?.[(['build', 'decor'].includes(k) ? '' : zone + '/') + k] ?? s))
}

/** Each command is [kind, script, args, env]. `kind` is final (scene/final.blend), walk (the zone file), empty or python. */
export function zoneSteps(zone, stage, suns = 12) {
  const [a, b, c] = zone.size.map(n => draft ? n / 4 : n)
  const low = draft ? 1024 : 2048
  const steps = [
    { id: 'prep', files: ['photo_prep.py', 'photo_kind.py'], run: [['final', 'photo_prep.py', []]], fresh: true },
    ...['B', 'A'].map(g => ({ id: 'flip-' + g, files: ['photo_flipfix.py', 'photo_mats.py', 'photo_denoise.py'], run: [['walk', 'photo_flipfix.py', [g, low, spp(12)]], ['dn', g + '_' + low]] })),
    { id: 'flip-V', files: ['photo_flipfix.py'], run: [['walk', 'photo_flipfix.py', ['Vi', 64, 6]]] },
    { id: 'far', files: ['photo_probe.py'], run: [['final', 'photo_probe.py', [spp(48), draft ? 256 : zone.farSize || 1024], { FAR: '1' }]] },
    { id: 'cast', files: ['photo_cast.py', 'photo_kind.py'], run: [['final', 'photo_cast.py', []]] }
  ]
  // Skylight and lamps are one bake each. The bounce of the sun is baked for every direction in house.json;
  // the browser blends those and computes the direct sun itself.
  const layers = Array.from({ length: suns }, (_, i) => 'N' + String(i).padStart(2, '0'))
  for (const [name, env, tag] of [['sky', { SKY: '1' }, 'K'], ['lamp', { LAMP: '1' }, 'L']]) {
    // Skylight keeps the full map size: it draws the contact shadows.
    // Lamps are baked at full size too and packed at half. Walls and ceilings are large and even, so noise shows there first.
    for (const [g, size, n] of tag === 'K' ? [['A', a, 160], ['B', b, 96], ['C', c / 2, 64]] : [['A', a, 256], ['B', b, 160], ['C', c / 2, 96]]) {
      steps.push({ id: name + '-' + g, files: ['photo_bake.py', 'photo_mats.py', 'photo_denoise.py'], clean: [g + tag + '_'],
        run: [['walk', 'photo_bake.py', [g, size, spp(n), 9], env], ['dn', g + tag + '_' + size]] })
    }
    for (const [g, n] of [['Vi', 96], ['Vo', 48]]) {
      steps.push({ id: name + '-' + g, files: ['photo_bake.py', 'photo_mats.py'], clean: [g + tag], run: [['walk', 'photo_bake.py', [g, 0, spp(n), 9], env]] })
    }
    steps.push({ id: name + '-probe', files: ['photo_probe.py'], run: [['final', 'photo_probe.py', [spp(48), draft ? 256 : 1024], env]] })
  }
  for (const g of ['Vi', 'Vo']) steps.push({ id: 'one-' + g, files: ['photo_bake.py', 'photo_mats.py'], clean: [g + 'D'], run: [['walk', 'photo_bake.py', [g, 0, spp(48), 9], { ONE: '1' }]] })
  for (const [g, size, n] of [['A', a / 4, 160], ['B', b / 4, 120], ['C', c / 4, 40]]) {
    steps.push({ id: 'sun-' + g, files: ['photo_sun.py', 'photo_mats.py', 'photo_denoise.py'], clean: [g + 'N'],
      run: [['walk', 'photo_sun.py', [g, size, spp(n)]], ['dn', ...layers.map(l => g + l + '_' + size)]] })
  }
  steps.push(
    { id: 'sun-V', files: ['photo_sun.py', 'photo_mats.py'], run: [['walk', 'photo_sun.py', ['V', 512, spp(256)]]] },
    { id: 'sun-probe', files: ['photo_sun.py'], run: [['final', 'photo_sun.py', ['probe', draft ? 128 : 512, spp(40)]]] })
  steps.push(
    { id: 'shell', files: ['photo_geom.py', 'photo_shell.py', 'photo_raster.py', 'photo_spread.py', 'photo_grade.py'], run: [['walk', 'photo_geom.py', []],
      ['python', 'photo_shell.py', ['L:' + b, 'K:' + b, 'D:0', ...layers.map(n => n + ':' + b / 4)]], ['python', 'photo_spread.py', [a / 4, b / 4, c / 4]]] },
    { id: 'export', files: ['photo_export.py'], recolor: true, run: [['walk', 'photo_export.py', []]] },
    { id: 'pack', files: ['photo_pack.py', 'photo_grade.py'], run: [['python', 'photo_pack.py', [stage, a, b, c, '--split']]] })
  return steps
}
/** Directions baked per zone, as photo_zone.py reads them. */
export const sunCount = ({ sun = [220, 24], suns }) => suns ? 1 + suns.filter(s => s.join() !== sun.join()).length : 12
const LABEL = { build: '按最新设计建模', decor: '布置材质与软装', prep: '整理模型', flip: '检查朝向', far: '窗外远景', cast: '整理遮挡', sky: '计算天光', one: '计算阳光反弹', sun: '计算阳光反弹', lamp: '计算灯光', shell: '修补暗斑', export: '导出模型', pack: '打包画面', publish: '换上新画面' }

/** Puts a finished floor in place of the old one. The manifest is written last, so a failure leaves the old picture working. */
export async function publishZone(root, zone, from, sign, order) {
  const to = output(root)
  await mkdir(to, { recursive: true })
  const fresh = await readJson(path.join(from, 'manifest.json')), entry = fresh?.sets.find(s => s.id === zone)
  const names = (await readdir(from)).filter(n => n !== 'manifest.json')
  if (!entry || !names.some(n => n === zone + '_A.glb')) throw new Error('打包结果不完整，原来的画面保持不变。')
  const manifest = await readJson(path.join(to, 'manifest.json'), { version: fresh.version, lut: fresh.lut, sets: [] })
  for (const n of names) await rename(path.join(from, n), path.join(to, n))
  Object.assign(entry, { sign, bakedAt: new Date().toISOString() })
  manifest.sets = [...manifest.sets.filter(s => s.id !== zone), entry].sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id))
  await writeJson(path.join(to, 'manifest.json'), manifest)
  for (const n of await readdir(to)) if (n.startsWith(zone + '_') && !names.includes(n)) await rm(path.join(to, n), { force: true })
  await rm(from, { recursive: true, force: true })
}

async function run(root, id, zoneIds) {
  const { dir, house, reference, project, auto } = await photoSetup(root)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  // The Blender scripts and the cloud bake read these files.
  if (auto) await Promise.all([writeJson(path.join(dir, 'house.json'), house), writeJson(path.join(dir, 'reference.json'), reference)])
  const lock = path.join(dir, 'job.lock')
  const holder = await readFile(lock, 'utf8').catch(() => '')
  if (holder && !alive(Number(holder))) await rm(lock, { force: true })
  await writeFile(lock, String(process.pid), { flag: 'wx' })
  const jobFile = path.join(dir, 'job.json'), stopFile = path.join(dir, 'stop-' + id), stateFile = path.join(dir, 'state.json')
  const state = await readJson(stateFile, {}); state.keys ??= {}; state.seconds ??= {}
  const [{ binary }, python] = await Promise.all([findBlenderBinary(), pythonOf(root)])
  const model = visualModel({ ...project, ...house.world })
  const signs = Object.fromEntries(zoneIds.map(z => [z, zoneSignature(project, house.zones[z])]))
  const stageOf = z => path.join(dir, 'out-' + z)
  const plan = [
    { id: 'build', zone: null }, { id: 'decor', zone: null },
    ...zoneIds.flatMap(z => [...zoneSteps(house.zones[z], 'out-' + z, sunCount(house)), { id: 'publish' }].map(s => ({ ...s, zone: z })))]
  const costOf = s => state.seconds[(s.zone ? s.zone + '/' : '') + s.id] ?? SECONDS[s.id] ?? 30
  const job = { id, pid: process.pid, state: 'running', zones: zoneIds, zone: null, step: '准备', done: 0, total: plan.length, leftSeconds: Math.round(sum(plan.map(costOf))), startedAt: new Date().toISOString() }
  const save = () => writeJson(jobFile, job)
  await save()
  const awake = process.platform === 'darwin' ? spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }) : null
  awake?.on('error', () => {})
  let child = null, halted = null
  const halt = why => { halted ??= why; child?.kill('SIGTERM') }
  process.on('SIGTERM', () => halt('stop')); process.on('SIGINT', () => halt('stop'))
  const watch = setInterval(async () => {
    try {
      if (await stat(stopFile).then(() => true, () => false)) halt('stop')
      else if (await freeMb(dir) < STOP_MB) halt('disk')
    } catch { /* checked again on the next tick */ }
  }, 700)
  const check = () => { if (halted) throw Object.assign(new Error(halted === 'disk' ? '磁盘空间不足，已自动停止。已完成的步骤会保留。' : 'stopped'), { halted }) }
  async function exec(command, args, env) {
    check()
    const file = path.join(dir, 'step.log'), log = await open(file, 'w', 0o600)
    const nice = process.platform === 'win32' ? [command, args] : ['nice', ['-n', '10', command, ...args]]
    const code = await new Promise((resolve, reject) => {
      child = spawn(...nice, { cwd: dir, env: { ...process.env, ...env, RC_ROOT: root, RC_TOOLS: tools }, stdio: ['ignore', log.fd, log.fd] })
      child.once('error', reject); child.once('close', resolve)
    }).finally(() => { child = null; return log.close() })
    check()
    const text = await readFile(file, 'utf8'), lines = text.split(/\r?\n/)
    const notes = lines.filter(l => l.startsWith('##'))
    if (notes.length) await appendFile(path.join(dir, 'job.log'), notes.join('\n') + '\n')
    if (code) {
      await appendFile(path.join(dir, 'job.log'), text.slice(-6000) + '\n')
      throw new Error('“' + job.step + '”出错：' + (lines.findLast(l => /Error|错误/.test(l)) || lines.filter(Boolean).at(-1) || '退出码 ' + code).slice(0, 300))
    }
  }
  const blender = (blend, script, args, env) => exec(binary, ['-b', ...(blend ? [blend] : []), '--factory-startup', '--python-exit-code', '1', '--python', path.join(tools, script), '--', ...args.map(String)], env)
  async function command(zone, [kind, ...rest]) {
    const names = rest, [script, args, own] = rest, env = { SET: zone, ...(kind === 'dn' ? {} : own) }
    const at = 'zones/' + zone + '/'
    if (kind === 'final') return blender('scene/final.blend', script, args, env)
    if (kind === 'walk') return blender(at + 'walk.blend', script, args, env)
    if (kind === 'python') return exec(python, [path.join(tools, script), ...args.map(String)], env)
    // Denoise. A zone without this group has no file.
    const raw = []
    for (const name of names) if (await exists(path.join(dir, at + name + '.exr'))) raw.push(at + name + '.exr')
    if (!raw.length) return
    await blender(null, 'photo_denoise.py', raw, env)
    for (const file of raw) await rm(path.join(dir, file), { force: true })
  }
  try {
    const common = await scripts(['photo_common.py', 'photo_zone.py'])
    // A home dressed by hand has its own decor.py. Every other home uses the shared one.
    const own = await exists(path.join(dir, 'decor.py')), dress = own ? 'decor.py' : path.join(tools, 'photo_decor.py')
    const decor = await readFile(path.resolve(dir, dress), 'utf8') + await readFile(path.join(dir, 'cams.py'), 'utf8').catch(() => '') + (own ? '' : JSON.stringify(house.decor || {}))
    let chain = ''
    for (const s of plan) {
      check()
      const name = (s.zone ? s.zone + '/' : '') + s.id
      job.zone = s.zone && house.zones[s.zone].label; job.step = LABEL[s.id.split('-')[0]]
      job.leftSeconds = Math.round(sum(plan.slice(job.done).map(costOf)))
      await save()
      const started = Date.now()
      let key
      if (!s.zone) {
        // The scene holds every floor, so any design change rebuilds it. This takes about a minute.
        // It also stores absolute texture paths, so a moved project folder must rebuild too.
        chain = key = s.id === 'build' ? hash(dir, model, await scripts(['build_scene.py'])) : hash(chain, decor, common)
        const file = s.id === 'build' ? 'scene/base.blend' : 'scene/final.blend'
        if (state.keys[name] !== key || !await exists(path.join(dir, file))) {
          delete state.keys[name]; await writeJson(stateFile, state)
          await mkdir(path.join(dir, 'scene'), { recursive: true })
          if (s.id === 'build') {
            await writeFile(path.join(dir, 'scene', 'project.json'), JSON.stringify(model), { mode: 0o600 })
            await symlink(path.join(root, 'private', 'assets'), path.join(dir, 'scene', 'assets')).catch(e => { if (e.code !== 'EEXIST') throw e })
            await blender(null, 'build_scene.py', ['--project', path.join(dir, 'scene', 'project.json'), '--output', path.join(dir, 'scene', 'base.blend')], {})
          } else {
            await exec(binary, ['-b', 'scene/base.blend', '--factory-startup', '--python-exit-code', '1', '--python', dress], {})
          }
          if (!await exists(path.join(dir, file))) throw new Error('没有生成场景文件。')
          state.seconds[name] = Math.round((Date.now() - started) / 1000)
        }
      } else if (s.id === 'publish') await publishZone(root, s.zone, stageOf(s.zone), signs[s.zone], Object.keys(house.zones))
      else {
        const { light, label, ev, ...config } = house.zones[s.zone], folder = path.join(dir, 'zones', s.zone)
        if (s.fresh) chain = hash(dir, signs[s.zone], config, decor, common, draft)
        chain = key = hash(chain, await scripts(s.files), s.run, s.recolor ? house.recolor || [] : '', s.id === 'pack' ? light || {} : '')
        // PHOTO_ADOPT=prep,flip,far,lamp accepts earlier bakes of those steps although a script has changed since.
        const adopt = process.env.PHOTO_ADOPT?.split(',').some(p => p && s.id.startsWith(p)) && await exists(path.join(folder, 'walk.blend'))
        if (!adopt && (state.keys[name] !== key || s.id === 'pack')) {
          delete state.keys[name]; await writeJson(stateFile, state)
          if (s.fresh) await rm(folder, { recursive: true, force: true })
          await mkdir(path.join(folder, 'web'), { recursive: true })
          for (const n of s.clean ? await readdir(folder) : []) if (s.clean.some(c => n.startsWith(c))) await rm(path.join(folder, n), { force: true })
          if (s.id === 'pack') { await rm(stageOf(s.zone), { recursive: true, force: true }); if (!(await readdir(path.join(folder, 'web'))).some(n => n.endsWith('.glb') && n !== 'S.glb')) await command(s.zone, ['walk', 'photo_export.py', []]) }
          for (const c of s.run) await command(s.zone, c)
          if (s.id === 'pack') for (const n of await readdir(path.join(folder, 'web'))) if (n.endsWith('.glb') && n !== 'S.glb') await rm(path.join(folder, 'web', n))
          state.seconds[name] = Math.round((Date.now() - started) / 1000)
        }
      }
      if (key) { state.keys[name] = key; await writeJson(stateFile, state) }
      job.done++
    }
    Object.assign(job, { state: 'done', step: '完成', leftSeconds: 0 })
  } catch (e) {
    Object.assign(job, e.halted === 'stop' ? { state: 'stopped' } : { state: 'failed', error: e.message })
  } finally {
    clearInterval(watch)
    job.finishedAt = new Date().toISOString()
    await save()
    await rm(stopFile, { force: true }); await rm(lock, { force: true })
    awake?.kill()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === thisScript && process.argv[2] === 'run') {
  const [, , , root, id, ...zones] = process.argv
  run(root, id, zones).then(() => process.exit(0), e => { console.error(e); process.exit(1) })
}
