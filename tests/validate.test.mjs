import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { decomposeDefaultFurniture } from '../src/furnish.js'
import { validateProject } from '../src/validate.js'
import { exampleProject as project } from './support.mjs'

// 混进错误输入里的记号，报错文字不得带出它。
const SECRET = 'Zq7Private'

/** edit 改坏一份示例后，报错必须指出 place，用中文说明，且不带出输入内容。 */
function refuses(place, edit) {
  const broken = project()
  edit(broken)
  let message
  try { validateProject(broken) } catch (error) { message = error.message }
  assert.ok(message, `${place} 应当被拒绝`)
  assert.ok(message.includes(place), `报错没有指出 ${place}：${message}`)
  assert.match(message, /\p{Script=Han}/u)
  assert.ok(!message.includes(SECRET), `报错带出了输入内容：${message}`)
}

const accepts = edit => {
  const data = project()
  edit(data)
  assert.equal(validateProject(data), data)
}

describe('示例', () => {
  test('五个房间拼成完整矩形，材质和线路种类齐全', () => {
    const data = project()
    validateProject(data)
    assert.deepEqual(data, project(), '校验不应改动数据')
    const { rooms, materials, routes } = data
    const right = Math.max(...rooms.map(r => r.x + r.width)), bottom = Math.max(...rooms.map(r => r.z + r.depth))
    const covered = rooms.map(r => r.width * r.depth).reduce((a, b) => a + b)
    assert.ok(Math.abs(covered - right * bottom) < 1e-6, '房间之间不应有空隙')
    assert.equal(new Set(rooms.map(r => r.kind)).size, 5)
    for (const surface of ['floor', 'wall', 'wood']) assert.ok(materials.filter(m => m.surface === surface).length >= 3, surface)
    assert.deepEqual(routes.map(r => r.kind).sort(), ['light', 'network', 'power', 'water'])
  })

  test('最少只需一个空房间和三种材质', () => {
    accepts(p => {
      const [room] = p.rooms
      Object.assign(room, { kind: 'empty', x: -12.5, z: -0.3 })
      const used = new Set(Object.values(room.finishes))
      p.rooms = [room]
      p.routes = []
      p.materials = p.materials.filter(m => used.has(m.id)).map(({ pattern, ...plain }) => plain)
    })
  })
})

