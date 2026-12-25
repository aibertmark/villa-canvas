// 识图与在线素材库。涉及云端 AI 或外网下载的动作必须由调用方显式确认，且须先征得用户同意。
import { z } from 'zod'
import { importPolyHavenHdri, importPolyHavenTexture, searchBlenderKit, searchPolyHaven } from '../src/library.js'
import { downloadModel, editModel, findModels, modelId, modelTypes } from '../src/model-library.js'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { assetPath } from '../server/files.mjs'
import { addDxfRooms } from '../src/dxf.js'
import { roomLevel } from '../src/geometry.js'
import { parseDxf } from '../src/dxf-rooms.js'
import { analyzeFloorplanImage, auditFloorplanData } from '../src/vision.js'

const text = (max, note) => z.string().min(1).max(max).describe(note)
const flag = note => z.boolean().describe(note)
const assetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/).describe('素材 ID，取自 search 结果')
const openWorld = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }

export function libraryTools(store, { define, edit }) {
  define('rc_floorplan', {
    title: '识图与尺寸核验', annotations: openWorld,
    description: 'CAD 图（DXF）在本机直接读出房间，连同门窗，不联网。图片户型图才需要识图：把户型图交给已配置的视觉模型（Gemini 或 OpenAI 兼容）识别房间、门窗与尺寸，或核验识别结果的尺寸是否自洽。识图结果不会直接写入项目，核对后再用 rc_edit_room 等工具建模。',
    shape: {
      file: text(100, 'private/assets 内的户型图文件名（PNG/JPG/WebP），可先用 rc_edit_furniture 的 import_asset 导入').optional(),
      data: z.record(z.string(), z.unknown()).describe('识图返回的户型数据（含 rooms 等），用于尺寸核验').optional(),
      allowCloudAI: flag('识图必填。确认用户同意把户型图上传到已配置的云端视觉模型').optional(),
      replaceExisting: flag('清掉现有房间、家具和线路后再导入').optional(),
      plan: z.number().int().min(1).max(50).describe('图纸里第几张平面图，见返回的 plans。不填取房间最全的一张').optional(),
      level: z.number().int().min(-5).max(50).refine(v => v !== 0, '楼层不含 0').describe('放到哪一层，默认 1').optional(),
      unit: z.enum(['mm', 'cm', 'm']).describe('图纸单位，自动判断不对时才填').optional(),
      layers: z.array(text(100, '图层名')).min(1).max(20).describe('哪些图层是墙，自动判断不对时才填').optional(), dryRun: flag('只预演').optional()
    },
    actions: {
      analyze: { about: '上传户型图到云端视觉模型识图，返回房间、门窗与尺寸草稿。须先征得用户同意并传 allowCloudAI=true。', need: ['file', 'allowCloudAI'], run: async ({ file, allowCloudAI }) => {
        if (allowCloudAI !== true) throw Error('识图会把户型图上传到云端，须先征得用户同意并传 allowCloudAI=true。')
        store.writable()
        const { project } = await store.view()
        return analyzeFloorplanImage({ root: store.root, file, materials: project.materials })
      } },
      import_dxf: { about: '读 DXF 图纸：双线墙围成房间，认出门、窗和洞口，家具不算。不联网。先用 import_asset 导入文件。一个文件里有几张平面图时看返回的 plans，用 plan 选。先 dryRun，把 review 里的每一条和用户核对。', need: ['file'], may: ['replaceExisting', 'plan', 'level', 'unit', 'layers', 'dryRun'], run: async ({ file, replaceExisting, plan, level = 1, unit, layers, dryRun }) => {
        if (!/\.dxf$/i.test(file)) throw Error('只支持 DXF。DWG 请先在 CAD 软件里另存为 DXF。')
        const read = parseDxf(await readFile(await assetPath(path.join(store.root, 'private'), file)), { plan, layers, unitScale: { mm: .001, cm: .01, m: 1 }[unit] })
        if (!read.rooms.length) throw Error(read.review[0]?.text || `图里没有围出房间。图层有：${read.layers.join('、') || '无'}。可以用 layers 指明哪些是墙，或改用图片识图、手动描图。`)
        const saved = await edit({ dryRun }, p => {
          if (replaceExisting !== true && p.items?.length && p.rooms.some(r => roomLevel(r) === level)) throw Error('项目里已有家具。确认替换整个户型请传 replaceExisting=true。')
          const rooms = addDxfRooms(p, read.rooms, { replace: replaceExisting, level, thicknessMm: read.thicknessMm })
          if (!rooms.length) throw Error('这些房间和现有房间重叠。确认替换整个户型请传 replaceExisting=true。')
          p.floorplan = { file, pixelsPerMeter: 100, origin: [0, 0] }
          return { rooms: rooms.map(r => ({ id: r.id, name: r.name, kind: r.kind, area: read.rooms.find(c => c.contour === r.contour)?.area, openings: r.openings.map(o => ({ id: o.id, kind: o.kind, wall: o.wall, width: o.width, height: o.height })) })) }
        })
        return { unit: read.unitGuess, size: read.bounds, wallThicknessMm: read.thicknessMm || undefined, wallLayers: read.wallLayers, layers: read.layers, plans: read.plans.map(p => ({ plan: p.plan, title: p.title, rooms: p.rooms.length, chosen: p.chosen })), review: read.review, ...saved }
      } },
      audit: { about: '本地核验识图数据：尺寸闭合、房间重叠与门窗越界。不联网。', need: ['data'], run: async ({ data }) => {
        const { project } = await store.view()
        return { ok: true, ...auditFloorplanData(data, { materials: data.materials || project.materials }) }
      } }
    }
  })

  define('rc_asset_library', {
    title: '素材库', shared: ['source'], annotations: openWorld,
    description: '家具模型先用 source=library 查共用模型库：主项目和全部客户用过的模型都在里面，不联网、不用下载，拿 id 直接作为 rc_edit_furniture 的 model 摆放。库里没有合适的，再搜索在线素材，下载后放进房间就会自动收进库，下次直接用。导入前核查尺寸、朝向、材质与活动节点。搜索并下载 Poly Haven（CC0 贴图、HDRI 环境光、模型）与 BlenderKit 免费模型。搜索只发送关键词；下载会从外网获取文件并写入 private/assets，须先征得用户同意并传 confirmDownload=true。贴图下载后自动加入项目材质，可再用 set_finishes 应用；HDRI 用 rc_blender_and_render 的 set_environment；模型用 rc_edit_furniture 的 asset 摆放。',
    shape: {
      source: z.enum(['library', 'polyhaven', 'blenderkit']).describe('素材来源。library 是共用模型库，先查它'),
      category: z.enum(Object.keys(modelTypes)).describe('library 的模型类型：' + Object.entries(modelTypes).map(e => e.join(' ')).join('，')).optional(),
      hidden: flag('library：search 时只列隐藏的；edit 时设为隐藏或恢复').optional(),
      type: z.enum(['textures', 'hdris', 'models']).describe('Poly Haven 素材类型，BlenderKit 仅 models').optional(),
      query: text(80, '搜索关键词，如 travertine、sofa').optional(), limit: z.number().int().min(1).max(40).describe('结果条数').optional(),
      assetId: assetId.optional(), name: text(60, '素材显示名').optional(), license: text(40, 'BlenderKit 许可，取自 search 结果').optional(), author: text(80, 'BlenderKit 作者，取自 search 结果').optional(),
      surface: z.enum(['floor', 'wall', 'wood']).describe('贴图用途').optional(), resolution: z.enum(['1k', '2k', '4k']).describe('HDRI 分辨率，默认 2k').optional(),
      downloadUrl: z.string().url().max(600).describe('BlenderKit 下载地址，取自 search 结果').optional(),
      dimensions: z.array(z.number().min(.01).max(50)).length(3).describe('BlenderKit 模型尺寸 [宽, 高, 深]，米，取自 search 结果').optional(),
      freeOnly: flag('BlenderKit 只搜免费素材，默认 true').optional(),
      confirmDownload: flag('下载必填。确认用户同意从外网下载该素材').optional(), dryRun: flag('只预演材质写入').optional()
    },
    actions: {
      search: { about: '按关键词搜索素材，只读。', may: ['type', 'query', 'limit', 'freeOnly', 'category', 'hidden'], run: async ({ source, type = 'textures', query = '', limit, freeOnly, category, hidden }) => {
        // 示例模式不显示个人内容。
        const own = args => store.example ? { items: [], total: 0 } : findModels(store.root, args)
        if (source === 'library') return own({ query, type: category, limit: limit || 24, hidden: hidden === true })
        const found = source === 'polyhaven' ? await searchPolyHaven({ type, query, limit: limit || 18 }) : await searchBlenderKit({ query: query || 'sofa', assetType: 'model', freeOnly: freeOnly !== false, limit: limit || 16 })
        const used = query && (source === 'blenderkit' || type === 'models') ? (await own({ query, limit: 6 })).items : []
        return { ...found, ...(used.length && { usedBefore: used, hint: '这些是以前用过的同类模型，可以直接摆放，不用下载。' }) }
      } },
      edit: { about: '改共用模型的名称，或隐藏、恢复。只用于 source=library，不影响已经摆放的家具。', need: ['assetId'], may: ['name', 'hidden'], run: async ({ source, assetId, name, hidden }) => {
        if (source !== 'library' || !modelId.test(assetId)) throw Error('edit 只用于 source=library，assetId 取自 search 结果的 id。')
        store.writable()
        return editModel(store.root, assetId, { name, hidden })
      } },
      download: { about: '下载素材到项目。须先征得用户同意并传 confirmDownload=true。', need: ['assetId', 'confirmDownload'], may: ['type', 'name', 'surface', 'resolution', 'downloadUrl', 'dimensions', 'license', 'author', 'dryRun'], run: async args => {
        if (args.source === 'library') throw Error('共用模型库的模型不用下载，把 id 作为 rc_edit_furniture 的 model 即可。')
        if (args.confirmDownload !== true) throw Error('下载会从外网获取文件，须先征得用户同意并传 confirmDownload=true。')
        store.writable()
        const root = store.root
        if (args.source === 'blenderkit') {
          if (!args.downloadUrl) throw Error('BlenderKit 下载需要 search 结果里的 downloadUrl。')
          return downloadModel(root, 'blenderkit', { license: args.license, author: args.author, assetId: args.assetId, downloadUrl: args.downloadUrl, name: args.name || '', dimensions: args.dimensions || null })
        }
        const type = args.type || 'textures'
        if (type === 'hdris') return importPolyHavenHdri({ root, assetId: args.assetId, resolution: args.resolution || '2k' })
        if (type === 'models') return downloadModel(root, 'polyhaven', { assetId: args.assetId, name: args.name || '' })
        const result = await importPolyHavenTexture({ root, assetId: args.assetId, surface: args.surface || 'wall', name: args.name || '' })
        // 与查看器一致：下载后加入项目材质库，同 ID 则替换。
        const saved = await edit({ dryRun: args.dryRun }, p => {
          p.materials = [...p.materials.filter(m => m.id !== result.material.id), result.material]
          return { material: result.material }
        })
        return { ...result, ...saved }
      } }
    }
  })
}
