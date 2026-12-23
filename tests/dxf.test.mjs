import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDxf } from '../src/dxf.js'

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
  assert.deepEqual(result.rooms[0].contour, [[0, 4], [5, 4], [5, 0], [0, 0]])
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
