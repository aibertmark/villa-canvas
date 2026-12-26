# 多算力可插拔渲染配置指南

## Google Flow 图片

网页打开「渲染 → Google Flow」检查连接，选择已有项目，预览装饰画或设计参考。已完成渲染图下的「Flow 精修此图」会附上原图。风格参考图沿用 AI 精修面板选择的至多三张图片。生成结果保存在 private/assets，可在图库查看、下载或作为参考图使用。生成图片不自动替换三维模型。

本机需有已登录的 gflow MCP 服务程序，默认位于用户主目录的 .local/bin/gflow，可用 RC_GFLOW_MCP 指定可执行文件。设置 RC_GFLOW_NO_SPEND=1 并重启服务可关闭生成。选择 Flow 后走本机 MCP，沿用默认账号。额度不足或无法确认时停止，不会自动重试。超时后请先核对 Flow 项目中的结果。

MCP 的 rc_blender_and_render 与本地 POST /api/render/flow 共用 flow_status、flow_gallery 和 flow_image。预览传 flowProject、purpose（art、reference 或 refine）、prompt 与 dryRun=true。精修须传 sourceFile，参考图用 referenceAssets。执行需要 confirmCloud=true 并取消 dryRun。每次只请求一张，客户端等待时间建议超过十分钟。

## 漫游光照队列

网页「渲染 → 漫游光照」或 MCP rc_blender_and_render 使用已保存的方案。在网页预览费用或用 MCP 的 cloud_bake、bake_walk 传 dryRun=true 查看范围。云端任务按房间下载、校验和保存。任务完成后刷新页面，进入均衡或高画质漫游。普通画质保留实时照明。

| bakeSize | 地面 PNG | 全表面数据 PNG | HDR 反射探针 |
| --- | --- | --- | --- |
| 256 | 256×256 | 无 | 512×256 |
| 2048（默认） | 2048×2048 | 2048×2048 | 2048×1024 |
| 4096 | 4096×4096 | 4096×4096 | 4096×2048 |

高清模式下，Cycles 对房间范围内的墙、顶、地面和静态家具展开临时 UV，计算多次间接漫反射、部分直接漫反射和环境遮蔽。太阳角直径至少 2°，直接光按 45% 烘焙、其余由实时灯光补充。地面独立采样。其余表面通过世界坐标读取 64 层空间数据，2K 和 4K 档每层分别为 256×256 和 512×512，近距离薄墙两侧可能混光。透明玻璃使用反射和透射。静态阴影不会随物体移动，交互光源与实时阴影仍由 Three.js 更新。高画质继续使用屏幕空间反射。切换房间时卸载上一间的高清数据。原有贴图可直接使用，切换分辨率需重新计算。

远程 Worker 须和客户端同时升级。Colab 按 4 MiB 分块回传。Modal 和 RunPod 只返回元数据，各文件通过私有 S3 传输并按 SHA-256 校验。单间超时可设 30–3600 秒，包含云端传输时间。4K 模式增加显存、内存、传输和计费时间，先评估单间。

- cloud_check 只检查 Blender 和本机配置。colab-cli 还会查询会话，不创建实例。Modal 和 RunPod 的检查不验证远端部署。
- cloud_bake 先用 dryRun=true、rate=60、budget=500 估算（示例价格，每小时美分与累计美分）。room 省略为全屋。提交需要 confirmCloud=true 且关闭 dryRun，单间也上传完整场景。默认 samples=16、parallel=1、seconds=600、retries=1。每次尝试按秒数向上取整至美分预留，达到预算即停止派发。准备、排队、传输、取消延迟与供应商计费差异可能使实际账单超出预估。
- cloud_jobs 可传 job 查询详情。cloud_cancel 尝试取消，需核对供应商后台。cloud_resume 指定 job 续跑未完成部分，沿用已预留金额，可提高 budget，支持 dryRun，执行同样需 confirmCloud。保持启动任务的进程运行。场景改变后重新估算。相同签名和采样且文件存在时复用云贴图，force=true 强制重算。
- 本地 POST /api/render/walk，JSON action 分别为 check、start、list、status、cancel、resume。返回 result 或 error。
- Colab CLI 需登录并配置 GPU。Modal 和 RunPod 需重新部署本目录 Worker，配置端点与令牌。本机安装 AWS CLI，双方设置 RC_BAKE_BUCKET，私有 S3 桶 rc-walk/ 前缀本机可读写、列举与删除，Worker 可读写。配置短期过期清理以处理异常退出。请先确认素材允许上传。


