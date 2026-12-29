import { createHash } from 'node:crypto'
import path from 'node:path'

export const HOST = '127.0.0.1'

const textTypes = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', csv: 'text/csv',
  json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain' }
const binaryTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', dxf: 'application/dxf', hdr: 'image/vnd.radiance', m4a: 'audio/mp4', exr: 'image/x-exr' }

/** 按扩展名取 Content-Type，未知类型返回 undefined，由调用处决定默认值。 */
export function contentType(name) {
  const extension = path.extname('x' + name).slice(1).toLowerCase()
  return textTypes[extension] ? textTypes[extension] + '; charset=utf-8' : binaryTypes[extension]
}

// 浏览器能取到的程序文件逐个登记，不开放整个目录。
const pageModules = `
  main dom panels scene surfaces swatches furnish furnish-kit plan svg plan-tools geometry editor dxf mep calibrate cad validate rules
  visual stair models ceiling facade facade-light lighting surface-field walk devices immersive interactions
  appliances interaction-panel studio studio-panel stage view detail detail-panel review review-panel design pano-viewer
  photo-walk photo-packed photo-codec photo-codec-worker photo-panel clients-panel library-panel render-extras sunlight sun-panel narration budget budget-advice budget-ai-panel budget-items budget-panel budget-xlsx`.trim().split(/\s+/)
const threeAddons = `
  geometries/RoundedBoxGeometry environments/RoomEnvironment utils/BufferGeometryUtils
  loaders/GLTFLoader loaders/HDRLoader loaders/EXRLoader libs/fflate.module math/SimplexNoise
  postprocessing/EffectComposer postprocessing/RenderPass postprocessing/SSAOPass postprocessing/OutputPass
  postprocessing/Pass postprocessing/MaskPass postprocessing/ShaderPass postprocessing/SSRPass
  shaders/CopyShader shaders/SSAOShader shaders/OutputShader shaders/SSRShader shaders/FXAAShader`.trim().split(/\s+/)

export const programFiles = new Map([['/src/style.css', 'src/style.css']])
for (const name of pageModules) programFiles.set(`/src/${name}.js`, `src/${name}.js`)
for (const name of ['module', 'core']) programFiles.set(`/vendor/three.${name}.js`, `node_modules/three/build/three.${name}.js`)
for (const name of threeAddons) programFiles.set(`/vendor/addons/${name}.js`, `node_modules/three/examples/jsm/${name}.js`)
programFiles.set('/vendor/dxf.js', 'node_modules/@tarikjabiri/dxf/lib/index.mjs')

/** 每个响应都带的安全头。页面里唯一的内联脚本是 importmap，按内容哈希放行。 */
export function securityHeaders(html) {
  const opening = '<script type="importmap">'
  const from = html.indexOf(opening) + opening.length
  const inline = html.slice(from, html.indexOf('</script>', from))
  const digest = createHash('sha256').update(inline).digest('base64')
  const policy = {
    'default-src': "'none'",
    'script-src': `'self' 'sha256-${digest}'`,
    'style-src': "'self' 'unsafe-inline'",
    'img-src': "'self' data: blob: https://cdn.polyhaven.com https://public.blenderkit.com",
    'media-src': "'self' blob:",
    'connect-src': "'self' blob:",
    'frame-ancestors': "'none'",
    'form-action': "'none'",
    'base-uri': "'none'"
  }
  return {
    'Content-Security-Policy': Object.entries(policy).map(rule => rule.join(' ')).join('; '),
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  }
}

/** 只接受本机页面自己的请求，防止其他网站借浏览器访问本地服务，也防 DNS 重绑定。 */
export function fromThisPage(req) {
  const authority = `${HOST}:${req.socket.localPort}`
  const { host, origin } = req.headers
  if (host !== authority) return false
  if (origin !== undefined && origin !== '' && origin !== `http://${authority}`) return false
  // 从一个项目窗口打开另一位客户的项目时，端口不同，浏览器会标成 same-site。只放行打开首页，接口仍然拒绝。
  if (req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-site'] === 'same-site') return true
  return !/^(?:cross|same)-site$/.test(req.headers['sec-fetch-site'] ?? '')
}

export const isRead = method => method === 'GET' || method === 'HEAD'
