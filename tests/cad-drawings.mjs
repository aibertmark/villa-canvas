// 仿真 CAD 图：同一套虚构两居室，用几种常见画法画成 DXF。单位毫米，Y 向上。
const W = 240, N = 120
/** 墙：[x0, y0, x1, y1]，含墙厚的矩形。 */
export const walls = [
  [0, 0, 11000, W], [0, 8000 - W, 11000, 8000], [0, 0, W, 8000], [11000 - W, 0, 11000, 8000], // 外墙
  [6000, 0, 6000 + N, 8000], [6000, 3600, 11000, 3600 + N], [0, 5400, 6000, 5400 + N], [3200, 5400, 3200 + N, 8000], // 隔墙
  [6000, 5600, 8200, 5600 + N], [8200, 3600, 8200 + N, 5600 + N],
  [1200, -1400, 5000, -1400 + N], [1200, -1400, 1200 + N, 0], [5000 - N, -1400, 5000, 0] // 阳台
]
/** 门窗：x、y 为洞口在墙里的范围。hinge 是门轴，open 是门扇打开后的一端。 */
export const openings = [
  { kind: 'door', code: 'M1021', box: [6000, 1000, 6120, 2000], hinge: [6120, 1000], shut: [6120, 2000], open: [7120, 1000] },
  { kind: 'door', code: 'M0921', box: [6000, 6700, 6120, 7600], hinge: [6120, 7600], shut: [6120, 6700], open: [7020, 7600] },
  { kind: 'door', code: 'M0821', box: [8200, 4600, 8320, 5400], hinge: [8200, 4600], shut: [8200, 5400], open: [7400, 4600] },
  { kind: 'door', code: 'M0821', box: [3200, 5700, 3320, 6500], hinge: [3320, 5700], shut: [3320, 6500], open: [4120, 5700] },
  { kind: 'door', code: 'M1021', box: [0, 3900, 240, 4900], hinge: [240, 4900], shut: [240, 3900], open: [1240, 4900] },
  { kind: 'window', code: 'TLM2424', box: [1900, 0, 4300, 240], slide: true },
  { kind: 'window', code: 'C1815', box: [7600, 0, 9400, 240] },
  { kind: 'window', code: 'C1515', box: [8200, 7760, 9700, 8000] },
  { kind: 'window', code: 'C0909', box: [1000, 7760, 1900, 8000] },
  { kind: 'opening', box: [4200, 5400, 5400, 5520] }
]
export const names = [['客餐厅', 3000, 2800, 28.4], ['主卧', 8600, 1700], ['次卧', 9500, 6800], ['卫生间', 7000, 4700], ['厨房', 1600, 6600], ['过道', 4600, 6700], ['生活阳台', 3000, -700]]
const near = (a, b) => Math.abs(a - b) < 1

/** 墙减去洞口后的轮廓线，断口处带墙端线。 */
export function outline(rects, holes = []) {
  const xs = [...new Set([...rects, ...holes].flatMap(r => [r[0], r[2]]))].sort((a, b) => a - b), ys = [...new Set([...rects, ...holes].flatMap(r => [r[1], r[3]]))].sort((a, b) => a - b)
  const full = (i, j) => { const x = (xs[i] + xs[i + 1]) / 2, y = (ys[j] + ys[j + 1]) / 2, on = r => x > r[0] && x < r[2] && y > r[1] && y < r[3]; return i >= 0 && j >= 0 && i < xs.length - 1 && j < ys.length - 1 && rects.some(on) && !holes.some(on) }
  const out = []
  const run = (n, m, edge, make) => { for (let k = 0; k < n; k++) for (let s = -1, i = 0; i <= m; i++) { const on = i < m && edge(k, i); if (on && s < 0) s = i; if (!on && s >= 0) { out.push(make(k, s, i)); s = -1 } } }
  run(ys.length, xs.length - 1, (j, i) => full(i, j) !== full(i, j - 1), (j, a, b) => [xs[a], ys[j], xs[b], ys[j]])
  run(xs.length, ys.length - 1, (i, j) => full(i, j) !== full(i - 1, j), (i, a, b) => [xs[i], ys[a], xs[i], ys[b]])
  return out
}