## 照片级画面在 Colab 上计算

照片级漫游的一层可以整层交给 Colab GPU。采样、贴图尺寸和步骤与本机相同，只是 Cycles 改用显卡。需要已登录的 colab 命令行工具，不需要授权 Google Drive。

```sh
npm run photo:cloud -- . f1 L4
```

三个参数依次是项目目录、`house.json` 里的分区名和显卡型号。省略型号时使用渲染设置里的 Colab GPU。

1. 本机按最新设计建模，再用 `photo_trim.py` 做一份精简场景：保留这一层看得见的物件、建筑外壳、室外景物和全部光源，去掉其他楼层的家具和软装。
2. 申请 GPU。所选型号没有空余时换成 T4。付费账号也不保证随时有显卡。
3. 分块上传场景、分区设置和脚本，逐块重试，再整体校验。不上传 `project.json`、房间名称、备注和图纸。分区设置里有房间编号和范围。
4. `cloud/photo_worker.py` 在云端逐步计算，每步记入 `progress.json`。
5. 下载成品并校验，放在 `private/photo-cloud/<分区>/out`，耗时写在同一目录的 `report.json`，然后关闭会话。

通过 MCP 用 `rc_blender_and_render` 的 `photo_cloud`，任务在后台执行。完整步骤和故障处理见[云端烘焙与客户链接](../skills/cloud-delivery/SKILL.md)。

成品不会自动替换现有画面。`photo_cloud_use` 换上，设计在此期间改过则会拒绝；原画面留在 `private/photo-cloud/<分区>/before`，`photo_cloud_undo` 可退回。

会话在成功和失败时都会关闭。加 `--keep` 时，失败的会话留着，重新运行同一条命令会从出错的那一步继续；留着的会话一直计费，用完运行 `colab stop -s <名称>`。本机程序被强行结束时也要这样检查一次。


Villa Canvas 在软件层面内置了 **5 种可自由切换的渲染算力后端**，统一复用同一份跨平台渲染脚本 [blender/render_scene.py](../blender/render_scene.py)，且所有密钥与路径均保存在仅本机可见的 `private/cloud-config.json`（权限 `0600`，已在 `.gitignore` 中排除，不会进入 Git）。

| 后端 ID | 适用场景 | 特点 |
| :--- | :--- | :--- |
| `local-metal` | 日常草图、选材与快速确认 | 调用本机 Apple Silicon **Metal GPU**（Blender 5.2+ Cycles + OpenImageDenoise），零上传、约 10–30 秒出图 |
| `modal` | 4K 终稿、多机位批量全自动云渲染 | Serverless GPU（L4 / A10G / A100），空闲 0 费用、按秒计费，网页一键全自动提交与回传 |
| `runpod` | 4K 终稿、自定义 NVIDIA 显卡型号 | RunPod Serverless REST API 异步队列，支持网页取消与自动拉回成图 |
| `colab-cli` | 复用 Colab 算力或交由 AI Agent 自动调度 | 基于官方 **`google-colab-cli`**（`colab`），支持软件一键执行或复制指令交由 Antigravity / Codex / Claude 自主调度与容错 |
| `colab-drive` | 浏览器 Colab Notebook 批量队列 | 将 `.blend` 与任务清单写入本地 Google Drive 同步目录，Colab 端自动监听出图并同步回画廊 |

---

## 1. Modal Serverless GPU 一键部署（推荐主力云渲染）

