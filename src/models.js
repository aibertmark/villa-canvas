import {identify} from './interactions.js'
// 程序化家具家电模型。只描述基本体，不依赖渲染库，浏览器三维视图与 Blender 共用。
// 局部坐标：原点在占地中心的地面，+X 向右，+Y 向上，+Z 为正面。尺寸为米。

/** 地毯、草坪、汀步铺装与错层踏步可以走上去，不参与碰撞与通行判断。 */
export const isFlat = item => /错层踏步|入户平台/.test(item.name || '') || (/地毯|\brug\b|草坪|汀步|铺装/i.test(item.name || '') && (item.size?.[1] ?? 1) <= .06)

function builder() {
  const parts = []
  const push = (shape, material, size, center, extra) => {
    if (size.every(v => v > 1e-4)) parts.push({ shape, material, size, center, ...extra })
  }
  return {
    parts,
    // y is the underside. round is the edge radius.
    box: (material, w, h, d, x = 0, y = 0, z = 0, round = .006) => push('box', material, [w, h, d], [x, y + h / 2, z], { round: Math.min(round, w / 2.1, h / 2.1, d / 2.1) }),
    // Cylinder along the given axis. y is the underside for upright ones and the centre otherwise.
    cyl: (material, r, length, x = 0, y = 0, z = 0, axis = 'y') => push('cylinder', material, axis === 'x' ? [length, r * 2, r * 2] : axis === 'z' ? [r * 2, r * 2, length] : [r * 2, length, r * 2], [x, axis === 'y' ? y + length / 2 : y, z], { axis }),
    ball: (material, w, h, d, x, y, z) => push('sphere', material, [w, h, d], [x, y, z])
  }
}
const times = (n, fn) => Array.from({ length: n }, (_, i) => fn(i))
// Centres of n equal bays across a width.
const bays = (n, width) => times(n, i => (i - (n - 1) / 2) * width / n)

function doors(b, w, h, d, { y = 0, count = Math.max(1, Math.round(w / .5)), material = 'wood', handle = 'metal' } = {}) {
  b.box(material, w, h, d - .04, 0, y, -.02, .002)
  b.box('dark', w - .006, h - .004, .008, 0, y + .002, d / 2 - .03, .001)
  for (const x of bays(count, w)) b.box(material, w / count - .006, h - .006, .022, x, y + .003, d / 2 - .012, .002)
  if (handle) for (const [i, x] of bays(count, w).entries()) {
    const side = i % 2 ? -1 : 1
    b.box(handle, .014, Math.min(.9, h * .5), .018, x + side * (w / count / 2 - .035), y + (h - Math.min(.9, h * .5)) / 2, d / 2 + .004, .003)
  }
}
// Floor cabinet with recessed plinth, horizontal metal rail and stone top.
function base(b, w, h, d, count, top = 'marble') {
  b.box('dark', w - .04, .09, d - .08, 0, 0, -.02)
  doors(b, w, h - .15, d, { y: .09, count, handle: null })
  b.box('metal', w, .018, .012, 0, h - .06, d / 2 - .004, .002)
  b.box(top, w, .04, d + .012, 0, h - .04, .006, .004)
}
const tap = (b, x, y, z, h = .3) => {
  b.cyl('metal', .014, h, x, y, z)
  b.cyl('metal', .011, .17, x, y + h - .012, z + .08, 'z')
}
function bottles(b, w, y, z, count) {
  for (const [i, x] of bays(count, w).entries()) {
    const m = ['dark', 'accent', 'metal', 'glass'][i % 4]
    b.cyl(m, .032, .19, x, y, z)
    b.cyl(m, .012, .08, x, y + .19, z)
  }
}
function chair(b, w, h, d, seat = .46) {
  for (const x of [-1, 1]) for (const z of [-1, 1]) b.box('metal', .022, seat - .07, .022, x * (w / 2 - .05), 0, z * (d / 2 - .06), .004)
  b.box('fabric', w, .11, d * .92, 0, seat - .08, d * .02, .045)
  b.box('fabric', w, h - seat + .02, .1, 0, seat - .02, -d / 2 + .06, .045)
  b.box('accent', w * .99, .02, .104, 0, h - .06, -d / 2 + .06, .008)
}
function screen(b, w, y, z) {
  b.box('dark', w, w * .57, .035, 0, y, z, .006)
  b.box('screen', w - .02, w * .57 - .02, .004, 0, y + .01, z + .019, .001)
}

function masonry(b,w,h,d) {
  b.box('stone',w-.018,h,d-.018)
  const rows=Math.max(1,Math.round(h/.155)),rise=h/rows
  for(let i=0;i<rows;i++) {
    const n=w>.32&&i%2?2:1
    for(const x of bays(n,w)) b.box(i%3?'travertine':'taupe',w/n-.005,rise-.007,d,x,i*rise,0,.014)
  }
}

