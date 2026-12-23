import { createRenderManager } from '../src/render/manager.js'
import { packDesign, unpackDesign } from '../src/design.js'
import { roomContour, roomElevation, roomLevel } from '../src/geometry.js'
import { auditProject } from '../src/studio.js'
import { validateProject } from '../src/validate.js'
import { keepSessionBackup, loadProject, savePrivateProject } from '../server.mjs'

const measured = r => JSON.stringify([roomContour(r), r.height, roomElevation(r), roomLevel(r), r.openings || [], r.openWalls || [], r.voids || []])

// Locked measurements stay fixed no matter which tool or engine proposed the change.
function guardLocks(before, after) {
  for (const room of before.rooms) {
    if (!room.geometryLocked) continue
    const next = after.rooms.find(r => r.id === room.id)
    if (!next) throw Error('「' + room.name + '」实测尺寸已锁定，不能删除。')
    if (measured(room) !== measured(next)) {
      throw Error('「' + room.name + '」实测尺寸已锁定。请先与用户确认，再单独调用 rc_edit_room 以 locked=false 解锁。')
    }
  }
}

/** 为校验错误中的数组下标补上 ID 与名称，方便智能体定位并修正。 */
function explain(error, project) {
  let message = String(error?.message || error)
  message = message.replace(/\b(rooms|items|materials|walls|routes|links|cameras)\[(\d+)\](?:\.(openings|voids)\[(\d+)\])?/g, (text, list, i, nested, j) => {
    const row = project?.[list]?.[i]
    if (!row) return text
    const child = nested && row[nested]?.[j]
    return text + '（' + [row.name, row.id].filter(Boolean).join(' ') + (child ? ' / ' + child.id : '') + '）'
  })
  if (/共墙洞口冲突|洞口超出邻室/.test(message)) message += '。共墙门窗只需在一侧记录，可用 rc_batch_geometry 的 align_shared 合并。'
  if (/routes\[/.test(message)) message += '。请先用 rc_plan_mep 调整或删除相关线路。'
  if (/开口超出所在墙段|洞口所在墙面缺失/.test(message)) message += '。请先用 rc_edit_opening 调整或删除该墙门窗。'
  return Object.assign(new Error(message), { code: error?.code })
}

export function createStore({ root, example = false }) {
  const read = () => loadProject({ root, example })
  const renders = createRenderManager({ root })
  let sessionBackup = null
  let queue = Promise.resolve()
  const exclusive = task => {
    const run = queue.then(task, task)
    queue = run.catch(() => {})
    return run
  }

  async function persist(project, expectedRevision) {
    sessionBackup ??= await keepSessionBackup({ root })
    return savePrivateProject(project, { root, expectedRevision })
  }

  async function view(scheme) {
    const loaded = await read()
    const design = { ...unpackDesign(loaded.project), compared: Boolean(loaded.project.comparison) }
    const project = !scheme || scheme === design.scheme ? design.project : design.other
    return { ...loaded, full: loaded.project, design, project, scheme: scheme || design.scheme }
  }

  /**
   * 深拷贝 → 变更 → 严格校验 → 备份 → 原子写入。任何一步抛错都不触碰磁盘。
   * edit(draft) 修改 draft.project（或整体替换），返回附加结果。磁盘版本在此期间变化时，基于最新版本重新执行。
   */
  const transact = (edit, { scheme, dryRun = false } = {}) => exclusive(async () => {
    for (let attempt = 0; ; attempt++) {
      const loaded = await read()
      const before = structuredClone(loaded.project)
      const compared = Boolean(before.comparison)
      const design = unpackDesign(structuredClone(loaded.project))
      const target = scheme || design.scheme
      const slot = target === design.scheme ? 'project' : 'other'
      const draft = {
        design,
        scheme: target,
        compare: compared || slot === 'other',
        get project() { return design[slot] },
        set project(value) { design[slot] = value }
      }
      const original = structuredClone(draft.project)
      let detail, next
      try {
        detail = await edit(draft) || {}
        if (JSON.stringify(draft.project) !== JSON.stringify(original)) draft.project.version = 2
        next = draft.compare ? packDesign(design.project, design.scheme, design.other) : design.project
        guardLocks(original, draft.whole ? original : draft.project)
        validateProject(next)
      } catch (error) {
        throw explain(error, draft.project)
      }
      const changed = JSON.stringify(next) !== JSON.stringify(before)
      const names = new Map(draft.project.rooms.map(r => [r.id, r.name]))
      const known = draft.whole || new Set(auditProject(original).critical.map(i => i.room + i.text))
      const newRisks = draft.whole ? [] : auditProject(draft.project).critical.filter(i => !known.has(i.room + i.text))
        .map(i => (names.get(i.room) || '全屋') + ' · ' + i.text)
      const outcome = { changed, scheme: draft.scheme, ...detail, ...(newRisks.length ? { newRisks: newRisks.slice(0, 20), newRiskCount: newRisks.length } : {}) }
      if (example) return { saved: false, readOnly: true, note: '只读示例，变更已通过校验但未写盘，也不会带入下一次调用。', ...outcome }
      if (dryRun) return { saved: false, dryRun: true, ...outcome }
      if (!changed) return { saved: false, note: '内容没有变化。', ...outcome, revision: loaded.revision }
      try {
        const saved = await persist(next, loaded.revision)
        return { saved: true, ...outcome, revision: saved.revision, ...(loaded.source === 'example' ? { note: '尚无个人项目，已由虚构示例创建 private/project.json。' } : {}) }
      } catch (error) {
        if (error.code === 'REVISION_CONFLICT' && attempt < 10) continue
        throw explain(error, next)
      }
    }
  })

  /** 用方案库或备份整体替换当前项目。当前文件损坏时也可执行，以便恢复。 */
  const replace = load => exclusive(async () => {
    writable()
    sessionBackup ??= await keepSessionBackup({ root })
    const revision = await read().then(r => r.revision, () => null)
    return load({ root, expectedRevision: revision })
  })

  function writable() {
    if (example) throw Error('当前为只读示例模式，此操作不可用。请不带 --example / --tour 启动 MCP Server。')
  }

  return { root, example, view, transact, replace, writable, renders, exclusive, get sessionBackup() { return sessionBackup } }
}
