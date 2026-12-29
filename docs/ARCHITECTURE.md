# 架构说明

程序分三层：本机服务负责读写项目，浏览器负责显示和编辑，MCP 与 Blender 复用同一套几何和校验代码。项目文件是唯一的数据来源。

```mermaid
flowchart TB
  file[(private/project.json 与 assets)]
  subgraph node[本机 Node 进程]
    web[server.mjs 网页服务]
    mcp[mcp/server.mjs 智能体接口]
    rules[src/validate.js 校验]
  end
  subgraph page[浏览器]
    main[main.js 状态与面板]
    main --> plan[plan.js 平面]
    main --> scene[scene.js 三维]
    scene --> walk[immersive.js 漫游]
  end
  blender[Blender 建模、烘焙与渲染]
  file <--> rules
  rules <--> web
  rules <--> mcp
  web <--> main
  web --> blender
  mcp --> blender
```

## 代码在哪里

**服务端**

- `server.mjs` 决定加载哪个项目，处理接口请求、保存和备份。
- `server/files.mjs` 读取本机文件，逐级排除符号链接和越界路径。`server/web.mjs` 保存可公开的程序文件清单、安全响应头和同源判断。
- `mcp/server.mjs` 注册智能体工具，`mcp/store.mjs` 负责写入事务，`mcp/tools.mjs` 和 `mcp/describe.mjs` 定义参数和返回内容。

**数据**

- `src/rules.js` 是通用的字段检查，`src/validate.js` 用它描述项目格式。
- `src/geometry.js` 与 `src/design.js` 计算轮廓、共墙和门窗。

**界面**

- `src/main.js` 保存当前楼层、房间、工具、昼夜和 A/B 方案，任何变化都重新调用一次 `render()`。
- `src/clients.js` 管理客户文件夹 `private/clients/<编号>/`。每个文件夹就是一个项目根目录，网页、MCP、烘焙和分享都按同样的结构读写。`hubOf` 找到主项目，账号类设置只存在那里。`src/clients-panel.js` 是对应的界面，`server.mjs` 为每位客户另开一个本机端口。
- `src/model-library.js` 管理共用模型库 `private/library/`，只存在主项目。`savePrivateProject` 每次保存后收集一次，打开列表时再检查全部项目。`src/glb.js` 只读写 GLB 的说明部分，用来量尺寸、查材质和摆正。收集出错不影响保存。
- 客户验收：规则在 `src/share/review.js`，访问程序 `worker.js` 和本机台账 `jobs.js` 共用。每次同意、验收和提意见在存储桶的 `reviews/<编号>/<版本>/` 各存一个文件，只增不改。修改次数的上限写在 `share.json`，已用次数由访问程序数这条链接全部版本的意见记录得出，所以换新版不清零。版本号由内容决定，打包时写进 `share.json`。本机凭打包时生成的钥匙取回记录，存进 `private/share/reviews/`，桶里只有钥匙的摘要。
- `src/panels.js` 是侧栏里可独立绘制的部分，`src/dom.js` 是创建按钮等元素的小工具。
- `src/plan.js` 用 SVG 画平面，元素由 `src/svg.js` 创建。

**三维**

- `src/scene.js` 建立房屋并安排每一帧。灯光、线路和房间标签在 `src/stage.js`，镜头与手势在 `src/view.js`。
- `src/sunlight.js` 计算太阳位置、日出日落和日照氛围，不依赖浏览器。`src/sun-panel.js` 是控制条。模拟开启时，`scene.js` 每帧先按完整房屋更新阴影，再恢复剖切后的画面。照片级画面由 `src/photo-walk.js` 自己计算阳光：天光用一张完整清晰度的贴图，各太阳方向的反弹光混成另一张小贴图，再用照片级几何画一张阴影图。成像顺序是：场景（同时留下深度）、按深度算细阴影、辉光、调色、多帧叠加、锐化和颗粒。镜头和光线都不动时，每帧错开不到一个像素，累计 `STILL` 帧求平均，之后只重复显示这张画面。看得见的火苗、水流、屏幕等单独标记，保持实时更新。任何输入变化都会从第一帧重新开始。
- `src/surfaces.js` 管理墙地材质和换色过渡，没有贴图时由 `src/swatches.js` 画出木纹或石纹。
- `src/furnish.js` 给房间配默认家具，基本造型在 `src/furnish-kit.js`，家电等专用造型在 `src/models.js`。

