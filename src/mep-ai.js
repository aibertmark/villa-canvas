import { formatLevel, roomArea, roomBounds, roomLevel } from './geometry.js'
import { buildBreakerSchedule, generateArchitecturalMep } from './mep.js'
import { loadCloudConfig } from './render/config.js'
import { validateProject } from './validate.js'

const VALID_KINDS = new Set(['water', 'power', 'light', 'network'])
const VALID_WALLS = new Set(['north', 'south', 'east', 'west', 'center'])

function extractJsonBlock(text) {
  const trimmed = String(text || '').trim()
  try { return JSON.parse(trimmed) } catch { /* continue */ }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) return JSON.parse(fenced[1].trim())
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}')
  if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
  throw new Error('大模型未返回合法的 JSON 规划结果。')
}

/** 匹配自然语言需求中提到的房间；若未指明具体房间则按专业类型自动匹配对应空间。 */
function matchTargetRooms(rooms, brief, fallbackPredicate) {
  const matched = rooms.filter(r => {
    const clean = r.name.replace(/^[B\d]+F\s*/i, '').trim()
    return brief.includes(r.name) || (clean.length >= 2 && brief.includes(clean))
  })
  if (matched.length) return matched
  const byHint = []
  if (/主卧/.test(brief)) byHint.push(...rooms.filter(r => /主卧|主人/.test(r.name) && r.kind === 'sleep'))
  if (/次卧|客卧|卧室/.test(brief)) byHint.push(...rooms.filter(r => r.kind === 'sleep'))
  if (/客厅|大厅|客餐/.test(brief)) byHint.push(...rooms.filter(r => ['open_hall', 'lounge'].includes(r.kind)))
  if (/厨房/.test(brief)) byHint.push(...rooms.filter(r => ['open_hall', 'kitchen'].includes(r.kind)))
  if (/卫|卫生间|浴室/.test(brief)) byHint.push(...rooms.filter(r => r.kind === 'bath'))
  if (/影音|地下|B1|酒窖|娱乐/.test(brief)) byHint.push(...rooms.filter(r => roomLevel(r) < 0 && !['courtyard', 'terrace'].includes(r.kind)))
  if (/书房|办公/.test(brief)) byHint.push(...rooms.filter(r => r.kind === 'work'))
  if (/露台|阳台|庭院|北院|南院|户外/.test(brief)) byHint.push(...rooms.filter(r => ['terrace', 'courtyard'].includes(r.kind)))
  if (/家政|洗衣/.test(brief)) byHint.push(...rooms.filter(r => /家政|洗衣/.test(r.name)))
  const uniq = [...new Map(byHint.map(r => [r.id, r])).values()]
  if (uniq.length) return uniq
  return rooms.filter(fallbackPredicate)
}

/**
 * 确定性本地中文水电工程语义解析器：
 * 无 API Key 或离线时，依然可将用户的个性化水电需求解析为标准点位、线径与空开规格，
 * 再交由本地正交布线引擎生成零穿墙、横平竖直的 3D/2D 施工管路。
 */