const line = (layer, [a, b, c, d]) => ['0', 'LINE', '8', layer, '10', a, '20', b, '11', c, '21', d]
export const poly = (layer, pts) => ['0', 'LWPOLYLINE', '8', layer, '90', pts.length, '70', '1', ...pts.flatMap(([x, y]) => ['10', x, '20', y])]
const rect = (layer, [a, b, c, d]) => poly(layer, [[a, b], [c, b], [c, d], [a, d]])
export const text = (layer, x, y, value, h = 250) => ['0', 'TEXT', '8', layer, '10', x, '20', y, '40', h, '1', value, '72', '1', '11', x, '21', y, '73', '2']
const arc = (layer, o) => {
  const angle = p => (Math.atan2(p[1] - o.hinge[1], p[0] - o.hinge[0]) * 180 / Math.PI + 360) % 360, [a, b] = [angle(o.shut), angle(o.open)], [from, to] = (b - a + 360) % 360 < 180 ? [a, b] : [b, a]
  return ['0', 'ARC', '8', layer, '10', o.hinge[0], '20', o.hinge[1], '40', Math.hypot(o.shut[0] - o.hinge[0], o.shut[1] - o.hinge[1]), '50', from, '51', to]
}
const leaf = (layer, o) => line(layer, [...o.hinge, ...o.open])
/** 窗：四条平行线，或只画中间两条。 */
const pane = (layer, { box: [a, b, c, d] }, at = [0, 1 / 3, 2 / 3, 1]) => at.map(k => c - a > d - b ? line(layer, [a, b + (d - b) * k, c, b + (d - b) * k]) : line(layer, [a + (c - a) * k, b, a + (c - a) * k, d]))
/** 家具：床、沙发、茶几、橱柜，都是闭合的框。 */
export const pieces = [[8800, 300, 10600, 2300], [300, 800, 1200, 3200], [1700, 1300, 2700, 2500], [9000, 5000, 10700, 6500], [300, 7100, 3100, 7700], [6200, 3000, 7400, 3540]]