新增浏览器模块后，要在 `server/web.mjs` 登记，否则服务返回 404。

## 接口与边界

`GET /api/project` 返回 `{ source, project }`，`source` 说明数据来自 `private` 还是 `example`。素材只能通过 `GET /assets/<文件名>` 读取，而且必须是当前项目引用过的文件。`PUT /api/project` 依次校验、备份、替换，示例模式下返回 405。服务只监听 `127.0.0.1`，其他主机名或来源的请求会被拒绝。

## 三维场景的用法

`createScene(容器, 项目, 回调)` 建立场景，之后用 `update()` 告诉它要显示什么。每次传完整状态，场景自己找出变化的部分：

```js
const scene = createScene(element, project, { onRoom, onError })
const finishes = {}
for (const { id, finishes: chosen } of project.rooms) finishes[id] = chosen

scene.update({ mode: 'model', room: 'parlor', route: null, lighting: 'night', finishes, reduced: true })
const png = scene.snapshot()
scene.dispose()
```

`room` 为空时俯视全屋，填房间编号则移到室内。`route` 填线路编号时镜头回到全屋，并显示这条线路。`reduced` 关闭镜头动画。贴图异步加载，加载完成时若用户已换成别的材质，这次结果会被丢弃。

A、B 两个方案是两份完整的项目数据，保存时非当前方案放在 `comparison.other`。

## 几何与出图

- 编辑和保存保留原始坐标。校准需要显式操作。保存请求失败时保留未保存状态，用户可检查后重试。
- `src/dxf-read.js` 把 DXF 展开成线段、圆弧、文字和图块范围。`src/dxf-rooms.js` 把墙线连成网，补上门窗断口，细长的面当墙、宽的面当房间，再把房间边界移到墙中线，让相邻房间共用一条边。这两个文件只在服务端和 MCP 里运行。认不准的地方写进 `review`，不静默猜测。`src/dxf.js` 把结果放进项目。
- `src/design.js` 在同层同标高的共线墙段之间推导完整落在共享段内的开口。两侧各按半墙厚表达。同一邻室的共线墙段可分段映射。跨邻室 T 形交接的洞口保留原记录并警告。
- 平面、三维、图纸与本机 Blender 构建使用派生数据，避免将镜像开口写回项目。Blender 读取临时场景快照，浏览器与离线模型细节仍有差异。
- `src/mep.js` 处理线路建议与路径检查。`src/cad.js` 生成分张图纸、毫米制 DXF 和清单。天花图的边吊、灯槽和风口取自 `visualModel()` 与家具，开关图和立面图的点位取自 `mep.js` 的 `routeTerminals()`，没有数据就不画。平面图、三维和图纸按 `routeOnLevel()` 分层，以线路所属房间的楼层为准，跨层立管同时算到经过的楼层。平面图与综合水电图共用 `routeSymbols()` 的线、立管和点位。全图拼版用于浏览。

## 装修预算

`src/budget.js` 的 `takeoff()` 从共墙补全后的模型量取地面、墙面、防水、门窗、点位、柜体和家具数量，`renovationBudget()` 乘上单价，得到三档总价。网页面板 `budget-panel.js`、MCP 工具 `mcp/budget.mjs` 和导出 `budget-xlsx.js` 都用这一份结果。`src/budget-items.js` 只放分类和参考单价，数据校验也用它核对编号，因此已有编号不要改名。

材质和家具按名称归类，写明“大板”“人字拼”“护墙板”等字样时最准。图上线路太少或卫生间没摆洁具时改用估算，原因写进 `notes`，不静默补数。`src/budget-advice.js` 负责 AI 核算：整理资料、检查回答、写入选中的建议。AI 只能改单价、地区系数、是否计入和补漏项，不能改工程量，也不能改用户填过的价，单价超出现价 0.2 至 5 倍的不用。网页经 `/api/budget/ai`（`src/budget-ai.js`）调用与识图相同的 AI 配置；MCP 用 `review` 取资料、`apply` 写入，由连接的 AI 自己核算，不另外联网。