describe('字段', () => {
  test('项目必须是普通对象', () => {
    for (const input of [undefined, null, SECRET, 0, [project()]]) assert.throws(() => validateProject(input), /项目/)
    refuses('rooms[2]', p => { p.rooms[2] = Object.create(p.rooms[2]) })
  })

  test('未知字段、缺失字段和错误版本都拒绝，读取器抛出的内容不外泄', () => {
    const extra = { [SECRET]: SECRET }
    refuses('项目', p => Object.assign(p, extra))
    refuses('rooms[1]', p => Object.assign(p.rooms[1], extra))
    refuses('rooms[1].finishes', p => Object.assign(p.rooms[1].finishes, extra))
    refuses('materials[4]', p => Object.assign(p.materials[4], extra))
    refuses('routes[3]', p => Object.assign(p.routes[3], extra))
    refuses('routes', p => { delete p.routes })
    refuses('rooms[3].finishes.wood', p => { delete p.rooms[3].finishes.wood })
    for (const version of ['1', 0, 3, null]) refuses('version', p => { p.version = version })
    refuses('rooms[0].name', p => Object.defineProperty(p.rooms[0], 'name', { enumerable: true, get() { throw new Error(SECRET) } }))
  })

  test('文字长度和列表数量有上下限', () => {
    const limits = [['title', p => p, 100], ['rooms[0].name', p => p.rooms[0], 80], ['materials[0].name', p => p.materials[0], 80], ['routes[0].detail', p => p.routes[0], 300]]
    for (const [place, owner, max] of limits) {
      const key = place.split('.').at(-1)
      accepts(p => { owner(p)[key] = '宽'.repeat(max) })
      for (const bad of ['', '   ', '宽'.repeat(max + 1), `${SECRET}\n`]) refuses(place, p => { owner(p)[key] = bad })
    }
    const sizes = { rooms: [0, 129], materials: [2, 257], routes: [513] }
    for (const [list, lengths] of Object.entries(sizes)) for (const n of lengths) refuses(list, p => { p[list].length = n })
    for (const n of [0, 1, 257]) refuses('routes[1].points', p => { p.routes[1].points.length = n })
  })

  test('ID 只用安全字符，不与对象内置名称相同，同类不重复', () => {
    const unsafe = ['', '9lives', '-dash', '_under', 'two words', '中文', 'a.b', '<b>', 'x'.repeat(49), '__proto__', 'constructor', 'prototype', 'valueOf']
    for (const id of unsafe) refuses('materials[2].id', p => { p.materials[2].id = id })
    for (const list of ['rooms', 'materials', 'routes']) refuses(`${list}[2].id`, p => { p[list][2].id = p[list][0].id })
    accepts(p => { p.routes[2].id = 'Loop-2_b' })
  })

  test('引用必须存在，材质只能用在对应部位', () => {
    for (const [place, edit] of [
      ['rooms[0].kind', p => { p.rooms[0].kind = SECRET }],
      ['rooms[0].finishes.floor', p => { p.rooms[0].finishes.floor = SECRET }],
      ['rooms[0].finishes.wood', p => { p.rooms[0].finishes.wood = p.rooms[0].finishes.wall }],
      ['materials[1].surface', p => { p.materials[1].surface = SECRET }],
      ['materials[1].pattern', p => { p.materials[1].pattern = SECRET }],
      ['materials[1].color', p => { p.materials[1].color = 'red' }],
      ['materials[1].color', p => { p.materials[1].color = '#abc' }],
      ['routes[1].kind', p => { p.routes[1].kind = SECRET }],
      ['routes[1].room', p => { p.routes[1].room = SECRET }]
    ]) refuses(place, edit)
  })

  test('素材只写单个安全文件名，PDF 只能当图纸', () => {
    const set = file => p => { p.rooms[0].drawing = p.materials[0].texture = file }
    for (const file of ['a.png', '7-wall_B.webp', 'SCAN.JPG', 'x.Jpeg']) accepts(set(file))
    accepts(p => { p.rooms[0].drawing = 'sheet.PDF' })
    refuses('materials[0].texture', p => { p.materials[0].texture = 'sheet.pdf' })
    const unsafe = ['', '.png', '../up.png', 'dir/in.png', 'dir\\in.png', '%2e%2e.png', 'c:x.png', 'q.png?v=2', 'h.png#1', 'run.js.png',
      'anim.gif', 'logo.svg', 'has space.png', '平面.png', 'CON.png', 'com1.jpg', `${'n'.repeat(97)}.png`]
    for (const file of unsafe) {
      refuses('rooms[0].drawing', p => { p.rooms[0].drawing = file })
      refuses('materials[0].texture', p => { p.materials[0].texture = file })
    }
  })
})

describe('几何', () => {
  test('房间可以贴边，浮点误差不算重叠，真正交叠会被指出', () => {
    accepts(p => { p.rooms[1].x -= 1e-15 * 4 })
    refuses('rooms[1]', p => { p.rooms[1].x -= 0.02 })
    refuses('rooms[2]', p => { p.rooms[2].z -= 0.02 })
    const bad = { x: [NaN, '0', 1e6], z: [-Infinity], width: [0, 0.2, 200], depth: [-3], height: [0, 25, '2.7'] }
    for (const [key, values] of Object.entries(bad)) for (const value of values) refuses(`rooms[0].${key}`, p => { p.rooms[0][key] = value })
  })

  test('线路用全屋坐标，可贴边和跨房间，不能越界、重复或完全离开所属房间', () => {
    accepts(p => { p.routes[1].points = [[0, 0, 0], [5.4, 2.7, 4.2], [9, 2.7, 7.5]] })
    const outside = [[1, 1], [1, 1, 1, 1], [1, NaN, 1], [1, -0.02, 1], [1, 2.72, 1], [9.1, 1, 1], [1, 1, 7.6]]
    for (const point of outside) refuses('routes[1].points[0]', p => { p.routes[1].points[0] = point })
    refuses('routes[1].points[2]', p => { p.routes[1].points[2] = [...p.routes[1].points[1]] })
    // 两点都在南卧室，而线路登记在起居室。
    refuses('routes[1].points', p => { p.routes[1].points = [[6, 1, 1], [8, 1, 1]] })
  })
})

