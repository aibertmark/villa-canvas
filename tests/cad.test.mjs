import test from 'node:test'
import assert from 'node:assert/strict'
import { exampleProject } from './support.mjs'
import { collectCadSchedules, generateBoqCsv, generateCadDxf, generateCadSvg } from '../src/cad.js'
import { parseDxf } from '../src/dxf-rooms.js'


test('generateCadDxf 导出合法 AutoCAD 2007 毫米级施工图，包含建筑墙体、轴网、尺寸、家具与水电全专业图层', () => {
  const proj = exampleProject()
  const dxf = generateCadDxf(proj, { sheet: 'all', paperScale: 50 })
  assert.ok(dxf.includes('AC1021'), '应声明 2007 标准版本 AC1021')
  assert.ok(dxf.includes('$INSUNITS\r\n70\r\n4'), '应设置为毫米单位 ($INSUNITS=4)')
  for (const layer of ['A-WALL', 'A-GRID', 'A-DIMS', 'A-FURN', 'A-CEIL', 'A-CEIL-COVE', 'A-ELEV', 'E-SW-LINK', 'M-WATER', 'E-POWER', 'E-LIGHT', 'E-NET', 'A-TITLE']) {
    assert.ok(dxf.includes(`\r\n${layer}\r\n`), `DXF 应包含标准图层 ${layer}`)
  }
  assert.ok(dxf.includes('\r\nLINE\r\n'))
  assert.ok(dxf.includes('\r\nCIRCLE\r\n'))
  assert.ok(dxf.includes('\r\nTEXT\r\n'))
  assert.ok(dxf.trim().endsWith('EOF'))

  // 验证导出的 DXF 可被解析器无错解析并识别为毫米单位
  const parsed = parseDxf(dxf)
  assert.equal(parsed.unitGuess, 'mm')
  assert.ok(parsed.lineCount > 20)
})

test('generateCadSvg 与 collectCadSchedules 生成完整矢量施工蓝图、统计明细与水电回路表', () => {
  const proj = exampleProject()
  const sched = collectCadSchedules(proj)
  assert.equal(sched.rooms.length, 5)
  assert.ok(sched.totalArea > 50)
  assert.equal(sched.mep.length, 4)

  const svgLight = generateCadSvg(proj, { sheet: 'mep', theme: 'light' })
  assert.ok(svgLight.startsWith('<svg '))
  assert.ok(svgLight.includes('给排水与强弱电图例'))
  assert.ok(svgLight.includes('</svg>'))

  const svgBlue = generateCadSvg(proj, { sheet: 'all', theme: 'blueprint' })
  assert.ok(svgBlue.includes('#0d2847'))
  assert.ok(svgBlue.includes('配电箱水电施工明细总表'))

  // 验证天花吊顶图、开关灯控虚线图与室内立面展开图均正常出图
  for (const sheet of ['ceiling', 'switch', 'elevation']) {
    const s = generateCadSvg(proj, { sheet })
    assert.ok(s.startsWith('<svg ') && s.includes('</svg>'), `图纸 ${sheet} 应生成合法 SVG`)
    const d = generateCadDxf(proj, { sheet })
    assert.ok(d.includes('AC1021') && d.trim().endsWith('EOF'), `图纸 ${sheet} 应生成合法 DXF`)
  }
  assert.ok(sched.breakerSchedule.rows.length >= 4)

  // 验证 DXF 中文已采用 AutoCAD 通用 \U+XXXX 转义防乱码，且 BOQ CSV 含 BOM 与主材/水电汇总
  const dxfAll = generateCadDxf(proj, { sheet: 'arch' })
  assert.ok(dxfAll.includes('\\U+'), 'DXF 中文标注应使用 AutoCAD \\U+XXXX 转义')
  const boq = generateBoqCsv(proj)
  assert.ok(boq.startsWith('\uFEFF'), 'BOQ CSV 应带 UTF-8 BOM 以防 Excel 乱码')
  assert.ok(boq.includes('地面净面积') && boq.includes('配电箱总计'))

  // P2: 验证拆改图（红拆/黄砌）、指定单房间四面立面图与排水地漏图层
  const modified = structuredClone(proj)
  modified.rooms[0].width = 4.2
  modified.rooms[1].x = 4.2
  modified.rooms[1].width = 4.0
  const demoSvg = generateCadSvg(modified, { sheet: 'demolition', baseline: proj })
  assert.ok(demoSvg.includes('拆除墙体') && demoSvg.includes('新砌隔墙'))
  assert.ok(demoSvg.includes('#d63031') && demoSvg.includes('#d97706'))
  const elev4 = generateCadSvg(proj, { sheet: 'elevation', elevationRoomId: proj.rooms[0].id })
  assert.ok(elev4.includes('立面 A-A') && elev4.includes('立面 D-D'), '指定单房间应输出完整 A-D 四面立面')
  const bathProj = structuredClone(proj)
  bathProj.rooms[0].kind = 'bath'
  const drainSvg = generateCadSvg(bathProj, { sheet: 'mep' })
  assert.match(drainSvg, /排水点位待现场核实/)
  assert.doesNotMatch(drainSvg, /DN110污立管|坑距305|DL地漏/)

  // P3: 验证立面图真实投影 project.items、拆改图门窗新开/封堵、BOQ 单面背景墙 + 软装表 + 辅材开料
  const richProj = structuredClone(proj)
  richProj.version = 2
  richProj.rooms[0].wallFinishes = { '0': 'walnut' }
  richProj.items = [{ id: 'it_ward_1', name: '高定胡桃木衣柜', room: richProj.rooms[0].id, position: [2.0, 0, 0.35], size: [2.0, 2.35, 0.58] }]
  const elevWithFurn = generateCadSvg(richProj, { sheet: 'elevation', elevationRoomId: richProj.rooms[0].id })
  assert.ok(elevWithFurn.includes('高定胡桃木衣柜'), '立面图应投影贴墙独立家具')
  const richBoq = generateBoqCsv(richProj)
  assert.ok(richBoq.includes('单面特色背景墙') && richBoq.includes('未计量') && richBoq.includes('软装家具与 3D 模型采购清单'))
})

test('跨层标高重叠时本层分支不串层，贯穿竖管仍显示',()=>{
  const p=exampleProject()
  const base={...p.rooms[0],x:0,z:0,elevation:0,height:3,level:1}
  p.rooms=[base,{...base,id:'upper',level:2,elevation:3.2}]
  p.routes=['local','riser'].map((id,i)=>({room:'upper',id,name:id,kind:'water',
    points:[[1,3.2,1],[1,i?1:4,1]]}))
  assert.deepEqual(collectCadSchedules(p,{level:1}).mep.map(r=>r.id),['riser'])
  assert.deepEqual(collectCadSchedules(p,{level:2}).mep.map(r=>r.id),['local','riser'])
})
