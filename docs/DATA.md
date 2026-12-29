# 项目数据格式

一套房子就是一个 JSON 文件加一个素材文件夹。`npm start` 读取 `private/`，那里没有项目时读取虚构的 `example/project.json`。

```text
private/
├── project.json     房间、材质、线路、家具
└── assets/          JSON 里引用到的贴图、图纸和模型，没有引用时可以不建
```

`private/` 不进 Git，尺寸依据和待确认事项也可以记在这里的任意文本文件中，程序不会读取。

格式有两个版本。版本 1 只有矩形房间、材质和线路，适合入门。版本 2 包含版本 1 的全部字段，另加多边形、楼层、门窗、家具、机位等。遇到不认识的字段，程序会拒绝加载，防止拼写错误被忽略。

## 从一个房间开始

下面是能通过校验的最小项目，一间没有家具的储藏室：

```json
{
  "version": 1,
  "title": "我的第一间房",
  "rooms": [
    { "id": "store", "name": "储藏室", "kind": "empty", "x": 0, "z": 0, "width": 2.4, "depth": 1.8, "height": 2.5,
      "finishes": { "floor": "tile", "wall": "white", "wood": "pine" } }
  ],
  "materials": [
    { "id": "tile", "name": "灰砖", "surface": "floor", "color": "#b9b9b4", "pattern": "stone" },
    { "id": "white", "name": "白墙", "surface": "wall", "color": "#fafafa" },
    { "id": "pine", "name": "松木", "surface": "wood", "color": "#dcb98a", "pattern": "oak" }
  ],
  "routes": []
}
```

照着图纸录入时，建议这样做：

1. 选一个已知长度核对比例，再定一个角作为原点。图纸标注多为毫米，除以 1000 得到米。CAD 图的纵轴通常向上，这里向下，需要取反。
2. 先录一间 `empty` 房间，在平面视图里核对长宽，再扩展到其他房间。
3. 没有依据的线路不要画，`routes` 留空即可。
4. 每次修改后运行 `npm run check`，报错会指出具体字段，例如 `rooms[2].width`。

## 坐标

单位是米。从上往下看，X 向右，Z 向下，Y 是离地高度，X 和 Z 可以是负数。房间的 `x`、`z` 是左上角。家具位置相对所在房间，线路位置相对整套房子。

## 版本 1 的字段

**项目**有 `version`、`title`、`rooms`、`materials`、`routes`，都要填写。

**房间** `rooms`，1 至 128 个

| 字段 | 内容 |
| --- | --- |
| `id`、`name` | 编号与显示名 |
| `kind` | `lounge`、`dining`、`sleep`、`work` 或 `empty`，只影响默认摆哪些家具 |
| `x`、`z`、`width`、`depth` | 平面位置与大小，边长 0.5 至 100，整体在 ±1000 以内。房间可以贴边，不能重叠 |
| `height` | 层高，1 至 20 |
| `finishes` | `floor`、`wall`、`wood` 各填一个材质编号，材质的 `surface` 要与部位相同 |
| `drawing` | 可选，这个房间的图纸文件 |

**材质** `materials`，3 至 256 个

| 字段 | 内容 |
| --- | --- |
| `id`、`name` | 编号与显示名 |
| `surface` | 用在哪里：`floor`、`wall` 或 `wood` |
| `color` | `#` 加六位十六进制数字 |
| `pattern` | 可选，程序绘制的示意纹理：`oak`、`stone` 或 `plain` |
| `texture` | 可选，贴图文件，填写后代替示意纹理 |

**线路** `routes`，最多 512 条

| 字段 | 内容 |
| --- | --- |
| `id`、`name`、`detail` | 编号、显示名和说明 |
| `kind` | `water`、`power`、`light` 或 `network` |
| `room` | 所属房间编号，至少一个点要落在这个房间 |
| `points` | 2 至 256 个 `[x, y, z]`，每个点都要在某个房间内，相邻两点不能相同 |

校验只看每个点的位置，不保证两点之间的墙体能够穿过。

施工图从 `points` 取末端点位：竖向走到头再折返的点，以及路径终点。管线水平经过的点位，在直线中途加一个点。`detail` 首句按路径顺序用顿号列出各点用途，例如“门旁开关、餐桌吊灯。”，数目与点位一致时，图纸逐点标注用途，并据此区分开关、灯和驱动。数目不一致时只标线路名称，用途多于点位的线路会在立面图上提示核对。`name` 以编号开头（如 `1F-L02 客厅照明`）时，图纸沿用这个编号。

