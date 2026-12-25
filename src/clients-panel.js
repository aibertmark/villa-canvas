// 「客户」面板：客户档案、全部链接的台账、到期提醒。
const STAGE = { active: '进行中', delivered: '已交付', archived: '已归档' }
const STATE = { live: '线上可打开', update_ready: '有新版未上传', packed: '只在本机', expired: '已到期', revoked: '已撤销', cleaned: '已清理', missing: '本机文件缺失', unknown: '没有上传记录' }
const DOING = { pack: '打包', push: '上传', extend: '延期', revoke: '撤销', clean: '清理', sync: '取回验收记录' }
const REVIEW = { waiting: '客户还没有同意约定', reviewing: '客户已同意，等待验收', changes: '客户提了修改意见', accepted: '客户已验收通过', auto: '到期自动通过', stopped: '验收期没走完链接就停了，不算通过' }
const NEWS = { agree: '同意了约定', accept: '验收通过', feedback: '提了修改意见' }
const exact = iso => new Date(iso).toLocaleString('zh-CN', { hour12: false })
const day = iso => new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })

/** 验收记录整理成可以直接阅读和打印的文字。 */
export function evidenceText(e) {
  const lines = ['客户验收记录', '', `方案：${e.title}`, `链接编号：${e.link}`, `访问网址：${e.site || ''}`, `取回时间：${e.synced ? exact(e.synced) : ''}`]
  for (const r of [e.result, ...e.result.earlier]) lines.push('', `版本 ${r.version}`, `上传时间：${exact(r.pushed)}`, `结果：${REVIEW[r.state]}${r.at ? '，' + exact(r.at) : ''}`, ...(r.deadline ? [`验收期：${exact(r.start)} 至 ${exact(r.deadline)}`] : []))
  lines.push('', '原始记录（时间与 IP 由访问程序记录，设备信息由客户浏览器提供）')
  for (const { key, event: v } of e.records) {
    lines.push('', `${exact(v.time)}  ${NEWS[v.type] || v.type}`, `  记录编号：${key}`, `  姓名：${v.name || '未填写'}`, `  IP：${v.ip}　${v.place} ${v.network}`, `  浏览器：${v.ua}`, `  设备：${Object.values(v.device).filter(Boolean).join('；')}`, `  设备标识：${v.fingerprint}`)
    if (v.round) lines.push(`  第 ${v.round} 次修改，共可提 ${v.revisions} 次`)
    for (const n of v.notes || (v.text ? [v] : [])) lines.push(`  位置：${n.roomName || ''}`, `  意见：${n.text}`)
    if (v.terms) lines.push('  当时显示的约定：', ...v.terms.map((t, i) => `    ${i + 1}. ${t}`))
  }
  return lines.join('\n') + '\n'
}

