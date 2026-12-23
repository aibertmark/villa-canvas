import test from 'node:test'
import assert from 'node:assert/strict'
import { ENHANCE_STYLE_PRESETS, enhancePrompt } from '../src/render/enhance.js'

test('按参考图识别风格：不预设材质，只学风格不照搬布局', () => {
  const text = enhancePrompt({ style: 'from-reference', refCount: 2 })
  assert.match(text, /Images 2 to 3 are STYLE REFERENCES/)
  assert.match(text, /never copy their layout/)
  assert.match(text, /sole source of style/)
  // 不再把胡桃木、洞石、古铜等意式材质强加给参考图。
  assert.doesNotMatch(text, /walnut|travertine|bronze|alabaster/i)
})

test('选了预设又有参考图时，配色材质光线以参考图为准；无参考图时只用预设', () => {
  const mixed = enhancePrompt({ style: 'italian-luxury', refCount: 1, customPrompt: '黄昏暖光' })
  assert.match(mixed, /Image 2 is STYLE REFERENCES/)
  assert.match(mixed, /references take priority/)
  assert.match(mixed, /黄昏暖光/)
  const plain = enhancePrompt({ style: 'wabi-sabi' })
  assert.equal(plain, ENHANCE_STYLE_PRESETS['wabi-sabi'].prompt)
  assert.ok(ENHANCE_STYLE_PRESETS['from-reference'].label)
})
