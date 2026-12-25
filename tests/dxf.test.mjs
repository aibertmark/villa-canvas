import assert from 'node:assert/strict'
import test from 'node:test'
import { addDxfRooms } from '../src/dxf.js'
import { parseDxf } from '../src/dxf-rooms.js'

const sampleDxfMm = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'WALLS', '70', '1',
  '10', '0', '20', '0',
  '10', '5000', '20', '0',
  '10', '5000', '20', '4000',
  '10', '0', '20', '4000',
  '0', 'LWPOLYLINE', '8', 'WALLS', '70', '1',
  '10', '5000', '20', '0',
  '10', '8200', '20', '0',
  '10', '8200', '20', '3000',
  '10', '5000', '20', '3000',
  '0', 'LINE', '8', 'DETAIL', '10', '0', '20', '0', '11', '8200', '21', '4000',
  '0', 'ENDSEC', '0', 'EOF'
].join('\n')

test('parseDxf 自动识别毫米单位并提取封闭多边形房间（Y 向上转为 Z 向下）', () => {
  const result = parseDxf(sampleDxfMm)
  assert.equal(result.unitGuess, 'mm')
  assert.equal(result.unitScale, 0.001)
  assert.equal(result.lineCount, 1)
  assert.equal(result.rooms.length, 2)
  assert.equal(result.rooms[0].area, 20)
  assert.equal(result.rooms[1].area, 9.6)
  assert.deepEqual(result.bounds, { width: 8.2, depth: 4 })
  // 校验 Y 轴翻转：原 (5000, 0) 应映射到 Z = 4
  assert.deepEqual(result.rooms[0].contour.toSorted(), [[0, 4], [5, 4], [5, 0], [0, 0]].toSorted())
})

test('parseDxf 忽略空文件、过小图形和未闭合线段', () => {
  const tiny = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '0', '70', '1',
    '10', '0', '20', '0', '10', '0.1', '20', '0', '10', '0.1', '20', '0.1', '10', '0', '20', '0.1',
    '0', 'ENDSEC', '0', 'EOF'
  ].join('\n')
  assert.equal(parseDxf(tiny).rooms.length, 0)
  assert.equal(parseDxf('').rooms.length, 0)
})

test('图里的文字成为房间名并猜出用途，导入时跳过已占的位置', () => {
  const text = (type, x, y, value) => ['0', type, '8', 'TEXT', '10', String(x), '20', String(y), '40', '200', '1', value]
  const { rooms } = parseDxf(sampleDxfMm.split('\n').toSpliced(-4, 0, ...text('TEXT', 2500, 2000, '客餐厅'), ...text('MTEXT', 6500, 1500, '{\\fSimSun|b0;主卫}\\P5.2㎡')).join('\n'))
  assert.deepEqual(rooms.map(r => [r.name, r.kind]), [['客餐厅', 'lounge'], ['主卫', 'bath']])
  const project = { materials: [{ id: 'f', surface: 'floor' }, { id: 'w', surface: 'wall' }, { id: 'd', surface: 'wood' }], rooms: [], items: [{ id: 'old' }], routes: [] }
  assert.equal(addDxfRooms(project, rooms).length, 2); assert.equal(addDxfRooms(project, rooms).length, 0); assert.equal(project.items.length, 1)
  assert.equal(addDxfRooms(project, rooms, { replace: true }).length, 2); assert.deepEqual(project.items, []); assert.equal(project.rooms[1].finishes.floor, 'f')
})