**通用规则**

- 编号以字母开头，可含字母、数字、`-` 和 `_`，不超过 48 个字符，同一列表内不重复。`constructor` 等 JavaScript 内置名称不能使用。
- 标题最多 100 个字符，名称 80 个，说明 300 个。
- 文件字段只写 `assets/` 里的文件名，不能带路径或网址，符号链接也会被拒绝。文件名用字母、数字、`-` 和 `_`，扩展名前最多 96 个字符。图片可用 PNG、JPG、JPEG、WebP，`drawing` 还可以用 PDF。
- 单张图片或图纸不超过 32 MiB，`project.json` 不超过 4 MiB。

页面里「导出方案」得到的也是完整的 `project.json`，备份原文件后可以直接替换。

## 协议 v2 扩展字段

当 `version` 为数字 `2` 时，除兼容全部 v1 字段外，额外支持以下结构：

| 位置 | 字段 | 说明 |
| --- | --- | --- |
| 房间 | `contour` | 可选，3 至 64 个 `[x, z]` 顶点组成的非自交多边形（单位米，不限矩形/L 型，支持 U 型、斜墙与任意异形空间）。提供时可省略 `x`/`z`/`width`/`depth` |
| 房间 | `level` / `elevation` | 可选，多层/别墅支持：`level` 为楼层编号（`-5` 至 `50`，不含 `0`，如 `-1` 表示 B1、`2` 表示 2F）；`elevation` 为该房间底面世界标高（`-30` 至 `200` 米，默认 `0`）。上下楼层及双层挑空按垂直区间自动判重 |
| 房间 | `openings` | 可选，墙体开口数组（最多 64 个）。每项含 `id`、`kind`（`door`/`window`/`archway`）、`wall`（墙段下标）、`offset`、`width`、`height`，可选 `sill`、`swing`（`in`/`out`/`left`/`right`/`out-right`（沿墙段终点侧铰链，向外开启）/`none`），窗另可选 `glass`（`clear`/`frosted`），门窗另可选 `top`（`flat` 平顶、`arch` 半圆拱，半径为洞宽一半，洞高须不小于半个洞宽加 0.3 m），门另可选 `leaf`（`wood` 木门、`iron` 铁艺对开、`glass` 玻璃推拉、`hidden` 隐形门，无框无拉手，饰面同所在墙面并与记录该门的一侧齐平；省略时无平开门扇或宽 1.55 m 以上为玻璃推拉，其余为木门） |
| 项目 | `items` | 可选，独立家具/三维模型清单（最多 512 件）。每项含 `id`、`name`、`room`、`position`（房间局部米制坐标），可选 `asset`（`.glb`/`.gltf` 单文件名，最大 64 MiB）、`rotation`、`scale`、`size`、`source`（`blenderkit`/`polyhaven`/`local`/`procedural`）、`sourceId` |
| 项目 | `cameras` | 可选，渲染机位清单（最多 64 个）。每项含 `id`、`name`、`position`、`target`，可选 `room`、`fov`（15–120°）、`entry`。`entry: true` 表示漫游进入 `room` 时默认站在这里、朝 `target` 看，每间一个 |
| 项目 | `measurements` | 可选，平面标注（最多 500 条）。每项含 `id`、`a`、`b`（全局 `[x, z]`，米），可选 `level`、`label`（最多 40 字）。仅用于平面显示，不影响光照烘焙 |
| 项目 | `floorplan` | 可选，平面底图与比例尺校准对象：`file`（支持 PNG/JPG/JPEG/WebP/PDF/DXF）、`pixelsPerMeter`，可选 `origin`、`rotation`、`opacity`、`widthPx`、`heightPx` |
| 项目 | `render` | 可选，渲染偏好对象：可选 `backend`（`local-metal`/`modal`/`runpod`/`colab-cli`/`colab-drive`）、`engine`（`cycles`/`eevee`）、`samples`、`resolution`、`denoise`、`colabDriveDir`。`facadeMap` 由全屋 Drive 烘焙生成，含 `light`（PNG 光照图）、`model`（GLB 定位模型）、`size`（1024/2048/4096）、`range` 与 `signature`，签名与当前外壳不符时不加载 |