const models = [
  [/吊装投影机/, (b,w,h,d)=>{
    b.cyl('dark',.027,h*.56,0,h*.44)
    b.box('plaster',w,h*.46,d,0,0,0,.03)
    b.cyl('dark',h*.17,.025,-w*.22,h*.23,d/2,'z')
    b.cyl('glass',h*.13,.012,-w*.22,h*.23,d/2+.015,'z')
    for(const x of bays(7,w*.36)) b.box('dark',.008,h*.23,.006,w*.23+x,h*.12,d/2)
  }],
  [/入户平台/, (b,w,h,d)=>{
    b.box('stone',w,h-.045,d)
    b.box('travertine',w,.045,d+.02,0,h-.045,.01)
    b.box('glow',w*.62,.012,.01,0,h-.058,d/2)
  }],
  [/庭院压顶矮墙/, (b,w,h,d)=>{
    b.box('plaster',w,h-.075,d)
    b.box('travertine',w,.075,d+.04,0,h-.075)
  }],
  [/地毯|\brug\b/i, (b, w, h, d) => {
    b.box('taupe', w, .01, d, 0, 0, 0, .002)
    b.box('rug', w - .12, .013, d - .12, 0, 0, 0, .002)
  }],
  [/床头.*吊灯/, (b, w, h) => {
    b.cyl('metal', .006, h - .3, 0, .3)
    b.cyl('metal', .03, .05, 0, .27)
    b.ball('glow', w, w, w, 0, w / 2 + .12, 0)
  }],
  [/长条吊灯|云石吊灯/, (b, w, h) => {
    const r = .075
    b.cyl('glow', r, w - .08, 0, r, 0, 'x')
    for (const x of [-1, 1]) {
      b.cyl('metal', r + .006, .04, x * (w / 2 - .02), r, 0, 'x')
      b.cyl('metal', .006, h - r * 2, x * w * .34, r * 2)
    }
    b.box('metal', w * .8, .025, .08, 0, h - .025)
  }],
  [/圆环吊灯/, (b, w, h) => {
    const n = 28, r = w / 2 - .03
    for (const i of times(n, v => v)) { const a = i * Math.PI * 2 / n; b.ball('glow', .12, .05, .12, Math.cos(a) * r, .04, Math.sin(a) * r); b.ball('metal', .13, .03, .13, Math.cos(a) * r, .075, Math.sin(a) * r) }
    for (const i of [0, 1, 2]) { const a = i * Math.PI * 2 / 3; b.cyl('metal', .004, h - .08, Math.cos(a) * r * .6, .08, Math.sin(a) * r * .6) }
  }],
  [/台灯/, (b, w, h) => { b.cyl('marble', w * .3, .03); b.cyl('metal', .01, h - .18, 0, .03); b.cyl('glow', w / 2, .17, 0, h - .17) }],
  [/落地灯/, (b, w, h) => {
    b.cyl('marble', w * .42, .04)
    b.cyl('metal', .012, h - .2, 0, .04)
    b.ball('glow', .26, .26, .26, 0, h - .13, 0)
    b.cyl('metal', .05, .02, 0, h - .27)
  }],
  [/沙发/, (b, w, h, d) => {
    const arm = w > 1.3 ? .2 : .14, seats = Math.max(1, Math.round((w - arm * 2) / .95)), span = (w - arm * 2) / seats
    b.box('dark', w - .14, .06, d - .16, 0, 0)
    b.box('metal', w - .04, .014, d - .04, 0, .06, 0, .003)
    b.box('fabric', w, .17, d, 0, .074, 0, .04)
    for (const x of bays(seats, w - arm * 2)) {
      b.box('fabric', span - .008, .18, d - .3, x, .24, .13, .06)
      b.box('fabric', span - .02, h - .4, .2, x, .39, -d / 2 + .27, .07)
    }
    b.box('fabric', w, h - .16, .17, 0, .1, -d / 2 + .085, .06)
    for (const s of [-1, 1]) b.box('fabric', arm, .46, d, s * (w / 2 - arm / 2), .1, 0, .06)
    if (w > 1.3) for (const [s, m] of [[-1, 'accent'], [1, 'taupe']]) b.box(m, .42, .36, .13, s * (w / 2 - arm - .26), .42, -d / 2 + .42, .06)
  }],
  [/单椅|休闲椅/, (b, w, h, d) => {
    b.cyl('metal', w * .3, .018)
    b.cyl('metal', .03, .2, 0, .018)
    b.box('fabric', w, .22, d * .92, 0, .2, .02, .1)
    b.box('fabric', w, h - .34, .16, 0, .34, -d / 2 + .09, .08)
    for (const s of [-1, 1]) b.box('fabric', .13, .3, d * .84, s * (w / 2 - .065), .3, 0, .06)
    b.box('accent', w * .56, .28, .12, 0, .42, -d / 2 + .24, .05)
  }],
  [/吧椅/, (b, w, h, d) => {
    const seat = h - .26
    b.cyl('metal', w * .44, .02)
    b.cyl('metal', .022, seat - .1, 0, .02)
    b.cyl('metal', w * .34, .012, 0, seat * .4)
    b.box('fabric', w, .1, d * .9, 0, seat - .08, 0, .045)
    b.box('fabric', w, .26, .07, 0, seat, -d / 2 + .05, .03)
  }],
  [/餐椅|书椅|妆凳椅/, (b, w, h, d) => chair(b, w, h, d)],
  [/床尾凳|换鞋凳/, (b, w, h, d) => {
    b.box('fabric', w, .16, d, 0, h - .16, 0, .06)
    for (const x of [-1, 1]) { b.box('metal', .03, h - .17, d * .8, x * w * .38, 0, 0, .004); b.box('metal', .12, .02, d * .8, x * w * .38, 0, 0, .004) }
  }],
  [/圆凳|妆凳/, (b, w, h) => { b.cyl('metal', w * .44, .03); b.cyl('fabric', w / 2, h - .05, 0, .03); b.cyl('accent', w / 2 + .003, .02, 0, h - .08) }],
  [/床头柜/, (b, w, h, d) => {
    b.box('metal', w - .06, .03, d - .06, 0, .06)
    b.box('dark', w - .16, .06, d - .12, 0, 0)
    b.box('wood', w, h - .13, d, 0, .09, 0, .012)
    b.box('metal', w, .008, .006, 0, .09 + (h - .13) / 2, d / 2, .001)
    b.box('marble', w + .01, .03, d + .01, 0, h - .04, 0, .006)
    b.cyl('taupe', .035, .012, -w * .25, h - .01, 0)
    b.box('accent', .16, .022, .11, w * .15, h - .01, .02, .003)
  }],
  [/双人床|单人床|大床/, (b, w, h, d) => {
    b.box('dark', w - .2, .08, d - .24, 0, 0, 0)
    b.box('taupe', w, .24, d, 0, .08, 0, .04)
    b.box('metal', w + .004, .012, d - .1, 0, .3, .04, .003)
    const n = Math.max(4, Math.round(w / .32))
    b.box('wood', w, h, .05, 0, 0, -d / 2 + .025, .008)
    for (const x of bays(n, w - .04)) b.box('taupe', (w - .04) / n - .006, h - .34, .09, x, .3, -d / 2 + .09, .035)
    b.box('metal', w, .012, .056, 0, h - .012, -d / 2 + .028, .002)
    const z0 = -d / 2 + .14, length = d - .16
    b.box('linen', w - .1, .22, length, 0, .31, z0 + length / 2, .07)
    b.box('fabric', w - .05, .09, length * .68, 0, .47, d / 2 - .02 - length * .34, .04)
    b.box('accent', w - .03, .035, length * .22, 0, .545, d / 2 - .3, .015)
    for (const s of [-1, 1]) {
      b.box('linen', w * .4, .15, .42, s * w * .23, .5, z0 + .26, .07)
      b.box('taupe', w * .34, .32, .13, s * w * .23, .55, z0 + .2, .06)
    }
    b.box('accent', w * .3, .22, .11, 0, .55, z0 + .36, .05)
  }],
  [/茶几/, (b, w, h, d) => {
    const r = Math.min(w * .34, d / 2)
    b.cyl('metal', r * .72, .03, -w / 2 + r, 0)
    b.cyl('marble', r * .66, h - .07, -w / 2 + r, .03)
    b.cyl('marble', r, .04, -w / 2 + r, h - .04)
    const q = Math.min(w / 2 - .02, d / 2) * .56
    b.cyl('metal', q * .18, h * .72, w / 2 - q, 0, d * .12)
    b.cyl('wood', q, .035, w / 2 - q, h * .72, d * .12)
    b.box('accent', .24, .03, .17, -w / 2 + r, h, .04, .004)
    b.ball('metal', .16, .09, .16, -w / 2 + r * .6, h + .045, -r * .4)
  }],
  [/边几/, (b, w, h) => { b.cyl('metal', w * .34, .02); b.cyl('metal', .018, h - .05, 0, .02); b.cyl('marble', w / 2, .03, 0, h - .03) }],
  [/茶桌/, (b, w, h, d) => {
    b.box('wood', w, .07, d, 0, h - .07, 0, .02)
    for (const s of [-1, 1]) { b.box('dark', .07, h - .07, d * .7, s * w * .36, 0, 0, .006); b.box('metal', .074, .02, d * .7, s * w * .36, .05, 0, .002) }
    b.box('dark', w * .4, .03, d * .42, 0, h, 0, .006)
    b.ball('stone', .15, .12, .15, -.1, h + .09, 0)
    for (const x of [.08, .17, .26]) b.cyl('white', .028, .04, x, h + .03, .06)
    b.cyl('metal', .06, .14, w * .34, h, -.1)
  }],
  [/错层踏步/, (b, w, h, d) => {
    // Rises towards +Z.
    const n = Math.max(2, Math.ceil(h / .17)), run = d / (n - 1), rise = h / n
    for (const i of times(n - 1, v => v)) {
      const y = rise * (i + 1), z = -d / 2 + run * i
      b.box('plaster', w, y - .045, run, 0, 0, z + run / 2, .001)
      b.box(h < .6 ? 'travertine' : 'wood', w, .045, run + .03, 0, y - .045, z + run / 2 - .015, .004)
      b.box('glow', w - .16, .012, .008, 0, y - .058, z - .004, .001)
    }
    // 高差 0.6 m 以上时两侧侧装玻璃栏板，顶部古铜扶手，沿踏步坡度分段逼近斜线；入户矮台阶不设。
    if (h >= .6) for (const s of [-1, 1]) for (const i of times(n - 1, v => v)) {
      const y = rise * (i + 1), z = -d / 2 + run * (i + .5), x = s * (w / 2 + .015)
      for (const k of times(8, v => v)) {
        const line = y - rise / 2 + rise * (k + .5) / 8, zz = z - run / 2 + run * (k + .5) / 8
        b.box('glass', .012, .98, run / 8 + .002, x, line - .12, zz, .001)
        b.box('metal', .05, .045, run / 8 + .012, x, line + .86, zz, .004)
      }
    }
  }],
  // 意式庭院：草坪、石材汀步、修剪绿篱、盆栽橄榄树、花池与壁泉。
  [/草坪/, (b, w, h, d) => { b.box('moss', w, h, d, 0, 0, 0, .004) }],
  [/汀步|铺装/, (b, w, h, d, label) => {
    // 洞石铺装的顶面对应院内完成面，避免厚度叠加到首级踏步。
    const base = /洞石铺装/.test(label) ? Math.min(0,.002-h) : 0
    b.box('gravel', w, h * .5, d, 0, base, 0, .002)
    const nx = Math.max(1, Math.round(w / .62)), nz = Math.max(1, Math.round(d / .62))
    for (const x of bays(nx, w)) for (const z of bays(nz, d)) b.box('travertine', w / nx - .03, h * .5, d / nz - .03, x, base + h * .5, z, .004)
  }],
  [/绿篱/, (b, w, h, d) => {
    b.box('foliage', w, h * .92, d, 0, 0, 0, Math.min(.08, d / 3))
    b.box('foliage', w - .06, h * .08, d - .06, 0, h * .92, 0, .02)
  }],
  [/橄榄树|景观树/, (b, w, h, d) => {
    const pot = Math.min(w, d) * .34
    b.cyl('travertine', pot, .62)
    b.cyl('moss', pot * .9, .02, 0, .62)
    for (const i of times(6, v => v)) b.cyl('wood', .06 - i * .005, h * .09, Math.sin(i * .7) * .05, .62 + i * h * .085, Math.cos(i * .5) * .03)
    for (const [x, y, z, r] of [[0, .78, 0, .5], [-.22, .66, .12, .34], [.24, .7, -.1, .36], [.08, .9, .16, .3], [-.12, .9, -.18, .28]]) b.ball('foliage', w * r * 1.6, h * .2, d * r * 1.6, w * x, h * y, d * z)
  }],
  [/花池|花坛/, (b, w, h, d) => {
    b.box('travertine', w, h, d, 0, 0, 0, .01)
    b.box('moss', w - .08, .03, d - .08, 0, h, 0, .004)
    const n = Math.max(3, Math.round(w / .22))
    for (const i of times(n, v => v)) {
      const x = -w / 2 + (i + .5) * w / n, z = (i % 2 ? .18 : -.16) * d
      b.ball('foliage', .2, .22, .2, x, h + .02, z)
      b.ball(i % 3 ? 'accent' : 'linen', .09, .09, .09, x + .03, h + .2, z)
    }
  }],
  [/壁泉|水景/, (b, w, h, d) => {
    b.box('travertine', w, h, .14, 0, 0, -d / 2 + .07, .004)
    b.box('stone', w * .86, .46, d - .14, 0, 0, .07, .01)
    b.box('glass', w * .8, .012, d - .2, 0, .44, .07, .002)
    b.cyl('metal', .03, .16, 0, h * .72, -d / 2 + .2, 'z')
    b.box('glass', w * .22, h * .72 - .46, .01, 0, .46, -d / 2 + .28, .001)
    b.box('metal', w * .7, .02, .03, 0, h - .1, -d / 2 + .15, .002)
  }],
  // 台面花艺：洞石花瓶插白色花枝与绿叶，放在柜面或桌面上。
  [/花艺|花瓶/, (b, w, h, d) => {
    const r = Math.min(w, d) / 2, vase = h * .38
    b.cyl('travertine', r * .55, vase * .75)
    b.cyl('travertine', r * .42, vase * .25, 0, vase * .75)
    for (const [x, z, k] of [[0, 0, 1], [-.35, .2, .82], [.35, -.15, .88], [.15, .35, .74], [-.2, -.3, .78]]) {
      b.cyl('foliage', .006, (h - vase) * k, x * r, vase, z * r)
      b.ball('linen', r * .5, r * .42, r * .5, x * r * 1.4, vase + (h - vase) * k - r * .1, z * r * 1.4)
    }
    for (const [x, z] of [[-.5, .1], [.5, .2], [0, -.5]]) b.ball('foliage', r * .55, r * .3, r * .45, x * r, vase + (h - vase) * .35, z * r)
  }],
  // 后院户外餐区：洞石圆桌与鸡爪槭。
  [/圆石桌|户外圆桌/, (b, w, h, d) => {
    b.cyl('travertine', Math.min(w, d) * .2, h - .06)
    b.cyl('travertine', Math.min(w, d) * .3, .04)
    b.cyl('travertine', Math.min(w, d) / 2, .06, 0, h - .06)
  }],
  [/鸡爪槭|日本枫|红枫/, (b, w, h) => {
    // 多分枝细干，冠幅约 2.6 m，层叠舒展；冠幅不受占地尺寸限制。
    for (const [x, z, lean] of [[0, 0, 0], [.08, .05, .12], [-.07, .04, -.1]]) for (const i of times(7, v => v)) b.cyl('wood', .045 - i * .004, h * .07, x + lean * i * .35, i * h * .065, z + Math.abs(lean) * i * .2)
    for (const [x, y, z, r] of [[0, .62, 0, .9], [-.6, .55, .3, .6], [.65, .6, -.2, .65], [.3, .75, .45, .55], [-.35, .78, -.4, .55], [0, .88, 0, .5]]) {
      b.ball('foliage', r * 1.5, h * .16, r * 1.4, x, h * y, z)
      b.ball('moss', r * .9, h * .08, r * .8, x + .15, h * y + h * .06, z - .1)
    }
  }],
  // 地中海式入户：石柱灯、座凳花池与拱形门廊。
  [/石柱灯|门柱灯/, (b, w, h, d) => {
    const post = h - .52
    masonry(b,w,post-.12,d)
    b.box('travertine',w+.08,.08,d+.08,0,post-.12)
    b.box('plaster',w+.02,.04,d+.02,0,post-.04)
    b.box('dark',w*.4,.045,d*.4,0,post)
    b.ball('glow',.105,.21,.105,0,post+.19,0)
    for(let i=0;i<7;i++) {
      const k=.32+i*.037,y=post+.045+i*.043
      b.box('glass',w*k,.043,d*k,0,y)
      for(const x of [-1,1]) for(const z of [-1,1]) b.box('dark',.018,.048,.018,x*w*k/2,y,z*d*k/2)
      b.box('dark',w*(.68-i*.085),.016,d*(.68-i*.085),0,post+.346+i*.015)
    }
    b.cyl('dark',.017,.05,0,post+.45)
    b.ball('dark',.045,.045,.045,0,post+.5,0)
  }],
  [/座凳花池|花池座凳/, (b, w, h, d) => {
    // 后半为花池，前半为悬挑木座凳，凳下暗藏灯带。+Z 为座凳一侧。
    const back = d * .55, seat = .45
    b.box('travertine', w, h, back, 0, 0, -d / 2 + back / 2, .01)
    b.box('moss', w - .08, .03, back - .08, 0, h, -d / 2 + back / 2, .004)
    const n = Math.max(4, Math.round(w / .3))
    for (const i of times(n, v => v)) {
      const x = -w / 2 + (i + .5) * w / n
      b.ball('foliage', .32, i % 2 ? .5 : .38, .3, x, h, -d / 2 + back / 2 + (i % 2 ? .05 : -.06))
      if (i % 2 === 0) b.ball('linen', .14, .12, .14, x + .05, h + .3, -d / 2 + back / 2)
    }
    b.box('travertine', w, seat - .1, d - back - .1, 0, 0, d / 2 - (d - back) / 2 - .05, .01)
    b.box('wood', w, .06, d - back + .02, 0, seat - .06, d / 2 - (d - back) / 2 + .01, .006)
    b.box('glow', w - .1, .012, .02, 0, .02, d / 2 - .12, .001)
  }],
  // 门廊拆为两根石柱和门顶以上的拱顶，柱子立在门洞两侧，不占门前通道。
  [/门廊石柱/, (b, w, h, d) => {
    masonry(b,w,h-.08,d)
    b.box('travertine', w + .06, .08, d + .06, 0, h - .08, 0, .006)
  }],
  [/门廊拱顶|拱廊/, (b, w, h, d) => {
    // 原点在拱脚标高；两端各留一根柱宽，中间为半圆拱腹，顶部木梁加陶土瓦雨棚。
    const col = Math.min(.24, w * .15), r = (w - col * 2) / 2, n = 36
    for (const s of [-1, 1]) b.box('travertine', col, h - .28, d, s * (w / 2 - col / 2), 0, 0, .004)
    for (const i of times(n, v => v)) {
      const x = -r + (i + .5) * 2 * r / n, under = Math.sqrt(Math.max(0, r * r - x * x)) * .78
      b.box('travertine',2*r/n+.002,.115,.065,x,under,d/2+.025,.002)
      b.box('plaster', 2 * r / n + .002, h - .28 - under, d, x, under, 0, .001)
    }
    b.box('travertine', w, .1, d + .04, 0, h - .28, 0, .006)
    b.box('wood', w + .2, .08, .1, 0, h - .18, d / 2 + .12, .006)
    b.box('accent', w + .3, .05, d + .4, 0, h - .1, .15, .01)
    for(const x of bays(Math.ceil(w/.135),w+.28)) b.cyl('accent',.06,d+.4,x,h-.05,.15,'z')
    b.cyl('glow',.052,.014,0,r*.78-.018,0)
  }],
  [/庭院造景|采光井造景/, (b, w, h, d) => {
    b.box('gravel', w, .06, d, 0, 0, 0, .01)
    b.ball('moss', w * .5, .5, d * .8, -w * .22, .04, -d * .04)
    b.ball('moss', w * .34, .34, d * .6, w * .3, .04, -d * .12)
    b.ball('moss', w * .2, .22, d * .36, w * .06, .04, d * .22)
    for (const [x, z, a, c] of [[.12, -.2, .62, .74], [.24, .06, .4, .34], [-.02, .14, .34, .24], [.38, .2, .3, .22]]) b.ball('stone', a, c, a * .7, w * x, c * .34, d * z)
    // Tree with a leaning trunk and layered crown.
    const x0 = -w * .2, z0 = -d * .04
    for (const i of times(9, v => v)) b.cyl('wood', .055 - i * .003, h * .075, x0 + Math.sin(i * .55) * .09 + i * .018, .2 + i * h * .07, z0 + Math.cos(i * .6) * .03)
    for (const [x, y, z, r] of [[-.1, .62, .06, .3], [.12, .7, -.08, .36], [-.2, .78, -.06, .32], [.02, .88, .04, .4], [.22, .84, .08, .26], [-.06, .74, -.14, .28], [.14, .58, .14, .22]]) {
      for (const k of times(5, v => v)) b.ball(k % 3 ? 'foliage' : 'maple', r * 1.1, r * .42, r, x0 + w * x * .9 + Math.cos(k * 1.3) * r * .42, Math.min(h - .1, h * y + Math.sin(k * 2.1) * .08), Math.max(-d / 2 + r * .55, Math.min(d / 2 - r * .55, z0 + d * z + Math.sin(k * 1.3) * r * .3)))
    }
    for (const [x, z] of [[-.42, .3], [-.36, .36], [.44, -.3], [.4, -.38], [.02, -.36]]) for (const k of times(6, v => v)) b.ball('foliage', .08, .42 + (k % 3) * .1, .08, w * x + Math.cos(k) * .07, .24, d * z + Math.sin(k) * .07)
    b.box('glow', w - .2, .012, .02, 0, .065, -d / 2 + .04, .001)
  }],
  [/餐桌/, (b, w, h, d) => {
    b.box('wood', w, .06, d, 0, h - .06, 0, .028)
    b.box('metal', w - .1, .012, d - .1, 0, h - .072, 0, .003)
    for (const s of [-1, 1]) { b.box('wood', .34, h - .1, d * .46, s * w * .24, .03, 0, .03); b.box('metal', .4, .03, d * .54, s * w * .24, 0, 0, .004) }
    b.ball('metal', .34, .15, .34, 0, h + .07, 0)
    b.cyl('dark', .1, .012, 0, h + .13)
  }],
  [/电视背景墙/, (b, w, h, d) => {
    b.box('travertine', w, h, .05, 0, 0, -d / 2 + .025, .003)
    for (const s of [-1, 1]) for (const i of times(6, v => v)) b.box('wood', .03, h, .035, s * (w / 2 - .03 - i * .045), 0, -d / 2 + .065, .004)
    b.box('glow', w - .7, .02, .02, 0, h - .03, -d / 2 + .06, .002)
    b.box('wood', w - .64, .3, d - .06, 0, .24, .03, .008)
    b.box('marble', w - .62, .03, d - .05, 0, .54, .03, .004)
    b.box('glow', w - .8, .015, .03, 0, .22, 0, .002)
    b.box('metal', w - .64, .01, .006, 0, .385, d / 2, .001)
    screen(b, Math.min(1.9, w - .8), .95, -d / 2 + .07)
  }],
  [/悬浮电视柜/, (b, w, h, d) => {
    b.box('wood', w, .24, d, 0, .22, 0, .008)
    b.box('marble', w + .01, .025, d + .01, 0, .46, 0, .004)
    b.box('glow', w - .16, .014, .03, 0, .2, -.02, .002)
    b.box('metal', w, .008, .006, 0, .34, d / 2, .001)
    screen(b, Math.min(1.45, w - .1), Math.max(.8, h - .9), -d / 2 + .025)
  }],
  [/影音投影墙/, (b, w, h, d) => {
    b.box('dark', w, h, .05, 0, 0, -d / 2 + .025, .004)
    const sw = w - .9, sh = Math.min(sw * .56, h - .85)
    b.box('linen', sw, sh, .012, 0, h - sh - .14, -d / 2 + .06, .002)
    b.box('metal', sw + .04, .02, .03, 0, h - .13, -d / 2 + .065, .002)
    for (const s of [-1, 1]) { b.box('dark', .24, 1.25, .26, s * (w / 2 - .18), .06, 0, .02); b.cyl('metal', .075, .012, s * (w / 2 - .18), .95, .136, 'z'); b.cyl('taupe', .09, .012, s * (w / 2 - .18), .6, .136, 'z') }
    b.box('wood', sw - .1, .32, d - .06, 0, .12, .02, .008)
    b.box('glow', sw - .2, .014, .03, 0, .1, 0, .002)
    b.box('marble', sw - .08, .025, d - .05, 0, .44, .02, .004)
  }],
  [/出风口|回风口/, (b, w, h, d) => {
    // 线性风口：嵌在吊顶边带底面，原点在风口底面。
    b.box('plaster', w, h, d, 0, 0, 0, .002)
    for (const z of [-d * .2, d * .2]) b.box('dark', w - .06, .006, d * .22, 0, -.001, z, .001)
  }],
  [/灶台/, (b, w, h, d) => {
    base(b, w, h, d, Math.max(2, Math.round(w / .6)))
    b.box('dark', .78, .012, .46, 0, h, .01, .004)
    for (const x of [-.2, .2]) { b.cyl('steel', .1, .012, x, h + .012, .01); b.cyl('dark', .06, .02, x, h + .014, .01) }
    b.box('steel', .3, .1, .2, -w / 2 + .28, h, -.08, .03)
  }],
  [/油烟机/, (b, w, h, d) => {
    const hood = Math.min(.9, w * .45), side = (w - hood) / 2
    for (const s of [-1, 1]) {
      const x = s * (hood + side) / 2, n = Math.max(1, Math.round(side / .5))
      b.box('taupe', side - .004, h, d - .02, x, 0, -.01, .003)
      for (const u of bays(n, side)) b.box('taupe', side / n - .006, h - .006, .018, x + u, .003, d / 2 - .012, .002)
      b.box('glow', side - .08, .012, .03, x, -.012, 0, .002)
    }
    b.box('steel', hood, .08, d, 0, 0, 0, .006)
    b.box('dark', hood - .1, .006, d - .1, 0, -.006, 0, .001)
    b.box('dark', hood - .02, h - .09, d - .06, 0, .085, -.03, .004)
  }],
  [/水槽/, (b, w, h, d, label) => {
    base(b, w, h, d, Math.max(2, Math.round(w / .55)))
    // 名称含洗碗机时，柜内自带一台洗碗机门板；单独摆放的嵌入式洗碗机不重复绘制。
    if (/洗碗机/.test(label)) {
      b.box('steel', .6, .59, .01, w / 2 - .32, .14, d / 2 + .001, .003)
      b.box('metal', .46, .016, .03, w / 2 - .32, .67, d / 2 + .018, .004)
    }
    b.box('steel', .74, .012, .42, -w * .14, h - .004, .02, .02)
    b.box('dark', .68, .012, .36, -w * .14, h - .001, .02, .02)
    tap(b, -w * .14, h, -d / 2 + .09, .36)
  }],
  [/洗碗机/, (b, w, h, d) => {
    // 全嵌入式：木饰面门板与橱柜一致，台面连续，门板向下翻开。
    b.box('dark', w - .04, .09, d - .08, 0, 0, -.02)
    b.box('steel', w - .02, h - .17, d - .08, 0, .09, -.04, .004)
    b.box('wood', w - .006, h - .17, .02, 0, .1, d / 2 - .01, .002)
    b.box('metal', w * .6, .016, .03, 0, h - .23, d / 2 + .01, .004)
    b.box('marble', w, .04, d + .012, 0, h - .04, .006, .004)
  }],
  [/蒸烤/, (b, w, h, d) => {
    b.box('wood', w, h, d - .04, 0, 0, -.02, .002)
    b.box('dark', w - .006, h - .004, .008, 0, .002, d / 2 - .03, .001)
    b.box('wood', w - .004, .62, .022, 0, .09, d / 2 - .012, .002)
    b.box('wood', w - .004, h - 1.72, .022, 0, 1.715, d / 2 - .012, .002)
    for (const y of [.72, 1.22]) {
      b.box('dark', w - .02, .48, .03, 0, y, d / 2 - .012, .004)
      b.box('steel', w - .08, .016, .03, 0, y + .37, d / 2 + .02, .004)
      b.box('glow', .1, .022, .003, 0, y + .425, d / 2 + .004, .001)
    }
  }],
  [/冰箱/, (b, w, h, d) => {
    b.box('wood', w, h, d - .04, 0, 0, -.02, .002)
    b.box('dark', w - .006, h - .004, .008, 0, .002, d / 2 - .03, .001)
    for (const s of [-1, 1]) {
      b.box('steel', w / 2 - .005, h - .84, .026, s * w / 4, .78, d / 2 - .013, .004)
      b.box('steel', w / 2 - .005, .66, .026, s * w / 4, .1, d / 2 - .013, .004)
      b.box('metal', .016, .8, .03, s * .035, 1.05, d / 2 + .014, .005)
      b.box('metal', .016, .34, .03, s * .035, .26, d / 2 + .014, .005)
    }
    b.box('screen', .18, .28, .004, -w / 4, 1.35, d / 2 + .001, .002)
  }],
  [/阳光房.*顶/, (b, w, h, d) => {
    // Glazed lean-to roof on dark frames. High side at the back.
    const bars = Math.max(3, Math.round(w / .7) + 1), steps = 10, y = k => (h - .1) * (1 - k)
    for (const i of times(bars, v => v)) for (const k of times(steps, v => v)) b.box('dark', .045, .07, d / steps + .012, -w / 2 + .0225 + i * (w - .045) / (bars - 1), y((k + .5) / steps), -d / 2 + d * (k + .5) / steps, .003)
    for (const k of times(steps, v => v)) b.box('glass', w - .02, .014, d / steps + .004, 0, y((k + .5) / steps) + .072, -d / 2 + d * (k + .5) / steps, .001)
    b.box('dark', w, .09, .05, 0, h - .1, -d / 2 + .025, .004)
    b.box('dark', w, .08, .06, 0, 0, d / 2 - .03, .004)
  }],
  [/雨棚/, (b, w, h, d) => {
    // Wall-hung glass canopy. Falls slightly towards the gutter at the front.
    b.box('dark', w, .1, .05, 0, h - .1, -d / 2 + .025, .004)
    b.box('dark', w, .07, .06, 0, 0, d / 2 - .03, .006)
    const n = Math.max(3, Math.round(w / .8) + 1)
    for (const i of times(n, v => v)) {
      const x = -w / 2 + .025 + i * (w - .05) / (n - 1)
      for (const k of times(8, v => v)) b.box('dark', .04, .05, d / 8 + .01, x, (h - .09) * (1 - (k + .5) / 8) + .01, -d / 2 + d * (k + .5) / 8, .002)
    }
    for (const k of times(8, v => v)) b.box('glass', w - .02, .012, d / 8 + .004, 0, (h - .09) * (1 - (k + .5) / 8) + .062, -d / 2 + d * (k + .5) / 8, .001)
    b.box('glow', w - .2, .008, .016, 0, h - .112, -d / 2 + .06, .001)
  }],
  [/家政柜|洗衣/, (b, w, h, d) => {
    // Washer and dryer under the counter, utility sink at the end, closed cabinets above.
    const unit = .62, sink = w - unit * 2, top = .92
    b.box('taupe', w, top - .04, d - .05, 0, 0, -.025, .003)
    for (const i of [0, 1]) {
      const x = -w / 2 + unit * (i + .5)
      b.box('white', unit - .02, .84, .03, x, .02, d / 2 - .015, .012)
      b.cyl('steel', .2, .03, x, .42, d / 2 + .004, 'z')
      b.cyl('dark', .155, .036, x, .42, d / 2 + .006, 'z')
      b.box('screen', .2, .05, .006, x + .12, .75, d / 2 + .002, .002)
    }
    b.box('taupe', sink - .01, top - .1, .02, w / 2 - sink / 2, .05, d / 2 - .012, .002)
    b.box('marble', w, .04, d, 0, top - .04, 0, .004)
    b.box('white', Math.max(.3, sink - .14), .014, .4, w / 2 - sink / 2, top - .004, .03, .02)
    b.box('steel', Math.max(.24, sink - .2), .012, .34, w / 2 - sink / 2, top + .001, .03, .02)
    tap(b, w / 2 - sink / 2, top, -d / 2 + .08, .3)
    // A counter-height unit has no wall cabinets, for glass-walled rooms.
    if (h < 1.5) return
    const deep = .36, low = 1.42, z = -d / 2 + deep / 2, n = Math.max(2, Math.round(w / .5))
    b.box('travertine', w, low - top, .015, 0, top, -d / 2 + .008, .002)
    b.box('taupe', w, h - low, deep - .03, 0, low, z - .015, .003)
    for (const x of bays(n, w)) b.box('taupe', w / n - .006, h - low - .006, .018, x, low + .003, z + deep / 2 - .012, .002)
    b.box('glow', w - .1, .01, .02, 0, low - .011, z, .001)
  }],
  [/中岛|岛台/, (b, w, h, d) => {
    b.box('dark', w - .2, .08, d - .2, 0, 0)
    b.box('glow', w - .18, .014, d - .18, 0, .082, 0, .002)
    b.box('wood', w - .1, h - .14, d - .26, 0, .1, .06, .004)
    for (const x of bays(3, w - .1)) b.box('metal', .34, .012, .012, x, h - .17, d / 2 - .066, .002)
    b.box('marble', w, .05, d, 0, h - .05, 0, .004)
    for (const s of [-1, 1]) b.box('marble', .05, h - .05, d, s * (w / 2 - .025), 0, 0, .004)
    b.ball('metal', .3, .12, .3, w * .22, h + .06, 0)
  }],
  [/吧台/, (b, w, h, d) => {
    b.box('dark', w - .16, .08, d - .2, 0, 0)
    for (const x of bays(Math.round(w / .06), w - .08)) b.cyl('wood', .026, h - .14, x, .08, d / 2 - .12)
    b.box('wood', w - .06, h - .14, d - .28, 0, .08, -.02, .004)
    b.box('glow', w - .12, .014, .02, 0, h - .075, d / 2 - .08, .002)
    b.box('marble', w, .05, d, 0, h - .05, 0, .008)
    bottles(b, w * .3, h, -d * .2, 4)
  }],
  [/酒柜|水吧/, (b, w, h, d, label) => {
    base(b, w, .9, d, Math.max(2, Math.round(w / .55)))
    const deep = Math.min(.34, d), z = -d / 2 + deep / 2, rise = h - 1.3
    b.box('travertine', w, .4, .02, 0, .9, -d / 2 + .01, .002)
    b.box('dark', w, rise, .02, 0, 1.3, -d / 2 + .01, .002)
    for (const s of [-1, 1]) b.box('wood', .03, rise, deep, s * (w / 2 - .015), 1.3, z, .003)
    const rows = Math.max(2, Math.round(rise / .42))
    for (const i of times(rows + 1, v => v)) {
      const y = 1.3 + i * (rise - .025) / rows
      b.box('wood', w, .025, deep, 0, y, z, .003)
      if (i < rows) { b.box('glow', w - .1, .01, .014, 0, y + .026, -d / 2 + .03, .001); bottles(b, w - .2, y + .025, z, Math.round(w / .17)) }
    }
    b.box('steel', .28, .34, .32, -w / 2 + .3, .9, .04, .03)
    if (/水吧/.test(label)) {
      // Bar sink at the far end from the coffee machine.
      b.box('steel', .42, .012, .34, w / 2 - .36, .896, .05, .02)
      b.box('dark', .37, .012, .29, w / 2 - .36, .9, .05, .02)
      tap(b, w / 2 - .36, .9, -.15, .28)
    }
  }],
  [/台盆|洗手台/, (b, w, h, d) => {
    const top = .84, twin = w > 1.35
    b.box('wood', w, .34, d - .02, 0, top - .38, -.01, .006)
    b.box('metal', w, .01, .006, 0, top - .21, d / 2 - .016, .001)
    b.box('glow', w - .1, .012, .03, 0, top - .395, -.04, .002)
    b.box('marble', w + .01, .04, d, 0, top - .04, 0, .005)
    for (const x of twin ? [-w / 4, w / 4] : [0]) {
      b.box('white', Math.min(.5, w * .6), .12, d * .66, x, top, .03, .05)
      tap(b, x, top, -d / 2 + .05, .24)
    }
    if (h > 1.4) {
      b.box('glow', w * .94, h - 1.1, .01, 0, 1.1, -d / 2 + .008, .003)
      b.box('metal', w * .92, h - 1.12, .03, 0, 1.11, -d / 2 + .025, .01)
      b.box('mirror', w * .9, h - 1.15, .006, 0, 1.125, -d / 2 + .042, .004)
    }
  }],
  [/马桶|坐便/, (b, w, h, d) => {
    b.box('white', w * .72, .36, d * .72, 0, 0, d * .04, .1)
    b.box('white', w, .07, d * .74, 0, .35, d * .1, .034)
    b.box('white', w * .97, .035, d * .7, 0, .42, d * .11, .017)
    b.box('white', w, h - .34, d * .24, 0, .34, -d * .38, .05)
    b.box('metal', .06, .006, .03, 0, h, -d * .38, .002)
  }],
  [/淋浴/, (b, w, h, d) => {
    b.box('white', w, .04, d, 0, 0, 0, .01)
    b.box('steel', Math.min(.6, w * .5), .006, .05, 0, .04, -d / 2 + .12, .001)
    const pane = w * .56
    b.box('glass', pane, h - .06, .01, -w / 2 + pane / 2, .04, d / 2 - .01, .002)
    b.box('metal', w, .024, .03, 0, h - .024, d / 2 - .015, .004)
    b.box('metal', .02, h - .04, .02, -w / 2 + pane, .04, d / 2 - .01, .003)
    b.cyl('metal', .012, h - .95, 0, .9, -d / 2 + .04)
    b.cyl('metal', .01, .32, 0, h - .08, -d / 2 + .2, 'z')
    b.cyl('metal', .13, .012, 0, h - .1, -d / 2 + .36)
    b.box('metal', .26, .04, .04, 0, 1.05, -d / 2 + .05, .008)
  }],
  [/浴缸/, (b, w, h, d) => {
    b.box('white', w, h, d, 0, 0, 0, Math.min(h, d) * .42)
    b.box('steel', w * .78, .004, d * .6, 0, h - .002, 0, .002)
    b.cyl('metal', .016, h + .3, w * .4, 0, -d / 2 - .04)
  }],
  [/梳妆台/, (b, w, h, d) => {
    b.box('wood', w, .16, d, 0, .6, 0, .008)
    b.box('marble', w + .01, .02, d + .01, 0, .76, 0, .004)
    for (const s of [-1, 1]) b.box('metal', .025, .6, d * .8, s * (w / 2 - .05), 0, 0, .004)
    b.cyl('glow', .31, .012, 0, 1.16, -d / 2 + .03, 'z')
    b.cyl('mirror', .28, .012, 0, 1.16, -d / 2 + .04, 'z')
    b.cyl('metal', .03, .07, w * .3, .78, 0)
    b.cyl('accent', .025, .05, w * .22, .78, .05)
  }],
  [/书桌/, (b, w, h, d) => {
    b.box('wood', w, .05, d, 0, h - .05, 0, .012)
    b.box('wood', .4, .16, d * .86, w / 2 - .24, h - .21, 0, .006)
    b.box('metal', .12, .01, .012, w / 2 - .24, h - .13, d * .43 + .004, .002)
    for (const s of [-1, 1]) { b.box('metal', .03, h - .05, .03, s * (w / 2 - .05), 0, d / 2 - .06, .004); b.box('metal', .03, h - .05, .03, s * (w / 2 - .05), 0, -d / 2 + .06, .004) }
    b.box('dark', .36, .016, .25, -.06, h, .02, .005)
    b.box('accent', .2, .03, .14, -w / 2 + .2, h, -.04, .004)
  }],
  [/书柜/, (b, w, h, d) => {
    b.box('dark', w, h, .02, 0, 0, -d / 2 + .01, .002)
    const cols = Math.max(2, Math.round(w / .8)), rows = 5, low = .5
    doors(b, w, low - .06, d, { y: .06, count: cols * 2, handle: null })
    for (const i of times(cols + 1, v => v)) b.box('wood', .03, h, d, -w / 2 + .015 + i * (w - .03) / cols, 0, 0, .003)
    for (const r of times(rows + 1, v => v)) {
      const y = low + r * (h - low - .03) / rows
      b.box('wood', w, .028, d, 0, y, 0, .003)
      if (r === rows) continue
      b.box('glow', w - .08, .01, .012, 0, y + .03, -d / 2 + .03, .001)
      for (const [c, x] of bays(cols, w).entries()) {
        const n = 3 + (r * 2 + c) % 4
        for (const k of times(n, v => v)) b.box(['accent', 'linen', 'dark', 'taupe'][(k + r + c) % 4], .034, .2 + ((k * 3 + r) % 4) * .016, d * .6, x - w / cols * .36 + k * .04, y + .028, 0, .003)
        if ((r + c) % 2) b.ball('metal', .13, .15, .13, x + w / cols * .24, y + .1, 0)
      }
    }
  }],
  [/衣柜|衣帽柜/, (b, w, h, d) => {
    const n = Math.max(2, Math.round(w / .5)), bay = w / n
    b.box('dark', w, .07, d - .06, 0, 0, -.02)
    b.box('wood', w, .04, d, 0, h - .04, 0, .003)
    // One lit glass bay, the rest closed.
    const [first, ...rest] = bays(n, w)
    b.box('dark', bay, h - .11, .02, first, .07, -d / 2 + .01, .002)
    for (const s of [-1, 1]) b.box('wood', .02, h - .11, d - .03, first + s * (bay / 2 - .01), .07, -.015, .002)
    for (const y of [.45, 1.05]) b.box('wood', bay - .04, .02, d - .06, first, y, -.02, .002)
    b.cyl('metal', .01, bay - .05, first, h - .28, -.02, 'x')
    for (const [i, x] of bays(5, bay - .12).entries()) b.box(['linen', 'taupe', 'accent', 'dark', 'linen'][i], .035, .74, d * .6, first + x, h - 1.04, -.02, .012)
    b.box('glow', .014, h - .16, .014, first - bay / 2 + .03, .1, d / 2 - .06, .001)
    b.box('glass', bay - .02, h - .12, .008, first, .075, d / 2 - .008, .001)
    b.box('metal', bay - .01, .014, .016, first, .075, d / 2 - .006, .001)
    b.box('metal', bay - .01, .014, .016, first, h - .06, d / 2 - .006, .001)
    for (const [i, x] of rest.entries()) {
      b.box('wood', bay, h - .11, d - .04, x, .07, -.02, .002)
      b.box('wood', bay - .005, h - .115, .022, x, .072, d / 2 - .012, .002)
      b.box('metal', .014, 1, .018, x + (i % 2 ? -1 : 1) * (bay / 2 - .035), .72, d / 2 + .004, .003)
    }
  }],
  [/鞋柜|端景柜|餐边柜|斗柜/, (b, w, h, d) => {
    for (const x of [-1, 1]) b.box('metal', .03, .14, d * .8, x * (w / 2 - .14), 0, 0, .004)
    const n = Math.max(2, Math.round(w / .5))
    b.box('wood', w, h - .17, d - .02, 0, .14, -.01, .008)
    for (const x of bays(n, w)) b.box('wood', w / n - .006, h - .2, .02, x, .155, d / 2 - .01, .003)
    b.box('metal', w, .012, .012, 0, h - .05, d / 2 - .002, .002)
    b.box('marble', w + .01, .03, d + .01, 0, h - .03, 0, .005)
    b.ball('metal', .22, .26, .22, -w * .3, h + .12, 0)
    b.box('accent', .26, .05, .18, w * .24, h, 0, .004)
  }],
  [/圆镜/, (b, w, h) => { b.cyl('metal', w / 2, .03, 0, h / 2, 0, 'z'); b.cyl('mirror', w / 2 - .025, .036, 0, h / 2, 0, 'z') }],
  [/装饰画|挂画/, (b, w, h, d) => {
    b.box('metal', w, h, Math.min(d, .035), 0, 0, 0, .003)
    b.box('linen', w - .03, h - .03, .006, 0, .015, .019, .002)
    b.box('accent', w * .34, h * .5, .004, -w * .12, h * .2, .023, .002)
    b.cyl('taupe', Math.min(w, h) * .2, .004, w * .16, h * .6, .024, 'z')
    b.box('metal', w * .5, .012, .004, w * .04, h * .3, .026, .001)
  }]
]

