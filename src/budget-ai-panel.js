// 预算面板里的「AI 核算」：填城市和要求，看 AI 的建议，勾选后写进预算。
import { adviceText, applyAdvice, parseAdvice, readAdvice } from './budget-advice.js'
import { money, renovationBudget } from './budget.js'
import { button, el } from './dom.js'

const state = { city: null, brief: '', busy: false, answer: null, model: '', off: new Set(), owner: '', key: null, error: '' }
const chips = ['总价控制在 300 万以内', '北方，要做水地暖', '厨房和卫生间用好一点的牌子', '看看有没有漏项']
const wan = v => (v / 10000).toFixed(1) + ' 万'
const rateText = rates => rates.map(money).join(' / ')

export function aiBox({ design, project, scheme, readOnly, notify, changed, edit }) {
  const owner = scheme + design.title
  // 换了项目或方案，旧建议不再适用。
  if (state.owner !== owner) Object.assign(state, { owner, answer: null, error: '', off: new Set(), city: design.site?.place || state.city || '' })
  const box = el('section', '', 'budget-ai'), where = { city: state.city, brief: state.brief }
  box.append(el('h3', 'AI 核算'), el('p', '让 AI 核对单价、按城市调价，并找出可能漏掉的工程。先给你看建议，勾选后才写进预算。'))
  if (state.answer) return showAdvice(box, { design, project, notify, changed, edit })

  const city = Object.assign(el('input'), { value: state.city, maxLength: 40, placeholder: '城市，如 杭州', ariaLabel: '城市' })
  city.oninput = () => { state.city = city.value }
  const brief = Object.assign(el('textarea'), { value: state.brief, maxLength: 600, rows: 3, placeholder: '有什么要求？可以不填。', ariaLabel: '对预算的要求' })
  brief.oninput = () => { state.brief = brief.value }
  const quick = el('div', '', 'budget-chips')
  for (const text of chips) quick.append(button(text, () => { state.brief = brief.value = [brief.value.trim(), text].filter(Boolean).join('；').slice(0, 600) }))
  const run = button(state.busy ? 'AI 正在核算，可能要一两分钟…' : '开始 AI 核算', async () => {
    Object.assign(state, { busy: true, error: '' })
    changed()
    try {
      const reply = await fetch('/api/budget/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: design, city: state.city, brief: state.brief }) })
      const body = await reply.json().catch(() => ({}))
      if (!reply.ok) throw Error(body.error || 'AI 核算没有完成。')
      if (state.owner === owner) accept(body.answer, body.model, design)
    } catch (error) { state.error = error.message; notify(error.message) }
    state.busy = false
    changed()
  }, 'primary full')
  run.disabled = state.busy || readOnly || state.key === false
  box.append(city, brief, quick, run)
  if (state.error) box.append(el('p', state.error, 'budget-warn'))
  box.append(el('small', readOnly ? '示例项目不调用 AI。打开自己的项目后可以用。' : state.key === false ? '还没有保存 AI 密钥。到「编辑 → AI 识图」里填写后就能用，也可以用下面的办法。'
    : '点开始后，城市、要求、各房间类型和面积、材质名称、工程量、自己添加的项目名称和单价会发给你配置的 AI 服务，可能产生少量费用。不发项目名称、房间名、图纸和备注。'))
  if (state.key === null && !readOnly) {
    fetch('/api/render/config').then(r => r.json()).then(r => { state.key = Boolean(r.config?.hasVisionApiKey); if (!state.key) changed() }).catch(() => {})
  }

  const other = el('details'), paste = Object.assign(el('textarea'), { rows: 4, placeholder: '把 AI 的回答粘贴到这里', ariaLabel: 'AI 的回答' })
  other.append(el('summary', '用其他 AI 核算'), el('p', '复制资料发给任意 AI，再把它的回答粘贴回来。'),
    button('复制给其他 AI', async () => {
      try { await navigator.clipboard.writeText(adviceText(design, { ...where, city: state.city, brief: state.brief })); notify('已复制。发给 AI 后，把回答粘贴回来。') } catch { notify('浏览器不让复制，请允许使用剪贴板后再试。') }
    }), paste,
    button('读取回答', () => { try { accept(parseAdvice(paste.value), '其他 AI', design); changed() } catch (error) { notify(error.message) } }))
  box.append(other)
  return box
}

function accept(answer, model, design) {
  const { list } = readAdvice(answer, design)
  // 用户自己添加的项目、和已有项目相近的漏项默认不勾选，由用户决定。
  Object.assign(state, { answer, model, error: '', off: new Set(list.filter(x => x.custom || x.like).map(x => x.key)) })
}

function showAdvice(box, { design, project, notify, changed, edit }) {
  const { list, dropped, notes } = readAdvice(state.answer, design), before = renovationBudget(design).total
  const picked = () => list.filter(x => !state.off.has(x.key)), sum = el('p', '', 'budget-ai-sum'), take = button('', () => {
    const chosen = picked()
    edit(() => { applyAdvice(project, chosen); state.answer = null })
    if (!state.answer) notify(`已采用 ${chosen.length} 条建议。用撤销可以退回，保存后写入文件。`)
  }, 'primary full')
  const refresh = () => {
    const trial = structuredClone(design), chosen = picked()
    applyAdvice(trial, chosen)
    const after = renovationBudget(trial).total
    sum.textContent = `采用后：低档 ${wan(before[0])} → ${wan(after[0])}，中档 ${wan(before[1])} → ${wan(after[1])}，高档 ${wan(before[2])} → ${wan(after[2])}`
    take.textContent = `采用勾选的 ${chosen.length} 条`
    take.disabled = !chosen.length
  }
  box.append(el('p', list.length ? `${state.model} 给了 ${list.length} 条建议。价格是 AI 按经验估的，没有查当天报价，签合同前以厂家报价为准。` : `${state.model} 看过了，没有要改的单价和漏项。`))
  if (list.length) box.append(sum)
  for (const [title, type] of [['地区', 'region'], ['改价', 'item'], ['可能漏掉的工程', 'new']]) {
    const rows = list.filter(x => x.type === type)
    if (rows.length) box.append(el('h4', title))
    for (const x of rows) {
      const row = el('label', '', 'budget-tip'), tick = Object.assign(el('input'), { type: 'checkbox', checked: !state.off.has(x.key) }), words = el('span')
      tick.onchange = () => { if (tick.checked) state.off.delete(x.key); else state.off.add(x.key); refresh() }
      words.append(el('b', x.name + (x.custom ? ' · 你添加的' : '')))
      if (type === 'region') words.append(el('span', `${x.from} → ${x.value}`))
      if (type === 'new') words.append(el('span', `${x.quantity} ${x.unit}，单价 ${rateText(x.rates)}`))
      if (type === 'item' && x.rates) words.append(el('span', `每${x.unit} ${rateText(x.from)}`, 'was'), el('span', `改为 ${rateText(x.rates)}`))
      if (x.include !== undefined) words.append(el('span', x.include ? '计入总价' : '不计入总价'))
      if (x.like) words.append(el('span', `和已有的「${x.like}」相近，确认没有重复再勾选`, 'budget-warn'))
      if (x.reason) words.append(el('small', x.reason))
      row.append(tick, words)
      box.append(row)
    }
  }
  if (notes.length) { box.append(el('h4', 'AI 的说明')); for (const n of notes) box.append(el('p', n)) }
  if (dropped.length) {
    const more = el('details')
    more.append(el('summary', `有 ${dropped.length} 条不能用，已略过`), ...dropped.map(t => el('p', t)))
    box.append(more)
  }
  if (list.length) box.append(take)
  box.append(button(list.length ? '放弃这次建议' : '返回', () => { state.answer = null; changed() }, 'full'))
  if (list.length) refresh()
  return box
}
