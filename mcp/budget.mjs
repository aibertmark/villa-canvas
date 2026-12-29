// 装修预算：读取三档总价与分项，改单价、数量和费率，导出 Excel。
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { budgetItem, budgetSections, PRICE_DATE, tiers } from '../src/budget-items.js'
import { removeBudgetLine, renovationBudget, setBudgetLine, setBudgetOptions, tierText } from '../src/budget.js'
import { budgetWorkbook } from '../src/budget-xlsx.js'
import { adviceInput, ADVICE_TASK, applyAdvice, readAdvice } from '../src/budget-advice.js'

const number = (min, max, text) => z.number().min(min).max(max).describe(text)
const text = (max, note) => z.string().min(1).max(max).describe(note)
const flag = note => z.boolean().describe(note)
const sectionIds = budgetSections.map(s => s.id)
const caution = `金额为人民币元，是估算，不是报价。参考单价整理于 ${PRICE_DATE}，工程量来自设计图，不是现场实测。`

const brief = b => ({ total: Object.fromEntries(['low', 'mid', 'high'].map((k, i) => [k, b.total[i]])), summary: tierText(b.total), perSquare: b.perSquare, indoorArea: b.indoorArea })
const describe = r => ({ id: r.id, name: r.name, quantity: r.quantity, unit: r.unit, rates: r.rates, amounts: r.amounts, basis: r.basis, ...(r.include ? {} : { include: false }), ...(r.custom ? { custom: true } : {}),
  ...(r.changed ? { changed: true, ...(r.quantity !== r.auto ? { autoQuantity: r.auto } : {}) } : {}), ...(r.note ? { note: r.note } : {}) })