test('v2 支持多边形房间、门窗开口、GLB 家具、相机机位、底图与渲染配置', () => {
  const base = project()
  const v2 = {
    version: 2,
    title: 'L 型空间 · v2 测试',
    rooms: [
      {
        id: 'living',
        name: 'L 型客厅',
        kind: 'empty',
        height: 2.9,
        contour: [[0, 0], [6, 0], [6, 3], [3.2, 3], [3.2, 5.4], [0, 5.4]],
        finishes: { floor: 'teak', wall: 'ivory', wood: 'walnut' },
        openings: [
          { id: 'win-n', kind: 'window', wall: 0, offset: 1.2, width: 2.4, height: 1.5, sill: 0.85 },
          { id: 'door-e', kind: 'door', wall: 2, offset: 0.4, width: 0.9, height: 2.1, swing: 'in' },
          { id: 'arch-s', kind: 'archway', wall: 4, offset: 0.8, width: 1.4, height: 2.2 }
        ]
      },
      {
        id: 'study',
        name: '嵌入书房',
        kind: 'work',
        x: 3.2, z: 3, width: 2.8, depth: 2.4, height: 2.9,
        finishes: { floor: 'ash', wall: 'sky', wood: 'maple' },
        openings: [
          { id: 'door-n', kind: 'door', wall: 0, offset: 0.6, width: 0.9, height: 2.1 }
        ]
      }
    ],
    materials: base.materials,
    routes: [
      {
        id: 'power-l',
        name: '客厅插座',
        kind: 'power',
        room: 'living',
        detail: '沿 L 型内角走向的虚构测试线。',
        points: [[0.5, 0.5, 4.8], [2.5, 0.5, 4.8], [2.5, 0.5, 1.2]]
      }
    ],
    items: [
      {
        id: 'sofa-1',
        name: '布艺沙发',
        room: 'living',
        asset: 'nordic_sofa.glb',
        position: [1.5, 0, 1.2],
        rotation: [0, 1.57, 0],
        scale: [1, 1, 1],
        size: [2.2, 0.85, 0.95],
        source: 'blenderkit',
        sourceId: 'bk-demo-001'
      }
    ],
    cameras: [
      { id: 'cam-main', name: '客厅主视角', room: 'living', position: [0.6, 1.5, 4.8], target: [3.2, 1.1, 1.2], fov: 50 }
    ],
    floorplan: {
      file: 'plan_scan.png',
      pixelsPerMeter: 120,
      origin: [0, 0],
      opacity: 0.4,
      widthPx: 1200,
      heightPx: 900
    },
    render: {
      backend: 'colab-cli',
      engine: 'cycles',
      samples: 128,
      resolution: [1920, 1080],
      denoise: true,
      colabDriveDir: 'RoomCanvas/renders'
    }
  }
  assert.equal(validateProject(v2), v2)
})

