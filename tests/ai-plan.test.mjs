import test from 'node:test'
import assert from 'node:assert/strict'
import { exampleProject } from './support.mjs'
import { planFurnitureWithAI } from '../src/furniture-ai.js'
import { straightenGeometry, chooseFurniturePlacement, largestInscribedRect, pointInPolygon, roomContour } from '../src/geometry.js'
import { buildBreakerSchedule } from '../src/mep.js'
import { planMepWithAI } from '../src/mep-ai.js'
import { validateProject } from '../src/validate.js'


test('planMepWithAI 支持自然语言水电需求解析、正交增补回路与配电箱线径/空开计算', async () => {
  const proj = exampleProject()
  const brief = '卧室加电动窗帘盒插座和双控开关，厨房配4平方洗碗机与净水角阀，影音室预埋全景声暗管，地暖分水器'
  const res = await planMepWithAI({ project: proj, brief, preferAI: false })
  assert.equal(res.ok, true)
  assert.equal(res.source, 'local-nlp')
  assert.ok(res.extraCount >= 4, '应解析出至少 4 项定制点位')
  assert.ok(res.routes.length > 4)
  assert.ok(res.notes.length >= 2)
  assert.equal(validateProject({ ...proj, routes: res.routes }).routes.length, res.routes.length)

  const brk = buildBreakerSchedule({ ...proj, routes: res.routes })
  assert.ok(brk.rows.length === res.routes.length)
  assert.ok(brk.totalInstalledKw > 5)
  assert.ok(brk.rows.some(r => /4mm²|C25A/.test(r.wire + ' ' + r.breaker)))
})

test('planFurnitureWithAI 支持自然语言家具软装布局规划，产出合规可拖拽独立件且不越界', async () => {
  const proj = exampleProject()
  const bedroom = proj.rooms.find(r => r.kind === 'sleep')
  const res = await planFurnitureWithAI({
    project: proj,
    roomId: bedroom.id,
    brief: '把双人床改为靠东墙摆放，增加意式胡桃木书桌、休闲单人椅、球形落地灯和橄榄绿植',
    preferAI: false
  })
  assert.equal(res.ok, true)
  assert.ok(res.count >= 6)
  assert.ok(res.items.some(it => /书桌/.test(it.name)))
  assert.ok(res.items.some(it => /单人沙发|休闲/.test(it.name)))
  assert.ok(res.items.some(it => /绿植|橄榄/.test(it.name)))
  for (const it of res.items) {
    assert.ok(it.position[0] > 0 && it.position[0] < bedroom.width)
    assert.ok(it.position[2] > 0 && it.position[2] < bedroom.depth)
  }
  const merged = {
    ...proj,
    version: 2,
    rooms: proj.rooms.map(r => r.id === bedroom.id ? { ...r, customFurnished: true } : r),
    items: res.items
  }
  assert.equal(validateProject(merged), merged)
})

