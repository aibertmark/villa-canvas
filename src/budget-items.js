// 装修预算的分类与参考单价。只有数据，不含任何真实项目的内容，网页、MCP 和数据校验共用。
// 单价依次为低、中、高三档，人民币元，含税与否以报价为准。basis 为「参考」的查过公开价，「估价」为常见行情估计，都不能代替报价。

export const PRICE_DATE = '2026 年 12 月'
export const tiers = ['低档', '中档', '高档']
/** AI 给的价在备注里以此开头，与用户自己填的报价区分。 */
export const AI_NOTE = 'AI 估价：'
export const budgetDefaults = { region: 1, management: .08, contingency: .1 }

/** fee 表示计算施工管理费时包含这一类。 */
export const budgetSections = [
  { id: 'civil', name: '拆改与土建', fee: true }, { id: 'proof', name: '防水与防潮', fee: true }, { id: 'mep', name: '水电安装', fee: true },
  { id: 'surface', name: '地面、墙面、吊顶', fee: true }, { id: 'opening', name: '门窗与玻璃', fee: true }, { id: 'stair', name: '楼梯、电梯、栏杆' },
  { id: 'joinery', name: '全屋定制' }, { id: 'plant', name: '机电设备' }, { id: 'fixture', name: '卫浴、厨电' }, { id: 'light', name: '灯具与窗帘' },
  { id: 'furniture', name: '活动家具与软装' }, { id: 'garden', name: '庭院与露台', fee: true }, { id: 'other', name: '其他费用' }
]

