// 读写 GLB 的说明部分：量尺寸、查材质、把模型摆正到原点。不解码网格和贴图。
const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a

/** 把 GLB 拆成说明和其余数据。不是完整的 GLB 就报错。 */
export function readGlb(bytes) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length < 20 || buffer.readUInt32LE(0) !== MAGIC || buffer.readUInt32LE(4) !== 2) throw Error('不是 GLB 模型文件')
  const length = buffer.readUInt32LE(12)
  if (buffer.readUInt32LE(8) > buffer.length || buffer.readUInt32LE(16) !== JSON_CHUNK || 20 + length > buffer.length) throw Error('GLB 文件不完整')
  try { return { json: JSON.parse(buffer.toString('utf8', 20, 20 + length)), rest: buffer.subarray(20 + length, buffer.readUInt32LE(8)) } } catch { throw Error('GLB 说明部分已损坏') }
}

function writeGlb(json, rest) {
  const text = Buffer.from(JSON.stringify(json)), body = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]), head = Buffer.alloc(20)
  head.writeUInt32LE(MAGIC, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + body.length + rest.length, 8)
  head.writeUInt32LE(body.length, 12); head.writeUInt32LE(JSON_CHUNK, 16)
  return Buffer.concat([head, body, rest])
}

const times = (a, b) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + i % 4] * b[(i >> 2) * 4 + k], 0))
function placed({ matrix, translation: t = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: s = [1, 1, 1] }) {
  if (matrix) return matrix
  return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, ...t, 1]
}

/** 网页载入后的外框 {min, max}，米。没有网格返回 null。 */
export function glbBounds(json) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  const visit = (index, parent, depth) => {
    const node = json.nodes?.[index]
    if (!node || depth > 200) return
    const at = times(parent, placed(node))
    for (const { attributes } of json.meshes?.[node.mesh]?.primitives || []) {
      const box = json.accessors?.[attributes?.POSITION]
      if (!box?.min || !box.max) continue
      for (let corner = 0; corner < 8; corner++) {
        const p = [0, 1, 2].map(k => (corner >> k & 1 ? box.max : box.min)[k])
        for (let k = 0; k < 3; k++) {
          const v = at[k] * p[0] + at[4 + k] * p[1] + at[8 + k] * p[2] + at[12 + k]
          min[k] = Math.min(min[k], v); max[k] = Math.max(max[k], v)
        }
      }
    }
    for (const child of node.children || []) visit(child, at, depth + 1)
  }
  for (const index of json.scenes?.[json.scene ?? 0]?.nodes || []) visit(index, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0)
  return Number.isFinite(min[0]) ? { min, max } : null
}

const round = v => Math.round(v * 1000) / 1000
export const boundsSize = ({ min, max }) => min.map((v, k) => round(max[k] - v))
/** 底面中心离原点多远，米。 */
export const offCentre = ({ min, max }) => Math.hypot((min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2)

/** 底面中心移到原点。原有节点的编号不变，已经在原点的原样返回。 */
export function centreGlb(bytes) {
  const { json, rest } = readGlb(bytes), box = glbBounds(json)
  if (!box || offCentre(box) < .01) return bytes
  const scene = json.scenes[json.scene ?? 0]
  json.nodes.push({ name: 'centred', translation: [-(box.min[0] + box.max[0]) / 2, -box.min[1], -(box.min[2] + box.max[2]) / 2], children: scene.nodes })
  scene.nodes = [json.nodes.length - 1]
  return writeGlb(json, rest)
}