export function clientsPanel({ el, button, notify, dialog, body, badge, saveText }) {
  let data = null, busy = false, timer = 0, waiting = new Set(), asking = null, manual = false, tried = 0
  const call = async (method, input) => {
    const res = await fetch('/api/clients', { method, ...(input && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) })
    const answer = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(answer.error || '操作失败。')
    return answer
  }

  async function refresh() {
    clearTimeout(timer)
    data = await call('GET')
    for (const j of data.jobs) if (waiting.has(j.job) && j.state !== 'running') {
      waiting.delete(j.job)
      if (j.action === 'sync') {
        // 自动取回时没有新消息就不打扰。
        const news = j.result?.news || []
        if (news.length) notify('客户有新动态：' + news.slice(-3).map(n => `「${n.title}」${NEWS[n.type]}`).join('，'), true)
        else if (manual) notify(j.state === 'done' && !j.result.failed.length ? '没有新的验收记录。' : '验收记录没有取回：' + (j.error || j.result.failed[0].error), j.state !== 'done')
        manual = false
        continue
      }
      notify(j.state === 'done' ? (DOING[j.action] || '任务') + '完成。' + (j.result?.checked || '') : (DOING[j.action] || '任务') + '没有完成：' + (j.error || '请重试。'), j.state !== 'done')
    }
    badge.textContent = data.reminders.length || ''
    badge.hidden = !data.reminders.length
    if (data.jobs.some(j => j.state === 'running')) timer = setTimeout(() => refresh().catch(() => {}), 2000)
    if (dialog.open) draw()
    return data
  }
  async function act(input, method = 'POST') {
    if (busy) return
    busy = true; draw()
    try {
      const answer = await call(method, input)
      if (answer.job) waiting.add(answer.job.job)
      asking = null
      return answer
    } catch (e) { notify(e.message, true) } finally { busy = false; await refresh().catch(e => notify(e.message, true)) }
  }

  /** 打开面板时顺便取回新的验收记录，五分钟内不重复。 */
  async function sync(force) {
    if (!data || !force && Date.now() - tried < 3e5) return
    const wanted = [...new Set(data.links.filter(l => l.review && ['live', 'update_ready', 'expired'].includes(l.state)).map(l => l.client))]
    if (!wanted.length) return
    tried = Date.now()
    manual = force
    for (const client of wanted) await call('POST', { action: 'sync', client }).then(a => waiting.add(a.job.job), e => { if (force) notify(e.message, true) })
    await refresh()
  }
  async function keep(link) {
    try {
      const all = await call('POST', { action: 'evidence', client: link.client, id: link.id })
      saveText(`验收记录-${link.title || link.id}.txt`, evidenceText(all), 'text/plain;charset=utf-8')
    } catch (e) { notify(e.message, true) }
  }

  function reviewBox(link) {
    const r = link.review, box = el('div', '', 'client-review'), row = el('div', '', 'save-bar-acts')
    const more = r.state === 'reviewing' ? `，到 ${exact(r.deadline)} 自动通过` : ['accepted', 'auto'].includes(r.state) ? `，${exact(r.at)}${r.name ? '，' + r.name : ''}` : ''
    box.dataset.state = r.state
    box.append(el('strong', '验收：' + REVIEW[r.state] + more))
    if (r.revisions) box.append(el('small', `修改次数：已用 ${r.revisions.used} 次，共 ${r.revisions.limit} 次`))
    const said = [...r.feedback, ...r.earlier.flatMap(e => e.feedback.map(f => ({ ...f, old: true })))]
    for (const f of said) {
      const one = el('blockquote')
      one.append(el('p', f.text), el('small', [f.old && '上一版', f.roomName, f.name, exact(f.time)].filter(Boolean).join(' · ')))
      box.append(one)
    }
    row.append(press('更新', () => sync(true)))
    if (r.state !== 'waiting' || said.length) row.append(press('保存验收记录', () => keep(link)))
    row.append(el('small', r.synced ? '取回于 ' + exact(r.synced) : '还没有取回过'))
    box.append(row)
    return box
  }

  const field = (label, input) => { const box = el('label', '', 'client-field'); box.append(el('span', label), input); return box }
  const press = (text, run, kind = 'mini') => { const b = button(text, run, kind); b.disabled = busy; return b }

  // 会改变线上内容的操作，先写明后果，再点一次才执行。
  function confirmBox(link) {
    const box = el('div', '', 'client-ask'), { action } = asking
    const go = (text, extra) => press(busy ? '正在提交…' : text, () => act({ action, client: link.client, id: link.id, ...extra() }), 'primary')
    if (action === 'extend') {
      const days = el('input')
      Object.assign(days, { type: 'number', min: 1, max: 365, value: asking.days })
      days.oninput = () => { asking.days = days.value }
      box.append(field('延长天数', days), el('small', '网址和画面不变。拿到链接的人可以继续查看。'), go('确认延期', () => ({ days: Number(asking.days) })))
    } else if (action === 'revoke') box.append(el('small', '客户会立即打不开，线上文件随后删除。'), go('确认撤销', () => ({})))
    else box.append(el('small', `删除线上文件和本机分享包（${link.mb} MB），这个网址不能再恢复。设计和照片级画面不受影响。`), go('确认清理', () => ({})))
    box.append(press('取消', () => { asking = null; draw() }))
    return box
  }

  function linkRow(link) {
    const row = el('div', '', 'client-link'), acts = el('div', '', 'save-bar-acts')
    const until = !link.expires || link.state === 'cleaned' ? '' : link.daysLeft !== null ? `，${day(link.expires)} 到期，还剩 ${link.daysLeft} 天` : `，${day(link.expires)} 到期`
    const text = el('div')
    text.append(el('strong', link.title || '未命名链接'), el('small', (STATE[link.state] || link.state) + until))
    row.dataset.state = link.daysLeft !== null && link.daysLeft <= 3 ? 'soon' : link.state
    if (link.url && ['live', 'update_ready'].includes(link.state)) acts.append(press('复制链接', () => navigator.clipboard.writeText(link.url).then(() => notify('已复制链接。'), () => notify(link.url, true))))
    const running = data.jobs.find(j => j.client === link.client && j.state === 'running')
    const ask = (text, action) => { const b = press(text, () => { asking = { id: link.id, action, days: 14 }; draw() }); b.disabled ||= Boolean(running); acts.append(b) }
    if (link.canExtend) ask('延期', 'extend')
    if (['live', 'update_ready'].includes(link.state)) ask('撤销', 'revoke')
    if (link.canClean) ask('清理', 'clean')
    row.append(text, acts)
    if (link.draftRevisions !== undefined) {
      const times = el('input')
      Object.assign(times, { type: 'number', min: 0, max: 20, value: link.draftRevisions, disabled: busy || Boolean(running) })
      times.onchange = async () => { if (await act({ action: 'revisions', client: link.client, id: link.id, revisions: Number(times.value) })) notify('已改好，上传后对客户生效。') }
      const box = field('这次上传允许修改（次）', times)
      box.classList.add('client-times')
      row.append(box)
    }
    if (link.review) row.append(reviewBox(link))
    if (asking?.id === link.id) row.append(confirmBox(link))
    return row
  }

  function card(client) {
    const own = client.id === 'own', box = el('section', '', 'client-card'), head = el('div', '', 'client-head'), text = el('div')
    const links = data.links.filter(l => l.client === client.id), running = data.jobs.find(j => j.client === client.id && j.state === 'running')
    text.append(el('strong', client.name), el('small', own ? '主项目' : [client.id, client.broken || client.note].filter(Boolean).join(' · ')))
    head.append(text)
    if (!own) {
      const stage = el('select')
      stage.setAttribute('aria-label', client.name + ' 的阶段')
      for (const key in STAGE) { const o = el('option', STAGE[key]); o.value = key; o.selected = key === client.stage; stage.append(o) }
      stage.disabled = busy
      stage.onchange = () => act({ id: client.id, stage: stage.value }, 'PUT')
      const times = el('input'), box = field('可提修改（次）', times)
      Object.assign(times, { type: 'number', min: 0, max: 20, value: client.revisions ?? 1, disabled: busy, title: '客户最多可以提几次修改。只对之后打包的链接生效。' })
      times.onchange = () => act({ id: client.id, revisions: Number(times.value) }, 'PUT')
      box.classList.add('client-times')
      head.append(box, stage)
    }
    if (data.here === client.id) head.append(el('span', '当前项目', 'client-here'))
    else {
      const open = el('a', '打开项目', 'client-open')
      Object.assign(open, { href: '/client/' + client.id, target: '_blank', rel: 'noopener' })
      head.append(open)
    }
    box.append(head)
    if (running) box.append(el('p', running.action === 'sync' ? '正在取回验收记录…' : `正在${DOING[running.action] || '处理'}：${running.step}`))
    for (const l of links) box.append(linkRow(l))
    return box
  }

  let name = '', note = ''
  function draw() {
    if (!data) return body.replaceChildren(el('p', '正在读取客户档案…'))
    const make = el('section', '', 'client-new'), nameIn = el('input'), noteIn = el('input')
    Object.assign(nameIn, { value: name, maxLength: 60 }); Object.assign(noteIn, { value: note, maxLength: 500 })
    nameIn.oninput = () => { name = nameIn.value }
    noteIn.oninput = () => { note = noteIn.value }
    make.append(field('客户名', nameIn), field('备注', noteIn), press('新建客户', async () => {
      if (!name.trim()) return nameIn.focus()
      const made = await act({ action: 'create', name, note })
      if (made) { name = note = ''; draw(); notify(`已为「${made.name}」新建独立项目。`) }
    }, 'primary'))
    const parts = [make]
    if (data.reminders.length) {
      const todo = el('section', '', 'client-todo')
      todo.append(el('strong', '需要处理'))
      for (const r of data.reminders) todo.append(el('p', `${r.clientName} · ${r.title || '未命名链接'}：${r.text}`))
      parts.push(todo)
    }
    const open = data.clients.filter(c => c.stage !== 'archived'), closed = data.clients.filter(c => c.stage === 'archived')
    parts.push(...[{ id: 'own', name: '自己的项目' }, ...open].map(card))
    if (closed.length) {
      const more = el('details')
      more.open = body.querySelector('details')?.open || false
      more.append(el('summary', `已归档 ${closed.length} 位`), ...closed.map(card))
      parts.push(more)
    }
    body.replaceChildren(...parts)
  }

  return {
    open() { asking = null; dialog.showModal(); draw(); refresh().then(() => sync(false)).catch(e => body.replaceChildren(el('p', e.message))) },
    /** 打开页面时查一次，有事才提示。 */
    async remind() {
      const { reminders } = await refresh()
      if (reminders.length) notify(`有 ${reminders.length} 条客户链接需要处理，请点「客户」查看。`)
      await sync(false)
    }
  }
}
