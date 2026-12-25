---
name: cloud-delivery
description: 在 Google Colab 的 GPU 上烘焙 Villa Canvas 的照片级楼层，并把成品打包成只读网页，上传到用户自己的 Cloudflare，得到可以发给客户的链接。用户要求云端渲染、云端烘焙、用 Colab 算、生成或更新客户链接、分享 3D 漫游、撤销链接，或反映链接打不开、画面没更新时使用。
---

# 云端烘焙与客户链接

目标是让客户在手机或电脑的浏览器里，打开一个链接就能走进照片级的房间。重活交给 Colab 的 GPU，文件放在私有存储桶，画面由客户自己的设备显示。

这份说明只管“算”和“发”。材质、灯光、分区怎么做，以及画面验收标准，见 `skills/photoreal/SKILL.md`（MCP 的 `photo_guide`）。全新的户型要先按那一份做好样片和分区，才能走这里的流程。

## 四条规矩

1. **三件事每次都要先问用户**：上传场景到 Colab（花计算单元）、上传链接（别人能看到）、撤销链接（客户立即打不开）。用 `dryRun` 的结果告诉用户会发生什么，得到明确答复后才传确认参数。上次同意过不算这次同意，更新已有链接也要问。
2. **不碰登录信息。** 登录由用户自己在终端完成。不索要、不输出、不保存密码、令牌和授权码。
3. **以工具返回的状态为准。** 任务在后台执行，“已开始”不等于“已完成”。没有看到 `done` 和核对结果，不要告诉用户做好了。
4. **Colab 用完必须确认会话数为 0。** 会话开着就在计费。

## 先判断要做什么

| 用户要什么 | 走哪几步 | 大致时间 |
| --- | --- | --- |
| 把已完成的楼层发给客户 | 三 | 打包约 1 分钟，上传几分钟 |
| 设计改了，更新客户手里的链接 | 一、二、三，打包时带原来的 `id` | 每层约 40 分钟加上传 |
| 只在云端重算照片级画面 | 一、二 | 每层约 40 分钟 |
| 延长有效期、改标题 | 三，带原来的 `id` 和新的 `days` 或 `title` | 几分钟 |
| 撤销链接 | 四 | 几分钟 |
| 第一次使用 | 先看“第一次准备” | 需要用户参与 |

照片级画面在本机也能算（`photo_update`，每层 25–55 分钟，不花钱）。电脑要做别的事，或者一次算好几层时，用云端更合适。

## 工具

接入 MCP 的 AI 用下面两组动作。只有终端的 AI 用右边的命令，做的是同一件事。

| 步骤 | MCP | 终端 |
| --- | --- | --- |
| 查楼层和云端成品 | `rc_blender_and_render` `photo_cloud_status` | 看 `private/photo-cloud/<楼层>/report.json` |
| 云端烘焙 | `photo_cloud` | `npm run photo:cloud -- . <楼层> <显卡>` |
| 停止并关闭会话 | `photo_cloud_stop` | `colab stop -s <名称>` |
| 换上、退回 | `photo_cloud_use`、`photo_cloud_undo` | `npm run photo:cloud -- . <楼层> --use` 或 `--undo` |
| 查链接 | `rc_share_link` `status` | 看 `private/share/links.json` |
| 打包 | `pack` | `npm run share:pack -- . <楼层> --title=… --days=… [--update=<编号>]` |
| 本机预览 | `preview` | `npm run share:preview -- .` |
| 上传 | `publish` | `npm run share:publish -- push . <编号> <目的地>` |
| 撤销 | `revoke` | `npm run share:publish -- revoke . <编号> <目的地>` |

能用 MCP 就用 MCP：它会在花钱之前逐项检查，任务不受客户端断开影响。终端的 `photo:cloud` 要连续运行约半小时，很多 AI 的命令行会中途超时；被强行结束时会话可能留着计费。只能用终端时，放到后台运行并把输出写进文件。

等待任务时，带 `waitSeconds: 45` 反复查询状态，不要重复提交。两类任务各自同时只跑一个。

## 一、云端烘焙

1. **看状态。** `photo_status` 看哪些楼层是 `stale` 或 `missing`，`photo_cloud_status` 看有没有现成的云端成品。已经是 `ready_to_use` 的不用重算。
2. **预演。** 不花钱，也不上传：

   ```json
   {"action":"photo_cloud","zones":["f3"],"dryRun":true}
   ```

   它会检查照片级配置、Blender、磁盘、Colab 登录和余额，返回显卡、余额、预计时间和上传内容。报错就先解决，不要绕过。
