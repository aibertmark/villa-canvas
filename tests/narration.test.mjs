import test from 'node:test'
import assert from 'node:assert/strict'
import { allSentences, bestVoice, narration, narrator, readAloud, spokenName } from '../src/narration.js'

const room = (name, extra = {}) => ({ name, kind: 'living', level: 1, x: 0, z: 0, width: 5, depth: 4, height: 2.8, openings: [], ...extra })

test('解说词不念楼层代号和括号里的尺寸', () => {
  assert.equal(spokenName({ name: '2F 北套房（含更衣区）' }), '北套房')
  assert.equal(spokenName({ name: '书房' }), '书房')
  const text = narration(room('1F 客厅（约20㎡）')).join('')
  assert.match(text, /一楼的客厅/)
  assert.doesNotMatch(text, /1F|㎡/)
  assert.match(narration(room('B1 影音室', { level: -1 })).join(''), /地下室的影音室/)
})

test('连续几站的开头不重复', () => {
  const first = [0, 1, 2, 3].map(i => narration(room('客厅'), i)[0])
  assert.equal(new Set(first).size, 4)
})

test('优先选择高品质普通话，避开角色语音', () => {
  const v = (name, lang = 'zh-CN') => ({ name, lang })
  assert.equal(bestVoice([v('Eddy'), v('婷婷'), v('美嘉', 'zh-TW')]).name, '婷婷')
  assert.equal(bestVoice([v('婷婷'), v('月（高音质）'), v('Google 普通话')]).name, '月（高音质）')
  assert.equal(bestVoice([v('婷婷'), v('Microsoft Xiaoxiao Online (Natural)')]).name, 'Microsoft Xiaoxiao Online (Natural)')
  assert.equal(bestVoice([v('Samantha', 'en-US')]), null)
})

test('数字按中文读法书写', () => {
  assert.equal(readAloud('大约71平方米，层高3.3米。'), '大约七十一平方米，层高三点三米。')
  assert.equal(readAloud('大约2平方米，12，105，120。'), '大约两平方米，十二，一百零五，一百二十。')
})

test('预生成的句子覆盖导览任意一站', () => {
  const rooms = [room('1F 客厅', { openings: [{ kind: 'window' }] }), room('储物间'), room('南院', { kind: 'courtyard' })]
  const all = new Set(allSentences({ rooms }))
  for (const r of rooms) for (let step = 0; step < 40; step++) for (const line of narration(r, step)) assert.ok(all.has(line), line)
})

const settle = () => new Promise(resolve => setImmediate(resolve))
function fakeVoice(t) {
  const said = [], queue = []
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  t.after(() => { delete globalThis.SpeechSynthesisUtterance })
  return { said, queue, synth: { getVoices: () => [], cancel() {}, speak(line) { said.push(line.text); queue.push(line) } } }
}

test('逐句朗读，念完才回调，中途停止则不回调', async t => {
  const { said, queue, synth } = fakeVoice(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const voice = narrator({ synth })
  let done = 0
  await voice.say(['甲。', '乙。'], () => done++)
  for (let i = 0; i < 2; i++) { queue.shift().onend(); t.mock.timers.tick(300) }
  assert.deepEqual([said, done], [['甲。', '乙。'], 1])
  await voice.say(['丙。'], () => done++)
  voice.stop()
  queue.shift().onend()
  t.mock.timers.tick(300)
  assert.equal(done, 1)
})

test('整段都有配音才播放配音，缺一句或文件丢失时整段改用系统语音', async t => {
  const { said, synth } = fakeVoice(t), played = []
  const player = { pause() {}, play() { played.push(this.src); setImmediate(() => this.onended()); return Promise.resolve() } }
  t.mock.method(globalThis, 'fetch', async url => ({ ok: !url.endsWith('lost.m4a'), blob: async () => new Blob([url]) }))
  const voice = narrator({ synth, player, clips: Promise.resolve({ '甲。': 'a.m4a', '乙。': 'b.m4a', '丁。': 'lost.m4a' }) })
  await new Promise(resolve => voice.say(['甲。', '乙。'], resolve))
  assert.deepEqual([played.length, said], [2, []])
  await voice.say(['甲。', '丙。'])
  assert.deepEqual([played.length, said], [2, ['甲。']])
  await voice.say(['甲。', '丁。'])
  await settle()
  assert.deepEqual([played.length, said], [2, ['甲。', '甲。']])
})