test('chooseFurniturePlacement 遵守建筑物理法则：1:1 人体尺度不放大、L型房间不穿墙、自动避开门洞不堵门', () => {
  // L 型大套房（模拟 2F 北套房，西南缺口为套卫）
  const lSuite = {
    id: 'l_suite',
    kind: 'sleep',
    height: 3.0,
    contour: [[0, 0], [6, 0], [6, 5.15], [1.99, 5.15], [1.99, 2.33], [0, 2.33]],
    openings: [
      { id: 'w0', kind: 'window', wall: 0, offset: 2.5, width: 2.9, height: 2.1, sill: 0.45 },
      { id: 'd1', kind: 'door', wall: 2, offset: 2.8, width: 0.9, height: 2.2 },
      { id: 'd2', kind: 'door', wall: 3, offset: 1.2, width: 0.85, height: 2.2 }
    ]
  }
  const rect = largestInscribedRect(lSuite)
  assert.ok(rect.x >= 1.98 && rect.width >= 3.9, '应选出东侧 4.01×5.15m 主卧内接矩形')
  const bedPlace = chooseFurniturePlacement(lSuite)
  assert.ok(bedPlace.scale <= 1.0, '大房间不得把双人床放大超过 1:1 真实尺度')
  assert.equal(bedPlace.doorPenalty, 0, '双人床摆放不得遮挡任一门洞')
  const poly = roomContour(lSuite)
  for (const [x, z] of [[bedPlace.foot.x, bedPlace.foot.z], [bedPlace.foot.maxX, bedPlace.foot.z], [bedPlace.foot.maxX, bedPlace.foot.maxZ], [bedPlace.foot.x, bedPlace.foot.maxZ]]) {
    assert.equal(pointInPolygon(x, z, poly, 1e-4), true, '家具四角必须完全落在 L 型房间内部，严禁穿墙')
  }

  // L 型书房（北墙与南墙均有门洞，模拟 3F 书房）
  const lStudy = {
    id: 'l_study',
    kind: 'work',
    height: 3.1,
    contour: [[0, 4.59], [1.94, 4.59], [1.94, 5.15], [5.6, 5.15], [5.6, 8.26], [0, 8.26]],
    openings: [
      { id: 'd_north', kind: 'door', wall: 2, offset: 0.25, width: 0.95, height: 2.25 },
      { id: 'd_south', kind: 'door', wall: 4, offset: 0.75, width: 2.2, height: 2.5 }
    ]
  }
  const deskPlace = chooseFurniturePlacement(lStudy)
  assert.ok(deskPlace.scale <= 1.0)
  assert.equal(deskPlace.doorPenalty, 0, '书桌必须避开北门与南露台门，严禁摆在门口挡门')
  assert.ok(deskPlace.side === 'W' || deskPlace.side === 'E', '应优先背靠实墙而非门墙')
})

test('straightenGeometry 按需拉正微倾墙角、吸附邻房接缝、拉直隔墙并校准越界门窗', () => {
  const proj = {
    version: 2,
    title: '保存自动校准测试',
    rooms: [
      {
        id: 'r1', name: '客厅', kind: 'lounge', level: 1, elevation: 0, height: 3.0,
        contour: [[0, 0], [4.0, 0.04], [4.03, 3.0], [0, 3.0]],
        finishes: { floor: 'f', wall: 'w', wood: 'wd' },
        openings: [{ id: 'd1', kind: 'door', wall: 0, offset: 3.5, width: 1.0, height: 2.2 }]
      },
      {
        id: 'r2', name: '次卧', kind: 'sleep', level: 1, elevation: 0, height: 3.0,
        x: 4.05, z: 0.02, width: 3.0, depth: 3.0,
        finishes: { floor: 'f', wall: 'w', wood: 'wd' }
      }
    ],
    walls: [
      { id: 'cw1', name: '玄关墙', level: 1, elevation: 0, a: [0.06, 1.5], b: [2.0, 1.55], height: 2.8, thickness: 0.12 }
    ],
    materials: [],
    routes: []
  }
  const st = straightenGeometry(proj)
  assert.ok(st.fixedAngles >= 1, '应自动拉正微倾墙角')
  assert.ok(st.fixedOpenings >= 1, '应自动拉回越界门窗偏移')
  assert.ok(st.fixedWalls >= 1, '应自动拉直隔墙并贴合主墙')
  assert.equal(proj.rooms[0].contour[0][1], proj.rooms[0].contour[1][1], '北墙应拉直为 0° 水平')
  assert.equal(proj.walls[0].a[0], 0, '隔墙西端应吸附贴合 x=0 主墙')
  assert.equal(proj.walls[0].a[1], proj.walls[0].b[1], '微倾隔墙应自动拉直水平')
  assert.ok(proj.rooms[0].openings[0].offset + proj.rooms[0].openings[0].width <= 4.05)
})
