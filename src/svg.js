// 平面图用的 SVG 小工具。
const SVG = 'http://www.w3.org/2000/svg'

export function attrs(node, values) {
  for (const name in values) node.setAttribute(name, values[name])
}

export function add(parent, tag, values, text) {
  const node = document.createElementNS(SVG, tag)
  attrs(node, values)
  if (text != null) node.append(text)
  return parent.appendChild(node)
}

/** 按宽度截短名称，放不下时以省略号结尾，连一个字都放不下就返回空串。中文按全角、其余按窄字估宽。 */
export function fit(name, width, fontSize) {
  const room = width / fontSize
  let used = 0
  let kept = ''
  let keptWithMark = ''
  for (const char of name) {
    used += char > '\u00ff' ? 1.05 : 0.72
    if (used > room) return keptWithMark && keptWithMark + '…'
    kept += char
    if (used + 1 <= room) keptWithMark = kept
  }
  return kept
}

/** 总尺寸标注：沿 transform 后的 x 轴，从 0 到 length，数字居中断开尺寸线，两端为建筑斜线。 */
export function dimension(parent, length, label, fontSize, transform) {
  const labelHalf = fontSize * (0.55 + label.length * 0.33)
  const slash = fontSize / 4
  const free = length / 2 - labelHalf
  const group = add(parent, 'g', { transform })
  if (free <= slash) return
  const line = -1.55 * fontSize
  const extension = [0, length].map(x => `M${x} -7V${line - 6}`)
  const runs = [0, length - free].map(x => `M${x} ${line}h${free}`)
  const slashes = [0, length].map(x => `M${x - slash} ${line + slash}l${2 * slash} ${-2 * slash}`)
  add(group, 'path', { fill: 'none', stroke: '#9da9a2', d: [...extension, ...runs].join('') })
  add(group, 'path', { fill: 'none', stroke: '#5b6963', 'stroke-width': 1.5, d: slashes.join('') })
  add(group, 'text', { x: length / 2, y: line, fill: '#5b6963', 'font-size': fontSize, 'font-weight': 500 }, label)
}
