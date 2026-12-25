// 后台线程：解压光照贴图和模型，不卡住画面。
import { lightTexels, openModel } from './photo-codec.js'

const plain = async data => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
const pictures = []

async function run({ kind, files, info, mips }) {
  const open = await Promise.all(files.map(plain))
  if (kind === 'model') { const glb = openModel(open[0], pictures); return [glb, [glb]] }
  const layers = []
  for (const bytes of open) for (let at = 0; at < bytes.length;) { const size = info.sizes[layers.length]; layers.push(bytes.subarray(at, at + size)); at += size }
  const made = lightTexels(layers, info, mips)
  return [made, [made.data.buffer]]
}

// 逐个处理：后面的模型会用到前面模型带来的贴图。
let turn = Promise.resolve()
onmessage = ({ data }) => {
  turn = turn.then(() => run(data)).then(([result, moved]) => postMessage({ id: data.id, result }, moved), e => postMessage({ id: data.id, error: String(e?.message || e) }))
}