/** 按名称匹配模型。未匹配时返回 null，由渲染端使用旧的通用造型。 */
// Static equivalents for the offline builder. Animated front assemblies live in appliances.js.
function applianceParts(b,type,w,h,d) {
  const z=d/2
  if(type==='hob') {
    b.box('dark',w,h,d,0,0,0,.004)
    for(const x of [-w*.25,w*.25]) {b.cyl('steel',Math.min(.1,w*.13),.012,x,h,0);b.cyl('dark',Math.min(.06,w*.08),.02,x,h+.002,0)}
  } else if(type==='hood') {
    b.box('steel',w,h,d,0,0,0,.006)
    b.box('dark',w-.1,.006,d-.1,0,-.006,0,.001)
  } else if(type==='tv') {
    b.box('dark',w,h,d)
    b.box('screen',w*.98,h*.96,.004,0,h*.02,z+.003)
  } else if(type==='fan') {
    b.cyl('dark',Math.min(w,d)*.44,.035)
    b.cyl('steel',.02,h*.76)
    b.cyl('steel',w*.47,.06,0,h-w*.53,0,'z')
    b.cyl('dark',w*.41,.04,0,h-w*.53,.04,'z')
    b.cyl('metal',w*.08,.03,0,h-w*.53,.075,'z')
  } else if(['water','coffee','faucet','shower'].includes(type)) {
    const tap=type==='faucet'||type==='shower'
    b.box(tap?'steel':'dark',w*(tap?.16:1),h,d*.35,0,0,-d*.3)
    b.box(tap?'steel':'white',w,h*(tap?.05:.24),d,0,h*(tap?.87:.62))
    if(!tap){b.box('steel',w,h*.08,d);b.cyl('white',w*.2,h*.25,0,h*.08,d*.2)}
  } else {
    b.box('white',w,h,d-.02,0,0,-.01)
    if(['washer','dryer'].includes(type)) {
      const r=Math.min(w*.36,h*.31)
      b.cyl('steel',r,.026,0,h*.44,z,'z')
      b.cyl('dark',r*.85,.01,0,h*.44,z+.017,'z')
      b.box('screen',w*.8,h*.09,.02,0,h*.84,z)
    } else if(['ac','purifier'].includes(type)) {
      for(let i=0;i<5;i++) b.box('dark',w*.8,h*.022,.012,0,h*(.14+i*.04),z)
    } else {
      b.box(['microwave','oven','bar'].includes(type)?'dark':'steel',w*.99,h*.98,.022,0,h*.01,z-.01)
      b.box('metal',w*.71,.022,.026,0,h*.78,z+.012)
    }
  }
}

