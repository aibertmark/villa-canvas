#!/usr/bin/env node
// 发布前检查 Git 暂存区：文件必须逐个登记，内容不得带个人资料或密钥。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

// 目录 → 文件名。新增公开文件时在这里登记。
const PUBLISHED = {
  '': '.gitignore AGENTS.md LICENSE README.md index.html package-lock.json package.json server.mjs',
  blender: `asset_qa.py assets_helper.py bake_facade.py bake_walk.py build_scene.py render_scene.py
    photo_bake.py photo_cast.py photo_common.py photo_decor.py photo_denoise.py photo_export.py photo_flipfix.py photo_geom.py photo_gpu.py photo_grade.py
    photo_kind.py photo_mats.py photo_pack.py photo_prep.py photo_probe.py photo_raster.py photo_requirements.txt photo_shell.py photo_spread.py
    photo_sun.py photo_trim.py photo_zone.py share_images.py`,
  cloud: 'Dockerfile.runpod colab_drive_runner.py colab_render_worker.py drive_walk.py modal_blender.py photo_worker.py runpod_handler.py walk_worker.py',
  docs: 'ARCHITECTURE.md BLENDER_MCP.md CLOUD_RENDER.md DATA.md',
  example: 'project.json tour.json',
  mcp: 'budget.mjs clients.mjs describe.mjs interaction.mjs library.mjs server.mjs share.mjs store.mjs tools.mjs',
  scripts: 'check-public.mjs narrate.mjs',
  server: 'files.mjs web.mjs',
  'skills/cloud-delivery': 'SKILL.md',
  'skills/photoreal': 'SKILL.md',
  src: `appliances.js blender.js budget-advice.js budget-ai-panel.js budget-ai.js budget-items.js budget-panel.js budget-xlsx.js budget.js cad.js calibrate.js ceiling.js clients-panel.js clients.js design.js detail-panel.js detail.js devices.js dom.js
    dxf.js dxf-read.js dxf-rooms.js editor.js facade-light.js facade.js furnish-kit.js furnish.js furniture-ai.js geometry.js glb.js immersive.js
    interaction-panel.js interactions.js library-panel.js library.js lighting.js main.js mep-ai.js mep.js model-library.js models.js narration.js panels.js
    pano-viewer.js photo-codec-worker.js photo-codec.js photo-packed.js photo-panel.js photo-walk.js plan-tools.js plan.js render-extras.js review-panel.js review.js
    rules.js scene.js stage.js stair.js studio-panel.js studio.js style.css sun-panel.js sunlight.js surface-field.js surfaces.js svg.js
    swatches.js validate.js view.js vision.js visual.js walk.js`,
  'src/render': `asset-qa.js background.js cloud-walk.js colab-cli.js colab-drive.js config.js drive.js enhance.js flow.js local-metal.js
    manager.js modal.js photo-cloud-jobs.js photo-cloud.js photo-jobs.js photo-setup.js runpod.js walk-jobs.js`,
  'src/share': 'compact.js encode.js index.html jobs.js pack.js page.css page.js preview.js publish.js review-page.js review.js worker.js wrangler.toml',
  tests: `ai-plan.test.mjs budget-ai.test.mjs budget.test.mjs cad-points.test.mjs cad.test.mjs calibrate.test.mjs ceiling.test.mjs clients.test.mjs design.test.mjs detail.test.mjs
    drive-auth.test.mjs drive.test.mjs dxf.test.mjs cad-read.test.mjs cad-drawings.mjs enhance.test.mjs entry.test.mjs facade-light.test.mjs
    facade.test.mjs field-fill.test.mjs hd-flow.test.mjs interaction.test.mjs mcp.test.mjs mep.test.mjs
    model-library.test.mjs models.test.mjs narration.test.mjs photo-cloud-jobs.test.mjs photo-cloud.test.mjs photo-codec.test.mjs photo-jobs.test.mjs photo-setup.test.mjs photo-walk.test.mjs plan-tools.test.mjs reflection-depth.test.mjs
    render-qa.test.mjs render.test.mjs review.test.mjs server.test.mjs share-review.test.mjs share.test.mjs stair.test.mjs studio.test.mjs sunlight.test.mjs support.mjs
    validate.test.mjs vision.test.mjs walk-cloud.test.mjs walk.test.mjs`
}

// 示例必须保持虚构，改动后核对内容，再更新这里的摘要。
const FICTIONAL = {
  'example/project.json': 'b8287526bec55b4c5921d45a0f9780ccae76364c11bb6aae1bc005c80add56f2',
  'example/tour.json': '13990b1ff9b26996658226b694e6fae2f5e8b3ba977e206cfaa835711bcd6fdc'
}

const MAX_BYTES = 192 * 1024
const LEAKS = {
  '二进制或乱码内容': /\0|\ufffd/,
  '本机绝对路径': /(?<![\w.:/\\-])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/](?![\\/])|file:\/\/)/,
  '邮箱地址': /[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/i,
  '私人网盘链接': /\b(?:docs|drive)\.google\.com\//i,
  '访问令牌': /\b(?:gh[oprsu]_|github_pat_|sk-)[A-Za-z\d_-]{16,}/,
  '私钥': /BEGIN (?:[A-Z]+ )*PRIVATE KEY/
}

function git(...args) {
  const { status, stdout, stderr, error } = spawnSync('git', args, { maxBuffer: 8 << 20 })
  if (status !== 0) throw error ?? new Error(`git ${args[0]} 失败：${stderr}`)
  return stdout
}

/** 返回这个暂存文件的问题列表。 */
function inspect({ mode, object, name }) {
  if (mode !== '100644') return ['不是普通文件']
  if (Number(git('cat-file', '-s', object)) > MAX_BYTES) return ['文件过大']
  const content = git('cat-file', 'blob', object)
  const text = content.toString()
  const found = Object.keys(LEAKS).filter(kind => LEAKS[kind].test(text)).map(kind => `含${kind}`)
  if (name in FICTIONAL && createHash('sha256').update(content).digest('hex') !== FICTIONAL[name]) found.push('示例内容与登记的摘要不同')
  return found
}

const listed = new Set(Object.entries(PUBLISHED).flatMap(([dir, names]) =>
  names.trim().split(/\s+/).map(name => dir ? `${dir}/${name}` : name)))
const staged = git('ls-files', '-sz').toString().split('\0').slice(0, -1).map(line => {
  const [info, name] = line.split('\t')
  const [mode, object, stage] = info.split(' ')
  return { mode, object, stage, name }
})

const problems = []
for (const file of staged) {
  const reasons = file.stage !== '0' ? ['有未解决的合并冲突'] : listed.has(file.name) ? inspect(file) : ['没有登记为公开文件']
  problems.push(...reasons.map(reason => `${file.name}：${reason}`))
}
const present = new Set(staged.map(f => f.name))
for (const name of listed) if (!present.has(name)) problems.push(`${name}：已登记但不在暂存区`)

if (problems.length) {
  console.error([`发布检查发现 ${problems.length} 个问题`, ...problems].join('\n  '))
  process.exit(1)
}
console.log(`${staged.length} 个暂存文件通过检查。提交身份和历史记录仍需人工确认。`)
