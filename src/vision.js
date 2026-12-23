import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  EPS, contourBounds, isSimplePolygon, openingSill, polygonsOverlap,
  roomArea, roomBounds, roomContour, roomElevation, roomLevel, roomsVerticallyOverlap, roomWalls
} from './geometry.js'
import { loadCloudConfig } from './render/config.js'

const allowedImageExt = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const mimeByExt = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const validKinds = new Set(['parlor', 'kitchen', 'studio', 'library', 'empty', 'kitchen', 'bath', 'stair', 'courtyard', 'terrace', 'open_hall'])

function safeId(raw, fallback, used) {
  let id = String(raw || '').replace(/[^a-z0-9_-]+/gi, '_').replace(/^[^a-z]+/i, '').slice(0, 40)
  if (!id) id = fallback
  let candidate = id
  let n = 2
  while (used.has(candidate)) candidate = `${id.slice(0, 36)}_${n++}`
  used.add(candidate)
  return candidate
}

function defaultFinishes(materials) {
  const pick = surface => materials?.find(m => m.surface === surface)?.id
  return {
    floor: pick('floor') || 'teak',
    wall: pick('wall') || 'ivory',
    wood: pick('wood') || 'walnut'
  }
}

/**
 * 确定性尺寸与几何一致性审计器：
 * 1. 核验图中标称面积（statedArea）与几何计算面积的偏差；
 * 2. 核验图中总宽/总深标注与各楼层实际房间总包络跨度的偏差；
 * 3. 核验异常房间尺寸、估算层高、异常门窗宽/高及越界开口；
 * 4. 核验同高度层房间是否重叠，输出带 roomId 的可执行人工复核清单。
 */
