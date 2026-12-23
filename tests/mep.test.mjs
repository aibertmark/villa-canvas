import assert from 'node:assert/strict'
import test from 'node:test'
import { generateArchitecturalMep } from '../src/mep.js'
import { validateProject } from '../src/validate.js'

const sampleVilla = {
  version: 2,
  title: '四层别墅水电对齐测试',
  rooms: [
    {
      id: 'b1_hall', name: 'B1 地下室', kind: 'lounge', level: -1, elevation: -3.2,
      x: 0, z: 0, width: 6, depth: 11.6, height: 3,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    },
    {
      id: 'f1_bath', name: '1F 客卫', kind: 'bath', level: 1, elevation: 0,
      x: 0, z: 2.5, width: 1.83, depth: 2.08, height: 3.3,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' },
      openings: [{ id: 'd1', kind: 'door', wall: 1, offset: 0.6, width: 0.78, height: 2.2 }]
    },
    {
      id: 'f1_hall', name: '1F 开放大厅', kind: 'open_hall', level: 1, elevation: 0, height: 3.3,
      contour: [[0, 0], [6, 0], [6, 13.2], [0, 13.2], [0, 4.58], [1.83, 4.58], [1.83, 2.5], [0, 2.5]],
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' },
      openings: [{ id: 'd2', kind: 'door', wall: 2, offset: 4.5, width: 1.0, height: 2.4 }]
    },
    {
      id: 'f2_bath', name: '2F 套卫', kind: 'bath', level: 2, elevation: 3.5,
      x: 0, z: 2.33, width: 1.99, depth: 2.26, height: 3,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    },
    {
      id: 'f2_bed', name: '2F 卧室 A', kind: 'sleep', level: 2, elevation: 3.5,
      x: 0, z: 4.59, width: 6, depth: 4.6, height: 3,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    },
    {
      id: 'f3_bath', name: '3F 主卫', kind: 'bath', level: 3, elevation: 6.7,
      x: 0, z: 0.45, width: 1.94, depth: 4.14, height: 3.1,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    },
    {
      id: 'f3_study', name: '3F 书房休闲厅', kind: 'work', level: 3, elevation: 6.7,
      x: 0, z: 4.59, width: 5.6, depth: 3.67, height: 3.1,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    },
    {
      id: 'f3_terrace', name: '3F 露台', kind: 'terrace', level: 3, elevation: 6.7,
      x: 0, z: 8.26, width: 5.6, depth: 4.7, height: 1.15,
      finishes: { floor: 'f1', wall: 'w1', wood: 'wd1' }
    }
  ],
  materials: [
    { id: 'f1', name: '石材', surface: 'floor', color: '#dcd3c4', pattern: 'travertine' },
    { id: 'w1', name: '微水泥', surface: 'wall', color: '#f1ece4', pattern: 'plain' },
    { id: 'wd1', name: '胡桃木', surface: 'wood', color: '#523a29', pattern: 'walnut' }
  ],
  routes: []
}

test('generateArchitecturalMep 生成严格横平竖直、垂直管井对齐且通过 Schema 校验的全屋水电方案', () => {
  const routes = generateArchitecturalMep(sampleVilla)
  assert.ok(routes.length >= 10, '应生成多楼层分回路水电方案')
  const kinds = new Set(routes.map(r => r.kind))
  assert.deepEqual([...kinds].sort(), ['light', 'network', 'power', 'water'])

  // 1. 严格通过 validateProject 校验
  validateProject({ ...sampleVilla, routes })

  // 2. 每一条管线的每一段都必须是严格正交（一次只沿 X、Y、Z 之一移动，杜绝斜穿）
  for (const r of routes) {
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i], b = r.points[i + 1]
      const movedAxes = [Math.abs(b[0] - a[0]) > 0.01, Math.abs(b[1] - a[1]) > 0.01, Math.abs(b[2] - a[2]) > 0.01].filter(Boolean).length
      assert.equal(movedAxes, 1, `管线 ${r.id} 第 ${i} 段不是横平竖直正交段: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`)
    }
  }

  // 3. 强电总立管与给水总立管严格垂直对齐，且绝不穿出到 3F 室外露台 (z >= 8.26)
  const powerRiser = routes.find(r => r.id === 'mep_power_riser')
  assert.ok(powerRiser, '应包含四层强电主干立管')
  for (const p of powerRiser.points) {
    assert.equal(p[0], powerRiser.points[0][0])
    assert.equal(p[2], powerRiser.points[0][2])
    assert.ok(p[2] < 8.26, `强电立管 Z=${p[2]} 必须落在四层共享室内核心区 (<8.26m)，不能穿到三层露台`)
  }
  const waterRiser = routes.find(r => r.id === 'mep_water_riser')
  assert.ok(waterRiser, '应包含厨卫给水主立管')
  for (const p of waterRiser.points) {
    assert.equal(p[0], waterRiser.points[0][0])
    assert.equal(p[2], waterRiser.points[0][2])
    assert.ok(p[2] >= 2.5 && p[2] <= 4.58, `给水立管 Z=${p[2]} 必须垂直对齐西侧三层叠合卫浴井道`)
  }
})

test('generateArchitecturalMep 在用户大幅缩窄或切缺 3F 墙体后仍确保全部管线顶点落在合法房间内', () => {
  const shrunk = structuredClone(sampleVilla)
  // 模拟用户把 3F 书房西墙内缩 2m、南墙北移至 z=6.6，使旧竖井坐标 (0.16, 7.75) 完全悬空/落入低矮露台
  const s3 = shrunk.rooms.find(r => r.id === 'f3_study')
  s3.x = 2.0
  s3.width = 3.6
  s3.z = 4.6
  s3.depth = 2.0
  const routes = generateArchitecturalMep(shrunk)
  assert.ok(routes.length >= 6)
  validateProject({ ...shrunk, routes })
})