// [编号, 名称, 工程量代号, 单位, [低, 中, 高], { x 损耗或换算系数, local 随地区浮动, ref 有公开价参考, off 默认不计入, note 备注 }]
const L = { local: true }
const list = {
  civil: [
    ['strip', '拆除、清运、垃圾外运', 'indoor', '㎡', [75, 125, 220], { ...L, note: '按室内面积暂估，毛坯房可以不计入' }],
    ['partition', '新砌隔墙、抹灰', 'partition', '㎡', [180, 240, 320], { ...L, note: '取自图上的独立隔墙，结构改造要另加' }],
    ['level', '地面找平', 'indoor', '㎡', [45, 60, 80], L]
  ],
  proof: [
    ['proof_bath', '卫生间防水', 'proofBath', '㎡', [60, 85, 120], L], ['proof_open', '露台、天井防水', 'proofOpen', '㎡', [90, 130, 190], L],
    ['damp', '地下室防潮', 'damp', '㎡', [60, 100, 170], { ...L, note: '有渗漏要另算堵漏' }]
  ],
  mep: [
    ['point_power', '强电点位', 'pointPower', '个', [200, 280, 390], { ...L, note: '含开槽、管线、插座面板' }], ['point_light', '照明点位', 'pointLight', '个', [150, 210, 300], { ...L, note: '不含灯具' }],
    ['point_network', '弱电点位', 'pointNetwork', '个', [200, 280, 400], { ...L, note: '不含设备' }], ['point_water', '给排水点位', 'pointWater', '个', [350, 500, 750], { ...L, note: '含立管分摊和地漏' }],
    ['panelboard', '配电箱、弱电箱', 'levels', '套', [1200, 2000, 3500], { ...L, x: 2, note: '每层一强一弱' }], ['intake', '进户电缆和增容', 'one', '项', [5000, 12000, 30000], { ...L, note: '以供电部门核定为准' }]
  ],
  surface: [
    ['floor_slab', '大板砖地面', 'floorSlab', '㎡', [220, 350, 600], { ...L, x: 1.1, note: '含铺贴和 10% 损耗' }], ['floor_tile', '普通地砖', 'floorTile', '㎡', [130, 200, 360], { ...L, x: 1.08, note: '含铺贴和 8% 损耗' }],
    ['floor_wood', '木地板', 'floorWood', '㎡', [200, 380, 800], { ...L, x: 1.08, note: '含辅料、安装和 8% 损耗' }], ['floor_herringbone', '人字拼、鱼骨拼木地板', 'floorHerringbone', '㎡', [300, 480, 850], { ...L, x: 1.1, note: '含辅料、安装和 10% 损耗' }],
    ['floor_stone', '石材或仿石地面', 'floorStone', '㎡', [220, 360, 900], { ...L, x: 1.1, note: '低、中档按仿石砖，高档按天然石' }],
    ['bath_wall', '卫生间墙面', 'bathWall', '㎡', [220, 360, 900], { ...L, x: 1.1, note: '低、中档按砖，高档按天然石' }], ['wall_stone', '石材墙面', 'wallStone', '㎡', [260, 420, 950], { ...L, x: 1.05 }],
    ['wall_art', '艺术漆、微水泥墙面', 'wallArt', '㎡', [120, 200, 350], { ...L, ref: true, note: '含基层处理' }], ['wall_paint', '乳胶漆墙面', 'wallPaint', '㎡', [35, 50, 75], { ...L, note: '含基层处理' }],
    ['wall_paper', '墙布、墙纸', 'wallPaper', '㎡', [70, 130, 300], L], ['ceiling', '吊顶、边吊、灯槽', 'indoor', '㎡', [160, 230, 340], { ...L, note: '按地面面积计' }],
    ['ceiling_paint', '顶面涂料', 'indoor', '㎡', [35, 50, 75], { ...L, x: 1.1 }]
  ],
  opening: [
    ['window', '外窗、玻璃推拉门', 'window', '㎡', [1200, 2000, 3500], { ...L, ref: true, note: '按系统窗，尺寸大时玻璃和吊装另计' }], ['entry_door', '入户门', 'entryDoor', '樘', [5000, 10000, 22000]],
    ['gate', '院门', 'gate', '樘', [5000, 9000, 16000], L], ['glass_wall', '玻璃隔断、玻璃房墙面', 'glassWall', '㎡', [1000, 1600, 2600], L]
  ],
  stair: [
    ['stair_curved', '弧形楼梯', 'stairCurved', '步', [2800, 3600, 5200], { ref: true, note: '钢架、实木踏步，含踏步灯槽' }],
    ['stair_rail', '楼梯护栏和扶手', 'stairRail', '米', [1300, 2200, 3800], { note: '长度按踏步数估' }], ['lift', '家用电梯', 'liftStop', '层站', [37500, 55000, 82500], { ref: true, note: '含安装' }],
    ['lift_works', '电梯井道、底坑、饰面', 'lift', '项', [30000, 50000, 90000], L], ['balustrade', '露台、错层栏杆', 'balustrade', '米', [550, 950, 1600], L]
  ],
  joinery: [
    ['cabinet', '定制柜体', 'cabinet', '㎡ 投影', [1500, 2100, 3000], { ref: true, note: '柜子宽乘高，中档按进口板、好五金' }], ['panel', '护墙板、格栅、软包', 'panel', '㎡', [750, 1150, 1900]],
    ['counter', '台面', 'counter', '㎡', [1100, 1800, 3200], { note: '按矮柜占地估' }], ['door', '室内门', 'door', '樘', [2500, 4000, 7000]]
  ],
  plant: [
    ['air', '中央空调（含安装）', 'indoor', '㎡', [220, 350, 580], { ref: true }], ['fresh', '全屋新风', 'indoor', '㎡', [55, 100, 180]], ['hot_water', '热水设备和回水', 'wetUnits', '处', [2000, 4000, 8000], { note: '按卫生间和厨房数估，热源未定' }],
    ['purify', '净水、软水', 'one', '套', [8000, 16000, 36000]], ['sewage', '地下室污水提升', 'basementBath', '套', [7000, 13000, 25000]], ['dehumid', '地下室除湿', 'basement', '套', [4000, 8000, 16000]],
    ['network', '无线网络、交换机、弱电机柜', 'levels', '层', [1300, 2300, 4500]], ['security', '摄像头和对讲', 'levels', '层', [900, 1600, 3500]], ['smart', '灯光与窗帘智能控制', 'indoor', '㎡', [30, 75, 180]],
    ['floor_heating', '水地暖', 'indoor', '㎡', [150, 220, 330], { ...L, x: .75, off: true, note: '默认没有计入' }], ['boiler', '燃气壁挂炉', 'one', '台', [9000, 16000, 35000], { off: true, note: '做地暖才需要，默认没有计入' }]
  ],
  fixture: [
    ['toilet', '智能马桶', 'toilet', '只', [2200, 4500, 9000]], ['basin', '台盆、龙头', 'basin', '套', [900, 1900, 4500]], ['shower', '花洒、淋浴房玻璃', 'shower', '套', [3700, 7100, 14500]],
    ['tub', '独立浴缸和龙头', 'tub', '套', [5000, 10000, 24000]], ['bath_ware', '卫生间五金、地漏、风暖', 'bath', '间', [1200, 2500, 5000]], ['cooktop', '烟机、灶具', 'kitchen', '套', [5000, 9000, 20000]],
    ['sink', '厨房水槽、龙头', 'kitchen', '套', [1300, 2800, 6000]], ['dishwasher', '洗碗机', 'dishwasher', '台', [4000, 7000, 14000]], ['oven', '蒸箱、烤箱', 'oven', '套', [7000, 13000, 30000]], ['fridge', '冰箱', 'fridge', '台', [8000, 16000, 40000]],
    ['wine', '酒柜、水吧冰箱', 'wine', '台', [2500, 5000, 11000]], ['laundry', '洗衣机、烘干机', 'laundry', '套', [7000, 12000, 24000]], ['tv', '电视、投影', 'tv', '台', [4000, 9000, 24000]], ['robot', '扫地机器人', 'robot', '台', [2200, 3800, 6000]]
  ],
  light: [
    ['lamp_base', '筒射灯、灯带、驱动', 'indoor', '㎡', [90, 150, 260], { note: '按地面面积计' }], ['lamp', '壁灯、吊灯、落地灯', 'lamp', '盏', [500, 1200, 3200]], ['curtain', '电动窗帘', 'curtain', '套', [2200, 4000, 8000], { note: '布帘加纱帘，按外窗数估' }]
  ],
  furniture: [
    ['sofa', '沙发', 'sofa', '组', [7000, 15000, 38000]], ['armchair', '单椅、休闲椅', 'armchair', '把', [1200, 3000, 8000]], ['table', '餐桌', 'table', '张', [4000, 9000, 22000]], ['chair', '餐椅、书椅', 'chair', '把', [500, 1100, 2800]],
    ['stool', '吧椅', 'stool', '把', [500, 1200, 3000]], ['bed', '床架和床垫', 'bed', '张', [6000, 14000, 35000]], ['desk', '书桌、床头柜等成品小件', 'small', '件', [500, 1300, 3500]], ['side_table', '茶几、边几、凳子', 'sideTable', '件', [500, 1200, 3200]],
    ['rug', '地毯', 'rug', '块', [800, 2200, 6500]], ['decor', '挂画、摆件、床品', 'indoor', '㎡', [35, 100, 290]]
  ],
  garden: [
    ['yard', '院子铺装', 'yard', '㎡', [280, 450, 850], { ...L, x: .8, note: '按院子面积的八成，其余留给花池' }], ['terrace', '露台铺装', 'terrace', '㎡', [260, 400, 750], L],
    ['planting', '花池、花草、土', 'yard', '㎡', [330, 680, 1450], { ...L, note: '按院子面积估，含坐凳台阶' }]
  ],
  other: [
    ['design', '结构复核、深化设计', 'indoor', '㎡', [35, 100, 250], L], ['protect', '材料搬运、成品保护、保洁', 'indoor', '㎡', [45, 75, 130], L], ['air_test', '室内空气检测、验收', 'one', '项', [1500, 3000, 6000], L]
  ]
}

export const budgetItems = Object.entries(list).flatMap(([section, rows]) => rows.map(([id, name, quantity, unit, rates, { x = 1, local = false, ref = false, off = false, note = '' } = {}]) =>
  ({ id, section, name, quantity, unit, rates, factor: x, local, basis: ref ? '参考' : '估价', off, note })))
export const budgetItem = new Map(budgetItems.map(i => [i.id, i]))
