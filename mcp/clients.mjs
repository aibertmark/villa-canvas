// 客户档案与链接台账。其余工具用 client 参数选择在哪位客户的项目里执行。
import { z } from 'zod'
import { OWN, STAGES, clientId, clientRoot, createClient, hubOf, listClients, updateClient } from '../src/clients.js'
import { ledger } from '../src/share/jobs.js'
import { createStore } from './store.mjs'

const idOf = z.string().regex(clientId)

export function clientTools(store, { define }) {
  const root = () => { store.writable(); return store.root }
  define('rc_clients', {
    title: '客户档案', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: '每位客户一个独立文件夹，设计、素材、照片级画面和链接互不相通。先用 list 取得客户编号，再把编号填进其他工具的 client 参数，own 表示用户自己的项目。list 的 reminders 列出快到期和待清理的链接，要转告用户。',
    shape: {
      id: idOf.describe('客户编号。create 时可省略，按日期自动编号').optional(),
      name: z.string().min(1).max(60).describe('客户名，只存在本机，不会出现在客户看到的页面里').optional(),
      note: z.string().max(500).describe('备注').optional(),
      revisions: z.number().int().min(0).max(20).describe('这位客户最多可以提几次修改，新建时默认 1，0 表示不能提。只对之后打包的链接生效').optional(),
      stage: z.enum(Object.keys(STAGES)).describe('阶段：active 进行中，delivered 已交付，archived 已归档').optional()
    },
    actions: {
      list: { about: '列出客户、各自的链接和提醒。', run: async () => {
        const [clients, { links, reminders }] = await Promise.all([listClients(root()), ledger(root())])
        const brief = id => links.filter(l => l.client === id).map(l => ({ id: l.id, title: l.title, state: l.state, expires: l.expires, daysLeft: l.daysLeft, ...(l.review && { review: l.review.state }) }))
        return { clients: clients.map(c => ({ ...c, folder: 'private/clients/' + c.id, links: brief(c.id) })), own: { id: OWN, links: brief(OWN) }, reminders }
      } },
      create: { about: '新建客户，得到一个只有一间空房的独立项目，不带任何已有设计。', need: ['name'], may: ['note', 'id', 'revisions'], run: async args => {
        const made = await createClient(root(), args)
        return { ...made, folder: 'private/clients/' + made.id, next: `之后的工具都带 client="${made.id}"。客户给的原件放进 资料，交付的成品放进 交付。` }
      } },
      update: { about: '修改客户名、备注、阶段或修改次数。改了修改次数，要重新 pack 并 publish 才对客户生效。归档只改标记，不删文件，链接照常有效。', need: ['id'], may: ['name', 'note', 'stage', 'revisions'], run: ({ id, ...patch }) => updateClient(root(), id, patch) }
    }
  })
}

const client = idOf.describe('在哪位客户的项目里执行，编号见 rc_clients list，own 为用户自己的项目。已有客户档案时必填').optional()

/** 给工具加上 client 参数，并在对应客户的文件夹里执行。有客户时不写就拒绝，以免改错项目。 */
export function perClient(store, tools, build) {
  const stores = new Map([[OWN, { store, tools }]])
  if (store.example || hubOf(store.root) !== store.root) return { tools, stores }
  const pick = id => {
    if (!stores.has(id)) stores.set(id, clientRoot(store.root, id).then(root => { const own = createStore({ root }); return { store: own, tools: build(own) } }).catch(e => { stores.delete(id); throw e }))
    return stores.get(id)
  }
  return { stores, tools: tools.map(tool => tool.name === 'rc_clients' ? tool : { ...tool, config: { ...tool.config, inputSchema: tool.config.inputSchema.extend({ client }) },
    run: async ({ client: id, ...args }) => {
      const known = await listClients(store.root)
      if (!known.length && (!id || id === OWN)) return tool.run(args)
      const names = `own（用户自己的项目）${known.filter(c => c.stage !== 'archived').map(c => `、${c.id}（${c.name}）`).join('')}`
      if (!id) throw Error('现在有多个项目，请用 client 写明在哪一个里执行：' + names + '。')
      if (id !== OWN && !known.some(c => c.id === id)) throw Error('没有编号为 ' + id + ' 的客户。可用：' + names + '。')
      const result = await (await pick(id)).tools.find(t => t.name === tool.name).run(args)
      return result && typeof result === 'object' && !Array.isArray(result) ? { inProject: id === OWN ? OWN : `${id}（${known.find(c => c.id === id).name}）`, ...result } : result
    } }) }
}
