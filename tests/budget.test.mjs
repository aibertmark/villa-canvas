import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { strFromU8, unzipSync } from 'three/addons/libs/fflate.module.js'
import { budgetItems, budgetSections } from '../src/budget-items.js'
import { removeBudgetLine, renovationBudget, setBudgetLine, setBudgetOptions, takeoff } from '../src/budget.js'
import { budgetWorkbook } from '../src/budget-xlsx.js'
import { clientProject } from '../src/share/pack.js'
import { validateProject } from '../src/validate.js'
import { exampleProject } from './support.mjs'

const tour = async () => JSON.parse(await readFile(path.join(import.meta.dirname, '../example/tour.json'), 'utf8'))
const row = (b, id) => b.sections.flatMap(s => s.rows).find(r => r.id === id)
const room = (id, kind, x, z, width, depth, more = {}) => ({ id, name: id, kind, x, z, width, depth, height: 3, finishes: { floor: 'tile', wall: 'paint', wood: 'oak' }, openings: [], customFurnished: true, ...more })
/** 地下室加一层：卧室、卫生间、露台，数字都能手算。 */
const house = () => ({ version: 2, title: '虚构两层', routes: [], materials: [
  { id: 'tile', name: '柔光大板砖', surface: 'floor', color: '#cccccc' }, { id: 'wood', name: '人字拼橡木', surface: 'floor', color: '#cccccc' }, { id: 'stone', name: '洞石', surface: 'floor', color: '#cccccc' },
  { id: 'paint', name: '白墙', surface: 'wall', color: '#ffffff' }, { id: 'art', name: '艺术漆', surface: 'wall', color: '#ffffff' }, { id: 'oak', name: '橡木', surface: 'wood', color: '#aa8866' }],
rooms: [
  room('cellar', 'empty', 0, 0, 4, 5, { level: -1, elevation: -3.2 }),
  room('bed', 'sleep', 0, 0, 4, 5, { finishes: { floor: 'wood', wall: 'art', wood: 'oak' }, openings: [{ id: 'win', kind: 'window', wall: 0, offset: 1, width: 2, height: 1.5, sill: .9 }, { id: 'to_bath', kind: 'door', wall: 1, offset: .5, width: .8, height: 2.1 }, { id: 'to_deck', kind: 'door', wall: 2, offset: 1, width: 1.8, height: 2.4 }, { id: 'entry', kind: 'door', wall: 3, offset: 1, width: 1, height: 2.2 }] }),
  room('wc', 'bath', 4, 0, 2, 2, { finishes: { floor: 'stone', wall: 'paint', wood: 'oak' } }),
  room('deck', 'terrace', 0, 5, 4, 2, { finishes: { floor: 'stone', wall: 'paint', wood: 'oak' } })],
items: [
  { id: 'ward', name: '定制通顶衣柜', room: 'bed', position: [1, 0, 4], size: [2, 2.5, .6] }, { id: 'panel', name: '床头护墙板', room: 'bed', position: [2, 0, 1], size: [2, 2.5, .05] },
  { id: 'bed1', name: '双人床', room: 'bed', position: [2, 0, 2], size: [1.8, 1, 2] }, { id: 'table1', name: '床头柜', room: 'bed', position: [.3, 0, 2], size: [.4, .5, .4] },
  { id: 'wc1', name: '智能马桶', room: 'wc', position: [.5, 0, .5], size: [.4, .7, .7] }, { id: 'sofa1', name: '户外沙发', room: 'deck', position: [1, 0, 1], size: [1, .8, .8] }] })

test('工程量按材质、用途和门窗归类，共墙门只算一次', () => {
  const p = validateProject(house()), { quantities: q, notes, rooms } = takeoff(p)
  assert.deepEqual([q.floorSlab, q.floorHerringbone, q.floorStone, q.terrace, q.indoor, q.levels], [20, 20, 4, 8, 44, 2])
  // 窗 3 ㎡，加 1.8 米宽无扇推拉门 4.32 ㎡。
  assert.deepEqual([q.window, q.door, q.entryDoor, q.gate, q.curtain], [7.32, 1, 1, undefined, 2])
  // 卧室四面墙 54 ㎡，减洞口 3 + 1.68 + 4.32 + 2.2，再减柜子和护墙板各 5 ㎡。
  assert.equal(q.wallArt, 32.8)
  assert.deepEqual([q.cabinet, q.panel, q.bed, q.small, q.sofa], [5, 5, 1, 1, 0])
  // 卫生间周长 8 米：防水到 1.8 米，墙砖贴到 2.7 米再减门洞。
  assert.deepEqual([q.proofBath, q.bathWall], [18.4, 19.92])
  // 地下室四面都临土：地面 20 加外墙 18 × 3。
  assert.deepEqual([q.damp, q.basement, q.basementBath], [74, 1, 0])
  assert.deepEqual([q.toilet, q.basin], [1, 1])
  assert.match(notes.basin, /还没摆洁具/)
  assert.match(notes.pointPower, /只有 0 个点位/)
  assert.deepEqual(rooms.map(r => r.use), ['室内', '室内', '卫生间', '户外'])
})

