import { resolveWalls, optimizePlacement } from './design.js'
import { decomposeDefaultFurniture } from './furnish.js'
import { formatLevel, roomArea, roomBounds, roomLevel } from './geometry.js'
import { loadCloudConfig } from './render/config.js'
import { validateProject } from './validate.js'

const round2 = v => Number(Number(v).toFixed(2))

function extractJsonBlock(text) {
  const trimmed = String(text || '').trim()
  try { return JSON.parse(trimmed) } catch { /* continue */ }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) return JSON.parse(fenced[1].trim())
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}')
  if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
  throw new Error('大模型未返回合法的 JSON 家具布局。')
}

const CATALOG = {
  sofa: { name: '米白羊羔绒模块化沙发', size: [2.5, 0.82, 0.98] },
  chair_sofa: { name: '意式休闲单人沙发', size: [1.05, 0.80, 0.92] },
  coffee: { name: '鱼肚白双拼圆茶几', size: [1.15, 0.36, 1.05] },
  dining: { name: '奢石六人餐桌椅组', size: [2.05, 0.76, 0.98] },
  bed: { name: '意式软包双人床', size: [2.02, 1.08, 2.12] },
  nightstand: { name: '胡桃木床头柜', size: [0.54, 0.52, 0.44] },
  tv: { name: '胡桃木悬浮电视柜', size: [2.35, 0.48, 0.45] },
  desk: { name: '意式胡桃木书桌', size: [1.75, 0.76, 0.78] },
  wardrobe: { name: '高定胡桃木衣柜', size: [1.95, 2.35, 0.58] },
  bookshelf: { name: '整墙胡桃木书柜', size: [2.10, 2.35, 0.42] },
  cabinet: { name: '意式胡桃木边柜', size: [1.45, 0.90, 0.46] },
  island: { name: '鱼肚白瀑布中岛台', size: [1.85, 0.90, 0.88] },
  vanity: { name: '悬空石材浴室台盆', size: [1.25, 0.84, 0.52] },
  tub: { name: '椭圆独立浴缸', size: [1.60, 0.58, 0.78] },
  lamp: { name: '香槟金球形落地灯', size: [0.36, 1.68, 0.36] },
  plant: { name: '橄榄景树石盆栽', size: [0.85, 1.78, 0.85] }
}

/**
 * 确定性房间边界限位与轻度防碰撞排布器：
 * 确保 AI 或本地规则产出的每件家具尺寸不超墙、旋转后不穿出墙体，且相互之间不完全重叠。
 */
