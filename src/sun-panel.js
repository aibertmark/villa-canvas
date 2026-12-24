// 日照模拟的控制条：日期、时刻、播放、地点与房屋朝向。计算在 sunlight.js。
import { button, el, pressed, select } from './dom.js'
import { cities, clock, seasons, siteOf, sunDirection, sunMood, sunPosition, sunTimes, windName } from './sunlight.js'

const DAY_SECONDS = 30
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-') }

/** getSite 返回项目 site（可为空），setSite 写回，changed 在画面需要更新时调用。 */
export function sunPanel({ home, getSite, setSite, changed }) {
  let on = false, playing = 0, date = today(), minutes = 540, custom = false, cached = null, last = 0

  const node = el('section', '', 'sun-bar')
  node.ariaLabel = '日照模拟'
  node.hidden = true
  const play = button('▶ 播放', () => playing ? stop() : start(), 'sun-play')
  const slider = Object.assign(el('input'), { type: 'range', step: 1, ariaLabel: '时刻' })
  const time = el('output', '', 'sun-time')
  const dial = el('div', '', 'sun-dial')
  dial.innerHTML = '<svg viewBox="-50 -50 100 100" role="img" aria-label="太阳相对房屋的方向"><circle r="38"/><rect x="-9" y="-13" width="18" height="26" rx="2"/><path/><g><text y="-40">北</text></g><line/><circle class="sun-dot" r="6"/></svg>'
  const [path, compass, beam, dot] = ['path', 'g', 'line', '.sun-dot'].map(s => dial.querySelector(s))
  const day = Object.assign(el('input'), { type: 'date', ariaLabel: '日期', min: '1950-01-01', max: '2099-12-31' })
  const picks = el('span', '', 'sun-picks')
  const info = el('small', '', 'sun-info')
  const place = select([['', '选择城市'], ...cities.map(([name]) => [name, name]), ['*', '自定义坐标']], '', pickPlace, '房屋所在城市')
  const number = (label, min, max, step, apply) => {
    const input = Object.assign(el('input'), { type: 'number', min, max, step, ariaLabel: label })
    input.onchange = () => {
      const v = Number(input.value)
      if (input.value !== '' && v >= min && v <= max) apply(v)
      else refresh()
    }
    const row = el('label', label)
    row.append(input)
    return { row, input }
  }
  const store = patch => { setSite({ ...siteOf({ site: getSite() }), ...patch }); refresh(); changed() }
  const lat = number('纬度', -66, 66, 0.01, latitude => store({ place: '自定义', latitude }))
  const long = number('经度', -180, 180, 0.01, longitude => store({ place: '自定义', longitude }))
  const zone = number('时区', -12, 14, 0.5, timezone => store({ place: '自定义', timezone }))
  const turn = number('上方朝向', 0, 359, 1, bearing => store({ bearing }))
  turn.row.title = '平面图上方的实际朝向，从正北起顺时针：0 正北，90 正东，180 正南，270 正西'
  turn.row.append('°')

  const close = button('×', () => toggle(false), 'sun-close')
  close.ariaLabel = '关闭日照模拟'
  const rows = [el('div', '', 'sun-row'), el('div', '', 'sun-row'), el('div', '', 'sun-row')]
  rows[0].append(play, slider, time, close)
  rows[1].append(day, picks, place, turn.row)
  rows[2].append(lat.row, long.row, zone.row)
  const body = el('div', '', 'sun-body')
  body.append(...rows, info)
  node.append(dial, body)
  home.append(node)

  function pickPlace(name) {
    custom = name === '*'
    if (custom) return store({ place: '自定义' })
    const city = cities.find(c => c[0] === name)
    if (city) store({ place: name, latitude: city[1], longitude: city[2], timezone: 8 })
    else refresh()
  }
  function span() {
    const { sunrise, sunset } = sunTimes(siteOf({ site: getSite() }), date)
    return sunrise === null ? [0, 1439] : [Math.max(0, Math.floor(sunrise) - 40), Math.min(1439, Math.ceil(sunset) + 40)]
  }
  const move = m => { minutes = m; draw(); changed() }
  function start() {
    const [from, to] = span()
    if (minutes >= to - 1) minutes = from
    playing = requestAnimationFrame(tick)
    last = 0
    draw()
  }
  function stop() {
    cancelAnimationFrame(playing)
    playing = 0
    draw()
  }
  function tick(now) {
    const [from, to] = span()
    const step = last ? Math.min(100, now - last) / 1000 * (to - from) / DAY_SECONDS : 0
    last = now
    playing = minutes + step < to ? requestAnimationFrame(tick) : 0
    move(Math.min(to, minutes + step))
  }
  slider.oninput = () => { if (playing) stop(); move(Number(slider.value)) }
  day.onchange = () => { if (day.value) { date = day.value; refresh(); changed() } else day.value = date }

  /** 日期或地点变化后更新整条控制条。 */
  function refresh() {
    const site = siteOf({ site: getSite() })
    const [from, to] = span()
    slider.min = from
    slider.max = to
    minutes = Math.min(to, Math.max(from, minutes))
    day.value = date
    const year = Number(date.slice(0, 4))
    picks.replaceChildren(...[['今天', today()], ...seasons(year)].map(([label, value]) => {
      const b = button(label, () => { date = value; refresh(); changed() })
      pressed(b, value === date)
      return b
    }))
    const known = cities.some(c => c[0] === site.place)
    place.value = !getSite() ? '' : known && !custom ? site.place : '*'
    rows[2].hidden = place.value !== '*'
    for (const [field, key] of [[lat, 'latitude'], [long, 'longitude'], [zone, 'timezone'], [turn, 'bearing']]) field.input.value = site[key]
    compass.setAttribute('transform', `rotate(${-site.bearing})`)
    const points = []
    for (let m = 0; m < 1440; m += 10) {
      const p = sunPosition(site, date, m)
      if (p.altitude >= 0) points.push(spot(p, site.bearing))
    }
    path.setAttribute('d', points.length ? 'M' + points.map(p => p.map(v => v.toFixed(1)).join(' ')).join('L') : '')
    draw()
  }
  // 圆心为天顶，圆周为地平线。
  function spot(position, bearing) {
    const { x, z } = sunDirection({ altitude: 0, azimuth: position.azimuth }, bearing), r = 38 * (1 - Math.max(0, position.altitude) / 90)
    return [x * r, z * r]
  }
  function draw() {
    const site = siteOf({ site: getSite() })
    const position = sunPosition(site, date, minutes)
    cached = { ...position, ...sunMood(position.altitude), direction: sunDirection(position, site.bearing) }
    slider.value = minutes
    time.textContent = clock(minutes)
    play.textContent = playing ? '❚❚ 暂停' : '▶ 播放'
    const [x, y] = spot(position, site.bearing), up = position.altitude > -0.833
    for (const [key, value] of [['cx', x], ['cy', y]]) dot.setAttribute(key, value)
    for (const [key, value] of [['x1', x], ['y1', y], ['x2', 0], ['y2', 0]]) beam.setAttribute(key, value)
    dial.classList.toggle('down', !up)
    const { sunrise, sunset, polar } = sunTimes(site, date)
    info.textContent = [
      polar ? (polar === 'day' ? '当天太阳不落' : '当天太阳不升起') : `日出 ${clock(sunrise)}　日落 ${clock(sunset)}`,
      up ? `太阳在${windName(position.azimuth)}方，高 ${Math.max(0, Math.round(position.altitude))}°` : '太阳在地平线下',
      getSite() ? '' : '未选城市，暂按上海计算'
    ].filter(Boolean).join('　·　')
  }
  function toggle(next = !on) {
    if (next === on) return
    on = next
    if (!on && playing) stop()
    custom = false
    node.hidden = !on
    if (on) refresh()
    changed()
  }
  return {
    toggle, refresh,
    get on() { return on },
    value: () => on ? cached : null,
    /** 沉浸体验是全屏对话框，进入时把控制条移进去，退出时移回。 */
    mount(parent = home) { parent.append(node) }
  }
}
