import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadCloudConfig } from './config.js'

const safeImageFile = /^[a-z0-9][a-z0-9_-]{0,95}\.(?:png|jpe?g|webp)$/i
const mimeByExt = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

export const ENHANCE_STYLE_PRESETS = {
  'from-reference': {
    label: '按参考图识别风格（材质、配色、光线跟随参考图）',
    prompt: [
      'Transform this exact 3D architectural render into an ultra-photorealistic architectural photograph.',
      'STRICTLY PRESERVE the exact spatial geometry, camera perspective, wall positions, window/door openings, roof and facade forms, staircase and elevator placement, and furniture layout of the input render — do NOT add, remove, move or resize architectural elements.',
      'Do not impose any predefined style: the visual style is defined entirely by the reference images that follow.',
      'Render real-world material detail, physically plausible light and shadow, and professional architectural photography with perfectly vertical lines.'
    ].join(' ')
  },
  'italian-luxury': {
    label: '意式轻奢（胡桃木 + 罗马洞石 + 雪花石膏吊灯 + 古铜玻璃）',
    prompt: [
      'Transform this exact 3D architectural render into an ultra-photorealistic Architectural Digest interior photograph in Italian Quiet Luxury style.',
      'STRICTLY PRESERVE the exact spatial geometry, camera perspective, wall positions, window/door openings, staircase and elevator placement, and furniture layout of the input 3D render — do NOT move walls or change the floorplan.',
      'Upgrade every surface and detail to museum-grade photographic realism: rich continuous bookmatched American walnut wood paneling with natural satin grain and flush hidden doors, honed warm Roman travertine stone walls and large-format travertine floor tiles with subtle natural veining and soft reflections, a cylindrical brushed-bronze panoramic glass elevator with warm interior glow, curved solid walnut stair treads with recessed 2700K warm LED strip lighting under every single step and curved glass railing with bronze handrails, a translucent backlit alabaster stone cylindrical linear pendant light glowing warmly over a rounded-corner walnut or Calacatta marble dining table with supple cream Italian leather chairs, plush ivory bouclé modular sofa, delicate recessed architectural ceiling pin-downlights and warm grazing cove LEDs, and realistic organic greenery/hydrangeas in an antique bronze vessel.',
      'Shot on medium-format architectural camera, 24mm tilt-shift lens, perfectly vertical lines, warm 2800K evening interior lighting balanced with soft daylight, rich realistic shadows, ambient occlusion, micro-textures, zero CGI or plastic look.'
    ].join(' ')
  },
  'minimalist-warm': {
    label: '现代极简暖白（微水泥 + 浅橡木 + 柔光漫射）',
    prompt: [
      'Transform this exact 3D architectural render into an ultra-photorealistic Architectural Digest interior photograph in Warm Minimalist style.',
      'STRICTLY PRESERVE the exact spatial geometry, camera angle, walls, openings, and furniture layout.',
      'Upgrade surfaces to fine hand-troweled ivory microcement walls, natural matte pale European oak flooring, linen and cream bouclé upholstery, slim matte-black architectural window frames, soft recessed cove lighting, natural sunlight streaming across the floor with soft shadows, shot on 24mm tilt-shift architectural camera.'
    ].join(' ')
  },
  'wabi-sabi': {
    label: '侘寂原木（肌理艺术漆 + 复古实木 + 亚麻织物）',
    prompt: [
      'Transform this exact 3D architectural render into an ultra-photorealistic interior photograph in serene Japanese-Italian Wabi-Sabi style.',
      'STRICTLY PRESERVE the exact room geometry, camera perspective, walls, windows, and layout.',
      'Upgrade materials to textured limewash plaster walls, aged natural oak timber, honed limestone floors, organic woven linen textiles, sculptural ceramic vessels, soft warm diffused afternoon light, realistic grain and depth.'
    ].join(' ')
  },
  'french-luxury': {
    label: '现代法式轻奢（鱼骨拼橡木 + 雕花护墙 + 黄铜大理石）',
    prompt: [
      'Transform this exact 3D architectural render into an ultra-photorealistic interior photograph in Modern Parisian Quiet Luxury style.',
      'STRICTLY PRESERVE the exact spatial geometry, camera perspective, walls, openings, and layout.',
      'Upgrade surfaces to delicate plaster wall moldings, chevron honey oak parquet flooring, Calacatta Viola marble accents, brushed antique brass hardware and sculptural glass pendant lighting, warm tailored velvet and bouclé seating, natural Parisian daylight.'
    ].join(' ')
  }
}

async function readSafeImage(dir, file) {
  const clean = String(file || '').trim()
  if (!safeImageFile.test(clean)) {
    throw Object.assign(new Error('图片文件名不合法。'), { status: 400 })
  }
  const full = path.join(dir, clean)
  const st = await lstat(full)
  if (!st.isFile()) throw Object.assign(new Error('找不到指定的图片文件。'), { status: 404 })
  const ext = path.extname(clean).toLowerCase()
  const buf = await readFile(full)
  return {
    file: clean,
    mimeType: mimeByExt[ext] || 'image/png',
    base64: buf.toString('base64')
  }
}

