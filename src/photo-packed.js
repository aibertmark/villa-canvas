// 客户分享包的载入：先取起始房间，其余在后台补齐。
import * as T from 'three'

/** 手机和内存小的电脑只用粗一级的光照贴图。 */
const modest = () => (matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 820) || navigator.deviceMemory <= 4

function thread() {
  const worker = new Worker(new URL('./photo-codec-worker.js', import.meta.url), { type: 'module' }), waiting = new Map()
  let n = 0, broken
  worker.onmessage = ({ data: { id, result, error } }) => { const [ok, no] = waiting.get(id); waiting.delete(id); error ? no(Error(error)) : ok(result) }
  worker.onerror = () => { broken = Error('照片级素材无法解压'); for (const [, no] of waiting.values()) no(broken); waiting.clear() }
  return {
    ask: (job, moved = []) => broken ? Promise.reject(broken) : new Promise((ok, no) => { waiting.set(++n, [ok, no]); worker.postMessage({ ...job, id: n }, moved) }),
    stop() { worker.terminate(); for (const [, no] of waiting.values()) no(Error('已停止载入')); waiting.clear() }
  }
}

export function packedStore(root) {
  const lights = thread(), models = thread(), finer = [], coming = new Map(), small = modest()
  let turn = Promise.resolve()
  let stopped = false
  // 网络偶尔中断时再试两次，不让一个文件毁掉整个画面。
  const fetched = async (file, left = 2) => {
    try {
      const res = await fetch(root + file)
      if (!res.ok) throw Error('照片级漫游素材缺失')
      return await res.arrayBuffer()
    } catch (e) {
      if (!left || stopped) throw e
      await new Promise(done => setTimeout(done, 1500 * (3 - left)))
      return fetched(file, left - 1)
    }
  }
  const fill = (map, { data, w, h, levels }) => {
    const mips = []
    for (let i = 0, at = 0, a = w, b = h; i < levels; i++) { mips.push({ data: data.subarray(at, at + a * b), width: a, height: b }); at += a * b; a = Math.max(1, a >> 1); b = Math.max(1, b >> 1) }
    map.image = { data: mips[0].data, width: w, height: h }
    map.mipmaps = levels > 1 ? mips : []
    // 送进显卡后，内存里那份就不用留了。
    map.onUpdate = () => { map.mipmaps = []; map.image.data = null }
    map.needsUpdate = true
  }
  return {
    async light(info) {
      const [coarse, fine] = info.files, first = await fetched(coarse), mips = info.levels > 1
      const map = new T.DataTexture(null, 1, 1, T.RGBFormat, T.UnsignedInt5999Type)
      map.minFilter = mips ? T.LinearMipmapLinearFilter : T.LinearFilter
      map.magFilter = T.LinearFilter
      map.anisotropy = 4
      fill(map, await lights.ask({ kind: 'light', files: [first], info, mips }))
      if (fine && !small) finer.push(async () => {
        const made = await lights.ask({ kind: 'light', files: [first, await fetched(fine)], info, mips })
        map.dispose() // 尺寸变了，显卡里要重新分配
        fill(map, made)
      })
      return map
    },
    /** 提前开始下载。 */
    expect(file) { const data = fetched(file); data.catch(() => {}); coming.set(file, data) },
    /** 按打包时的先后打开。 */
    model(file) {
      const data = coming.get(file) || fetched(file), before = turn
      coming.delete(file)
      const opened = (async () => { const file = await data; await before; return models.ask({ kind: 'model', files: [file] }, [file]) })()
      turn = opened.catch(() => {})
      return opened
    },
    /** 其余都到齐后，逐张换成最细的光照贴图。 */
    async refine() { for (const step of finer.splice(0)) { if (stopped) return; await step() } },
    stop() { stopped = true; lights.stop(); models.stop() }
  }
}