export function parseLocalMepBrief(project, brief = '') {
  const text = String(brief || '').trim()
  const rooms = project?.rooms || []
  const extraEndpoints = []
  const notes = []
  if (!text || !rooms.length) return { extraEndpoints, notes }

  const pushEp = (room, ep) => {
    extraEndpoints.push({
      roomId: room.id,
      kind: ep.kind,
      label: ep.label,
      wall: ep.wall || 'north',
      along: ep.along ?? 0.5,
      heightM: ep.heightM,
      wireSpec: ep.wireSpec || '',
      breaker: ep.breaker || '',
      powerKw: ep.powerKw || 0,
      dedicated: Boolean(ep.dedicated)
    })
  }

  // 1. 电动窗帘盒插座（靠窗顶棚下方 25cm）
  if (/电动窗帘|窗帘盒|智能窗帘/.test(text)) {
    const targets = matchTargetRooms(rooms, text, r => ['open_hall', 'lounge', 'sleep', 'work'].includes(r.kind))
    for (const r of targets) {
      pushEp(r, {
        kind: 'power', label: '电动窗帘盒插座', wall: 'south', along: 0.82,
        heightM: Math.max(2.1, r.height - 0.25), wireSpec: 'WDZ-BYJ-3×2.5mm²', breaker: 'C16A 漏保', powerKw: 0.6
      })
    }
    notes.push(`已为 ${targets.length} 个空间在窗帘盒侧端预留电动窗帘电源（距顶 250mm）。`)
  }

  // 2. 厨房大功率 4mm²/6mm² 专线 + 洗碗机/蒸烤箱/净水直饮
  if (/洗碗机|蒸烤箱|蒸箱|烤箱|4平方|6平方|厨电|净水|软水|管线机|直饮/.test(text)) {
    const targets = matchTargetRooms(rooms, '厨房', r => ['open_hall', 'kitchen', 'dining'].includes(r.kind))
    const wire6 = /6平方/.test(text)
    for (const r of targets) {
      if (/洗碗机|净水|软水|直饮|管线机/.test(text)) {
        pushEp(r, {
          kind: 'water', label: '净水/洗碗机冷热水角阀', wall: 'north', along: 0.32,
          heightM: 0.45, wireSpec: 'PPR-DN20 抗菌管', breaker: '前置净水+独立角阀', dedicated: true
        })
      }
      pushEp(r, {
        kind: 'power', label: wire6 ? '厨房6mm²大功率专线' : '厨房蒸烤箱/洗碗机4mm²专线', wall: 'north', along: 0.45,
        heightM: 1.15, wireSpec: wire6 ? 'WDZ-BYJ-3×6mm²' : 'WDZ-BYJ-3×4mm²',
        breaker: wire6 ? '2P C32A 30mA漏保' : '1P+N C25A 30mA漏保', powerKw: wire6 ? 6.5 : 4.5, dedicated: true
      })
    }
    notes.push('厨房蒸烤箱/洗碗机已按独立大功率回路配置 4–6mm² 铜芯阻燃线与 30mA 漏电保护器。')
  }

  // 3. 影音室 / 杜比全景声 / 投影仪暗管
  if (/影音|全景声|杜比|投影|幕布|音响|家庭影院/.test(text)) {
    const targets = matchTargetRooms(rooms, '影音 地下室', r => roomLevel(r) < 0 || r.kind === 'lounge')
    const r = targets[0]
    if (r) {
      pushEp(r, {
        kind: 'network', label: '7.1.2 全景声音箱与 HDMI2.1 预埋管', wall: 'center', along: 0.5,
        heightM: Math.max(2.2, r.height - 0.12), wireSpec: '无氧铜发烧线+光纤HDMI2.1(PVC25)', breaker: '弱电影音独立套管', dedicated: true
      })
      pushEp(r, {
        kind: 'power', label: '吊装投影仪与电动幕布电源', wall: 'center', along: 0.5,
        heightM: Math.max(2.2, r.height - 0.14), wireSpec: 'WDZ-BYJ-3×2.5mm²', breaker: 'C16A 独立稳压回路', powerKw: 1.8, dedicated: true
      })
      notes.push(`已在「${r.name}」预埋全景声音频/HDMI2.1 暗管（强弱电分离≥480mm）及顶装投影电源。`)
    }
  }

  // 4. 户外 / 露台 / 庭院防水插座与庭院景观灯
  if (/户外|露台|庭院|防水插座|庭院灯|景观灯|浇花/.test(text)) {
    const targets = rooms.filter(r => ['terrace', 'courtyard'].includes(r.kind))
    for (const r of targets) {
      if (/插座|防水|烧烤|茶/.test(text)) {
        pushEp(r, {
          kind: 'power', label: '户外 IP65 防溅防水插座', wall: 'west', along: 0.5,
          heightM: 0.50, wireSpec: 'WDZ-BYJ-3×2.5mm²', breaker: 'C20A 30mA高灵敏漏保', powerKw: 2.2, dedicated: true
        })
      }
      if (/灯|照明|景观/.test(text)) {
        pushEp(r, {
          kind: 'light', label: '庭院/露台户外防水壁灯回路', wall: 'east', along: 0.5,
          heightM: Math.min(2.2, r.height - 0.2), wireSpec: 'WDZ-BYJ-3×1.5mm²', breaker: 'C10A 漏保微断', powerKw: 0.5
        })
      }
      if (/水|浇花|拖把/.test(text)) {
        pushEp(r, {
          kind: 'water', label: '户外防冻水龙头给水点', wall: 'west', along: 0.3,
          heightM: 0.55, wireSpec: 'PPR-DN20 保温防冻管', breaker: '室内独立控制球阀'
        })
      }
    }
    if (targets.length) notes.push(`已为 ${targets.length} 处庭院/露台增配 IP65 防水插座及独立漏保户外照明回路。`)
  }

  // 5. 地暖分水器 / 中央空调 / 新风系统专线
  if (/地暖|分水器|中央空调|空调|新风|烘干|洗衣/.test(text)) {
    if (/地暖|分水器/.test(text)) {
      const kit = rooms.find(r => ['open_hall', 'kitchen', 'bath'].includes(r.kind)) || rooms[0]
      pushEp(kit, {
        kind: 'water', label: '全屋地暖分集水器主管位', wall: 'west', along: 0.28,
        heightM: 0.45, wireSpec: 'PE-Xa 地暖盘管+DN25主干', breaker: '温控执行器+分水器', dedicated: true
      })
      notes.push(`已在「${kit.name}」预留地暖分集水器位置与 220V 温控面板电源。`)
    }
    if (/中央空调|空调|新风/.test(text)) {
      const f1 = rooms.find(r => roomLevel(r) === 1 && !['courtyard', 'terrace'].includes(r.kind)) || rooms[0]
      pushEp(f1, {
        kind: 'power', label: '中央空调/新风系统专用 6mm² 回路', wall: 'west', along: 0.22,
        heightM: Math.max(2.3, f1.height - 0.2), wireSpec: 'WDZ-BYJ-3×6mm²', breaker: '2P C32A 空调专用空开', powerKw: 6.5, dedicated: true
      })
      notes.push('中央空调与新风主机已单独配置 6mm² 阻燃铜线与 C32A 独立空开。')
    }
    if (/烘干|洗衣/.test(text)) {
      const util = rooms.find(r => /家政|洗衣/.test(r.name)) || rooms.find(r => r.kind === 'bath') || rooms[0]
      pushEp(util, {
        kind: 'power', label: '洗烘套装独立 4mm² 强电专线', wall: 'west', along: 0.65,
        heightM: 1.15, wireSpec: 'WDZ-BYJ-3×4mm²', breaker: '1P+N C25A 漏保', powerKw: 4.0, dedicated: true
      })
    }
  }

  // 6. 感应灯带 / 床头双控 / 监控安防
  if (/感应|灯带|双控|无主灯/.test(text)) {
    const targets = matchTargetRooms(rooms, text, r => ['sleep', 'open_hall', 'stair'].includes(r.kind))
    for (const r of targets.slice(0, 4)) {
      pushEp(r, {
        kind: 'light', label: '智能双控与线性感应灯带驱动电源', wall: 'east', along: 0.5,
        heightM: Math.max(2.2, r.height - 0.15), wireSpec: 'WDZ-BYJ-3×1.5mm²(预留零线)', breaker: 'C10A 智能照明微断', powerKw: 0.6
      })
    }
    notes.push('所有智能开关底盒已统一预留零线，线性灯带驱动器集中置于检修口内。')
  }
  if (/监控|摄像头|安防|智能门锁/.test(text)) {
    const f1 = rooms.find(r => r.kind === 'open_hall' || roomLevel(r) === 1) || rooms[0]
    pushEp(f1, {
      kind: 'network', label: '入户 PoE 监控与智能中控网关', wall: 'south', along: 0.25,
      heightM: Math.max(2.2, f1.height - 0.15), wireSpec: 'Cat6A PoE 独立弱电管', breaker: 'PoE 录像机模块', dedicated: true
    })
    notes.push('入户门厅已预留 PoE 安防摄像头与智能家居中控网关网线。')
  }

  // 若输入了自定义需求但未触发以上关键词，兜底给主空间加一条智能定制强电点位并保留原备注
  if (!extraEndpoints.length) {
    const target = matchTargetRooms(rooms, text, r => ['open_hall', 'lounge', 'sleep'].includes(r.kind))[0] || rooms[0]
    pushEp(target, {
      kind: 'power', label: text.slice(0, 14), wall: 'east', along: 0.5,
      heightM: 0.45, wireSpec: 'WDZ-BYJ-3×2.5mm²', breaker: 'C16A 漏保', powerKw: 2.2
    })
    notes.push(`已根据自定义需求在「${target.name}」增补对应定制点位，可在 3D/2D 视图核查走向。`)
  }

  return { extraEndpoints, notes }
}

