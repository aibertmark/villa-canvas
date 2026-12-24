// 自动导览的解说词与朗读。解说词按口语写，朗读时选用系统里最自然的中文语音。
import { roomArea, roomLevel } from './geometry.js'

const floorName = level => level < 0 ? (level === -1 ? '地下室' : `地下${-level}层`) : `${'零一二三四五六七八九'[level] || level}楼`

/** 房间名去掉楼层前缀与括号里的尺寸，念出来才顺口。 */
export function spokenName(room) {
  const name = room.name.replace(/[（(][^）)]*[）)]/g, '').replace(/^\s*(B?\d+F?|[一二三四五六七八九]楼|地下室)\s+/i, '').trim()
  return name || room.name
}

// 句式按站数轮换，经过这么多站后全部出现过。
const CYCLE = 9

/** 一段解说，由几个短句组成。step 为导览中的第几站，用来变换开头。 */
export function narration(room, step = 0) {
  const name = spokenName(room), area = Math.max(1, Math.round(roomArea(room)))
  const openers = step === 0
    ? [`我们从${floorName(roomLevel(room))}的${name}开始看。`]
    : [`接下来，是${floorName(roomLevel(room))}的${name}。`, `现在来到${name}，在${floorName(roomLevel(room))}。`, `这里是${floorName(roomLevel(room))}的${name}。`]
  const outdoor = ['courtyard', 'terrace'].includes(room.kind)
  const size = `大约${area}平方米${outdoor ? '' : `，层高${room.height}米`}。`
  const windows = (room.openings || []).filter(o => o.kind === 'window').length
  const pick = list => list[step % list.length]
  // 没有窗的房间不必每次都提醒，念多了显得啰嗦。
  const tips = outdoor ? '可以慢慢转一圈，看看四周。'
    : windows ? pick(['这里有窗，拉开窗帘，看看自然光照进来的样子。', '这一间也有窗，可以走近看看外面。', '白天和夜晚切换一下，感觉会很不一样。'])
      : pick(['', '想换个氛围，可以在空间控制里调一调灯光。', ''])
  return [pick(openers), size, tips].filter(Boolean)
}

/** 自动导览可能念到的全部句子，供预先生成配音。 */
export function allSentences(project) {
  const all = new Set()
  for (const room of project.rooms) for (let step = 0; step <= CYCLE; step++) for (const line of narration(room, step)) all.add(line)
  return [...all]
}

const digits = '零一二三四五六七八九'
function chinese(n) {
  if (n < 10) return digits[n]
  if (n >= 1000) return [...String(n)].map(d => digits[d]).join('')
  const [h, t, o] = [Math.floor(n / 100), Math.floor(n / 10) % 10, n % 10]
  return (h ? digits[h] + '百' : '') + (t ? (t === 1 && !h ? '' : digits[t]) + '十' : h && o ? '零' : '') + (o ? digits[o] : '')
}
/** 把数字写成汉字，语音模型读得更准。 */
export const readAloud = text => text.replace(/(\d+)(?:\.(\d+))?/g, (_, whole, part) =>
  (whole === '2' && !part ? '两' : chinese(Number(whole))) + (part ? '点' + [...part].map(d => digits[d]).join('') : ''))

/** 给中文语音打分：神经网络或高品质语音优先，其次普通系统语音，最后是音色夸张的角色语音。 */
export function voiceScore({ name = '', lang = '', voiceURI = '' }) {
  if (!/^zh|^cmn/i.test(lang)) return -1
  const id = name + ' ' + voiceURI
  let score = /zh[-_]?(hans[-_]?)?cn|^cmn/i.test(lang) ? 40 : /hk|yue/i.test(lang) ? 0 : 10
  if (/natural|neural|premium|高音质|优质|高品质/i.test(id)) score += 50
  else if (/enhanced|增强/i.test(id)) score += 35
  else if (/google|siri/i.test(id)) score += 25
  if (/eddy|flo\b|grandma|grandpa|reed|rocko|sandy|shelley/i.test(id)) score -= 8
  return score
}
export const bestVoice = voices => voices.reduce((best, v) => voiceScore(v) > (best ? voiceScore(best) : -1) ? v : best, null)

/** 读取预先生成的配音，返回 { 句子: 文件名 }。没有配音时为空。 */
export async function narrationClips() {
  try {
    const res = await fetch('/narration/index.json')
    return res.ok ? (await res.json()).clips || {} : {}
  } catch { return {} }
}

/** 逐句朗读，句间自然停顿。整段都有配音时播放配音，否则改用系统语音。done 在念完或无法朗读时调用一次，被打断则不调用。 */
export function narrator({ synth = globalThis.speechSynthesis, clips = null, player = null } = {}) {
  let turn = 0, timer = 0, held = null
  synth?.getVoices()
  const release = () => { if (held) URL.revokeObjectURL(held); held = null }
  function stop() {
    turn++
    clearTimeout(timer)
    synth?.cancel()
    player?.pause()
    release()
  }
  function speak(sentences, mine, done) {
    if (!synth) return
    const voice = bestVoice(synth.getVoices())
    const next = i => {
      if (mine !== turn) return
      if (i === sentences.length) return done?.()
      const line = new SpeechSynthesisUtterance(sentences[i])
      Object.assign(line, { lang: voice?.lang || 'zh-CN', rate: 0.96, pitch: 1 })
      if (voice) line.voice = voice
      line.onend = () => { if (mine === turn) timer = setTimeout(next, 280, i + 1) }
      line.onerror = () => { if (mine === turn) done?.() }
      synth.speak(line)
    }
    next(0)
  }
  async function play(sentences, files, mine, done) {
    // 先取齐整段，避免中途换成另一种声音。
    const sounds = await Promise.all(sentences.map(async s => {
      const res = await fetch('/narration/' + files[s])
      if (!res.ok) throw Error('缺少配音')
      return res.blob()
    }))
    for (const sound of sounds) {
      if (mine !== turn) return
      release()
      player.src = held = URL.createObjectURL(sound)
      const ended = new Promise((resolve, reject) => { player.onended = resolve; player.onerror = () => reject(Error('配音无法播放')) })
      await Promise.all([player.play(), ended])
      await new Promise(resolve => { timer = setTimeout(resolve, 260) })
    }
    if (mine === turn) done?.()
  }
  async function say(sentences, done) {
    stop()
    const mine = turn, files = await clips || {}
    if (mine !== turn) return
    if (!player || !sentences.every(s => Object.hasOwn(files, s))) return speak(sentences, mine, done)
    try { await play(sentences, files, mine, done) } catch { if (mine === turn) speak(sentences, mine, done) }
  }
  return { say, stop }
}
