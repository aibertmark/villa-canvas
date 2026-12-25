// 客户验收的规则：约定文字、记录格式和结果判断。线上访问程序与本机台账共用，两边算出的结果一致。
const DAY = 864e5
/** 线上访问程序的接口版本。带验收的链接只能传给支持它的版本。 */
export const REVIEW_API = '3'
export const REVIEW_DAYS = 7
/** 客户最多可以提几次修改。一次可以写很多条，设计更新后不重新计数。 */
export const REVISIONS = 1
export const MOST_REVISIONS = 20
export const MOST_NOTES = 30
export function revisionsOf(value) {
  if (!Number.isInteger(value) || value < 0 || value > MOST_REVISIONS) throw Error(`修改次数须是 0 到 ${MOST_REVISIONS} 之间的整数，0 表示不能提修改。`)
  return value
}
export const EVENTS = ['agree', 'accept', 'feedback']

/** 客户进入前看到的约定。{title}、{days}、{revisions} 会换成实际内容。 */
export const TERMS = [
  '本页面展示「{title}」的设计效果，供您查看和验收。尺寸与材质以最终确认的图纸为准。',
  '从您点击“同意并进入”起，请在 {days} 天内查看，并选择“验收通过”或“提修改意见”。',
  '{days} 天内两项都没有选择的，视为您对这一版设计效果验收通过。您提交修改意见后，不会自动通过。设计更新后，会请您重新确认，期限也重新计算。',
  '{revisions}',
  '为确认验收结果，我们会记录您同意、验收和提交意见的时间、IP 地址和大致地区、浏览器与设备信息以及由此生成的设备标识，还有您填写的姓名和意见。这些信息只用于确认验收和处理争议。需要查询或删除时，请联系给您发送链接的设计方。',
  '如果不同意，请直接关闭页面，并联系给您发送链接的设计方。没有点击同意，不会开始计算期限。'
]
const revisionTerm = n => n ? `您最多可以提 ${n} 次修改。一次可以写多条，请把要改的地方都记下来再一起提交。次数用完后不能再提修改，只能选择验收通过；设计更新后，次数不重新计算。`
  : '这份设计不能在页面里提修改意见，只能选择验收通过。如有问题，请直接联系设计方。'
/** 约定里必须写明修改次数。自己写的约定没提到时，补在最后。 */
export const fillTerms = (lines, { title, days, revisions }) => (lines.some(t => t.includes('{revisions}')) ? lines : [...lines, '{revisions}'])
  .map(t => t.replaceAll('{title}', title).replaceAll('{days}', String(days)).replaceAll('{revisions}', revisionTerm(revisions)))

/** 记录的文件名以时间开头，按名称排序就是按时间排序。 */
export const eventName = (time, type, random) => `${new Date(time).toISOString().replace(/[:.]/g, '-')}_${type}_${random}`
export function readName(name) {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_([a-z]+)_([0-9a-f]{32})$/.exec(name)
  return m && EVENTS.includes(m[6]) ? { type: m[6], time: Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`), random: m[7] } : null
}

/**
 * 一个版本的验收结果。until 是这个版本停止提供的时间（到期、撤销或换了新版）。
 * waiting 没人同意过；reviewing 期限内；changes 有修改意见；accepted 客户点了通过；auto 到期自动通过；
 * stopped 期限没走完链接就停了，不能算自动通过。
 */
export function verdict({ days, from }, events, now = Date.now(), until = Infinity) {
  const sorted = events.toSorted((a, b) => a.time - b.time), agree = sorted.find(e => e.type === 'agree')
  if (!agree) return { state: 'waiting' }
  const start = Math.max(agree.time, Date.parse(from) || 0), deadline = start + days * DAY, base = { start, deadline }
  const accept = sorted.find(e => e.type === 'accept'), asked = sorted.find(e => e.type === 'feedback' && e.time <= deadline)
  if (accept) return { ...base, state: 'accepted', at: accept.time }
  if (asked) return { ...base, state: 'changes', at: asked.time }
  if (until < deadline) return { ...base, state: now < until ? 'reviewing' : 'stopped' }
  return now > deadline ? { ...base, state: 'auto', at: deadline } : { ...base, state: 'reviewing' }
}
