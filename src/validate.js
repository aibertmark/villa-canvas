import {actions,checkConfig,deviceTypes,moods,roomKeys,sounds,stateKeys} from './interactions.js'
import { linkKeys,linkFields,activities,stairFields,fireFields,machiningFields } from './detail.js'
import { checks } from './review.js'
import { budgetItem, budgetSections } from './budget-items.js'
import { routeInside, resolveWalls } from './design.js'
// 所有坐标均为米。房间默认从 (x, 0, z) 向坐标正方向延伸，v2 支持多边形轮廓与门窗开口；共用边界不算重叠。
import {
  holesFit,arcPoint,partitionLength,EPS, contourBounds, contourWalls, isSimplePolygon, openingSill,
  pointInPolygon, polygonsOverlap, roomContour, roomElevation, roomsVerticallyOverlap, signedArea
} from './geometry.js'
import {
  FINISH_SURFACES, choice, fail, fields, file, group, identifier, integer, isRecord, list, range, text, vec
} from './rules.js'

const renderBackends = ['local-metal', 'modal', 'runpod', 'colab-cli', 'colab-drive']

/** 房间成品面逐项对应材质库，用途须一致。 */
function checkFinishes(finishes, at, materials) {
  fields(finishes, at, FINISH_SURFACES)
  for (const use of FINISH_SURFACES) {
    const found = materials.get(finishes[use])
    if (found?.surface !== use) fail(`${at}.${use}`, found ? '所选材质的用途不匹配' : '材质库中没有这种材质')
  }
}

/** 旧式矩形房间：左上角加宽深，整体不能超出千米见方的场地。 */
function checkFootprint(room, at) {
  for (const [start, size] of [['x', 'width'], ['z', 'depth']]) {
    range(room[start], `${at}.${start}`, -1000, 1000)
    range(room[size], `${at}.${size}`, 0.5, 100)
    if (room[start] + room[size] > 1000 + EPS) fail(`${at}.${size}`, '使房间超出场地范围')
  }
}

/** 线路顶点可以经过别的房间，但每个顶点都要落在某个房间里，且至少一个属于登记的房间。 */
function checkRoutePath(points, at, owner, rooms, insideRoom, [low, high]) {
  list(points, at, 2, 256)
  let ownerReached = false
  points.forEach((point, i) => {
    const here = `${at}[${i}]`
    vec(point, here, 3, -1000, 1000, '，单位为米')
    range(point[1], `${here}[1]`, low, high)
    const before = points[i - 1]
    if (before && !point.some((n, axis) => n !== before[axis])) fail(here, '和上一个点是同一位置')
    if (insideRoom(owner, point)) ownerReached = true
    else if (!rooms.some(room => insideRoom(room, point))) fail(here, '不在任何房间内')
  })
  if (!ownerReached) fail(at, '没有经过线路所属的房间')
}

function contains(room, contour, [x, y, z]) {
  const elev = roomElevation(room)
  return y >= elev - EPS && y <= elev + room.height + EPS && pointInPolygon(x, z, contour, EPS)
}

/** 预算设置：只存改过的项目，没写的用参考价和自动量取的数量。 */
function checkBudget(b) {
  fields(b, 'budget', [], ['region', 'management', 'contingency', 'lines', 'extra'])
  if (b.region !== undefined) range(b.region, 'budget.region', .3, 3, '')
  for (const k of ['management', 'contingency']) if (b[k] !== undefined) range(b[k], 'budget.' + k, 0, .5, '')
  const line = (v, at) => {
    if (v.quantity !== undefined) range(v.quantity, at + '.quantity', 0, 1e6, '')
    if (v.rates !== undefined) vec(v.rates, at + '.rates', 3, 0, 1e8)
    for (const k of ['include', 'local']) if (v[k] !== undefined && typeof v[k] !== 'boolean') fail(at + '.' + k, '须是 true 或 false')
    if (v.note !== undefined) text(v.note, at + '.note', 200)
  }
  if (b.lines !== undefined) {
    if (!isRecord(b.lines)) fail('budget.lines', '须是 JSON 对象')
    for (const [id, v] of Object.entries(b.lines)) {
      if (!budgetItem.has(id)) fail('budget.lines', '出现未知的预算项目')
      fields(v, 'budget.lines.' + id, [], ['quantity', 'rates', 'include', 'note'])
      line(v, 'budget.lines.' + id)
    }
  }
  if (b.extra !== undefined) group(b.extra, 'budget.extra', 0, 100, ['section', 'unit', 'quantity', 'rates'], ['include', 'local', 'note'], (v, at) => {
    if (budgetItem.has(v.id)) fail(at + '.id', '与系统自带的预算项目重复')
    choice(v.section, at + '.section', budgetSections.map(s => s.id))
    text(v.unit, at + '.unit', 12)
    line(v, at)
  })
}

