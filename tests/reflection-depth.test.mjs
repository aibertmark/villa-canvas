import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import {reflectionPass} from '../src/lighting.js'

test('the reflection pass can separate 3 cm cladding from the wall behind it at facade distance',()=>{
  const camera=new T.PerspectiveCamera(70,1,.035,500)
  const pass=reflectionPass({renderer:{},scene:new T.Scene(),camera,selects:[],width:64,height:64})
  const bits={[T.UnsignedShortType]:16,[T.UnsignedIntType]:24,[T.FloatType]:24}[pass.beautyRenderTarget.depthTexture.type]
  const distance=20,step=distance**2/(camera.near*2**bits)
  assert.ok(step<.003,'depth step '+step+' m')
  // The pass reads this same texture when it traces reflections.
  assert.equal(pass.ssrMaterial.uniforms.tDepth.value,pass.beautyRenderTarget.depthTexture)
  pass.dispose()
})