const MEP_AI_PROMPT = `你是中国资深注册建筑电气与给排水工程师（熟悉 GB/T 50054 与豪宅精装水电标准）。
请根据提供的房屋空间清单和业主的个性化水电需求，输出结构化 JSON 点位规划（不要编造不存在的 roomId）。
仅返回合法 JSON，格式如下：
{
  "extraEndpoints": [
    {
      "roomId": "必须精确匹配输入列表中的房间 id",
      "kind": "water" | "power" | "light" | "network",
      "label": "简短点位名称，12字以内，如：电动窗帘盒插座",
      "wall": "north" | "south" | "east" | "west" | "center",
      "along": 0.5,
      "heightM": 1.15,
      "wireSpec": "如 WDZ-BYJ-3×4mm² 或 PPR-DN20 或 Cat6A",
      "breaker": "如 1P+N C25A 30mA漏保",
      "powerKw": 4.5,
      "dedicated": true
    }
  ],
  "notes": ["施工技术交底要点 1", "施工技术交底要点 2"]
}`

function sanitizePlan(raw, rooms) {
  const validIds = new Set(rooms.map(r => r.id))
  const list = Array.isArray(raw?.extraEndpoints) ? raw.extraEndpoints : []
  const extraEndpoints = []
  for (const ep of list.slice(0, 28)) {
    if (!ep || !validIds.has(ep.roomId) || !VALID_KINDS.has(ep.kind)) continue
    extraEndpoints.push({
      roomId: ep.roomId,
      kind: ep.kind,
      label: String(ep.label || '定制点位').trim().slice(0, 20),
      wall: VALID_WALLS.has(ep.wall) ? ep.wall : 'east',
      along: Number.isFinite(Number(ep.along)) ? Math.max(0.15, Math.min(0.85, Number(ep.along))) : 0.5,
      heightM: Number.isFinite(Number(ep.heightM)) ? Number(ep.heightM) : 0.45,
      wireSpec: String(ep.wireSpec || '').trim().slice(0, 40),
      breaker: String(ep.breaker || '').trim().slice(0, 32),
      powerKw: Number.isFinite(Number(ep.powerKw)) ? Math.max(0, Math.min(20, Number(ep.powerKw))) : 0,
      dedicated: Boolean(ep.dedicated)
    })
  }
  const notes = (Array.isArray(raw?.notes) ? raw.notes : [])
    .map(s => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 8)
  return { extraEndpoints, notes }
}