/** 门块：门扇加弧线，插入时旋转。窗块：1000 宽，插入时按宽度缩放。 */
const doorBlock = ['0', 'BLOCK', '8', '0', '2', 'DR01', '10', '0', '20', '0', ...['0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '0', '21', '1000'], ...['0', 'ARC', '8', '0', '10', '0', '20', '0', '40', '1000', '50', '0', '51', '90'], '0', 'ENDBLK']
const windowBlock = ['0', 'BLOCK', '8', '0', '2', 'WN01', '10', '0', '20', '0', ...[0, 1 / 3, 2 / 3, 1].flatMap(k => line('0', [0, k * 100, 1000, k * 100])), '0', 'ENDBLK']
const insert = (layer, name, x, y, sx, sy, angle) => ['0', 'INSERT', '8', layer, '2', name, '10', x, '20', y, '41', sx, '42', sy, '50', angle]
const doorInsert = (layer, o) => {
  const w = Math.hypot(o.shut[0] - o.hinge[0], o.shut[1] - o.hinge[1]), u = [(o.shut[0] - o.hinge[0]) / w, (o.shut[1] - o.hinge[1]) / w], v = [(o.open[0] - o.hinge[0]) / w, (o.open[1] - o.hinge[1]) / w], flip = u[0] * v[1] - u[1] * v[0] < 0
  return insert(layer, 'DR01', ...o.hinge, w / 1000, flip ? -w / 1000 : w / 1000, Math.atan2(u[1], u[0]) * 180 / Math.PI)
}
const windowInsert = (layer, { box: [a, b, c, d] }) => c - a > d - b ? insert(layer, 'WN01', a, b, (c - a) / 1000, (d - b) / 100, 0) : insert(layer, 'WN01', c, b, (d - b) / 1000, (c - a) / 100, 90)

export function dxf(entities, { blocks = [], units = 4, head = [] } = {}) {
  return ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$DWGCODEPAGE', '3', 'ANSI_936', '9', '$INSUNITS', '70', units, ...head, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS', ...blocks, '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities.flat(), '0', 'ENDSEC', '0', 'EOF'].join('\n')
}
const shift = (rows, dx, dy = 0) => rows.map(r => { const o = [...r]; let kind = ''; for (let i = 0; i < o.length; i += 2) { const c = Number(o[i]); if (c === 0) kind = o[i + 1]; if (c === 10 || c === 11 && (kind !== 'INSERT')) o[i + 1] = Number(o[i + 1]) + dx; if (c === 20 || c === 21) o[i + 1] = Number(o[i + 1]) + dy } return o })

/** 同一套户型的几种画法。 */
export function styles({ walls, openings, names, pieces, lines = [], more = [] }) {
  const furniture = layer => pieces.map(r => rect(layer, r))
  const holes = openings.map(o => o.box), doors = openings.filter(o => o.kind === 'door').flatMap(o => o.other ? [o, { ...o, ...o.other }] : [o]), windows = openings.filter(o => o.kind === 'window')
  const labels = (layer = 'TEXT') => names.flatMap(([n, x, y, area]) => [text(layer, x, y, n), ...(area ? [text(layer, x, y - 400, area + 'm²', 200)] : [])])
  const codes = openings.filter(o => o.code).map(o => { const [a, b, c, d] = o.box; return text('WINDOW_TEXT', (a + c) / 2, (b + d) / 2 + 300, o.code, 200) })
  const made = {
    /** 天正导出的样子：墙断开，门窗用图块，带编号、家具、轴线和标注。 */
    layered: () => dxf([...outline(walls, holes).map(r => line('WALL', r)), ...doors.map(o => doorInsert('WINDOW', o)), ...windows.map(o => windowInsert('WINDOW', o)), ...labels('PUB_TEXT'), ...codes, ...furniture('FURNITURE'), ...lines, ...more,
      line('DOTE', [-1500, 120, 12500, 120]), line('DOTE', [6060, -2000, 6060, 9500]), rect('PUB_TITLE', [-4000, -5000, 16000, 12000]), text('PUB_TEXT', 5500, -2600, '平面布置图', 500),
      ['0', 'DIMENSION', '8', 'PUB_DIM', '42', '11000', '1', '<>'], ['0', 'DIMENSION', '8', 'PUB_DIM', '42', '5000', '1', '5200']], { blocks: [...doorBlock, ...windowBlock] }),
    /** 全部画在 0 层，墙端不封口，窗只有中间两条线，家具也混在一起。 */
    oneLayer: () => dxf([...outline(walls, holes).filter(r => !holes.some(h => near(r[0], r[2]) ? (near(r[0], h[0]) || near(r[0], h[2])) && r[1] >= h[1] - 1 && r[3] <= h[3] + 1 : (near(r[1], h[1]) || near(r[1], h[3])) && r[0] >= h[0] - 1 && r[2] <= h[2] + 1)).map(r => line('0', r)),
      ...doors.flatMap(o => [leaf('0', o), arc('0', o)]), ...windows.flatMap(o => pane('0', o, [.4, .6])), ...labels('0'), ...furniture('0'), ...lines, ...more]),
    /** 墙没有断开，门窗直接画在墙上。 */
    unbroken: () => dxf([...outline(walls, openings.filter(o => o.kind === 'opening').map(o => o.box)).map(r => line('墙体', r)), ...doors.flatMap(o => [leaf('门窗', o), arc('门窗', o)]), ...windows.flatMap(o => pane('窗', o)), ...labels(), ...furniture('家具')]),
    /** 每个房间描一圈内墙线，另有闭合的家具。 */
    rooms: () => dxf([...[[240, 240, 6000, 5400], [6120, 240, 10760, 3600], [240, 5520, 3200, 7760], [6120, 3720, 8200, 5600]].map(r => rect('ROOM', r)), ...labels().slice(0, 9), ...furniture('FF')]),
    /** 几张图并排放在一个文件里。 */
    several: () => { const one = [...outline(walls, holes).map(r => line('WALL', r)), ...doors.map(o => doorInsert('DOOR', o)), ...windows.map(o => windowInsert('WINDOW', o))]
      return dxf([...shift([...one, ...labels(), text('TEXT', 5500, -2600, '天花布置图', 500)], 0), ...shift([...one, ...labels(), text('TEXT', 5500, -2600, '原始结构图', 500)], 30000), ...shift([...one, text('TEXT', 5500, -2600, '开关布置图', 500)], 60000)], { blocks: [...doorBlock, ...windowBlock] }) },
    /** 按厘米画的图。 */
    centimetres: () => made.oneLayer().split('\n').map((v, i, all) => i % 2 && ['10', '20', '11', '21', '40'].includes(all[i - 1]) ? Number(v) / 10 : v).join('\n').replace('$INSUNITS\n70\n4', '$INSUNITS\n70\n0')
  }
  return made
}
export const drawings = styles({ walls, openings, names, pieces })
export const measured = { 客餐厅: 29.72, 主卧: 15.59, 次卧: 14.35, 卫生间: 3.91, 厨房: 6.63, 过道: 6 }

/** 第二套：三居室，墙更厚薄不一，有对开门、贴墙角的窗、柱子和管道井。 */
export const second = {
  walls: [
    [0, 0, 12600, 200], [0, 9800, 12600, 10000], [0, 0, 200, 10000], [12400, 0, 12600, 10000],
    [0, 4200, 9000, 4300], [0, 5600, 7400, 5700], [3600, 5600, 3700, 10000], [7300, 5600, 7500, 10000], [8900, 0, 9100, 4300], [8900, 4200, 9100, 4300],
    [7300, 7600, 12600, 7700], [10300, 4200, 10400, 7700], [9000, 4200, 12600, 4300],
    [200, 200, 700, 700], [11900, 9300, 12400, 9800], // 柱子贴在墙角
    [6500, 5700, 6600, 6400], [6500, 6300, 7400, 6400] // 管道井
  ],
  openings: [
    { kind: 'door', code: 'M1521', box: [12400, 5000, 12600, 6500], hinge: [12400, 5000], shut: [12400, 5750], open: [11650, 5000], other: { hinge: [12400, 6500], open: [11650, 6500] } },
    { kind: 'door', code: 'M0921', box: [1500, 5600, 2400, 5700], hinge: [1500, 5700], shut: [2400, 5700], open: [1500, 6600] },
    { kind: 'door', code: 'M0921', box: [4000, 5600, 4900, 5700], hinge: [4000, 5700], shut: [4900, 5700], open: [4000, 6600] },
    { kind: 'door', code: 'M0821', box: [8000, 7600, 8800, 7700], hinge: [8000, 7700], shut: [8800, 7700], open: [8000, 8500] },
    { kind: 'door', code: 'M0721', box: [10300, 5000, 10400, 5700], hinge: [10300, 5000], shut: [10300, 5700], open: [9600, 5000] },
    { kind: 'door', code: 'M0921', box: [9600, 4200, 10300, 4300], hinge: [9600, 4200], shut: [10300, 4200], open: [9600, 3500] },
    { kind: 'opening', box: [5200, 4200, 7000, 4300] },
    { kind: 'window', code: 'C2415', box: [3000, 0, 5400, 200] },
    { kind: 'window', code: 'C1815', box: [9100, 0, 10900, 200] }, // 贴着墙角
    { kind: 'window', code: 'C1515', box: [900, 9800, 2400, 10000] },
    { kind: 'window', code: 'C1515', box: [4700, 9800, 6200, 10000] },
    { kind: 'window', code: 'C1215', box: [9000, 9800, 10200, 10000] }
  ],
  names: [['客厅', 4000, 2300], ['书房', 11200, 2000], ['主卧室', 1700, 7600], ['儿童房', 5300, 8200], ['走廊', 4500, 4950], ['客卫', 10000, 8800], ['门厅', 11500, 6500]],
  // 主卧室的名字正好写在床上。
  pieces: [[900, 7000, 2700, 9000], [250, 9100, 3500, 9750], [4600, 7000, 6100, 9000], [1500, 800, 3900, 1700], [2000, 2000, 3400, 2700], [9150, 3300, 9500, 4150], [10900, 2600, 12300, 3300]]
}
/** 整套图转一个角度。 */
export const turned = (source, angle) => {
  const rows = source.split('\n'), c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180)
  let kind = ''
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number(rows[i])
    if (code === 0) kind = rows[i + 1]
    if ((code === 10 || code === 11) && kind !== 'BLOCK' && Number(rows[i + 2]) === code + 10) { const [x, y] = [Number(rows[i + 1]), Number(rows[i + 3])]; rows[i + 1] = x * c - y * s; rows[i + 3] = x * s + y * c }
    if ((code === 50 || code === 51) && (kind === 'ARC' || kind === 'INSERT')) rows[i + 1] = Number(rows[i + 1]) + angle
  }
  return rows.join('\n')
}