/** 精修提示词。有参考图时只描述“如何学习参考图”，不预设具体材质或色调，风格由参考图决定。 */
export function enhancePrompt({ style = 'italian-luxury', refCount = 0, customPrompt = '' } = {}) {
  const preset = ENHANCE_STYLE_PRESETS[style] || ENHANCE_STYLE_PRESETS['italian-luxury']
  const parts = [preset.prompt]
  if (refCount > 0) {
    const refs = refCount === 1 ? 'Image 2 is' : `Images 2 to ${refCount + 1} are`
    parts.push(
      'Image 1 is the EXACT architectural layout and camera perspective that MUST be preserved faithfully (same walls, openings, roof, stairs, room proportions and viewpoint).',
      `${refs} STYLE REFERENCES. First identify, from the references themselves, their material types and textures, colour palette, wall, floor, ceiling and facade finishes, furniture, fixture and landscape styling, lighting (time of day, sun quality and direction, colour temperature, artificial light mood) and photographic treatment (contrast, grading, depth of field). Then restyle Image 1 to match them.`,
      'Learn only the style from the references: never copy their layout, geometry, room count, window positions or camera angle. When a reference shows an exterior and Image 1 is an interior (or the reverse), transfer only the shared palette, materials and light.',
      style === 'from-reference' ? 'The references are the sole source of style.' : 'Where the selected preset and the references disagree, the references take priority for palette, materials and lighting.'
    )
  }
  if (customPrompt && String(customPrompt).trim()) parts.push('Additional user art direction: ' + String(customPrompt).trim().slice(0, 600))
  return parts.join('\n\n')
}

/**
 * 调用 Gemini Nano Banana 图像模型，将 Blender 精确 3D 渲染底图（+ 可选风格参考图）
 * 精修为照片级真实感效果图，严格锁定原 3D 空间结构与比例。
 */
export async function enhanceRenderWithAI({
  root,
  sourceRenderFile,
  referenceAssetFile = '',
  referenceAssetFiles = [],
  style,
  customPrompt = ''
}) {
  const cfg = await loadCloudConfig({ root })
  const apiKey = cfg.visionApiKey || process.env.GEMINI_API_KEY || ''
  if (!apiKey) {
    throw Object.assign(new Error('尚未配置 Gemini API Key。请先在「编辑 → AI 识图」中保存 Gemini API Key。'), { status: 400 })
  }
  if (cfg.visionProvider && cfg.visionProvider !== 'gemini') {
    throw Object.assign(new Error('AI 照片级写实精修当前需要 Gemini API Key（Nano Banana 图像模型）。'), { status: 400 })
  }

  const rendersDir = path.join(root, 'private', 'renders')
  const assetsDir = path.join(root, 'private', 'assets')
  await mkdir(rendersDir, { recursive: true })

  const baseImg = await readSafeImage(rendersDir, sourceRenderFile)
  // 最多三张参考图，去重后按顺序附在底图之后。
  const refFiles = [...new Set([referenceAssetFile, ...(Array.isArray(referenceAssetFiles) ? referenceAssetFiles : [])].map(f => String(f || '').trim()).filter(Boolean))]
  if (refFiles.length > 3) throw Object.assign(new Error('风格参考图最多 3 张。'), { status: 400 })
  const refImgs = []
  for (const f of refFiles) refImgs.push(await readSafeImage(assetsDir, f))
  style = style && ENHANCE_STYLE_PRESETS[style] ? style : refImgs.length ? 'from-reference' : 'italian-luxury'
  const preset = ENHANCE_STYLE_PRESETS[style]

  const parts = [
    { text: enhancePrompt({ style, refCount: refImgs.length, customPrompt }) },
    { inlineData: { mimeType: baseImg.mimeType, data: baseImg.base64 } },
    ...refImgs.map(r => ({ inlineData: { mimeType: r.mimeType, data: r.base64 } }))
  ]

  const models = [
    'gemini-3.1-flash-image-preview',
    'gemini-2.5-flash-image',
    'gemini-2.0-flash-exp-image-generation'
  ]

  let lastError = 'Gemini 图像生成请求失败。'
  let outBytes = null
  let outMime = 'image/png'
  let usedModel = ''
  const started = Date.now()

  for (const model of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT']
        }
      })
    })
    const payload = await res.json().catch(() => ({}))
    if (!res.ok) {
      lastError = payload?.error?.message || `HTTP ${res.status}`
      continue
    }
    const respParts = payload?.candidates?.[0]?.content?.parts || []
    const imgPart = respParts.find(p => p?.inlineData?.data && /^image\//i.test(p.inlineData.mimeType || ''))
    if (imgPart) {
      outBytes = Buffer.from(imgPart.inlineData.data, 'base64')
      outMime = imgPart.inlineData.mimeType || 'image/png'
      usedModel = model
      break
    }
    const textNote = respParts.map(p => p?.text).filter(Boolean).join(' ').slice(0, 180)
    lastError = textNote || `模型 ${model} 未返回图像内容。`
  }

  if (!outBytes) {
    throw Object.assign(new Error(`AI 写实精修失败：${lastError}`), { status: 502 })
  }

  const ext = outMime.includes('jpeg') || outMime.includes('jpg') ? '.png' : '.png'
  // 统一保存为安全文件名（浏览器 <img> 自动按文件头解码 PNG/JPEG）
  const id = 'ai_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
  const outputFile = `render_${id}${ext}`
  const outputPath = path.join(rendersDir, outputFile)
  await writeFile(outputPath, outBytes)

  return {
    id,
    model: usedModel,
    style,
    styleLabel: preset.label,
    sourceRenderFile: baseImg.file,
    referenceAssetFile: refImgs[0]?.file || null,
    referenceAssetFiles: refImgs.map(r => r.file),
    outputFile,
    outputUrl: '/renders/' + encodeURIComponent(outputFile),
    durationMs: Date.now() - started,
    size: outBytes.length
  }
}