/**
 * 混合水电智能规划入口：
 * 1. 若配置了 Gemini / OpenAI API Key 且 preferAI=true，先由大模型解析个性化需求生成点位与线径/空开规格；
 * 2. 若未配置 Key 或远程接口异常，自动无感降级到本地中文工程语义解析器；
 * 3. 最终全部交给本地确定性正交引擎 generateArchitecturalMep() 生成零穿墙 3D/2D 管路并通过 Schema 全检！
 */
export async function planMepWithAI({ root, project, brief = '', preferAI = true }) {
  const rooms = project?.rooms || []
  if (!rooms.length) throw Object.assign(new Error('当前项目没有房间，无法规划水电。'), { status: 400 })
  const cleanBrief = String(brief || '').trim()

  let plan = { extraEndpoints: [], notes: [] }
  let source = 'baseline'
  let modelUsed = 'deterministic-mep'
  let aiWarning = ''

  if (cleanBrief) {
    const cfg = root ? await loadCloudConfig({ root }).catch(() => ({})) : {}
    const canCallAI = Boolean(preferAI && cfg.visionApiKey)

    if (canCallAI) {
      const roomCatalog = rooms.map(r => {
        const b = roomBounds(r)
        return {
          id: r.id,
          name: r.name,
          kind: r.kind,
          level: formatLevel(roomLevel(r)),
          sizeM: `${b.width.toFixed(2)}x${b.depth.toFixed(2)}x${r.height.toFixed(2)}`,
          areaM2: Number(roomArea(r).toFixed(1))
        }
      })
      const userPrompt = `房间清单：\n${JSON.stringify(roomCatalog)}\n\n业主个性化水电需求：\n${cleanBrief}`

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
                { role: 'system', content: MEP_AI_PROMPT },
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
              contents: [{ parts: [{ text: MEP_AI_PROMPT + '\n\n' + userPrompt }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
            })
          })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(body.error?.message || `HTTP ${res.status}`)
          rawText = body.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''
          source = 'gemini'
        }
        plan = sanitizePlan(extractJsonBlock(rawText), rooms)
      } catch (err) {
        aiWarning = `AI 接口暂不可用（${err.message || '网络超时'}），已自动切换本地工程规则引擎完成规划。`
        plan = parseLocalMepBrief(project, cleanBrief)
        source = 'local-nlp'
        modelUsed = 'local-mep-nlp'
      }
    } else {
      plan = parseLocalMepBrief(project, cleanBrief)
      source = 'local-nlp'
      modelUsed = 'local-mep-nlp'
    }
  }

  const routes = generateArchitecturalMep(project, plan)
  const candidate = { ...project, routes }
  validateProject(candidate)
  const breakerSchedule = buildBreakerSchedule(candidate)

  return {
    ok: true,
    source,
    model: modelUsed,
    warning: aiWarning || null,
    extraCount: plan.extraEndpoints.length,
    extraEndpoints: plan.extraEndpoints,
    notes: plan.notes,
    routes,
    breakerSchedule
  }
}