`design.js` 的 `estimate()` 是另一件事：只按用户录入的材质和家具单价合计，不含人工。

## 深化复核

`src/review.js` 生成墙体、隔断、家具与可选的柜门扫掠范围，按四邻接网格寻找两点之间可容纳的最大圆形通行宽度。默认步长 40 mm，大空间自动调粗。用采样点到障碍物的最短距离减半步后换算直径，按毫米向下取整。过于复杂的楼层提示分区核查。门按全开洞口估计，柜门按全部扫掠范围保守估计。网格和轴向路径可能漏掉狭窄斜通道。没有模拟轮椅转弯、楼梯或高差过渡。

`src/review-panel.js` 管理临时试算与导出。应用设置后沿用项目历史、撤销、A/B 与保存流程。开启范围为俯视包络，家具绕竖直轴旋转。安装孔和固定节点需另出专业图。

## 跨层与工程复核

`src/detail.js` 将每个停靠点作为节点，按房间标高和楼层调用水平路径计算，再以已核连接建立双向边。广度优先搜索返回首条满足条件的路径，未按里程优化。电梯停靠点额外扣除采样偏移并核查回转直径。超过 60 次水平组合时提示分段检查。现场条件、连接位置及层间设备由用户确认，程序不从家具名推断电梯。

`src/detail-panel.js` 提供加工和结构消防试算，应用后通过现有历史、A/B 和项目保存流程写入。加工按每件成品边长统计封边，扣减后检查孔圆边界、深度和双面相交。柜体参数变更时旧加工记录保留并停止导出，需重新配置。结构及消防采用人工填报的独立参数，不用房间层高或网格距离推算建筑高度或疏散距离。

### 生产编辑与显示

- `studio-panel.js` 提供平面批量操作和专业参数界面。`studio.js` 在副本上计算移动与共墙修复。现存项目可带共墙冲突进入修复界面，写入仍需完整校验。应用操作按次序保存，示例模式只在内存中试算。
- `visual.js` 生成供 WebGL 与本机 Blender 构建共用的板件、枢轴和灯位。三维弧面分段表达，DXF 使用原生弧。板件未提供合格加工尺寸时采用示意尺寸。
- `stair.js` 计算贯通各层的楼梯、电梯、护栏与楼板洞口，输出与渲染库无关的三角面。浏览器三维、平面图和本机 Blender 共用这份几何。摆放操作在副本上试算，压墙时吸附或报错。
- `models.js` 以基本体描述家具家电，`ceiling.js` 计算悬浮边吊、隐藏灯带与光晕，`facade.js` 计算外立面盒体（涂料面层、勒脚、门窗套、椽头）与双坡屋顶三角面。三者不依赖渲染库，由 `visualModel()` 附加到模型后供浏览器和 Blender 共用。外立面盒体随墙体剖切，坡屋顶随吊顶显隐。
- `lighting.js` 在室内透视视图使用屏幕空间环境光遮蔽，受设备能力限制时回退。灯光预算集中在当前房间，地面贴图预计算直接光，窗光使用渐变光束。未求解全局光照、体积散射或完整遮挡。
- `cad.js` 借助本机依赖 @tarikjabiri/dxf 生成 AC1021 图纸。尺寸图元含匿名显示块，原生填充表示剖切实体，楼板洞口单列 A-VOID 层。

## MCP Server

`mcp/server.mjs` 直接复用 `src/` 的校验、几何、体检、机电、出图与渲染模块，不经过网页服务。标准输出只承载 JSON-RPC，日志写入标准错误。参数结构不使用 `anyOf`、`$ref` 等关键字，以兼容只支持 JSON Schema 子集的客户端。