```sh
pip install modal
modal setup
modal secret create room-canvas-render RC_RENDER_TOKEN="替换为你生成的随机密钥"
modal deploy cloud/modal_blender.py
```

部署完成后，将控制台输出的 `https://...modal.run` 地址与 `RC_RENDER_TOKEN` 填入网页「渲染 → Modal Serverless GPU API」保存即可全自动调用（也支持通过环境变量 `MODAL_RENDER_URL`、`MODAL_API_TOKEN` 注入）。

---

## 2. RunPod Serverless GPU 部署

1. 使用仓库内置的 [cloud/Dockerfile.runpod](../cloud/Dockerfile.runpod) 构建并推送镜像到 Docker Hub / GHCR：
   ```sh
   docker build -f cloud/Dockerfile.runpod -t <your-namespace>/room-canvas-blender:5.2.1 .
   docker push <your-namespace>/room-canvas-blender:5.2.1
   ```
2. 在 RunPod 控制台新建 Serverless Endpoint（选择 RTX 4090 / L4 / A40 等 GPU），获取 **Endpoint ID** 与 **API Key**。
3. 填入网页「渲染 → RunPod Serverless GPU API」保存即可使用（也支持环境变量 `RUNPOD_ENDPOINT_ID`、`RUNPOD_API_KEY`）。

---

## 3. Google Colab 官方 CLI（`colab-cli`）与大模型自动调度

本方案基于 Google 官方 `google-colab-cli`（`colab` 命令）：

```sh
# 如尚未安装：
uv tool install google-colab-cli
# 验证登录（oauth2 浏览器授权，或无头 Agent 推荐使用 --auth=adc）：
colab sessions
```

- **软件一键直连**：在网页「渲染」面板选择 `Colab (google-colab-cli / 大模型调度)`，配置目标 GPU（`T4` / `L4` / `A100` / `H100`）后点「开始渲染效果图」。软件会自动执行：
  1. `colab new -s rc_<id> --gpu <GPU>`（高配 GPU 配额不足时自动降级 `T4`）
  2. `colab upload` 上传 `private/scene.blend` 与 `blender/render_scene.py`
  3. `colab exec -f cloud/colab_render_worker.py` 在 Colab VM 缓存安装 Blender 5.2 并执行 GPU 渲染
  4. `colab download` 拉回成品 PNG 到 `private/renders/`
  5. `finally` 阶段强制 `colab stop`，杜绝空闲 VM 消耗 Compute Units
- **大模型自主调度**：点击面板中的 **「复制大模型 Colab CLI 调度指令」**，直接粘贴给 **Antigravity / Codex / Claude**，由大模型调用 `colab` CLI 完成渲染、查看日志、自动降级与画廊回传。

---

## 4. Colab + Google Drive 队列（`colab-drive`）

适合已有 Google Drive 桌面客户端同步的场景：
1. 在本地 Google Drive 同步盘中创建一个目录（例如 `RoomCanvas`），将本地路径填入「渲染 → Colab + Google Drive 队列」。
2. 在网页点击「开始渲染效果图」，任务与打包好的 `.blend` 会自动写入 `<目录>/queue/`。
3. 在浏览器打开 Google Colab（选择 GPU 运行时），运行 [cloud/colab_drive_runner.py](../cloud/colab_drive_runner.py) 即可自动批量渲染并将结果 PNG 写回 `done/`，本地网页自动检测并展示到画廊。

## Google Drive 在线快照

