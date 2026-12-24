import test from 'node:test'
import assert from 'node:assert/strict'
import { cities, clock, sunDirection, photoSun, sunMood, sunPosition, sunTimes } from '../src/sunlight.js'
import { validateProject } from '../src/validate.js'
import { readFile } from 'node:fs/promises'

const city = name => { const [, latitude, longitude] = cities.find(c => c[0] === name); return { latitude, longitude, timezone: 8 } }
const near = (value, wanted, slack) => assert.ok(Math.abs(value - wanted) <= slack, `${value} 与 ${wanted} 相差超过 ${slack}`)
const at = text => { const [h, m] = text.split(':').map(Number); return h * 60 + m }

test('日出日落与公开历表相差不超过三分钟', () => {
  for (const [name, date, rise, set] of [['北京', '2026-06-21', '04:46', '19:46'], ['北京', '2026-12-22', '07:33', '16:53'], ['上海', '2026-06-21', '04:51', '19:01'], ['广州', '2026-12-22', '07:04', '17:46']]) {
    const { sunrise, sunset } = sunTimes(city(name), date)
    near(sunrise, at(rise), 3)
    near(sunset, at(set), 3)
  }
})

test('正午高度角等于 90° 减纬度加赤纬，方位在正南', () => {
  for (const [date, declination] of [['2026-06-21', 23.44], ['2026-12-22', -23.44], ['2026-03-20', 0]]) {
    const site = city('北京'), p = sunPosition(site, date, sunTimes(site, date).noon)
    near(p.altitude, 90 - site.latitude + declination, 0.4)
    near(p.azimuth, 180, 0.6)
  }
})

test('上午太阳在东、下午在西，南半球正午在北', () => {
  const site = city('上海')
  assert.ok(sunPosition(site, '2026-03-20', 480).azimuth < 120)
  assert.ok(sunPosition(site, '2026-03-20', 1000).azimuth > 240)
  const south = { latitude: -33.87, longitude: 151.21, timezone: 10 }
  const { azimuth } = sunPosition(south, '2026-06-21', 720)
  assert.ok(azimuth < 10 || azimuth > 350)
})

test('方向向量按平面上北右东，并随房屋朝向旋转', () => {
  const same = (v, x, y, z) => { near(v.x, x, 1e-9); near(v.y, y, 1e-9); near(v.z, z, 1e-9) }
  same(sunDirection({ altitude: 0, azimuth: 90 }), 1, 0, 0)
  same(sunDirection({ altitude: 0, azimuth: 180 }), 0, 0, 1)
  same(sunDirection({ altitude: 90, azimuth: 0 }), 0, 1, 0)
  // 平面上方朝正东时，东边的太阳在平面上方。
  same(sunDirection({ altitude: 0, azimuth: 90 }, 90), 0, 0, -1)
})

test('氛围随高度角连续变化，夜里没有直射光', () => {
  assert.equal(sunMood(-5).direct, 0)
  assert.equal(sunMood(40).direct, 1)
  let last = -1
  for (let a = -20; a <= 60; a++) { const { day } = sunMood(a); assert.ok(day >= last); last = day }
  assert.match(sunMood(3).backdrop, /^#[0-9a-f]{6}$/)
  assert.equal(clock(1439.6), '00:00')
})

test('高纬地区给出极昼与极夜', () => {
  const site = { latitude: 78, longitude: 15, timezone: 1 }
  assert.equal(sunTimes(site, '2026-06-21').polar, 'day')
  assert.equal(sunTimes(site, '2026-12-22').polar, 'night')
})

test('项目 site 校验范围与字段', async () => {
  const project = JSON.parse(await readFile(new URL('../example/project.json', import.meta.url)))
  const check = site => validateProject({ ...structuredClone(project), version: 2, site })
  check({ latitude: 31.23, longitude: 121.47, timezone: 8, place: '上海', bearing: 15 })
  assert.throws(() => check({ latitude: 91, longitude: 0, timezone: 0 }), /site\.latitude/)
  assert.throws(() => check({ latitude: 30, longitude: 120 }), /site\.timezone/)
  assert.throws(() => check({ latitude: 30, longitude: 120, timezone: 8, bearing: 360 }), /site\.bearing/)
})

test('照片级阳光：定稿高度保持原样，越低越暗越红，入夜只剩月光', () => {
  const home = photoSun(24)
  assert.deepEqual(home.beam, [1, .8, .58])
  assert.deepEqual(home.sky, [1, 1, 1])
  assert.ok(Math.abs(home.expose) < 1e-9 && home.dark === 0)
  let last = photoSun(-1)
  for (let a = 0; a <= 90; a += 1) {
    const now = photoSun(a)
    assert.ok(now.beam.every((v, i) => v >= last.beam[i] - 1e-9) && now.sky.every((v, i) => v >= last.sky[i] - 1e-9), String(a))
    assert.ok(now.beam[2] / now.beam[0] >= last.beam[2] / (last.beam[0] || 1) - .06)
    last = now
  }
  const night = photoSun(-30)
  assert.deepEqual([night.beam, night.dark], [[0, 0, 0], 1])
  assert.ok(night.sky[2] > night.sky[0])
})