| 工具 | 用途 |
| --- | --- |
| `rc_get_summary`、`rc_get_room_detail` | 全屋摘要与单间详情，含墙段方位、共墙关系和派生门窗 |
| `rc_edit_room` | 轮廓、层高、标高、去墙、楼板洞口、单墙饰面、风格、锁定实测 |
| `rc_edit_opening` | 房间墙与独立隔墙的门窗增删移改 |
| `rc_edit_wall` | 直线隔墙、圆弧墙、弧形落地窗 |
| `rc_batch_geometry` | 排布、共墙对齐、联动校尺、跨层连接、贯通楼梯电梯、项目级参数 |
| `rc_set_style_and_lighting` | 材质、风格、悬浮边吊、昼夜与色温、A/B 方案、单价规格 |
| `rc_edit_furniture` | 家具、整间按清单摆放、默认软装拆解、布局优化与规划、定制柜和孔位 |
| `rc_plan_mep` | 水电生成与增补、线路复核状态、暖通吊顶与地漏沉箱 |
| `rc_run_audit` | 分级风险、待补资料与材料造价 |
| `rc_budget` | 三档装修预算：查看、逐项改价、添加项目、改费率、AI 核算，导出 Excel |
| `rc_measure` | 平面两点测距（吸附墙角、墙面、家具边）与家具离墙距离、净距 |
| `rc_blender_and_render` 的 `asset_qa` | 烘焙前素材体检：`src/render/asset-qa.js` 先查文件，再由 `blender/asset_qa.py` 按烘焙方式建场景，检查缺失贴图、缺 UV、无材质、法线朝里、面重叠与高面数 |
| `rc_check_circulation` | 同层连续通行与跨层无障碍路径 |
| `rc_export_cad` | DXF、SVG、CSV，写入 `private/exports/` |
| `rc_blender_and_render` | Blender 建模、GLB 导出与渲染任务 |
| `rc_manage_snapshots` | 方案库、撤销与历史备份恢复 |
| `rc_clients` | 客户档案、链接台账和到期提醒。`mcp/clients.mjs` 还给其他工具加上 `client` 参数，有客户档案而没写明时拒绝执行。 |
| `rc_share_link` | 客户只读链接的打包、预览、上传、更新与撤销。任务由 `src/share/jobs.js` 在独立进程里执行（公用部分在 `src/render/background.js`，云端烘焙 `photo-cloud-jobs.js` 也用它），目的地、链接记录和进度存在 `private/share/` |

只读资源有 `villa-canvas://project`、`villa-canvas://summary`、`villa-canvas://rooms/{id}`、`villa-canvas://docs/data`、`villa-canvas://docs/architecture`、`villa-canvas://docs/cloud`、`villa-canvas://docs/photoreal` 和 `villa-canvas://docs/cloud-delivery`。

编辑类工具用 `action` 选择动作，每个动作声明必填与可选参数，拼错或不适用的参数会报错。多数编辑动作支持 `dryRun` 预演，以及用 `scheme` 指定 A 或 B 方案。返回的 `newRisks` 列出本次修改新增的风险。

### 写入事务

1. 读取磁盘项目并记录内容版本号，在深拷贝上执行变更。
2. 核对已锁定房间的尺寸、门窗与洞口，再执行 `validateProject()` 严格校验。
3. 取得跨进程写锁，确认磁盘版本未变。已变化时基于最新版本重新执行，不覆盖其他程序的更新。
4. 备份旧版，写入临时文件并落盘，最后原子替换。

网页保存与 MCP 共用 `savePrivateProject()`。轮转备份保留 20 份。智能体连续写入会较快挤掉旧备份，因此每个会话首次写入前另存 `session-` 备份，保留 10 份。渲染任务记录由两端共享，各进程只更新自己提交的任务。任务随提交它的 MCP 进程结束而取消。

### 浏览器热同步

`GET /api/events` 以 SSE 推送 `project` 事件和内容版本号，项目文件无法读取时推送 `invalid`。有页面连接时，服务每 600 毫秒检查一次文件状态，因此 MCP、编辑器或其他窗口的写入都能感知。示例模式返回 204，不建立推送。

页面没有未完成的工作时自动载入更新，保留当前视角、楼层与房间，更新前的内容可以撤销。有未保存修改、正在绘制、正在输入或任务进行中时只显示提示条。保存请求通过 `If-Match` 携带版本号，过期时服务返回 409，草稿保留在页面。

### 接入配置