打开本地查看器的「渲染 → Google Drive」，检查连接。首次使用可点击「授权 Google Drive」，在 Google 页面选择账号并确认。授权中断、失效或要更换账号时，再次点击同一按钮即可重新授权，原有远端设置会保留。应用使用 [rclone 的 Google Drive 后端](https://rclone.org/drive/)，默认远端名为 roomcanvas。授权保存在本机 rclone 配置内。为读回 Colab 创建的文件，内置授权请求 Drive 读写范围。请仅连接可信账号，可使用独立的项目账号。已有远端可在启动网页与 MCP 前设置 RC_DRIVE_REMOTE，RC_RCLONE 可指定可执行文件。所有客户端与 Colab 必须指向同一账号的「我的云端硬盘」根目录。

1. 先保存本地设计。点「预览保存到 Drive」查看引用文件数量和体积。确认后创建独立的 RoomCanvas/<快照 ID>/project.json 和 assets/。只传设计引用的素材，包含比较方案、图纸、HDR 和已有烘焙文件。不会上传凭据、未引用素材、全部历史、备份或本地工作 blend。新快照不删除旧文件。
2. 刷新云端项目并选择快照。点击「在线打开快照」进入独立的本机只读端口。也可以用主查看器地址加 /drive/<快照 ID> 打开。只读服务按项目引用清单流式返回数据，禁止写入，不把云端素材镜像到 private。浏览器会传输可见场景所需的模型与贴图，复杂场景仍会使用网络、内存、显存与系统临时空间。端口空闲 30 分钟后关闭，可从主查看器重新进入。请保留原始文件直至完成云端验收。
3. 选中快照后，可以把渲染记录中的图存到 Drive，或读取该快照的图片作为 Flow 参考。先在 Google Flow 面板选择项目，填好提示词，再到 Drive 面板生成或精修。gflow MCP 需要本地图片路径，程序仅将选中的图片放进临时目录并在调用结束后清理。成图写回快照的 flow/ 目录。gflow 自身可能保留下载文件。云盘图片不会直接替换模型。
4. 在光照面板选择全屋或相同项目的房间 ID，选 2K 或 4K 与采样数。Drive 项目按快照中激活的方案计算。Drive 任务独立于普通云队列，不执行普通云队列的价格预算。预览后确认只写入场景 JSON 和任务文件。历史任务可以重新查找。
5. 准备可信、版本一致的本仓库代码，在 GPU Colab 中切到仓库根目录，运行面板显示的 %run cloud/drive_walk.py 命令并授权挂载。脚本从 /content/drive/MyDrive/RoomCanvas 读素材，在 Colab 临时盘构建场景并执行 Cycles。每间完成后将 PNG、HDR、maps.json 和进度写回云盘。本机不用下载整个场景。一个快照同时仅运行一个任务，失败后重跑同一命令会跳过已登记且仍有文件的房间。完成后刷新在线页面并进入均衡或高画质漫游，停止 Colab 运行时。只运行自己信任的快照和代码。
6. 上传不限总时长。中断时错误信息会给出快照 ID，MCP 的 drive_save 传 resumeId 可只补传缺少的文件。
7. 项目启用外立面且任务为全屋时，房间完成后会继续烘焙外立面：外墙、门窗套、屋顶、院墙、露台与栏杆，4096 px、256 采样，使用中性天光与场景太阳。光照图与定位模型写入 assets/ 并登记到 maps.json，独立模型、贴图和四张预览写入 facade/。3D 实景和均衡、高画质漫游在白天使用这份光照，夜晚、灰模与普通画质保持实时照明。按共面关系逐面匹配，匹配不到的面使用实时照明。改动房间轮廓、层高、洞口、隔墙或外立面参数后需要重新烘焙，移动家具不受影响。

网页 POST /api/drive 与 MCP 的 rc_blender_and_render 提供 drive_status、drive_list、drive_save、drive_files、drive_add_image、drive_flow、drive_queue、drive_jobs 和 drive_status_job。上传或提交前先传 dryRun=true 查看内容，执行须传 confirmCloud=true 并关闭 dryRun。driveId 指定快照，job 指定任务。Google 授权只从本地网页发起。

## 把成品发给客户看

客户收到一个随机链接，在浏览器里只能参观照片级漫游，不能编辑，也看不到平面图、水电、备注和其他楼层。

```
npm run share:pack -- <项目目录> f3 --title=方案一 --days=14
npm run share:preview -- <项目目录>
npm run share:publish -- push <项目目录> <编号> wrangler:villa-shares
npm run share:pack -- <项目目录> f3 --title=方案一 --update=<编号>
npm run share:publish -- revoke <项目目录> <编号> wrangler:villa-shares
```

也可以让接入 MCP 的 AI 用 `rc_share_link` 完成，做法相同：

| action | 用法 |
| --- | --- |
| `guide` | 返回[完整做法](../skills/cloud-delivery/SKILL.md)，第一次使用先读 |
| `status` | 查看可分享的楼层、已有链接、任务进度。传 `waitSeconds` 可等任务结束，最多 45 秒 |
| `check` | 检查上传工具是否装好并登录 |
| `review` | 取回客户的验收结果和修改意见。`pack` 的 `reviewDays` 设置验收天数，0 为不验收，`revisions` 设置客户可提几次修改，默认 1 |
| `set_revisions` | 上传前改这个分享包的修改次数，不用重新打包 |
| `extend` | 延长有效期，只换线上的到期时间，不重新打包 |
| `clean` | 清理已到期或已撤销的链接，删除线上文件和本机分享包 |
| `setup` | 首次使用时填 `bucket`（如 `wrangler:villa-shares`）和 `site`（如 `https://view.example.com`），只存在本机 |
| `pack` | 打包 `zones`，可设 `title`、`days`、`sun`。带上已有的 `id` 就是更新那个链接。先用 `dryRun` 查看客户能看到的房间名 |
| `preview` | 返回本机预览地址 |
| `publish`、`revoke` | 上传或撤销。先用 `dryRun` 查看内容，执行须征得用户同意并传 `confirmOnline=true` |

打包、上传和撤销在后台执行，每次一个，关掉 AI 客户端也会做完。

- `share:pack` 只打包画面已生成的楼层，结果在 `private/share/<编号>/`。它按白名单写入资料：房间名、门窗、材质颜色和家具占位尺寸。家具不单独提供模型文件，画面里的模型来源名称也会去掉。房间名客户看得到，打包前请先检查。
- 默认只保留固定日照，画面与默认时刻相同，并把光照贴图、模型和贴图一起压缩。实测一层从 278 MB 降到 50 MB，与压缩前逐房间比较，平均差约为 1/255。贴图转换用 Blender 自带的图像库，没有 Blender 时沿用原图，体积会大一些。
- 有带院门的前院时，从院门内开始，面朝入户门；没有时从最大的室内房间开始。起始房间载入后就能进入，同一层的其余部分在后台补齐，其他楼层走到时才下载。手机和内存小的电脑不取最细一层光照贴图。
- 加 `--sun` 可让客户拖动时刻看日照。这时要带上各个太阳方向的反射光，不压缩也不分批，一层有数百 MB。
- 改了设计后用 `--update=<编号>` 重新打包，再 `push` 一次：链接不变，没写 `--days` 就沿用原来的到期时间，上传完自动删除旧文件。更新需要本机留有这个编号的 `share.json`。
- `share:preview` 在本机 4180 端口打开，使用与线上相同的访问检查。
- 编号是 128 位随机数。到期、撤销和写错的链接显示同一句话。已经下载到客户浏览器里的画面无法收回。

线上部分由一个私有 R2 桶和一个 Cloudflare Worker（`src/share/worker.js`）组成：

1. 新建一个专用的桶，不要与网站共用，也不要开启公开访问。
2. 用 `wrangler login` 登录。环境变量 `WRANGLER` 可指定程序位置。也可以新建只能读写这个桶的 R2 令牌，写进 rclone 的一个新远端，目的地改写成 `<远端>:<桶>`。
3. 在 `src/share/` 运行 `wrangler deploy --domain <子域名>`，Cloudflare 会自动加上这个子域名的记录和证书。

每次打开约 110 个请求。R2 的下载流量不收费，免费额度和单价以 Cloudflare 的价格页为准。
