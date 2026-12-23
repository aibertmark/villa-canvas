// 程序绘制的材质底图，没有照片贴图时使用。同一材质每次画出来都一样，导出的图可以前后对照。

const SIDE = 512

/** 可复现的伪随机数（mulberry32），返回 0–1。 */
function randomFrom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

const black = alpha => `rgb(24 14 6 / ${alpha})`
const white = alpha => `rgb(255 247 226 / ${alpha})`

// 六列木板。深浅只在底色上叠明暗，木纹是一组相位相近的缓波，板缝错开。
function planks(pen, random, contrast) {
  const columns = 6
  const board = SIDE / columns
  for (let column = 0; column < columns; column++) {
    const left = column * board
    const tone = random() - 0.5
    pen.fillStyle = tone < 0 ? black(-tone * 0.14 * contrast) : white(tone * 0.16)
    pen.fillRect(left, 0, board, SIDE)

    pen.save()
    pen.beginPath()
    pen.rect(left, 0, board, SIDE)
    pen.clip()
    const phase = random() * Math.PI * 2
    for (let x = left - 3; x < left + board + 3; x += 0.7 + random() * 1.5) {
      const sway = 1 + random() * 1.8
      pen.strokeStyle = random() < 0.62 ? black(0.03 + random() * 0.07 * contrast) : white(0.05)
      pen.lineWidth = 0.4 + random() * 0.7
      pen.beginPath()
      for (let y = 0; y <= SIDE; y += 32) {
        // 整数个周期，上下平铺时纹理能接上。
        const offset = Math.sin(y / SIDE * Math.PI * 2 + phase) * sway
        if (y) pen.lineTo(x + offset, y)
        else pen.moveTo(x + offset, y)
      }
      pen.stroke()
    }
    pen.restore()

    pen.fillStyle = black(0.2 * contrast)
    pen.fillRect(left, 0, 1, SIDE)
    pen.fillRect(left, Math.floor(((column * 0.37) % 1) * SIDE), board, 1)
  }
}

// 细颗粒石材：大片柔和的云斑，加疏密不一的小点，四边一道砖缝。
function speckle(pen, random) {
  for (let i = 0; i < 26; i++) {
    const [x, y, r] = [random() * SIDE, random() * SIDE, 40 + random() * 90]
    const cloud = pen.createRadialGradient(x, y, 0, x, y, r)
    cloud.addColorStop(0, i % 2 ? black(0.035) : white(0.07))
    cloud.addColorStop(1, i % 2 ? black(0) : white(0))
    pen.fillStyle = cloud
    pen.fillRect(x - r, y - r, 2 * r, 2 * r)
  }
  for (let i = 0; i < 5200; i++) {
    pen.fillStyle = random() < 0.55 ? black(0.03 + random() * 0.05) : white(0.1)
    pen.beginPath()
    pen.arc(random() * SIDE, random() * SIDE, 0.3 + random() ** 3 * 1.5, 0, Math.PI * 2)
    pen.fill()
  }
  seam(pen, black(0.2))
}

// 鱼肚白、潘多拉一类大理石：从上到下的折线脉络。
function veins(pen, random) {
  for (let i = 0; i < 16; i++) {
    pen.strokeStyle = i % 3 === 0 ? '#8c7d6b26' : '#5e60641c'
    pen.lineWidth = 0.8 + random() * 2.4
    pen.beginPath()
    let x = random() * SIDE
    pen.moveTo(x, 0)
    for (let step = 1; step <= 6; step++) {
      x += (random() - 0.48) * 70
      pen.lineTo(x, step / 6 * SIDE)
    }
    pen.stroke()
  }
  seam(pen, '#3029211c')
}

// 洞石：横向层理加细长孔洞。
function strata(pen, random) {
  for (let i = 0; i < 180; i++) {
    const y = random() * SIDE
    const thickness = 1 + random() * 3.5
    pen.fillStyle = random() < 0.5 ? '#594b3b12' : '#fffaf018'
    pen.fillRect(0, y, SIDE, thickness)
  }
  pen.fillStyle = '#4a3d3018'
  for (let i = 0; i < 420; i++) pen.fillRect(random() * SIDE, random() * SIDE, 3 + random() * 14, 1 + random() * 2)
  seam(pen, '#30292120')
}

function seam(pen, color) {
  pen.lineWidth = 1
  pen.strokeStyle = color
  pen.strokeRect(0, 0, SIDE, SIDE)
}

const PAINTERS = {
  oak: (pen, random) => planks(pen, random, 1),
  walnut: (pen, random) => planks(pen, random, 1.9),
  marble: veins,
  travertine: strata
}

export function paintSwatch({ color, pattern = 'plain' }) {
  const flat = !pattern || pattern === 'plain'
  const pen = document.createElement('canvas').getContext('2d', { alpha: false })
  pen.canvas.width = pen.canvas.height = flat ? 1 : SIDE
  pen.fillStyle = color
  pen.fillRect(0, 0, pen.canvas.width, pen.canvas.height)
  if (!flat) (PAINTERS[pattern] ?? speckle)(pen, randomFrom(pattern.length * 9973))
  return pen.canvas
}
