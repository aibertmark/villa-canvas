import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createViewer } from '../server.mjs'
import { askBudgetAI } from '../src/budget-ai.js'
import { adviceInput, adviceText, applyAdvice, parseAdvice, readAdvice } from '../src/budget-advice.js'
import { renovationBudget, setBudgetLine } from '../src/budget.js'
import { validateProject } from '../src/validate.js'
import { exampleProject } from './support.mjs'

const sample = () => Object.assign(exampleProject(), { version: 2 })
const row = (p, id) => renovationBudget(p).sections.flatMap(s => s.rows).find(r => r.id === id)

test('发给 AI 的资料不带项目名、房间名和备注', () => {
  const p = sample()
  p.title = '张家的房子'
  for (const [i, r] of p.rooms.entries()) r.name = '私人房间' + i
  p.items = (p.items || []).map(i => ({ ...i, name: '传家' + i.name }))
  setBudgetLine(p, 'level', { note: '老王报的价', rates: [50, 60, 70] })
  const text = adviceText(p, { city: '虚构市', brief: '省一点' })
  for (const secret of ['张家', '私人房间', '传家', '老王']) assert.ok(!text.includes(secret), secret)
  const data = adviceInput(p, { city: '虚构市' })
  assert.equal(data.items.find(i => i.id === 'level').fixed, true)
  assert.equal(data.rooms.length, p.rooms.length)
})

test('AI 的建议逐条检查，报价不改，错的不用', () => {
  const p = sample(), old = row(p, 'strip').rates
  setBudgetLine(p, 'level', { rates: [50, 60, 70] })
  const { list, dropped, notes } = readAdvice({
    region: { value: 9 },
    items: [{ id: 'strip', rates: old.map(v => v * 1.1), reason: '运费上涨' }, { id: 'level', rates: [1, 2, 3] }, { id: 'wall_paint', rates: [3, 2, 1] }, { id: 'ghost', rates: [1, 2, 3] }, { id: 'ceiling', rates: [1e6, 2e6, 3e6] },
      { id: 'floor_heating', include: true }, null, 'x', { id: 'strip', rates: [1, 1, 1] }],
    missing: [{ section: 'civil', name: '白蚁防治', unit: '项', quantity: 1, rates: [1000, 2000, 3000], local: true, reason: '施工期间用' }, { section: 'nowhere', name: '错的', unit: '项', quantity: 1, rates: [1, 2, 3] },
      { section: 'civil', name: row(p, 'strip').name, unit: '项', quantity: 1, rates: [1, 2, 3] }, { section: 'civil', name: '没数量', unit: '项', rates: [1, 2, 3] }],
    notes: ['先做防水', 3, '']
  }, p)
  assert.deepEqual(list.map(x => x.key), ['strip', 'floor_heating', 'new:白蚁防治'])
  assert.deepEqual(notes, ['先做防水'])
  assert.match(dropped.join('\n'), /地区系数[\s\S]*已经填了价[\s\S]*ghost/)
  assert.ok(dropped.length >= 6)

  applyAdvice(p, list)
  validateProject(p)
  assert.equal(row(p, 'strip').note, 'AI 估价：运费上涨')
  assert.equal(row(p, 'floor_heating').include, true)
  assert.deepEqual(row(p, 'level').rates, [50, 60, 70])
  assert.deepEqual(p.budget.extra, [{ id: 'ai_1', section: 'civil', name: '白蚁防治', unit: '项', quantity: 1, rates: [1000, 2000, 3000], local: true, note: 'AI 估价：施工期间用' }])
  // AI 给过的价下次还能改；用户改过后就当作报价。
  assert.equal(adviceInput(p).items.find(i => i.id === 'strip').fixed, undefined)
  setBudgetLine(p, 'strip', { rates: [90, 100, 110] })
  assert.equal(p.budget.lines.strip.note, undefined)
  assert.equal(adviceInput(p).items.find(i => i.id === 'strip').fixed, true)
})

test('和已有项目相近的漏项会标出来，数量为 0 的项目也告诉 AI', () => {
  const p = sample(), item = name => ({ section: 'fixture', name, unit: '项', quantity: 1, rates: [1000, 2000, 3000] })
  const { list } = readAdvice({ missing: ['厨卫防水工程', '马桶、花洒及龙头', '吸油烟机及灶具', '白蚁防治'].map(item) }, p)
  assert.deepEqual(list.map(x => Boolean(x.like)), [true, true, true, false])
  const zero = renovationBudget(p).sections.flatMap(s => s.rows).filter(r => !r.quantity).map(r => r.name)
  assert.ok(zero.length)
  assert.deepEqual(adviceInput(p).zeroItems, zero)
})

test('AI 的回答可以带说明和代码框，不是 JSON 时报错', () => {
  assert.deepEqual(parseAdvice('好的：\n```json\n{"items":[]}\n```\n完毕'), { items: [] })
  for (const text of ['', '没有', '[1]', '{坏的}']) assert.throws(() => parseAdvice(text), /没有读到/)
})

test('服务端调用：两种接口、密钥只放请求头、出错时说清楚', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'budget-ai-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'private'))
  const config = c => writeFile(path.join(root, 'private/cloud-config.json'), JSON.stringify(c)), project = sample(), calls = []
  const reply = (body, ok = true) => async (url, options) => { calls.push({ url, ...options, body: JSON.parse(options.body) }); return { ok, status: ok ? 200 : 429, json: async () => body } }

  await config({ visionProvider: 'gemini', visionApiKey: 'test-key', visionModel: 'm' })
  const gemini = await askBudgetAI({ root, project, city: '虚构市', ask: reply({ candidates: [{ content: { parts: [{ text: '想一想', thought: true }, { text: '{"notes":["好"]}' }] } }] }) })
  assert.deepEqual(gemini, { answer: { notes: ['好'] }, model: 'm' })
  assert.ok(!calls[0].url.includes('test-key') && !JSON.stringify(calls[0].body).includes('test-key'))
  assert.equal(calls[0].headers['x-goog-api-key'], 'test-key')

  await config({ visionProvider: 'openai', visionApiKey: 'test-key', visionBaseUrl: 'https://ai.example/v1/' })
  assert.deepEqual((await askBudgetAI({ root, project, ask: reply({ choices: [{ message: { content: '{"items":[]}' } }] }) })).answer, { items: [] })
  assert.equal(calls[1].url, 'https://ai.example/v1/chat/completions')

  await assert.rejects(askBudgetAI({ root, project, ask: reply({ error: { message: '额度用完' } }, false) }), /额度用完.*预算没有改动/)
  await assert.rejects(askBudgetAI({ root, project, ask: reply({ choices: [] }) }), /回答不完整/)
  await assert.rejects(askBudgetAI({ root, project, ask: async () => { throw Error('offline') } }), /连不上/)
})

test('示例项目不能调用 AI', async t => {
  const server = await createViewer({ example: true })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const reply = await fetch(`http://127.0.0.1:${server.address().port}/api/budget/ai`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(reply.status, 405)
})
