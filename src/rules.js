// 项目数据的基础校验规则。每条规则接收（值, 位置, …限制），不合规时抛错。
// 报错只写位置和要求，不带出用户填写的内容，日志与接口响应因此不会泄露项目资料。

export const FINISH_SURFACES = ['floor', 'wall', 'wood']

const FILE_KINDS = {
  image: ['png', 'jpg', 'jpeg', 'webp'],
  drawing: ['png', 'jpg', 'jpeg', 'webp', 'pdf'],
  floorplan: ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'dxf'],
  model: ['glb', 'gltf'],
  hdri: ['hdr', 'exr']
}
// Windows 设备名即使带扩展名也不能作为文件名。
const DEVICE_STEMS = new Set(['con', 'prn', 'aux', 'nul'])
for (let n = 1; n <= 9; n++) DEVICE_STEMS.add('com' + n).add('lpt' + n)

export function fail(path, reason) {
  throw new Error(`${path} ${reason}`)
}

/** JSON 对象：由字面量或 Object.create(null) 得到，不接受类实例与数组。 */
export function isRecord(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

export function fields(value, path, required, optional = []) {
  if (!isRecord(value)) fail(path, '须是 JSON 对象')
  const own = Object.getOwnPropertyDescriptors(value)
  const missing = required.find(name => !(Object.hasOwn(own, name)))
  if (missing !== undefined) fail(`${path}.${missing}`, '必须填写')
  const known = new Set([...required, ...optional])
  for (const name of Reflect.ownKeys(own)) {
    if (!known.has(name)) fail(path, '出现不支持的字段')
    // 读取 getter 会执行外部代码，这里只看描述符。
    if (own[name].get || own[name].set) fail(`${path}.${name}`, '不能是访问器属性')
  }
}

export function list(value, path, minimum, maximum) {
  const count = Array.isArray(value) ? value.length : -1
  if (count < minimum || count > maximum) fail(path, `须是 ${minimum}–${maximum} 项的数组`)
}

// 控制字符、行分隔符与双向排版控制符会破坏单行显示。
function breaksLine(char) {
  const code = char.codePointAt(0)
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x2028 && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
}

export function text(value, path, maximum) {
  const ok = typeof value === 'string' && value.trim() !== '' && value.length <= maximum && ![...value].some(breaksLine)
  if (!ok) fail(path, `须是不超过 ${maximum} 字的单行文字，且不能留空`)
}

export function choice(value, path, allowed) {
  if (allowed.indexOf(value) < 0) fail(path, `可选值为 ${allowed.join(' / ')}`)
}

export function range(value, path, minimum, maximum, unit = '，单位为米') {
  const ok = typeof value === 'number' && value >= minimum && value <= maximum
  if (!ok || !Number.isFinite(value)) fail(path, `数值须在 ${minimum} 到 ${maximum} 之间${unit}`)
}

export function integer(value, path, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(path, `须是 ${minimum} 到 ${maximum} 之间的整数`)
  }
}

export function vec(value, path, dims, minimum, maximum, unit = '') {
  if (!Array.isArray(value) || value.length !== dims) fail(path, `须是 ${dims} 个数值的数组`)
  value.forEach((n, i) => range(n, `${path}[${i}]`, minimum, maximum, unit))
}

export function identifier(value, path) {
  // `in {}` 覆盖 constructor、toString 等继承名，避免 ID 用作键时撞上原型成员。
  const ok = typeof value === 'string' && /^[a-z][\w-]{0,47}$/i.test(value) && !(value in {}) && value !== 'prototype'
  if (!ok) fail(path, '须以英文字母开头，由字母、数字、下划线或短横线组成，最长 48 位，且不是保留字')
}

export function file(value, path, kind) {
  const extensions = FILE_KINDS[kind] || FILE_KINDS.image
  const [stem, extension, ...rest] = typeof value === 'string' ? value.split('.') : []
  const ok = extension !== undefined && !rest.length &&
    /^[a-z0-9][\w-]{0,95}$/i.test(stem) &&
    !DEVICE_STEMS.has(stem.toLowerCase()) &&
    extensions.includes(extension.toLowerCase())
  if (!ok) {
    fail(path, `须是素材目录内的文件名：字母或数字开头，主名最长 96 位，格式为 ${extensions.join('、').toUpperCase()}`)
  }
}

/** 逐行校验带 id 与 name 的列表，返回 id → 行。check 可从第三个参数查到之前的行。 */
export function group(rows, path, minimum, maximum, required, optional, check) {
  list(rows, path, minimum, maximum)
  const byId = new Map()
  for (const [i, row] of rows.entries()) {
    const at = `${path}[${i}]`
    fields(row, at, ['id', 'name'].concat(required), optional)
    identifier(row.id, `${at}.id`)
    text(row.name, `${at}.name`, 80)
    if (byId.has(row.id)) fail(`${at}.id`, '在列表中已被使用')
    check(row, at, byId)
    byId.set(row.id, row)
  }
  return byId
}
