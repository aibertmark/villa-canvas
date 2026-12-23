import * as THREE from 'three'
import { paintSwatch } from './swatches.js'

// 材质没有写粗糙度时，按使用部位取值。
const DEFAULT_ROUGHNESS = { floor: 0.62, wall: 0.86, wood: 0.53 }
const FADE_MS = 300
const FADE_PIXELS = 256

function toTexture(image, { tileMeters = 2, grainAngle = 0 } = {}, colorSpace = THREE.SRGBColorSpace) {
  const texture = new THREE.Texture(image)
  Object.assign(texture, { colorSpace, anisotropy: 4, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping })
  // 几何的 UV 以 2 米为一个单位。
  texture.repeat.setScalar(2 / (tileMeters || 2))
  texture.rotation = grainAngle * THREE.MathUtils.DEG2RAD
  texture.needsUpdate = true
  return texture
}

const fetchImage = file => new THREE.ImageLoader().loadAsync(`/assets/${encodeURIComponent(file)}`)

/** 两张贴图之间的渐变。中途再次换材质时，从当时画面上的混合结果继续。 */
class Fade {
  constructor(from, to) {
    this.from = from.image
    this.to = to
    this.began = performance.now()
    this.pen = document.createElement('canvas').getContext('2d', { alpha: false })
    this.pen.canvas.width = this.pen.canvas.height = FADE_PIXELS
    this.texture = toTexture(this.pen.canvas)
    this.texture.repeat.copy(to.repeat)
    this.texture.rotation = to.rotation
    this.texture.minFilter = THREE.LinearFilter
    this.texture.generateMipmaps = false
    this.mix(0)
  }

  mix(amount) {
    for (const [image, alpha] of [[this.from, 1], [this.to.image, amount]]) {
      if (!alpha) continue
      this.pen.globalAlpha = alpha
      this.pen.drawImage(image, 0, 0, FADE_PIXELS, FADE_PIXELS)
    }
    this.texture.needsUpdate = true
  }
}

/**
 * 管理房屋表面的材质。每个表面是一个固定的 MeshStandardMaterial（create），
 * 换饰面时只换它的贴图与参数（select），网格不用重建。
 * 照片贴图没到之前先用程序绘制的底图；载入失败就一直用底图，每个文件只提示一次。
 */
export function createSurfaces(materials, redraw, report) {
  const library = new Map()
  for (const item of materials) library.set(item.id, item)

  const shown = new Map() // 表面材质 → 当前应显示的材质条目，未选时为 null
  const fades = new Map() // 表面材质 → Fade
  const swatches = new Map() // 条目 → 底图
  const photos = new Map() // 条目 → { texture, promise }
  const details = new Map() // 法线或粗糙度贴图的参数串 → Promise<贴图 | null>
  let closed = false

  function remember(store, key, build) {
    if (!store.has(key)) store.set(key, build())
    return store.get(key)
  }

  const swatchOf = item => remember(swatches, item, () => toTexture(paintSwatch(item), item))

  function photoOf(item) {
    return remember(photos, item, () => {
      const entry = { texture: null }
      entry.promise = fetchImage(item.texture).then(image => {
        if (!closed && library.get(item.id) === item) entry.texture = toTexture(image, item)
      }, () => {
        photos.delete(item)
        if (!closed) report('有一张材质贴图没能载入，已改用纯色底图显示。')
      })
      return entry
    })
  }

  function detailOf(item, slot) {
    const key = [item[slot], item.tileMeters, item.grainAngle].join('|')
    return remember(details, key, () => fetchImage(item[slot])
      .then(image => closed ? null : toTexture(image, item, THREE.NoColorSpace), () => null))
  }

  function show(surface, texture, animate) {
    const running = fades.get(surface)
    const current = surface.map
    if (current === texture && !running) return
    fades.delete(surface)
    if (animate && current && current !== texture) {
      const fade = new Fade(current, texture)
      fades.set(surface, fade)
      surface.map = fade.texture
    } else {
      surface.map = texture
    }
    running?.texture.dispose()
    surface.needsUpdate = true
    redraw()
  }

  function applyDetails(surface, item) {
    const stillWanted = () => !closed && shown.get(surface) === item
    surface.normalMap = surface.roughnessMap = null
    surface.bumpScale = item.bumpScale ?? 0
    surface.bumpMap = surface.bumpScale ? swatchOf(item) : null
    for (const slot of ['roughnessMap', 'normalMap'].filter(name => item[name])) {
      detailOf(item, slot).then(texture => {
        if (!texture || !stillWanted()) return
        surface[slot] = texture
        if (slot === 'normalMap') {
          // 有了真实法线就不再用底图模拟凹凸。
          surface.bumpMap = null
          surface.normalScale.set(0.55, 0.55)
        }
        surface.needsUpdate = true
        redraw()
      })
    }
  }

  function dress(surface, item, animate) {
    shown.set(surface, item)
    surface.metalness = item.metalness ?? 0
    surface.roughness = item.roughness ?? surface.userData.baseRoughness
    applyDetails(surface, item)
    surface.needsUpdate = true
    if (!item.texture) return show(surface, swatchOf(item), animate)
    const photo = photoOf(item)
    if (photo.texture) return show(surface, photo.texture, animate)
    // 等照片时保留原来的饰面，第一次显示才用底图垫着。
    if (!surface.map) show(surface, swatchOf(item), false)
    photo.promise.then(() => {
      if (!closed && shown.get(surface) === item) show(surface, photo.texture ?? swatchOf(item), animate)
    })
  }

  return {
    create(use) {
      const surface = new THREE.MeshStandardMaterial({ roughness: DEFAULT_ROUGHNESS[use] })
      surface.userData.baseRoughness = surface.roughness
      shown.set(surface, null)
      return surface
    },

    select(surface, id, animate) {
      const item = library.get(id)
      if (item && shown.get(surface) !== item) dress(surface, item, animate)
    },

    /** 新增或修改一种材质，正在使用它的表面立即更新。 */
    register(item) {
      if (!item?.id) return
      const old = library.get(item.id)
      library.set(item.id, item)
      const wearing = old ? [...shown].filter(([, current]) => current === old) : []
      for (const [surface] of wearing) {
        // 编辑可能是在原对象上改的，先清空记录才会重新取图。
        surface.map = null
        shown.set(surface, null)
      }
      for (const stale of new Set([old, item])) {
        swatches.get(stale)?.dispose()
        photos.get(stale)?.texture?.dispose()
        swatches.delete(stale)
        photos.delete(stale)
      }
      for (const [surface] of wearing) dress(surface, item, false)
      redraw()
    },

    /** 推进所有渐变，返回是否还需要下一帧。reduced 为系统的减少动态效果设置。 */
    advance(now, reduced) {
      for (const [surface, fade] of [...fades]) {
        const t = reduced ? 1 : THREE.MathUtils.smoothstep(now - fade.began, 0, FADE_MS)
        if (t < 1) {
          fade.mix(t)
          continue
        }
        fades.delete(surface)
        surface.map = fade.to
        surface.needsUpdate = true
        fade.texture.dispose()
      }
      return fades.size > 0
    },

    dispose() {
      closed = true
      const textures = [...swatches.values(), ...Array.from(photos.values(), p => p.texture), ...Array.from(fades.values(), f => f.texture)]
      for (const resource of [...shown.keys(), ...textures]) resource?.dispose()
      for (const loading of details.values()) loading.then(texture => texture?.dispose())
      for (const store of [library, shown, fades, swatches, photos, details]) store.clear()
    }
  }
}