export function budgetTools(store, { define, edit, common, writeExport }) {
  define('rc_budget', {
    title: '装修预算', shared: Object.keys(common), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description: '按当前设计算出低、中、高三档装修总价：工程量自动量取，单价用参考价，可逐项改成报价。含人工、水电、门窗、定制、设备、家具和庭院。只要材料面积和已录单价时用 rc_run_audit。先用 show 取得项目编号。',
    shape: {
      id: text(48, '预算项目编号，来自 show').optional(), section: z.enum(sectionIds).describe('分类：' + budgetSections.map(s => s.id + ' ' + s.name).join('，')).optional(),
      name: text(80, '项目名称').optional(), unit: text(12, '单位，如 项、㎡').optional(), quantity: number(0, 1e6, '数量。替换自动量取的数').optional(),
      low: number(0, 1e8, '低档单价，元').optional(), mid: number(0, 1e8, '中档单价，元').optional(), high: number(0, 1e8, '高档单价，元').optional(), price: number(0, 1e8, '三档用同一个单价，适合已拿到报价时填').optional(),
      include: flag('是否计入总价').optional(), local: flag('是否随地区系数浮动').optional(), note: text(200, '备注，如报价来源和日期').optional(),
      clear: z.array(z.enum(['quantity', 'rates', 'include', 'note'])).max(4).describe('恢复成自动值的字段').optional(),
      region: number(.3, 3, '地区系数，1 为不调整').optional(), management: number(0, .5, '施工管理费率，如 0.08').optional(), contingency: number(0, .5, '不可预见费率，如 0.1').optional(),
      city: text(40, '城市，用于判断地区系数').optional(), brief: text(600, '用户对预算的要求，如总价目标').optional(),
      advice: z.record(z.string(), z.unknown()).describe('核算结果，格式见 review 返回的 task').optional(),
      all: flag('show 时连数量为 0 的项目一起返回').optional(), ...common
    },
    actions: {
      show: { read: true, about: '三档总价和分类小计。给 section 时返回这一类的逐项明细。', may: ['section', 'all'], run: async ({ section, all, scheme }) => {
        const { project, scheme: target } = await store.view(scheme), b = renovationBudget(project)
        const picked = b.sections.filter(s => !section || s.id === section)
        return { scheme: target, note: caution, tiers, options: b.options, ...brief(b), subtotal: b.subtotal, management: b.management, contingency: b.contingency,
          sections: picked.map(s => ({ id: s.id, name: s.name, amounts: s.amounts, ...(section ? { items: s.rows.filter(r => all || r.quantity || r.changed || r.custom).map(describe) } : { items: s.rows.filter(r => r.quantity && r.include).map(r => r.id) }) })),
          excluded: b.sections.flatMap(s => s.rows).filter(r => !r.include && r.quantity).map(r => ({ id: r.id, name: r.name, amounts: r.rates.map(v => Math.round(r.quantity * v * (r.local ? b.options.region : 1))) })),
          estimated: Object.entries(b.notes).map(([key, note]) => ({ quantity: key, note })) }
      } },
      quantities: { read: true, about: '逐间面积和自动量取的工程量。', run: async ({ scheme }) => {
        const { project, scheme: target } = await store.view(scheme), b = renovationBudget(project)
        return { scheme: target, rooms: b.rooms, quantities: b.quantities, notes: b.notes }
      } },
      review: { read: true, about: 'AI 核算第一步：返回核算规则和预算资料，由你核对单价、按城市调价、找漏项。不联网。得出结果后先用 apply 加 dryRun=true 预演，把建议讲给用户听，同意后再写入。', may: ['city', 'brief'], run: async ({ scheme, city, brief }) => {
        const { project, scheme: target } = await store.view(scheme)
        return { scheme: target, task: ADVICE_TASK, data: adviceInput(project, { city, brief }) }
      } },
      apply: { about: 'AI 核算第二步：检查 advice，一次写入全部可用的建议，备注标明「AI 估价」。用户已经填好的价不会改，dropped 列出没有采用的条目。', need: ['advice'], run: args => edit(args, p => {
        const { list: all, dropped, notes } = readAdvice(args.advice, p), list = all.filter(x => !x.like), before = brief(renovationBudget(p))
        for (const x of all) if (x.like) dropped.push(`漏项「${x.name}」：和已有的「${x.like}」相近，没有添加。确实需要时用 add_item`)
        applyAdvice(p, list)
        return { applied: list.map(({ key, type, custom, ...x }) => x), dropped, notes, before: before.total, ...after(p) }
      }) },
      set_item: { about: '改一项的数量、单价、备注或是否计入。price 与 low、mid、high 二选一，三档要一起给。', need: ['id'], may: ['name', 'unit', 'quantity', 'low', 'mid', 'high', 'price', 'include', 'local', 'note', 'clear'], run: args => edit(args, p => {
        const own = !budgetItem.has(args.id), patch = {}
        for (const k of ['quantity', 'include', 'note', ...(own ? ['name', 'unit', 'local'] : [])]) if (args[k] !== undefined) patch[k] = args[k]
        const wrong = own ? [] : ['name', 'unit', 'local'].filter(k => args[k] !== undefined)
        if (wrong.length) throw Error('系统自带的项目不能改 ' + wrong.join('、') + '。需要别的名称时用 add_item 另加一项。')
        const rates = ratesOf(args)
        if (rates) patch.rates = rates
        for (const k of args.clear || []) if (patch[k] !== undefined) throw Error(k + ' 不能同时修改和清除。'); else patch[k] = null
        if (!Object.keys(patch).length) throw Error('没有要改的内容。')
        setBudgetLine(p, args.id, patch)
        return after(p, args.id)
      }) },
      add_item: { about: '添加系统没有的项目，如扩建、加固、外墙修补。', need: ['section', 'name', 'unit', 'quantity'], may: ['id', 'low', 'mid', 'high', 'price', 'include', 'local', 'note'], run: args => edit(args, p => {
        const rates = ratesOf(args)
        if (!rates) throw Error('请给出 price，或同时给出 low、mid、high。')
        const id = args.id || 'extra_' + randomUUID().slice(0, 8)
        if (budgetItem.has(id) || p.budget?.extra?.some(x => x.id === id)) throw Error('ID「' + id + '」已存在。')
        p.budget ??= {}
        ;(p.budget.extra ??= []).push({ id, section: args.section, name: args.name, unit: args.unit, quantity: args.quantity, rates, ...Object.fromEntries(['include', 'local', 'note'].filter(k => args[k] !== undefined).map(k => [k, args[k]])) })
        return after(p, id)
      }) },
      remove_item: { about: '删除自己添加的项目。系统自带的项目用 set_item 设 include=false。', need: ['id'], run: args => edit(args, p => { removeBudgetLine(p, args.id); return after(p) }) },
      set_options: { about: '改地区系数、施工管理费率、不可预见费率。', may: ['region', 'management', 'contingency'], run: args => edit(args, p => {
        if (['region', 'management', 'contingency'].every(k => args[k] === undefined)) throw Error('没有要改的内容。')
        setBudgetOptions(p, args)
        return after(p)
      }) },
      reset: { about: '清除全部预算改动和自己添加的项目，恢复参考价。先征得用户同意。', run: args => edit(args, p => { delete p.budget; return after(p) }) },
      export: { read: true, about: '导出 Excel 到 private/exports，含汇总、分项、工程量和说明，带公式。', run: async ({ scheme }) => {
        store.writable()
        const { project, scheme: target } = await store.view(scheme), day = new Date().toISOString().slice(0, 10)
        const file = await writeExport(store.root, `budget-${target}-${day}-${randomUUID().slice(0, 8)}.xlsx`, budgetWorkbook(project, { date: day }))
        return { scheme: target, file, note: caution + '在 Excel 里改的内容不会回到项目。', ...brief(renovationBudget(project)) }
      } }
    }
  })
}

function ratesOf({ low, mid, high, price }) {
  const given = [low, mid, high].filter(v => v !== undefined)
  if (price !== undefined) { if (given.length) throw Error('price 与 low、mid、high 只能用一种。'); return [price, price, price] }
  if (!given.length) return null
  if (given.length < 3) throw Error('low、mid、high 要一起给出。')
  if (low > mid || mid > high) throw Error('三档单价应从低到高。')
  return [low, mid, high]
}

function after(project, id) {
  const b = renovationBudget(project), row = id && b.sections.flatMap(s => s.rows).find(r => r.id === id)
  return { ...brief(b), ...(row ? { item: describe(row) } : {}) }
}