通过本机服务的 `PUT /api/project` 可直接将校验通过的方案写入 `private/project.json`，写入前自动将旧版备份到 `private/.backups/`。`npm run example` 模式下写入接口保持只读禁用。

## 方案、实测与估价

当前程序仍能读取旧版示例。使用新字段前请备份项目，旧版严格校验器可能拒绝新字段。

| 位置 | 字段与约定 |
| --- | --- |
| v2 项目 | `wallThicknessMm` 为 80 至 360 的整数，默认 180 毫米。`comparison.active` 标识当前方案，`comparison.other` 为另一版完整项目，不允许递归嵌套。 |
| v2 房间 | `measurementSource` 记录尺寸依据，最多 100 字符。`geometryLocked` 启用编辑器尺寸保护。 |
| 线路 | `status` 可取 `proposed`、`design`、`verified`，分别代表建议、设计、已核实。只有已核实线路进入已核长度。 |
| 材质 | `roughness` 控制粗糙度，`tileMeters` 指贴图重复尺度，`grainAngle` 为纹理角度。 |
| 材质与家具 | `spec` 为规格，`unitPrice` 为人民币单价。面材按净面积加 5% 损耗估算，家具按明确录入的单件计价。缺价时小计仅代表已报价部分。 |

## 装修预算

v2 项目的 `budget` 只记录改过的内容，不写时全部用参考单价和自动量取的数量。两套方案各存一份。

| 字段 | 说明 |
| --- | --- |
| `region`、`management`、`contingency` | 地区系数（0.3 至 3，默认 1）、施工管理费率（默认 0.08）、不可预见费率（默认 0.1） |
| `lines` | 以项目编号为键，编号见 `src/budget-items.js`。每项可写 `quantity` 数量、`rates` 三档单价、`include` 是否计入、`note` 备注 |
| `extra` | 自己添加的项目，最多 100 项。每项含 `id`、`section` 分类、`name`、`unit`、`quantity`、`rates`，可选 `include`、`local`（随地区系数浮动）、`note` |

例如 `{"region":1.1,"lines":{"sofa":{"rates":[5000,8000,12000],"note":"门店报价"}}}`。备注以“AI 估价：”开头的单价来自 AI，不是报价。

预算保存在本机，不会写进发给客户的链接。点“开始 AI 核算”时，城市、要求、房间类型和面积、材质名称、工程量、自填项目名称和单价会发给已配置的 AI 服务。

## v2 深化复核可选字段

- 项目 `review` 记录通行试算目标。默认 `{"width":800,"height":2000,"sill":0}`，均为毫米。这是试算起点，具体值按项目选择。
- 独立家具 `cabinet` 要求同时录入 `size`。示例 `{"type":"double","travel":400,"board":18,"back":9,"plinth":80,"shelves":2,"gap":2}`。依次为开启方式、抽屉行程、板厚、背板厚、踢脚高、固定层板数、门缝。长度为毫米。方式可选 left、right、double、drawer。单抽屉层板数为 0，柜体正面朝局部 +Z。
- 房间 `housing` 为单个实测复核对象。例如 `{"use":"bedroom","area":8.5,"width":2200,"source":"虚构测量示例"}`。bedroom、combined 使用面积和短边净宽，kitchen、bathroom 使用面积，entrance、livingPath、servicePath 使用过道净宽，threshold 使用门槛高度 sill 与内外高差 delta。面积单位为平方米，长度为毫米。缺失测量值显示待测。

### v2 跨层和加工扩展

- 项目 `links` 最多 24 条双向连接。示例见 `example/tour.json`。每条含 id、name、a/b 房间 ID、start/end 全局米制平面坐标、type、verified、可选 source。没有核实依据的连接不参与路径。通用尺寸 width、height、sill 为最小净宽、最小净高、最大高差，单位毫米。lift 和 retrofit 分别为新扩建、既有改建电梯，附 turn、carW、carD。ramp 为单段坡道，附 run、landing、platform 和以百分数表示的 cross。提升高度取房间标高差。
- 项目 `building` 可选。height、distance 单位米，area 为平方米，exits 为每层最少安全出口数，integrity 为最小户门耐火完整性分钟数。复核选项为 yes/no/unknown，source 记录资料版本。缺失数字请留空。
- 独立柜体 `shop` 保存加工设置。edge、gap、side、bottom、depth、height 依次为封边厚度、导轨单侧预留、抽箱侧厚、底厚、外深、外高，单位毫米。edges 的每件四位掩码依次为左、右、上、下。holes 逐孔保存 part、face、x、y、d、depth。A 和 B 面统一使用 A 面成品左上原点，B 面不自动翻转。signature 由柜体尺寸及配置生成，失配后需重配。source 为厂家型号及图纸依据。

