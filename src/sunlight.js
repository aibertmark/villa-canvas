// 太阳位置与日照氛围。只做计算，不碰 DOM 与 three.js，网页、测试与 MCP 共用。

const RAD = Math.PI / 180
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const mix = (a, b, t) => a + (b - a) * t
const ramp = (v, lo, hi) => { const t = clamp((v - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t) }

/** 常用城市：[名称, 纬度, 经度]，时区均为东八区。 */
export const cities = [
  ['北京', 39.90, 116.41], ['上海', 31.23, 121.47], ['广州', 23.13, 113.26], ['深圳', 22.54, 114.06],
  ['杭州', 30.27, 120.16], ['南京', 32.06, 118.80], ['苏州', 31.30, 120.59], ['宁波', 29.87, 121.55],
  ['合肥', 31.82, 117.23], ['福州', 26.07, 119.30], ['厦门', 24.48, 118.09], ['南昌', 28.68, 115.86],
  ['武汉', 30.59, 114.31], ['长沙', 28.23, 112.94], ['郑州', 34.75, 113.63], ['济南', 36.65, 117.12],
  ['青岛', 36.07, 120.38], ['天津', 39.34, 117.36], ['石家庄', 38.04, 114.51], ['太原', 37.87, 112.55],
  ['西安', 34.34, 108.94], ['成都', 30.57, 104.07], ['重庆', 29.56, 106.55], ['昆明', 25.04, 102.71],
  ['贵阳', 26.65, 106.63], ['南宁', 22.82, 108.37], ['海口', 20.04, 110.32], ['三亚', 18.25, 109.51],
  ['沈阳', 41.81, 123.43], ['大连', 38.91, 121.61], ['长春', 43.82, 125.32], ['哈尔滨', 45.80, 126.53],
  ['呼和浩特', 40.84, 111.75], ['兰州', 36.06, 103.83], ['银川', 38.49, 106.23], ['西宁', 36.62, 101.78],
  ['乌鲁木齐', 43.83, 87.62], ['拉萨', 29.65, 91.14]
]

/** 未设置地点时的示意位置。 */
export const defaultSite = { place: '上海', latitude: 31.23, longitude: 121.47, timezone: 8, bearing: 0 }

export const siteOf = project => ({ ...defaultSite, ...project?.site })

/** 太阳赤纬（度）与均时差（分钟），按 NOAA 近似公式。 */
function solar(date, minutes, timezone) {
  const [y, m, d] = date.split('-').map(Number)
  const t = ((Date.UTC(y, m - 1, d) / 864e5 + 2440587.5) + (minutes / 60 - timezone) / 24 - 2451545) / 36525
  const long = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360
  const anomaly = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
  const centre = Math.sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * anomaly) * (0.019993 - 0.000101 * t) + Math.sin(3 * anomaly) * 0.000289
  const node = (125.04 - 1934.136 * t) * RAD
  const apparent = (long + centre - 0.00569 - 0.00478 * Math.sin(node)) * RAD
  const tilt = (23.439291 - 0.0130042 * t + 0.00256 * Math.cos(node)) * RAD
  const k = Math.tan(tilt / 2) ** 2, l = long * RAD
  const equation = k * Math.sin(2 * l) - 2 * e * Math.sin(anomaly) + 4 * e * k * Math.sin(anomaly) * Math.cos(2 * l) -
    0.5 * k * k * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * anomaly)
  return { declination: Math.asin(Math.sin(tilt) * Math.sin(apparent)), equation: 4 * equation / RAD }
}

/** 太阳高度角与方位角（度）。方位角从真北起顺时针，minutes 为当地钟表时间的分钟数。 */
export function sunPosition({ latitude, longitude, timezone }, date, minutes) {
  const { declination, equation } = solar(date, minutes, timezone)
  const hour = ((minutes + equation + 4 * longitude - 60 * timezone) / 4 - 180) * RAD
  const lat = latitude * RAD
  const up = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hour)
  const east = -Math.cos(declination) * Math.sin(hour)
  const north = Math.cos(lat) * Math.sin(declination) - Math.sin(lat) * Math.cos(declination) * Math.cos(hour)
  return { altitude: Math.asin(clamp(up, -1, 1)) / RAD, azimuth: (Math.atan2(east, north) / RAD + 360) % 360 }
}