需要 Node.js 22 或更高版本，并先在仓库执行 `npm ci --ignore-scripts`。将路径换成仓库的绝对路径。只读试用时在参数末尾加 `--example` 或 `--tour`。项目数据在其他目录时加 `--root <目录>`，该目录下需有 `private/`。

Antigravity（`~/.gemini/antigravity/mcp_config.json`）、Cursor（`~/.cursor/mcp.json` 或项目内 `.cursor/mcp.json`）与 Claude Desktop（`claude_desktop_config.json`）使用相同格式：

```json
{
  "mcpServers": {
    "villa-canvas": {
      "command": "node",
      "args": ["/absolute/path/to/villa-canvas/mcp/server.mjs"]
    }
  }
}
```

Codex（`~/.codex/config.toml`）：

```toml
[mcp_servers.villa-canvas]
command = "node"
args = ["/absolute/path/to/villa-canvas/mcp/server.mjs"]
tool_timeout_sec = 180
```

Claude Code：

```sh
claude mcp add villa-canvas -- node /absolute/path/to/villa-canvas/mcp/server.mjs
```

直接登记 `node` 命令。`npm run mcp` 会在标准输出打印脚本信息，只适合手动启动检查；必须经 npm 启动时使用 `npm run --silent mcp`。

### 沉浸体验的生命周期

- `scene.js` 暂停普通展示循环，复用当前渲染器和已加载的三维模型。退出后把画布交还原视图。独立体验相机及其交互网格只在弹窗内存在。
- `walk.js` 使用已补全共墙镜像的场景模型。行走按半径 0.19 米和最多 0.07 米的子步检查墙段、转动门扇、家具投影和楼板洞。导览搜索使用 0.16 米格网，每次最多展开 9000 个节点。楼梯路径读取各踏步的实际角度和标高。
- `devices.js` 管理交互模型、窗帘网格、视频纹理和电梯。已有外部设备模型按需暂时隐藏，退出时恢复。视频经本地对象 URL 读取，页面媒体策略限于同源与 blob。
- `immersive.js` 管理键盘、触摸、鼠标锁定、语音、Web Audio、WebXR 和导览状态。日常操作写浏览器 localStorage，只有明确点击写回才保存项目。键盘焦点、事件监听器、动画循环、媒体和临时资源随退出清理。

### 设备交互与 MCP

- `interactions.js` 定义模板、识别、状态迁移和场景。新增设备先登记类型、名称匹配、默认尺寸、运行效果，再在 `appliances.js` 和 `models.js` 配套浏览器动作与静态构件。MCP 和家具面板从同一目录读取可用类型。
- `appliances.js` 按家具 ID 管理运动、屏幕、声音参数和状态。GLTFLoader 读取原节点索引后再复制对象，动画在副本上叠加。退出时恢复局部姿态和原材质，释放独立视频纹理。组合柜保留静态部分，仅抽出需要运动的零件。
- `interaction-panel.js` 负责配置和明确写回。`mcp/interaction.mjs` 使用原有事务队列、A/B、只读、校验和备份机制。MCP 返回已保存版本。浏览器收到 SSE 后在无待保存修改时重新载入并恢复沉浸房间，有草稿时沿用原冲突处理。

## 漫游光照

`src/blender.js` 将 visualModel 快照传给 `blender/bake_walk.py`，在独立场景里生成房间间接光 PNG 与线性 HDR 环境探针。两项完成后 MCP 事务才登记 `render.walkMaps`。每条记录含 room、light、probe 和 signature。素材需要通过文件类型校验和服务端项目白名单。

`blender/render_scene.py` 支持 `--projection panorama`（水平朝向的 2:1 等距柱状全景，仅 Cycles）和 `--region x0,y0,x1,y1`（只渲染并裁出局部，0–1，左上为原点）。渲染任务记录 `projection`、`region` 与 `baseJob`，网页画廊据此用 `src/pano-viewer.js` 环视全景，并把局部试渲叠在原图上对照。

`src/scene.js` 在原始项目上校验房间签名。`src/lighting.js` 按房间加载有效贴图，切换时丢弃过时的异步结果，夜间优先使用灯具照度。退出时释放漫游纹理和后处理缓存，恢复编辑器的环境、地面材质和像素比例。观察视角不改变导航落脚点。