### 贯通楼梯与电梯

- `render.layout.stairWell` 为全局米制矩形，含 x、z、width、depth，可选 `facing`（`east`、`south`、`west`、`north`，默认 `east`）表示各层出入口朝向。楼梯从最低层连到最高层，绕电梯背面转半圈，级高按层高均分且不超过 185 mm。
- `stairDirection` 为 `north-up` 时从北侧上楼、南侧下楼，`south-up` 相反。出入口朝南或朝北时，两者对应东西两侧。款式字段为 `stairStyle`、`stairTread`（`wood`、`marble`、`dark`）、`elevatorStyle`、`railStyle` 和 `ledTreads`。`stairStyle` 为 `curved_glass` 时外沿改为圆弧，踢面同踏步材质，内外两侧均为弧形护栏；`elevatorStyle` 为 `bronze-panel` 时井筒为古铜实板。
- 中间各层所在房间的 `voids` 会有一个 ID 为 `stairwell` 的洞口，由程序随梯井更新，请勿手动修改。未设置 `stairWell` 的项目沿用大厅内的单层示意楼梯。
- 显示几何供方案比选。踏步有效宽度、净高、结构开洞与电梯井道需由专业人员复核。

### 吊顶与家具造型

- 项目 `facade` 开启外立面，省略即不生成。可选 `wall`、`stone`、`trim`、`tile`、`rafter`（`#rrggbb`，外墙涂料、毛石勒脚、门窗套、陶土瓦、木椽），`roof`（`gable` 双坡或 `none`），`rail`（露台栏杆 `glass` 或 `iron`），`plinth`（一层勒脚高 0–1.5 m），`pitch`（屋面坡度 10–45°），`overhang`（出檐 0–1.2 m）。只覆盖地上楼层室内房间朝外的墙段，与相邻室内房间的共墙不加，门窗处自动开洞，半圆拱门窗套沿弧分段。上方没有房间的室内房间按层相邻成组，取外包矩形加双坡屋顶，屋脊沿长边，山墙落在短边；屋顶下的外墙刷到檐口。
- 房间 `ceiling` 为 `{"type":"floating","width":0.38,"drop":0.2}` 时沿墙生成悬浮边吊，宽与下挂单位为米。灯带藏在翻边内，画面只见光不见灯具。内沿转角自动做成圆弧，半径随边宽变化，最大 0.4 米。省略时为平顶。楼梯洞口与已去除的墙不生成边吊，端头垂直于墙面收口。去除的墙若已被隔壁房间的墙、通高隔墙或顶到天花的门头墙整面封住，边吊照常绕过。放不下两条边吊的死胡同窄段做整块平吊，两条边吊之间的空当窄于 `slot`（米，默认 0.3）也算放不下。`bare` 列出不做边吊的墙下标，边吊在这些墙的墙面处齐平收口，用于凸进房间的体块。
- 家具造型由名称中的关键词决定，例如「冰箱」「蒸烤」「灶台」「油烟机」「水槽」「马桶」「淋浴」「洗手台」「衣柜」「电视背景墙」「影音投影墙」「茶桌」「家政柜」「庭院造景」。完整清单见 `src/models.js`，常用尺寸见 `src/furnish.js` 的 `furniturePresets`。
- 名称含「地毯」且厚度不超过 0.06 米的物件，以及「错层踏步」，可以走上去，不参与碰撞和通行判断。

### 弧墙、洞口与机电

