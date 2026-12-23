// Render panel extras: region test renders and the pre-bake asset QA.

import { button, el } from './dom.js'

const sampleSteps = [64, 128, 256, 512, 1024, 2048]

/** Drag a box on a finished render and re-render only that part, e.g. with more samples. */
export function pickRegion(job, { backend, notify, refresh }) {
  const dialog = el('dialog', '', 'region-dialog')
  const stage = el('div', '', 'region-stage')
  const img = el('img')
  img.src = job.outputUrl
  img.alt = '框选要试渲的区域'
  img.draggable = false
  const box = el('i')
  box.hidden = true
  stage.append(img, box)
  let start = null, region = null
  const size = el('small', '在图上拖出一个框。只渲染框内画面，分辨率和机位与原图相同，适合用高采样检查细节。')
  const at = e => {
    const r = img.getBoundingClientRect()
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]
  }
  const smp = el('select')
  smp.setAttribute('aria-label', '局部试渲采样数')
  for (const n of sampleSteps) smp.add(new Option(n + ' 采样', String(n)))
  smp.value = String(sampleSteps.find(n => n >= Math.min(2048, (job.samples || 64) * 2)) || 256)
  const go = button('开始局部试渲', async () => {
    go.disabled = true
    try {
      const res = await fetch('/api/render/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backend, camera: job.camera || '', engine: job.engine, samples: Number(smp.value),
          width: job.width, height: job.height, denoise: job.denoise !== false,
          region: region.map(v => Math.round(v * 10000) / 10000), baseJob: job.id
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw Error(data.error || '提交失败')
      dialog.close()
      notify('已提交局部试渲，完成后会叠在原图上显示。')
      await refresh()
    } catch (err) {
      go.disabled = false
      notify(err.message)
    }
  }, 'primary')
  go.disabled = true
  const draw = () => {
    if (!region) { box.hidden = true; go.disabled = true; return }
    const [x0, y0, x1, y1] = region
    Object.assign(box.style, { left: x0 * 100 + '%', top: y0 * 100 + '%', width: (x1 - x0) * 100 + '%', height: (y1 - y0) * 100 + '%' })
    box.hidden = false
    go.disabled = x1 - x0 < .02 || y1 - y0 < .02
    size.textContent = `局部 ${Math.round((x1 - x0) * job.width)}×${Math.round((y1 - y0) * job.height)} 像素，约为整图的 ${Math.max(1, Math.round((x1 - x0) * (y1 - y0) * 100))}%`
  }
  stage.onpointerdown = e => {
    stage.setPointerCapture(e.pointerId)
    start = at(e)
    region = null
    draw()
  }
  stage.onpointermove = e => {
    if (!start) return
    const p = at(e)
    region = [Math.min(start[0], p[0]), Math.min(start[1], p[1]), Math.max(start[0], p[0]), Math.max(start[1], p[1])]
    draw()
  }
  stage.onpointerup = () => { start = null }
  const actions = el('div', '', 'edit-row')
  actions.append(smp, go, button('取消', () => dialog.close()))
  dialog.append(el('strong', '框选局部试渲'), stage, size, actions)
  dialog.addEventListener('close', () => dialog.remove())
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}

function issueDetail(issue) {
  return issue.file || issue.image || (issue.areaM2 ? `重叠约 ${issue.areaM2} ㎡` : '') ||
    (issue.triangles ? `${Math.round(issue.triangles / 1000)} 千面` : '') || (issue.sizeMb ? issue.sizeMb + ' MB' : '') ||
    (issue.materials || []).join('、') || (issue.objects || []).slice(0, 2).join('、')
}

