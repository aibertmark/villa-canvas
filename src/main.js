import {interactionPanel,writeExperience} from './interaction-panel.js'
import { photoPanel } from './photo-panel.js'
import { clientsPanel } from './clients-panel.js'
import {catalog,identify} from './interactions.js'
import {styleThemes,styleMaterials} from './visual.js'
import {batchDialog,geometryDialog,repairDialog,servicesDialog} from './studio-panel.js'
import {auditProject} from './studio.js'
import { accessDialog, buildingDialog, shopDialog } from './detail-panel.js'
import { housingDialog, routeDialog, cabinetDialog, csv } from './review-panel.js'
import { cameraSet, fits, optimizePlacement, resolveWalls, inspectDesign, routeInside, estimate, packDesign, unpackDesign } from './design.js'
import { sheetTitles, collectCadSchedules, generateBoqCsv, generateCadDxf, generateCadSvg } from './cad.js'
import { calibrateProjectDimensions, inspectProjectDimensions } from './calibrate.js'
import { createEditor } from './editor.js'
import { decomposeDefaultFurniture, furniturePresets } from './furnish.js'
import { formatLevel, levelEntry, roomArea, roomBounds, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { ceilingDefaults } from './ceiling.js'
import { stairCore, stairOptions, suggestStair, withStair, removeStair } from './stair.js'
import { buildBreakerSchedule, generateArchitecturalMep } from './mep.js'
import { drawPlan, planCommand } from './plan.js'
import { assetQaSection, pickRegion, renderCloudConfigSection } from './render-extras.js'
import { halfExtent, localOf, roomAt } from './plan-tools.js'
import { createScene } from './scene.js'
import { sunPanel } from './sun-panel.js'
import { forgetLibrary, libraryPanel } from './library-panel.js'
import { $, all, button, el, pressed, saveText } from './dom.js'
import { ROUTE_NAMES, SURFACE_NAMES, TOOLS, drawingLink, materialCard, reflectTool, routeList, scopePicker, surfaceTabs, usageHint } from './panels.js'

const patternOptions = [
  ['plain', '纯色微水泥 / 艺术漆'],
  ['marble', '鱼肚白 / 奢石大理石'],
  ['travertine', '意式洞石'],
  ['walnut', '烟熏胡桃木'],
  ['oak', '暖橡木 / 实木'],
  ['stone', '水磨石 / 哑光砖']
]
const aiStylePresets = [
  ['from-reference', '按参考图识别风格（材质、配色、光线跟随参考图）'],
  ['italian-luxury', '意式轻奢（胡桃木+洞石+雪花石吊灯+古铜玻璃）'],
  ['minimalist-warm', '现代极简暖白（微水泥+浅橡木+柔和日光）'],
  ['wabi-sabi', '侘寂原木（肌理艺术漆+复古实木+亚麻）'],
  ['french-luxury', '现代法式轻奢（鱼骨拼橡木+护墙+黄铜大理石）']
]
const calmPreferred = matchMedia('(prefers-reduced-motion: reduce)')

let notifyTimer = 0
function notify(text, persist = false) {
  clearTimeout(notifyTimer)
  const line = $('#status')
  line.textContent = text
  line.hidden = !text
  if (text && !persist) notifyTimer = setTimeout(() => { line.hidden = true }, 3200)
}

function start({ project: initial, source, readOnly, revision, client }) {
  let { project, scheme, other } = unpackDesign(initial)
  function activeDesign() {
    return { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
  }
  const layers = { furniture:true, dims:true, underlay:true, cameras:false }
  let clearance = 0.8
  let ao=true
  const panel = $('#panel')
  const getRoom = id => project.rooms.find(r => r.id === id)
  let base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
  // 两套饰面方案都从项目当前的饰面开始，base 留作「恢复」用。
  const plans = Object.fromEntries(['A', 'B'].map(name => [name, structuredClone(base)]))
  const normalizeLightMode = v => v === 'night' ? 'night' : 'day'
  const resolveKelvin = p => {
    if (Number.isInteger(p?.kelvin) && p.kelvin >= 2000 && p.kelvin <= 6500) return p.kelvin
    if (p?.lighting === 'warm2700') return 2700
    if (p?.lighting === 'cool4000') return 4000
    return 3500
  }
  let mode = 'real', room = null, route = null, tool = '', level = null
  let lighting = normalizeLightMode(project.lighting), kelvin = resolveKelvin(project), surface = 'wall', scope = '', accentWallIdx = '', reduced = false
  let scene = null
  // 浏览器不支持 WebGL 2 时只提供平面图。
  let canRender = true
  let blenderState = null
  let blenderBusy = false
  let renderBackends = []
  let renderJobs = []
  let cloudConfig = null
  let renderPollTimer = 0
  let renderSubTab = 'render'
  let renderStateLoaded = false
  let renderStateLoading = false
  let aiBusy = false
  let furnitureRoomId = project.rooms[0]?.id || ''
  let planItemId = null
  let mepRoomId = ''
  let mepKind = 'all'
  const aiEnhanceOpts = {
    style: 'italian-luxury',
    referenceAssetFiles: [],
    customPrompt: ''
  }
  const libState = {
    phTexQuery: 'marble',
    phTexItems: [],
    phTexBusy: false,
    phHdriQuery: 'interior',
    phHdriItems: [],
    phHdriBusy: false,
    modelSource: 'blenderkit',
    modelQuery: 'sofa',
    modelItems: [],
    modelBusy: false
  }
  const renderOpts = {
    backend: project.render?.backend || 'local-metal',
    camera: project.cameras?.[0]?.id || '',
    engine: project.render?.engine || 'cycles',
    resolution: (project.render?.resolution || [1280, 720]).join('x'),
    samples: Number(project.render?.samples || 64),
    denoise: project.render?.denoise !== false,
    projection: 'perspective'
  }
  let qaState = { busy: false, result: null, error: '' }
  const calState = {
    overall: { width: '', depth: '' },
    floors: {},
    rooms: {},
    filterLevel: '',
    syncGlobalAxes: true,
    recomputeMep: false,
    conflictPolicy: 'strict',
    preview: null
  }
  const cadOpts = {
    sheet: 'all',
    level: '',
    elevationRoomId: '',
    paperScale: 50,
    wallThicknessMm: 180,
    theme: 'light',
    baseline: null,
    hasBaseline: false
  }
  fetch('/api/baseline').then(r => r.ok ? r.json() : null).then(d => {
    if (d?.exists) { cadOpts.hasBaseline = true; cadOpts.baseline = d.baseline }
  }).catch(() => {})
  const aiPlanState = {
    mepBrief: '',
    mepBusy: false,
    mepNotes: [],
    mepSource: '',
    furnBrief: '',
    furnBusy: false,
    furnNotes: [],
    furnSource: ''
  }

  const WALK_HUD_KEY = 'room_canvas_walk_hud_hidden_v1'
  let walkHudHidden = true
  try { walkHudHidden = localStorage.getItem(WALK_HUD_KEY) !== '0' } catch { /* ignore */ }

  function syncWalkHud() {
    const hud = $('#walk-hud')
    const pill = $('#walk-hud-show')
    if (!hud || !pill) return
    const planar = mode === 'plan'
    if (planar) {
      hud.hidden = true
      pill.hidden = true
      return
    }
    hud.hidden = walkHudHidden
    pill.hidden = !walkHudHidden
    const curRoom = room ? getRoom(room) : null
    const loc = $('#walk-hud-loc')
    if (loc) {
      if (curRoom) {
        const lvTag = formatLevel(roomLevel(curRoom))
        loc.textContent = curRoom.name.startsWith(lvTag) ? curRoom.name : `${lvTag} · ${curRoom.name}`
      } else {
        loc.textContent = `全屋鸟瞰 · ${level == null ? '全部楼层' : formatLevel(level)}`
      }
    }
    for (const span of all('.wkey span[data-lbl-in]')) {
      span.textContent = curRoom ? span.dataset.lblIn : span.dataset.lblOut
    }
    const enterBtn = $('#walk-enter-toggle')
    if (enterBtn) enterBtn.textContent = curRoom ? '🏠 退出漫游回全屋 (Esc)' : '🚶 进入房间第一人称漫游'
    const tip = $('#walk-hud-tip')
    if (tip) {
      tip.textContent = curRoom
        ? '点地板脚步走过去 · 点门洞徽章跨区/跨层 · 拖动环视'
        : '点房间或上方按钮进室内 · 拖动旋转'
    }
    const levels = distinctLevels()
    const upBtn = $('#walk-floor-up'), dnBtn = $('#walk-floor-down')
    if (upBtn) upBtn.disabled = levels.length <= 1
    if (dnBtn) dnBtn.disabled = levels.length <= 1
  }

  function distinctLevels() {
    return [...new Set(project.rooms.map(roomLevel))].sort((a, b) => a - b)
  }

  function syncRoomCatalog() {
    const levels = distinctLevels()
    const levelSel = $('#levels')
    levelSel.replaceChildren(new Option('全部楼层', ''))
    for (const lv of levels) levelSel.add(new Option(formatLevel(lv), String(lv)))
    if (level != null && !levels.includes(level)) level = null
    levelSel.hidden = levels.length <= 1
    levelSel.value = level == null ? '' : String(level)

    const sel = $('#rooms')
    sel.replaceChildren(new Option('全屋视角', ''))
    const validIds = new Set(project.rooms.map(r => r.id))
    for (const r of project.rooms) {
      const label = levels.length > 1 ? `[${formatLevel(roomLevel(r))}] ${r.name}` : r.name
      sel.add(new Option(label, r.id))
      if (!base[r.id]) base[r.id] = structuredClone(r.finishes)
      if (!plans.A[r.id]) plans.A[r.id] = structuredClone(r.finishes)
      if (!plans.B[r.id]) plans.B[r.id] = structuredClone(r.finishes)
    }
    for (const id of Object.keys(base)) {
      if (!validIds.has(id)) {
        delete base[id]
        delete plans.A[id]
        delete plans.B[id]
      }
    }
    if (room && !validIds.has(room)) room = null
    if (scope && !validIds.has(scope)) scope = ''
  }

  const historyStack = {
    undo: [],
    redo: [],
    lastJson: '',
    dirty: false,
    restoring: false
  }
  const captureSnapshot = () => JSON.stringify({ project, plans, scheme, other })
  historyStack.lastJson = captureSnapshot()

  function syncHistoryUI() {
    const uBtn = $('#undo-btn'), rBtn = $('#redo-btn')
    const dot = $('#dirty-dot'), sBtn = $('#save-global')
    if (uBtn) uBtn.disabled = historyStack.undo.length === 0
    if (rBtn) rBtn.disabled = historyStack.redo.length === 0
    if (dot) dot.hidden = !historyStack.dirty
    if (sBtn) {
      sBtn.classList.toggle('dirty', historyStack.dirty)
      sBtn.textContent = historyStack.dirty ? '保存修改 *' : '保存项目'
    }
  }

  // 每个客户窗口的端口会重复使用，草稿须按客户分开，否则可能恢复到别人的项目里。
  const DRAFT_KEY = 'room_canvas_draft_v2_' + source + '_' + (client ? client.id + '_' : '') + project.title
  let draftTimer = 0
  function saveLocalDraft() {
    clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      try {
        if (!historyStack.dirty) return
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ ts: Date.now(), title: project.title, json: historyStack.lastJson }))
      } catch { /* quota ignore */ }
    }, 600)
  }
  function clearLocalDraft() {
    clearTimeout(draftTimer)
    try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
    const banner = $('#draft-banner')
    if (banner) banner.hidden = true
  }
  function checkLocalDraftOnBoot() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed?.json || parsed.json === historyStack.lastJson) return clearLocalDraft()
      const banner = $('#draft-banner')
      if (!banner) return
      banner.hidden = false
      $('#draft-restore').onclick = () => {
        applySnapshotJson(parsed.json, '已恢复上次未保存的浏览器本地草稿！')
        banner.hidden = true
      }
      $('#draft-ignore').onclick = () => clearLocalDraft()
    } catch { clearLocalDraft() }
  }

  function recordIfMutated() {
    if (historyStack.restoring) return
    const nowJson = captureSnapshot()
    if (nowJson === historyStack.lastJson) return
    historyStack.undo.push(historyStack.lastJson)
    if (historyStack.undo.length > 40) historyStack.undo.shift()
    historyStack.redo.length = 0
    historyStack.lastJson = nowJson
    historyStack.dirty = true
    saveLocalDraft()
    syncHistoryUI()
  }

  function applySnapshotJson(rawJson, toastMsg) {
    historyStack.restoring = true
    try {
      const snap = JSON.parse(rawJson)
      project = snap.project
      lighting = normalizeLightMode(project.lighting)
      kelvin = resolveKelvin(project)
      editor.reset(true)
      scheme = snap.scheme || 'A'
      other = snap.other || structuredClone(project)
      plans.A = snap.plans.A
      plans.B = snap.plans.B
      base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
      historyStack.lastJson = captureSnapshot()
      historyStack.dirty = true
      syncRoomCatalog()
      if (scene) { scene.dispose(); scene = null }
      notify(toastMsg)
      render()
    } finally {
      historyStack.restoring = false
      syncHistoryUI()
    }
  }

  function undoAction() {
    recordIfMutated()
    if (!historyStack.undo.length) return notify('已回到最初状态，无可撤销步骤。')
    const prev = historyStack.undo.pop()
    historyStack.redo.push(historyStack.lastJson)
    applySnapshotJson(prev, `已撤销上一步操作（剩余可撤销 ${historyStack.undo.length} 步）。`)
  }

  function redoAction() {
    if (!historyStack.redo.length) return notify('当前已是最新状态，无可重做步骤。')
    const next = historyStack.redo.pop()
    historyStack.undo.push(historyStack.lastJson)
    applySnapshotJson(next, `已重做操作（剩余可重做 ${historyStack.redo.length} 步）。`)
  }

  async function saveGlobalProject() {
    if (!project.rooms.length) return notify('请先添加至少 1 个房间再保存。')
    const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }

    return persistProject(next)
  }

  async function openProjectsDialog() {
    const dlg = $('#projects-dialog')
    const body = $('#projects-body')
    const refresh = async () => {
      body.replaceChildren(el('p', '正在加载本地多方案库…'))
      try {
        const res = await fetch('/api/projects')
        const data = await res.json().catch(() => ({}))
        const list = data.projects || []
        body.replaceChildren()
        const saveWrap = el('section', '', 'detail edit-form')
        const nameIn = el('input')
        nameIn.placeholder = '输入新方案名称，如：四层别墅-极简暖白版'
        nameIn.value = project.title || ''
        saveWrap.append(
          el('small', '将当前项目另存到方案库（可随时多方案独立切换对比）：'),
          nameIn,
          button('另存当前为独立方案', async () => {
            const title = nameIn.value.trim() || project.title || '新方案'
            const payload = { ...project, title, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
            const r = await fetch('/api/projects/save-as', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title, project: packDesign(payload, scheme, other) })
            })
            const d = await r.json().catch(() => ({}))
            if (!r.ok) return notify(d.error || '另存失败。', true)
            notify(`已另存方案「${d.title}」到本地方案库！`)
            refresh()
          }, 'primary')
        )
        body.append(saveWrap)
        if (!list.length) {
          body.append(el('p', '方案库暂无已保存的独立方案，可在上方输入名称另存当前项目。'))
          return
        }
        for (const p of list) {
          const row = el('div', '', 'history-row')
          const left = el('div')
          const dt = new Date(p.mtime).toLocaleString('zh-CN', { hour12: false })
          left.append(el('strong', p.title), el('small', `${dt} · ${p.roomCount} 个空间 · ${(p.size / 1024).toFixed(1)} KB`))
          const acts = el('div', '', 'save-bar-acts')
          acts.append(
            button('切换加载', async () => {
              const r = await fetch('/api/projects/switch', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ slug: p.slug })
              })
              const d = await r.json().catch(() => ({}))
              if (!r.ok) return notify(d.error || '切换方案失败。', true)
              adoptSaved(d.project, r)
              dlg.close()
              notify(`已切换至方案「${p.title}」（原项目已自动留存备份）。`)
              rebuildSceneNow()
            }, 'mini'),
            button('删除', async () => {
              await fetch('/api/projects/delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ slug: p.slug })
              })
              notify(`已删除方案「${p.title}」。`)
              refresh()
            }, 'mini')
          )
          row.append(left, acts)
          body.append(row)
        }
      } catch {
        body.replaceChildren(el('p', '加载方案库失败。'))
      }
    }
    dlg.showModal()
    refresh()
  }

  async function openHistoryDialog() {
    const dlg = $('#history-dialog')
    const list = $('#history-list')
    list.replaceChildren(el('p', '正在读取本地历史备份…'))
    dlg.showModal()
    try {
      const res = await fetch('/api/backups')
      const data = await res.json().catch(() => ({}))
      const backups = data.backups || []
      list.replaceChildren()
      if (!backups.length) {
        list.append(el('p', '暂无历史备份。每次保存本地项目时，系统都会自动在 private/.backups/ 保留最近 20 个版本。'))
        return
      }
      for (const b of backups) {
        const row = el('div', '', 'history-row')
        const left = el('div')
        const dt = new Date(b.mtime).toLocaleString('zh-CN', { hour12: false })
        left.append(el('strong', b.title || b.file), el('small', `${b.file.startsWith('session-') ? '智能体会话前 · ' : ''}${dt} · ${b.roomCount} 个空间 · ${(b.size / 1024).toFixed(1)} KB`))
        const btnR = button('恢复此版本', async () => {
          btnR.disabled = true
          try {
            const r = await fetch('/api/backups/restore', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ file: b.file })
            })
            const body = await r.json().catch(() => ({}))
            if (!r.ok) throw new Error(body.error || '恢复失败')
            adoptSaved(body.project, r)
            dlg.close()
            notify(`已恢复历史备份「${dt}」（当前改动已自动另存备份）。`)
            rebuildSceneNow()
          } catch (err) {
            notify(err.message || '恢复备份失败。', true)
            btnR.disabled = false
          }
        }, 'mini')
        row.append(left, btnR)
        list.append(row)
      }
    } catch {
      list.replaceChildren(el('p', '读取历史备份失败。'))
    }
  }

  // ---- 与磁盘项目同步。MCP 或其他窗口写入后，服务端经 SSE 通知新的内容版本。 ----
  function adoptSaved(packed, response) {
    historyStack.restoring = true
    editor.reset(true)
    ;({ project, scheme, other } = unpackDesign(packed))
    lighting = normalizeLightMode(project.lighting)
    kelvin = resolveKelvin(project)
    base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
    plans.A = structuredClone(base)
    plans.B = structuredClone(base)
    calState.preview = null
    accentWallIdx = ''
    if (route && !route.startsWith('__') && !project.routes.some(r => r.id === route)) route = null
    historyStack.lastJson = captureSnapshot()
    historyStack.dirty = false
    historyStack.restoring = false
    revision = response.headers.get('X-Room-Revision') || revision
    clearLocalDraft()
    showExternal(null)
    syncRoomCatalog()
    if (!getRoom(furnitureRoomId)) furnitureRoomId = project.rooms[0]?.id || ''
    if (mepRoomId && !getRoom(mepRoomId)) mepRoomId = ''
    if (!room && tool === 'sheet') tool = ''
  }

  let externalRevision = null, loadingExternal = false
  function showExternal(next) {
    externalRevision = next
    $('#external-banner').hidden = !next
  }

  // Anything a reload would discard: unsaved changes, an active drawing, a half-typed field or a running task.
  function hasPendingWork() {
    recordIfMutated()
    const typing = panel.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)
    return historyStack.dirty || typing || (tool === 'edit' && editor.isBusy()) || Boolean(document.querySelector('dialog.study[open]')) ||
      aiPlanState.mepBusy || aiPlanState.furnBusy || aiBusy || blenderBusy
  }

  async function loadExternal() {
    if (loadingExternal) return
    loadingExternal = true
    try {
      const res = await fetch('/api/project')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '读取外部更新失败。')
      const tour=document.querySelector('dialog.rc-tour[open]')
      const resume=tour?.querySelector('.rt-top select')?.value
      const controlsOpen=tour&&!tour.querySelector('.rt-controls').hidden
      const undo = captureSnapshot(), previous = historyStack.undo
      const inside = mode !== 'plan' && room
      const cam = inside && scene?.captureCamera()
      adoptSaved(data.project, res)
      if (undo !== historyStack.lastJson) {
        historyStack.undo = [...previous, undo].slice(-40)
        historyStack.redo.length = 0
      }
      document.body.dataset.source = data.source
      rebuildSceneNow()
      if (cam && room === inside) scene?.jumpToCamera(cam)
      if(resume&&getRoom(resume)) {
        scene?.startExperience(resume,scheme,readOnly?null:commitExperience,undefined,sun)
        if(controlsOpen) document.querySelector('dialog.rc-tour [data-do=controls]')?.click()
      }
      notify('已同步外部更新，可用撤销查看更新前的版本。')
    } catch (err) {
      notify(err.message || '读取外部更新失败。', true)
    } finally {
      loadingExternal = false
    }
  }

  function onExternalRevision(next) {
    if (next === revision) return showExternal(null)
    // Our own PUT may be announced before its response arrives. Recheck once the request settles.
    if (saving || loadingExternal) return setTimeout(() => onExternalRevision(next), 200)
    if (hasPendingWork()) return showExternal(next)
    loadExternal().then(() => { if (latestRevision !== revision && latestRevision !== next) onExternalRevision(latestRevision) })
  }

  let latestRevision = revision
  function watchExternal() {
    if (readOnly || !window.EventSource) return
    const events = new EventSource('/api/events')
    events.addEventListener('project', e => {
      latestRevision = JSON.parse(e.data).revision
      onExternalRevision(latestRevision)
    })
    events.addEventListener('invalid', e => notify('磁盘上的项目暂不可用，页面保留当前内容。' + JSON.parse(e.data).error, true))
    $('#external-load').onclick = loadExternal
    $('#external-keep').onclick = () => {
      revision = externalRevision
      showExternal(null)
      notify('已保留当前草稿。下次保存会覆盖外部版本，覆盖前自动备份。')
    }
  }

  let saving = false
  async function persistProject(payload) {
    if (saving) { notify('正在保存，当前修改会保留在草稿中。'); return false }
    saving = true
    try {
      const before = captureSnapshot()
      payload = structuredClone(packDesign(payload, scheme, other))
      const sendPut = async data => {
        const res = await fetch('/api/project', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...(revision ? { 'If-Match': revision } : {}) },
          body: JSON.stringify(data)
        })
        const body = await res.json().catch(() => ({}))
        return { res, body }
      }
      const { res, body } = await sendPut(payload)
      if (!res.ok && /routes\[/.test(body.error || '')) {
        throw new Error(body.error + '。原线路已保留，请修正后再保存。')
      }
      if (res.status === 409) {
        showExternal(res.headers.get('X-Room-Revision') || latestRevision)
        throw new Error('外部程序已更新项目，草稿未写入。请在顶部选择载入外部版本或保留草稿。')
      }
      if (!res.ok) throw new Error(body.error || '当前处于只读模式，无法写入本地项目。')
      revision = res.headers.get('X-Room-Revision') || revision
      if (before !== captureSnapshot()) {
        notify('已保存先前版本，新修改仍待保存。')
        return false
      }
      for (const r of payload.rooms) {
        const target = getRoom(r.id)
        if (target) target.finishes = structuredClone(r.finishes)
      }
      base = Object.fromEntries(payload.rooms.map(r => [r.id, structuredClone(r.finishes)]))
      document.body.dataset.source = body.source || 'private'
      historyStack.lastJson = captureSnapshot()
      historyStack.dirty = false
      clearLocalDraft()
      syncHistoryUI()
      forgetLibrary()
      notify('已保存到 private/project.json（自动保留历史备份）。')
      return true
    } catch (err) {
      notify(err.message || '保存失败，请检查本地项目配置。', true)
      return false
    } finally {
      saving = false
    }
  }

  const editor = createEditor({
    getProject: () => project,
    getRoom: () => room,
    setRoom: id => {
      room = id || null
      const picked = room && project.rooms.find(r => r.id === room)
      if (picked) level = roomLevel(picked)
    },
    getLevel: () => level ?? distinctLevels()[0] ?? 1,
    onMutate({ rebuildScene = false } = {}) {
      syncRoomCatalog()
      if (rebuildScene && scene) {
        scene.dispose()
        scene = null
      }
      render()
    },
    async onSave() {
      if (!project.rooms.length) {
        notify('新平面图已加载，请先描出至少 1 个房间（或复制 AI 识图指令自动生成户型），再保存项目。')
        return false
      }
      const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }

      return persistProject(next)
    },
    notify
  })

  function rebuildSceneNow() {
    if (scene) {
      scene.dispose()
      scene = null
    }
    render()
  }

  function openRoom(id) {
    if (tool === 'lines') {
      mepRoomId = id && id !== mepRoomId ? id : ''
      if (mepRoomId) {
        const rm = getRoom(mepRoomId)
        if (rm) level = roomLevel(rm)
      }
      render()
      return
    }
    room = scope = id || ''
    room ||= null
    route = null
    if (room) {
      furnitureRoomId = room
      const rm = getRoom(room)
      if (rm) level = roomLevel(rm)
    }
    if (mode === 'plan') {
      if (tool !== 'edit' && tool !== 'furniture') tool = room ? 'sheet' : ''
    } else if (tool !== 'finish' && tool !== 'furniture') tool = ''
    render()
  }
  function wholeHouse() {
    editor.reset()
    tool = ''
    mode = 'real'
    openRoom(null)
  }
  function setView(next) {
    if (next !== 'plan' && !project.rooms.length) {
      return notify('请先在平面底图上画出至少 1 个房间，再切回 3D 视图。')
    }
    if (tool === 'edit') editor.reset()
    if (tool === 'lines' || tool === 'furniture' || tool === 'calibrate' || tool === 'cad') {
      mode = next
      if (mode === 'plan') {
        if (tool === 'furniture') {
          const tr = getRoom(furnitureRoomId)
          if (tr) level = roomLevel(tr)
          else if (level == null) level = distinctLevels().includes(1) ? 1 : (distinctLevels()[0] ?? 1)
        } else {
          room = null
          if (level == null) level = distinctLevels().includes(1) ? 1 : (distinctLevels()[0] ?? 1)
        }
      }
      render()
      return
    }
    route = null
    tool = ''
    mode = next
    if (next === 'plan') room = null
    render()
  }
  /** 打开一个侧栏工具，再点一次收起。 */
  function toggleTool(next) {
    if (tool === 'edit' && next !== 'edit') editor.reset()
    if (tool === 'render' && next !== 'render') clearTimeout(renderPollTimer)
    route = null
    tool = next === tool ? '' : next
    if (tool === 'finish') {
      accentWallIdx = ''
      scope = room || ''
      mode = 'real'
    } else if (tool === 'furniture') {
      if (room) furnitureRoomId = room
      else if (!getRoom(furnitureRoomId)) furnitureRoomId = project.rooms[0]?.id || ''
      if (mode === 'plan') {
        const tr = getRoom(furnitureRoomId)
        if (tr) level = roomLevel(tr)
      }
    } else if (tool === 'lines') {
      room = null
      route = project.routes.length ? (mepKind === 'all' ? '__all__' : '__kind__:' + mepKind) : null
    } else if (tool === 'edit') {
      mode = 'plan'
    } else if (tool === 'blender') {
      refreshBlenderStatus()
    } else if (tool === 'photo') {
      photo.refresh()
    } else if (tool === 'render') {
      refreshRenderState()
    } else if (mode === 'plan') {
      room = null
    }
    render()
  }

  async function refreshRenderState() {
    clearTimeout(renderPollTimer)
    renderStateLoading = true
    try {
      const [bRes, jRes, cRes] = await Promise.all([
        fetch('/api/render/backends'),
        fetch('/api/render/jobs'),
        fetch('/api/render/config')
      ])
      if (bRes.ok) renderBackends = (await bRes.json()).backends || []
      if (jRes.ok) renderJobs = (await jRes.json()).jobs || []
      if (cRes.ok) cloudConfig = (await cRes.json()).config || {}
      renderStateLoaded = true
      if (tool === 'render') {
        render()
        if (renderJobs.some(j => j.status === 'queued' || j.status === 'running')) {
          renderPollTimer = setTimeout(refreshRenderState, 1100)
        }
      }
    } catch {
      renderStateLoaded = true
      if (tool === 'render') render()
    } finally {
      renderStateLoading = false
    }
  }

  const cloudDrive={id:'',jobs:[],snapshots:[],images:[],image:'',note:'',job:'',busy:false,connecting:false,turn:0}
  function drivePanel(panel){
    const d=cloudDrive
    const box=el('section','','detail edit-form')
    const select=el('select')
    select.setAttribute('aria-label','Drive 快照')
    select.add(new Option('选择云端项目快照',''))
    for(const row of d.snapshots)select.add(new Option(new Date(row.modified).toLocaleString()+' · '+row.driveId.slice(0,8),row.driveId))
    select.value=d.id
    select.onchange=()=>{Object.assign(d,{id:select.value,jobs:[],images:[],image:'',job:'',note:''});render()}
    box.append(el('h3','Google Drive · 在线项目'),el('p','保存已落盘的方案与引用素材。在线查看只读，按需加载。'),
      button('检查 Drive 连接',()=>driveCall('drive_status')),
      button(d.connecting?'重新打开授权页':'授权 Google Drive',()=>driveCall('drive_connect')),
      button('预览保存到 Drive',()=>driveCall('drive_save')),
      button('刷新云端项目',()=>driveCall('drive_list')),select)
    if(d.id){
      const open=el('a','在线打开快照')
      open.href='/drive/'+d.id
      open.target='_blank'
      open.rel='noopener'
      const image=el('select')
      image.setAttribute('aria-label','Drive 图片')
      image.add(new Option('选择参考图或精修底图',''))
      for(const row of d.images)image.add(new Option(row.file,row.file))
      image.value=d.image
      image.onchange=()=>{d.image=image.value;render()}
      box.append(open,el('p','使用下方光照分辨率、房间与采样数，在 Drive 写入 Colab 任务。'),
        button('预览 Drive 烘焙队列',()=>driveCall('drive_queue')),
        button('查看历史任务',()=>driveCall('drive_jobs')),
        button('读取 Drive 图片',()=>driveCall('drive_files')),image)
      if(d.image){
        const preview=el('img')
        preview.alt=d.image
        preview.src='/drive-image/'+d.id+'/'+d.image
        preview.style.width='100%'
        box.append(preview,button('用 Flow 精修并回存',()=>driveCall('drive_flow','refine')))
      }
      box.append(button('按 Flow 面板设置生成并回存',()=>driveCall('drive_flow',flowState.purpose)))
      if(d.jobs.length){
        const jobs=el('select')
        jobs.setAttribute('aria-label','Drive 任务')
        for(const r of d.jobs)jobs.add(new Option(new Date(r.modified).toLocaleString()+' · '+r.job.slice(0,8),r.job))
        jobs.value=d.job
        jobs.onchange=()=>{d.job=jobs.value;render()}
        box.append(jobs)
      }
      if(d.job){
        const cmd=el('textarea')
        cmd.readOnly=true
        cmd.value='%run cloud/drive_walk.py '+d.id+' '+d.job
        box.append(el('p','在已打开可信仓库的 Colab GPU 笔记本运行'),cmd,
          button('查询 Drive 任务',()=>driveCall('drive_status_job')))
      }
    }
    box.append(el('p',d.note))
    panel.append(box)
  }
  async function driveCall(action,value){
    const d=cloudDrive
    const connect=action==='drive_connect'
    if(d.busy&&!(connect&&d.connecting))return
    if(connect&&!confirm('将打开 Google 授权页面。rclone 需要 Drive 读写权限以访问 Colab 生成的文件。继续吗？'))return
    const turn=++d.turn
    const driveId=d.id
    const call=async extra=>{
      const res=await fetch('/api/drive',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,driveId,...extra})})
      const data=await res.json()
      if(data.error)throw Error(data.error)
      return data.result
    }
    d.busy=true
    d.connecting=connect
    d.note=connect?'请在打开的 Google 页面完成授权，5 分钟内有效。误关页面可再次点击授权按钮。':'正在访问 Drive…'
    render()
    try{
      if(action==='drive_status'||connect){
        const r=await call({confirmCloud:connect})
        if(turn!==d.turn)return
        d.note=r.ready?'Drive 已连接':'尚未授权，请点击授权 Google Drive'
      }else if(action==='drive_list'){
        d.snapshots=await call()
        d.note='共 '+d.snapshots.length+' 个快照'
      }else if(action==='drive_jobs'){
        d.jobs=await call()
        d.job=d.jobs[0]?.job||''
        d.note='共 '+d.jobs.length+' 个任务'
      }else if(action==='drive_files'){
        d.images=await call()
        d.note='云端图片 '+d.images.length+' 张'
      }else if(action==='drive_status_job'){
        const r=await call({job:d.job})
        d.note=r.status+' · '+r.done+'/'+r.rooms.length
      }else{
        const params=action==='drive_flow'?{purpose:value,flowProject:flowState.project,prompt:flowState.prompt,
          ...(value==='refine'?{sourceFile:d.image}:{referenceAssets:d.image?[d.image]:[]})}:
          action==='drive_queue'?{bakeSize:bakePrefs.bakeSize,room:bakePrefs.room,samples:bakePrefs.samples}:
          action==='drive_add_image'?{sourceFile:value}:{}
        const r=await call({...params,dryRun:true})
        const prompt=action==='drive_save'?'将已保存的完整项目和 '+r.files+' 个引用文件上传到 Google Drive，约 '+(r.bytes/1048576).toFixed(1)+' MB':
          action==='drive_queue'?'将 '+r.rooms.length+' 间的 '+r.size+' px 烘焙计划写入 Drive，需另行在 Colab 执行':
          action==='drive_flow'?'使用 Flow 生成一张并写回 Drive，可能计费。图片 '+(r.reference_images.join('、')||'无')+' · '+r.prompt:
          '将底图 '+r.file+' 上传到 Drive'
        d.note='尚未提交'
        if(!confirm(prompt+'。确认继续吗？'))return
        d.note='处理中，请保持页面打开…'
        render()
        const result=await call({...params,confirmCloud:true})
        if(action==='drive_save'){
          d.snapshots.unshift({...result,modified:new Date().toISOString()})
          Object.assign(d,{id:result.driveId,job:'',jobs:[],images:[],image:'',note:'已保存快照'})
        }else if(action==='drive_queue'){
          d.job=result.job
          d.jobs.unshift({job:d.job,modified:new Date().toISOString()})
          d.note='计划已写入，尚未启动 GPU'
        }else{
          d.images.unshift(result)
          d.image=result.file
          d.note='图片已保存到 Drive'
        }
      }
    }catch(err){if(turn===d.turn){d.note=err.message;notify(err.message,true)}}
    finally{if(turn===d.turn){d.busy=d.connecting=false;render()}}
  }


  const flowState={projects:[],project:'',purpose:'art',prompt:'意式轻奢，温润石材与胡桃木，克制的金属细节，自然光',items:[],busy:false,note:''}
  function flowPanel(panel){
    const f=flowState
    const box=el('section','','detail edit-form')
    box.append(el('h3','Google Flow'),el('p','装饰画与设计参考可直接生成。精修可从下方已完成的渲染图发起。'))
    const projectSelect=el('select')
    projectSelect.setAttribute('aria-label','Flow 项目')
    projectSelect.add(new Option('选择 Flow 项目',''))
    for(const p of f.projects)projectSelect.add(new Option(p.title||p.id,p.id))
    projectSelect.value=f.project
    projectSelect.onchange=()=>{f.project=projectSelect.value}
    const purpose=el('select')
    purpose.setAttribute('aria-label','Flow 用途')
    purpose.add(new Option('装饰画 · 1:1','art'))
    purpose.add(new Option('设计参考 · 16:9','reference'))
    purpose.value=f.purpose
    purpose.onchange=()=>{f.purpose=purpose.value}
    const prompt=el('textarea')
    prompt.setAttribute('aria-label','Flow 提示词')
    prompt.value=f.prompt
    prompt.maxLength=1000
    prompt.oninput=()=>{f.prompt=prompt.value}
    box.append(button('检查 Flow 连接',()=>runFlow('flow_status')),projectSelect,purpose,prompt,
      button('预览生成请求',()=>runFlow('flow_image')),button('查看已导入图片',()=>runFlow('flow_gallery')),
      el('p',f.note))
    for(const row of f.items.slice(0,12)){
      const link=el('a')
      link.href=row.url
      link.target='_blank'
      link.rel='noopener'
      const img=el('img')
      img.alt=row.file
      img.src=row.url
      img.loading='lazy'
      img.style.width='100%'
      link.append(img)
      box.append(link,button('用作风格参考',()=>{
        const refs=aiEnhanceOpts.referenceAssetFiles
        if(refs.includes(row.file))return
        if(refs.length>=3)return notify('最多添加 3 张参考图')
        refs.push(row.file)
        aiEnhanceOpts.style='from-reference'
        render()
      }))
    }
    panel.append(box)
  }
  async function runFlow(action,sourceFile){
    const f=flowState
    if(f.busy)return notify('Flow 正在处理中')
    const post=async body=>{
      const res=await fetch('/api/render/flow',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      const {result,error}=await res.json()
      if(error)throw Error(error)
      return result
    }
    f.busy=true
    f.note='正在连接 Google Flow…'
    render()
    try{
      if(action==='flow_status'){
        const r=await post({action})
        f.projects=r.projects
        if(!f.projects.some(p=>p.id===f.project))f.project=''
        f.note=!r.authenticated?'请先登录 Flow':r.enabled?'已连接，请选择项目':'已连接，生成工具未开放'
      }else if(action==='flow_gallery'){
        f.items=await post({action})
        f.note='本地共有 '+f.items.length+' 张 Flow 图片'
      }else{
        const input={action,purpose:sourceFile?'refine':f.purpose,sourceFile,flowProject:f.project,
          prompt:f.prompt,referenceAssets:[...aiEnhanceOpts.referenceAssetFiles]}
        const request=await post({...input,dryRun:true})
        f.note='尚未提交'
        const title=f.projects.find(p=>p.id===f.project)?.title||f.project
        if(!confirm(['Google Flow · '+title+' · '+request.aspect,request.prompt,
          '上传文件 '+(request.reference_images.join('、')||'无'),'生成 1 张图片可能消耗额度，确认提交？'].join('\\n')))return
        f.note='正在生成，请保持页面打开…'
        render()
        const row=await post({...input,confirmCloud:true})
        f.items.unshift(row)
        f.note='已导入本地素材库 · '+row.file
      }
    }catch(err){f.note=err.message;notify(err.message,true)}
    finally{f.busy=false;render()}
  }

  const bakePrefs = {bakeSize:2048,backend:'colab-cli',room:'',rate:'',budget:'',seconds:600,parallel:1,samples:16,retries:1}
  function renderWalkCloud(panel) {
    const box = el('section','','detail edit-form')
    const out = el('div')
    out.setAttribute('aria-live','polite')
    box.append(el('h3','漫游光照 · 云端烘焙'),el('p','使用已保存方案。先检查连接并估算费用，完成后刷新页面加载贴图。'))
    function field(key,title,options) {
      const label = el('label',title)
      const input = el(options?'select':'input')
      if(options) for(const [value,text] of options) input.add(new Option(text,value))
      else input.type='number'
      input.value=bakePrefs[key]
      input.oninput=()=>{bakePrefs[key]=options&&key!=='bakeSize'?input.value:Number(input.value)}
      label.append(input)
      box.append(label)
    }
    field('backend','平台',[['colab-cli','Colab CLI'],['modal','Modal'],['runpod','RunPod']])
    field('bakeSize','光照分辨率',[[2048,'2K · 全表面'],[4096,'4K · 全表面'],[256,'256 · 地面预览']])
    field('room','范围',[['','全屋'],...project.rooms.map(r=>[r.id,r.name||r.id])])
    for(const [key,title] of Object.entries({rate:'每小时美分',budget:'累计预算（美分）',seconds:'每间秒数',parallel:'并行数',samples:'采样数',retries:'重试次数'})) field(key,title)
    async function call(body) {
      out.textContent='处理中…'
      try {
        const res=await fetch('/api/render/walk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
        const {result,error}=await res.json()
        if(error) throw Error(error)
        out.replaceChildren()
        if(body.action==='check') out.textContent=(result.ready?'就绪 · ':'未就绪 · ')+result.message+(result.local?'':' · 请检查 Blender')
        else if(body.dryRun) {
          out.textContent=result.bakeSize+' px · 待处理 '+result.tasks.length+' 间，跳过 '+result.skipped+' 间，首轮预计 '+result.firstPass+' 美分。预算仅限制派发。'
          if(result.tasks.length) out.append(button('确认提交云任务',()=>{
            if(confirm('将上传完整场景并可能计费。累计派发预算 '+body.budget+' 美分，实际账单可能更高。继续吗？')) call({...body,dryRun:false,confirmCloud:true})
          }))
        } else {
          const rows=Array.isArray(result)?result:[result]
          if(!rows.length) out.textContent='暂无云任务'
          for(const j of rows) {
            const row=el('p',j.backend+' · '+j.scheme+' · '+j.state+' '+j.done+'/'+j.tasks.length+' · 已预留 '+j.reserved+' 美分 '+(j.error||j.warning||''))
            if(['packing','running'].includes(j.state)) row.append(button('请求取消',()=>call({action:'cancel',job:j.id})))
            else if(j.state!=='completed') row.append(button('估算续跑',()=>call({action:'resume',job:j.id,budget:bakePrefs.budget||j.budget,dryRun:true})))
            out.append(row)
          }
        }
      } catch(e) {out.textContent=e.message}
    }
    box.append(button('检查云连接',()=>call({action:'check',backend:bakePrefs.backend})),
      button('估算费用',()=>call({...bakePrefs,scheme,action:'start',dryRun:true})),
      button('刷新云任务',()=>call({action:'list'})),out)
    panel.append(box)
  }

  function renderPanel() {
    if (!renderStateLoaded && !renderStateLoading) refreshRenderState()
    const subTabs = el('div', '', 'tabs render-subtabs')
    for (const [id, label] of [
      ['render', '出图与精修'],
      ['cloud', '烘焙与云端'],
      ['gallery', `画廊 (${renderJobs.length})`]
    ]) {
      const tb = button(label, () => { renderSubTab = id; render() })
      pressed(tb, renderSubTab === id)
      subTabs.append(tb)
    }
    panel.append(subTabs)

    async function runAiEnhance(job) {
      if (aiBusy) return
      aiBusy = true
      renderSubTab = 'gallery'
      notify('正在以 3D 渲染底图锁定户型结构并生成照片级实景图（约 15–30 秒）…', true)
      render()
      try {
        const res = await fetch('/api/render/enhance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceRenderFile: job.outputFile,
            referenceAssetFiles: aiEnhanceOpts.referenceAssetFiles,
            style: aiEnhanceOpts.style,
            customPrompt: aiEnhanceOpts.customPrompt,
            camera: job.camera || ''
          })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'AI 照片级写实精修失败。')
        notify('AI 照片级写实精修完成！已置顶显示在画廊中。')
        await refreshRenderState()
      } catch (err) {
        notify(err.message || 'AI 写实精修失败。', true)
      } finally {
        aiBusy = false
        render()
      }
    }

    if (renderSubTab === 'cloud') {
      renderCloudConfigSection(panel, {
        cloudConfig,
        renderOpts,
        setCloudState: (cfg, backs) => {
          cloudConfig = cfg
          if (backs) renderBackends = backs
        },
        notify,
        render
      })
      if (!readOnly) {
        drivePanel(panel)
        assetQaSection(panel, { state: qaState, scheme, getRoom, set: next => { qaState = next; if (tool === 'render') render() }, goRoom: id => { room = id; render() } })
        renderWalkCloud(panel)
        flowPanel(panel)
      } else {
        panel.append(el('p', '只读示例模式下不开放云端烘焙、Drive 与 Flow 写入。'))
      }
      return
    }

    if (renderSubTab === 'render') {
      panel.append(el('h3', '算力后端与画质'))
      const form = el('section', '', 'detail edit-form')

      const backendSel = el('select')
      backendSel.setAttribute('aria-label', '渲染算力后端')
      const backends = renderBackends.length
        ? renderBackends
        : [{ id: 'local-metal', name: '本机 Metal GPU (Blender)', available: true, reason: renderStateLoaded ? '已就绪（本地默认后端）' : '检测中…' }]
      for (const b of backends) {
        backendSel.add(new Option(b.name + (b.available ? '' : '（未就绪）'), b.id))
      }
      if (backends.some(b => b.id === renderOpts.backend)) backendSel.value = renderOpts.backend
      else renderOpts.backend = backends[0].id
      backendSel.onchange = () => { renderOpts.backend = backendSel.value; render() }
      const activeBackend = backends.find(b => b.id === renderOpts.backend)

      const camSel = el('select')
      camSel.add(new Option('默认主相机', ''))
      for (const c of project.cameras || []) camSel.add(new Option(c.name, c.id))
      camSel.value = renderOpts.camera
      camSel.onchange = () => { renderOpts.camera = camSel.value; render() }

      const camActRow = el('div', '', 'edit-row')
      const activeCamObj = (project.cameras || []).find(c => c.id === renderOpts.camera)
      const jumpCamBtn = button('飞至该机位', () => {
        if (!activeCamObj) return notify('请先在上方选择一个已保存机位。')
        if (mode === 'plan') mode = 'real'
        if (!scene) render()
        const rmId = scene?.jumpToCamera(activeCamObj)
        if (rmId) { room = rmId; notify(`已飞至渲染机位「${activeCamObj.name}」，可微调后重存。`) }
        else notify('请先切至 3D 视图再预览机位。')
      }, 'mini')
      const renameCamBtn = button('重命名', () => {
        if (!activeCamObj) return
        const nextName = window.prompt('输入新的机位名称：', activeCamObj.name)
        if (!nextName || !nextName.trim()) return
        activeCamObj.name = nextName.trim().slice(0, 60)
        notify(`已将机位重命名为「${activeCamObj.name}」。`)
        render()
      }, 'mini')
      const delCamBtn = button('删除机位', () => {
        if (!activeCamObj) return
        project.cameras = (project.cameras || []).filter(c => c.id !== activeCamObj.id)
        renderOpts.camera = project.cameras[0]?.id || ''
        notify(`已删除机位「${activeCamObj.name}」（可按 Ctrl+Z 撤销）。`)
        render()
      }, 'mini')
      jumpCamBtn.disabled = !activeCamObj
      renameCamBtn.disabled = !activeCamObj
      delCamBtn.disabled = !activeCamObj
      camActRow.append(jumpCamBtn, renameCamBtn, delCamBtn)
      const autoViews = button('生成本房间三个机位', () => {
        const selected = getRoom(room)
        if (!selected) return notify('请先进入要拍摄的房间。')
        const cameras = project.cameras || []
        const views = cameraSet(selected)
        if (cameras.length + views.length > 64) return notify('机位数量将超过 64 个。')
        for (const v of views) {
          const id = v.id
          let n=1
          while (cameras.some(c=>c.id===v.id)) v.id = id+'_'+n++
          cameras.push(v)
        }
        project.version=2
        project.cameras=cameras
        renderOpts.camera=views[0].id
        scene?.jumpToCamera(views[0])
        render()
      },'muted full')

      const pano = renderOpts.projection === 'panorama'
      const projSel = el('select')
      projSel.add(new Option('普通透视效果图', 'perspective'))
      projSel.add(new Option('360° 全景（可在网页里环视）', 'panorama'))
      projSel.value = renderOpts.projection
      projSel.onchange = () => {
        renderOpts.projection = projSel.value
        if (projSel.value === 'panorama') {
          renderOpts.engine = 'cycles'
          renderOpts.resolution = '4096x2048'
        } else if (!['960x540', '1280x720', '1920x1080', '3840x2160'].includes(renderOpts.resolution)) renderOpts.resolution = '1280x720'
        render()
      }

      const engineSel = el('select')
      engineSel.add(new Option('Cycles 光追（推荐）', 'cycles'))
      engineSel.add(new Option('EEVEE 快速预览', 'eevee'))
      engineSel.value = pano ? 'cycles' : renderOpts.engine
      engineSel.disabled = pano
      engineSel.onchange = () => { renderOpts.engine = engineSel.value }

      const resSel = el('select')
      const resChoices = pano
        ? [['2048x1024', '2048×1024（快速草图）'], ['4096x2048', '4096×2048（推荐）'], ['6144x3072', '6144×3072（高清）'], ['7680x3840', '7680×3840（8K 终稿）']]
        : [['960x540', '960×540（快速草图）'], ['1280x720', '1280×720（HD 高清）'], ['1920x1080', '1920×1080（Full HD）'], ['3840x2160', '3840×2160（4K 终稿）']]
      for (const [val, label] of resChoices) resSel.add(new Option(label, val))
      if (!resChoices.some(([v]) => v === renderOpts.resolution)) resSel.add(new Option(renderOpts.resolution, renderOpts.resolution))
      resSel.value = renderOpts.resolution
      resSel.onchange = () => { renderOpts.resolution = resSel.value }

      const smpSel = el('select')
      for (const s of [32, 64, 128, 256, 512]) smpSel.add(new Option(s + ' 采样', String(s)))
      if (![32, 64, 128, 256, 512].includes(renderOpts.samples)) smpSel.add(new Option(renderOpts.samples + ' 采样', String(renderOpts.samples)))
      smpSel.value = String(renderOpts.samples)
      smpSel.onchange = () => { renderOpts.samples = Number(smpSel.value) }

      const denoiseLabel = el('label', '', 'render-check')
      const denoiseBox = el('input')
      denoiseBox.type = 'checkbox'
      denoiseBox.checked = renderOpts.denoise
      denoiseBox.onchange = () => { renderOpts.denoise = denoiseBox.checked }
      denoiseLabel.append(denoiseBox, document.createTextNode('开启 OpenImageDenoise AI 降噪'))

      const running = renderJobs.some(j => j.status === 'queued' || j.status === 'running')
      const submitBtn = button(running ? '渲染进行中…' : '开始渲染效果图', async () => {
        const [width, height] = renderOpts.resolution.split('x').map(Number)
        try {
          const res = await fetch('/api/render/jobs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              backend: renderOpts.backend,
              camera: renderOpts.camera,
              engine: renderOpts.engine,
              samples: renderOpts.samples,
              width,
              height,
              denoise: renderOpts.denoise,
              projection: renderOpts.projection
            })
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error || '提交渲染失败。')
          renderSubTab = 'gallery'
          notify('已提交渲染任务，正在实时更新进度…')
          await refreshRenderState()
        } catch (err) {
          notify(err.message || '提交渲染任务失败。')
        }
      }, 'primary')
      submitBtn.disabled = running || !activeBackend?.available

      const captureCamBtn = button('把当前 3D 视角存为新渲染机位', async () => {
        const cap = scene?.captureCamera()
        if (!cap) return notify('请先切换到「3D 实景」并转到您想要的拍摄角度。')
        project.version = 2
        if (!project.cameras) project.cameras = []
        const idx = project.cameras.length + 1
        const camId = 'cam_custom_' + Date.now().toString(36).slice(-4)
        const roomLabel = cap.room ? (getRoom(cap.room)?.name || '') : '全屋透视'
        const newCam = {
          id: camId,
          name: `自定义视角 ${idx}${roomLabel ? ' · ' + roomLabel : ''}`,
          position: cap.position,
          target: cap.target,
          fov: cap.fov
        }
        if (cap.room) newCam.room = cap.room
        project.cameras.push(newCam)
        renderOpts.camera = camId
        const ok = await persistProject({ ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) })
        if (ok) {
          notify(`已将当前 3D 角度保存为「${newCam.name}」，点击下方「开始渲染效果图」即可按此角度出图！`)
          render()
        }
      }, 'muted full')

      form.append(
        el('small', '渲染算力方案（可插拔）'), backendSel,
        el('p', activeBackend?.reason || ''),
        el('small', '相机机位（支持飞回预览/重命名/删除）'), camSel, camActRow, autoViews, captureCamBtn,
        el('small', '画面类型'), projSel,
        ...(pano ? [el('p', '全景从机位所在点向四周拍摄，保持水平朝向，只用 Cycles。完成后在画廊点「360° 查看」。')] : []),
        el('small', '渲染引擎'), engineSel,
        el('small', '输出分辨率'), resSel,
        el('small', '采样数'), smpSel,
        denoiseLabel,
        submitBtn
      )
      panel.append(form)

      // AI 照片级写实精修模块（以 Blender 3D 透视底图锁定 1:1 户型结构 + 风格参考图精修材质与光影）
      panel.append(el('h3', 'AI 照片级写实精修（锁定 1:1 户型）'))
      const aiBox = el('section', '', 'detail edit-form')
      const styleSel = el('select')
      for (const [k, label] of aiStylePresets) styleSel.add(new Option(label, k))
      styleSel.value = aiEnhanceOpts.style
      styleSel.onchange = () => { aiEnhanceOpts.style = styleSel.value }

      const refInput = el('input')
      refInput.type = 'file'
      refInput.accept = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp'
      refInput.multiple = true
      refInput.hidden = true
      // 最多三张参考图，例如室内一张、外立面一张。上传后风格默认切换为“按参考图识别”。
      refInput.onchange = async () => {
        const files = [...(refInput.files || [])].slice(0, 3 - aiEnhanceOpts.referenceAssetFiles.length)
        if (!files.length) { refInput.value = ''; return notify('参考图最多 3 张，请先清空再上传。') }
        try {
          for (const [i, f] of files.entries()) {
            const safeName = 'styleref_' + Date.now().toString(36) + i + (f.name.match(/\.(?:png|jpe?g|webp)$/i)?.[0]?.toLowerCase() || '.jpg')
            const res = await fetch('/api/assets', { method: 'POST', headers: { 'x-asset-name': safeName }, body: await f.arrayBuffer() })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || '上传参考图失败。')
            aiEnhanceOpts.referenceAssetFiles.push(data.file)
          }
          if (aiEnhanceOpts.style === 'italian-luxury') aiEnhanceOpts.style = 'from-reference'
          notify('已载入 ' + aiEnhanceOpts.referenceAssetFiles.length + ' 张风格参考图。精修时会从参考图识别材质、配色与光线，只学风格不照搬布局。')
          render()
        } catch (err) {
          notify(err.message || '上传参考图失败。')
        }
        refInput.value = ''
      }
      const promptIn = el('input')
      promptIn.placeholder = '可选补充要求，如：黄昏暖光、古铜圆柱电梯、雪花石膏吊灯…'
      promptIn.value = aiEnhanceOpts.customPrompt
      promptIn.oninput = () => { aiEnhanceOpts.customPrompt = promptIn.value }

      aiBox.append(
        el('small', '写实风格预设'), styleSel,
        refInput,
        button(aiEnhanceOpts.referenceAssetFiles.length ? '添加风格参考图（已载入 ' + aiEnhanceOpts.referenceAssetFiles.length + '/3）' : '上传风格参考图（可选，最多 3 张，如实景照片或喜欢的效果图）', () => refInput.click(), 'muted full'),
        ...aiEnhanceOpts.referenceAssetFiles.map((file, i) => {
          const preview = el('img', '', 'ai-ref-preview')
          preview.src = '/assets/' + encodeURIComponent(file)
          preview.alt = '风格参考图 ' + (i + 1)
          return preview
        }),
        ...(aiEnhanceOpts.referenceAssetFiles.length ? [button('清空参考图', () => { aiEnhanceOpts.referenceAssetFiles = []; render() }, 'muted full')] : []),
        el('small', '补充风格描述（可选）'), promptIn,
        el('p', '原理：用画廊中 Blender 渲染出的精确 3D 透视图锁定墙体/门窗/比例，再用 Gemini 图像模型精修出照片级材质与灯光。')
      )
      panel.append(aiBox)
      return
    }

    panel.append(el('h3', '任务队列与效果图画廊（' + renderJobs.length + '）'))
    if (!renderJobs.length) {
      panel.append(el('p', '暂无渲染记录。点击上方「开始渲染效果图」即可使用本机 Metal GPU 出图。'))
      return
    }
    for (const job of renderJobs.slice(0, 50)) {
      const card = el('article', '', 'render-card')
      const head = el('header')
      const badgeCls = job.status === 'completed' ? 'badge ok' : job.status === 'failed' ? 'badge err' : 'badge'
      const badgeText = job.status === 'completed' ? '已完成' : job.status === 'failed' ? '失败' : job.status === 'cancelled' ? '已取消' : job.progress + '%'
      const kind = job.projection === 'panorama' ? '360° 全景 · ' : job.region ? '局部试渲 · ' : ''
      head.append(el('strong', `${kind}${job.width}×${job.height} · ${job.engine.toUpperCase()}`), el('span', badgeText, badgeCls))
      card.append(head)
      const meta = `${job.backendName} · ${job.samples} 采样` + (job.durationMs ? ` · ${(job.durationMs / 1000).toFixed(1)}s` : '') + (job.device ? ` · ${job.device}` : '')
      card.append(el('small', meta))
      if (job.status === 'queued' || job.status === 'running') {
        const bar = el('div', '', 'render-bar')
        const fill = el('i')
        fill.style.width = Math.max(4, job.progress || 0) + '%'
        bar.append(fill)
        card.append(bar, el('p', job.stage || '渲染中…'), button('取消任务', async () => {
          await fetch('/api/render/cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: job.id })
          })
          refreshRenderState()
        }, 'mini'))
      } else if (job.status === 'completed' && job.outputUrl) {
        const img = el('img')
        img.loading = 'lazy'
        img.src = job.outputUrl
        img.alt = '渲染效果图 ' + job.id
        const showPicture = () => {
          $('#save').href = $('#picture img').src = job.outputUrl
          $('#save').download = job.outputFile || 'render.png'
          $('#picture').showModal()
        }
        img.onclick = showPicture
        const base = job.region && renderJobs.find(j => j.id === job.baseJob && j.status === 'completed' && j.outputUrl)
        if (base) {
          // Lay the region over the full frame it came from, so the change reads in context.
          const wrap = el('div', '', 'region-compare')
          const under = el('img')
          under.src = base.outputUrl
          under.alt = '原图'
          const [x0, y0, x1, y1] = job.region
          Object.assign(img.style, { left: x0 * 100 + '%', top: y0 * 100 + '%', width: (x1 - x0) * 100 + '%', height: (y1 - y0) * 100 + '%' })
          wrap.append(under, img)
          wrap.title = '紫框内是局部试渲结果，点击查看局部原尺寸'
          card.append(wrap)
        } else card.append(img)
        if (job.region) card.append(el('small', `区域 ${job.region.map(v => Math.round(v * 100) + '%').join(' / ')}`))
        if (job.projection === 'panorama') card.append(button('360° 查看', async () => {
          const { openPano } = await import('./pano-viewer.js')
          openPano(job.outputUrl, '360° 全景 · ' + ((project.cameras || []).find(c => c.id === job.camera)?.name || '默认机位'))
        }, 'primary'))
        if (!readOnly && job.projection !== 'panorama' && !job.region && job.backend !== 'ai-enhance') {
          card.append(button('框选局部试渲', () => pickRegion(job, { backend: renderOpts.backend, notify, refresh: refreshRenderState })))
        }
        if(!readOnly&&job.outputFile&&cloudDrive.id)card.append(button('底图存到 Drive',()=>driveCall('drive_add_image',job.outputFile)))
        if(!readOnly&&job.outputFile)card.append(button('Flow 精修此图',()=>runFlow('flow_image',job.outputFile)))
        if (job.backend !== 'ai-enhance') {
          const enhBtn = button(aiBusy ? 'AI 写实精修中…' : 'AI 照片级写实精修（按此视角出实景）', () => runAiEnhance(job), 'primary')
          enhBtn.disabled = aiBusy
          card.append(enhBtn)
        }
      } else if (job.error) {
        card.append(el('p', job.error))
      }
      panel.append(card)
    }
  }

  async function refreshBlenderStatus() {
    try {
      const res = await fetch('/api/blender/status')
      if (res.ok) {
        blenderState = await res.json()
        if (tool === 'blender') render()
      }
    } catch { /* ignore */ }
  }

  function buildBlenderMcpPrompt() {
    return [
      '请通过 Blender MCP 操作当前项目场景 private/scene.blend（工作流详见 docs/BLENDER_MCP.md）：',
      '1. 先检查场景结构（get_objects_summary）并确认 RC_Architecture、RC_Openings 与 RC_Furniture 中的 RC_Slot_* 占位盒。',
      '2. 导入 blender/assets_helper.py：可用 check_blenderkit() 确认 BlenderKit 状态，用 search_polyhaven() / apply_polyhaven_hdri() / apply_polyhaven_material() 获取 CC0 免费环境光与 PBR 材质，用 BlenderKit 下载所需家具。',
      '3. 每放置一件家具后调用 replace_slot_with_object() 或 normalize_object() 对齐地面和米制尺寸，避免悬空或比例异常。',
      '4. 调用 render_viewport_to_path 截取多角度视口图自检是否有穿模、朝向错误或过曝；确认无误后保存 private/scene.blend，并用 export_object_glb() 导出轻量 GLB 到 private/assets/ 更新 private/project.json。'
    ].join('\n')
  }

  const photo = photoPanel({ el, button, notify, redraw: render, active: () => tool === 'photo', dirty: () => historyStack.dirty })
  function blenderPanel() {
    const st = blenderState
    const card = el('section', '', 'detail')
    if (!st) {
      card.append(el('p', '正在检测本机 Blender 环境…'))
    } else if (!st.available) {
      card.append(el('strong', '未检测到本机 Blender'), el('p', '请安装 Blender 5.x 或设置环境变量 BLENDER_BIN。'))
    } else {
      card.append(
        el('strong', st.version || 'Blender 已就绪'),
        el('p', st.hasBlend
          ? '已生成 private/scene.blend（' + (st.blendSize / 1024).toFixed(1) + ' KB）'
          : '尚未生成 private/scene.blend')
      )
    }
    panel.append(el('h3', '本机建模环境'), card)

    const runAction = async (endpoint, payload, workingMsg, doneText) => {
      if (blenderBusy) return
      blenderBusy = true
      notify(workingMsg, true)
      render()
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {})
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '操作失败。')
        await refreshBlenderStatus()
        notify(typeof doneText === 'function' ? doneText(data) : doneText)
      } catch (err) {
        notify(err.message || '执行失败。')
      } finally {
        blenderBusy = false
        render()
      }
    }

    const buildBtn = button(blenderBusy ? 'Blender 处理中…' : '从当前户型生成 .blend 场景', () =>
      runAction('/api/blender/build', { exportGlb: true }, '正在调用 Blender 5.2 生成三维硬装与预览 GLB…', data => {
        const s = data.summary
        return s
          ? `建模完成（${(data.durationMs / 1000).toFixed(1)}s）：${s.rooms} 房间 · ${s.walls} 墙段 · ${s.openings} 门窗 · ${s.cameras} 机位。`
          : 'Blender 场景已生成。'
      }), 'primary')
    buildBtn.disabled = blenderBusy || !st?.available

    const openBtn = button('在 Blender 应用中打开场景', () =>
      runAction('/api/blender/open', {}, '正在启动 Blender…', '已在 Blender 中打开 private/scene.blend。'), 'muted full')
    openBtn.disabled = blenderBusy || !st?.available || !st?.hasBlend

    const exportBtn = button('导出场景 GLB 到素材目录', () =>
      runAction('/api/blender/export-glb', {}, '正在导出 GLB 预览模型…', data =>
        '已导出 private/assets/' + data.file + '（' + (data.size / 1024).toFixed(1) + ' KB）。'
      ), 'muted full')
    exportBtn.disabled = blenderBusy || !st?.available || !st?.hasBlend

    const copyMcp = button('复制 Blender MCP 软装指令', async () => {
      try {
        await navigator.clipboard.writeText(buildBlenderMcpPrompt())
        notify('已复制 Blender MCP 软装指令，可粘贴给大模型自动摆家具和调灯光。')
      } catch {
        notify('无法访问剪贴板，请直接查看 docs/BLENDER_MCP.md。')
      }
    }, 'muted full')

    // Blender 底图构图参数（可直接在网页调整电梯坐标、楼梯缠绕方向、餐桌与电视墙朝向，一键重建 .blend 底图）
    const lay = (project.render && project.render.layout) ? project.render.layout : {
      elevatorX: 1.62,
      elevatorZ: 6.27,
      stairDirection: 'north-up',
      elevatorStyle: 'bronze-cylinder',
      diningAxis: 'west-facing',
      tvWallSide: 'west'
    }
    const ensureLayout = () => {
      project.version = 2
      if (!project.render) project.render = {}
      if (!project.render.layout) project.render.layout = { ...lay }
      return project.render.layout
    }
    const compBox = el('section', '', 'detail edit-form')
    const elevCoords = el('div', '', 'edit-row')
    const exIn = el('input')
    exIn.type = 'number'; exIn.step = '0.05'; exIn.value = String(lay.elevatorX ?? 1.62)
    exIn.onchange = () => { const n = Number(exIn.value); if (Number.isFinite(n)) ensureLayout().elevatorX = n }
    const ezIn = el('input')
    ezIn.type = 'number'; ezIn.step = '0.05'; ezIn.value = String(lay.elevatorZ ?? 6.27)
    ezIn.onchange = () => { const n = Number(ezIn.value); if (Number.isFinite(n)) ensureLayout().elevatorZ = n }
    elevCoords.append(exIn, ezIn)

    const stairSel = el('select')
    stairSel.add(new Option('右(北)上二楼 · 左(南)下地库（对标样例图）', 'north-up'))
    stairSel.add(new Option('左(南)上二楼 · 右(北)下地库（镜像反转）', 'south-up'))
    stairSel.value = lay.stairDirection || 'north-up'
    stairSel.onchange = () => { ensureLayout().stairDirection = stairSel.value }

    const elevSel = el('select')
    elevSel.add(new Option('拉丝古铜圆柱全景玻璃梯（样例同款）', 'bronze-cylinder'))
    elevSel.add(new Option('古铜实板圆筒电梯', 'bronze-panel'))
    elevSel.add(new Option('极窄黑金四柱方形玻璃梯', 'square-glass'))
    elevSel.value = lay.elevatorStyle || 'bronze-cylinder'
    elevSel.onchange = () => { ensureLayout().elevatorStyle = elevSel.value }

    const dinSel = el('select')
    dinSel.add(new Option('餐桌正对电梯与弧梯主轴（样例同款）', 'west-facing'))
    dinSel.add(new Option('餐桌贴东北侧北院落地推拉门', 'north-facing'))
    dinSel.value = lay.diningAxis || 'west-facing'
    dinSel.onchange = () => { ensureLayout().diningAxis = dinSel.value }

    const tvSel = el('select')
    tvSel.add(new Option('西墙罗马洞石电视墙 · 东侧大沙发（原图布局）', 'west'))
    tvSel.add(new Option('东墙胡桃木格栅电视墙 · 西侧大沙发', 'east'))
    tvSel.value = lay.tvWallSide || 'west'
    tvSel.onchange = () => { ensureLayout().tvWallSide = tvSel.value }

    const saveAndBuildBtn = button(blenderBusy ? 'Blender 处理中…' : '保存构图并立即重建 Blender 底图', async () => {
      ensureLayout()
      const ok = await persistProject({ ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) })
      if (!ok) return
      await runAction('/api/blender/build', { exportGlb: true }, '正在按新构图参数重建 Blender 5.2 底图…', data => {
        const s = data.summary
        return s
          ? `底图构图已更新（${(data.durationMs / 1000).toFixed(1)}s）：${s.rooms} 房间 · ${s.cameras} 机位，去「渲染」面板即可按此构图出图。`
          : 'Blender 底图已重建。'
      })
    }, 'primary')
    saveAndBuildBtn.disabled = blenderBusy || !st?.available

    compBox.append(
      ...(lay.stairWell ? [el('small', '楼梯与电梯的位置和方向请在「家具」面板的「楼梯与电梯」中调整。')] : [
      el('small', '电梯中心坐标 X / Z（米，可随时微调位置）'), elevCoords,
      el('small', '弧形楼梯缠绕与上下方向'), stairSel]),
      el('small', '观光电梯造型'), elevSel,
      el('small', '1F 餐桌与雪花石吊灯轴向'), dinSel,
      el('small', '1F 客厅电视背景墙与沙发朝向'), tvSel,
      saveAndBuildBtn
    )

    // Poly Haven CC0 免费 2K HDRI 环境光库
    const hdriBox = el('section', '', 'detail edit-form')
    const curHdri = project.render?.hdri || ''
    const hdriStrength = Number(project.render?.hdriStrength ?? 1.0)
    hdriBox.append(el('small', curHdri ? `当前 HDRI 环境光：${curHdri}` : '当前未绑定 HDRI（默认使用程序化日光）'))
    if (curHdri) {
      const strRow = el('div', '', 'edit-row')
      const strLbl = el('small', `光照强度：${hdriStrength}`)
      const strRange = el('input')
      strRange.type = 'range'; strRange.min = '0.1'; strRange.max = '4'; strRange.step = '0.1'; strRange.value = String(hdriStrength)
      strRange.oninput = () => {
        if (!project.render) project.render = {}
        project.render.hdriStrength = Number(strRange.value)
        strLbl.textContent = `光照强度：${strRange.value}`
      }
      hdriBox.append(strLbl, strRange, button('清除 HDRI 恢复默认日光', async () => {
        if (project.render) { delete project.render.hdri; delete project.render.hdriStrength }
        await persistProject({ ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) })
        render()
      }, 'muted'))
    }
    const hdriBar = el('div', '', 'lib-bar')
    const hdriIn = el('input')
    hdriIn.placeholder = '搜免费 HDRI：室内 / 黄昏 / 棚拍 / sunset'
    hdriIn.value = libState.phHdriQuery
    hdriIn.oninput = () => { libState.phHdriQuery = hdriIn.value }
    const searchHdri = async () => {
      libState.phHdriBusy = true; render()
      try {
        const res = await fetch('/api/library/polyhaven?type=hdris&limit=10&q=' + encodeURIComponent(libState.phHdriQuery))
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '查询 Poly Haven HDRI 失败。')
        libState.phHdriItems = data.items || []
      } catch (err) {
        notify(err.message || '查询 HDRI 失败。')
      } finally {
        libState.phHdriBusy = false; render()
      }
    }
    hdriBar.append(hdriIn, button(libState.phHdriBusy ? '搜索中…' : '搜索', searchHdri, 'muted'))
    hdriBox.append(hdriBar)
    if (libState.phHdriItems.length) {
      const hGrid = el('div', '', 'lib-grid')
      for (const item of libState.phHdriItems) {
        const c = el('div', '', 'lib-card')
        const img = el('img'); img.src = item.thumb; img.alt = item.name; img.loading = 'lazy'
        c.append(img, el('strong', item.name), button('下载 2K 并设为环境光', async () => {
          notify(`正在从 Poly Haven 下载 2K HDRI「${item.name}」…`, true)
          try {
            const res = await fetch('/api/library/polyhaven/apply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'hdris', assetId: item.id, resolution: '2k' })
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || '下载 HDRI 失败。')
            project.version = 2
            if (!project.render) project.render = {}
            project.render.hdri = data.file
            project.render.hdriStrength = Number(project.render.hdriStrength || 1.0)
            await persistProject({ ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) })
            notify(`已绑定免费 CC0 HDRI「${item.name}」，点下方重建 Blender 场景即可应用真实环境反射！`)
            render()
          } catch (err) {
            notify(err.message || '应用 HDRI 失败。', true)
          }
        }, 'primary'))
        hGrid.append(c)
      }
      hdriBox.append(hGrid)
    }

    panel.append(
      el('h3', '底图构图与楼梯/电梯微调'),
      compBox,
      el('h3', 'Poly Haven 免费 CC0 HDRI 环境光库'),
      hdriBox,
      el('h3', '建模与 MCP 联动'),
      buildBtn, openBtn, exportBtn, copyMcp,
      el('p', '提示：先调好上方底图构图或绑定 Poly Haven 2K HDRI，再点重建场景与渲染，金属与大理石反射真实感会大幅提升。')
    )
  }

  function finishPanel() {
    const { rooms } = project
    const target = scopePicker(rooms, scope, next => {
      scope = next
      accentWallIdx = ''
      if (next) openRoom(next)
      else render()
    })

    // 一键风格换肤（全屋/当前房间同步切换意式轻奢/极简暖白/侘寂原木/现代法式色板）
    const themeRow = el('div', '', 'preset-grid')
    const selected = scope ? rooms.filter(r => r.id === scope) : rooms
    const scopeLabel = scope ? (getRoom(scope)?.name || '当前房间') : '全屋'
    for (const th of styleThemes) {
      themeRow.append(button('风格：' + th.label, () => {
        project.version = 2
        for (const r of selected) r.stylePreset=th.id
        lighting = project.lighting = 'day'
        kelvin = project.kelvin = th.kelvin
        for (const spec of styleMaterials(th)) {
          const existing = project.materials.find(x => x.id === spec.id)
          if (existing) Object.assign(existing,spec)
          else project.materials.push(spec)
          scene?.registerMaterial(spec)
          for (const r of selected) plans[scheme][r.id][spec.surface] = spec.id
        }
        notify(`已应用「${scopeLabel} · ${th.label}」材质、软装与灯光。`)
        rebuildSceneNow()
      }))
    }

    const ceilingRow = el('div', '', 'preset-grid')
    const indoor = selected.filter(r => !['courtyard', 'terrace'].includes(r.kind))
    for (const [type, label] of [['floating', '悬浮边吊 · 见光不见灯'], ['flat', '平顶']]) {
      const b = button(label, () => {
        project.version = 2
        for (const r of indoor) {
          if (type === 'floating') r.ceiling = { ...ceilingDefaults, ...r.ceiling }
          else delete r.ceiling
        }
        notify(`已将「${scopeLabel}」改为${label}。`)
        rebuildSceneNow()
      })
      pressed(b, indoor.length > 0 && indoor.every(r => (r.ceiling ? 'floating' : 'flat') === type))
      ceilingRow.append(b)
    }

    const tabs = surfaceTabs(surface, use => {
      surface = use
      if (use !== 'wall') accentWallIdx = ''
      render()
    })

    // 单面墙独立背景墙选择（仅选中单个房间且在墙面页签时显示）
    const activeRoomObj = scope ? getRoom(scope) : null
    let wallSelWrap = null
    if (activeRoomObj && surface === 'wall') {
      wallSelWrap = el('section', '', 'detail edit-form')
      const wSel = el('select')
      wSel.add(new Option('整间全部墙面同步', ''))
      const wList = roomWalls(activeRoomObj)
      for (const w of wList) {
        const [nx, nz] = w.inward
        const dir = nz > 0.5 ? '北墙' : nz < -0.5 ? '南墙' : nx > 0.5 ? '西墙' : '东墙'
        const curWf = activeRoomObj.wallFinishes?.[String(w.index)]
        wSel.add(new Option(`仅第 ${w.index + 1} 面墙（${dir} · ${w.length.toFixed(2)}m）${curWf ? ' [已独立设材]' : ''}`, String(w.index)))
      }
      wSel.value = accentWallIdx
      wSel.onchange = () => { accentWallIdx = wSel.value; render() }
      wallSelWrap.append(el('small', '单面背景墙独立换材（支持刷洞石/奢石或胡桃木护墙板）：'), wSel)
      if (activeRoomObj.wallFinishes && Object.keys(activeRoomObj.wallFinishes).length) {
        wallSelWrap.append(button('恢复本房间全部墙面统一配色', () => {
          delete activeRoomObj.wallFinishes
          accentWallIdx = ''
          notify(`已清除「${activeRoomObj.name}」的单面墙独立材质。`)
          rebuildSceneNow()
        }, 'mini'))
      }
    }

    const samples = el('div', '', 'samples')
    const singleWall = activeRoomObj && surface === 'wall' && accentWallIdx !== ''
    const allowed = singleWall ? ['wall', 'wood'] : [surface]
    for (const m of project.materials.filter(m => allowed.includes(m.surface))) {
      const chosen = singleWall
        ? activeRoomObj.wallFinishes?.[accentWallIdx] === m.id
        : selected.every(r => plans[scheme][r.id][surface] === m.id)
      samples.append(materialCard(m, chosen, () => {
        if (singleWall) {
          project.version = 2
          activeRoomObj.wallFinishes = { ...activeRoomObj.wallFinishes, [accentWallIdx]: m.id }
          notify(`已将「${activeRoomObj.name}」第 ${Number(accentWallIdx) + 1} 面背景墙设为「${m.name}」！`)
          return rebuildSceneNow()
        }
        applyFinish(selected, () => m.id)
        notify(`已将「${scopeLabel}」的${SURFACE_NAMES[surface]}切换为 ${m.name}（${m.color.toUpperCase()}）`)
        render()
      }))
    }

    // 实时自由调色 & 新增自定义材质（支持本地贴图上传）
    const activeMatId = (accentWallIdx !== '' && surface === 'wall' && activeRoomObj?.wallFinishes?.[accentWallIdx]) ||
      (selected[0] ? plans[scheme][selected[0].id][surface] : '')
    const activeMat = project.materials.find(m => m.id === activeMatId)
    const optics = el('section', '', 'detail edit-form')
    if (activeMat) {
      optics.append(el('strong','材质参数 · '+activeMat.name), el('small','同步应用于本方案所有使用该材质的表面'))
      for (const [key,label,min,max,step,initial] of [
        ['tileMeters','纹理重复周期（米）',.05,20,.05,2],
        ['grainAngle','纹理方向（度）',-360,360,1,0],
        ['roughness','粗糙度',0,1,.01,({wall:.86,floor:.62,wood:.53})[activeMat.surface]]
      ]) {
        const input = el('input')
        Object.assign(input,{type:'number',min,max,step,value:activeMat[key] ?? initial})
        input.setAttribute('aria-label',label)
        input.onchange = () => {
          if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) return input.reportValidity()
          activeMat[key] = input.valueAsNumber
          const cam = room && scene?.captureCamera()
          rebuildSceneNow()
          if (cam) scene?.jumpToCamera(cam)
        }
        optics.append(el('small',label),input)
      }
    }
    const customBox = el('section', '', 'detail edit-form')
    if (activeMat) {
      const liveRow = el('div', '', 'color-row')
      const livePick = el('input')
      livePick.type = 'color'
      livePick.value = activeMat.color
      const liveCode = el('small', activeMat.name + ' · ' + activeMat.color.toUpperCase())
      livePick.oninput = () => {
        activeMat.color = livePick.value.toLowerCase()
        liveCode.textContent = activeMat.name + ' · ' + activeMat.color.toUpperCase()
        scene?.registerMaterial(activeMat)
      }
      livePick.onchange = () => {
        notify(`已实时调整「${activeMat.name}」颜色为 ${activeMat.color.toUpperCase()}，点下方保存即可写入项目与 Blender。`)
        render()
      }
      liveRow.append(livePick, liveCode)
      customBox.append(el('small', '实时微调当前选中材质颜色（拖动取色即时生效）：'), liveRow)
    }

    const newName = el('input')
    newName.placeholder = '新材质名称，如：威尼斯暖灰墙 / 墨绿护墙'
    const newRow = el('div', '', 'color-row')
    const newColor = el('input')
    newColor.type = 'color'
    newColor.value = surface === 'wall' ? '#c8bdb0' : surface === 'floor' ? '#d8cfc0' : '#5b4332'
    const newPat = el('select')
    for (const [pk, pl] of patternOptions) newPat.add(new Option(pl, pk))
    newPat.value = surface === 'wall' ? 'plain' : surface === 'floor' ? 'travertine' : 'walnut'
    newRow.append(newColor, newPat)

    let uploadedTex = ''
    const texInput = el('input')
    texInput.type = 'file'
    texInput.accept = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp'
    texInput.hidden = true
    const texBtn = button('上传本地材质贴图（可选 PNG/JPG）', () => texInput.click(), 'muted full')
    texInput.onchange = async () => {
      const f = texInput.files?.[0]
      if (!f) return
      try {
        const safeName = 'tex_' + Date.now().toString(36) + (f.name.match(/\.(?:png|jpe?g|webp)$/i)?.[0]?.toLowerCase() || '.jpg')
        const res = await fetch('/api/assets', {
          method: 'POST',
          headers: { 'x-asset-name': safeName },
          body: await f.arrayBuffer()
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '上传贴图失败。')
        uploadedTex = data.file
        texBtn.textContent = '已载入贴图：' + data.file
        notify('材质贴图已上传，点击「新增并立即应用」即可上墙。')
      } catch (err) {
        notify(err.message || '上传贴图失败。')
      }
      texInput.value = ''
    }

    const addMatBtn = button('新增该' + SURFACE_NAMES[surface] + '材质并立即应用', () => {
      const id = 'mat_' + surface + '_' + Date.now().toString(36)
      const name = newName.value.trim() || (`自定义${SURFACE_NAMES[surface]} ${newColor.value.toUpperCase()}`)
      const item = {
        id,
        name: name.slice(0, 80),
        surface,
        color: newColor.value.toLowerCase(),
        pattern: newPat.value
      }
      if (uploadedTex) item.texture = uploadedTex
      project.version = 2
      project.materials.push(item)
      scene?.registerMaterial(item)
      for (const r of selected) plans[scheme][r.id][surface] = id
      notify(`已新增并应用「${item.name}」到${scopeLabel}！`)
      render()
    }, 'muted full')
    customBox.append(el('small', '新增自定义颜色或贴图：'), newName, newRow, texInput, texBtn, addMatBtn)

    // Poly Haven CC0 免费 PBR 材质库（自动下载 Diffuse + Roughness + Normal 三通道贴图）
    const phMatBox = el('section', '', 'detail edit-form')
    const phBar = el('div', '', 'lib-bar')
    const phIn = el('input')
    phIn.placeholder = '搜 CC0 PBR：大理石 / 胡桃木 / 洞石 / 橡木 / 微水泥'
    phIn.value = libState.phTexQuery
    phIn.oninput = () => { libState.phTexQuery = phIn.value }
    const searchPhTex = async () => {
      libState.phTexBusy = true; render()
      try {
        const res = await fetch('/api/library/polyhaven?type=textures&limit=12&q=' + encodeURIComponent(libState.phTexQuery))
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '查询 Poly Haven 材质失败。')
        libState.phTexItems = data.items || []
      } catch (err) {
        notify(err.message || '查询 Poly Haven 失败。')
      } finally {
        libState.phTexBusy = false; render()
      }
    }
    phBar.append(phIn, button(libState.phTexBusy ? '搜索中…' : '搜索', searchPhTex, 'muted'))
    phMatBox.append(el('small', 'Poly Haven 免费 CC0 PBR 材质库（自动下三通道贴图，网页与 Blender 同步）：'), phBar)
    if (libState.phTexItems.length) {
      const mGrid = el('div', '', 'lib-grid')
      for (const item of libState.phTexItems) {
        const c = el('div', '', 'lib-card')
        const img = el('img'); img.src = item.thumb; img.alt = item.name; img.loading = 'lazy'
        c.append(img, el('strong', item.name), button('下载 PBR 并应用到' + SURFACE_NAMES[surface], async () => {
          notify(`正在下载 Poly Haven 三通道 PBR 贴图「${item.name}」…`, true)
          try {
            const res = await fetch('/api/library/polyhaven/apply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'textures', assetId: item.id, surface, name: item.name })
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || '下载 PBR 材质失败。')
            const mat = data.material
            project.version = 2
            const idx = project.materials.findIndex(x => x.id === mat.id)
            if (idx >= 0) project.materials[idx] = mat
            else project.materials.push(mat)
            scene?.registerMaterial(mat)
            for (const r of selected) plans[scheme][r.id][surface] = mat.id
            notify(`已加载 Poly Haven PBR 材质「${mat.name}」并应用到${scopeLabel}（含 Roughness/Normal 供 Blender 使用）！`)
            render()
          } catch (err) {
            notify(err.message || '应用 Poly Haven 材质失败。', true)
          }
        }, 'primary'))
        mGrid.append(c)
      }
      phMatBox.append(mGrid)
    }

    const withScheme = () => ({ ...project, rooms: rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] })) })
    const exportBtn = button('导出方案 ' + scheme + ' JSON', () => {
      saveText('project.json', JSON.stringify(withScheme(), null, 2), 'application/json')
    }, 'muted full')
    const saveLocal = button('保存方案 ' + scheme + ' 到本地项目', async () => {
      const next = withScheme()
      const ok = await persistProject(next)
      if (ok) {
        for (const r of rooms) r.finishes = structuredClone(plans[scheme][r.id])
      }
    }, 'primary')
    panel.append(button(ao?'环境光遮蔽 SSAO · 开':'环境光遮蔽 SSAO · 关',()=>{ao=!ao;render()},'full'))
    panel.append(target, themeRow, el('small', '吊顶'), ceilingRow, el('small','套用 PBR 表面、程序化家具与全局色温。保留独立墙材和外部模型。'), tabs, ...(wallSelWrap ? [wallSelWrap] : []), samples, optics, phMatBox, customBox,
      button(`恢复所选范围的${SURFACE_NAMES[surface]}`, () => {
        applyFinish(selected, r => base[r.id][surface])
        render()
      }, 'muted'),
      saveLocal, exportBtn, el('p', '提示：选好「应用范围」（全屋或单个房间）后点色卡或调色器即可实时预览，保存后同步给 Blender 建模渲染。'))
  }

  // ---- 楼梯与电梯：和家具一样可放置、拖动、旋转、换款式。楼板洞口自动跟随。 ----
  function changeStair(change, message) {
    try {
      const next = withStair(project, change)
      project.version = 2
      project.render = next.render
      for (const r of next.rooms) {
        const target = getRoom(r.id)
        if (r.voids) target.voids = r.voids
        else delete target.voids
      }
      notify(message || '已更新楼梯与电梯，点「保存项目」后永久生效。')
      rebuildSceneNow()
    } catch (err) {
      notify(err.message, true)
      render()
    }
  }
  function moveStair(dx, dz) {
    const { x, z } = project.render.layout.stairWell
    changeStair({ well: { x: x + dx, z: z + dz } }, '已移动楼梯与电梯，各层楼板洞口同步调整。')
  }
  let stairFocus = false
  function selectStair() {
    stairFocus = true
    if (tool !== 'furniture') toggleTool('furniture')
    else render()
  }
  function stairPanel() {
    const box = el('section', '', 'detail edit-form stair-panel')
    const layout = project.render?.layout || {}
    const core = stairCore(project)
    if (!core) {
      box.append(el('small', '从最低层贯通到最高层的楼梯与电梯。放好后可在平面或 3D 中直接拖动，楼板自动开洞。'),
        button('放置贯通楼梯与电梯', () => {
          const well = suggestStair(project)
          if (!well) return notify('没有找到各层都能容纳的位置，请先调整户型。')
          stairFocus = true
          changeStair({ well }, '已放置楼梯与电梯，可拖动到合适的位置。')
        }, 'primary'))
      return box
    }
    const well = layout.stairWell
    box.append(el('small', '在平面或 3D 画面中按住楼梯即可拖动。压到墙时会自动吸附到旁边可用的位置。'))
    for (const [key, [title, options, initial]] of Object.entries(stairOptions)) {
      const grid = el('div', '', 'preset-grid')
      for (const [value, label] of options) {
        const card = button(label, () => changeStair({ [key]: value }, `已换为「${label}」。`))
        pressed(card, (layout[key] || initial) === value)
        grid.append(card)
      }
      box.append(el('small', title), grid)
    }
    const names = { east: '东', south: '南', west: '西', north: '北' }, order = ['east', 'south', 'west', 'north']
    const acts = el('div', '', 'preset-grid')
    acts.append(
      button('旋转 90°（现朝' + names[core.facing] + '）', () => changeStair({ well: {
        x: well.x + (well.width - well.depth) / 2, z: well.z + (well.depth - well.width) / 2, width: well.depth, depth: well.width,
        facing: order[(order.indexOf(core.facing) + 1) % 4]
      } })),
      button('换侧上楼（现' + names[core.upSide] + '侧）', () => changeStair({ upSide: ({ north: 'south', south: 'north', east: 'west', west: 'east' })[core.upSide] })),
      button(layout.ledTreads === false ? '开启踏步灯带' : '关闭踏步灯带', () => changeStair({ ledTreads: layout.ledTreads === false })),
      button('删除楼梯与电梯', () => {
        if (!confirm('删除贯通楼梯与电梯，并补回各层楼板？')) return
        removeStair(project)
        notify('已删除，可按 Ctrl/Cmd+Z 撤销。')
        rebuildSceneNow()
      })
    )
    box.append(el('small', '朝向与操作'), acts, el('small', '位置与尺寸（米）'))
    const row = el('div', '', 'stair-fields')
    for (const [key, label] of [['x', '距左 X'], ['z', '距上 Z'], ['width', '东西宽'], ['depth', '南北深']]) {
      const input = el('input')
      Object.assign(input, { type: 'number', step: '0.05', value: well[key], title: label })
      input.setAttribute('aria-label', '楼梯' + label)
      input.onchange = () => Number.isFinite(input.valueAsNumber) ? changeStair({ well: { [key]: input.valueAsNumber } }) : render()
      const cell = el('label')
      cell.append(el('small', label), input)
      row.append(cell)
    }
    const first = core.flights[0]
    box.append(row, el('small', core.flights.map(f => `${formatLevel(f.from)}→${formatLevel(f.to)} ${f.risers} 级，每级 ${Math.round(f.riser * 1000)} mm`).join('；')),
      el('small', first ? '级高按层高均分，扇形踏步的有效宽度和净高需由专业人员复核。' : ''))
    return box
  }

  // 新家具：local 为房间局部坐标 [x, z]，缺省时在房间中部错位摆放。
  function placeItem(preset, targetRoom, local = null, assetFile = '') {
    project.version = 2
    if (!project.items) project.items = []
    const b = roomBounds(targetRoom)
    const count = project.items.filter(it => it.room === targetRoom.id).length
    const jitterX = ((count % 3) - 1) * Math.min(0.6, b.width * 0.16)
    const jitterZ = (Math.floor(count / 3) % 3 - 1) * Math.min(0.6, b.depth * 0.16)
    const item = {
      id: 'item_' + (preset.key || 'glb') + '_' + Date.now().toString(36).slice(-5),
      name: preset.name,
      room: targetRoom.id,
      position: [
        Number(Math.max(0.3, Math.min(b.width - 0.3, b.width * 0.5 + jitterX)).toFixed(2)),
        0,
        Number(Math.max(0.3, Math.min(b.depth - 0.3, b.depth * 0.5 + jitterZ)).toFixed(2))
      ],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      size: preset.size || [1.0, 0.9, 1.0],
      source: assetFile ? 'local' : 'procedural'
    }
    if (assetFile) item.asset = assetFile
    if (preset.item) Object.assign(item, preset.item)
    if (preset.mount) item.position[1] = Number(Math.max(0, preset.mount.floor ?? targetRoom.height - preset.mount.ceiling).toFixed(3))
    if(preset.key?.startsWith('device_')) item.interaction={type:preset.key.slice(7)}
    if(preset.key==='device_ac') item.position[1]=Math.max(0,targetRoom.height-item.size[1]-.12)
    if (local) {
      const [hx, hz] = halfExtent(item)
      item.position[0] = Number(Math.max(hx, Math.min(b.width - hx, local[0])).toFixed(3))
      item.position[2] = Number(Math.max(hz, Math.min(b.depth - hz, local[1])).toFixed(3))
      if (!fits(targetRoom, item)) return notify(`「${targetRoom.name}」这个位置放不下「${item.name}」，请换个落点。`)
    }
    project.items.push(item)
    if (local) {
      planItemId = item.id
      furnitureRoomId = targetRoom.id
    } else if (room !== targetRoom.id) room = targetRoom.id
    notify(local
      ? `已在「${targetRoom.name}」落点添加「${item.name}」，可继续拖动、旋转或输入离墙距离。`
      : `已在「${targetRoom.name}」添加「${item.name}」，可拖动滑块调位置/旋转并保存。`)
    rebuildSceneNow()
  }

  function rotatePlanItem(id, ry) {
    const it = (project.items || []).find(x => x.id === id)
    if (!it) return
    const before = it.rotation
    const turn = ((ry % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    it.rotation = [0, Number((turn > Math.PI ? turn - 2 * Math.PI : turn).toFixed(4)), 0]
    if (!fits(getRoom(it.room), it)) {
      it.rotation = before
      notify(`「${it.name}」旋转后会超出房间，已保持原角度。可先拖离墙面再旋转。`)
      return render()
    }
    planItemId = id
    scene?.updateItemTransform(it)
    render()
  }

  function planItemAction(action, id) {
    const it = (project.items || []).find(x => x.id === id)
    if (!it || action === 'done') { planItemId = null; return render() }
    const host = getRoom(it.room)
    if (action === 'delete') {
      project.items = project.items.filter(x => x !== it)
      planItemId = null
      notify('已删除「' + it.name + '」（Ctrl/⌘+Z 可撤销）。')
      return rebuildSceneNow()
    }
    if (action === 'rotate' || action === 'rotate-ccw') {
      // 平面上顺时针对应绕 Y 轴负方向。
      return rotatePlanItem(id, (it.rotation?.[1] || 0) + (action === 'rotate' ? -1 : 1) * Math.PI / 2)
    }
    if (action === 'duplicate') {
      const [hx, hz] = halfExtent(it)
      const copy = JSON.parse(JSON.stringify(it))
      copy.id = 'item_copy_' + Date.now().toString(36).slice(-5)
      const spot = [[2 * hx + .1, 0], [-(2 * hx + .1), 0], [0, 2 * hz + .1], [0, -(2 * hz + .1)]]
        .map(([dx, dz]) => [Number((it.position[0] + dx).toFixed(3)), Number((it.position[2] + dz).toFixed(3))])
        .find(([x, z]) => fits(host, { ...copy, position: [x, copy.position[1], z] }))
      if (!spot) return notify(`「${it.name}」旁边没有空位，无法复制。`)
      copy.position = [spot[0], copy.position[1], spot[1]]
      project.items.push(copy)
      planItemId = copy.id
      notify('已复制「' + it.name + '」，放在原件旁边。')
      return rebuildSceneNow()
    }
    if (action === 'resize') {
      const size = it.size || [1, .8, 1], sc = it.scale || [1, 1, 1]
      const cur = `${Math.round(size[0] * sc[0] * 1000)}×${Math.round(size[2] * sc[2] * 1000)}`
      const v = prompt(`「${it.name}」宽×深（毫米）`, cur)
      if (v == null) return
      const m = v.match(/(\d+(?:\.\d+)?)\s*[x×*,，\s]\s*(\d+(?:\.\d+)?)/i)
      if (!m) return notify('请按“宽×深”格式输入，例如 1800×900。')
      const [w, d] = [Number(m[1]) / 1000, Number(m[2]) / 1000]
      if (w < .1 || d < .1 || w > 10 || d > 10) return notify('宽和深须在 100–10000 毫米之间。')
      const before = it.scale
      it.scale = [Number((w / size[0]).toFixed(3)), sc[1], Number((d / size[2]).toFixed(3))]
      if (!fits(host, it)) {
        it.scale = before
        return notify('改成这个尺寸会超出房间，已保持原尺寸。')
      }
      notify(`已把「${it.name}」改为 ${Math.round(w * 1000)}×${Math.round(d * 1000)} 毫米。`)
      return rebuildSceneNow()
    }
  }

  function furniturePanel() {
    if (!project.items) {
      project.items = []
      // An empty list is not an edit. Keep the page clean so external updates can still load by themselves.
      if (!historyStack.dirty) historyStack.lastJson = captureSnapshot()
    }
    if (!getRoom(furnitureRoomId)) furnitureRoomId = room || project.rooms[0]?.id || ''
    const targetRoom = getRoom(furnitureRoomId)

    panel.append(button('暖通与排水标高',()=>servicesDialog(project,commitStudio,downloadText),'primary full'))
    const viewTabs = el('div', '', 'tabs categories')
    const b3d = button('3D 实景摆放', () => { mode = 'real'; render() })
    const b2d = button('2D 平面拖放', () => {
      mode = 'plan'
      if (targetRoom) level = roomLevel(targetRoom)
      else if (level == null) level = distinctLevels().includes(1) ? 1 : (distinctLevels()[0] ?? 1)
      render()
    })
    pressed(b3d, mode !== 'plan')
    pressed(b2d, mode === 'plan')
    viewTabs.append(b3d, b2d)

    const roomSel = el('select')
    roomSel.setAttribute('aria-label', '摆放目标房间')
    for (const r of project.rooms) {
      roomSel.add(new Option(`[${formatLevel(roomLevel(r))}] ${r.name}`, r.id))
    }
    roomSel.value = furnitureRoomId
    roomSel.onchange = () => {
      furnitureRoomId = roomSel.value
      const tr = getRoom(furnitureRoomId)
      if (mode === 'plan' && tr) level = roomLevel(tr)
      openRoom(furnitureRoomId)
    }

    const focusBtn = button(room === furnitureRoomId ? '返回全屋俯瞰视角' : '进入该房间内部查看', () => {
      if (mode === 'plan') mode = 'real'
      openRoom(room === furnitureRoomId ? null : furnitureRoomId)
    }, 'muted full')

    panel.append(el('h3', '摆放视图与目标空间'), viewTabs, roomSel, focusBtn)
    if (!targetRoom) return

    // 默认程序化家具一键转独立可编辑件（支持单独拖动、缩放、旋转、删除，同步 3D/2D/Blender）
    if (targetRoom.kind !== 'empty') {
      const convBox = el('section', '', 'detail edit-form')
      if (!targetRoom.customFurnished) {
        convBox.append(
          el('small', '当前房间使用默认整体软装；一键拆解后，床/沙发/餐桌/茶几/电视柜/岛台等每一件都可在 3D 或 2D 平面上单独拖移、缩放、旋转或删除：'),
          button('将当前房间默认家具转为独立可编辑件', () => {
            project.version = 2
            const existingIds = new Set(project.items.map(it => it.id))
            const parts = decomposeDefaultFurniture(targetRoom, existingIds)
            if (!parts.length) return notify('当前房间暂无可拆解的默认家具。')
            project.items.push(...parts)
            targetRoom.customFurnished = true
            notify(`已将「${targetRoom.name}」默认家具转为 ${parts.length} 件独立可编辑家具，支持 3D/2D 直接拖动与调大小！`)
            rebuildSceneNow()
          }, 'primary')
        )
      } else {
        convBox.append(
          el('small', '当前房间已切换为「独立家具接管」模式（默认整体软装已隐藏，所有家具均可在下方或画面中逐件调整）。'),
          button('恢复该房间默认自动软装', () => {
            delete targetRoom.customFurnished
            notify(`已恢复「${targetRoom.name}」的默认自动软装（已添加的独立家具保留在下方，可按需删减）。`)
            rebuildSceneNow()
          }, 'muted full')
        )
      }
      panel.append(convBox)
    }

    // 弧形楼梯与居中观光电梯造型定制（实时同步 3D 视口与 Blender 渲染）
    const isStairRoom = targetRoom.kind === 'open_hall' || targetRoom.kind === 'stair' || /梯|stair/i.test(targetRoom.name || '')
    const stairFold = el('details', '', 'fold')
    if (isStairRoom) stairFold.open = true
    stairFold.append(el('summary', '旧版单层示意楼梯造型'))
    const stairBox = el('div', '', 'edit-form')
    const ensureLayout = () => {
      project.version = 2
      if (!project.render) project.render = {}
      if (!project.render.layout) project.render.layout = {}
      return project.render.layout
    }
    const curLay = project.render?.layout || {}
    const makeSel = (labelText, key, options, defVal) => {
      const wrap = el('div')
      wrap.append(el('small', labelText))
      const sel = el('select')
      for (const [val, txt] of options) sel.add(new Option(txt, val))
      sel.value = curLay[key] || defVal
      sel.onchange = () => {
        ensureLayout()[key] = sel.value
        notify('已实时更新全屋楼梯与电梯造型（点「保存项目」可永久保存，Blender 出图同步生效）。')
        rebuildSceneNow()
      }
      wrap.append(sel)
      return wrap
    }
    stairBox.append(
      el('small', '支持随时切换平滑弧底旋转楼梯、悬浮踏步梯、折跑梯，以及居中嵌套的弧形观光电梯款式，跨楼层同步生效：'),
      makeSel('楼梯结构样式', 'stairStyle', [
        ['curved_smooth', '平滑弧底旋转楼梯（无 T 形锯齿）'],
        ['curved_glass', '弧形玻璃扶手全木踏步梯'],
        ['floating_cantilever', '极简悬浮悬挑踏步梯'],
        ['straight_l', '现代平滑底 L 型折跑梯']
      ], 'curved_smooth'),
      makeSel('居中观光电梯款式', 'elevatorStyle', [
        ['bronze-cylinder', '拉丝古铜弧形观光电梯（居中嵌套）'],
        ['bronze-panel', '古铜实板圆筒电梯'],
        ['black-cylinder', '极窄黑框弧形观光电梯'],
        ['square-glass', '方形全景玻璃电梯'],
        ['none', '不放电梯（纯旋转楼梯中庭）']
      ], 'bronze-cylinder'),
      makeSel('楼梯外侧护栏样式', 'railStyle', [
        ['glass_bronze', '超白弧形玻璃 + 古铜扶手'],
        ['solid_plaster', '雕塑微水泥实体弧形护板'],
        ['minimal_metal', '极简细金属栏杆']
      ], 'glass_bronze'),
      makeSel('弧形楼梯盘旋方向', 'stairDirection', [
        ['north-up', '顺时针盘旋上楼'],
        ['south-up', '逆时针盘旋上楼']
      ], 'north-up')
    )
    const ledLabel = el('label', '', 'render-check')
    const ledCb = el('input')
    ledCb.type = 'checkbox'
    ledCb.checked = curLay.ledTreads !== false
    ledCb.onchange = () => {
      ensureLayout().ledTreads = ledCb.checked
      notify(ledCb.checked ? '已开启踏步底 3000K 暖光灯带。' : '已关闭踏步底灯带。')
      rebuildSceneNow()
    }
    ledLabel.append(ledCb, el('span', '踏步底部 3000K 暗藏暖光灯带'))
    stairBox.append(ledLabel)
    stairFold.append(stairBox)
    if (distinctLevels().length > 1) {
      const fold = el('details', '', 'fold')
      fold.open = stairFocus || isStairRoom
      fold.ontoggle = () => { if (!fold.open) stairFocus = false }
      fold.append(el('summary', '楼梯与电梯'), stairPanel())
      panel.append(fold)
      if (stairFocus) requestAnimationFrame(() => fold.scrollIntoView({ block: 'start' }))
    }
    // 未放置贯通楼梯时，大厅仍使用单层示意楼梯
    if (!project.render?.layout?.stairWell && targetRoom.kind === 'open_hall') panel.append(stairFold)

    // AI 需求规划软装布局（自然语言输入 -> AI/规则生成不挡门窗、防重叠的独立家具并支持 3D/2D 微调）
    const aiFurnBox = el('section', '', 'detail edit-form')
    const fTa = el('textarea')
    fTa.rows = 3
    fTa.placeholder = '输入软装需求，如：主卧床靠东墙摆，增加书桌、意式休闲单人椅、球形落地灯和橄榄绿植；或客厅要8人餐桌+大沙发+去电视化'
    fTa.value = aiPlanState.furnBrief
    fTa.oninput = () => { aiPlanState.furnBrief = fTa.value }
    const fChips = el('div', '', 'preset-grid')
    for (const [label, text] of [
      ['主卧套房(床+书桌+休闲椅)', '主卧套房布局，保留大床和床头柜，增加意式胡桃木书桌、休闲单人椅、球形落地灯和橄榄绿植'],
      ['床靠东墙+极简布局', '把双人床改为靠东墙摆放，配双侧床头柜、高定衣柜和球形落地灯'],
      ['客厅8人餐桌+大沙发', '升级8人奢石大餐桌、大尺寸模块化沙发、双拼圆茶几、落地灯和橄榄景树'],
      ['书房双人办公+整墙书柜', '双人办公大书桌、整墙胡桃木书柜、午休休闲单人沙发和落地灯']
    ]) {
      fChips.append(button('+ ' + label, () => {
        aiPlanState.furnBrief = aiPlanState.furnBrief ? (aiPlanState.furnBrief + '；' + text) : text
        render()
      }))
    }
    const runAiFurn = button(aiPlanState.furnBusy ? 'AI 正在规划当前房间软装…' : 'AI 需求规划当前房间家具布局', async () => {
      if (aiPlanState.furnBusy) return
      aiPlanState.furnBusy = true
      notify(`正在为「${targetRoom.name}」进行 AI 软装动线与家具布局规划…`, true)
      render()
      try {
        const res = await fetch('/api/furniture/plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomId: targetRoom.id, brief: aiPlanState.furnBrief, project })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'AI 软装规划失败。')
        project.version = 2
        if (getRoom(targetRoom.id) !== targetRoom) return notify('方案已切换，请重新规划。')
        if (!confirm(['新布局共 '+data.count+' 件，替换本房间家具？',...(data.notes||[])].join('\n'))) return
        targetRoom.customFurnished = true
        project.items = [...(project.items || []).filter(it => it.room !== targetRoom.id), ...(data.items || [])]
        aiPlanState.furnNotes = data.notes || []
        aiPlanState.furnSource = data.source === 'gemini' ? `Gemini AI (${data.model})` : data.source === 'openai' ? `OpenAI (${data.model})` : '本地智能软装引擎'
        notify(`已通过 ${aiPlanState.furnSource} 为「${targetRoom.name}」规划 ${data.count} 件独立家具，可直接在 3D/2D 拖移微调！`)
        rebuildSceneNow()
      } catch (err) {
        notify(err.message || 'AI 家具规划失败。', true)
      } finally {
        aiPlanState.furnBusy = false
        render()
      }
    }, 'primary')
    runAiFurn.disabled = aiPlanState.furnBusy
    aiFurnBox.append(el('small', '快速填入常见需求（可多选组合）或自由输入：'), fChips, fTa, runAiFurn)
    if (aiPlanState.furnNotes.length) {
      const nBox = el('div', '', 'cal-ok')
      nBox.append(el('strong', `✓ 规划引擎：${aiPlanState.furnSource}`))
      for (const n of aiPlanState.furnNotes) nBox.append(el('p', '• ' + n))
      aiFurnBox.append(nBox)
    }
    panel.append(el('h3', 'AI 需求规划软装布局'), aiFurnBox)

    const b = roomBounds(targetRoom)
    const addItemToRoom = (preset, assetFile = '') => placeItem(preset, targetRoom, null, assetFile)

    panel.append(button('优化独立家具位置 · 保持尺寸', () => {
      const items = project.items.filter(i=>i.room===targetRoom.id)
      if (!items.length || !targetRoom.customFurnished) return notify('请先把默认家具转为独立件。')
      const host = resolveWalls(project).rooms.find(r=>r.id===targetRoom.id)
      const result = optimizePlacement(host,items,clearance)
      if (result.items.length !== items.length) return notify('无法完整放下，保留原布局。请减少家具或调整预留距离。')
      if (!result.notes.length) return notify('未发现需要移动的家具。')
      if (!confirm(result.notes.join('\n')+'\n应用新位置？')) return
      project.items = project.items.map(it=>result.items.find(x=>x.id===it.id)||it)
      rebuildSceneNow()
    },'muted full'))
    panel.append(el('h3', '一键添加意式轻奢家具'))
    const pGrid = el('div', '', 'preset-grid')
    const appliances=el('div','','preset-grid')
    for(const p of furniturePresets) {
      const grid=p.key.startsWith('device_')?appliances:pGrid
      const add=button('+ '+p.name,()=>addItemToRoom(p))
      // 平面图模式下可直接把按钮拖到房间里的具体位置。
      add.draggable=true
      add.title='点击添加到当前房间，或拖到左侧平面图上的落点'
      add.addEventListener('dragstart',e=>{e.dataTransfer.setData('application/x-rc-preset',p.key);e.dataTransfer.effectAllowed='copy'})
      grid.append(add)
    }
    if(mode==='plan') panel.append(el('small','提示：可把下方按钮直接拖到左侧平面图上的落点。'))
    panel.append(pGrid,el('h3','交互家电与卫浴'),appliances)

    const glbInput = el('input')
    glbInput.type = 'file'
    glbInput.accept = '.glb,.gltf'
    glbInput.hidden = true
    glbInput.onchange = async () => {
      const f = glbInput.files?.[0]
      if (!f) return
      try {
        const ext = f.name.match(/\.(?:glb|gltf)$/i)?.[0]?.toLowerCase() || '.glb'
        const safeName = 'model_' + Date.now().toString(36) + ext
        const res = await fetch('/api/assets', {
          method: 'POST',
          headers: { 'x-asset-name': safeName },
          body: await f.arrayBuffer()
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '上传 3D 模型失败。')
        addItemToRoom({ key: 'glb', name: f.name.replace(/\.(?:glb|gltf)$/i, '').slice(0, 40) || '自定义模型', size: [1.2, 1.0, 1.2] }, data.file)
      } catch (err) {
        notify(err.message || '上传 3D 模型失败。')
      }
      glbInput.value = ''
    }
    panel.append(glbInput, button('上传自定义 3D 家具模型 (.glb / .gltf)', () => glbInput.click(), 'muted full'))

    panel.append(libraryPanel({ notify, redraw: render, place: m => {
      addItemToRoom({ key: 'lib', name: m.name, size: m.item.size, item: m.item, mount: m.mount }, m.file)
      if (m.facing === 'unsure') notify(`已放入「${m.name}」。这个模型的朝向还没核实过，请看一眼正面对不对。`)
    } }))

    // 在线 3D 家具与灯具库（收纳在折叠面板中，保持侧边栏清爽易读）
    const libFold = el('details', '', 'fold')
    if (libState.modelItems.length || libState.modelBusy) libFold.open = true
    libFold.append(el('summary', '在线 3D 家具与灯具库（BlenderKit / Poly Haven CC0）'))
    const libBox = el('section', '', 'edit-form')
    const srcTabs = el('div', '', 'tabs categories')
    for (const [sid, slabel] of [['blenderkit', 'BlenderKit 家具/灯具'], ['polyhaven', 'Poly Haven CC0 模型']]) {
      const sb = button(slabel, () => { libState.modelSource = sid; libState.modelItems = []; render() })
      pressed(sb, libState.modelSource === sid)
      srcTabs.append(sb)
    }
    const mBar = el('div', '', 'lib-bar')
    const mIn = el('input')
    mIn.placeholder = '支持中文搜：沙发 / 吊灯 / 落地灯 / 餐桌 / 茶几 / 绿植'
    mIn.value = libState.modelQuery
    mIn.oninput = () => { libState.modelQuery = mIn.value }
    const searchOnlineModels = async () => {
      libState.modelBusy = true; render()
      try {
        const endpoint = libState.modelSource === 'blenderkit'
          ? '/api/library/blenderkit?type=model&free=true&limit=12&q=' + encodeURIComponent(libState.modelQuery)
          : '/api/library/polyhaven?type=models&limit=12&q=' + encodeURIComponent(libState.modelQuery)
        const res = await fetch(endpoint)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '查询在线 3D 模型库失败。')
        libState.modelItems = data.items || []
        if (!libState.modelItems.length) notify('未找到匹配模型，请换个关键词（如 沙发 / 吊灯 / 椅子 / 桌子）。')
      } catch (err) {
        notify(err.message || '在线查询失败。')
      } finally {
        libState.modelBusy = false; render()
      }
    }
    mBar.append(mIn, button(libState.modelBusy ? '搜索中…' : '搜索', searchOnlineModels, 'muted'))
    libBox.append(srcTabs, mBar)
    if (libState.modelItems.length) {
      const oGrid = el('div', '', 'lib-grid')
      for (const m of libState.modelItems) {
        const c = el('div', '', 'lib-card')
        if (m.thumb) {
          const img = el('img'); img.src = m.thumb; img.alt = m.name; img.loading = 'lazy'
          c.append(img)
        }
        const metaTxt = m.dimensions ? `${m.dimensions[0]}×${m.dimensions[2]}×${m.dimensions[1]}m` : 'CC0 3D 模型'
        c.append(el('strong', m.name), el('small', metaTxt), button('下载放入房间', async () => {
          notify(`正在下载「${m.name}」的 .glb 模型到本机素材库…`, true)
          try {
            const url = libState.modelSource === 'blenderkit' ? '/api/library/blenderkit/import' : '/api/library/polyhaven/apply'
            const payload = libState.modelSource === 'blenderkit'
              ? { assetId: m.id, downloadUrl: m.downloadUrl, name: m.name, dimensions: m.dimensions, license: m.license, author: m.author }
              : { type: 'models', assetId: m.id, name: m.name }
            const res = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || '下载模型失败。')
            addItemToRoom({ key: libState.modelSource, name: data.name || m.name, size: data.dimensions || [1.2, 0.9, 1.0] }, data.file)
            const added = project.items[project.items.length - 1]
            if (added) {
              added.source = data.source || libState.modelSource
              added.sourceId = data.sourceId || m.id
            }
            notify(`已导入「${data.name}」（${(data.size / 1024).toFixed(0)} KB）到当前房间，可直接拖移与缩放！`)
          } catch (err) {
            notify(err.message || '导入在线模型失败。', true)
          }
        }, 'primary'))
        oGrid.append(c)
      }
      libBox.append(oGrid)
    }
    libFold.append(libBox)
    panel.append(libFold)

    const roomItems = project.items.filter(it => it.room === targetRoom.id)
    panel.append(el('h3', `当前房间已添家具（${roomItems.length}）`))
    if (!roomItems.length) {
      panel.append(el('p', '点上方家具按钮或上传 .glb 模型即可立刻放入三维空间；放入后可在左侧 3D 画面直接鼠标按住拖动位置，或在下方滑块实时调大小与角度。'))
    } else {
      panel.append(el('p', '操作提示：在左侧 3D 视图中可直接按住家具用鼠标拖移位置，下方滑块实时微调角度与尺寸。'))
    }
    for (const item of roomItems) {
      const card = el('article', '', 'item-card')
      const head = el('header')
      head.append(el('strong', item.name + (item.asset ? ' (GLB)' : '')), button('删除', () => {
        project.items = project.items.filter(x => x.id !== item.id)
        notify('已移除「' + item.name + '」。')
        rebuildSceneNow()
      }, 'mini'))
      const syncItemCanvas = () => {
        scene?.updateItemTransform(item)
        if (mode === 'plan') drawPlanForCurrentState()
      }
      const nums = el('div', '', 'item-nums')
      const mkNum = (label, val, step, min, max, onChg) => {
        const wrap = el('label', label)
        const inp = el('input')
        inp.type = 'number'
        inp.step = String(step)
        inp.min = String(min)
        inp.max = String(max)
        inp.value = String(val)
        inp.oninput = () => {
          const n = Number(inp.value)
          if (!Number.isFinite(n)) return
          onChg(n)
          syncItemCanvas()
        }
        if(item.cabinet) inp.onchange=()=>rebuildSceneNow()
        wrap.append(inp)
        return wrap
      }
      const rotDeg = Math.round(((item.rotation?.[1] || 0) * 180) / Math.PI)
      const baseSize = item.size || [1, 0.8, 1]
      const curScale = item.scale || [1, 1, 1]
      const curW = Number((baseSize[0] * curScale[0]).toFixed(2))
      const curH = Number((baseSize[1] * curScale[1]).toFixed(2))
      const curD = Number((baseSize[2] * curScale[2]).toFixed(2))
      const scl = Number((curScale[0] || 1).toFixed(2))
      const dimNote = el('small', `当前尺寸：宽 ${curW}m × 深 ${curD}m × 高 ${curH}m`)
      const updateDimNote = () => {
        const sc = item.scale || [1, 1, 1]
        dimNote.textContent = `当前尺寸：宽 ${(baseSize[0] * sc[0]).toFixed(2)}m × 深 ${(baseSize[2] * sc[2]).toFixed(2)}m × 高 ${(baseSize[1] * sc[1]).toFixed(2)}m`
      }
      nums.append(
        mkNum('X(m)', item.position[0], 0.1, 0.1, b.width, v => { item.position[0] = Number(v.toFixed(2)) }),
        mkNum('Z(m)', item.position[2], 0.1, 0.1, b.depth, v => { item.position[2] = Number(v.toFixed(2)) }),
        mkNum('旋转°', rotDeg, 15, -360, 360, v => { item.rotation = [0, Number(((v * Math.PI) / 180).toFixed(4)), 0] }),
        mkNum('等比', scl, 0.1, 0.2, 4, v => { item.scale = [v, v, v]; updateDimNote() })
      )
      // 独立宽 / 深 / 高 (W / D / H) 精准尺寸微调（不拉伸变形）
      const wdhRow = el('div', '', 'cal-inputs')
      wdhRow.append(
        mkNum('宽 W(m)', curW, 0.05, 0.2, 10, v => {
          const sc = item.scale ? [...item.scale] : [1, 1, 1]
          sc[0] = Number(Math.max(0.15, Math.min(8, v / Math.max(0.1, baseSize[0]))).toFixed(3))
          item.scale = sc; updateDimNote()
        }),
        mkNum('深 D(m)', curD, 0.05, 0.2, 10, v => {
          const sc = item.scale ? [...item.scale] : [1, 1, 1]
          sc[2] = Number(Math.max(0.15, Math.min(8, v / Math.max(0.1, baseSize[2]))).toFixed(3))
          item.scale = sc; updateDimNote()
        }),
        mkNum('高 H(m)', curH, 0.05, 0.15, 5, v => {
          const sc = item.scale ? [...item.scale] : [1, 1, 1]
          sc[1] = Number(Math.max(0.15, Math.min(8, v / Math.max(0.1, baseSize[1]))).toFixed(3))
          item.scale = sc; updateDimNote()
        })
      )
      const sliders = el('div', '', 'edit-form')
      const mkSlider = (label, val, min, max, step, unit, onSlide) => {
        const lbl = el('small', `${label}：${val}${unit}`)
        const r = el('input')
        r.type = 'range'
        r.min = String(min)
        r.max = String(max)
        r.step = String(step)
        r.value = String(val)
        r.oninput = () => {
          const n = Number(r.value)
          lbl.textContent = `${label}：${n}${unit}`
          onSlide(n)
          syncItemCanvas()
        }
        sliders.append(lbl, r)
      }
      mkSlider('整体等比缩放', scl, 0.3, 2.5, 0.05, '×', v => { item.scale = [v, v, v]; updateDimNote() })
      mkSlider('水平朝向旋转', rotDeg, 0, 360, 5, '°', v => { item.rotation = [0, Number(((v * Math.PI) / 180).toFixed(4)), 0] })
      card.append(head, dimNote, nums, wdhRow, sliders)
      if(!item.cabinet) card.append(button('设备交互 · '+catalog[identify(item)].label,()=>interactionPanel(project,item,applyAndSave),'muted full'))
      panel.append(card)
    }

    panel.append(
      button('保存家具布局到本地项目', async () => {
        const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
        await persistProject(next)
      }, 'primary'),
      el('p', '保存后在「Blender」面板重新生成场景即可将新加家具与 .glb 资产一并带入 Cycles 渲染。')
    )
  }

  function autoGenerateMepRoutes() {
    const next = generateArchitecturalMep(project)
    if (!next.length) return notify('当前空间不足以生成水电回路，请先添加至少 1 个室内房间。')
    if (project.routes.length && !confirm('将替换全部现有线路，生成待复核建议。继续？')) return
    project.routes = next
    mepKind = 'all'
    mepRoomId = ''
    route = '__all__'
    notify(`已按全屋布局生成 ${next.length} 条横平竖直、垂直对齐的给水/强电/照明/弱电方案！`)
    rebuildSceneNow()
  }

  function routesPanel() {
    const viewTabs = el('div', '', 'tabs categories')
    const bReal = button('3D 实景叠加', () => { mode = 'real'; render() })
    const bModel = button('3D 灰模管井', () => { mode = 'model'; render() })
    const b2d = button('2D 平面图', () => {
      mode = 'plan'
      if (level == null) level = distinctLevels().includes(1) ? 1 : (distinctLevels()[0] ?? 1)
      render()
    })
    pressed(bReal, mode === 'real')
    pressed(bModel, mode === 'model')
    pressed(b2d, mode === 'plan')
    viewTabs.append(bReal, bModel, b2d)

    // 分层筛选 + 分房间筛选
    const filterBox = el('section', '', 'detail edit-form')
    const lvSel = el('select')
    lvSel.setAttribute('aria-label', '按楼层筛选水电')
    lvSel.add(new Option(mode === 'plan' ? '切换楼层（2D 单层查看）' : '全部楼层（整体垂直对齐）', ''))
    for (const lv of distinctLevels()) lvSel.add(new Option(formatLevel(lv) + ' 独立视图', String(lv)))
    lvSel.value = level == null ? '' : String(level)
    lvSel.onchange = () => {
      level = lvSel.value === '' ? null : Number(lvSel.value)
      if (mepRoomId && level != null && roomLevel(getRoom(mepRoomId)) !== level) mepRoomId = ''
      render()
    }

    const rmSel = el('select')
    rmSel.setAttribute('aria-label', '按房间筛选水电')
    rmSel.add(new Option('当前范围全部房间', ''))
    const roomChoices = level == null ? project.rooms : project.rooms.filter(r => roomLevel(r) === level)
    for (const r of roomChoices) {
      if (['courtyard', 'terrace'].includes(r.kind)) continue
      rmSel.add(new Option(`[${formatLevel(roomLevel(r))}] ${r.name}`, r.id))
    }
    rmSel.value = mepRoomId
    rmSel.onchange = () => {
      mepRoomId = rmSel.value
      if (mepRoomId) {
        const rm = getRoom(mepRoomId)
        if (rm) level = roomLevel(rm)
      }
      render()
    }

    // 按水/电/灯/弱电分类筛选
    const kindTabs = el('div', '', 'tabs categories')
    for (const [k, label] of [['all', '全部'], ['water', '给水'], ['power', '强电'], ['light', '照明'], ['network', '弱电']]) {
      const kb = button(label, () => {
        mepKind = k
        route = k === 'all' ? '__all__' : '__kind__:' + k
        render()
      })
      pressed(kb, mepKind === k && (route === '__all__' || route === '__kind__:' + k))
      kindTabs.append(kb)
    }

    filterBox.append(
      el('small', '视图模式（支持 3D 穿层对齐 / 2D 平面走线）'), viewTabs,
      el('small', '分层查看'), lvSel,
      el('small', '分房间查看（或在 2D 平面图直接点击房间）'), rmSel,
      el('small', '按系统筛选'), kindTabs,
      button('按全屋布局一键生成标准横平竖直水电方案', autoGenerateMepRoutes, 'muted full')
    )
    panel.append(filterBox)

    // AI 需求规划水电 + 本地正交布线（自然语言 -> 点位/线径/空开 -> 零穿墙 3D/2D 正交管路）
    const aiMepBox = el('section', '', 'detail edit-form')
    const mTa = el('textarea')
    mTa.rows = 3
    mTa.placeholder = '输入个性化水电需求，如：主卧和客厅加电动窗帘盒插座与双控，B1影音室预埋7.1.2全景声与投影电源，厨房4平方洗碗机/蒸烤箱独立回路+净水，露台加IP65户外防水插座'
    mTa.value = aiPlanState.mepBrief
    mTa.oninput = () => { aiPlanState.mepBrief = mTa.value }
    const mChips = el('div', '', 'preset-grid')
    for (const [label, text] of [
      ['电动窗帘+智能双控', '全屋卧室与客厅增加电动窗帘盒插座，并配智能双控开关与线性灯带预留零线'],
      ['厨房4mm²洗碗机+净水', '厨房蒸烤箱与洗碗机配4平方独立大功率专线与C25A漏保，并增配净水直饮冷热水角阀'],
      ['B1影音室全景声+投影', 'B1地下室影音室预埋7.1.2杜比全景声音箱暗管、HDMI2.1管与顶装投影电源'],
      ['露台防水插座+庭院灯', '庭院与3F露台增设IP65户外防水插座、防冻水龙头及独立漏保庭院景观灯'],
      ['地暖分水器+中央空调6mm²', '全屋增加地暖分集水器主管位，中央空调与新风配6平方独立回路与C32A空开']
    ]) {
      mChips.append(button('+ ' + label, () => {
        aiPlanState.mepBrief = aiPlanState.mepBrief ? (aiPlanState.mepBrief + '；' + text) : text
        render()
      }))
    }
    const runAiMep = button(aiPlanState.mepBusy ? 'AI 正在规划点位并生成正交水电…' : 'AI 需求规划 + 生成正交水电与配电箱方案', async () => {
      if (aiPlanState.mepBusy) return
      aiPlanState.mepBusy = true
      notify('正在解析个性化水电需求并计算全屋正交管路与配电箱回路…', true)
      render()
      try {
        const original = captureSnapshot()
        const res = await fetch('/api/mep/plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ brief: aiPlanState.mepBrief, project })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'AI 水电规划失败。')
        if (original !== captureSnapshot()) return notify('户型已更改，请按当前数据重新规划。')
        if (!data.routes?.length || (project.routes.length && !confirm('用新建议替换全部现有线路？'))) return
        project.routes = data.routes.map(rt => ({ ...rt, status: 'proposed' }))
        mepKind = 'all'
        mepRoomId = ''
        route = '__all__'
        aiPlanState.mepNotes = data.notes || []
        aiPlanState.mepSource = data.source === 'gemini' ? `Gemini AI (${data.model}) + 本地正交引擎`
          : data.source === 'openai' ? `OpenAI (${data.model}) + 本地正交引擎` : '本地工程语义 + 正交布线引擎'
        notify(`已生成 ${project.routes.length} 路正交水电方案（含 ${data.extraCount || 0} 项定制增补点位）并更新配电箱负荷表！`)
        rebuildSceneNow()
      } catch (err) {
        notify(err.message || 'AI 水电规划失败。', true)
      } finally {
        aiPlanState.mepBusy = false
        render()
      }
    }, 'primary')
    runAiMep.disabled = aiPlanState.mepBusy
    aiMepBox.append(el('small', '快速选择豪宅水电升级包或自由描述需求：'), mChips, mTa, runAiMep)
    if (aiPlanState.mepNotes.length) {
      const nBox = el('div', '', 'cal-ok')
      nBox.append(el('strong', `✓ ${aiPlanState.mepSource}`))
      for (const n of aiPlanState.mepNotes) nBox.append(el('p', '• ' + n))
      aiMepBox.append(nBox)
    }
    panel.append(el('h3', 'AI 个性化水电需求规划'), aiMepBox)

    // 配电箱系统与空开/线径负荷表（折叠收纳，自动同步至 CAD 施工图）
    const brk = buildBreakerSchedule(project)
    const brkFold = el('details', '', 'fold')
    brkFold.open = true
    brkFold.append(el('summary', `配电箱回路与线径/空开表（${brk.rows.length} 路 · 装机 ${brk.totalInstalledKw}kW / 计算 ${brk.demandKw}kW）`))
    const brkBox = el('section', '', 'edit-form')
    brkBox.append(el('small', `推荐入户总开：${brk.recommendedMain}`))
    const brkList = el('div', '', 'cad-sched')
    for (const r of brk.rows) {
      const row = el('div', '', 'cad-sched-row')
      row.append(el('span', `${r.code} ${r.name.slice(0, 14)}`), el('span', `${r.wire.replace('WDZ-BYJ-', '')} · ${r.breaker}`))
      brkList.append(row)
    }
    brkBox.append(brkList)
    brkFold.append(brkBox)
    panel.append(brkFold)

    const filterRoomObj = mepRoomId ? getRoom(mepRoomId) : null
    const lvRooms = level == null ? null : project.rooms.filter(r => roomLevel(r) === level)
    const lvMinY = lvRooms?.length ? Math.min(...lvRooms.map(roomElevation)) - 0.2 : -Infinity
    const lvMaxY = lvRooms?.length ? Math.max(...lvRooms.map(r => roomElevation(r) + r.height)) + 0.2 : Infinity

    const matchesFilter = r => {
      if (mepKind !== 'all' && r.kind !== mepKind) return false
      const pts = r.points || []
      if (lvRooms?.length) {
        const inLv = pts.some(p => p[1] >= lvMinY && p[1] <= lvMaxY) ||
          (Math.min(...pts.map(p => p[1])) <= lvMinY && Math.max(...pts.map(p => p[1])) >= lvMaxY)
        if (!inLv) return false
      }
      if (filterRoomObj) {
        if (r.room === filterRoomObj.id) return true
        const b = roomBounds(filterRoomObj), ev = roomElevation(filterRoomObj)
        return pts.some(([px, py, pz]) =>
          px >= b.x - 0.25 && px <= b.maxX + 0.25 &&
          pz >= b.z - 0.25 && pz <= b.maxZ + 0.25 &&
          py >= ev - 0.25 && py <= ev + filterRoomObj.height + 0.25
        )
      }
      return true
    }

    panel.append(...routeList(project.routes.filter(matchesFilter), route, {
      roomName: id => getRoom(id)?.name || id,
      onSelect: id => {
        route = id ?? (mepKind === 'all' ? '__all__' : '__kind__:' + mepKind)
        render()
      },
      onVerify: line => {
        if (line.status === 'verified') line.status = 'design'
        else if (!routeInside(project,line)) return notify('线路越界，请先修正。')
        else line.status = 'verified'
        render()
      }
    }))
    if (project.routes.length) {
      panel.append(button('保存水电方案到本地项目', async () => {
        const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
        await persistProject(next)
      }, 'muted full'))
    }
    panel.append(el('p', '说明：蓝=给水(走顶下返)、橙=强电(走地上返)、黄=照明(走顶+门旁1.3m开关)、绿=弱电(错槽48cm+吸顶AP)；支持跨层立管垂直对齐核验（施工前请水电工程师复核负荷与管径）。'))
  }

  function calibratePanel() {
    const info = inspectProjectDimensions(project)
    const buildSpec = () => ({
      overall: { width: calState.overall.width, depth: calState.overall.depth },
      floors: calState.floors,
      rooms: calState.rooms,
      syncGlobalAxes: calState.syncGlobalAxes,
      recomputeMep: calState.recomputeMep,
      conflictPolicy: calState.conflictPolicy
    })
    const runPreview = () => {
      calState.preview = calibrateProjectDimensions(project, buildSpec())
      if (calState.preview.conflicts.length) {
        notify(`检测到 ${calState.preview.conflicts.length} 处尺寸逻辑冲突，请查看下方红色提示。`, true)
      } else if (calState.preview.validationError) {
        notify('校正预演校验未通过：' + calState.preview.validationError, true)
      } else {
        notify(`联动校正预演通过：影响 ${calState.preview.changedCount} 个房间，全屋无重叠、逻辑自洽。`)
      }
      render()
    }

    // 1. 整体布局总尺寸
    const ovBox = el('section', '', 'detail edit-form')
    ovBox.append(el('small', `当前设计图整体轮廓：总宽 ${info.overall.width} m × 总深 ${info.overall.depth} m · 总面积 ${info.overall.totalArea} m²`))
    const ovInputs = el('div', '', 'cal-inputs')
    const mkCalInput = (label, placeholder, val, onChg) => {
      const wrap = el('label', label)
      const inp = el('input')
      inp.type = 'number'; inp.step = '0.001'; inp.min = '0.5'; inp.max = '100'
      inp.placeholder = placeholder
      inp.value = val ?? ''
      inp.oninput = () => { onChg(inp.value); calState.preview = null }
      wrap.append(inp)
      return wrap
    }
    ovInputs.append(
      mkCalInput('整体实测总宽(m)', String(info.overall.width), calState.overall.width, v => { calState.overall.width = v }),
      mkCalInput('整体实测总深(m)', String(info.overall.depth), calState.overall.depth, v => { calState.overall.depth = v })
    )
    ovBox.append(ovInputs)
    panel.append(el('h3', '一、整体布局实测尺寸（可留空仅改局部）'), ovBox)

    // 2. 各楼层净高与总尺寸
    if (info.floors.length) {
      const flBox = el('section', '', 'detail edit-form')
      for (const fl of info.floors) {
        const key = String(fl.level)
        if (!calState.floors[key]) calState.floors[key] = { width: '', depth: '', height: '' }
        const fRow = el('div', '', 'cal-room' + ((calState.floors[key].width || calState.floors[key].depth || calState.floors[key].height) ? ' dirty' : ''))
        const hd = el('header')
        hd.append(el('strong', `${fl.label}（${fl.roomCount}间 · ${fl.area}m²）`), el('small', `现 ${fl.width}×${fl.depth}×高${fl.height}m`))
        const ins = el('div', '', 'cal-inputs')
        ins.append(
          mkCalInput('层总宽(m)', String(fl.width), calState.floors[key].width, v => { calState.floors[key].width = v }),
          mkCalInput('层总深(m)', String(fl.depth), calState.floors[key].depth, v => { calState.floors[key].depth = v }),
          mkCalInput('层净高(m)', String(fl.height), calState.floors[key].height, v => { calState.floors[key].height = v })
        )
        fRow.append(hd, ins)
        flBox.append(fRow)
      }
      panel.append(el('h3', '二、各楼层净高与外廓实测（自动联动上下标高）'), flBox)
    }

    // 3. 局部空间（单房间）长宽高测绘录入
    const lvFilter = el('select')
    lvFilter.setAttribute('aria-label', '按楼层筛选校尺房间')
    lvFilter.add(new Option('全部楼层房间（' + info.rooms.length + '）', ''))
    for (const fl of info.floors) lvFilter.add(new Option(`${fl.label}（${fl.roomCount} 间）`, String(fl.level)))
    lvFilter.value = calState.filterLevel
    lvFilter.onchange = () => { calState.filterLevel = lvFilter.value; render() }

    const rmList = el('section', '', 'detail edit-form')
    rmList.append(lvFilter)
    const shownRooms = calState.filterLevel === ''
      ? info.rooms
      : info.rooms.filter(r => String(r.level) === calState.filterLevel)
    for (const r of shownRooms) {
      if (!calState.rooms[r.id]) calState.rooms[r.id] = { width: '', depth: '', height: '' }
      const rs = calState.rooms[r.id]
      const dirty = Boolean(rs.width || rs.depth || rs.height)
      const card = el('div', '', 'cal-room' + (dirty ? ' dirty' : ''))
      const hd = el('header')
      hd.append(el('strong', `[${r.levelLabel}] ${r.name}`), el('small', `现 ${r.width}×${r.depth}×${r.height}m · ${r.area}m²`))
      const ins = el('div', '', 'cal-inputs')
      ins.append(
        mkCalInput('实测宽 W(m)', String(r.width), rs.width, v => { rs.width = v }),
        mkCalInput('实测深 D(m)', String(r.depth), rs.depth, v => { rs.depth = v }),
        mkCalInput('实测高 H(m)', String(r.height), rs.height, v => { rs.height = v })
      )
      card.append(hd, ins)
      rmList.append(card)
    }
    panel.append(el('h3', '三、各局部房间测绘尺寸（手工输入真实值）'), rmList)

    // 4. 联动校正规则与冲突处理策略
    const optBox = el('section', '', 'detail edit-form')
    const mkCheck = (text, checked, onChg) => {
      const lbl = el('label', '', 'cal-check')
      const cb = el('input')
      cb.type = 'checkbox'; cb.checked = checked
      cb.onchange = () => { onChg(cb.checked); calState.preview = null }
      lbl.append(cb, document.createTextNode(text))
      return lbl
    }
    const polSel = el('select')
    polSel.add(new Option('严格拦截逻辑冲突（推荐：发现局部之和与总长矛盾时提示核对）', 'strict'))
    polSel.add(new Option('以局部房间实测为准（自动顺延相邻房间并更新整体总长）', 'prefer-local'))
    polSel.add(new Option('以整体总尺寸为准（局部比例自动归位贴合外廓）', 'prefer-overall'))
    polSel.value = calState.conflictPolicy
    polSel.onchange = () => { calState.conflictPolicy = polSel.value; calState.preview = null }

    optBox.append(
      mkCheck('全楼轴线联动校正（保持各层外墙与垂直管井上下对齐）', calState.syncGlobalAxes, v => { calState.syncGlobalAxes = v }),
      mkCheck('校正后自动按新尺寸重算全屋水电管路', calState.recomputeMep, v => { calState.recomputeMep = v }),
      el('small', '多约束冲突处理策略'), polSel,
      button('预演并校验整体联动校正效果', runPreview, 'muted full')
    )
    panel.append(el('h3', '四、联动校正规则与预演校验'), optBox)

    // 5. 预演报告 + 一键应用保存
    if (calState.preview) {
      const pr = calState.preview
      const rep = el('section', '', 'detail edit-form')
      if (pr.conflicts.length) {
        const box = el('div', '', 'cal-conflict')
        box.append(el('strong', `发现 ${pr.conflicts.length} 处尺寸逻辑矛盾：`))
        for (const msg of pr.conflicts) box.append(el('p', '• ' + msg))
        rep.append(box)
      }
      if (pr.validationError) {
        const box = el('div', '', 'cal-conflict')
        box.append(el('strong', '结构校验未通过：'), el('p', pr.validationError))
        rep.append(box)
      }
      if (pr.ok) {
        const box = el('div', '', 'cal-ok')
        box.append(
          el('strong', `✓ 全屋联动校验通过（同步校正 ${pr.changedCount} 个空间，0 重叠、门窗/标高/水电全部自洽）`),
          el('p', `整体轮廓：${pr.before.overall.width}×${pr.before.overall.depth}m → ${pr.after.overall.width}×${pr.after.overall.depth}m · 总面积 ${pr.before.overall.totalArea} → ${pr.after.overall.totalArea} m²`)
        )
        rep.append(box)
      }
      const changed = pr.diffs.filter(d => d.changed)
      if (changed.length) {
        const list = el('div', '', 'cal-diff')
        for (const d of changed) {
          const row = el('div', '', 'cal-diff-row')
          row.append(
            el('span', `[${d.levelLabel}] ${d.name}`),
            el('span', `${d.oldWidth}×${d.oldDepth}×${d.oldHeight} → ${d.newWidth}×${d.newDepth}×${d.newHeight}m`)
          )
          list.append(row)
        }
        rep.append(el('small', `受联动影响的房间对照（共 ${changed.length} 间）：`), list)
      }
      panel.append(rep)
    }

    const applyBtn = button('应用尺寸校正并保存到本地项目', async () => {
      if (calState.recomputeMep && project.routes.length && !confirm('此次校正会替换全部原线路并保存，确认继续？')) return
      const res = calibrateProjectDimensions(project, buildSpec())
      calState.preview = res
      if (!res.ok) {
        notify(res.validationError || res.conflicts[0] || '存在尺寸冲突，请先查看下方提示。', true)
        render()
        return
      }
      if (!res.changedCount) {
        notify('未检测到需要修改的尺寸，请先在上方输入至少一项实际测绘值。')
        return
      }
      // 保留当前材质方案
      const nextProj = {
        ...res.project,
        rooms: res.project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes }))
      }
      const ok = await persistProject(nextProj)
      if (!ok) return
      project = nextProj
      base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
      plans.A = structuredClone(base)
      plans.B = structuredClone(base)
      calState.overall = { width: '', depth: '' }
      calState.floors = {}
      calState.rooms = {}
      calState.preview = null
      syncRoomCatalog()
      historyStack.lastJson = captureSnapshot()
      notify(`已完成全屋联动校正（同步更新 ${res.changedCount} 个空间、门窗、标高与水电管路）并保存备份！`)
      rebuildSceneNow()
    }, 'primary')

    const clearBtn = button('清空全部实测输入', () => {
      calState.overall = { width: '', depth: '' }
      calState.floors = {}
      calState.rooms = {}
      calState.preview = null
      render()
    }, 'muted full')

    panel.append(applyBtn, clearBtn,
      el('p', '说明：系统基于建筑轴线单调保序算法联动校正——修改任意单间长宽时，会自动顺移相邻共享墙并同步上下层外墙、门窗洞口、家具坐标、标高与水电走线，杜绝房间重叠或错位。保存前会自动在 private/.backups 备份原方案。'))
  }

  function currentCadOptions() {
    return {
      sheet: cadOpts.sheet,
      level: cadOpts.level === '' ? null : Number(cadOpts.level),
      elevationRoomId: cadOpts.elevationRoomId || null,
      paperScale: Number(cadOpts.paperScale || 50),
      wallThicknessMm: Number(project.wallThicknessMm ?? 180),
      theme: cadOpts.theme,
      baseline: cadOpts.baseline
    }
  }

  function cadExportFileTag(opts) {
    const lvTag = opts.level == null ? 'all' : formatLevel(opts.level)
    return `villa-canvas-${opts.sheet}-${lvTag}`
  }

  function openCadPreview() {
    const opts = currentCadOptions()
    const model = activeDesign()
    const pages = $('#cad-pages')
    pages.replaceChildren(...sheetTitles(model, opts).map((title,i) => new Option(title,String(i))), new Option('全部拼图','all'))
    let svg, svgEl
    const dlg = $('#cad-dialog')
    const canvas = $('#cad-canvas')
    $('#cad-dialog-title').textContent = `${project.title} · 草案 · 打印选实际大小 100%（比例 1:${opts.paperScale} · 单位 mm）`
    const zoomIn = $('#cad-zoom')
    pages.onchange = () => {
      svg = generateCadSvg(model, { ...opts, page: pages.value === 'all' ? null : Number(pages.value) })
      canvas.innerHTML = svg
      svgEl = canvas.querySelector('svg')
      zoomIn.value = '100'
      svgEl.style.width = '100%'
      canvas.scrollTo(0,0)
    }
    pages.onchange()
    zoomIn.oninput = () => {
      if (svgEl) svgEl.style.width = zoomIn.value + '%'
    }
    $('#cad-dl-dxf').onclick = () => {
      const dxf = generateCadDxf(activeDesign(), opts)
      saveText(cadExportFileTag(opts) + '.dxf', dxf, 'application/dxf')
      notify('已导出标准 AutoCAD 施工图 (.dxf)，可用 AutoCAD / 天正 / 中望 / LibreCAD 直接打开。')
    }
    $('#cad-dl-svg').onclick = () => {
      saveText(cadExportFileTag(opts) + '.svg', svg, 'image/svg+xml;charset=utf-8')
      notify('已导出高清矢量施工图纸 (.svg)。')
    }
    $('#cad-print').onclick = () => {
      if (pages.value === 'all') return notify('请选择单张图纸再按实际尺寸打印。')
      const page = document.createElement('style')
      const w = svgEl.getAttribute('width'), h = svgEl.getAttribute('height')
      if (!w || !h) return notify('当前没有可打印的图纸。')
      page.textContent = `@page {size: ${w} ${h}; margin:0} @media print {#cad-canvas svg {width:${w}!important;height:${h}!important} #cad-dialog[open]{display:block!important;margin:0!important}}`
      document.head.append(page)
      window.addEventListener('afterprint', () => page.remove(), { once: true })
      window.print()
    }
    $('#cad-close').onclick = () => dlg.close()
    dlg.showModal()
  }

  // Serialize rapid Apply actions. Each queued write uses the latest complete A/B snapshot.
  let applyRevision=0
  async function applyAndSave(fn) {
    const dlg=document.querySelector('dialog.study[open]')
    const status=dlg?.querySelector('[role=status]')
    fn()
    rebuildSceneNow()
    const revision=++applyRevision
    function say(message) {
      if (status?.isConnected) status.textContent=message
      else notify(message)
    }
    if (readOnly) {
      const message='只读示例 · 修改仅供试算，未写入磁盘。'
      if(status) status.textContent=message
      return notify(message)
    }
    say('正在保存整个项目…')
    while (saving) await new Promise(resolve=>setTimeout(resolve,50))
    if (revision!==applyRevision) return
    const ok=await saveGlobalProject()
    if (revision!==applyRevision) return
    say(ok?'已保存到本机 · 含 A/B 两案':'未保存 · '+($('#status').textContent||'请重试'))
    if (!ok && status?.isConnected) status.append(button('重试保存',()=>applyAndSave(()=>{})))
  }

  function commitStudio(next) {
    // A file without saved comparisons starts with an identical, implicit B snapshot.
    const mirrorRepair=!initial.comparison && JSON.stringify(project)===JSON.stringify(other)
      && inspectDesign(other).some(i=>i.text.startsWith('共墙洞口冲突'))
    applyAndSave(()=>{
      if(mirrorRepair) other=structuredClone(next)
      project=next
      editor.reset(true)
      syncRoomCatalog()
    })
  }

  function reviewPanel() {
    const model = activeDesign()
    const { critical: criticalIssues, info: infoIssues } = auditProject(model,clearance)
    const budget = estimate(model)
    const comparison = estimate(other)
    panel.append(el('h3', `方案 ${scheme} · 碰撞/风险 ${criticalIssues.length} · 待补资料 ${infoIssues.length}`))
    const change = applyAndSave
    panel.append(button('连续通行复核',()=>routeDialog(project,room,change,downloadText),'primary full'))
    const toolGrid = el('div', '', 'review-grid')
    toolGrid.append(
      button('对齐共墙洞口',()=>repairDialog(project,commitStudio)),
      button('暖通排水标高',()=>servicesDialog(project,commitStudio,downloadText)),
      button('跨层无障碍',()=>accessDialog(project,change,downloadText)),
      button('结构消防复核',()=>buildingDialog(project,change,downloadText)),
      button('板件五金加工',()=>shopDialog(project,change,downloadText)),
      button('柜体开启节点',()=>cabinetDialog(project,change,downloadText)),
      button('住宅条文复核',()=>housingDialog(project,change,downloadText)),
      button('导出复核清单',()=>saveText('review-'+scheme+'.csv',
        csv([['方案','级别','房间','待核事项'],
          ...criticalIssues.map(i=>[scheme,'碰撞/风险',getRoom(i.room)?.name || '',i.text]),
          ...infoIssues.map(i=>[scheme,'待补资料',getRoom(i.room)?.name || '',i.text])]),'text/csv'))
    )
    panel.append(toolGrid)
    const cabItems = (project.items || []).filter(it => it.cabinet)
    if (cabItems.length) {
      const cabBox = el('details', '', 'review-group review-cabinets')
      cabBox.append(el('summary', `3D 柜门开合测试（${cabItems.length} 件，点此展开）`))
      const cabGrid = el('div', '', 'review-grid')
      for (const it of cabItems) {
        cabGrid.append(button(it.name, () => {
          mode = 'real'
          room = it.room
          level = roomLevel(getRoom(room))
          render()
          scene?.toggleCabinet(it.id, true)
        }))
      }
      cabBox.append(cabGrid)
      panel.append(cabBox)
    }
    const gap = el('select')
    for (const n of [0.6,0.8,0.9,1,1.2]) gap.add(new Option('门前预留 ' + n*1000 + ' mm', String(n)))
    gap.value = String(clearance)
    gap.onchange = () => { clearance = Number(gap.value); render() }
    panel.append(gap,el('p','按家具占地、90° 门扇扫掠、机电标高与施工目标分级汇总。点任意条目直接定位房间。'))

    const renderIssueList = (container, list, cls) => {
      for (const issue of list) {
        container.append(button((getRoom(issue.room)?.name || '全屋') + ' · ' + issue.text, () => {
          if (issue.services) return servicesDialog(project,commitStudio,downloadText)
          if (!issue.room) return buildingDialog(project,change,downloadText)
          level = roomLevel(getRoom(issue.room))
          room = furnitureRoomId = issue.room
          mode = 'plan'
          tool = 'furniture'
          render()
        }, cls))
      }
    }
    const critBox = el('details', '', 'review-group critical')
    critBox.open = true
    critBox.append(el('summary', `高优先级 · 碰撞 / 尺寸风险（${criticalIssues.length} 项）`))
    if (criticalIssues.length) renderIssueList(critBox, criticalIssues, 'review-issue critical')
    else critBox.append(el('p', '当前方案未发现硬碰撞、越界或超限风险。'))
    panel.append(critBox)

    if (infoIssues.length) {
      const infoBox = el('details', '', 'review-group info')
      infoBox.open = criticalIssues.length === 0
      infoBox.append(el('summary', `常规提醒 · 待补实测 / 复核资料（${infoIssues.length} 项，点此展开）`))
      renderIssueList(infoBox, infoIssues, 'review-issue')
      panel.append(infoBox)
    }
    panel.append(el('h3','材料与独立家具 · ¥' + budget.total),
      el('p',`另案 ¥${comparison.total}，两案分别有 ${budget.missing} / ${comparison.missing} 项待询价。饰面含 5% 损耗，不含人工与默认家具。两案独立保存。`))
    for (const {object,quantity,unit,label,price:effective} of budget.rows) {
      const card = el('section','','detail edit-form')
      const spec = el('input'), price = el('input')
      spec.placeholder = '品牌 / 型号 / 规格'
      spec.maxLength = 100
      spec.value = object.spec || ''
      price.type = 'number'
      price.min = 0
      price.step = '0.01'
      price.placeholder = effective==null?'单价（元/' + unit + '）':'材质单价 '+effective
      price.value = object.unitPrice ?? ''
      spec.onchange = () => {
        if (spec.value.trim()) object.spec = spec.value.trim()
        else delete object.spec
        recordIfMutated()
      }
      price.onchange = () => {
        if (price.value === '') delete object.unitPrice
        else if (price.checkValidity() && price.valueAsNumber <= 1e9) object.unitPrice = price.valueAsNumber
        else return notify('请输入有效的非负单价。')
        render()
      }
      card.append(el('strong',(label||object.name)+' · '+quantity+' '+unit),spec,price)
      panel.append(card)
    }
    panel.append(button('导出预算和工程量 CSV',()=>saveText('budget-'+scheme+'.csv',generateBoqCsv(activeDesign()),'text/csv'),'primary full'))
  }

  function cadPanel() {
    const opts = currentCadOptions()
    const sched = collectCadSchedules(project, { level: opts.level })

    const form = el('section', '', 'detail edit-form')
    const sheetSel = el('select')
    for (const [k, label] of [
      ['all', '全套六专业施工图合集（建施+布置+吊顶+灯控+水电排水+立面+总表）'],
      ['demolition', '00 墙体拆改图（红虚线拆除 / 黄双线新砌 + 算量）'],
      ['arch', '01 建筑平面尺寸与墙体定位图（轴网+双道毫米尺寸链）'],
      ['furn', '02 平面家具布置图（独立家具+朝向轮廓）'],
      ['ceiling', '03 天花吊顶布置图（二级吊顶+反光灯槽+空调风口+筒灯）'],
      ['switch', '04 开关灯具控制虚线图（单/双控开关+弧形控制虚线）'],
      ['mep', '05 给排水与强弱电综合水电图（排水待复核，含配电箱表）'],
      ['elevation', '06 室内主要墙面展开立面图（逐房间显示有效墙面）'],
      ['combined', '单图综合总图（墙体+尺寸+家具+水电排水叠加）']
    ]) sheetSel.add(new Option(label, k))
    sheetSel.value = cadOpts.sheet
    sheetSel.onchange = () => { cadOpts.sheet = sheetSel.value; render() }

    const lvSel = el('select')
    lvSel.add(new Option('全部楼层排布在同一套图纸', ''))
    for (const lv of distinctLevels()) lvSel.add(new Option(`仅导出 ${formatLevel(lv)}`, String(lv)))
    lvSel.value = cadOpts.level
    lvSel.onchange = () => { cadOpts.level = lvSel.value; cadOpts.elevationRoomId = ''; render() }

    const elevRoomSel = el('select')
    elevRoomSel.add(new Option('逐房间出图（全部有效墙面）', ''))
    for (const r of project.rooms) elevRoomSel.add(new Option(`全部有效立面：[${formatLevel(roomLevel(r))}] ${r.name}`, r.id))
    elevRoomSel.value = cadOpts.elevationRoomId
    elevRoomSel.onchange = () => {
      cadOpts.elevationRoomId = elevRoomSel.value
      if (elevRoomSel.value) cadOpts.level = String(roomLevel(getRoom(elevRoomSel.value)))
      render()
    }

    const lockBaseBtn = button(cadOpts.hasBaseline ? '重新锁定当前户型为原始结构基准（已锁定 ✓）' : '锁定当前户型为原始结构基准（用于拆改图对比）', async () => {
      const res = await fetch('/api/baseline', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(project)
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) return notify(d.error || '锁定基准失败。', true)
      cadOpts.hasBaseline = true
      cadOpts.baseline = structuredClone(project)
      notify(`已锁定当前 ${d.roomCount} 个房间为原始结构基准！后续修改墙体后在「00 墙体拆改图」即可自动标红拆/黄砌。`)
      render()
    }, 'muted full')

    const scaleSel = el('select')
    scaleSel.add(new Option('1:50（家装精装施工图推荐）', '50'))
    scaleSel.add(new Option('1:100（全屋总平/建筑概览）', '100'))
    scaleSel.value = String(cadOpts.paperScale)
    scaleSel.onchange = () => { cadOpts.paperScale = Number(scaleSel.value) }

    const wallSel = el('select')
    for (const w of [120, 180, 200, 240]) wallSel.add(new Option(`${w} mm 双线墙体`, String(w)))
    wallSel.value = String(opts.wallThicknessMm)
    wallSel.onchange = () => { project.version = 2; project.wallThicknessMm = Number(wallSel.value); rebuildSceneNow() }

    const themeSel = el('select')
    themeSel.add(new Option('白底黑线工程图（适合直接打印 / 导出 PDF）', 'light'))
    themeSel.add(new Option('经典深蓝建筑工程蓝图', 'blueprint'))
    themeSel.value = cadOpts.theme
    themeSel.onchange = () => { cadOpts.theme = themeSel.value }

    form.append(
      el('small', '施工图专业与图集'), sheetSel,
      el('small', '导出楼层范围'), lvSel,
      ...(cadOpts.sheet === 'elevation' ? [el('small', '立面图目标空间（选单间列出所有有效墙面）'), elevRoomSel] : []),
      ...(cadOpts.sheet === 'demolition' ? [lockBaseBtn] : []),
      el('small', '打印比例与全屋墙厚（轮廓为轴线，室内占半厚）'), scaleSel, wallSel,
      el('small', '预览与打印配色风格'), themeSel
    )
    panel.append(el('h3', 'CAD 施工图配置（标准毫米制）'), form)

    const previewBtn = button('全屏预览矢量施工图 / 打印 PDF', openCadPreview, 'primary')
    const dxfBtn = button('一键导出标准 AutoCAD 施工图 (.dxf)', () => {
      try {
        const dxf = generateCadDxf(activeDesign(), currentCadOptions())
        saveText(cadExportFileTag(currentCadOptions()) + '.dxf', dxf, 'application/dxf')
        notify('已生成并下载标准 AutoCAD 2007 毫米级施工图 (.dxf)，含原生标注及墙体填充！')
      } catch (err) {
        notify(err.message || '导出 DXF 失败。', true)
      }
    }, 'muted full')
    const svgBtn = button('下载高清矢量施工蓝图 (.svg)', () => {
      const svg = generateCadSvg(activeDesign(), currentCadOptions())
      saveText(cadExportFileTag(currentCadOptions()) + '.svg', svg, 'image/svg+xml;charset=utf-8')
      notify('已下载高清矢量施工图 (.svg)。')
    }, 'muted full')
    const boqBtn = button('导出主材与水电工程量清单 (.csv / Excel)', () => {
      const csv = generateBoqCsv(activeDesign(), { level: currentCadOptions().level })
      saveText(`villa-canvas-boq-${currentCadOptions().level == null ? 'all' : formatLevel(currentCadOptions().level)}.csv`, csv, 'text/csv;charset=utf-8')
      notify('已导出含 5% 主材损耗、单面背景墙、软装表与水电开料数的 BOQ 清单！')
    }, 'muted full')
    const briefBtn = button('一键生成整案设计交底书 / 客户汇报 PDF', openBriefingDialog, 'muted full')
    panel.append(previewBtn, dxfBtn, svgBtn, boqBtn, briefBtn)

    // 施工统计摘要（房间面积、门窗、水电回路）
    const statBox = el('section', '', 'detail edit-form')
    const brk = sched.breakerSchedule
    statBox.append(
      el('strong', `本次施工图包含：${sched.rooms.length} 个空间 · ${sched.totalArea} m² · ${sched.openings.reduce((s, o) => s + o.count, 0)} 樘门窗 · ${sched.mep.length} 路水电`),
      el('small', `配电箱负荷：装机 ${brk.totalInstalledKw}kW / 计算 ${brk.demandKw}kW · ${brk.recommendedMain}`),
      el('small', '标准 CAD 图层：A-WALL(双线墙) · A-DOOR(门弧) · A-WIND(窗) · A-GRID(轴网) · A-DIMS(毫米尺寸链) · A-FURN(家具) · A-CEIL/COVE(吊顶灯槽) · E-SW-LINK(灯控虚线) · A-ELEV(立面) · M-WATER/E-POWER/E-LIGHT/E-NET(水电) · A-TITLE(图框图签)')
    )
    const mepList = el('div', '', 'cad-sched')
    for (const m of sched.mep) {
      const row = el('div', '', 'cad-sched-row')
      row.append(el('span', `${m.index}. ${m.name}`), el('span', `${m.lengthM} m`))
      mepList.append(row)
    }
    statBox.append(el('small', `水电施工回路明细（共 ${sched.mep.length} 路，总估长 ${sched.mep.reduce((s, m) => s + m.lengthM, 0).toFixed(1)} m）：`), mepList)
    panel.append(el('h3', '施工明细与水电回路统计'), statBox,
      el('p', '提示：导出的 .dxf 采用通用 AutoCAD 2007 (AC1021) 毫米标准，可直接用 AutoCAD、天正建筑、中望 CAD、LibreCAD 或 SketchUp 打开继续深化出图。'))
  }

  function openBriefingDialog() {
    const model = activeDesign()
    const sched = collectCadSchedules(model, { level: currentCadOptions().level })
    const esc = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    const brk = sched.breakerSchedule
    const matName = id => (project.materials || []).find(m => m.id === id)?.name || id
    const dlg = $('#brief-dialog')
    const body = $('#brief-body')
    $('#brief-title').textContent = `${project.title} · 整案设计交底与施工汇报书`
    const roomRowsHtml = sched.rooms.map(r => {
      const rm = model.rooms.find(x=>x.id===r.id)
      return `<tr><td>${r.levelLabel}</td><td>${esc(r.name)}</td><td>${r.widthMm}×${r.depthMm}×${r.heightMm}</td><td>${r.area} m²</td><td>${esc(matName(rm?.finishes?.floor))} / ${esc(matName(rm?.finishes?.wall))}</td></tr>`
    }).join('')
    const brkRowsHtml = brk.rows.map(b =>
      `<tr><td>${b.code}</td><td>${esc(b.name)}</td><td>${esc(b.wire)}</td><td>${esc(b.breaker)}</td><td>${b.powerKw > 0 ? b.powerKw + ' kW' : '-'}</td><td>${b.lengthM} m</td></tr>`
    ).join('')
    const furnRowsHtml = (project.items || []).map(it => {
      const rm = getRoom(it.room)
      const [sw, sh, sd] = it.size || [0.9, 0.8, 0.9]
      const [sx, sy, sz] = it.scale || [1, 1, 1]
      return `<tr><td>${esc(rm?.name || it.room)}</td><td>${esc(it.name)}</td><td>${(sw * sx).toFixed(2)}×${(sd * sz).toFixed(2)}×${(sh * sy).toFixed(2)} m</td><td>${esc(it.asset || it.source || 'procedural')}</td></tr>`
    }).join('')
    body.innerHTML = `
      <p><strong>项目名称：</strong>${esc(project.title)}　|　<strong>总空间数：</strong>${sched.rooms.length} 间　|　<strong>总面积：</strong>${sched.totalArea} m²　|　<strong>日期：</strong>${new Date().toISOString().slice(0, 10)}</p>
      <h3>一、各楼层空间尺寸与主材配置</h3>
      <table class="brief-table"><thead><tr><th>楼层</th><th>房间名称</th><th>宽×深×高 (mm)</th><th>面积</th><th>地面 / 墙面主材</th></tr></thead><tbody>${roomRowsHtml}</tbody></table>
      <h3>二、配电箱系统与给排水回路表（装机 ${brk.totalInstalledKw} kW · 计算负荷 ${brk.demandKw} kW · ${esc(brk.recommendedMain)}）</h3>
      <table class="brief-table"><thead><tr><th>编号</th><th>回路名称</th><th>线缆/管径</th><th>空开/阀门</th><th>负荷</th><th>估长</th></tr></thead><tbody>${brkRowsHtml}</tbody></table>
      ${furnRowsHtml ? `<h3>三、独立软装家具与 3D 资产清单（共 ${(project.items || []).length} 件）</h3><table class="brief-table"><thead><tr><th>所在房间</th><th>家具名称</th><th>宽×深×高</th><th>资产来源</th></tr></thead><tbody>${furnRowsHtml}</tbody></table>` : ''}
      <h3>四、施工技术交底要点</h3>
      <p>设计草案 · 请核对现场条件、线路来源和设备资料。自动估算及未复核项目不得用于施工或下单。</p>
    `
    $('#brief-print').onclick = () => window.print()
    $('#brief-close').onclick = () => dlg.close()
    dlg.showModal()
  }

  function roomPanel() {
    const data = getRoom(room)
    if (!data) return
    const box = roomBounds(data)
    const area = roomArea(data)
    const label = Array.isArray(data.contour) ? '包络宽 ' : '宽 '
    const lvText = distinctLevels().length > 1 ? ` · ${formatLevel(roomLevel(data))}（标高 ${roomElevation(data)} m）` : ''
    panel.append(el('h3', '房间尺寸' + lvText),
      el('p', label + (+box.width.toFixed(3)) + ' m　进深 ' + (+box.depth.toFixed(3)) + ' m'),
      el('p', '层高 ' + data.height + ' m　面积 ' + area.toFixed(2) + ' m²'))
    if (data.openings?.length) {
      const doors = data.openings.filter(o => o.kind === 'door').length
      const windows = data.openings.filter(o => o.kind === 'window').length
      const arches = data.openings.filter(o => o.kind === 'archway').length
      const parts = []
      if (doors) parts.push(doors + ' 扇门')
      if (windows) parts.push(windows + ' 扇窗')
      if (arches) parts.push(arches + ' 处门洞')
      panel.append(el('p', '墙体开口：' + parts.join(' · ')))
    }
    const roomItems = (project.items || []).filter(i => i.room === data.id)
    if (roomItems.length) {
      panel.append(el('p', '独立模型：' + roomItems.length + ' 件'))
    }
    if (data.drawing) panel.append(drawingLink(data))
    panel.append(button('切到 3D 实景', () => setView('real'), 'primary'))
  }

  function drawPlanForCurrentState() {
    const levels = distinctLevels()
    const planLevel = levels.length > 1 ? (level ?? levels[0]) : null
    $('#levels').value = planLevel == null ? '' : String(planLevel)
    const mepOverlay = tool === 'lines'
      ? {
          kind: mepKind,
          roomId: mepRoomId || null,
          routeId: (route && route !== '__all__' && !route.startsWith('__kind__:')) ? route : null,
          onMovePoint: (rtId, ptIdx, rawX, rawZ) => {
            const rt = (project.routes || []).find(x => x.id === rtId)
            if (!rt || !rt.points?.[ptIdx]) return
            const oldX = rt.points[ptIdx][0], oldZ = rt.points[ptIdx][2], oldY = rt.points[ptIdx][1]
            const ownerRoom = project.rooms.find(rm => {
              const b = roomBounds(rm), ev = roomElevation(rm)
              return oldX >= b.x - 0.15 && oldX <= b.maxX + 0.15 && oldZ >= b.z - 0.15 && oldZ <= b.maxZ + 0.15 && oldY >= ev - 0.2 && oldY <= ev + rm.height + 0.2
            }) || getRoom(rt.room)
            let nx = rawX, nz = rawZ
            if (ownerRoom) {
              const b = roomBounds(ownerRoom)
              nx = Number(Math.max(b.x + 0.12, Math.min(b.maxX - 0.12, rawX)).toFixed(2))
              nz = Number(Math.max(b.z + 0.12, Math.min(b.maxZ - 0.12, rawZ)).toFixed(2))
            }
            let s = ptIdx, e = ptIdx
            while (s > 0 && Math.abs(rt.points[s - 1][0] - oldX) < 0.03 && Math.abs(rt.points[s - 1][2] - oldZ) < 0.03) s--
            while (e < rt.points.length - 1 && Math.abs(rt.points[e + 1][0] - oldX) < 0.03 && Math.abs(rt.points[e + 1][2] - oldZ) < 0.03) e++
            for (let k = s; k <= e; k++) { rt.points[k][0] = nx; rt.points[k][2] = nz }
            if (s > 0) {
              const prev = rt.points[s - 1]
              if (Math.abs(prev[0] - nx) > 0.02 && Math.abs(prev[2] - nz) > 0.02) {
                rt.points.splice(s, 0, [nx, prev[1], prev[2]])
                e++
              }
            }
            if (e < rt.points.length - 1) {
              const after = rt.points[e + 1]
              if (Math.abs(after[0] - nx) > 0.02 && Math.abs(after[2] - nz) > 0.02) {
                rt.points.splice(e + 1, 0, [after[0], after[1], nz])
              }
            }
            rt.status = 'design'
            notify(`已正交微调「${rt.name}」末端点位至 X=${nx}m, Z=${nz}m（支持 Ctrl+Z 撤销）。`)
            rebuildSceneNow()
          }
        }
      : null
    const furnitureOverlay = {
      layers,
      interactive: tool === 'furniture',
      activeRoomId: tool === 'furniture' ? furnitureRoomId : null,
      clearance,
      selectedItemId: tool === 'furniture' ? planItemId : null,
      measure: {
        list: project.measurements || [],
        onPin: (a, b, lv) => {
          project.version = 2
          const mark = { id: 'm_' + Date.now().toString(36), a, b }
          if (lv != null) mark.level = lv
          project.measurements = [...(project.measurements || []), mark]
          notify(`已钉住标注 ${Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 1000)} mm，保存项目后保留。`)
          render()
        },
        onRemove: id => {
          project.measurements = (project.measurements || []).filter(m => m.id !== id)
          if (!project.measurements.length) delete project.measurements
          notify('已删除这条标注。')
          render()
        }
      },
      onNotify: text => notify(text),
      onRotateItem: rotatePlanItem,
      onItemAction: planItemAction,
      onDropPreset: tool === 'furniture' ? (key, wx, wz, lv) => {
        const preset = furniturePresets.find(p => p.key === key)
        if (!preset) return
        const target = roomAt(project, wx, wz, lv)
        if (!target) return notify('请把家具拖到某个房间内。')
        placeItem(preset, target, localOf(target, wx, wz))
      } : null,
      onMoveItem: (itemId, lx, lz) => {
        const it = (project.items || []).find(x => x.id === itemId)
        if (!it) return
        it.position[0] = lx
        it.position[2] = lz
        planItemId = itemId
        furnitureRoomId = it.room
        scene?.updateItemTransform(it)
        notify(`已在 2D 平面移动「${it.name}」至 X=${lx}m, Z=${lz}m（点下方保存即可写入项目）。`)
        if (tool === 'furniture') render()
      },
      onMoveStair: moveStair,
      onSelectStair: selectStair,
      onSelectItem: (itemId, rmId) => {
        const own = (project.items || []).some(x => x.id === itemId)
        if (!own) notify('这是房间默认整体软装，请先在右侧把它转为独立可编辑件。')
        planItemId = own ? itemId : null
        if (rmId && rmId !== furnitureRoomId) {
          furnitureRoomId = rmId
          room = rmId
        }
        if (tool === 'furniture') render()
      }
    }
    const selRoom = tool === 'lines' ? (mepRoomId || null) : tool === 'furniture' ? (furnitureRoomId || room) : room
    drawPlan($('#plan'), activeDesign(), openRoom, selRoom, tool === 'edit' ? editor.getPlanState() : null, planLevel, mepOverlay, furnitureOverlay)
  }

  /** 只改当前部位的饰面，pick 给出每个房间要用的材质 ID。 */
  function applyFinish(rooms, pick) {
    for (const r of rooms) plans[scheme][r.id][surface] = pick(r)
  }

  function syncControls(planar, calm) {
    const inRoom = room !== null
    const roomName = getRoom(room)?.name || ''
    const show = (visible, ...selectors) => { for (const one of selectors) $(one).hidden = !visible }
    show(inRoom, '#back')
    show(planar, '#plan', '#layers')
    show(!planar, '#view', '#sunlight')
    show(mode === 'real', '#time')
    show(true, '#schemes')
    document.body.classList.toggle('reduce', calm)
    document.body.classList.toggle('plan-active', planar)

    $('#title').textContent = roomName || '空间画布'
    $('#source').textContent = inRoom ? '返回全屋 · Esc' : client ? '客户 · ' + client.name : project.title
    $('#rooms').value = room ?? ''
    $('#levels').value = level ?? ''
    $('#snapshot').disabled = planar
    // 系统已要求减少动态效果时，页面上的开关不能再关掉它。
    $('#reduce').disabled = calmPreferred.matches
    pressed($('#reduce'), calm)

    const groups = { mode, light: lighting, scheme }
    for (const key in groups) for (const b of all(`[data-${key}]`)) pressed(b, b.dataset[key] === groups[key])
    for (const b of all('[data-layer]')) pressed(b, layers[b.dataset.layer])
    $('#kelvin-range').value = kelvin
    $('#kelvin-val').textContent = `${kelvin}K`

    reflectTool(tool, roomName)
    $('#hint').textContent = usageHint({ tool, planar, inRoom, tracing: route !== null })
  }

  const sun = sunPanel({
    home: $('.stage'),
    getSite: () => project.site,
    // 房子只有一个位置，两套方案共用。
    setSite(site) {
      for (const design of [project, other]) if (design) Object.assign(design, { version: 2, site: { ...site } })
      recordIfMutated()
      syncHistoryUI()
    },
    changed() {
      pressed($('#sunlight'), sun.on)
      document.body.classList.toggle('sunny', sun.on)
      scene?.update({ sunlight: sun.value() })
    }
  })
  $('#sunlight').onclick = () => {
    sun.toggle()
    if (sun.on && !project.site) notify('先选城市，再核对平面上方的朝向，日照才准确。')
  }

  const toolPanels = {
    review: () => reviewPanel(),
    edit() {
      editor.renderPanel(panel)
      panel.prepend(button('框选与批量编辑',()=>batchDialog(project,commitStudio,level),'full'),
        button('弧墙、落地窗与楼板洞口',()=>geometryDialog(project,commitStudio,room),'full'),
        button('一键对齐共墙洞口',()=>repairDialog(project,commitStudio),'full'))
    },
    calibrate: () => calibratePanel(),
    cad: () => cadPanel(),
    blender: () => blenderPanel(),
    photo: () => photo.draw(panel),
    render: () => renderPanel(),
    finish: () => finishPanel(),
    furniture: () => furniturePanel(),
    lines: () => routesPanel(),
    sheet: () => roomPanel()
  }

  /** 重建侧栏内容，保留滚动位置和键盘焦点。 */
  function refreshPanel() {
    const { material, surface: tab, route: line } = document.activeElement?.dataset ?? {}
    const offset = panel.scrollTop
    panel.replaceChildren()
    toolPanels[tool]?.()
    panel.scrollTop = offset
    const again = [...panel.querySelectorAll('button')].find(({ dataset: d }) =>
      (material && d.material === material) || (tab && d.surface === tab) || (line && d.route === line))
    again?.focus({ preventScroll: true })
  }

  function render() {
    recordIfMutated()
    syncHistoryUI()
    const planar = mode === 'plan'
    const calm = calmPreferred.matches || reduced
    syncControls(planar, calm)
    syncWalkHud()
    refreshPanel()
    if (planar) return drawPlanForCurrentState()
    if (!canRender) return setView('plan')
    if (!scene) {
      try {
        scene = createScene($('#view'), project, {
          onRoom: openRoom,
          onRoomCross: (newRoomId, reason) => {
            const rm = getRoom(newRoomId)
            if (!rm) return
            room = newRoomId
            const lv = roomLevel(rm)
            if (level != null && level !== lv) {
              level = lv
              $('#levels').value = String(lv)
            }
            $('#rooms').value = newRoomId
            $('#title').textContent = rm.name
            $('#source').textContent = '返回全屋 · Esc'
            $('#back').hidden = false
            syncWalkHud()
            const tag = formatLevel(lv)
            if (reason === 'floor-up') notify(`▲ 已步进上楼至：${tag} · ${rm.name}`)
            else if (reason === 'floor-down') notify(`▼ 已步进下楼至：${tag} · ${rm.name}`)
            else if (reason === 'walk') notify(`已步入邻近区域：${tag} · ${rm.name}`)
            else notify(`已切换至：${tag} · ${rm.name}`)
            if (tool === 'finish' || tool === 'sheet') render()
          },
          onLevelStep: delta => {
            const levels = distinctLevels()
            if (levels.length <= 1) return notify('当前项目只有 1 个楼层。')
            const seq = [...levels, null]
            const idx = seq.indexOf(level)
            const nextIdx = (idx + delta + seq.length) % seq.length
            level = seq[nextIdx]
            $('#levels').value = level == null ? '' : String(level)
            if (room && level != null && roomLevel(getRoom(room)) !== level) room = null
            notify(`已切换楼层视图：${level == null ? '全部楼层' : formatLevel(level)}`)
            render()
          },
          onStairSelect: selectStair,
          onStairMove: moveStair,
          onNotice: msg => notify(msg),
          onKeysChange: held => {
            for (const b of all('.wkey')) b.classList.toggle('active', held.has(b.dataset.wkey))
          },
          onError: notify,
          onItemMove: (id, x, z) => {
            const it = (project.items || []).find(i => i.id === id)
            notify(`已拖动「${it?.name || '家具'}」至距西墙 ${x}m · 距北墙 ${z}m（R 旋转 90° · Delete 删除）。`)
            if (tool === 'furniture') render()
          },
          onItemKeyAction: (id, action) => {
            const it = (project.items || []).find(i => i.id === id)
            if (!it) return
            if (action === 'rotate') {
              const cur = it.rotation?.[1] || 0
              it.rotation = [0, Number((cur + Math.PI / 2).toFixed(4)), 0]
              scene?.updateItemTransform(it)
              notify(`已将「${it.name}」顺时针旋转 90°。`)
              if (tool === 'furniture') render()
            } else if (action === 'delete') {
              project.items = project.items.filter(x => x.id !== id)
              notify(`已删除「${it.name}」（可按 Ctrl/Cmd+Z 撤销）。`)
              rebuildSceneNow()
            }
          }
        })
      } catch (error) {
        console.error(error)
        canRender = false
        notify('当前浏览器无法启动三维视图，请检查 WebGL 2。平面仍可用。', true)
        return setView('plan')
      }
    }
    if (sun.on) sun.refresh()
    // Editing always shows the live model.
    const baked = readOnly || ['furniture', 'finish', 'lines', 'edit', 'calibrate', 'cad'].includes(tool) ? null : photo.rooms(project, plans[scheme], historyStack.lastJson, !historyStack.dirty)
    scene.update({ mode, room, lighting, kelvin, ao, finishes: plans[scheme], route, mepRoom: tool === 'lines' ? (mepRoomId || null) : null, reduced: calm, level, dragItems: tool === 'furniture', photo: baked, sunlight: sun.value() })
  }

  syncRoomCatalog()
  $('#levels').onchange = e => {
    level = e.target.value === '' ? null : Number(e.target.value)
    if (room && (level == null || roomLevel(getRoom(room)) !== level)) {
      const inside = mode !== 'plan' && !route && tool !== 'lines'
      room = inside && level != null ? levelEntry(project.rooms, level)?.id ?? null : null
      scope = room || ''
      if (room) furnitureRoomId = room
    }
    e.target.blur()
    render()
  }
  $('#rooms').onchange = e => {
    openRoom(e.target.value)
    e.target.blur()
  }
  $('#back').onclick = wholeHouse
  for (const [id, { opener }] of Object.entries(TOOLS)) $(opener).onclick = () => toggleTool(id)
  $('#workspace-mode').onchange = e => {
    document.body.dataset.workspace = e.target.value
    if (tool) toggleTool(tool)
    if (e.target.value === 'drawing') setView('plan')
  }
  for (const btn of all('[data-layer]')) btn.onclick = () => {
    const key = btn.dataset.layer
    layers[key] = !layers[key]
    render()
  }
  $('#photo').hidden = readOnly
  const moreBtnEl = $('#tools-more-btn'), moreMenuEl = $('#tools-more-menu')
  const closeMoreMenu = () => {
    if (!moreMenuEl || moreMenuEl.hidden) return
    moreMenuEl.hidden = true
    moreBtnEl?.setAttribute('aria-expanded', 'false')
  }
  if (moreBtnEl && moreMenuEl) {
    moreBtnEl.onclick = e => {
      e.stopPropagation()
      const nextOpen = moreMenuEl.hidden
      moreMenuEl.hidden = !nextOpen
      moreBtnEl.setAttribute('aria-expanded', String(nextOpen))
    }
    moreMenuEl.addEventListener('click', () => closeMoreMenu())
    document.addEventListener('click', e => {
      if (!moreMenuEl.hidden && !e.target.closest('.tools-more')) closeMoreMenu()
    })
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMoreMenu() })
  }
  $('#close').onclick = () => toggleTool('')
  $('#undo-btn').onclick = undoAction
  $('#redo-btn').onclick = redoAction
  $('#save-global').onclick = saveGlobalProject
  $('#projects-btn').onclick = openProjectsDialog
  if (client) document.title = client.name + ' · ' + document.title
  $('#clients').hidden = readOnly
  if (!readOnly) {
    const clients = clientsPanel({ el, button, notify, dialog: $('#clients-dialog'), body: $('#clients-body'), badge: $('#clients-badge'), saveText })
    $('#clients').onclick = clients.open
    $('#clients-close').onclick = () => $('#clients-dialog').close()
    clients.remind().catch(() => {})
  }
  $('#projects-close').onclick = () => $('#projects-dialog').close()
  $('#history-btn').onclick = openHistoryDialog
  $('#history-close').onclick = () => $('#history-dialog').close()
  $('#keys-btn').onclick = () => $('#keys-dialog').showModal()
  $('#keys-close').onclick = () => $('#keys-dialog').close()
  for (const b of all('[data-guide]')) b.onclick = () => toggleTool(b.dataset.guide)
  $('#guide-hide').onclick = () => { $('#guide-bar').hidden = true }
  $('#walk-hud-hide').onclick = () => {
    walkHudHidden = true
    try { localStorage.setItem(WALK_HUD_KEY, '1') } catch { /* ignore */ }
    syncWalkHud()
  }
  $('#walk-hud-show').onclick = () => {
    walkHudHidden = false
    try { localStorage.setItem(WALK_HUD_KEY, '0') } catch { /* ignore */ }
    syncWalkHud()
  }
  for (const b of all('.wkey')) {
    const code = b.dataset.wkey
    const stopKey = () => scene?.setWalkKey(code, false)
    b.addEventListener('pointerdown', e => {
      e.preventDefault()
      b.setPointerCapture?.(e.pointerId)
      scene?.setWalkKey(code, true)
    })
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) {
      b.addEventListener(ev, stopKey)
    }
  }
  $('#walk-floor-up').onclick = e => { scene?.stepFloor(1); e.currentTarget.blur() }
  $('#walk-floor-down').onclick = e => { scene?.stepFloor(-1); e.currentTarget.blur() }
  $('#walk-room-prev').onclick = e => { scene?.stepRoom(-1); e.currentTarget.blur() }
  $('#walk-room-next').onclick = e => { scene?.stepRoom(1); e.currentTarget.blur() }
  async function commitExperience(snapshot) {
    if(readOnly||saving) return false
    const next=structuredClone(project)
    try {writeExperience(next,snapshot)} catch(error) {notify(error.message,true);return false}
    next.rooms.forEach(r=>{r.finishes=plans[scheme][r.id]||r.finishes})
    const ok=await persistProject(next)
    if(ok) {
      historyStack.undo.push(historyStack.lastJson)
      if(historyStack.undo.length>40) historyStack.undo.shift()
      historyStack.redo.length=0
      project=next
      historyStack.lastJson=captureSnapshot()
      syncHistoryUI()
      document.querySelector('dialog.rc-tour')?.addEventListener('close',()=>{
        if(project===next) rebuildSceneNow()
      },{once:true})
    }
    return ok
  }
  $('#photo-walk').onclick=()=>launchWalk('high')
  $('#experience').onclick=()=>launchWalk(project.render?.walkQuality)
  function launchWalk(quality){
    if(!project.rooms.length) return notify('请先绘制房间')
    const id=room||levelEntry(project.rooms,level??1)?.id||project.rooms[0].id
    setView('real')
    tool=''
    openRoom(id)
    scene?.startExperience(id,scheme,readOnly?null:commitExperience,quality,sun)
  }
  $('#walk-enter-toggle').onclick = e => {
    e.currentTarget.blur()
    if (room) return wholeHouse()
    const preferred = levelEntry(project.rooms, level)
    if (preferred) openRoom(preferred.id)
  }
  $('#reduce').onclick = () => {
    reduced = !reduced
    render()
  }
  for (const tab of all('[data-mode]')) tab.onclick = () => setView(tab.dataset.mode)
  for (const b of all('[data-light]')) b.onclick = () => {
    lighting = normalizeLightMode(b.dataset.light)
    project.version = 2
    project.lighting = lighting
    project.kelvin = kelvin
    render()
  }
  const applyKelvinLive = (nextK, commit = false) => {
    kelvin = Math.max(2000, Math.min(6500, Math.round(Number(nextK) / 100) * 100))
    const kRange = $('#kelvin-range'), kVal = $('#kelvin-val')
    if (kRange) kRange.value = String(kelvin)
    if (kVal) kVal.textContent = kelvin + 'K'
    scene?.update({ mode, room, lighting, kelvin, ao, finishes: plans[scheme], route, mepRoom: tool === 'lines' ? (mepRoomId || null) : null, reduced: calmPreferred.matches || reduced, level, dragItems: tool === 'furniture' })
    if (commit) {
      project.version = 2
      project.lighting = lighting
      project.kelvin = kelvin
      recordIfMutated()
      syncHistoryUI()
    }
  }
  const kelvinRange = $('#kelvin-range'), kelvinVal = $('#kelvin-val'), kelvinBox = $('.kelvin-box')
  if (kelvinRange) {
    kelvinRange.oninput = e => applyKelvinLive(e.target.value, false)
    kelvinRange.onchange = e => applyKelvinLive(e.target.value, true)
  }
  if (kelvinVal) {
    const kelvinPresets = [2700, 3000, 3500, 4000, 5500]
    kelvinVal.onclick = () => {
      const next = kelvinPresets.find(v => v > kelvin) ?? kelvinPresets[0]
      applyKelvinLive(next, true)
      notify(`色温已切换为 ${next}K（可拖动滑块或悬停滚轮 2000K–6500K 自由调节）。`)
    }
  }
  if (kelvinBox) {
    kelvinBox.addEventListener('wheel', e => {
      e.preventDefault()
      const step = e.deltaY < 0 ? 100 : -100
      applyKelvinLive(kelvin + step, true)
    }, { passive: false })
  }
  for (const b of all('[data-scheme]')) b.onclick = () => {
    if (scheme === b.dataset.scheme) return
    if (saving || aiPlanState.mepBusy || aiPlanState.furnBusy || blenderBusy) return notify('当前方案任务进行中，请在任务完成后再切换。')
    if (!project.rooms.length) return notify('请完成当前户型后再切换。')
    const cam = mode !== 'plan' && room && scene?.captureCamera()
    const current = structuredClone(activeDesign())
    project = other
    lighting = normalizeLightMode(project.lighting)
    kelvin = resolveKelvin(project)
    other = current
    scheme = b.dataset.scheme
    base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
    plans.A = structuredClone(base)
    plans.B = structuredClone(base)
    editor.reset(true)
    Object.assign(calState, { overall:{ width:'', depth:'' }, floors:{}, rooms:{}, filterLevel:'', recomputeMep:false })
    Object.assign(renderOpts, {
      backend:project.render?.backend || 'local-metal', camera:project.cameras?.[0]?.id || '',
      engine:project.render?.engine || 'cycles', resolution:(project.render?.resolution || [1280,720]).join('x'),
      samples:project.render?.samples || 64, denoise:project.render?.denoise !== false, projection:'perspective'
    })
    qaState = { busy:false, result:null, error:'' }
    Object.assign(aiPlanState, { mepNotes:[], furnNotes:[], mepSource:'', furnSource:'' })
    cadOpts.elevationRoomId = ''
    cadOpts.level = ''
    route = null
    accentWallIdx = ''
    calState.preview = null
    syncRoomCatalog()
    if (!getRoom(furnitureRoomId)) furnitureRoomId = project.rooms[0]?.id || ''
    if (!room && tool === 'sheet') tool = ''
    rebuildSceneNow()
    if (room && cam) scene?.jumpToCamera(cam)
  }
  const picture = $('#picture')
  const [shot, saveShot] = [$('#picture img'), $('#save')]
  $('#snapshot').onclick = () => {
    let image
    try { image = scene.snapshot() } catch { return notify('三维画面还没准备好，请稍后再取景。') }
    shot.src = image
    Object.assign(saveShot, { href: image, download: 'villa-view.png' })
    picture.showModal()
  }
  $('#cancel').onclick = () => picture.close()
  // 图片以 data: 地址存在属性里，关闭后清掉以释放内存。
  picture.addEventListener('close', () => {
    shot.removeAttribute('src')
    saveShot.removeAttribute('href')
  })
  addEventListener('keydown', e => {
    if (document.querySelector('dialog.study[open]')) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault()
      saveGlobalProject()
      return
    }
    const tag = document.activeElement?.tagName
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    if (mod && !typing && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) redoAction()
      else undoAction()
      return
    }
    if (mod && !typing && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      redoAction()
      return
    }
    if (!typing && !mod && mode === 'plan' && e.key.toLowerCase() === 'm' && !e.repeat && !e.altKey) {
      if (planCommand($('#plan'), 'toggle')) { e.preventDefault(); return }
    }
    if (!typing && mode === 'plan' && tool === 'furniture' && planItemId) {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return planItemAction('delete', planItemId) }
      if (!mod && e.key.toLowerCase() === 'r') { e.preventDefault(); return planItemAction(e.shiftKey ? 'rotate-ccw' : 'rotate', planItemId) }
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); return planItemAction('duplicate', planItemId) }
    }
    if (!typing && e.key === '?') {
      e.preventDefault()
      const kd = $('#keys-dialog')
      if (kd) kd.open ? kd.close() : kd.showModal()
      return
    }
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || picture.open || $('#cad-dialog')?.open || $('#history-dialog')?.open || $('#projects-dialog')?.open || $('#keys-dialog')?.open || $('#brief-dialog')?.open) return
    if (tool === 'edit' && editor.isBusy()) return editor.cancelActive()
    if (mode === 'plan' && planCommand($('#plan'), 'cancel')) return
    if (mode === 'plan' && tool === 'furniture' && planItemId) { planItemId = null; return render() }
    if (tool === 'edit' || !room) {
      if (tool) toggleTool('')
    } else wholeHouse()
  })
  window.addEventListener('beforeunload', e => {
    if (!historyStack.dirty) return
    e.preventDefault()
    e.returnValue = ''
  })
  calmPreferred.addEventListener('change', render)
  // 页面进入往返缓存时会保留场景，只有真正离开才释放显存。
  addEventListener('pagehide', ({ persisted }) => { if (!persisted) scene?.dispose() })
  document.body.dataset.source = source
  notify('')
  checkLocalDraftOnBoot()
  // 直达链接，例如 #level=1&room=hall&mode=plan。只接受当前项目中存在的楼层与房间
  function openLink() {
    const link = new URLSearchParams(location.hash.slice(1))
    const lv = Number(link.get('level')), target = getRoom(link.get('room'))
    if (['plan', 'model', 'real'].includes(link.get('mode'))) mode = link.get('mode')
    if (link.has('level') && distinctLevels().includes(lv)) {
      level = lv
      room = null
    }
    if (target) {
      room = target.id
      level = roomLevel(target)
    }
  }
  openLink()
  window.addEventListener('hashchange', () => { openLink(); render() })
  render()
  watchExternal()
}

async function boot() {
  const response = await fetch('/api/project')
  if (!response.ok) throw new Error(`项目接口返回 ${response.status}`)
  const { headers } = response
  start({ ...await response.json(), readOnly: headers.get('X-Room-Read-Only') === '1', revision: headers.get('X-Room-Revision') })
}
boot().catch(error => {
  console.error(error)
  notify('空间加载失败，请运行 npm run check 检查本地数据。', true)
})