function placeFurnitureSafely(room, specs, existingIds = new Set()) {
  const b = roomBounds(room)
  const w = b.width, d = b.depth, h = room.height || 2.8
  const used = new Set(existingIds)
  const slug = String(room.id || 'rm').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'rm'
  const placed = []

  for (let idx = 0; idx < specs.length; idx++) {
    const sp = specs[idx]
    const base = CATALOG[sp.key] || { name: sp.name || '定制家具', size: [1.0, 0.8, 0.9] }
    const rawSize = Array.isArray(sp.size) && sp.size.length === 3 ? sp.size.map(Number) : base.size
    const sw = round2(Math.max(0.28, Math.min(w - 0.28, Number.isFinite(rawSize[0]) ? rawSize[0] : base.size[0])))
    const sh = round2(Math.max(0.25, Math.min(h - 0.12, Number.isFinite(rawSize[1]) ? rawSize[1] : base.size[1])))
    const sd = round2(Math.max(0.28, Math.min(d - 0.28, Number.isFinite(rawSize[2]) ? rawSize[2] : base.size[2])))

    const yawDeg = Number.isFinite(Number(sp.yawDeg)) ? Number(sp.yawDeg) : 0
    const rotRad = Number(((yawDeg * Math.PI) / 180).toFixed(4))
    const halfX = Math.min(w * 0.46, (Math.abs(Math.cos(rotRad)) * sw + Math.abs(Math.sin(rotRad)) * sd) * 0.5 + 0.06)
    const halfZ = Math.min(d * 0.46, (Math.abs(Math.sin(rotRad)) * sw + Math.abs(Math.cos(rotRad)) * sd) * 0.5 + 0.06)

    let lx = Number.isFinite(Number(sp.x)) ? Number(sp.x) : w * (Number.isFinite(Number(sp.xRatio)) ? Number(sp.xRatio) : 0.5)
    let lz = Number.isFinite(Number(sp.z)) ? Number(sp.z) : d * (Number.isFinite(Number(sp.zRatio)) ? Number(sp.zRatio) : 0.5)
    lx = Math.max(halfX, Math.min(w - halfX, lx))
    lz = Math.max(halfZ, Math.min(d - halfZ, lz))

    // 简单二维包围盒分离，避免两件家具完全叠在同一坐标
    for (let attempt = 0; attempt < 6; attempt++) {
      const hit = placed.find(p => Math.abs(p.lx - lx) < (p.halfX + halfX) * 0.72 && Math.abs(p.lz - lz) < (p.halfZ + halfZ) * 0.72)
      if (!hit) break
      const dx = lx >= hit.lx ? 1 : -1
      const dz = lz >= hit.lz ? 1 : -1
      lx = Math.max(halfX, Math.min(w - halfX, lx + dx * 0.45))
      lz = Math.max(halfZ, Math.min(d - halfZ, lz + dz * 0.45))
    }

    const safeKey = String(sp.key || 'furn').replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'furn'
    let n = 1
    let id = `ai_${slug}_${safeKey}_${n}`
    while (used.has(id)) { n++; id = `ai_${slug}_${safeKey}_${n}` }
    used.add(id)

    placed.push({ lx, lz, halfX, halfZ })
    specs[idx]._item = {
      id,
      name: String(sp.name || base.name).trim().slice(0, 60),
      room: room.id,
      position: [round2(lx), 0, round2(lz)],
      rotation: [0, rotRad, 0],
      scale: [1, 1, 1],
      size: [sw, sh, sd],
      source: 'procedural'
    }
  }
  return specs.map(s => s._item).filter(Boolean)
}