/** 日出、日落、正午的钟表分钟数。极昼时 polar 为 day，极夜为 night，此时没有日出日落。 */
export function sunTimes(site, date) {
  const noon = 720 - solar(date, 720, site.timezone).equation - 4 * site.longitude + 60 * site.timezone
  // 0.833° 为大气折射加太阳半径。
  const height = m => sunPosition(site, date, m).altitude + 0.833
  if (height(noon) < 0) return { noon, sunrise: null, sunset: null, polar: 'night' }
  if (height(noon - 720) > 0 && height(noon + 720) > 0) return { noon, sunrise: null, sunset: null, polar: 'day' }
  const cross = far => {
    let light = noon, dark = far
    for (let i = 0; i < 24; i++) { const mid = (light + dark) / 2; if (height(mid) > 0) light = mid; else dark = mid }
    return (light + dark) / 2
  }
  return { noon, sunrise: cross(noon - 720), sunset: cross(noon + 720), polar: null }
}

/** 指向太阳的单位向量。平面上方为 -Z，bearing 是平面上方的实际朝向（从真北起顺时针，度）。 */
export function sunDirection({ altitude, azimuth }, bearing = 0) {
  const turn = (azimuth - bearing) * RAD, flat = Math.cos(altitude * RAD)
  return { x: Math.sin(turn) * flat, y: Math.sin(altitude * RAD), z: -Math.cos(turn) * flat }
}

const tint = (a, b, t) => a.map((v, i) => mix(v, b[i], t))
const hex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')

/** 按太阳高度给出直射、天光与颜色。direct、day 为 0–1，仅作视觉示意，不是照度。 */
export function sunMood(altitude) {
  const day = ramp(altitude, -7, 14), low = 1 - ramp(altitude, 3, 28)
  const dusk = ramp(altitude, -9, -1) * (1 - ramp(altitude, 2, 16))
  return {
    direct: ramp(altitude, -0.8, 9), day, dark: 1 - ramp(altitude, -5, 6),
    sun: hex(tint([255, 247, 232], [255, 158, 88], low)),
    backdrop: hex(tint(tint([34, 42, 56], [222, 234, 243], day), [236, 178, 138], dusk * 0.7))
  }
}

const table = rows => v => {
  const i = clamp(rows.findIndex(r => r[0] >= v), 0, rows.length) || (v <= rows[0][0] ? 0 : rows.length)
  if (!i) return rows[0].slice(1)
  if (i === rows.length) return rows.at(-1).slice(1)
  const [a, b] = [rows[i - 1], rows[i]], t = (v - a[0]) / (b[0] - a[0])
  return a.slice(1).map((x, k) => mix(x, b[k + 1], t))
}
// 高度角 → 直射光红绿蓝。24° 是照片级定稿的傍晚阳光，其余按大气吸收推算：越低越暗越红，越高越亮越白。
const beamAt = table([[-1, 0, 0, 0], [1, .16, .07, .022], [5, .46, .25, .10], [10, .72, .47, .26], [16, .88, .66, .43], [24, 1, .80, .58], [35, 1.10, .96, .77], [50, 1.17, 1.07, .92], [70, 1.22, 1.14, 1.01]])
// 高度角 → 天光倍数。最低一档等于照片级夜景的月光。
const skyAt = table([[-12, .020, .027, .044], [-7, .040, .050, .078], [-3, .13, .14, .19], [0, .30, .29, .34], [5, .55, .53, .56], [12, .76, .75, .76], [24, 1, 1, 1], [45, 1.22, 1.25, 1.30], [70, 1.34, 1.38, 1.46]])

/** 照片级画面的阳光与天光倍数（相对定稿），以及眼睛适应明暗后的曝光补偿（档）。 */
export function photoSun(altitude) {
  const beam = beamAt(altitude), sky = skyAt(altitude), dark = 1 - ramp(altitude, -5, 6)
  const level = sky[1] * .55 + beam[1] / .8 * .45
  return { beam, sky, dark, expose: Math.min(2.2, -Math.log2(level) * .6) * (1 - dark) }
}

export const clock = minutes => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
}

const winds = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']
export const windName = azimuth => winds[Math.round(azimuth / 45) % 8]

/** 当年节气的常用日期。 */
export const seasons = year => [['春分', year + '-03-20'], ['夏至', year + '-06-21'], ['秋分', year + '-09-23'], ['冬至', year + '-12-22']]
