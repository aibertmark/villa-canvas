// 家具面板里的「用过的模型」：显示共用模型库，一键放进当前房间。缩略图第一次看到时在本机画好并存下来。
import { button, el, select } from './dom.js'

const state = { query: '', type: '', hidden: false, items: null, types: {}, skipped: [], busy: false, open: false }
let queue = Promise.resolve(), studio = null

async function call(url, body) {
  const res = await fetch('/api/library/models' + url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(data.error || '共用模型库没有回应。')
  return data
}

/** 从正前方偏右画一张小图，朝向不对一眼就能看出来。 */
async function draw(id) {
  const [THREE, { GLTFLoader }, { RoomEnvironment }] = await Promise.all([import('three'), import('three/addons/loaders/GLTFLoader.js'), import('three/addons/environments/RoomEnvironment.js')])
  if (!studio) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }), scene = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer), sun = new THREE.DirectionalLight('#fff6e8', 1.6)
    renderer.setSize(320, 220, false)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    scene.background = new THREE.Color('#f0ece5')
    scene.environment = pmrem.fromScene(new RoomEnvironment(), .04).texture
    pmrem.dispose()
    sun.position.set(2, 4, 3)
    scene.add(sun)
    studio = { renderer, scene, camera: new THREE.PerspectiveCamera(28, 320 / 220, .01, 200) }
  }
  clearTimeout(studio.idle)
  const { renderer, scene, camera } = studio, { scene: model } = await new GLTFLoader().loadAsync(`/api/library/models/${id}.glb`)
  try {
    scene.add(model)
    const box = new THREE.Box3().setFromObject(model), centre = box.getCenter(new THREE.Vector3()), radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1
    camera.position.copy(centre).add(new THREE.Vector3(.55, .42, 1).normalize().multiplyScalar(radius / Math.sin(camera.fov * Math.PI / 360) * .92))
    camera.lookAt(centre)
    renderer.render(scene, camera)
    return await new Promise((done, failed) => renderer.domElement.toBlob(b => b ? done(b) : failed(Error('画不出缩略图')), 'image/jpeg', .85))
  } finally {
    scene.remove(model)
    model.traverse(o => { o.geometry?.dispose(); for (const m of [o.material].flat()) if (m) { for (const v of Object.values(m)) if (v?.isTexture) { v.dispose(); v.image?.close?.() } m.dispose() } })
    // 一阵子不用就关掉，免得多占一份显存。
    studio.idle = setTimeout(() => { studio?.scene.environment?.dispose(); studio?.renderer.dispose(); studio?.renderer.forceContextLoss(); studio = null }, 15000)
  }
}

function picture(m) {
  const img = el('img')
  img.alt = m.name
  const url = `/api/library/models/${m.id}.jpg`
  img.onerror = () => {
    img.onerror = null
    queue = queue.then(async () => {
      if (!img.isConnected) return
      const blob = await draw(m.id)
      await fetch(url, { method: 'POST', body: blob })
      img.src = URL.createObjectURL(blob)
      img.onload = () => URL.revokeObjectURL(img.src)
    }).catch(() => {})
  }
  // 滚到看得见时才读，没有缩略图的再去画。
  const seen = new IntersectionObserver(rows => { if (rows.some(r => r.isIntersecting)) { seen.disconnect(); img.src = url } })
  seen.observe(img)
  return img
}

const metres = size => `${size[0].toFixed(2)}×${size[2].toFixed(2)}×${size[1].toFixed(2)}m`

/** place(model) 把模型放进当前房间，redraw() 重画整个面板。 */
export function libraryPanel({ place, notify, redraw }) {
  const fold = el('details', '', 'fold'), box = el('section', '', 'edit-form')
  const refresh = async () => {
    state.busy = true
    try {
      const data = await call(`?q=${encodeURIComponent(state.query)}&type=${state.type}&hidden=${state.hidden}`)
      Object.assign(state, { items: data.items, types: data.types, skipped: data.skipped })
    } catch (e) { state.items = []; notify(e.message, true) } finally { state.busy = false; redraw() }
  }
  fold.open = state.open
  fold.ontoggle = () => { state.open = fold.open; if (fold.open && !state.items && !state.busy) refresh() }
  fold.append(el('summary', '用过的模型（所有项目共用）'), box)
  if (state.items) {
    const names = Object.fromEntries(state.items.map(m => [m.type, m.typeName]))
    for (const [k, v] of Object.entries(names)) state.names = { ...state.names, [k]: v }
    const bar = el('div', '', 'lib-bar'), input = el('input')
    input.placeholder = '搜名称或类型：沙发 / 餐椅 / 灯'
    input.ariaLabel = '搜索用过的模型'
    input.value = state.query
    input.oninput = () => { state.query = input.value }
    input.onkeydown = e => { if (e.key === 'Enter') refresh() }
    bar.append(input, select([['', '全部类型'], ...Object.entries(state.types).filter(([k]) => state.names?.[k]).map(([k, n]) => [k, `${state.names[k]} ${n}`])], state.type, v => { state.type = v; refresh() }, '类型'), button('搜索', refresh, 'muted'))
    box.append(bar)
    if (!state.items.length) box.append(el('p', state.hidden ? '没有隐藏的模型。' : state.query || state.type ? '没有找到，可以在下面的在线库里搜。' : '还没有用过的模型。放进房间并保存后，会自动收到这里。'))
    const grid = el('div', '', 'lib-grid')
    for (const m of state.items) {
      const card = el('div', '', 'lib-card'), more = el('div', '', 'lib-bar')
      const put = id => async () => { try { place(await call('/use', { id })) } catch (e) { notify(e.message, true) } }
      const change = async body => { try { await call('/edit', { id: m.id, ...body }); await refresh() } catch (e) { notify(e.message, true) } }
      card.append(picture(m), el('strong', m.name), el('small', metres(m.size)))
      card.title = [m.facing === 'unsure' && '朝向还没核实，放好后看一眼正面', `用过 ${m.uses} 次`, m.author && '作者 ' + m.author, '许可：' + m.license, m.page].filter(Boolean).join('\n')
      if (m.sizes) {
        const pick = select(m.sizes.map(s => [s.id, metres(s.size)]), m.id, () => {}, '尺寸')
        card.append(pick, button('放入房间', () => put(pick.value)(), 'primary'))
      } else card.append(button('放入房间', put(m.id), 'primary'))
      more.append(button('改名', () => { const name = prompt('模型名称', m.name)?.trim(); if (name && name !== m.name) change({ name }) }, 'mini'),
        button(m.hidden ? '恢复' : '隐藏', () => change({ hidden: !m.hidden }), 'mini'))
      card.append(more)
      grid.append(card)
    }
    box.append(grid, button(state.hidden ? '返回' : '查看隐藏的', () => { state.hidden = !state.hidden; refresh() }, 'mini'))
    if (state.skipped.length) box.append(el('small', '没有收进来：' + state.skipped.map(s => `${s.name}（${s.reason}）`).join('；')))
  } else box.append(el('p', '正在读取…'))
  return fold
}
/** 保存项目后可能多了新模型，下次打开时重新读取。 */
export const forgetLibrary = () => { state.items = null }