test('v2 拒绝自交多边形、与凹角重叠的房间、越界或重叠的门窗与非法扩展字段', () => {
  const base = project()
  const makeV2 = () => ({
    version: 2,
    title: '校验测试',
    rooms: [
      {
        id: 'lroom',
        name: 'L 间',
        kind: 'empty',
        height: 2.8,
        contour: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]],
        finishes: { floor: 'teak', wall: 'ivory', wood: 'walnut' },
        openings: [{ id: 'w1', kind: 'window', wall: 0, offset: 1, width: 2, height: 1.2, sill: 0.9 }]
      },
      {
        id: 'nook',
        name: '角落间',
        kind: 'empty',
        x: 3, z: 3, width: 3, depth: 3, height: 2.8,
        finishes: { floor: 'ash', wall: 'sky', wood: 'maple' }
      }
    ],
    materials: base.materials,
    routes: []
  })
  assert.doesNotThrow(() => validateProject(makeV2()))

  // 自交多边形（蝴蝶结）
  const bowtie = makeV2()
  bowtie.rooms[0].contour = [[0, 0], [4, 4], [4, 0], [0, 4]]
  assert.throws(() => validateProject(bowtie), /rooms\[0\]\.contour/)

  // 角落间侵入 L 型房间
  const overlap = makeV2()
  overlap.rooms[1].x = 2.9
  assert.throws(() => validateProject(overlap), /rooms\[1\]/)

  // 门窗超出墙长 / 重叠 / 超出层高
  const wideWin = makeV2()
  wideWin.rooms[0].openings[0].offset = 4.5
  assert.throws(() => validateProject(wideWin), /rooms\[0\]\.openings\[0\]\.width/)

  const dupWin = makeV2()
  dupWin.rooms[0].openings.push({ id: 'w2', kind: 'door', wall: 0, offset: 2.5, width: 1, height: 2 })
  assert.throws(() => validateProject(dupWin), /rooms\[0\]\.openings\[1\]/)

  const tallWin = makeV2()
  tallWin.rooms[0].openings[0].height = 2.2
  assert.throws(() => validateProject(tallWin), /rooms\[0\]\.openings\[0\]\.height/)

  // 非法 GLB 文件名、相机重合点、非法渲染后端、危险 Drive 目录
  const badAsset = makeV2()
  badAsset.items = [{ id: 'a1', name: '椅子', room: 'lroom', position: [1, 0, 1], asset: '../bad.glb' }]
  assert.throws(() => validateProject(badAsset), /items\[0\]\.asset/)

  const badCam = makeV2()
  badCam.cameras = [{ id: 'c1', name: '主视角', position: [1, 1, 1], target: [1, 1, 1] }]
  assert.throws(() => validateProject(badCam), /cameras\[0\]\.target/)

  const badRender = makeV2()
  badRender.render = { backend: 'Confidential' }
  assert.throws(() => validateProject(badRender), err => /render\.backend/.test(err.message) && !/Confidential/.test(err.message))

  const badDrive = makeV2()
  badDrive.render = { colabDriveDir: '../escape' }
  assert.throws(() => validateProject(badDrive), /render\.colabDriveDir/)
})


