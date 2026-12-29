// 把预算写成 Excel 文件。公式和算好的值一起写入，没有重新计算功能的预览器也能看到数字。
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js'
import { PRICE_DATE, tiers } from './budget-items.js'
import { renovationBudget } from './budget.js'

const escape = v => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const letter = n => String.fromCharCode(64 + n)

// 样式编号与下面 cellXfs 的顺序一致。
const S = { text: 0, title: 1, muted: 2, head: 3, section: 4, cell: 5, center: 6, input: 7, inputQty: 8, qty: 9, money: 10, percent: 11, inputPercent: 12, sectionMoney: 13, inputRate: 14, strong: 15, link: 16 }
const styles = () => {
  const xf = (font, fill, border, format, align = '') => `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${align}/></xf>`
  const wrap = ' wrapText="1"', mid = ' horizontal="center" wrapText="1"', font = (size, extra = '') => `<font>${extra}<sz val="${size}"/>COLOR<name val="Arial"/></font>`
  const fonts = [font(10), font(15, '<b/>'), font(10).replace('COLOR', '<color rgb="FF666666"/>'), font(10, '<b/>').replace('COLOR', '<color rgb="FFFFFFFF"/>'), font(10, '<b/>'), font(10).replace('COLOR', '<color rgb="FF0000FF"/>'), font(10).replace('COLOR', '<color rgb="FF008000"/>')].map(f => f.replace('COLOR', ''))
  const solid = c => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/></patternFill></fill>`
  const edge = ['left', 'right', 'top', 'bottom'].map(s => `<${s} style="thin"><color rgb="FFD0CCC4"/></${s}>`).join('')
  const xfs = [xf(0, 0, 0, 0), xf(1, 0, 0, 0), xf(2, 0, 0, 0, wrap), xf(3, 2, 1, 0, mid), xf(4, 3, 1, 0, wrap), xf(0, 0, 1, 0, wrap), xf(0, 0, 1, 0, mid), xf(5, 4, 1, 0, mid), xf(5, 4, 1, 4, mid), xf(0, 0, 1, 4, mid), xf(0, 0, 1, 3, mid),
    xf(0, 0, 1, 10, mid), xf(5, 4, 1, 9, mid), xf(4, 3, 1, 3, mid), xf(5, 4, 1, 3, mid), xf(4, 0, 0, 0), xf(6, 4, 1, 4, mid)]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts>` +
    `<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid('5C4536')}${solid('E9E1D6')}${solid('FFF8DC')}</fills>` +
    `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${edge}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
}

/** 一张表。put(行, 列, 值, 样式) 或 put(行, 列, { f: 公式, v: 值 }, 样式)。 */
function sheet(widths, { landscape = false, freeze = 0 } = {}) {
  const rows = new Map(), merges = [], checks = []
  const put = (r, c, value, style = S.text) => { if (!rows.has(r)) rows.set(r, new Map()); rows.get(r).set(c, { value, style }) }
  const line = (r, from, values, style) => values.forEach((v, i) => put(r, from + i, v, Array.isArray(style) ? style[i] : style))
  const cell = (r, c, { value, style }) => {
    const at = `r="${letter(c)}${r}" s="${style}"`
    if (value === null || value === undefined || value === '') return `<c ${at}/>`
    if (typeof value === 'object') return `<c ${at}><f>${escape(value.f)}</f><v>${value.v}</v></c>`
    return typeof value === 'number' ? `<c ${at}><v>${value}</v></c>` : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
  }
  /** 横跨多列的说明文字。 */
  const wide = (r, from, to, value) => { put(r, from, value, S.muted); merges.push(`${letter(from)}${r}:${letter(to)}${r}`) }
  const xml = () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView showGridLines="0" workbookViewId="0">${freeze ? `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${[...rows].sort((a, b) => a[0] - b[0]).map(([r, cells]) => `<row r="${r}">${[...cells].sort((a, b) => a[0] - b[0]).map(([c, v]) => cell(r, c, v)).join('')}</row>`).join('')}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
    (checks.length ? `<dataValidations count="${checks.length}">${checks.map(range => `<dataValidation type="list" allowBlank="0" showErrorMessage="1" sqref="${range}"><formula1>"是,否"</formula1></dataValidation>`).join('')}</dataValidations>` : '') +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/></worksheet>`
  return { put, line, wide, xml, merge: m => merges.push(m), check: r => checks.push(r) }
}

export function budgetWorkbook(project, { date = new Date().toISOString().slice(0, 10) } = {}) {
  const b = renovationBudget(project), { options } = b
  const total = sheet([22, 20, 15, 15, 15, 12]), detail = sheet([6, 32, 11, 9, 11, 11, 11, 9, 10, 13, 13, 13, 10, 44], { landscape: true, freeze: 5 })
  const amount = sheet([8, 30, 9, 30, 11, 11, 9, 13, 13]), notes = sheet([24, 90], { landscape: true })

  // 工程量
  amount.put(1, 1, '工程量', S.title)
  amount.wide(2, 1, 9, '面积和数量从设计模型量取，不是现场实测。签合同前要复尺。')
  amount.line(4, 1, ['楼层', '空间', '类别', '地面', '地面 ㎡', '周长 m', '层高 m', '门窗洞口 ㎡', '墙面 ㎡'], S.head)
  b.rooms.forEach((r, i) => amount.line(5 + i, 1, [r.level, r.name, r.use, r.floor, r.area, r.perimeter, r.height, r.openings, r.wall], [S.center, S.cell, S.center, S.cell, S.qty, S.qty, S.qty, S.qty, S.qty]))
  let at = 5 + b.rooms.length + 1
  amount.line(at, 1, ['分项', '项目', '单位', '取数说明', '数量'], S.head)
  const where = new Map()
  for (const r of b.sections.flatMap(s => s.rows)) if (!r.custom && r.auto) {
    where.set(r.id, ++at)
    amount.line(at, 1, [b.sections.find(s => s.id === r.section).name.slice(0, 4), r.name, r.unit, [r.factor !== 1 && `已乘 ${r.factor}`, b.notes[r.key]].filter(Boolean).join('。'), r.auto], [S.center, S.cell, S.center, S.cell, S.qty])
  }

  // 分项预算。数量为 0 又没有改过的项目不列出。
  detail.put(1, 1, '分项预算', S.title)
  detail.wide(2, 1, 14, '黄色格子可以改，改完总价自动更新。单位：元。这张表里的改动不会回到 Villa Canvas。')
  detail.wide(3, 1, 14, '填写示例：拿到楼梯厂的总价后，把楼梯的数量改成 1，三档单价都改成这个总价。')
  detail.line(5, 1, ['序号', '项目', '数量', '单位', ...tiers.map(t => t + '单价'), '是否计入', '随地区浮动', ...tiers.map(t => t + '金额'), '单价来源', '备注'], S.head)
  let row = 6, n = 0
  const heads = new Map()
  for (const s of b.sections) {
    const shown = s.rows.filter(r => r.quantity || r.changed || r.custom)
    if (!shown.length) continue
    const head = row++
    heads.set(s.id, head)
    for (const r of shown) {
      const local = `IF($I${row}="是",'汇总'!$C$5,1)`
      detail.line(row, 1, [++n, r.name, r.quantity === r.auto && where.has(r.id) ? { f: `'工程量'!E${where.get(r.id)}`, v: r.quantity } : r.quantity, r.unit, ...r.rates, r.include ? '是' : '否', r.local ? '是' : '否',
        ...r.amounts.map((v, i) => ({ f: `IF($H${row}="是",$C${row}*${letter(5 + i)}${row}*${local},0)`, v })), r.changed && r.basis !== '自填' ? r.basis + '，已改' : r.basis, r.note],
      [S.center, S.cell, r.quantity === r.auto && where.has(r.id) ? S.link : S.inputQty, S.center, S.inputRate, S.inputRate, S.inputRate, S.input, S.center, S.money, S.money, S.money, S.center, S.cell])
      row++
    }
    detail.line(head, 1, ['', s.name, ...Array(7).fill(''), ...s.amounts.map((v, i) => ({ f: `SUM(${letter(10 + i)}${head + 1}:${letter(10 + i)}${row - 1})`, v })), '', ''], [...Array(9).fill(S.section), S.sectionMoney, S.sectionMoney, S.sectionMoney, S.section, S.section])
  }
  if (row > 6) detail.check(`H6:I${row - 1}`)

  // 汇总
  total.put(1, 1, '装修预算（估算）', S.title)
  total.wide(2, 1, 6, `${project.title} · ${date}`)
  total.wide(3, 1, 6, '单位：元。不是厂家报价，只用来判断大概要花多少，不能当合同价。')
  total.put(4, 1, '可调参数', S.strong)
  for (const [i, [name, value, style, note]] of [['地区系数', options.region, S.inputQty, '按当地人工和运输调整，1 为不调整'], ['施工管理费', options.management, S.inputPercent, '只按土建、防水、水电、饰面、门窗、庭院计'], ['不可预见费', options.contingency, S.inputPercent, '按前面合计计']].entries()) {
    total.put(5 + i, 1, name); total.put(5 + i, 3, value, style); total.wide(5 + i, 4, 6, note)
  }
  total.line(9, 1, ['分类', '', ...tiers, '中档占比'], S.head)
  let r = 10
  const feeRows = [], shown = b.sections.filter(s => heads.has(s.id)), last = 10 + shown.length + 3
  const share = (i, v) => ({ f: `IF($D$${last}=0,0,D${i}/$D$${last})`, v: b.total[1] ? v / b.total[1] : 0 })
  const put = (name, values, formula, strong) => {
    total.line(r, 1, [name, '', ...values.map((v, i) => ({ f: formula(letter(3 + i), i), v })), share(r, values[1])], strong ? [S.section, S.section, S.sectionMoney, S.sectionMoney, S.sectionMoney, S.percent] : [S.cell, S.cell, S.money, S.money, S.money, S.percent])
    total.merge(`A${r}:B${r}`)
    return r++
  }
  for (const s of shown) { if (s.fee) feeRows.push(r); put(s.name, s.amounts, (c, i) => `'分项预算'!${letter(10 + i)}${heads.get(s.id)}`) }
  const sub = put('小计', b.subtotal, c => shown.length ? `SUM(${c}10:${c}${r - 1})` : '0', true)
  const fee = put('施工管理费', b.management, c => `(${feeRows.map(i => c + i).join('+') || 0})*$C$6`)
  put('不可预见费', b.contingency, c => `(${c}${sub}+${c}${fee})*$C$7`)
  put('总价', b.total, c => `ROUND(SUM(${c}${sub}:${c}${r - 1}),-3)`, true)
  total.line(r, 1, ['平均每平方米', '', ...b.total.map((v, i) => b.indoorArea ? { f: `${letter(3 + i)}${r - 1}/${b.indoorArea}`, v: v / b.indoorArea } : ''), ''], [S.cell, S.cell, S.money, S.money, S.money, S.cell])
  total.merge(`A${r}:B${r}`)
  total.wide(r + 2, 1, 6, `室内净面积 ${b.indoorArea} ㎡，含卫生间，不含院子和露台。`)

  // 说明
  notes.put(1, 1, '说明', S.title)
  const lines = [['低档', '普通品牌，石材用仿石砖代替，成品家具选平价款。'], ['中档', '板材、五金、门窗、空调选中上品牌，石材仍以仿石砖为主。'], ['高档', '天然石材，一线或进口品牌设备和家具。'],
    ['单价', `参考单价整理于 ${PRICE_DATE}。标“参考”的查过公开价，标“估价”的按常见行情估，误差可能较大。拿到报价后请换成报价。`],
    ['工程量', '数量来自设计图。图上没有画出来的内容不会算进去，例如扩建、加固、堵漏、外墙修补，请自己添加。'],
    ['没有算进去的', '税费、贷款利息、设计费、报批和物业押金、地基与主体加固。地暖默认没有计入，可以改成“是”。']]
  lines.forEach(([a, t], i) => notes.line(3 + i, 1, [a, t], [S.section, S.cell]))
  const custom = b.sections.flatMap(s => s.rows).filter(x => x.changed || x.custom)
  if (custom.length) {
    notes.put(10, 1, '你改过或添加的项目', S.strong)
    custom.forEach((x, i) => notes.line(11 + i, 1, [x.name, [x.custom && '自己添加', !x.include && '不计入', !x.custom && x.quantity !== x.auto && `数量 ${x.auto} 改为 ${x.quantity}`, x.note].filter(Boolean).join('。')], S.cell))
  }

  const sheets = [['汇总', total], ['分项预算', detail], ['工程量', amount], ['说明', notes]]
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pkg = 'http://schemas.openxmlformats.org/package/2006', main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files = {
    '[Content_Types].xml': `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${sheets.map(([name], i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="1">'分项预算'!$5:$5</definedName></definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="${pkg}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles()
  }
  sheets.forEach(([, s], i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = s.xml() })
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])), { mtime: new Date(2026, 0, 1) })
}
