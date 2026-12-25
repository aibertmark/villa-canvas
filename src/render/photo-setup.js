// Works out the photoreal setup of any home from its saved plan: one zone per floor, a probe per room, lamps, view.
// A project with its own house.json (written by hand) is never touched. An automatic one carries `auto: true`
// and is worked out again whenever the plan changes.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { mood, roomKeys } from '../interactions.js'
import { largestInscribedRect, pointStrictlyInside, roomArea, roomBounds, roomContour, roomElevation, roomLevel } from '../geometry.js'
import { stairWellRect } from '../stair.js'

const OUTSIDE = ['courtyard', 'terrace']
const readJson = file => readFile(file, 'utf8').then(JSON.parse).catch(e => { if (e.code === 'ENOENT') return null; throw e })
const mm = v => Math.round(v * 1000) / 1000 + 0
const outdoors = r => OUTSIDE.includes(r.kind)

/** A spot near the middle of the room with nothing tall on it. The room's reflections are taken from there, 1.5 m up. */
function probe(project, room) {
  const free = largestInscribedRect(room), contour = roomContour(room), b = roomBounds(room)
  const tall = (project.items || []).filter(i => i.room === room.id && i.position[1] < 1.7 && i.position[1] + i.size[1] * (i.scale?.[1] || 1) > 1.3)
    .map(i => [b.x + i.position[0], b.z + i.position[2], Math.hypot(i.size[0] * (i.scale?.[0] || 1), i.size[2] * (i.scale?.[2] || 1)) / 2 + .15])
  const spots = []
  for (let u = 1; u < 10; u++) for (let v = 1; v < 10; v++) {
    const x = free.x + free.width * u / 10, z = free.z + free.depth * v / 10
    if (pointStrictlyInside(x, z, contour)) spots.push([x, z, Math.hypot(u - 5, v - 5) + (tall.some(t => Math.hypot(x - t[0], z - t[1]) < t[2]) ? 100 : 0)])
  }
  const [x, z] = spots.sort((p, q) => p[2] - q[2])[0] || [free.x + free.width / 2, free.z + free.depth / 2]
  return [mm(x), mm(-z)]
}

/** Metres from the ground to the lowest floor. A single storey without a yard or an outer shell is taken for a flat high up. */
export function viewHeight(project, options = {}) {
  if (Number.isFinite(options.view)) return options.view
  const flat = new Set(project.rooms.map(roomLevel)).size === 1 && !project.facade && !project.rooms.some(r => r.kind === 'courtyard')
  return flat ? 24 : 0
}

/** Blender coordinates: x east, y north (minus the plan's z), z up. The keys are described in skills/photoreal/SKILL.md. */
export function autoHouse(project, options = {}) {
  const box = r => { const b = roomBounds(r); return [b.x, -b.maxZ, b.maxX, -b.z] }
  const around = (rooms, pad) => {
    const all = rooms.map(box)
    return [0, 1, 2, 3].map(i => mm((i < 2 ? Math.min : Math.max)(...all.map(b => b[i])) + (i < 2 ? -pad : pad)))
  }
  const levels = [...new Set(project.rooms.map(roomLevel))].sort((a, b) => a - b), well = stairWellRect(project)
  const whole = around(project.rooms, .5), view = viewHeight(project, options)
  const base = Math.min(...project.rooms.filter(r => roomLevel(r) >= 1).map(roomElevation), ...(levels.at(-1) < 1 ? project.rooms.map(roomElevation) : []))
  const ground = mm(base - .16 - view), zones = {}
  for (const level of levels) {
    const all = project.rooms.filter(r => roomLevel(r) === level), out = all.filter(outdoors), core = all.some(r => !outdoors(r)) ? all.filter(r => !outdoors(r)) : all
    const [x0, y0, x1, y1] = around(core, .15)
    const z0 = mm(Math.min(...core.map(roomElevation)) - .17), z1 = mm(Math.max(...core.map(r => roomElevation(r) + r.height)) + .25)
    const mirror = {}, light = {}, ev = {}
    for (const r of all) {
      const floor = project.materials?.find(m => m.id === r.finishes?.floor)
      if (!outdoors(r) && floor && (floor.roughness ?? 1) <= .3) mirror[r.id] = 'RC_Mat_' + floor.id
      // What the bake stands for: the levels the walk starts with, and the lamps' own colour. The walk scales from here.
      const lamps = { ...mood('回家'), ...r.experience, k: 3000 }
      light[r.id] = Object.fromEntries(roomKeys.slice(0, 4).map(k => [k, lamps[k]]))
      if (Number.isFinite(options.ev?.[r.id])) ev[r.id] = options.ev[r.id]
    }
    zones[(level < 0 ? 'b' : 'f') + Math.abs(level)] = {
      zone: [[x0, y0, z0], [x1, y1, z1]],
      // A small room inside the outline of a larger one must come first. No exposure: photo_pack.py measures it.
      rooms: Object.fromEntries([...all].sort((a, b) => outdoors(a) - outdoors(b) || roomArea(a) - roomArea(b))
        .map(r => [r.id, [...box(r).map(mm), mm(roomElevation(r)), outdoors(r) ? 12 : mm(r.height), null, probe(project, r)]])),
      stair: well && levels.length > 1 ? [[mm(well.x0 - .2), mm(-well.z1 - .2), mm(z0 - 3.2)], [mm(well.x1 + .2), mm(-well.z0 + .2), z1]] : null,
      near: 1,
      extra: out.map(r => { const b = box(r), e = roomElevation(r); return [[mm(b[0] - .3), mm(b[1] - .3), mm(e - .35)], [mm(b[2] + .3), mm(b[3] + .3), mm(e + Math.max(r.height, 3.2))]] }),
      far: [mm((x0 + x1) / 2), mm((y0 + y1) / 2), mm(z0 + 1.75)],
      size: [4096, 4096, out.length ? 4096 : 2048],
      label: level < 0 ? 'B' + -level : level + 'F', level, outdoor: [], open: out.map(r => r.id), yard: out.length > 0, mirror, light,
      ...(Object.keys(ev).length && { ev }),
      ...(view === 0 && { farGround: [...whole.map((v, i) => mm(v + (i < 2 ? -.1 : .1))), ground] })
    }
  }
  return { version: 1, auto: true, house: [whole.slice(0, 2), whole.slice(2)], world: { lighting: 'day', kelvin: 3000 },
    ...(Array.isArray(options.sun) && { sun: options.sun }), decor: { view, ground }, zones }
}

/** The setup in use. `house` is null only when a hand-made one is incomplete or nothing has been drawn yet. */
export async function photoSetup(root) {
  const dir = path.join(root, 'private', 'photo-studio')
  const [house, reference, options, project] = await Promise.all([...['house.json', 'reference.json', 'options.json'].map(f => readJson(path.join(dir, f))), readJson(path.join(root, 'private', 'project.json'))])
  if (house && !house.auto) return { dir, house, reference, project, auto: false }
  return { dir, house: project?.rooms?.length ? autoHouse(project, options || {}) : null, reference: { items: {}, rooms: {} }, project, auto: true }
}