test('v2 支持多层别墅结构（地下室 B1、1F 挑空客厅、2F 卧室与垂直跨层管线）并拦截挑空空间冲突', () => {
  const base = project()
  const villa = {
    version: 2,
    title: '三层独栋别墅测试',
    rooms: [
      {
        id: 'basement', name: '地下影音室', kind: 'lounge', level: -1, elevation: -3.2,
        x: 0, z: 0, width: 8, depth: 6, height: 3.0,
        finishes: { floor: 'terrazzo', wall: 'ivory', wood: 'walnut' }
      },
      {
        id: 'atrium', name: '一层挑空客厅', kind: 'lounge', level: 1, elevation: 0,
        contour: [[0, 0], [5, 0], [5, 6], [0, 6]], height: 6.2,
        finishes: { floor: 'teak', wall: 'ivory', wood: 'walnut' }
      },
      {
        id: 'kitchen', name: '一层餐厅', kind: 'dining', level: 1, elevation: 0,
        x: 5, z: 0, width: 3, depth: 6, height: 3.0,
        finishes: { floor: 'ash', wall: 'moss', wood: 'maple' }
      },
      {
        id: 'master2f', name: '二层主卧', kind: 'sleep', level: 2, elevation: 3.2,
        x: 5, z: 0, width: 3, depth: 6, height: 3.0,
        finishes: { floor: 'teak', wall: 'sky', wood: 'maple' }
      }
    ],
    materials: base.materials,
    routes: [
      {
        id: 'riser', name: '跨层给水立管', kind: 'water', room: 'master2f',
        detail: '从 B1 经 1F 升至 2F 主卧的立管。',
        points: [[6, -2.5, 3], [6, 0.5, 3], [6, 4.2, 3]]
      }
    ]
  }
  assert.equal(validateProject(villa), villa)

  // 二层房间若侵入一层 6.2m 挑空客厅范围内，应判为空间重叠
  const conflict = structuredClone(villa)
  conflict.rooms[3].x = 4.5
  assert.throws(() => validateProject(conflict), /rooms\[3\]/)

  // 楼层编号不允许为 0
  const zeroLv = structuredClone(villa)
  zeroLv.rooms[0].level = 0
  assert.throws(() => validateProject(zeroLv), /rooms\[0\]\.level/)

  // 支持房间关闭默认整体软装并改由独立可编辑家具接管
  const customFurn = structuredClone(villa)
  customFurn.rooms[0].customFurnished = true
  assert.equal(validateProject(customFurn), customFurn)
  const badCustomFurn = structuredClone(villa)
  badCustomFurn.rooms[0].customFurnished = 'yes'
  assert.throws(() => validateProject(badCustomFurn), /rooms\[0\]\.customFurnished/)

  // 验证默认软装一键拆解生成的独立家具在各类房型下都通过严格校验
  const allKinds = ['open_hall', 'lounge', 'sleep', 'work', 'dining', 'kitchen', 'bath', 'courtyard', 'terrace', 'stair']
  for (const kind of allKinds) {
    const sample = structuredClone(villa)
    sample.rooms[0].kind = kind
    sample.rooms[0].customFurnished = true
    sample.items = decomposeDefaultFurniture(sample.rooms[0])
    assert.ok(sample.items.length >= 2, `房型 ${kind} 应拆解出至少 2 件独立家具`)
    assert.equal(validateProject(sample), sample)
  }

  // 支持单面墙独立材质（wallFinishes）并拦截非法墙面索引或非墙/木材质
  const accentWall = structuredClone(villa)
  accentWall.rooms[0].wallFinishes = { '0': 'walnut', '1': 'ivory' }
  assert.equal(validateProject(accentWall), accentWall)
  const badWallIdx = structuredClone(villa)
  badWallIdx.rooms[0].wallFinishes = { '9': 'ivory' }
  assert.throws(() => validateProject(badWallIdx), /wallFinishes/)
  const badWallMat = structuredClone(villa)
  badWallMat.rooms[0].wallFinishes = { '0': 'teak' }
  assert.throws(() => validateProject(badWallMat), /wallFinishes/)

  // 支持独立室内隔墙（walls：实体墙/木饰面墙/超白玻璃隔断，且支持开洞/加门/加窗）并拦截过短、非法材质或越界开口
  const withWalls = structuredClone(villa)
  withWalls.walls = [
    {
      id: 'w_part1', name: '楼梯口隔墙', level: 2, elevation: 3.2, a: [5.2, 1.0], b: [7.4, 1.0], height: 3.0, thickness: 0.12, material: 'ivory',
      openings: [{ id: 'wd1', kind: 'door', offset: 0.4, width: 0.9, height: 2.2, swing: 'in' }]
    },
    { id: 'w_glass1', name: '玻璃屏风', level: 1, elevation: 0, a: [1.0, 2.0], b: [2.6, 2.0], height: 2.4, thickness: 0.03, material: 'glass' }
  ]
  assert.equal(validateProject(withWalls), withWalls)
  const badWallOpening = structuredClone(withWalls)
  badWallOpening.walls[0].openings[0].offset = 1.8
  assert.throws(() => validateProject(badWallOpening), /walls\[0\]\.openings\[0\]\.width/)
  const shortWall = structuredClone(withWalls)
  shortWall.walls[0].b = [5.25, 1.0]
  assert.throws(() => validateProject(shortWall), /walls\[0\]\.b/)
  const badCustomWallMat = structuredClone(withWalls)
  badCustomWallMat.walls[0].material = 'teak'
  assert.throws(() => validateProject(badCustomWallMat), /walls\[0\]\.material/)

  // 支持单面去墙 / 纯地板空间（openWalls）并拦截越界或重复索引
  const openCorridor = structuredClone(villa)
  openCorridor.rooms[0].openWalls = [1, 2]
  openCorridor.kelvin = 3500
  assert.equal(validateProject(openCorridor), openCorridor)
  const badKelvin = structuredClone(openCorridor)
  badKelvin.kelvin = 1200
  assert.throws(() => validateProject(badKelvin), /kelvin/)
  const badOpenWall = structuredClone(villa)
  badOpenWall.rooms[0].openWalls = [9]
  assert.throws(() => validateProject(badOpenWall), /openWalls/)
  const dupOpenWall = structuredClone(villa)
  dupOpenWall.rooms[0].openWalls = [1, 1]
  assert.throws(() => validateProject(dupOpenWall), /openWalls/)
})