/** Pre-bake asset QA: the same scene the bake builds, checked for things that spoil a bake. */
export function assetQaSection(panel, { state, scheme, getRoom, set, goRoom }) {
  const box = el('section', '', 'detail edit-form qa-box')
  box.append(el('h3', '烘焙前素材体检'), el('p', '按已保存方案在 Blender 里建场景检查（约半分钟）：模型与贴图缺失或损坏、贴图缺 UV、没有材质、法线朝里、面重叠闪烁、面数过高。'))
  const run = scene => async () => {
    set({ ...state, busy: true, error: '' })
    try {
      const res = await fetch('/api/render/qa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene, scheme }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw Error(data.error || '体检失败')
      set({ busy: false, result: data.result, error: '' })
    } catch (err) {
      set({ busy: false, result: state.result, error: err.message })
    }
  }
  const full = button(state.busy ? '体检中…' : '开始体检', run(true), 'primary')
  const quick = button('只查文件（秒出）', run(false))
  full.disabled = quick.disabled = state.busy
  const row = el('div', '', 'edit-row')
  row.append(full, quick)
  box.append(row)
  if (state.error) box.append(el('p', state.error, 'qa-error'))
  const r = state.result
  if (r) {
    const sceneText = r.scene ? ` · ${r.scene.objects} 个模型 · ${(r.scene.triangles / 1e6).toFixed(1)} 百万面 · ${Math.round(r.durationMs / 1000)} 秒` : ' · 仅文件'
    box.append(el('p', (r.errors ? `${r.errors} 个必须处理` : '没有必须处理的问题') + `，${r.warnings} 个提醒` + sceneText, r.errors ? 'qa-error' : 'qa-ok'))
    if (r.issues.length) {
      const list = el('ul', '', 'qa-list')
      for (const issue of r.issues) {
        const li = el('li', '', issue.severity === 'error' ? 'qa-err' : 'qa-warn')
        const where = [issue.roomName, ...(issue.itemNames || [])].filter(Boolean).join(' · ')
        li.append(el('strong', issue.title), el('small', [where, issueDetail(issue)].filter(Boolean).join(' — ')))
        if (issue.room && getRoom(issue.room)) li.append(button('去看看', () => goRoom(issue.room), 'mini'))
        list.append(li)
      }
      box.append(list)
    }
    if (r.scene?.truncated) box.append(el('small', `另有 ${r.scene.truncated} 条较小的提醒未列出。`))
  }
  panel.append(box)
}

function buildColabAgentPrompt(renderOpts, cloudConfig) {
  const [w, h] = renderOpts.resolution.split('x')
  const gpu = cloudConfig?.colabGpu || 'T4'
  const auth = cloudConfig?.colabAuth || 'oauth2'
  return [
    '请使用官方 google-colab-cli（colab）在 Google Colab GPU 上渲染当前 Villa Canvas 场景（详见 docs/CLOUD_RENDER.md）：',
    '1. 检查本机 private/scene.blend（若过期可先运行 Blender build_scene.py 重建）。',
    `2. 执行 colab --auth=${auth} new -s rc_render --gpu ${gpu}（若高配 GPU 报 400 配额不足，自动降级为 --gpu T4）。`,
    '3. 上传文件：colab upload -s rc_render private/scene.blend /content/scene.blend 与 blender/render_scene.py /content/render_scene.py。',
    `4. 远程渲染：colab exec -s rc_render --env RC_ENGINE=${renderOpts.engine} --env RC_SAMPLES=${renderOpts.samples} --env RC_WIDTH=${w} --env RC_HEIGHT=${h} --env RC_DENOISE=${renderOpts.denoise} --env RC_CAMERA=${renderOpts.camera || ''} -f cloud/colab_render_worker.py。`,
    '5. 下载成图到 private/renders/ 并务必执行 colab stop -s rc_render 释放 GPU，防止空转消耗算力。'
  ].join('\n')
}

export function renderCloudConfigSection(parent, { cloudConfig, renderOpts, setCloudState, notify, render }) {
  const cfg = cloudConfig || {}
  const id = renderOpts.backend
  if (id === 'local-metal') return

  const box = el('section', '', 'detail edit-form')
  const saveCfg = async patch => {
    try {
      const res = await fetch('/api/render/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '保存云端配置失败。')
      setCloudState(data.config, data.backends)
      notify('云端配置已加密保存至 private/cloud-config.json（不会纳入 Git）。')
      render()
    } catch (err) {
      notify(err.message || '保存配置失败。')
    }
  }

  if (id === 'modal') {
    const urlIn = el('input')
    urlIn.placeholder = 'https://your-app--render.modal.run'
    urlIn.value = cfg.modalEndpointUrl || ''
    const tokIn = el('input')
    tokIn.type = 'password'
    tokIn.placeholder = cfg.hasModalApiToken ? '已保存 Token（留空保持不变）' : '可选 Bearer Token'
    box.append(
      el('small', 'Modal Endpoint URL（部署 cloud/modal_blender.py）'), urlIn,
      el('small', 'Modal Bearer Token'), tokIn,
      button('保存 Modal 配置', () => saveCfg({ modalEndpointUrl: urlIn.value, modalApiToken: tokIn.value }), 'muted full')
    )
  } else if (id === 'runpod') {
    const epIn = el('input')
    epIn.placeholder = '例如 x8a9b2c3d4e5'
    epIn.value = cfg.runpodEndpointId || ''
    const keyIn = el('input')
    keyIn.type = 'password'
    keyIn.placeholder = cfg.hasRunpodApiKey ? '已保存 API Key（留空保持不变）' : 'RunPod API Key'
    box.append(
      el('small', 'RunPod Endpoint ID（部署 cloud/Dockerfile.runpod）'), epIn,
      el('small', 'RunPod API Key'), keyIn,
      button('保存 RunPod 配置', () => saveCfg({ runpodEndpointId: epIn.value, runpodApiKey: keyIn.value }), 'muted full')
    )
  } else if (id === 'colab-cli') {
    const gpuSel = el('select')
    for (const g of ['T4', 'L4', 'A100', 'H100', 'G4', 'CPU']) gpuSel.add(new Option(g, g))
    gpuSel.value = cfg.colabGpu || 'T4'
    const authSel = el('select')
    authSel.add(new Option('oauth2（默认浏览器授权）', 'oauth2'))
    authSel.add(new Option('adc（gcloud 凭据，适合无头 Agent）', 'adc'))
    authSel.value = cfg.colabAuth || 'oauth2'
    box.append(
      el('small', 'Colab 目标 GPU（高配不足自动降级 T4）'), gpuSel,
      el('small', 'google-colab-cli 认证方式'), authSel,
      button('保存 Colab CLI 配置', () => saveCfg({ colabGpu: gpuSel.value, colabAuth: authSel.value }), 'muted full'),
      button('复制大模型 Colab CLI 调度指令', async () => {
        try {
          await navigator.clipboard.writeText(buildColabAgentPrompt(renderOpts, cloudConfig))
          notify('已复制官方 colab CLI 调度指令，可直接交给 Antigravity / Codex / Claude 执行。')
        } catch {
          notify('无法访问剪贴板，请直接查看 docs/CLOUD_RENDER.md。')
        }
      }, 'muted full')
    )
  } else if (id === 'colab-drive') {
    const dirIn = el('input')
    dirIn.placeholder = '本地 Google Drive 同步文件夹绝对路径'
    dirIn.value = cfg.colabDrivePath || ''
    box.append(
      el('small', '本地 Google Drive 队列目录（配合 cloud/colab_drive_runner.py）'), dirIn,
      button('保存 Drive 队列路径', () => saveCfg({ colabDrivePath: dirIn.value }), 'muted full')
    )
  }
  parent.append(box)
}
