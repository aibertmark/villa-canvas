// 客户页面里的验收：先同意约定再进入，看完可以点“验收通过”或“提修改意见”。
// 结果由访问程序记录和判断，这里只负责显示和提交。
const el = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className })
const press = (text, run, className = '') => Object.assign(el('button', text, className), { type: 'button', onclick: run })
const when = ms => new Date(ms).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const here = new URL('review', location.href.replace(/[?#].*$/, ''))

function gpu() {
  try {
    const gl = document.createElement('canvas').getContext('webgl'), more = gl?.getExtension('WEBGL_debug_renderer_info')
    const name = gl ? String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : ''
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return name
  } catch { return '' }
}
// 约定里写明会记录这些信息。只取浏览器直接提供的，不读取任何个人文件。
const device = () => ({ platform: navigator.userAgentData?.platform || navigator.platform || '', languages: (navigator.languages || []).join(','), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
  screen: `${screen.width}x${screen.height}`, ratio: devicePixelRatio, touch: navigator.maxTouchPoints || 0, cores: navigator.hardwareConcurrency || 0, gpu: gpu() })

let status = null
const watchers = new Set()
function set(next) { status = next; for (const fn of watchers) fn() }
async function call(body) {
  let res
  try {
    res = await fetch(here, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, version: status.version, device: device() }) })
  } catch { throw Error('网络不通，请检查后重试。') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(data.error || '没有提交成功，请刷新后重试。')
  set(data)
  return data
}

/** 还能提几次修改。旧链接没有限制，返回 Infinity。 */
const left = () => status.revisions ? Math.max(0, status.revisions.limit - status.revisions.used) : Infinity

/** 一句话说明现在到了哪一步。 */
function progress() {
  const { state, deadline, at, receipt } = status
  return state === 'accepted' ? `已于 ${when(at)} 验收通过。验收编号 ${receipt}`
    : state === 'auto' ? `验收期已在 ${when(deadline)} 结束，按约定视为验收通过。`
    : state === 'changes' ? `已在 ${when(at)} 收到修改意见，不会自动通过。`
    : `请在 ${when(deadline)} 前验收，到期没有回应视为验收通过。`
}

/** 显示约定，等客户点同意。已经同意过这一版的直接继续。 */
export async function passGate(cover, before) {
  await call()
  if (!status.agreed) await new Promise(done => {
    document.title = cover.querySelector('h1').textContent = status.title
    const box = el('section', '', 'share-terms'), list = el('ol'), key = el('strong', `请注意：同意后 ${status.days} 天内没有验收也没有提意见，将视为验收通过。`), hint = el('p', '', 'share-problem')
    hint.setAttribute('role', 'alert')
    for (const line of status.terms) list.append(el('li', line))
    const agree = press('同意并进入', async () => {
      agree.disabled = true
      hint.textContent = ''
      try {
        await call({ action: 'agree' })
        // 凭据存在 Cookie 里，浏览器不收就取不到画面，先核对一次。
        await call()
        if (!status.agreed) throw Error('浏览器没有保存您的同意。请允许本站使用 Cookie，或换用系统浏览器打开。')
        box.remove(); cover.classList.remove('asking'); done()
      } catch (e) { hint.textContent = e.message; agree.disabled = false }
    }, 'share-agree')
    box.append(el('h2', '查看与验收约定'), list, key, agree, hint)
    cover.classList.add('asking')
    before.before(box)
  })
  const line = el('p', '', 'share-status'), show = () => { line.textContent = progress() }
  watchers.add(show); show()
  before.before(line)
  before.after(press(left() ? '验收或提意见' : '验收', () => openReview(), 'share-second'))
}

let sheet = null, form = '', draft = { name: '', text: '' }
// 边走边记的意见先存在客户自己的浏览器里，一起提交时才发出去。换了新版就不再带上旧的。
const MOST_NOTES = 30, shelf = () => 'notes:' + here.pathname + ':' + status.version
let notes = null
const noted = () => { if (notes) return notes; try { notes = JSON.parse(localStorage.getItem(shelf())) } catch { /* 无痕模式可能不让存 */ } return notes = Array.isArray(notes) ? notes : [] }
const keep = () => { try { notes.length ? localStorage.setItem(shelf(), JSON.stringify(notes)) : localStorage.removeItem(shelf()) } catch { /* 只留在当前页面 */ } }
// 填写时不能让按键传给漫游，否则打字会变成走动，按 Esc 会退出漫游。
window.addEventListener('keydown', e => {
  if (!sheet?.open) return
  e.stopImmediatePropagation()
  if (e.key === 'Escape') { e.preventDefault(); sheet.close() }
}, true)

export function openReview(where) {
  if (document.pointerLockElement) document.exitPointerLock()
  sheet?.remove()
  sheet = el('dialog', '', 'share-review')
  sheet.setAttribute('aria-label', '方案验收')
  const spot = where?.(), problem = el('p', '', 'share-problem')
  problem.setAttribute('role', 'alert')
  form = ''
  let busy = false, note = ''
  const send = async (body, thanks) => {
    if (busy) return
    busy = true; problem.textContent = ''; draw()
    try { await call(body); note = thanks; form = ''; if (body.action === 'feedback') { draft.text = ''; notes = []; keep() } } catch (e) { problem.textContent = e.message } finally { busy = false; draw() }
  }
  const field = (label, input, key) => {
    const box = el('label', '', 'share-field')
    input.value = draft[key]
    input.oninput = () => { draft[key] = input.value }
    box.append(el('span', label), input)
    return box
  }
  const submit = (text, run) => Object.assign(press(busy ? '正在提交…' : text, run, 'share-agree'), { disabled: busy })
  function draw() {
    const parts = [el('h2', '方案验收'), el('p', note || progress())]
    if (note) parts.push(el('p', progress()))
    const choose = name => () => { form = name; note = ''; problem.textContent = ''; draw() }
    if (form === 'accept') parts.push(field('您的姓名', Object.assign(el('input'), { maxLength: 40, autocomplete: 'name' }), 'name'), el('p', '确认后，表示您认可这一版设计效果。', 'share-small'),
      submit('确认验收通过', () => send({ action: 'accept', name: draft.name }, '已记录，谢谢您的确认。')))
    if (form === 'feedback') {
      const list = noted(), add = () => {
        if (!draft.text.trim()) return true
        if (list.length >= MOST_NOTES) { problem.textContent = `一次最多写 ${MOST_NOTES} 条，请合并几条。`; return false }
        list.push({ text: draft.text.trim(), ...spot }); draft.text = ''; keep()
        return true
      }
      if (list.length) {
        const all = el('ol', '', 'share-notes')
        list.forEach((n, i) => { const line = el('li'); line.append(el('span', n.text), el('small', n.roomName || ''), press('删除', () => { list.splice(i, 1); keep(); draw() })); all.append(line) })
        parts.push(all)
      }
      parts.push(field(list.length ? '再记一条' : '要修改的地方', Object.assign(el('textarea'), { rows: 4, maxLength: 2000 }), 'text'), ...(spot ? [el('p', `会附上当前位置：${spot.roomName}`, 'share-small')] : []),
        Object.assign(press('先记下，继续看', () => { if (!draft.text.trim()) return void (problem.textContent = '请先写下要修改的地方。'); if (add()) sheet.close(); else draw() }), { disabled: busy }),
        field('您的姓名（可不填）', Object.assign(el('input'), { maxLength: 40, autocomplete: 'name' }), 'name'),
        ...(left() < Infinity ? [el('p', `全部提交算 1 次修改，您还有 ${left()} 次。${left() === 1 ? '提交后不能再提修改，请确认都写全了。' : ''}`, 'share-warn')] : []),
        submit('全部提交', () => { problem.textContent = ''; if (!add()) return draw(); if (!list.length) return void (problem.textContent = '请写下修改意见。'); send({ action: 'feedback', notes: list, name: draft.name }, '意见已提交，设计方会看到。') }))
    }
    const row = el('div', '', 'share-row')
    if (form !== 'accept' && status.state !== 'accepted') row.append(press('验收通过', choose('accept'), form ? '' : 'share-agree'))
    if (form !== 'feedback' && left()) row.append(press(noted().length ? `修改意见（已记 ${noted().length} 条）` : '提修改意见', choose('feedback')))
    if (!form && !left() && status.state !== 'accepted') parts.push(el('p', status.revisions.limit ? `${status.revisions.limit} 次修改机会已用完。${status.state === 'changes' ? '请等设计方更新后再验收，满意的话也可以现在就通过。' : '看过后请选择验收通过，有问题请联系设计方。'}` : '这份设计不能在页面里提修改意见，请直接联系设计方。', 'share-small'))
    row.append(press(form ? '返回' : '关闭', () => form ? choose('')() : sheet.close()))
    parts.push(problem, row)
    sheet.replaceChildren(...parts)
    sheet.querySelector('input, textarea')?.focus({ preventScroll: true })
  }
  draw()
  document.body.append(sheet)
  sheet.showModal()
}

/** 漫游顶栏里的验收按钮，提意见时带上所在房间和视角。 */
export function reviewButton(tour) {
  tour.querySelector('.rt-top').append(press('验收', () => openReview(() => {
    const p = tour.where?.()
    return p && { room: p.room, roomName: p.name, view: p.view }
  }), 'share-tour'))
}