/** 本地中文软装布局语义解析器（离线或无 API Key 时自动接管）。 */
export function parseLocalFurnitureBrief(room, brief = '', existingIds = new Set()) {
  const text = String(brief || '').trim()
  const baseItems = decomposeDefaultFurniture(room, existingIds)
  if (!text) return { items: baseItems, notes: ['已按当前房间功能生成标准意式轻奢布局。'] }

  const b = roomBounds(room)
  const specs = baseItems.map(it => ({
    key: it.id.split('_').slice(-2, -1)[0] || 'furn',
    name: it.name,
    size: it.size,
    x: it.position[0],
    z: it.position[2],
    yawDeg: Math.round(((it.rotation?.[1] || 0) * 180) / Math.PI)
  }))
  const notes = []

  // 朝向微调指令（如“床靠东墙”、“床靠西墙”、“沙发靠东墙”）
  if (/床.*靠东墙|靠东墙.*床/.test(text)) {
    const bed = specs.find(s => /床/.test(s.name) && !/床头柜/.test(s.name))
    if (bed) { bed.x = b.width * 0.66; bed.z = b.depth * 0.48; bed.yawDeg = -90; notes.push('已将双人床调整为靠东墙横向摆放（面向西侧）。') }
  } else if (/床.*靠西墙|靠西墙.*床/.test(text)) {
    const bed = specs.find(s => /床/.test(s.name) && !/床头柜/.test(s.name))
    if (bed) { bed.x = b.width * 0.34; bed.z = b.depth * 0.48; bed.yawDeg = 90; notes.push('已将双人床调整为靠西墙横向摆放（面向东侧）。') }
  }

  // 按需增补家具
  const hasType = rx => specs.some(s => rx.test(s.name))
  if (/书桌|梳妆台|办公桌/.test(text) && !hasType(/书桌|梳妆台/)) {
    const isDouble = /双人.*书桌|大书桌/.test(text)
    specs.push({
      key: 'desk', name: isDouble ? '意式双人胡桃木大书桌' : '意式胡桃木书桌',
      size: isDouble ? [2.2, 0.76, 0.82] : [1.55, 0.76, 0.72], xRatio: 0.25, zRatio: 0.76, yawDeg: 0
    })
    notes.push(`已增配${isDouble ? '双人办公大书桌' : '独立书桌/梳妆台'}。`)
  }
  if (/书柜|书墙|展示柜|酒柜/.test(text) && !hasType(/书柜|展示柜|酒柜/)) {
    specs.push({
      key: 'bookshelf', name: /酒柜/.test(text) ? '高定胡桃木玻璃酒柜' : '整墙胡桃木书柜',
      size: [2.1, 2.35, 0.45], xRatio: 0.5, zRatio: 0.14, yawDeg: 0
    })
    notes.push('已沿实墙增配通顶定制柜体。')
  }
  if (/单人椅|休闲椅|贵妃椅|懒人沙发|午休沙发/.test(text) && !hasType(/单人沙发|休闲椅/)) {
    specs.push({
      key: 'chair_sofa', name: '意式休闲单人沙发',
      size: [1.05, 0.80, 0.92], xRatio: 0.78, zRatio: 0.74, yawDeg: -135
    })
    notes.push('已在采光角增设意式休闲单人沙发。')
  }
  if (/8人餐桌|八人餐桌|大餐桌/.test(text)) {
    const din = specs.find(s => /餐桌/.test(s.name))
    if (din) { din.name = '奢石八人大餐桌椅组'; din.size = [2.45, 0.76, 1.05] }
    else specs.push({ key: 'dining', name: '奢石八人大餐桌椅组', size: [2.45, 0.76, 1.05], xRatio: 0.62, zRatio: 0.45, yawDeg: 90 })
    notes.push('已升级为 2.45m 奢石八人大餐桌。')
  }
  if (/电视柜|影音柜/.test(text) && !hasType(/电视柜/)) {
    specs.push({ key: 'tv', name: '胡桃木悬浮电视柜', size: [2.2, 0.48, 0.45], xRatio: 0.5, zRatio: 0.88, yawDeg: 180 })
  }
  if (/岛台|中岛|吧台/.test(text) && !hasType(/岛台|中岛/)) {
    specs.push({ key: 'island', name: '鱼肚白瀑布中岛台', size: [1.85, 0.90, 0.88], xRatio: 0.45, zRatio: 0.32, yawDeg: 0 })
  }
  if (/落地灯|氛围灯/.test(text) && !hasType(/落地灯/)) {
    specs.push({ key: 'lamp', name: '香槟金球形落地灯', size: [0.36, 1.68, 0.36], xRatio: 0.84, zRatio: 0.25, yawDeg: 0 })
  }
  if (/绿植|橄榄|盆栽|龟背竹/.test(text) && !hasType(/绿植|橄榄|盆栽/)) {
    specs.push({ key: 'plant', name: '橄榄景树石盆栽', size: [0.85, 1.78, 0.85], xRatio: 0.18, zRatio: 0.82, yawDeg: 0 })
  }
  if (/不要电视|去电视|取消电视/.test(text)) {
    const idx = specs.findIndex(s => /电视/.test(s.name))
    if (idx >= 0) { specs.splice(idx, 1); notes.push('已按需求移除电视柜。') }
  }
  if (!notes.length) notes.push('已结合空间比例与需求生成可单独拖移、缩放的独立软装方案。')

  return { items: placeFurnitureSafely(room, specs, existingIds), notes }
}

const FURN_AI_PROMPT = `你是顶级意式轻奢室内软装设计师。请根据给定房间的精确尺寸（单位米，房间局部坐标 X∈[0,width] 向东、Z∈[0,depth] 向南）以及门窗开口位置，按照业主的个性化软装需求，规划合理、动线流畅、不挡门窗的独立家具清单。
仅返回合法 JSON，格式如下：
{
  "items": [
    {
      "key": "sofa" | "chair_sofa" | "coffee" | "dining" | "bed" | "nightstand" | "tv" | "desk" | "wardrobe" | "bookshelf" | "cabinet" | "island" | "vanity" | "tub" | "lamp" | "plant",
      "name": "中文家具名称（请包含对应品类关键词，如 沙发/床/床头柜/茶几/餐桌/电视柜/书桌/衣柜/边柜/中岛台/落地灯/绿植）",
      "size": [宽m, 高m, 深m],
      "xRatio": 0.5,
      "zRatio": 0.4,
      "yawDeg": 0
    }
  ],
  "notes": ["动线与软装布局说明 1", "软装配色与尺寸建议 2"]
}
约定：yawDeg=0 表示家具正面朝南(+Z)，90 表示朝东(+X)，-90 表示朝西(-X)，180 表示朝北(-Z)。`

