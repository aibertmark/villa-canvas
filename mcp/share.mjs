// 客户链接：把照片级楼层打成只读网页，上传后发给客户。改变线上内容的动作必须由调用方显式确认，且须先征得用户同意。
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { checkShare, planClean, planExtend, planPack, planPush, planRevoke, previewShare, setupShare, shareJob, shareStatus, startShare } from '../src/share/jobs.js'

export function shareTools(store, { define }) {
  const root = () => { store.writable(); return store.root }
  const agreed = (args, what) => { if (args.confirmOnline !== true) throw Error(what + '，须先征得用户同意并传 confirmOnline=true。可先用 dryRun=true 查看内容。') }
  define('rc_share_link', {
    title: '客户链接', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: '把已完成的照片级楼层打包成只读网页，上传到用户自己的 Cloudflare，得到可以发给客户的链接。第一次使用先读 guide。顺序：status → pack → preview → publish。改了设计后带原来的 id 再 pack 和 publish，链接不变。pack、publish、revoke 在后台执行，通常要几分钟，用 status 加 waitSeconds 查询。',
    shape: {
      zones: z.array(z.string().regex(/^[a-z0-9]{1,16}$/)).min(1).max(12).describe('要分享的照片级楼层 ID，见 status 的 zones').optional(),
      title: z.string().min(1).max(60).describe('客户看到的标题，默认“设计方案”').optional(),
      days: z.number().int().min(1).max(365).describe('有效天数，新链接默认 14。更新时省略则沿用原到期时间。extend 时为延长的天数').optional(),
      ids: z.array(z.string().regex(/^[\w-]{22}$/)).min(1).max(50).describe('clean 要清理的分享编号。dryRun 时可省略，列出全部可清理的').optional(),
      sun: z.boolean().describe('让客户拖动时刻看日照。不能压缩，一层有数百 MB，默认 false').optional(),
      id: z.string().regex(/^[\w-]{22}$/).describe('分享编号。pack 时填写表示更新这个链接').optional(),
      bucket: z.string().max(130).describe('私有存储桶，wrangler:<桶名> 或 <rclone 远端>:<桶名>').optional(),
      site: z.string().max(200).describe('客户访问的域名，如 https://view.example.com').optional(),
      waitSeconds: z.number().int().min(0).max(45).describe('等待任务结束的秒数').optional(),
      confirmOnline: z.boolean().describe('publish、extend、revoke、clean 必填。确认用户同意改变线上链接').optional(),
      dryRun: z.boolean().describe('true 时只返回将要做什么，不执行').optional()
    },
    actions: {
      guide: { about: '云端烘焙与客户链接的完整做法：何时要问用户、每一步的参数、核对方法、首次准备、常见故障。做之前先读。', run: async () => ({ guide: await readFile(new URL('../skills/cloud-delivery/SKILL.md', import.meta.url), 'utf8') }) },
      status: { about: '查询可分享的楼层、已有链接及状态、当前任务进度和结果。', may: ['waitSeconds'], run: async ({ waitSeconds }) => { const r = root(); await shareJob(r, waitSeconds); return shareStatus(r) } },
      check: { about: '检查上传工具是否装好并登录。没登录时请用户自己登录，不要索要密钥。', run: () => checkShare(root()) },
      setup: { about: '保存上传目的地和客户域名，只写在本机。桶与 Worker 的搭建见 guide。', may: ['bucket', 'site'], run: args => setupShare(root(), args) },
      pack: { about: '在本机打包，不上传。先 dryRun 查看客户能看到的房间名，请用户确认名称里没有隐私。', need: ['zones'], may: ['title', 'days', 'sun', 'id', 'dryRun'], run: async ({ dryRun, ...args }) => {
        const plan = await planPack(root(), args)
        return dryRun ? { dryRun: true, ...plan } : { ...plan, job: await startShare(root(), 'pack', args) }
      } },
      preview: { about: '在本机打开分享包，画面和访问规则与线上相同。', need: ['id'], run: ({ id }) => previewShare(root(), id) },
      publish: { about: '上传并放行链接，更新时替换旧内容。没有密码，拿到链接的人都能看。须先征得用户同意并传 confirmOnline=true。', need: ['id'], may: ['confirmOnline', 'dryRun'], run: async ({ id, dryRun, ...args }) => {
        const plan = await planPush(root(), id)
        if (dryRun) return { dryRun: true, ...plan }
        agreed(args, '上传会让拿到链接的人看到这套设计')
        return { ...plan, job: await startShare(root(), 'push', { id }) }
      } },
      extend: { about: '延长线上链接的有效期，不用重新打包，网址不变。已到期但没清理的也能恢复。须先征得用户同意并传 confirmOnline=true。', need: ['id', 'days'], may: ['confirmOnline', 'dryRun'], run: async ({ id, days, dryRun, ...args }) => {
        const plan = await planExtend(root(), { id, days })
        if (dryRun) return { dryRun: true, ...plan }
        agreed(args, '延期会让拿到链接的人继续看到这套设计')
        return { ...plan, job: await startShare(root(), 'extend', { id, days }) }
      } },
      clean: { about: '清理已到期或已撤销的链接，删掉线上文件和本机分享包，不能恢复。先 dryRun 列出，征得用户同意后传 ids 和 confirmOnline=true。', may: ['ids', 'confirmOnline', 'dryRun'], run: async ({ ids, dryRun, ...args }) => {
        const plan = await planClean(root(), { ids })
        if (dryRun) return { dryRun: true, ...plan }
        if (!ids) throw Error('请写明要清理的 ids，可先用 dryRun=true 列出。')
        agreed(args, '清理会永久删除这些链接的文件')
        return { ...plan, job: await startShare(root(), 'clean', { ids }) }
      } },
      revoke: { about: '撤销链接并删除线上文件，客户立即打不开。须先征得用户同意并传 confirmOnline=true。', need: ['id'], may: ['confirmOnline', 'dryRun'], run: async ({ id, dryRun, ...args }) => {
        const plan = await planRevoke(root(), id)
        if (dryRun) return { dryRun: true, ...plan }
        agreed(args, '撤销会让客户立即打不开链接')
        return { ...plan, job: await startShare(root(), 'revoke', { id }) }
      } }
    }
  })
}
