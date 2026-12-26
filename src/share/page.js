// 客户打开链接看到的页面：封面、照片级漫游，以及可选的验收。没有编辑和图纸。
import { createScene } from '../scene.js'
import { sunPanel } from '../sun-panel.js'
import { passGate, reviewButton } from './review-page.js'

const $ = id => document.getElementById(id)
const enter = $('enter'), hint = $('hint')
const say = text => { hint.textContent = text }
// 打包时写在页面上。没有验收的链接直接打开。
const review = 'review' in document.body.dataset
const asset = name => new URL('../../' + name, import.meta.url).href

async function open() {
  if (review) {
    enter.hidden = true
    await passGate(document.querySelector('.share-cover'), enter)
    enter.hidden = false
  }
  const res = await fetch(asset('project.json'))
  if (!res.ok) throw Error('资料载入失败')
  const project = await res.json(), { title, bytes, first = Object.keys(bytes), start: room, sun: sunny, floors = {} } = project.share
  const sum = names => names.reduce((n, name) => n + (bytes[name] || 0), 0), mb = n => Math.round(n / 1e6), total = sum(Object.keys(bytes)), entry = sum(first), startName = project.rooms.find(r => r.id === room)?.name || '房间'
  document.title = $('title').textContent = title
  $('facts').textContent = `${project.rooms.length} 个空间，先载入约 ${mb(entry)} MB 即可进入，${total - entry > 1e6 ? `参观时再载入约 ${mb(total - entry)} MB，` : ''}建议连接无线网络。`
  let scene
  const got = new Set()
  let arrived = () => {}
  // 浏览器每取完一个文件就记一次，用来显示进度。
  new PerformanceObserver(list => {
    for (const { name } of list.getEntries()) for (const file in bytes) if (name === asset(file)) got.add(file)
    arrived()
  }).observe({ type: 'resource', buffered: true })

  const sun = sunny && sunPanel({ home: $('view'), getSite: () => project.site, setSite: site => { project.site = site }, changed: () => {} })
  function start() {
    scene ??= createScene($('view'), project, { onNotice: say, onError: () => {} })
    scene.update({ mode: 'real', room, lighting: project.lighting, kelvin: project.kelvin, ao: false, finishes: {}, route: null, mepRoom: null, reduced: true, level: null, dragItems: false, photo: null, sunlight: null })
    scene.startExperience(room, 'A', null, 'standard', sun || undefined)
    const tour = document.querySelector('dialog.rc-tour')
    if (!tour) throw Error(hint.textContent || '无法进入漫游')
    cover(tour)
    if (review) reviewButton(tour)
  }
  function cover(tour) {
    const box = document.createElement('div'), bar = document.createElement('progress'), text = document.createElement('p'), rest = document.createElement('p')
    box.className = 'share-load'
    rest.className = 'share-rest'
    bar.setAttribute('aria-label', '载入进度')
    box.append(bar, text)
    // 退出按钮留在上层，等待时也能返回。
    tour.querySelector('.rt-top').before(box, rest)
    let inside = false
    arrived = () => {
      // 最细一层光影图只是锦上添花，手机不取，不算进进度。
      // 每层走到时才下载，进度只算所在的这一层。
      const floor = floors[tour.querySelector('.rt-top select')?.value], want = inside ? Object.keys(bytes).filter(f => !f.endsWith('_fine.bin') && (!floor || f.startsWith(`photo/${floor}_`))) : first, all = sum(want), now = sum(want.filter(f => got.has(f)))
      bar.max = all
      bar.value = now
      if (box.dataset.done !== '') text.textContent = now >= all ? '正在准备画面…' : inside ? `这个房间还在载入，已载入 ${mb(now)} / ${mb(all)} MB` : `正在载入${startName} ${mb(now)} / ${mb(all)} MB`
      rest.textContent = inside && now < all && box.dataset.done === '' ? `其余房间正在后台载入 ${Math.floor(now / all * 100)}%` : ''
    }
    arrived()
    const look = () => {
      const { photo } = tour.dataset
      if (photo === 'on') { inside = true; box.dataset.done = '' }
      else if (photo === 'wait') delete box.dataset.done
      else if (photo === 'failed') { delete box.dataset.done; bar.remove(); text.textContent = '画面载入失败。请检查网络后刷新页面。'; watch.disconnect(); arrived = () => {}; return }
      arrived()
    }
    const watch = new MutationObserver(look)
    watch.observe(tour, { attributes: true, attributeFilter: ['data-photo'] })
  }
  enter.onclick = () => { try { start() } catch (e) { console.error(e); say('当前浏览器无法打开三维画面，请换用新版 Chrome、Edge 或 Safari。') } }
  enter.textContent = '开始参观'
  enter.disabled = false
  if (matchMedia('(pointer:coarse)').matches) say('手机内存有限，画面可能无法完整载入，建议用电脑打开。')
}

open().catch(e => { console.error(e); enter.textContent = '无法打开'; enter.hidden = false; say('资料载入失败，请刷新重试。') })