export function auditFloorplanData(extracted, { materials = null } = {}) {
  const warnings = []
  const usedRoomIds = new Set()
  const rawRooms = Array.isArray(extracted?.rooms) ? extracted.rooms : []
  const annotations = Array.isArray(extracted?.annotations) ? extracted.annotations : []
  const finishesFallback = defaultFinishes(materials)

  for (const note of extracted?.warnings || []) {
    if (typeof note === 'string' && note.trim()) {
      warnings.push({ severity: 'info', roomId: null, code: 'model_note', message: note.trim() })
    }
  }

  const normalizedRooms = []
  for (let i = 0; i < rawRooms.length; i++) {
    const raw = rawRooms[i]
    if (!raw || typeof raw !== 'object') continue
    const id = safeId(raw.id, 'room_' + (i + 1), usedRoomIds)
    const name = String(raw.name || ('空间 ' + (i + 1))).trim().slice(0, 80) || ('空间 ' + (i + 1))
    const kind = validKinds.has(raw.kind) ? raw.kind : 'empty'
    const level = Number.isInteger(raw.level) && raw.level !== 0 && raw.level >= -5 && raw.level <= 50 ? raw.level : 1
    const elevation = Number.isFinite(raw.elevation) ? Number(raw.elevation.toFixed(3)) : (level > 1 ? (level - 1) * 3 : level < 0 ? level * 3 : 0)
    let height = Number.isFinite(raw.height) ? Number(raw.height.toFixed(3)) : 2.8
    if (height < 1 || height > 20) {
      warnings.push({
        severity: 'warning', roomId: id, code: 'abnormal_height',
        message: `「${name}」识别层高 ${height} m 超出常见范围（1–20 m），已暂调整为 2.8 m，请人工核对。`
      })
      height = 2.8
    }

    let contour
    if (Array.isArray(raw.contour) && raw.contour.length >= 3) {
      contour = raw.contour
        .filter(p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([x, z]) => [Number(x.toFixed(3)), Number(z.toFixed(3))])
    } else if ([raw.x, raw.z, raw.width, raw.depth].every(Number.isFinite)) {
      const x = Number(raw.x.toFixed(3)), z = Number(raw.z.toFixed(3))
      const w = Number(raw.width.toFixed(3)), d = Number(raw.depth.toFixed(3))
      contour = [[x, z], [Number((x + w).toFixed(3)), z], [Number((x + w).toFixed(3)), Number((z + d).toFixed(3))], [x, Number((z + d).toFixed(3))]]
    }

    if (!contour || contour.length < 3 || !isSimplePolygon(contour, EPS)) {
      warnings.push({
        severity: 'error', roomId: null, code: 'invalid_polygon',
        message: `「${name}」识别出的多边形轮廓存在自交或点数不足，已跳过，请在 2D 编辑器手动补画。`
      })
      continue
    }

    const box = contourBounds(contour)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100) {
      warnings.push({
        severity: 'error', roomId: null, code: 'out_of_bounds_room',
        message: `「${name}」尺寸（${box.width.toFixed(2)}×${box.depth.toFixed(2)} m）超出有效范围，请人工检查比例尺。`
      })
      continue
    }

    if (box.width < 0.8 || box.depth < 0.8) {
      warnings.push({
        severity: 'warning', roomId: id, code: 'narrow_room',
        message: `「${name}」净宽或进深小于 0.8 m（${box.width.toFixed(2)}×${box.depth.toFixed(2)} m），请确认是否存在识图误差。`
      })
    }

    const roomObj = {
      id,
      name,
      kind,
      level,
      elevation,
      height,
      contour,
      finishes: raw.finishes && raw.finishes.floor && raw.finishes.wall && raw.finishes.wood
        ? raw.finishes
        : { ...finishesFallback },
      openings: []
    }

    const calcArea = roomArea(roomObj)
    if (Number.isFinite(raw.statedArea) && raw.statedArea > 0) {
      const diffRatio = Math.abs(calcArea - raw.statedArea) / raw.statedArea
      if (diffRatio > 0.12) {
        warnings.push({
          severity: 'warning', roomId: id, code: 'area_mismatch',
          message: `「${name}」图面标注面积约 ${raw.statedArea} m²，但当前轮廓计算为 ${calcArea.toFixed(2)} m²（偏差 ${Math.round(diffRatio * 100)}%），请人工核对墙体尺寸或比例尺！`
        })
      }
    }

    if (raw.confidence === 'estimated') {
      warnings.push({
        severity: 'info', roomId: id, code: 'estimated_dimension',
        message: `「${name}」图面未标全尺寸，部分边长或层高为推算值，建议人工复核。`
      })
    }

    // 校验并清洗门窗开口
    const walls = roomWalls(roomObj)
    const usedOpenIds = new Set()
    const byWall = new Map()
    for (let j = 0; j < (raw.openings || []).length; j++) {
      const o = raw.openings[j]
      if (!o || typeof o !== 'object') continue
      const oKind = ['door', 'window', 'archway'].includes(o.kind) ? o.kind : 'window'
      const wIdx = Number.isInteger(o.wall) ? o.wall : -1
      if (wIdx < 0 || wIdx >= walls.length) {
        warnings.push({
          severity: 'warning', roomId: id, code: 'invalid_opening_wall',
          message: `「${name}」的开口 #${j + 1} 墙段编号无效，已忽略，请手动补充。`
        })
        continue
      }
      const wall = walls[wIdx]
      let ow = Number.isFinite(o.width) ? Number(o.width.toFixed(2)) : (oKind === 'door' ? 0.9 : 1.5)
      let oh = Number.isFinite(o.height) ? Number(o.height.toFixed(2)) : (oKind === 'door' ? 2.1 : 1.5)
      let sill = Number.isFinite(o.sill) ? Number(o.sill.toFixed(2)) : (oKind === 'window' ? 0.85 : 0)
      let off = Number.isFinite(o.offset) ? Number(o.offset.toFixed(2)) : 0.2

      if (oKind === 'door' && (ow < 0.6 || ow > 4.2)) {
        warnings.push({
          severity: 'warning', roomId: id, code: 'abnormal_door_width',
          message: `「${name}」有一扇门宽识别为 ${ow} m（常规单门 0.7–1.2 m，宽幅推拉门 ≤ 4.2 m），请人工确认。`
        })
      }
      if (ow < 0.2 || wall.length < 0.25) continue
      if (off < 0) off = 0
      if (off + ow > wall.length + EPS) {
        warnings.push({
          severity: 'warning', roomId: id, code: 'opening_overflow',
          message: `「${name}」墙段 #${wIdx + 1} 上的开口超出墙长（墙长 ${wall.length.toFixed(2)} m），已自动收缩对齐，请复核。`
        })
        ow = Number(Math.max(0.2, Math.min(ow, wall.length - 0.05)).toFixed(2))
        off = Number(Math.max(0, Math.min(off, wall.length - ow)).toFixed(2))
      }
      if (sill < 0) sill = 0
      if (sill + oh > height) {
        oh = Number(Math.max(0.2, height - sill - 0.05).toFixed(2))
        warnings.push({
          severity: 'warning', roomId: id, code: 'opening_height_overflow',
          message: `「${name}」开口顶部超过层高 ${height} m，已自动下调，请复核层高。`
        })
      }
      const prevList = byWall.get(wIdx) || []
      if (prevList.some(p => off < p.offset + p.width - EPS && p.offset < off + ow - EPS)) {
        warnings.push({
          severity: 'warning', roomId: id, code: 'opening_overlap',
          message: `「${name}」墙段 #${wIdx + 1} 存在重叠的门窗标注，已跳过冲突项，请人工调整。`
        })
        continue
      }
      const cleanOpening = {
        id: safeId(o.id, `${oKind}_${j + 1}`, usedOpenIds),
        kind: oKind,
        wall: wIdx,
        offset: off,
        width: ow,
        height: oh
      }
      if (sill > 0) cleanOpening.sill = sill
      if (oKind === 'door') cleanOpening.swing = ['in', 'out', 'out-right', 'left', 'right', 'none'].includes(o.swing) ? o.swing : 'in'
      prevList.push(cleanOpening)
      byWall.set(wIdx, prevList)
      roomObj.openings.push(cleanOpening)
    }

    normalizedRooms.push(roomObj)
  }

  // 自动修复 1：若多楼层总图被模型按水平 X 方向并排平铺（各层 X 区间互不相交），自动按楼层主建筑西北角对齐垂直堆叠
  const levelBuckets = new Map()
  for (const r of normalizedRooms) {
    const lv = roomLevel(r)
    if (!levelBuckets.has(lv)) levelBuckets.set(lv, [])
    levelBuckets.get(lv).push(r)
  }
  if (levelBuckets.size > 1) {
    const levelRanges = [...levelBuckets.entries()].map(([lv, list]) => {
      const bs = list.map(roomBounds)
      return { lv, list, minX: Math.min(...bs.map(b => b.x)), maxX: Math.max(...bs.map(b => b.maxX)), minZ: Math.min(...bs.map(b => b.z)) }
    }).sort((a, b) => a.minX - b.minX)
    let disjointCount = 0
    for (let i = 1; i < levelRanges.length; i++) {
      if (levelRanges[i].minX >= levelRanges[i - 1].maxX - 0.1) disjointCount++
    }
    if (disjointCount > 0) {
      for (const entry of levelRanges) {
        const dx = entry.minX
        for (const r of entry.list) {
          r.contour = r.contour.map(([px, pz]) => [Number((px - dx).toFixed(3)), pz])
        }
      }
      warnings.push({
        severity: 'info', roomId: null, code: 'auto_stacked_levels',
        message: '检测到多楼层在总图中横向平铺，已自动将各楼层沿 X 轴归零垂直对齐堆叠（可在 2D 编辑器按需微调）。'
      })
    }
    // 自动修复 2：若地下室（level < 0）标高误设为 >= 0 且与 1F 重叠，整体下沉至 1F 下方
    const f1Rooms = levelBuckets.get(1) || []
    const f1MinElev = f1Rooms.length ? Math.min(...f1Rooms.map(roomElevation)) : 0
    const b1Rooms = levelBuckets.get(-1) || []
    if (b1Rooms.length && Math.max(...b1Rooms.map(r => roomElevation(r) + r.height)) > f1MinElev + EPS) {
      const maxTop = Math.max(...b1Rooms.map(r => roomElevation(r) + r.height))
      const shift = Number((maxTop - f1MinElev + 0.2).toFixed(3))
      for (const r of b1Rooms) r.elevation = Number((roomElevation(r) - shift).toFixed(3))
      warnings.push({
        severity: 'info', roomId: null, code: 'auto_basement_elevation',
        message: `检测到地下室标高与一层重叠，已自动将 B1 整体下沉 ${shift} m 至一层下方。`
      })
    }
  }

  // 检查同高度层房间空间重叠
  for (let i = 0; i < normalizedRooms.length; i++) {
    for (let j = i + 1; j < normalizedRooms.length; j++) {
      const a = normalizedRooms[i], b = normalizedRooms[j]
      if (roomsVerticallyOverlap(a, b, EPS) && polygonsOverlap(roomContour(a), roomContour(b), EPS)) {
        warnings.push({
          severity: 'error', roomId: b.id, code: 'room_overlap',
          message: `「${a.name}」与「${b.name}」存在空间重叠，请在 2D 编辑器拖动角点或核对楼层标高！`
        })
      }
    }
  }

  // 检查图中总宽/总深标注与各楼层实际包络跨度是否一致
  const byLevel = new Map()
  for (const r of normalizedRooms) {
    const lv = roomLevel(r)
    if (!byLevel.has(lv)) byLevel.set(lv, [])
    byLevel.get(lv).push(r)
  }
  for (const ann of annotations) {
    if (ann?.kind !== 'overall' || !Number.isFinite(ann.valueMeters) || ann.valueMeters <= 0) continue
    const targetLevel = Number.isInteger(ann.level) ? ann.level : [...byLevel.keys()][0]
    const lvRooms = byLevel.get(targetLevel) || []
    if (!lvRooms.length) continue
    const boxes = lvRooms.map(roomBounds)
    const spanW = Math.max(...boxes.map(b => b.maxX)) - Math.min(...boxes.map(b => b.x))
    const spanD = Math.max(...boxes.map(b => b.maxZ)) - Math.min(...boxes.map(b => b.z))
    const actual = ann.axis === 'depth' ? spanD : spanW
    if (Math.abs(actual - ann.valueMeters) > 0.25) {
      warnings.push({
        severity: 'warning', roomId: null, code: 'overall_dimension_mismatch',
        message: `图面总尺寸标注「${ann.label || ann.rawText || ann.valueMeters + 'm'}」（${ann.valueMeters} m）与当前房间总跨度（${actual.toFixed(2)} m）存在偏差，请核对比例尺或分段尺寸！`
      })
    }
  }

  const summary = {
    roomCount: normalizedRooms.length,
    levelCount: byLevel.size,
    errorCount: warnings.filter(w => w.severity === 'error').length,
    warningCount: warnings.filter(w => w.severity === 'warning').length,
    infoCount: warnings.filter(w => w.severity === 'info').length
  }
  return { rooms: normalizedRooms, annotations, warnings, summary }
}

