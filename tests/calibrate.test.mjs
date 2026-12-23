import test from 'node:test'
import assert from 'node:assert/strict'
import { exampleProject } from './support.mjs'
import { calibrateProjectDimensions, inspectProjectDimensions } from '../src/calibrate.js'
import { validateProject } from '../src/validate.js'


function makeTwoStoryVilla() {
  const base = exampleProject()
  return {
    version: 2,
    title: '两层轴线联动测试别墅',
    rooms: [
      {
        id: 'f1_hall', name: '1F 大厅', kind: 'open_hall', level: 1, elevation: 0,
        x: 0, z: 0, width: 6.0, depth: 8.0, height: 3.1,
        finishes: { floor: 'teak', wall: 'ivory', wood: 'walnut' },
        openings: [{ id: 'd1', kind: 'door', wall: 0, offset: 1.5, width: 1.0, height: 2.2, swing: 'in' }]
      },
      {
        id: 'f2_master', name: '2F 主卧', kind: 'sleep', level: 2, elevation: 3.25,
        x: 0, z: 0, width: 3.8, depth: 5.0, height: 2.9,
        finishes: { floor: 'teak', wall: 'ivory', wood: 'walnut' },
        openings: [{ id: 'w1', kind: 'window', wall: 0, offset: 1.0, width: 1.6, height: 1.5, sill: 0.9 }]
      },
      {
        id: 'f2_bath', name: '2F 主卫', kind: 'bath', level: 2, elevation: 3.25,
        x: 3.8, z: 0, width: 2.2, depth: 5.0, height: 2.9,
        finishes: { floor: 'terrazzo', wall: 'sky', wood: 'maple' }
      },
      {
        id: 'f2_study', name: '2F 书房', kind: 'work', level: 2, elevation: 3.25,
        x: 0, z: 5.0, width: 6.0, depth: 3.0, height: 2.9,
        finishes: { floor: 'ash', wall: 'moss', wood: 'maple' }
      }
    ],
    materials: base.materials,
    routes: [
      {
        id: 'r_water', name: '给水主干', kind: 'water', room: 'f2_bath',
        detail: '跨层立管', points: [[4.5, 0.2, 1.0], [4.5, 3.6, 1.0], [4.8, 3.6, 1.0]]
      }
    ],
    items: [
      { id: 'bed_1', name: '双人床', room: 'f2_master', position: [1.9, 0, 2.2], size: [2.0, 1.0, 2.1] }
    ],
    cameras: [
      { id: 'cam_1', name: '主视角', position: [3.0, 1.6, 7.0], target: [3.0, 1.2, 2.0], fov: 50 }
    ]
  }
}

test('局部单房间实测宽度调整时，自动联动平移相邻房间并拉伸跨层整体，永不产生重叠或裂缝', () => {
  const villa = makeTwoStoryVilla()
  const info = inspectProjectDimensions(villa)
  assert.equal(info.overall.width, 6)
  assert.equal(info.overall.depth, 8)

  // 将 2F 主卧实测宽度从 3.80m 改为 4.10m (+0.30m)，并把 1F 层高从 3.10m 改为 3.30m
  const res = calibrateProjectDimensions(villa, {
    rooms: { f2_master: { width: 4.10 } },
    floors: { 1: { height: 3.30 } },
    syncGlobalAxes: true,
    recomputeMep: true
  })
  assert.equal(res.ok, true, res.validationError || res.conflicts.join('; '))
  assert.equal(res.conflicts.length, 0)
  assert.equal(res.validationError, null)
  assert.equal(validateProject(res.project), res.project)

  const byId = Object.fromEntries(res.project.rooms.map(r => [r.id, r]))
  // 2F 主卧变为 4.10m；相邻 2F 主卫自动右移至 x=4.10m 保持宽 2.20m；整体总宽与 1F 大厅联动变为 6.30m
  assert.ok(Math.abs(byId.f2_master.width - 4.1) < 0.01)
  assert.ok(Math.abs(byId.f2_bath.x - 4.1) < 0.01)
  assert.ok(Math.abs(byId.f2_bath.width - 2.2) < 0.01)
  assert.ok(Math.abs(byId.f1_hall.width - 6.3) < 0.01)
  assert.ok(Math.abs(byId.f2_study.width - 6.3) < 0.01)

  // 1F 层高涨 0.20m 后，2F 所有房间标高自动抬高 0.20m（从 3.25m -> 3.45m），楼板厚度保持 0.15m
  assert.equal(byId.f1_hall.height, 3.3)
  assert.ok(Math.abs(byId.f2_master.elevation - 3.45) < 0.01)
  assert.ok(Math.abs(byId.f2_bath.elevation - 3.45) < 0.01)
  assert.ok(res.project.routes.length >= 3)
})

test('当局部实测之和与整体总宽矛盾时，严格模式精确拦截并提示，以局部为准模式自动放开总宽', () => {
  const villa = makeTwoStoryVilla()
  // 主卧 4.20 + 主卫 2.40 = 6.60m，但整体总宽写 6.00m -> 冲突 0.60m
  const strictRes = calibrateProjectDimensions(villa, {
    overall: { width: 6.0 },
    rooms: { f2_master: { width: 4.2 }, f2_bath: { width: 2.4 } },
    conflictPolicy: 'strict'
  })
  assert.equal(strictRes.ok, false)
  assert.ok(strictRes.conflicts.length > 0, '应检测到局部之和与整体总宽冲突')

  const localRes = calibrateProjectDimensions(villa, {
    overall: { width: 6.0 },
    rooms: { f2_master: { width: 4.2 }, f2_bath: { width: 2.4 } },
    conflictPolicy: 'prefer-local'
  })
  assert.equal(localRes.ok, true)
  assert.ok(Math.abs(localRes.after.overall.width - 6.6) < 0.02)
  assert.equal(validateProject(localRes.project), localRes.project)
})
