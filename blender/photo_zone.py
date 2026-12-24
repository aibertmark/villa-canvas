"""分区配置：读取工作目录（private/photo-studio）里的 house.json。环境变量 SET 选择分区。
rooms: 房间 id → [x0,y0,x1,y1, 地面标高, 净高, 曝光EV, 探针xy]（Blender 坐标），顺序即优先级，先列小房间。各键的含义见 skills/photoreal/SKILL.md。"""
import json,os
HOUSE=json.load(open('house.json',encoding='utf8')); F=HOUSE['zones']; SET=os.environ.get('SET') or next(iter(F)); SD='zones/'+SET+'/'; C=F.get(SET)
# 太阳方向 [方位角, 高度角]（度，方位角从平面正上方起顺时针）。SUN 是不开日照时的固定方向；SUNS 是要烘焙反弹光的方向，网页按当时的太阳位置在它们之间过渡
SUN=HOUSE.get('sun',[220,24]); SUNS=[SUN]+[s for s in HOUSE.get('suns',[[70,14],[105,14],[140,18],[180,33],[255,14],[290,14],[100,42],[145,50],[215,50],[260,42],[180,78]]) if s!=SUN]
ROOT=os.environ.get('RC_ROOT') or os.path.abspath('../..')      # 项目根目录