const EXTRACTION_PROMPT = `你是一位严谨的建筑与室内测绘专家。请仔细阅读这张平面户型图，提取所有可辨识的尺寸标注、多边形房间轮廓、门窗开口以及多层信息（若有地下室/多楼层/错层，请分别标注 level 与 elevation）。

关键要求（务必严格遵守）：
1. 所有坐标和尺寸统一换算为米（mm 除以 1000），X 轴向右，Z 轴向下。
2. 【极其重要：垂直堆叠对齐】即使一张总图把 B1、1F、2F、3F 从左到右并排绘制，输出坐标时也**绝对不要**把不同楼层横向错开！每一层都必须以主建筑左上角为共同原点 (0, 0) 垂直堆叠对齐，仅通过 level（-1=B1, 1=1F, 2=2F, 3=3F）与 elevation（底面标高：例如 B1 上错层 -3.2m、下错层 -4.7m，1F 0m，2F 3.2m，3F 6.4m）区分楼层！
3. 【极其重要：用已知面积和洞口反推真实比例】如果图面标出了房间面积（如 "上错层约 70 m²"、"北院约 30 m²"）或洞口宽度（如 "推拉门 3430"、"采光井 3300×1820"），请务必以此反推出真实的建筑面宽和进深（米），确保每个房间的几何面积尽量贴近图面标注面积！
4. 【极其重要：严格按黑色实墙划分房间数与空间比例】只根据图中真实存在的黑色实墙划分独立房间！
   - 开放式一体空间（如一楼开放厨房+餐厅+弧形楼梯+客厅之间无隔墙）必须合并为一个多边形房间（kind 填 open_hall），**严禁**凭空添加隔墙将其拆成多个小方块！
   - 必须逐层核对独立带墙房间数量与长宽比例（例如卫生间、厨房、各卧室、弧梯区域、露台的面积占比要与图面几何比例严格一致，如二层 3 个卧室、三层 2 个主要房间等，不能漏拆也不能多拆）。
5. 房间类型 kind 支持：open_hall（开放式客餐厨与楼梯一体化大厅）、lounge（独立客厅/休闲厅）、kitchen（卧室/套房）、work（书房/书房休闲厅）、library（独立餐厅）、kitchen（独立厨房）、bath（卫浴/客卫/主卫/公卫）、stair（楼梯/电梯厅廊）、courtyard（室外院落，height 填院墙高度如 1.7）、terrace（露天阳台/花园露台，height 填护栏高度如 1.15）、empty（家政/储藏/其他空间）。
6. 严禁把猜测值伪装成实测值：无明确标注的房间标记 confidence: "estimated" 并在 warnings 中说明。
7. 仅返回严格合法的 JSON 对象，结构如下：
{
  "unit": "mm" | "cm" | "m",
  "pixelsPerMeter": 100,
  "annotations": [
    { "label": "北院推拉门", "rawText": "3430", "valueMeters": 3.43, "kind": "opening" | "overall" | "room" | "wall_height" | "level_diff", "axis": "width" | "depth", "level": 1 }
  ],
  "rooms": [
    {
      "id": "living_1f",
      "name": "一层客厅",
      "kind": "lounge",
      "level": 1,
      "elevation": 0,
      "height": 3.2,
      "contour": [[0, 0], [6.4, 0], [6.4, 5.0], [0, 5.0]],
      "statedArea": 32.0,
      "confidence": "measured" | "estimated",
      "openings": [
        { "id": "door_1", "kind": "door" | "window" | "archway", "wall": 0, "offset": 1.0, "width": 0.9, "height": 2.2, "sill": 0, "swing": "in" }
      ]
    }
  ],
  "warnings": ["图面未标层高，默认按 3.2m 估算，请人工确认"]
}`