function experience(v,path,allowed) {
  if(v===undefined) return
  fields(v,path,[],[...allowed,'stamp'])
  for(const [k,n] of Object.entries(v)) {
    if(k==='stamp') text(n,path+'.stamp',80)
    else if(k==='k') integer(n,path+'.k',2000,6500)
    else if(['level','main','cove','down'].includes(k)) integer(n,path+'.'+k,0,100)
    else if(typeof n!=='boolean') fail(path+'.'+k,'须为布尔值')
  }
}
function interaction(item,path) {
  const c=item.interaction
  if(c===undefined) return
  fields(c,path,[],['type','sound','bindings','scenes','stamp',...stateKeys])
  if(c.type!==undefined) choice(c.type,path+'.type',deviceTypes)
  if(c.sound!==undefined) choice(c.sound,path+'.sound',sounds)
  const {type,sound,bindings,scenes,...state}=c
  experience(state,path,stateKeys)
  if(scenes!==undefined) {
    fields(scenes,path+'.scenes',[],moods)
    for(const [name,patch] of Object.entries(scenes)) {
      fields(patch,path+'.scenes.'+name,[],stateKeys)
      experience(patch,path+'.scenes.'+name,stateKeys)
    }
  }
  if(bindings!==undefined) {
    list(bindings,path+'.bindings',0,24)
    for(const b of bindings) {
      fields(b,path,['node','action','trigger','axis','amount'],['pivot','color'])
      integer(b.node,path+'.node',-1,49999)
      choice(b.action,path+'.action',actions)
      choice(b.axis,path+'.axis',['x','y','z'])
      choice(b.trigger,path+'.trigger',['power','open'])
      range(b.amount,path+'.amount',-1440,1440,'')
      if(b.pivot!==undefined) vec(b.pivot,path+'.pivot',3,-100,100)
      if(b.color!==undefined&&(typeof b.color!=='string'||!/^#[0-9a-f]{6}$/i.test(b.color))) fail(path+'.color','须为六位十六进制色值')
    }
  }
  checkConfig(item)
}

function validateOpenings(openings, room, walls, at) {
  list(openings, at, 0, 64)
  const seen = new Set()
  const byWall = new Map()
  for (let i = 0; i < openings.length; i++) {
    const o = openings[i]
    const path = at + '[' + i + ']'
    fields(o, path, ['id', 'kind', 'wall', 'offset', 'width', 'height'], ['sill', 'swing','glass','leaf','top','experience'])
    experience(o.experience,path+'.experience',['open','sliding'])
    identifier(o.id, path + '.id')
    if (seen.has(o.id)) fail(path + '.id', '同一房间内开口 ID 重复')
    seen.add(o.id)
    choice(o.kind, path + '.kind', ['door', 'window', 'archway'])
    integer(o.wall, path + '.wall', 0, walls.length - 1)
    const wall = walls[o.wall]
    range(o.offset, path + '.offset', 0, wall.length)
    range(o.width, path + '.width', 0.2, 20)
    if (o.offset + o.width > wall.length + EPS) fail(path + '.width', '开口超出所在墙段长度')
    if (Object.hasOwn(o, 'sill')) range(o.sill, path + '.sill', 0, room.height)
    const sill = openingSill(o)
    range(o.height, path + '.height', 0.2, room.height)
    if (sill + o.height > room.height + EPS) fail(path + '.height', '开口顶部超出房间层高')
    if (Object.hasOwn(o, 'glass')) {
      if (o.kind !== 'window') fail(path + '.glass', '仅用于窗')
      choice(o.glass, path + '.glass', ['clear', 'frosted'])
    }
    if (Object.hasOwn(o, 'leaf')) {
      if (o.kind !== 'door') fail(path + '.leaf', '仅用于门')
      choice(o.leaf, path + '.leaf', ['wood', 'iron', 'glass', 'hidden'])
    }
    if (Object.hasOwn(o, 'top')) {
      if (o.kind === 'archway') fail(path + '.top', '仅用于门窗')
      choice(o.top, path + '.top', ['flat', 'arch'])
      if (o.top === 'arch' && o.height < o.width / 2 + .3) fail(path + '.top', '半圆拱需洞高不小于半个洞宽加 0.3 m')
    }
    if (Object.hasOwn(o, 'swing')) choice(o.swing, path + '.swing', ['in', 'out', 'out-right', 'left', 'right', 'none'])
    if (!byWall.has(o.wall)) byWall.set(o.wall, [])
    const existing = byWall.get(o.wall)
    for (const prev of existing) {
      if (o.offset < prev.offset + prev.width - EPS && prev.offset < o.offset + o.width - EPS) {
        fail(path, '与同一墙段上的其他开口重叠')
      }
    }
    existing.push(o)
  }
}

function validateCustomWallOpenings(openings, wallLen, wallHeight, at) {
  list(openings, at, 0, 32)
  const seen = new Set()
  const placed = []
  for (let i = 0; i < openings.length; i++) {
    const o = openings[i]
    const path = at + '[' + i + ']'
    fields(o, path, ['id', 'kind', 'offset', 'width', 'height'], ['sill', 'swing','glass','leaf','top','experience'])
    experience(o.experience,path+'.experience',['open','sliding'])
    identifier(o.id, path + '.id')
    if (seen.has(o.id)) fail(path + '.id', '同一隔墙内开口 ID 重复')
    seen.add(o.id)
    choice(o.kind, path + '.kind', ['door', 'window', 'archway'])
    range(o.offset, path + '.offset', 0, wallLen)
    range(o.width, path + '.width', 0.2, 20)
    if (o.offset + o.width > wallLen + EPS) fail(path + '.width', '开口超出所在隔墙长度')
    if (Object.hasOwn(o, 'sill')) range(o.sill, path + '.sill', 0, wallHeight)
    const sill = openingSill(o)
    range(o.height, path + '.height', 0.2, wallHeight)
    if (sill + o.height > wallHeight + EPS) fail(path + '.height', '开口顶部超出隔墙高度')
    if (Object.hasOwn(o, 'glass')) {
      if (o.kind !== 'window') fail(path + '.glass', '仅用于窗')
      choice(o.glass, path + '.glass', ['clear', 'frosted'])
    }
    if (Object.hasOwn(o, 'leaf')) {
      if (o.kind !== 'door') fail(path + '.leaf', '仅用于门')
      choice(o.leaf, path + '.leaf', ['wood', 'iron', 'glass', 'hidden'])
    }
    if (Object.hasOwn(o, 'top')) {
      if (o.kind === 'archway') fail(path + '.top', '仅用于门窗')
      choice(o.top, path + '.top', ['flat', 'arch'])
      if (o.top === 'arch' && o.height < o.width / 2 + .3) fail(path + '.top', '半圆拱需洞高不小于半个洞宽加 0.3 m')
    }
    if (Object.hasOwn(o, 'swing')) choice(o.swing, path + '.swing', ['in', 'out', 'out-right', 'left', 'right', 'none'])
    for (const prev of placed) {
      if (o.offset < prev.offset + prev.width - EPS && prev.offset < o.offset + o.width - EPS) {
        fail(path, '与同一隔墙上的其他开口重叠')
      }
    }
    placed.push(o)
  }
}

/** 收集项目清单引用的全部本地素材文件名。 */
export function collectProjectAssets(project) {
  const names = new Set()
  for (const m of project.materials || []) {
    for (const key of ['texture','normalMap','roughnessMap']) if (m[key]) names.add(m[key])
  }
  for (const row of project.render?.walkMaps || []) {
    names.add(row.light)
    names.add(row.probe)
    if(row.field) names.add(row.field)
  }
  for (const r of project.rooms || []) if (r.drawing) names.add(r.drawing)
  for (const item of project.items || []) if (item.asset) names.add(item.asset)
  if (project.floorplan?.file) names.add(project.floorplan.file)
  if (project.render?.facadeMap) {
    names.add(project.render.facadeMap.light)
    names.add(project.render.facadeMap.model)
  }
  if (project.render?.walkSky) names.add(project.render.walkSky)
  if (project.render?.hdri) names.add(project.render.hdri)
  if (project.comparison) for (const f of collectProjectAssets(project.comparison.other)) names.add(f)
  return names
}

/** 校验从 JSON 解析的完整项目（兼容版本 1 与版本 2）。成功时返回输入对象，不修改原数据。 */
export function validateProject(value,{repair=false}={}) {
  if (!isRecord(value)) fail('项目', '须是 JSON 对象')
  const version = value.version
  if (version !== 1 && version !== 2) fail('version', '当前仅支持数字版本 1 或 2')
  const v2 = version === 2
  fields(value, '项目', ['version', 'title', 'rooms', 'materials', 'routes'],
    v2 ? ['budget','facade','site','experience','lighting','kelvin','links','building','review', 'comparison', 'wallThicknessMm', 'items', 'cameras', 'floorplan', 'render', 'walls', 'measurements'] : [])
  experience(value.experience,'experience',['night','show','autoTour','rotate'])
  if (value.lighting!==undefined) choice(value.lighting,'lighting',['day','night','warm2700','cool4000'])
  if (value.kelvin!==undefined) integer(value.kelvin,'kelvin',2000,6500)
  if (value.site!==undefined) {
    const s=value.site
    fields(s,'site',['latitude','longitude','timezone'],['place','bearing'])
    range(s.latitude,'site.latitude',-66,66,'°')
    range(s.longitude,'site.longitude',-180,180,'°')
    range(s.timezone,'site.timezone',-12,14,'，单位为小时')
    if (s.place!==undefined) text(s.place,'site.place',40)
    if (s.bearing!==undefined) range(s.bearing,'site.bearing',0,359.99,'°')
  }
  if (value.facade!==undefined) {
    const f=value.facade
    fields(f,'facade',[],['wall','stone','trim','tile','rafter','roof','rail','plinth','pitch','overhang'])
    for (const k of ['wall','stone','trim','tile','rafter']) if (f[k]!==undefined&&(typeof f[k]!=='string'||!/^#[0-9a-f]{6}$/i.test(f[k]))) fail('facade.'+k,'须为六位十六进制色值')
    if (f.roof!==undefined) choice(f.roof,'facade.roof',['gable','none'])
    if (f.rail!==undefined) choice(f.rail,'facade.rail',['glass','iron'])
    if (f.plinth!==undefined) range(f.plinth,'facade.plinth',0,1.5)
    if (f.pitch!==undefined) range(f.pitch,'facade.pitch',10,45,'°')
    if (f.overhang!==undefined) range(f.overhang,'facade.overhang',0,1.2)
  }
  if (value.budget !== undefined) checkBudget(value.budget)
  if (value.review !== undefined) {
    fields(value.review, 'review', ['width','height','sill'], [])
    integer(value.review.width, 'review.width', 100, 5000)
    integer(value.review.height, 'review.height', 100, 5000)
    integer(value.review.sill, 'review.sill', 0, 500)
  }
  if (value.comparison !== undefined) {
    const pair = value.comparison
    fields(pair, 'comparison', ['active', 'other'], [])
    choice(pair.active, 'comparison.active', ['A', 'B'])
    if (pair.other?.comparison !== undefined) fail('comparison', '不能嵌套比选项目')
    validateProject(pair.other,{repair})
  }
  if (value.wallThicknessMm !== undefined) integer(value.wallThicknessMm, 'wallThicknessMm', 80, 360)
  text(value.title, 'title', 100)

  const materials = group(value.materials, 'materials', 3, 256,
    ['surface', 'color'], ['pattern', 'texture', 'normalMap', 'roughnessMap', 'unitPrice', 'spec', 'roughness','metalness','bumpScale', 'tileMeters', 'grainAngle'], (item, at) => {
      for (const key of ['normalMap','roughnessMap']) if (Object.hasOwn(item,key)) file(item[key],at+'.'+key,'image')
      if(item.metalness!==undefined) range(item.metalness,at+'.metalness',0,1)
      if(item.bumpScale!==undefined) range(item.bumpScale,at+'.bumpScale',0,.2)
      if (item.roughness !== undefined) range(item.roughness, at + '.roughness', 0, 1)
      if (item.tileMeters !== undefined) range(item.tileMeters, at + '.tileMeters', 0.05, 20)
      if (item.grainAngle !== undefined) range(item.grainAngle, at + '.grainAngle', -360, 360)
      if (item.unitPrice !== undefined) range(item.unitPrice, at + '.unitPrice', 0, 1e9)
      if (item.spec !== undefined) text(item.spec, at + '.spec', 100)
      choice(item.surface, `${at}.surface`, FINISH_SURFACES)
      const hex = typeof item.color === 'string' && item.color.length === 7 && /^#[\da-f]+$/i.test(item.color)
      if (!hex) fail(`${at}.color`, '须是 #rrggbb 形式的颜色')
      if (Object.hasOwn(item, 'pattern')) {
        choice(item.pattern, at + '.pattern', v2
          ? ['oak', 'stone', 'plain', 'marble', 'travertine', 'walnut']
          : ['oak', 'stone', 'plain'])
      }
      if (Object.hasOwn(item, 'texture')) file(item.texture, at + '.texture', 'image')
    })

  const contours = new Map()
  const roomRequired = v2
    ? ['height', 'kind', 'finishes']
    : ['x', 'z', 'width', 'depth', 'height', 'kind', 'finishes']
  const roomOptional = v2
    ? ['x', 'z', 'width', 'depth', 'contour', 'openings', 'drawing', 'level', 'elevation', 'customFurnished', 'wallFinishes', 'openWalls', 'geometryLocked', 'measurementSource', 'housing','voids','services','stylePreset','ceiling','experience']
    : ['drawing']

  const rooms = group(value.rooms, 'rooms', 1, 128, roomRequired, roomOptional, (room, at, previous) => {
    if(room.ceiling!==undefined) {
      fields(room.ceiling,at+'.ceiling',['type'],['width','drop','slot','bare'])
      choice(room.ceiling.type,at+'.ceiling.type',['floating'])
      if(room.ceiling.width!==undefined) range(room.ceiling.width,at+'.ceiling.width',.15,1.5)
      if(room.ceiling.drop!==undefined) range(room.ceiling.drop,at+'.ceiling.drop',.12,.8)
      if(room.ceiling.slot!==undefined) range(room.ceiling.slot,at+'.ceiling.slot',0,2)
      if(room.ceiling.bare!==undefined) {
        list(room.ceiling.bare,at+'.ceiling.bare',0,64)
        room.ceiling.bare.forEach((v,i)=>integer(v,at+'.ceiling.bare['+i+']',0,63))
      }
    }
    experience(room.experience,at+'.experience',roomKeys)
    if(room.stylePreset!==undefined) choice(room.stylePreset,at+'.stylePreset',['theme_italian','theme_minimal','theme_wabi','theme_french'])
    if (room.geometryLocked !== undefined && typeof room.geometryLocked !== 'boolean') fail(at+'.geometryLocked', '须为布尔值')
    if (room.housing !== undefined) {
      const h=room.housing
      const path=at+'.housing'
      fields(h,path,['use'],['source','width','area','sill','delta'])
      choice(h.use,path+'.use',Object.keys(checks))
      const keys=Object.keys(checks[h.use][2])
      fields(h,path,['use'],['source',...keys])
      for (const k of keys) if (h[k]!==undefined) range(h[k],path+'.'+k,0,100000)
      if (h.source!==undefined) text(h.source,path+'.source',100)
    }
    if (room.measurementSource !== undefined) text(room.measurementSource, at+'.measurementSource', 100)
    choice(room.kind, at + '.kind', v2
      ? ['lounge', 'sleep', 'work', 'dining', 'empty', 'kitchen', 'bath', 'stair', 'courtyard', 'terrace', 'open_hall']
      : ['lounge', 'sleep', 'work', 'dining', 'empty'])
    range(room.height, at + '.height', 1, 20)
    if (v2 && Object.hasOwn(room, 'level')) {
      integer(room.level, at + '.level', -5, 50)
      if (room.level === 0) fail(at + '.level', '楼层编号请使用负整数（地下）或正整数（地上），不含 0')
    }
    if (v2 && Object.hasOwn(room, 'elevation')) {
      range(room.elevation, at + '.elevation', -30, 200)
    }
    if (v2 && Object.hasOwn(room, 'customFurnished') && typeof room.customFurnished !== 'boolean') {
      fail(at + '.customFurnished', '应为布尔值')
    }
    let contour
    if (v2 && Object.hasOwn(room, 'contour')) {
      list(room.contour, at + '.contour', 3, 64)
      for (let i = 0; i < room.contour.length; i++) {
        vec(room.contour[i], at + '.contour[' + i + ']', 2, -1000, 1000, '，单位为米')
      }
      if (!isSimplePolygon(room.contour, EPS)) fail(at + '.contour', '应为无自交、非退化的简单多边形')
      const box = contourBounds(room.contour)
      if (box.width < 0.5 - EPS || box.width > 100 + EPS) fail(at + '.contour', '房间包围盒宽度应在 0.5 至 100 米之间')
      if (box.depth < 0.5 - EPS || box.depth > 100 + EPS) fail(at + '.contour', '房间包围盒进深应在 0.5 至 100 米之间')
      if (Math.abs(signedArea(room.contour)) < 0.25 - EPS) fail(at + '.contour', '房间面积不应小于 0.25 平方米')
      if (Object.hasOwn(room, 'x')) range(room.x, at + '.x', -1000, 1000)
      if (Object.hasOwn(room, 'z')) range(room.z, at + '.z', -1000, 1000)
      if (Object.hasOwn(room, 'width')) range(room.width, at + '.width', 0.5, 100)
      if (Object.hasOwn(room, 'depth')) range(room.depth, at + '.depth', 0.5, 100)
      contour = room.contour
    } else {
      for (const key of ['x', 'z', 'width', 'depth']) if (!Object.hasOwn(room, key)) fail(`${at}.${key}`, '必须填写')
      checkFootprint(room, at)
      contour = roomContour(room)
    }
    if (room.voids!==undefined) {
      group(room.voids,at+'.voids',0,32,['x','z','width','depth'],[],(v,path)=>{
        for (const k of ['x','z','width','depth']) range(v[k],path+'.'+k,.001,100)
      })
      if(!holesFit(room)) fail(at+'.voids','楼板洞口须完全在房间内且互不接触')
    }
    if(room.services!==undefined) {
      fields(room.services,at+'.services',[],['air','drain'])
      for(const [kind,keys] of [['air',['drop','unit','clearance','duct','insulation','vent','x','z','vx','vz']],['drain',['length','slope','start','outlet','diameter','grate','recess','x','z']]]) {
        const s=room.services[kind]
        if(s===undefined) continue
        fields(s,at+'.'+kind,keys,[])
        for(const k of keys) range(s[k],at+'.'+kind+'.'+k,['start','outlet','grate'].includes(k)?-10000:['length','diameter','slope','unit','duct','vent'].includes(k)?.01:0,k==='slope'?100:100000,'')
        const b=contourBounds(contour)
        for(const [x,z] of [[s.x,s.z],...(kind==='air'?[[s.vx,s.vz]]:[])]) {
          const u=b.x+x/1000,v=b.z+z/1000
          if(!pointInPolygon(u,v,contour) || (room.voids||[]).some(h=>x/1000>=h.x && x/1000<=h.x+h.width && z/1000>=h.z && z/1000<=h.z+h.depth)) fail(at+'.'+kind,'设备中心须在房间内并避开楼板洞口')
        }
      }
    }
    if (Object.hasOwn(room, 'drawing')) file(room.drawing, at + '.drawing', 'drawing')
    checkFinishes(room.finishes, `${at}.finishes`, materials)
    if (v2 && Object.hasOwn(room, 'openings')) {
      validateOpenings(room.openings, room, contourWalls(contour), at + '.openings')
    }
    if (v2 && Object.hasOwn(room, 'wallFinishes')) {
      const wf = room.wallFinishes
      if (!wf || typeof wf !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(wf))) {
        fail(at + '.wallFinishes', '应为墙面索引到材质 ID 的对象')
      }
      for (const [k, matId] of Object.entries(wf)) {
        const idx = Number(k)
        if (!/^\d+$/.test(k) || !Number.isInteger(idx) || idx < 0 || idx >= contour.length) {
          fail(at + '.wallFinishes', '墙面索引超出该房间轮廓边数')
        }
        const m = materials.get(matId)
        if (!m || !['wall', 'wood'].includes(m.surface)) {
          fail(at + '.wallFinishes', '单面墙仅可引用已定义的墙面或木饰面材质')
        }
      }
    }
    if (v2 && Object.hasOwn(room, 'openWalls')) {
      list(room.openWalls, at + '.openWalls', 0, contour.length)
      const seenOpen = new Set()
      for (let i = 0; i < room.openWalls.length; i++) {
        const idx = room.openWalls[i]
        integer(idx, at + '.openWalls[' + i + ']', 0, contour.length - 1)
        if (seenOpen.has(idx)) fail(at + '.openWalls[' + i + ']', '开放墙面索引重复')
        seenOpen.add(idx)
      }
    }
    const clash = [...previous.values()].findIndex(other =>
      roomsVerticallyOverlap(room, other, EPS) && polygonsOverlap(contour, contours.get(other.id), EPS))
    if (clash >= 0) fail(at, `与 rooms[${clash}] 占用的空间重叠`)
    contours.set(room.id, contour)
  })

  if (value.links!==undefined) {
    group(value.links,'links',0,24,['a','b','type','verified','start','end'],[...Object.keys(linkFields),'source'],(l,at)=>{
      choice(l.type,at+'.type',['lift','retrofit','ramp'])
      if (!rooms.has(l.a) || !rooms.has(l.b) || l.a===l.b) fail(at,'请选择两个不同的房间')
      if (typeof l.verified!=='boolean') fail(at,'请指定核查状态')
      if (l.source!==undefined) text(l.source,at+'.source',100)
      for (const key of ['start','end']) vec(l[key],at+'.'+key,2,-1000,1000)
      for (const key of linkKeys(l.type)) range(l[key],at+'.'+key,0,100000,'')
    })
  }
  if (value.building!==undefined) {
    const v=value.building
    fields(v,'building',[],[...Object.keys({...activities,...stairFields}),...Object.keys(fireFields),'source'])
    for (const k of Object.keys({...activities,...stairFields})) if (v[k]!==undefined) choice(v[k],'building.'+k,['yes','no','unknown'])
    for (const k of Object.keys(fireFields)) if (v[k]!==undefined) range(v[k],'building.'+k,0,1e7,'')
    if (v.exits!==undefined) integer(v.exits,'building.exits',0,1000)
    if (v.source!==undefined) text(v.source,'building.source',100)
  }

  const insideRoom = (room, point) => contains(room, contours.get(room.id), point)
  group(value.routes, 'routes', 0, 512, ['kind', 'room', 'detail', 'points'], ['status'], (route, at) => {
    choice(route.kind, `${at}.kind`, ['water', 'power', 'light', 'network'])
    if (route.status !== undefined) choice(route.status, `${at}.status`, ['proposed', 'verified', 'design'])
    text(route.detail, `${at}.detail`, 300)
    const owner = rooms.get(route.room)
    if (!owner) fail(`${at}.room`, '没有这个房间')
    checkRoutePath(route.points, `${at}.points`, owner, value.rooms, insideRoom, v2 ? [-30, 220] : [0, 20])
    if (route.status === 'verified' && !routeInside(value, route)) fail(at, '已复核线路中段离开空间，请重新确认')
  })

  if (v2 && Object.hasOwn(value, 'items')) {
    group(value.items, 'items', 0, 512, ['room', 'position'],
      ['asset', 'rotation', 'scale', 'size', 'source', 'sourceId', 'shop', 'cabinet', 'unitPrice', 'spec','interaction','cabinetState'], (item, at) => {
        interaction(item,at+'.interaction')
        experience(item.cabinetState,at+'.cabinetState',['open'])
        if (item.unitPrice !== undefined) range(item.unitPrice, at + '.unitPrice', 0, 1e9)
        if (item.shop!==undefined) {
          if (!item.cabinet) fail(at,'加工记录必须关联柜体')
          const m=item.shop, path=at+'.shop'
          fields(m,path,['edges','holes','signature',...Object.keys(machiningFields)],['source'])
          text(m.signature,path+'.signature',300)
          if (m.source!==undefined) text(m.source,path+'.source',100)
          for (const k of Object.keys(machiningFields)) range(m[k],path+'.'+k,0,10000,'')
          fields(m.edges,path+'.edges',[],Array.from({length:40},(_,i)=>['门板','抽面','踢脚前板','侧板','顶底板','层板','外贴背板','抽箱底板','抽箱侧板','抽箱前后板'].map(n=>n+(i+1))).flat())
          for (const v of Object.values(m.edges)) if (typeof v!=='string'||!/^[01]{4}$/.test(v)) fail(path,'封边应按左右上下四位填写')
          list(m.holes,path+'.holes',0,256)
          for (const h of m.holes) {
            fields(h,path+'.holes',['part','face','x','y','depth','d'],['bore'])
            if(h.bore!==undefined) {
              fields(h.bore,path+'.bore',['edge','d','depth','z'],[])
              choice(h.bore.edge,path+'.edge',['左','右','上','下'])
              for(const k of ['d','depth','z']) range(h.bore[k],path+'.bore.'+k,.01,100000,'')
            }
            text(h.part,path+'.part',40)
            choice(h.face,path+'.face',['A','B'])
            for (const k of ['x','y','depth','d']) range(h[k],path+'.'+k,k==='x'||k==='y'?0:.01,100000,'')
          }
        }
        if (item.cabinet !== undefined) {
          const c=item.cabinet
          if (!item.size) fail(at+'.size','请先录入柜体尺寸')
          fields(c,at+'.cabinet',['type','travel','board','back','plinth','shelves','gap'],[])
          choice(c.type,at+'.cabinet.type',['left','right','double','drawer'])
          for (const [key,min,max] of [['travel',1,2000],['board',1,100],['back',1,100],['plinth',0,500],['shelves',0,40],['gap',0,30]]) {
            integer(c[key],at+'.cabinet.'+key,min,max)
          }
        }
        if (item.spec !== undefined) text(item.spec, at + '.spec', 100)
        if (!rooms.has(item.room)) fail(at + '.room', '未找到引用的房间')
        vec(item.position, at + '.position', 3, -1000, 1000, '，单位为米')
        if (Object.hasOwn(item, 'asset')) file(item.asset, at + '.asset', 'model')
        if (Object.hasOwn(item, 'rotation')) vec(item.rotation, at + '.rotation', 3, -100, 100)
        if (Object.hasOwn(item, 'scale')) vec(item.scale, at + '.scale', 3, 0.01, 100)
        if (Object.hasOwn(item, 'size')) vec(item.size, at + '.size', 3, 0.05, 50, '，单位为米')
        if (Object.hasOwn(item, 'source')) choice(item.source, at + '.source', ['blenderkit', 'polyhaven', 'local', 'procedural'])
        if (Object.hasOwn(item, 'sourceId')) text(item.sourceId, at + '.sourceId', 120)
      })
  }

  if (v2 && Object.hasOwn(value, 'walls')) {
    group(value.walls, 'walls', 0, 256, ['a', 'b', 'height'], ['level', 'elevation', 'thickness', 'material', 'openings','unitPrice','spec','arc'], (w, at) => {
      if (w.unitPrice!==undefined) range(w.unitPrice,at+'.unitPrice',0,1e9)
      if (w.spec!==undefined) text(w.spec,at+'.spec',100)
      vec(w.a, at + '.a', 2, -1000, 1000, '，单位为米')
      vec(w.b, at + '.b', 2, -1000, 1000, '，单位为米')
      const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])
      if (w.arc!==undefined) {
        const a=w.arc
        fields(a,at+'.arc',['center','radius','start','sweep'])
        vec(a.center,at+'.center',2,-1000,1000)
        range(a.radius,at+'.radius',.15,100)
        range(a.start,at+'.start',-360,360,'°')
        range(Math.abs(a.sweep),at+'.sweep',1,359.99,'°')
        if(a.radius<=(w.thickness||.12)/2) fail(at,'半径必须大于半墙厚')
        if(typeof a.sweep!=='number'||w.openings?.length) fail(at,'圆弧墙请按门窗位置分段建模')
        for (const [i,p] of [w.a,w.b].entries()) if(arcPoint(a,i).some((v,k)=>Math.abs(v-p[k])>.00001)) fail(at,'圆弧端点不匹配')
      }
      if (partitionLength(w) < 0.2 - EPS || partitionLength(w) > 100 + EPS) fail(at + '.b', '墙体长度应在 0.2 至 100 米之间')
      range(w.height, at + '.height', 0.2, 20)
      if (Object.hasOwn(w, 'thickness')) range(w.thickness, at + '.thickness', 0.02, 1.5)
      if (Object.hasOwn(w, 'level')) {
        integer(w.level, at + '.level', -5, 50)
        if (w.level === 0) fail(at + '.level', '楼层编号请使用负整数（地下）或正整数（地上），不含 0')
      }
      if (Object.hasOwn(w, 'elevation')) range(w.elevation, at + '.elevation', -30, 200)
      if (Object.hasOwn(w, 'material') && w.material !== 'glass') {
        const m = materials.get(w.material)
        if (!m || !['wall', 'wood'].includes(m.surface)) fail(at + '.material', '仅支持 glass 或已定义的墙面/木饰面材质')
      }
      if (Object.hasOwn(w, 'openings')) validateCustomWallOpenings(w.openings, len, w.height, at + '.openings')
    })
  }

  if (v2 && Object.hasOwn(value, 'cameras')) {
    group(value.cameras, 'cameras', 0, 64, ['position', 'target'], ['room', 'fov', 'entry'], (cam, at) => {
      if (Object.hasOwn(cam, 'entry') && (cam.entry !== true || !cam.room)) fail(at + '.entry', '只能为 true，且须指定所属房间')
      if (Object.hasOwn(cam, 'room') && !rooms.has(cam.room)) fail(at + '.room', '未找到引用的房间')
      vec(cam.position, at + '.position', 3, -1000, 1000, '，单位为米')
      vec(cam.target, at + '.target', 3, -1000, 1000, '，单位为米')
      if (cam.position.every((v, i) => Math.abs(v - cam.target[i]) <= EPS)) {
        fail(at + '.target', '相机目标点不能与相机位置重合')
      }
      if (Object.hasOwn(cam, 'fov')) range(cam.fov, at + '.fov', 15, 120, '，单位为度')
    })
  }

  if (v2 && Object.hasOwn(value, 'measurements')) {
    const ids = new Set()
    list(value.measurements, 'measurements', 0, 500)
    value.measurements.forEach((m, i) => {
      const at = 'measurements[' + i + ']'
      fields(m, at, ['id', 'a', 'b'], ['level', 'label'])
      identifier(m.id, at + '.id')
      if (ids.has(m.id)) fail(at + '.id', '标注 ID 重复')
      ids.add(m.id)
      vec(m.a, at + '.a', 2, -1000, 1000, '，单位为米')
      vec(m.b, at + '.b', 2, -1000, 1000, '，单位为米')
      if (Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) < .001) fail(at + '.b', '标注两端不能重合')
      if (Object.hasOwn(m, 'level')) {
        integer(m.level, at + '.level', -5, 50)
        if (m.level === 0) fail(at + '.level', '楼层编号请使用负整数（地下）或正整数（地上），不含 0')
      }
      if (Object.hasOwn(m, 'label')) text(m.label, at + '.label', 40)
    })
  }

  if (v2 && Object.hasOwn(value, 'floorplan')) {
    const fp = value.floorplan
    fields(fp, 'floorplan', ['file', 'pixelsPerMeter'], ['origin', 'rotation', 'opacity', 'widthPx', 'heightPx'])
    file(fp.file, 'floorplan.file', 'floorplan')
    range(fp.pixelsPerMeter, 'floorplan.pixelsPerMeter', 1, 10000, '')
    if (Object.hasOwn(fp, 'origin')) vec(fp.origin, 'floorplan.origin', 2, -1000, 1000, '，单位为米')
    if (Object.hasOwn(fp, 'rotation')) range(fp.rotation, 'floorplan.rotation', -360, 360, '，单位为度')
    if (Object.hasOwn(fp, 'opacity')) range(fp.opacity, 'floorplan.opacity', 0, 1, '')
    if (Object.hasOwn(fp, 'widthPx')) integer(fp.widthPx, 'floorplan.widthPx', 1, 32768)
    if (Object.hasOwn(fp, 'heightPx')) integer(fp.heightPx, 'floorplan.heightPx', 1, 32768)
  }

  if (v2 && Object.hasOwn(value, 'render')) {
    const cfg = value.render
    fields(cfg, 'render', [], ['backend', 'engine', 'samples', 'resolution', 'denoise', 'colabDriveDir', 'layout', 'hdri', 'hdriStrength','walkQuality','walkMaps','walkSky','facadeMap'])
    if (Object.hasOwn(cfg, 'backend')) choice(cfg.backend, 'render.backend', renderBackends)
    if (Object.hasOwn(cfg, 'engine')) choice(cfg.engine, 'render.engine', ['cycles', 'eevee'])
    if (Object.hasOwn(cfg, 'samples')) integer(cfg.samples, 'render.samples', 1, 4096)
    if (Object.hasOwn(cfg, 'resolution')) {
      list(cfg.resolution, 'render.resolution', 2, 2)
      integer(cfg.resolution[0], 'render.resolution[0]', 128, 7680)
      integer(cfg.resolution[1], 'render.resolution[1]', 128, 7680)
    }
    if (Object.hasOwn(cfg, 'denoise') && typeof cfg.denoise !== 'boolean') {
      fail('render.denoise', '应为布尔值')
    }
    if (Object.hasOwn(cfg,'walkSky')) file(cfg.walkSky,'render.walkSky','hdri')
    if (Object.hasOwn(cfg,'walkQuality')) choice(cfg.walkQuality,'render.walkQuality',['standard','balanced','high'])
    if (Object.hasOwn(cfg,'facadeMap')) {
      const row=cfg.facadeMap,at='render.facadeMap'
      fields(row,at,['light','model','size','range','signature'],[])
      file(row.light,at+'.light','image')
      file(row.model,at+'.model','model')
      if(![1024,2048,4096].includes(row.size)) fail(at+'.size','不支持的光照分辨率')
      range(row.range,at+'.range',.0001,10000,'')
      text(row.signature,at+'.signature',32)
    }
    if (Object.hasOwn(cfg,'walkMaps')) {
      list(cfg.walkMaps,'render.walkMaps',0,128)
      const mapped=new Set()
      for (const [i,row] of cfg.walkMaps.entries()) {
        const at='render.walkMaps['+i+']'
        fields(row,at,['room','light','probe','signature'],['field','bakeSize'])
        if(row.field!==undefined||row.bakeSize!==undefined){
          if(![2048,4096].includes(row.bakeSize)) fail(at,'不支持的光照分辨率')
          file(row.field,at+'.field','image')
        }
        text(row.room,at+'.room',64)
        text(row.signature,at+'.signature',32)
        if (mapped.has(row.room)) fail(at,'重复的光照房间')
        mapped.add(row.room)
        file(row.light,at+'.light','image')
        file(row.probe,at+'.probe','hdri')
      }
    }
    if (Object.hasOwn(cfg, 'hdri')) file(cfg.hdri, 'render.hdri', 'hdri')
    if (Object.hasOwn(cfg, 'hdriStrength')) range(cfg.hdriStrength, 'render.hdriStrength', 0.05, 10, '')
    if (Object.hasOwn(cfg, 'colabDriveDir')) {
      text(cfg.colabDriveDir, 'render.colabDriveDir', 120)
      if (/^[/\\]|\.\.|[<>:"|?*]/.test(cfg.colabDriveDir)) {
        fail('render.colabDriveDir', '应为安全的相对目录名')
      }
    }
    if (Object.hasOwn(cfg, 'layout')) {
      const lay = cfg.layout
      fields(lay, 'render.layout', [], [
        'elevatorX', 'elevatorZ', 'stairDirection', 'elevatorStyle', 'stairStyle',
        'railStyle', 'ledTreads', 'diningAxis', 'tvWallSide', 'stairWell', 'stairTread'
      ])
      if (Object.hasOwn(lay, 'stairWell')) {
        const well = lay.stairWell, at = 'render.layout.stairWell'
        fields(well, at, ['x', 'z', 'width', 'depth'], ['facing'])
        for (const key of ['x', 'z']) range(well[key], at + '.' + key, -1000, 1000)
        range(well.width, at + '.width', 1.4, 12)
        range(well.depth, at + '.depth', 1.4, 12)
        if (well.facing !== undefined) choice(well.facing, at + '.facing', ['east', 'south', 'west', 'north'])
      }
      if (Object.hasOwn(lay, 'elevatorX')) range(lay.elevatorX, 'render.layout.elevatorX', -100, 100, '，单位为米')
      if (Object.hasOwn(lay, 'elevatorZ')) range(lay.elevatorZ, 'render.layout.elevatorZ', -100, 100, '，单位为米')
      if (Object.hasOwn(lay, 'stairDirection')) choice(lay.stairDirection, 'render.layout.stairDirection', ['north-up', 'south-up'])
      if (Object.hasOwn(lay, 'elevatorStyle')) choice(lay.elevatorStyle, 'render.layout.elevatorStyle', ['bronze-cylinder', 'bronze-panel', 'black-cylinder', 'square-glass', 'none'])
      if (Object.hasOwn(lay, 'stairStyle')) choice(lay.stairStyle, 'render.layout.stairStyle', ['curved_smooth', 'curved_glass', 'floating_cantilever', 'straight_l'])
      if (Object.hasOwn(lay, 'stairTread')) choice(lay.stairTread, 'render.layout.stairTread', ['wood', 'marble', 'dark'])
      if (Object.hasOwn(lay, 'railStyle')) choice(lay.railStyle, 'render.layout.railStyle', ['glass_bronze', 'solid_plaster', 'minimal_metal'])
      if (Object.hasOwn(lay, 'ledTreads') && typeof lay.ledTreads !== 'boolean') fail('render.layout.ledTreads', '应为布尔值')
      if (Object.hasOwn(lay, 'diningAxis')) choice(lay.diningAxis, 'render.layout.diningAxis', ['west-facing', 'north-facing'])
      if (Object.hasOwn(lay, 'tvWallSide')) choice(lay.tvWallSide, 'render.layout.tvWallSide', ['west', 'east'])
    }
  }

  const issues = []
  resolveWalls(value, issues)
  const conflict = issues.find(i => !i.reviewOnly)
  if (conflict && !(repair && issues.every(i=>i.reviewOnly || i.text.startsWith('共墙洞口冲突')))) fail('rooms', conflict.text)
  return value
}