export async function planFurnitureWithAI({ root, project, roomId, brief = '', preferAI = true }) {
  const room = resolveWalls(project).rooms.find(r => r.id === roomId)
  if (!room) throw Object.assign(new Error('未找到目标房间。'), { status: 400 })
  const b = roomBounds(room)
  const existingOtherIds = new Set((project.items || []).filter(it => it.room !== room.id).map(it => it.id))
  const cleanBrief = String(brief || '').trim()

  let items = []
  let notes = []
  let source = 'local-nlp'
  let modelUsed = 'local-furniture-nlp'
  let warning = null

  const cfg = root ? await loadCloudConfig({ root }).catch(() => ({})) : {}
  const canCallAI = Boolean(preferAI && cleanBrief && cfg.visionApiKey)

  if (canCallAI) {
    const roomInfo = {
      id: room.id,
      name: room.name,
      kind: room.kind,
      level: formatLevel(roomLevel(room)),
      widthM: round2(b.width),
      depthM: round2(b.depth),
      heightM: round2(room.height),
      areaM2: round2(roomArea(room)),
      openings: (room.openings || []).map(o => ({ kind: o.kind, wall: o.wall, offset: o.offset, width: o.width }))
    }
    const userPrompt = `房间尺寸与开口信息：\n${JSON.stringify(roomInfo)}\n\n业主软装布局需求：\n${cleanBrief}`

    try {
      let rawText = ''
      if (cfg.visionProvider === 'openai') {
        const baseUrl = (cfg.visionBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
        modelUsed = cfg.visionModel || 'gpt-4o-mini'
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.visionApiKey },
          body: JSON.stringify({
            model: modelUsed,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: FURN_AI_PROMPT },
              { role: 'user', content: userPrompt }
            ]
          })
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error?.message || `HTTP ${res.status}`)
        rawText = body.choices?.[0]?.message?.content || ''
        source = 'openai'
      } else {
        modelUsed = cfg.visionModel || 'gemini-2.5-flash'
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelUsed)}:generateContent?key=${encodeURIComponent(cfg.visionApiKey)}`
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: FURN_AI_PROMPT + '\n\n' + userPrompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.25 }
          })
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error?.message || `HTTP ${res.status}`)
        rawText = body.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''
        source = 'gemini'
      }
      const parsed = extractJsonBlock(rawText)
      const rawSpecs = Array.isArray(parsed?.items) ? parsed.items.slice(0, 14) : []
      if (!rawSpecs.length) throw new Error('模型未返回有效家具项')
      items = placeFurnitureSafely(room, rawSpecs, existingOtherIds)
      notes = (Array.isArray(parsed?.notes) ? parsed.notes : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 6)
    } catch (err) {
      warning = `AI 接口暂不可用（${err.message || '网络异常'}），已切换本地智能软装引擎完成布局。`
      const fallback = parseLocalFurnitureBrief(room, cleanBrief, existingOtherIds)
      items = fallback.items
      notes = fallback.notes
      source = 'local-nlp'
      modelUsed = 'local-furniture-nlp'
    }
  } else {
    const local = parseLocalFurnitureBrief(room, cleanBrief, existingOtherIds)
    items = local.items
    notes = local.notes
  }

  const requested = cleanBrief.match(/双人床|床头柜|沙发|书桌|衣柜|单人|休闲|绿植|橄榄|落地灯|餐桌|茶几|电视柜/g) || []
  const optimized = optimizePlacement(room, items, .8, it => {
    if (it.size[0]*it.size[2] >= 3) return 2
    return requested.some(word => it.name.includes(word)) ? 1 : 0
  })
  items = optimized.items
  notes.push(...optimized.notes)
  if (!items.length) throw Object.assign(new Error('没有足够的空间放置这些家具，请减少件数或调整尺寸。'), {status:400})

  // 验证合并后的项目结构完全合规
  const candidate = {
    ...project,
    version: 2,
    rooms: project.rooms.map(r => r.id === room.id ? { ...r, customFurnished: true } : r),
    items: [...(project.items || []).filter(it => it.room !== room.id), ...items]
  }
  validateProject(candidate)

  return {
    ok: true,
    source,
    model: modelUsed,
    warning,
    roomId: room.id,
    roomName: room.name,
    count: items.length,
    items,
    notes
  }
}