function extractJsonBlock(text) {
  const trimmed = String(text || '').trim()
  try { return JSON.parse(trimmed) } catch { /* continue */ }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) return JSON.parse(fenced[1].trim())
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}')
  if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
  throw new Error('模型返回结果不是合法 JSON。')
}

export async function analyzeFloorplanImage({ root, file, materials = null }) {
  const ext = path.extname(file || '').toLowerCase()
  if (!allowedImageExt.has(ext)) {
    throw Object.assign(new Error('自动视觉识图目前支持 PNG、JPG、JPEG 或 WebP 格式平面图。'), { status: 400 })
  }
  const filePath = path.join(root, 'private', 'assets', path.basename(file))
  const stat = await lstat(filePath).catch(() => null)
  if (!stat || !stat.isFile() || stat.size > 20 * 1024 * 1024) {
    throw Object.assign(new Error('未找到有效的平面图文件（须在 private/assets/ 内且不超过 20 MiB）。'), { status: 400 })
  }

  const cfg = await loadCloudConfig({ root })
  if (!cfg.visionApiKey) {
    throw Object.assign(new Error('尚未配置视觉识图 API Key（支持 Gemini API Key 或 OpenAI 兼容 Key）。请先在编辑面板填写，或点击「复制 AI 识图任务指令」交给当前对话大模型直接识图。'), { status: 400 })
  }

  const base64 = (await readFile(filePath)).toString('base64')
  const mimeType = mimeByExt[ext]
  let rawText = ''

  if (cfg.visionProvider === 'openai') {
    const baseUrl = (cfg.visionBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
    const model = cfg.visionModel || 'gpt-4o'
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.visionApiKey
      },
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: EXTRACTION_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } }
          ]
        }]
      })
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(body.error?.message || `视觉接口返回 HTTP ${res.status}`), { status: 502 })
    rawText = body.choices?.[0]?.message?.content || ''
  } else {
    const model = cfg.visionModel || 'gemini-2.5-flash'
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.visionApiKey)}`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: EXTRACTION_PROMPT },
            { inline_data: { mime_type: mimeType, data: base64 } }
          ]
        }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
      })
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(body.error?.message || `Gemini API 返回 HTTP ${res.status}`), { status: 502 })
    rawText = body.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''
  }

  const extracted = extractJsonBlock(rawText)
  const audited = auditFloorplanData(extracted, { materials })
  return {
    ok: true,
    unit: extracted.unit || 'mm',
    pixelsPerMeter: Number.isFinite(extracted.pixelsPerMeter) ? extracted.pixelsPerMeter : null,
    ...audited
  }
}
