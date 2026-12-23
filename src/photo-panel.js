// 「照片级」面板：哪些楼层已过期、更新、进度与停止。
const STATE = { ready: '最新', stale: '设计已改动，画面是旧的', missing: '还没有生成' }
export const span = seconds => {
  const m = Math.max(1, Math.round(seconds / 60))
  return m < 60 ? m + ' 分钟' : Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + m % 60 + ' 分钟' : '')
}

const KEY = 'room-canvas:photo-real'
/** What the baked picture shows. Lighting, switches, names and notes are not part of it. */
export const designKey = (project, finishes) => JSON.stringify([project.rooms.map(({ name, experience, services, ...r }) => ({ ...r, finishes: finishes?.[r.id] || r.finishes })),
  project.items?.map(i => [i.id, i.room, i.asset, i.size, i.scale, i.position, i.rotation, i.cabinet]), project.walls, project.materials, project.facade, project.render?.layout, project.wallThicknessMm])

/** Rooms with a current baked picture. `version` changes when any of it was baked again. */
const current = zones => Object.assign(new Set(zones.filter(z => z.state === 'ready').flatMap(z => z.rooms)), { version: zones.map(z => z.bakedAt).join() })

export function photoPanel({ el, button, notify, redraw, active, dirty }) {
  let enabled = true, saved = null, version = null
  try { enabled = localStorage.getItem(KEY) !== '0' } catch { /* keep the default */ }
  let status = null, chosen = null, busy = false, timer = 0, seen = null
  async function call(method, body) {
    const res = await fetch('/api/photo', { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '操作失败。')
    return data
  }
  async function refresh() {
    clearTimeout(timer)
    try { status = await call('GET') } catch (e) { status = { ready: false, reason: e.message, zones: [], job: null } }
    const job = status.job, running = job?.state === 'running'
    if (seen && !running && seen === job?.id) {
      chosen = null
      notify(job.state === 'done' ? '照片级画面已更新。正在「沉浸体验」或「写实漫游」里的话，退出再进入即可看到。' : job.state === 'stopped' ? '已停止更新，原来的画面不受影响。' : '照片级更新没有完成：' + (job.error || '后台任务中断了。'))
    }
    seen = running ? job.id : null
    if (running) timer = setTimeout(refresh, 2000)
    if (active() || !running) redraw()
  }
  async function act(method, body, done) {
    if (busy) return
    busy = true; redraw()
    try { await call(method, body); if (done) notify(done) } catch (e) { notify(e.message) } finally { busy = false }
    await refresh()
  }
  function draw(panel) {
    if (!status) return panel.append(el('p', '正在检查照片级画面…'))
    const job = status.job, running = job?.state === 'running', intro = el('section', '', 'detail')
    intro.append(el('strong', '照片级画面'), el('p', '「沉浸体验」「写实漫游」和「3D 实景」用的画面，由本机 Blender 按已保存的设计计算光照。更新期间可以照常使用项目，完成前一直显示原来的画面。'))
    const show = el('label', '', 'photo-zone'), tick = el('input'), words = el('span')
    tick.type = 'checkbox'; tick.checked = enabled
    tick.onchange = () => { enabled = tick.checked; try { localStorage.setItem(KEY, enabled ? '1' : '0') } catch { /* this session only */ } redraw() }
    words.append(el('strong', '「3D 实景」也显示照片级'), el('small', '编辑家具、材质和水电时，或设计有改动时，自动换回实时画面。'))
    show.append(tick, words)
    intro.append(show)
    panel.append(intro)
    if (status.reason) panel.append(el('p', status.reason, 'photo-reason'))
    if (!status.zones.length) return
    chosen ??= new Set(status.zones.filter(z => z.state !== 'ready').map(z => z.id))
    const list = el('section', '', 'detail')
    for (const z of status.zones) {
      const row = el('label', '', 'photo-zone'), box = el('input'), text = el('span')
      box.type = 'checkbox'; box.checked = running ? job.zones.includes(z.id) : chosen.has(z.id); box.disabled = running || busy || !status.ready
      box.onchange = () => { box.checked ? chosen.add(z.id) : chosen.delete(z.id); redraw() }
      text.append(el('strong', z.label), el('small', STATE[z.state] + (z.bakedAt ? ' · ' + new Date(z.bakedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')))
      row.append(box, text); row.dataset.state = z.state
      list.append(row)
    }
    panel.append(list)
    if (running) {
      const card = el('section', '', 'detail'), bar = el('progress')
      bar.max = job.total; bar.value = job.done; bar.setAttribute('aria-label', '更新进度')
      card.append(el('strong', '正在更新' + (job.zone ? ' ' + job.zone : '')), el('p', job.step + ' · 第 ' + Math.min(job.done + 1, job.total) + ' / ' + job.total + ' 步 · 大约还要 ' + span(job.leftSeconds)), bar)
      const stop = button(busy ? '正在停止…' : '停止更新', () => act('DELETE'), 'muted full')
      stop.disabled = busy
      panel.append(card, stop, el('small', '停止后，做完的步骤会保留，下次接着算。'))
      return
    }
    if (job && ['failed', 'interrupted'].includes(job.state)) panel.append(el('p', '上次更新没有完成：' + (job.error || '后台任务中断了，再点一次会接着算。'), 'photo-reason'))
    const minutes = status.zones.filter(z => chosen.has(z.id)).reduce((s, z) => s + z.minutes, 0)
    const go = button(busy ? '正在启动…' : '更新照片级画面', () => act('POST', { zones: [...chosen] }, '已开始更新照片级画面，可以继续使用项目。'), 'primary full')
    go.disabled = busy || !status.ready || !chosen.size
    panel.append(go, el('small', chosen.size ? '预计 ' + span(minutes * 60) + '。电脑会比较忙，请接上电源。' : '所有楼层都是最新的。需要重做时可以勾选楼层。'))
    if (dirty()) panel.append(el('small', '有修改还没保存，更新只按已保存的设计计算。'))
  }
  /** Rooms whose baked picture matches what is on screen. `mark` changes whenever the project is loaded or saved. */
  function rooms(project, finishes, mark, clean) {
    const key = designKey(project, finishes)
    if (clean && mark !== version) { version = mark; if (saved !== key) { saved = key; status = null; refresh() } }
    if (!enabled || !status || key !== saved) return null
    return current(status.zones)
  }
  return { refresh, draw, rooms }
}