- v2 的独立墙可附加 `arc`，含平面全局圆心 `center: [x,z]`、半径 `radius`（米）、起始角 `start` 和带方向的扫角 `sweep`（度）。从正 X 轴往正 Z 轴为正向，端点 a、b 必须与圆弧一致。工程量按弧长计算。可填每平方米单价 `unitPrice`。
- 房间 `voids` 里的矩形以包围框左上为原点，字段为 id、name、x、z、width、depth，长度用米。洞口严格在房间内，互不接触，仅切本层楼板。请另核下层净高与洞边防护。
- 房间 `services.air` 与 `services.drain` 的长度为毫米，坐标 x、z 相对房间包围框。vx、vz 是风口中心。排水管起、终管顶和地漏标高相对完成面，沉箱深度向下取正，slope 为百分数。每间支持一组设备和一段排水，检查竖向空间与落差，不推断完整管网或水力能力。
- 项目 `site` 可选，供日照模拟使用：`latitude`、`longitude`（度，北纬与东经为正，纬度限 ±66）、`timezone`（与世界时相差的小时数），可选 `place`（地点名称）和 `bearing`（平面上方的实际朝向，从真北起顺时针的度数，默认 0）。A、B 两案共用网页中设置的位置。
- 房间 `stylePreset` 记录软装风格。项目 `lighting` 记录全局灯光选择。外部 GLB 保留自身造型。
- 偏心轮孔可带 `bore`，含进刀边 edge（左、右、上、下）、横孔直径 d、深度 depth 和横孔轴距 A 面 z。进刀边以扣除封边的基材为准，单位毫米。模板值仅供填写演示，加工前须复核厂家图及刀具。

### v2 设备与体验状态

家具可带 `interaction`。省略 type 会按名称、模型文件名和规格识别。显式 type 优先，none 可停用。sound 可选 auto、silent、click、chime、motor、water。power 和 open 是布尔值，level 为 0 至 100 的整数。scenes 以回家、会客、观影、睡眠、离家为键，仅覆盖指定的电源、开合和强度。已有定制柜沿用柜体参数，使用单独的 cabinetState.open。烟灶联动不写入额外字段：灶具 power 设为 true 时，同房间 type 为 hood 的设备 power 一并设为 true。

```json
{
  "type": "fridge",
  "sound": "click",
  "power": true,
  "open": false,
  "level": 80,
  "bindings": [
    {"node": 0, "action": "rotate", "trigger": "open", "axis": "y", "amount": -95, "pivot": [0, 0, 0]},
    {"node": 1, "action": "button", "trigger": "power", "axis": "y", "amount": 1}
  ],
  "scenes": {"离家": {"power": true, "open": false}}
}
```

每件最多 24 个绑定。node 表示默认场景内原始 glTF 节点编号，-1 为整体。pivot 是局部坐标，默认原点。axis 取 x、y 或 z。rotate 的 amount 为角度，spin 为满强度时每秒角度，slide 为模型局部米数，light 为发光强度，color 为六位十六进制颜色。screen 使用电视电源，button 将点击映射到 trigger。省略 bindings 时尝试按零件名称推荐，空数组关闭推荐。替换资产后需重新检查节点。

项目、房间和门可带 experience。项目使用 night、show、rotate、autoTour。房间使用 main、down、cove、k、curtain、sheer、window 和样件开关，门使用 open、sliding。stamp 由应用生成以区分新写入和本机旧缓存。视频、临时 URL、媒体权限和运行时对象均不写入项目。

## 共用模型库

主项目和所有客户用过的 GLB 家具，保存时自动收进主项目的 `private/library/`。网页在「家具 → 用过的模型」里选用，MCP 用 `rc_asset_library` 的 `source=library`。

- 模型按内容编号，内容相同的只存一份。在 macOS 上与原文件共用磁盘空间，删掉客户项目后仍可使用。
- 收进来之前自动核对：文件完整，有网格，每个部分都有材质，贴图在文件里面。没通过的列在面板底部并说明原因。
- 尺寸按模型文件实测。有明确背面的沙发、床、柜子和卫浴，在某个项目里背面靠墙摆过，才标为朝向已核实。其余的放好后要看一眼。
- 一起保存的有名称、类型、来源网站、许可、作者和开合动作。早先下载的模型没有许可记录，显示「未记录」，商用前到来源页确认。
- 按尺寸生成的定制柜和内置样式不收。
- 目录 `models.json` 里有各项目的使用次数，只用来排序。界面和 MCP 只显示总数。模型名称取自家具名称，里面有客户姓名时请先改名。