export function itemModel(item) {
  const label = item.name || ''
  const hit = models.find(([pattern]) => pattern.test(label))
  const b = builder(), [w, h, d] = item.size || [.9, .8, .9]
  const type=identify(item)
  if(!hit || (type==='washer'&&!/家政柜|洗烘/.test(label)) || (type==='fridge'&&!/嵌入|双门/.test(label))) {
    if(['none','cabinet','custom','lamp'].includes(type)) return null
    if(type==='ac'&&/出风口|回风口/.test(label)) return null
    applianceParts(b,type,w,h,d)
    return b.parts
  }
  hit[1](b, w, h, d, label)
  return b.parts
}

/** 意式轻奢材质。wood 使用所在房间的木饰面。 */
export const modelMaterials = {
  fabric: ['#e2d7c6', .9, 0], linen: ['#f1eadf', .92, 0], taupe: ['#a89883', .86, 0], accent: ['#935532', .55, .02], rug: ['#cbbfac', .97, 0],
  foliage: ['#5d7347', .85, 0], maple: ['#a4552f', .85, 0], moss: ['#6f7f48', .98, 0], stone: ['#8d867b', .9, 0], gravel: ['#d8d0c2', .98, 0],
  marble: ['#f0ebe3', .2, .04], travertine: ['#d9cab4', .6, 0], metal: ['#b98457', .32, .55], dark: ['#2a2522', .42, .25], steel: ['#b9b4ac', .32, .7],
  plaster: ['#f1ece4', .84, 0], white: ['#f8f6f1', .18, 0], mirror: ['#e6ecec', .12, .5], screen: ['#0d0f12', .16, .3], glass: ['#dfe6e2', .05, .1], glow: ['#fff0d6', .4, 0]
}
