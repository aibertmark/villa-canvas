// 侧栏里的「装修预算」：三档总价、分类明细、逐项改价和导出 Excel。
import { budgetItem, budgetSections } from './budget-items.js'
import { budgetOptions, money, removeBudgetLine, renovationBudget, setBudgetLine, setBudgetOptions } from './budget.js'
import { budgetWorkbook } from './budget-xlsx.js'
import { aiBox } from './budget-ai-panel.js'
import { button, el, saveText, select } from './dom.js'

// 重画侧栏时保留展开状态。
const opened = new Set()
const wan = v => (v / 10000).toFixed(1) + ' 万'

function fold(key, title, amount, className) {
  const box = el('details', '', className), head = el('summary')
  box.open = opened.has(key)
  box.ontoggle = () => { if (box.open) opened.add(key); else opened.delete(key) }
  head.append(el('span', title), el('b', amount))
  box.append(head)
  return box
}

function numberField(label, value, onChange, { max = 1e8, step = 'any', placeholder = '' } = {}) {
  const wrap = el('label', label), input = el('input')
  Object.assign(input, { type: 'number', min: 0, max, step, value: value ?? '', placeholder })
  input.onchange = () => { if (input.checkValidity()) onChange(input.value === '' ? null : input.valueAsNumber); else input.reportValidity() }
  wrap.append(input)
  return wrap
}

export function budgetPanel(panel, { design, project, other, scheme, readOnly, notify, changed }) {
  const b = renovationBudget(design), options = budgetOptions(project)
  const edit = change => {
    try { change(); if (project.budget) project.version = 2 } catch (error) { return notify(error.message) }
    changed()
  }
  const line = (id, patch) => edit(() => setBudgetLine(project, id, patch))

  const totals = el('div', '', 'budget-totals')
  for (const [i, name] of ['低档', '中档', '高档'].entries()) {
    const card = el('div')
    card.append(el('span', name), el('strong', wan(b.total[i])), el('small', b.perSquare[i] === null ? '' : `每㎡ ${money(b.perSquare[i])}`))
    totals.append(card)
  }
  panel.append(totals, el('p', `方案 ${scheme}，室内 ${b.indoorArea} ㎡。这是估算，不是报价。工程量按设计图量取，单价是参考价，拿到报价后点开项目改掉。`))
  const rest = renovationBudget(other).total
  if (rest.join() !== b.total.join()) panel.append(el('p', `另一方案：低档 ${wan(rest[0])}，中档 ${wan(rest[1])}，高档 ${wan(rest[2])}。`))
  panel.append(aiBox({ design, project, scheme, readOnly, notify, changed, edit }))
  panel.append(button('导出预算 Excel', () => {
    saveText(`budget-${scheme}.xlsx`, budgetWorkbook(design), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    notify('已导出预算。在 Excel 里改的内容不会回到这里。')
  }))

  const rates = el('div', '', 'budget-fields budget-options')
  const percent = v => Math.round(v * 1000) / 10
  rates.append(numberField('地区系数', options.region, v => edit(() => setBudgetOptions(project, { region: v ?? 1 })), { max: 3 }),
    numberField('管理费 %', percent(options.management), v => edit(() => setBudgetOptions(project, { management: (v ?? 8) / 100 })), { max: 50 }),
    numberField('不可预见 %', percent(options.contingency), v => edit(() => setBudgetOptions(project, { contingency: (v ?? 10) / 100 })), { max: 50 }))
  panel.append(rates, el('h3', '分类明细（按中档显示）'))

  for (const s of b.sections) {
    const shown = s.rows.filter(r => r.quantity || r.changed || r.custom)
    if (!shown.length) continue
    const box = fold(s.id, s.name, wan(s.amounts[1]), 'review-group budget-section')
    for (const r of shown) {
      const mark = r.custom ? ' · 自填' : r.changed ? ' · 已改' : ''
      const row = fold(s.id + '/' + r.id, r.name + mark, r.include ? money(r.amounts[1]) : '不计入', r.include ? 'budget-row' : 'budget-row off')
      const include = el('input'), check = el('label', '', 'budget-check')
      Object.assign(include, { type: 'checkbox', checked: r.include })
      include.onchange = () => line(r.id, { include: include.checked === (r.custom || !budgetItem.get(r.id).off) ? null : include.checked })
      check.append(include, el('span', '计入总价'))
      const fields = el('div', '', 'budget-fields')
      fields.append(numberField(`数量（${r.unit}）`, r.quantity, v => line(r.id, { quantity: v }), { max: 1e6 }),
        ...['低档单价', '中档单价', '高档单价'].map((name, i) => numberField(name, r.rates[i], v => line(r.id, { rates: v === null && !r.custom ? null : r.rates.map((old, n) => n === i ? v ?? old : old) }))))
      const note = el('input')
      Object.assign(note, { value: r.note, maxLength: 200, placeholder: '备注，如报价来源和日期', ariaLabel: r.name + ' 备注' })
      note.onchange = () => line(r.id, { note: note.value.trim() || null })
      row.append(fields, note, check, el('p', r.custom ? '自己添加的项目。' : `单价来源：${r.basis}。${r.quantity !== r.auto ? `自动量取的数量是 ${r.auto}。` : ''}`))
      if (r.custom) row.append(button('删除这一项', () => edit(() => removeBudgetLine(project, r.id)), 'full'))
      else if (r.changed) row.append(button('恢复参考价和自动数量', () => line(r.id, { quantity: null, rates: null, include: null, note: null }), 'full'))
      box.append(row)
    }
    panel.append(box)
  }
  const sums = el('dl', '', 'budget-sums')
  for (const [name, v] of [['小计', b.subtotal], ['施工管理费', b.management], ['不可预见费', b.contingency], ['总价', b.total]]) sums.append(el('dt', name), el('dd', money(v[1])))
  panel.append(sums, addForm(project, edit))
}

function addForm(project, edit) {
  const box = fold('add', '添加图上没有的项目', '', 'review-group budget-section'), form = el('form', '', 'edit-form')
  const input = (label, attributes) => {
    const node = Object.assign(el('input'), { placeholder: label, ariaLabel: label, required: true, ...attributes })
    form.append(node)
    return node
  }
  let section = 'civil'
  form.append(select(budgetSections.map(s => [s.id, s.name]), section, v => { section = v }, '分类'))
  const name = input('名称，如 厨房扩建', { maxLength: 80 }), unit = input('单位，如 项', { maxLength: 12, value: '项' })
  const count = { type: 'number', min: 0, step: 'any' }
  const quantity = input('数量', { ...count, max: 1e6, value: 1 }), rates = ['低档单价', '中档单价', '高档单价'].map(t => input(t, { ...count, max: 1e8 }))
  const add = button('添加', () => {}, 'primary full')
  add.type = 'submit'
  form.append(add)
  form.onsubmit = event => {
    event.preventDefault()
    edit(() => {
      const values = rates.map(r => r.valueAsNumber)
      if (values[0] > values[1] || values[1] > values[2]) throw Error('三档单价应从低到高。')
      project.budget ??= {}
      ;(project.budget.extra ??= []).push({ id: 'extra_' + crypto.randomUUID().slice(0, 8), section, name: name.value.trim(), unit: unit.value.trim(), quantity: quantity.valueAsNumber, rates: values })
      opened.add(section)
    })
  }
  box.append(form)
  return box
}