3. **问用户。** 说清楼层、上传什么、预计时间和余额。`activeSessions` 不是 0 时，先问用户那是不是他们自己开的，不要去关。
4. **开始。**

   ```json
   {"action":"photo_cloud","zones":["f3"],"confirmCloud":true}
   ```

   默认显卡取渲染设置里的型号。T4 最便宜，也够用，一层的计算约 20 分钟，加上安装、上传和下载共约 40 分钟。指定的显卡没有空余时自动换 T4。一次可以传几层，会依次计算。
5. **等结果。** `{"action":"photo_cloud_status","waitSeconds":45}`，直到 `job.state` 变成 `done`、`failed` 或 `stopped`。告诉用户电脑要保持开机、联网、不合盖：上传和下载都在这台电脑上进行。
6. **确认不再计费。** `{"action":"photo_cloud_status","account":true}`，`activeSessions` 应回到开始前的数字，并且没有 `warning`。有 `warning` 就立即执行 `photo_cloud_stop`，再查一次。关不掉时把会话名称告诉用户，请他们运行 `colab stop -s <名称>`。

失败后可以直接重来。场景没有变化时不用重新建模，已经下载的成品不受影响。

## 二、换上并验收

云端成品不会自动替换现有画面。

1. 征得用户同意后执行 `{"action":"photo_cloud_use","zones":["f3"]}`。设计在烘焙之后改过会拒绝，这时要重算。
2. 打开本机页面，按照片级说明的“验收”逐项看：每个房间至少两个方向，再看地面和吊顶；昼夜、开关灯、门和窗帘都要操作。
3. 有问题就 `photo_cloud_undo` 退回原来的画面，再查原因。

不要跳过这一步直接发给客户。打包用的就是换上之后的画面。

## 三、发给客户

1. **看状态。** `{"action":"status"}`。`zones` 里 `photo` 应为 `ready`。`stale` 表示画面和当前设计不一致，先更新或向用户说明。`links` 列出已有链接：

   | state | 含义 |
   | --- | --- |
   | `live` | 线上可以打开 |
   | `update_ready` | 新版本已打包，还没上传，客户看到的仍是旧画面 |
   | `packed` | 只在本机，还没上传过 |
   | `expired`、`revoked` | 已到期、已撤销 |
   | `unknown` | 没有上传记录，请打开链接核对 |

2. **新链接还是更新。** 同一位客户的同一套方案用原来的 `id`，网址不变。给另一位客户就新建，不要共用，否则无法单独撤销。
3. **预演打包。**

   ```json
   {"action":"pack","zones":["f3"],"title":"方案一","days":14,"dryRun":true}
   ```

   把 `clientSees` 里的房间名和 `title` 念给用户确认：客户会看到这些文字，里面不能有姓名、小区或门牌。更新时加上 `"id":"<编号>"`，不写 `days` 就沿用原来的到期时间。
4. **打包。** 去掉 `dryRun` 再执行一次，用 `status` 加 `waitSeconds` 等到 `done`。`firstMb` 是进门前要下载的量，一层约 20 MB，`totalMb` 约 50 MB。大出很多时，多半是没有找到 Blender，贴图没有压缩，或者开了 `sun`。
5. **本机预览。** `{"action":"preview","id":"<编号>"}` 返回本机地址，访问规则和线上相同。打开后看四件事：进门的房间画面正常；右上角的后台载入会走完；切换到其他房间能进去；控制台没有报错。没有浏览器就请用户看。
6. **问用户，再上传。** 先用 `{"action":"publish","id":"<编号>","dryRun":true}` 取得网址、到期时间和大小。告诉用户：没有密码，拿到链接的人都能看。得到同意后：

   ```json
   {"action":"publish","id":"<编号>","confirmOnline":true}
   ```

   上传时最后才放行，中途失败的新链接打不开，更新中的链接仍是旧画面。失败后重新执行同一条即可。
7. **核对。** `job.result.checked` 应为“链接已能打开”。再亲自打开一次线上网址，走进至少两个房间。更新链接时，确认看到的是新画面。
8. **交付。** 给用户网址、到期时间和大小，并请他们用自己的手机打开走一圈。没有在真手机上看过就如实说明。

