import assert from 'node:assert/strict'
import test from 'node:test'
import { auditFloorplanData } from '../src/vision.js'

test('auditFloorplanData 检测图标面积偏差、总尺寸不符、异常门宽与房间重叠并提示人工修改', () => {
  const result = auditFloorplanData({
    annotations: [
      { label: '一层总宽', rawText: '8000', valueMeters: 8.0, kind: 'overall', axis: 'width', level: 1 }
    ],
    rooms: [
      {
        id: 'living',
        name: '一层客厅',
        kind: 'lounge',
        level: 1,
        elevation: 0,
        height: 3.0,
        contour: [[0, 0], [5, 0], [5, 4], [0, 4]],
        statedArea: 30, // 实际 20 m²，偏差 33%
        confidence: 'estimated',
        openings: [
          { id: 'd1', kind: 'door', wall: 0, offset: 4.2, width: 4.8, height: 2.1 } // 异常门宽 + 超出墙长
        ]
      },
      {
        id: 'kitchen',
        name: '开放厨房',
        kind: 'dining',
        level: 1,
        elevation: 0,
        height: 3.0,
        contour: [[4.5, 0], [7, 0], [7, 4], [4.5, 4]] // 与客厅在 x=4.5..5 重叠，且总宽仅 7m != 8m
      }
    ]
  })

  assert.equal(result.rooms.length, 2)
  const codes = new Set(result.warnings.map(w => w.code))
  assert.ok(codes.has('area_mismatch'), '应检测图标面积与几何面积偏差')
  assert.ok(codes.has('abnormal_door_width'), '应检测异常门宽')
  assert.ok(codes.has('opening_overflow'), '应检测并修正超出墙长的开口')
  assert.ok(codes.has('room_overlap'), '应检测同层房间重叠')
  assert.ok(codes.has('overall_dimension_mismatch'), '应检测总尺寸标注与实际总跨度不符')
  assert.ok(codes.has('estimated_dimension'), '应提示估算尺寸需人工复核')
  assert.ok(result.summary.errorCount >= 1)
  assert.ok(result.summary.warningCount >= 4)
})

test('auditFloorplanData 对尺寸自洽的多层房间输出 0 错误 0 警告', () => {
  const result = auditFloorplanData({
    annotations: [
      { label: '一层总宽', valueMeters: 6.0, kind: 'overall', axis: 'width', level: 1 }
    ],
    rooms: [
      {
        id: 'r1', name: '一层大厅', kind: 'lounge', level: 1, elevation: 0, height: 3.0,
        contour: [[0, 0], [6, 0], [6, 5], [0, 5]], statedArea: 30, confidence: 'measured',
        openings: [{ id: 'w1', kind: 'window', wall: 0, offset: 1.5, width: 2.4, height: 1.5, sill: 0.85 }]
      },
      {
        id: 'r2', name: '二层主卧', kind: 'sleep', level: 2, elevation: 3.1, height: 2.9,
        contour: [[0, 0], [6, 0], [6, 5], [0, 5]], statedArea: 30, confidence: 'measured'
      }
    ]
  })
  assert.equal(result.summary.errorCount, 0)
  assert.equal(result.summary.warningCount, 0)
  assert.equal(result.summary.levelCount, 2)
})


test('auditFloorplanData 自动对齐横向平铺的多楼层并下沉误设标高的地下室', () => {
  const result = auditFloorplanData({
    rooms: [
      { id: 'b1', name: '地下室', kind: 'lounge', level: -1, elevation: 0, height: 3, contour: [[0, 0], [6, 0], [6, 8], [0, 8]] },
      { id: 'f1', name: '一层', kind: 'lounge', level: 1, elevation: 0, height: 3.2, contour: [[10, 0], [16, 0], [16, 8], [10, 8]] },
      { id: 'f2', name: '二层', kind: 'sleep', level: 2, elevation: 3.3, height: 3, contour: [[20, 0], [26, 0], [26, 8], [20, 8]] }
    ]
  })
  const b1 = result.rooms.find(r => r.id === 'b1')
  const f1 = result.rooms.find(r => r.id === 'f1')
  const f2 = result.rooms.find(r => r.id === 'f2')
  assert.equal(f1.contour[0][0], 0)
  assert.equal(f2.contour[0][0], 0)
  assert.ok(b1.elevation < -3.0, '地下室应自动下沉至一层下方')
  assert.equal(result.summary.errorCount, 0)
})