test('示例户型的三档总价能算出，且逐档升高', async () => {
  for (const p of [exampleProject(), await tour()]) {
    const before = JSON.stringify(p), b = renovationBudget(p)
    assert.equal(JSON.stringify(p), before)
    assert.ok(b.total[0] > 0 && b.total[0] < b.total[1] && b.total[1] < b.total[2])
    for (const i of [0, 1, 2]) {
      const sum = b.sections.reduce((n, s) => n + s.amounts[i], 0)
      assert.ok(Math.abs(sum - b.subtotal[i]) < .1)
      assert.equal(Math.round((b.subtotal[i] + b.management[i] + b.contingency[i]) / 1000) * 1000, b.total[i])
    }
  }
})

test('参考单价表：编号唯一，三档从低到高，每项都有对应的工程量', () => {
  assert.equal(new Set(budgetItems.map(i => i.id)).size, budgetItems.length)
  const sections = new Set(budgetSections.map(s => s.id))
  for (const i of budgetItems) {
    assert.ok(sections.has(i.section), i.id)
    assert.ok(i.rates.length === 3 && i.rates[0] > 0 && i.rates[0] <= i.rates[1] && i.rates[1] <= i.rates[2], i.id)
  }
})

test('改数量、单价、地区和取舍都算进总价，恢复后不留痕迹', () => {
  const p = house(), before = renovationBudget(p)
  setBudgetLine(p, 'bed', { quantity: 2, rates: [1000, 2000, 3000], note: '家具店报价' })
  assert.deepEqual(row(renovationBudget(p), 'bed').amounts, [2000, 4000, 6000])
  setBudgetLine(p, 'floor_heating', { include: true })
  setBudgetOptions(p, { region: 1.2 })
  setBudgetLine(p, 'level', { include: false })
  const b = renovationBudget(validateProject(p))
  assert.deepEqual(row(b, 'floor_heating').amounts, [150, 220, 330].map(v => +(33 * v * 1.2).toFixed(2)))
  assert.deepEqual(row(b, 'level').amounts, [0, 0, 0])
  // 家具不随地区浮动。
  assert.deepEqual(row(b, 'bed').amounts, [2000, 4000, 6000])

  p.budget.extra = [{ id: 'annex', section: 'civil', name: '厨房扩建', unit: '项', quantity: 1, rates: [10000, 20000, 30000], local: true }]
  assert.deepEqual(row(renovationBudget(validateProject(p)), 'annex').amounts, [12000, 24000, 36000])
  assert.throws(() => setBudgetLine(p, 'annex', { quantity: null }), /不能清空/)
  assert.throws(() => setBudgetLine(p, 'nothing', { quantity: 1 }), /没有编号/)
  assert.throws(() => removeBudgetLine(p, 'level'), /只能删除自己添加的/)
  removeBudgetLine(p, 'annex')
  for (const id of ['bed', 'floor_heating', 'level']) setBudgetLine(p, id, { quantity: null, rates: null, include: null, note: null })
  setBudgetOptions(p, { region: 1 })
  assert.equal(p.budget, undefined)
  assert.deepEqual(renovationBudget(p).total, before.total)
})

test('预算设置严格校验', () => {
  const bad = budget => assert.throws(() => validateProject({ ...house(), budget }), Error, JSON.stringify(budget))
  bad({ region: 9 }); bad({ other: 1 }); bad({ lines: { ghost: { quantity: 1 } } }); bad({ lines: { bed: { quantity: -1 } } }); bad({ lines: { bed: { rates: [1, 2] } } }); bad({ lines: { bed: { include: 'no' } } })
  bad({ extra: [{ id: 'bed', section: 'civil', name: '重名', unit: '项', quantity: 1, rates: [1, 2, 3] }] }); bad({ extra: [{ id: 'x1', section: 'nowhere', name: '分类不对', unit: '项', quantity: 1, rates: [1, 2, 3] }] })
  assert.throws(() => validateProject({ ...exampleProject(), budget: { region: 1 } }), /不支持的字段/)
})

test('Excel 含四张表、公式和算好的值，文字不会变成公式或破坏文件', () => {
  const p = house()
  p.title = '甲 & 乙 <样板>'
  p.budget = { extra: [{ id: 'annex', section: 'civil', name: '=1+1 "扩建"', unit: '项', quantity: 1, rates: [1, 2, 3], note: '<b>' }] }
  const files = unzipSync(budgetWorkbook(validateProject(p), { date: '2026-01-02' })), text = name => strFromU8(files[name]), b = renovationBudget(p)
  assert.deepEqual([...text('xl/workbook.xml').matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1]), ['汇总', '分项预算', '工程量', '说明'])
  const [total, detail] = [text('xl/worksheets/sheet1.xml'), text('xl/worksheets/sheet2.xml')]
  assert.ok(total.includes('甲 &amp; 乙 &lt;样板&gt;'))
  for (const v of b.total) assert.ok(total.includes(`<v>${v}</v>`))
  assert.match(detail, /t="inlineStr"><is><t xml:space="preserve">=1\+1 &quot;扩建&quot;/)
  assert.match(detail, /<f>IF\(\$H\d+=&quot;是&quot;/)
  for (const name of Object.keys(files)) assert.doesNotMatch(text(name), /NaN|undefined|Infinity|\[object/, name)
})

test('发给客户的链接不带预算', async () => {
  const p = await tour()
  p.budget = { region: 1.1, extra: [{ id: 'secret', section: 'civil', name: '只给自己看的报价', unit: '项', quantity: 1, rates: [1, 2, 3] }] }
  const shared = JSON.stringify(clientProject(validateProject(p), new Set(p.rooms.map(r => r.id)), { title: '方案' }))
  assert.doesNotMatch(shared, /budget|报价/)
})
