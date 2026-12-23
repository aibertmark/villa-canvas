import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectDesign } from '../src/design.js'
import { cabinetAssetKey } from '../src/visual.js'

test('定制 GLB 跟随柜体移动，加工参数或尺寸改变后失效', () => {
  const item={size:[.6,.8,.5],cabinet:{type:'left',travel:300,board:18,back:9,plinth:90,shelves:1,gap:2}}
  const key=cabinetAssetKey(item)
  assert.equal(cabinetAssetKey({...item,position:[1,0,2],scale:[1,1,1]}),key)
  assert.notEqual(cabinetAssetKey({...item,scale:[2,1,1]}),key)
  assert.notEqual(cabinetAssetKey({...item,cabinet:{...item.cabinet,type:'right'}}),key)
  assert.notEqual(cabinetAssetKey({...item,cabinet:{...item.cabinet,shelves:2}}),key)
})
import { furniturePresets } from '../src/furnish.js'
import { isFlat, itemModel, modelMaterials } from '../src/models.js'

test('每种预设家具都有专用模型，尺寸有效且不明显超出占地', () => {
  for (const preset of furniturePresets.filter(p => p.key !== 'plant')) {
    const parts = itemModel(preset), [w, , d] = preset.size
    assert.ok(parts?.length, preset.name)
    for (const { shape, material, size, center } of parts) {
      assert.ok(['box', 'cylinder', 'sphere'].includes(shape))
      assert.ok(material === 'wood' || modelMaterials[material], material)
      assert.ok([...size, ...center].every(Number.isFinite) && size.every(v => v > 0), preset.name)
      assert.ok(Math.abs(center[0]) + size[0] / 2 <= w / 2 + .05 && Math.abs(center[2]) + size[2] / 2 <= d / 2 + .06, preset.name + ' ' + material)
    }
  }
  assert.equal(itemModel({ name: '未知物件' }), null)
})

test('地毯可与家具重叠，但仍检查是否越界', () => {
  const room = { id: 'r', name: '房', kind: 'empty', x: 0, z: 0, width: 4, depth: 4, height: 2.8, finishes: {} }
  const item = (id, name, size, position) => ({ id, name, room: 'r', size, position })
  const rug = item('rug', '羊毛地毯', [3, .05, 2], [2, 0, 2])
  assert.equal(isFlat(rug), true)
  const run = items => inspectDesign({ rooms: [room], items, routes: [] }).map(i => i.text)
  assert.deepEqual(run([rug, item('sofa', '沙发', [2, .8, .9], [2, 0, 2])]), [])
  assert.deepEqual(run([{ ...rug, position: [.5, 0, 2] }]), ['羊毛地毯 超出房间边界'])
})
