// 识图与在线素材库。涉及云端 AI 或外网下载的动作必须由调用方显式确认，且须先征得用户同意。
import { z } from 'zod'
import { importBlenderKitModel, importPolyHavenHdri, importPolyHavenModel, importPolyHavenTexture, searchBlenderKit, searchPolyHaven } from '../src/library.js'
import { analyzeFloorplanImage, auditFloorplanData } from '../src/vision.js'

const text = (max, note) => z.string().min(1).max(max).describe(note)
const flag = note => z.boolean().describe(note)
const assetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/).describe('素材 ID，取自 search 结果')
const openWorld = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }

export function libraryTools(store, { define, edit }) {
  define('rc_floorplan', {
    title: '识图与尺寸核验', annotations: openWorld,
    description: '把户型图交给已配置的视觉模型（Gemini 或 OpenAI 兼容）识别房间、门窗与尺寸，或核验识别结果的尺寸是否自洽。识图结果不会直接写入项目，核对后再用 rc_edit_room 等工具建模。',
    shape: {
      file: text(100, 'private/assets 内的户型图文件名（PNG/JPG/WebP），可先用 rc_edit_furniture 的 import_asset 导入').optional(),
      data: z.record(z.string(), z.unknown()).describe('识图返回的户型数据（含 rooms 等），用于尺寸核验').optional(),
      allowCloudAI: flag('识图必填。确认用户同意把户型图上传到已配置的云端视觉模型').optional()
    },
    actions: {
      analyze: { about: '上传户型图到云端视觉模型识图，返回房间、门窗与尺寸草稿。须先征得用户同意并传 allowCloudAI=true。', need: ['file', 'allowCloudAI'], run: async ({ file, allowCloudAI }) => {
        if (allowCloudAI !== true) throw Error('识图会把户型图上传到云端，须先征得用户同意并传 allowCloudAI=true。')
        store.writable()
        const { project } = await store.view()
        return analyzeFloorplanImage({ root: store.root, file, materials: project.materials })
      } },
      audit: { about: '本地核验识图数据：尺寸闭合、房间重叠与门窗越界。不联网。', need: ['data'], run: async ({ data }) => {
        const { project } = await store.view()
        return { ok: true, ...auditFloorplanData(data, { materials: data.materials || project.materials }) }
      } }
    }
  })

  define('rc_asset_library', {
    title: '在线素材库', shared: ['source'], annotations: openWorld,
    description: '家具与设备优先匹配本地真实 GLB，再搜索许可合适的真实素材。导入前核查尺寸、朝向、材质与活动节点。搜索并下载 Poly Haven（CC0 贴图、HDRI 环境光、模型）与 BlenderKit 免费模型。搜索只发送关键词；下载会从外网获取文件并写入 private/assets，须先征得用户同意并传 confirmDownload=true。贴图下载后自动加入项目材质，可再用 set_finishes 应用；HDRI 用 rc_blender_and_render 的 set_environment；模型用 rc_edit_furniture 的 asset 摆放。',
    shape: {
      source: z.enum(['polyhaven', 'blenderkit']).describe('素材来源'),
      type: z.enum(['textures', 'hdris', 'models']).describe('Poly Haven 素材类型，BlenderKit 仅 models').optional(),
      query: text(80, '搜索关键词，如 travertine、sofa').optional(), limit: z.number().int().min(1).max(40).describe('结果条数').optional(),
      assetId: assetId.optional(), name: text(60, '素材显示名').optional(),
      surface: z.enum(['floor', 'wall', 'wood']).describe('贴图用途').optional(), resolution: z.enum(['1k', '2k', '4k']).describe('HDRI 分辨率，默认 2k').optional(),
      downloadUrl: z.string().url().max(600).describe('BlenderKit 下载地址，取自 search 结果').optional(),
      dimensions: z.array(z.number().min(.01).max(50)).length(3).describe('BlenderKit 模型尺寸 [宽, 高, 深]，米，取自 search 结果').optional(),
      freeOnly: flag('BlenderKit 只搜免费素材，默认 true').optional(),
      confirmDownload: flag('下载必填。确认用户同意从外网下载该素材').optional(), dryRun: flag('只预演材质写入').optional()
    },
    actions: {
      search: { about: '按关键词搜索素材，只读。', may: ['type', 'query', 'limit', 'freeOnly'], run: async ({ source, type = 'textures', query = '', limit, freeOnly }) =>
        source === 'polyhaven' ? searchPolyHaven({ type, query, limit: limit || 18 }) : searchBlenderKit({ query: query || 'sofa', assetType: 'model', freeOnly: freeOnly !== false, limit: limit || 16 }) },
      download: { about: '下载素材到项目。须先征得用户同意并传 confirmDownload=true。', need: ['assetId', 'confirmDownload'], may: ['type', 'name', 'surface', 'resolution', 'downloadUrl', 'dimensions', 'dryRun'], run: async args => {
        if (args.confirmDownload !== true) throw Error('下载会从外网获取文件，须先征得用户同意并传 confirmDownload=true。')
        store.writable()
        const root = store.root
        if (args.source === 'blenderkit') {
          if (!args.downloadUrl) throw Error('BlenderKit 下载需要 search 结果里的 downloadUrl。')
          return importBlenderKitModel({ root, assetId: args.assetId, downloadUrl: args.downloadUrl, name: args.name || '', dimensions: args.dimensions || null })
        }
        const type = args.type || 'textures'
        if (type === 'hdris') return importPolyHavenHdri({ root, assetId: args.assetId, resolution: args.resolution || '2k' })
        if (type === 'models') return importPolyHavenModel({ root, assetId: args.assetId, name: args.name || '' })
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