`sun: true` 让客户能拖动时刻看日照，代价是不能压缩，一层有数百 MB。只在客户明确需要时使用。

## 四、撤销

`{"action":"revoke","id":"<编号>","dryRun":true}` 核对编号和网址，征得用户同意后传 `confirmOnline: true`。链接立即失效，线上文件随后删除。已经下载到客户浏览器里的画面无法收回，要如实告诉用户。

更新和撤销都依赖 `private/share/<编号>/share.json`，不要删除。

## 第一次准备

`rc_share_link` 的 `check` 和 `photo_cloud` 的 `dryRun` 会指出缺哪一项。下面标“用户”的步骤要用户自己完成。

**Colab**

1. 安装：`uv tool install google-colab-cli`。安装软件前先问用户。
2. 用户：在终端运行 `colab sessions`，按提示登录 Google。
3. 不要用 `colab drivemount`。它每次都要重新授权，这里的流程直接传文件，用不到 Google Drive。

**Cloudflare**

1. 安装：`npm install -g wrangler`。用户：运行 `wrangler login`，在浏览器里授权。
2. 新建一个专用的私有 R2 桶：`wrangler r2 bucket create villa-shares`。不要和网站共用，不要开启公开访问。桶名改了要同步改 `src/share/wrangler.toml`。
3. 选一个没有被占用的子域名，域名须在同一个 Cloudflare 账户里。先查现有解析记录，不要改动别的记录。
4. 在 `src/share/` 运行 `wrangler deploy --domain <子域名>`，部署访问程序。
5. 保存目的地：`{"action":"setup","bucket":"wrangler:villa-shares","site":"https://<子域名>"}`。
6. `{"action":"check"}` 应返回 `ready: true`。

第 2、4 步会改动用户的 Cloudflare 账户，先说明再征求同意。整个过程不需要 VPS。

## 出问题时

| 现象 | 原因与做法 |
| --- | --- |
| “还没有照片级配置”或“轮廓改了” | 要先做分区和样片，见照片级说明的“新户型” |
| “Colab 没有正常回应” | 没有登录或网络不通。请用户在终端运行 `colab sessions` |
| “暂时没有可用的 GPU” | 付费账号也不保证有卡。过一会儿再试，或换 `T4`、`L4` |
| 传输慢、分块重试 | 正常，会自动续传。一直失败时检查网络和代理 |
| 云端某一步出错 | 看 `private/photo-cloud/<楼层>/worker.log` 的末尾。不要靠反复重跑碰运气 |
| 任务显示 `interrupted` | 电脑重启或进程被结束。先执行 `photo_cloud_stop` 关掉会话，再重来 |
| “设计在云端烘焙之后改过” | 成品和设计对不上，重新烘焙 |
| “磁盘只剩…” | 请用户腾空间，不要自行删除用户的文件 |
| “没有找到 wrangler”或“没有登录” | 请用户安装或运行 `wrangler login` |
| “分享包的文件不全” | 带原来的 `id` 重新 `pack` 再 `publish` |
| 新域名打不开 | 解析生效要几分钟，本机代理还会缓存旧结果。换手机网络核对 |
| 客户说画面没变 | 看 `state` 是不是 `update_ready`。已是 `live` 就请客户刷新页面 |
| 客户手机打不开或闪退 | 问清机型和系统，换电脑核对。旧手机内存不够时，不要一次放多个楼层 |

## 不要做

- 不要改 `blender/photo_common.py` 等脚本来适配云端。脚本内容是断点钥匙的一部分，改了所有楼层都要重算。GPU 由 `photo_gpu.py` 单独切换。
- 不要把 `private/` 里的任何内容、网址、编号、桶名或房间名写进代码、测试、文档和提交说明。
- 不要把用户的 Colab 开放给客户自动触发，服务条款不允许第三方使用。要做自助服务，得换其他 GPU 平台。
- 不要在同一台电脑上同时跑两个 Blender 任务。

## 完成的标准

全部满足才能说完成：

- [ ] 用户分别同意了上传场景、换上画面、上传链接
- [ ] Colab 会话数回到开始前，没有 `warning`
- [ ] 本机验收过换上的画面
- [ ] `status` 里这个链接是 `live`，亲自打开过线上网址
- [ ] 已告诉用户网址、到期时间、没有密码，以及哪些没有验证
