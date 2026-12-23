"""分区配置：读取工作目录（private/photo-studio）里的 house.json。环境变量 SET 选择分区。
rooms: 房间 id → [x0,y0,x1,y1, 地面标高, 净高, 曝光EV, 探针xy]（Blender 坐标），顺序即优先级，先列小房间。各键的含义见 skills/photoreal/SKILL.md。"""
import json,os
HOUSE=json.load(open('house.json',encoding='utf8')); F=HOUSE['zones']; SET=os.environ.get('SET') or next(iter(F)); SD='zones/'+SET+'/'; C=F.get(SET)
ROOT=os.environ.get('RC_ROOT') or os.path.abspath('../..')      # 项目根目录
