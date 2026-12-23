import test from 'node:test'
import assert from 'node:assert/strict'
import {navigation,doorSegment} from '../src/walk.js'
import {doorSweep} from '../src/design.js'
test('外开终点铰链的通行与平面扫掠一致，平台全长保持标高',()=>{
  const o={kind:'door',offset:.5,width:1,swing:'out-right'}
  const w={a:[2,0],dir:[-1,0],inward:[0,-1]}
  const path=doorSweep(w,o)
  const [a,b]=doorSegment({w,o},1)
  assert.deepEqual(a,path[0])
  assert.ok(Math.hypot(b[0]-path.at(-1)[0],b[1]-path.at(-1)[1])<1e-9)
  assert.deepEqual(path[0],[.5,0])
  assert.equal(path.at(-1)[1],1)
  const r={id:'porch',level:1,x:0,z:0,width:4,depth:4,height:3,elevation:-.3}
  const nav=navigation({rooms:[r],items:[{room:r.id,name:'入户平台',position:[1,0,1],size:[2,.3,2]}]})
  for(const z of [.1,1,1.95])assert.equal(nav.floor([1,z],1),0)
  assert.equal(nav.floor([1,2.1],1),-.3)
})
