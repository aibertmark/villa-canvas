import assert from 'node:assert/strict'
import test from 'node:test'
import { flushShift, moveToGap, neighborGaps, polygonGap, roomAt, snapPoint, wallGaps, wallTargets } from '../src/plan-tools.js'
import { validateProject } from '../src/validate.js'

// 虚构的 6 × 4 m 房间，北墙 2 m 处有一扇 0.9 m 的门，另有一道东西向隔墙。
const room = { id: 'den', name: '书房', kind: 'lounge', contour: [[0, 0], [6, 0], [6, 4], [0, 4]], height: 2.8, level: 1,
  finishes: { floor: 'f', wall: 'w', wood: 'o' }, openings: [{ id: 'd1', kind: 'door', wall: 0, offset: 2, width: .9, height: 2.1 }] }
const project = { version: 2, rooms: [room], walls: [{ id: 'p1', name: '隔墙', a: [4, 1], b: [4, 3], thickness: .1, level: 1 }] }
const desk = extra => ({ id: 'desk', name: '书桌', room: 'den', position: [1, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1], size: [1.2, .75, .6], ...extra })

test('测距吸附墙角、门边、隔墙面，Shift 锁定轴线并吸到墙', () => {
  const t = wallTargets(project, 1)
  assert.deepEqual(snapPoint(.05, .06, t), { point: [0, 0], kind: 'corner' })
  assert.deepEqual(snapPoint(2.03, .05, t), { point: [2, 0], kind: 'door' })
  // 隔墙厚 0.1 m，两侧墙面在 x=3.95 与 x=4.05。
  assert.deepEqual(snapPoint(3.9, 2, t).point, [3.95, 2])
  assert.deepEqual(snapPoint(2.5, 2.5, t), { point: [2.5, 2.5], kind: 'free' })
  const locked = snapPoint(5.93, 2.2, { ...t, from: [1, 2], lock: true })
  assert.deepEqual(locked, { point: [6, 2], kind: 'wall' })
  assert.equal(snapPoint(1.1, 3.4, { ...t, from: [1, 2], lock: true }).point[0], 1)
})

test('家具四边离墙距离、贴墙吸附与按距离移动', () => {
  const { segments } = wallTargets(project, 1)
  const gaps = Object.fromEntries(wallGaps(room, desk(), segments).map(g => [g.side, g.dist]))
  // 书桌中心 (1, 2)，宽 1.2 深 0.6：左边离西墙 0.4，背面离北墙 1.7，右边到隔墙面 2.35。
  assert.deepEqual(gaps, { back: 1.7, right: 2.35, front: 1.7, left: .4 })
  const near = desk({ position: [.64, 0, 2] })
  assert.deepEqual(flushShift(room, near, segments), [-.04, 0])
  assert.deepEqual(flushShift(room, desk(), segments), [0, 0])
  assert.deepEqual(moveToGap(room, desk(), segments, 'left', .1), [.7, 2])
  // 绕 Y 轴转 90° 后，左侧朝南：离南墙 4 − 2 − 0.6 = 1.4。
  const turned = Object.fromEntries(wallGaps(room, desk({ rotation: [0, Math.PI / 2, 0] }), segments).map(g => [g.side, g.dist]))
  assert.equal(turned.left, 1.4)
})

test('家具净距：分开、紧贴与重叠', () => {
  const sofa = { id: 'sofa', name: '沙发', room: 'den', position: [1, 0, 3.2], rotation: [0, 0, 0], size: [1.2, .8, .6] }
  assert.equal(polygonGap([[0, 0], [1, 0], [1, 1], [0, 1]], [[1.5, 0], [2, 0], [2, 1], [1.5, 1]]).gap, .5)
  assert.deepEqual(neighborGaps(room, desk(), [sofa]).map(g => [g.id, g.gap]), [['sofa', .6]])
  assert.equal(neighborGaps(room, desk(), [{ ...sofa, position: [1.2, 0, 2.2] }])[0].gap, 0)
  assert.equal(neighborGaps(room, desk(), [{ ...sofa, position: [5, 0, 3.5] }], 1).length, 0)
  // 挂在 2.2 m 高处的风口不算书桌的邻近家具。
  assert.equal(neighborGaps(room, desk(), [{ ...sofa, position: [1.2, 2.2, 2.2] }]).length, 0)
})

test('落点所在房间与平面标注的校验', () => {
  assert.equal(roomAt(project, 3, 2, 1)?.id, 'den')
  assert.equal(roomAt(project, 7, 2, 1), undefined)
  assert.equal(roomAt(project, 3, 2, 2), undefined)
  const base = { version: 2, rooms: [room], title: '测试', materials: [
    { id: 'f', name: '地', surface: 'floor', color: '#cccccc' }, { id: 'w', name: '墙', surface: 'wall', color: '#eeeeee' }, { id: 'o', name: '木', surface: 'wood', color: '#996633' }], routes: [] }
  validateProject({ ...base, measurements: [{ id: 'm1', a: [0, 0], b: [6, 0], level: 1, label: '北墙' }] })
  assert.throws(() => validateProject({ ...base, measurements: [{ id: 'm1', a: [1, 1], b: [1, 1] }] }), /重合/)
  assert.throws(() => validateProject({ ...base, measurements: [{ id: 'm1', a: [0, 0], b: [1, 0] }, { id: 'm1', a: [0, 0], b: [2, 0] }] }), /重复/)
  assert.throws(() => validateProject({ ...base, measurements: [{ id: 'm1', a: [0, 0], b: [1, 0], level: 0 }] }), /不含 0/)
})
