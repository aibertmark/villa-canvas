// 界面上反复用到的几个 DOM 小工具。

export const $ = selector => document.querySelector(selector)
export const all = selector => [...document.querySelectorAll(selector)]

export const el = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className: className || '' })

export function button(label, onClick, className = '') {
  const node = el('button', label, className)
  node.type = 'button'
  node.onclick = onClick
  return node
}

export function pressed(node, on) {
  node.ariaPressed = on ? 'true' : 'false'
}

/** 把文字内容存成文件，由浏览器放进下载目录。 */
export function saveText(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  Object.assign(document.createElement('a'), { href: url, download: filename }).click()
  // 立即回收会让部分浏览器来不及读取。
  setTimeout(URL.revokeObjectURL, 5000, url)
}

/** 下拉框，options 为 [值, 文字] 列表。 */
export function select(options, value, onChange, label) {
  const node = el('select')
  if (label) node.ariaLabel = label
  node.append(...options.map(([key, text]) => new Option(text, key)))
  node.value = value
  node.onchange = () => onChange(node.value)
  return node
}
