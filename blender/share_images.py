"""分享包贴图转 WebP。用法：blender -b --factory-startup --python share_images.py -- 清单.json
清单每项为 {"from":原图,"to":目标,"quality":质量}。转不了的跳过，由调用方继续用原图。"""
import json,sys
import OpenImageIO as oiio
for job in json.load(open(sys.argv[sys.argv.index('--')+1],encoding='utf-8')):
    image=oiio.ImageBuf(job['from'])
    if image.has_error: continue
    n=image.nchannels
    if n<3: image=oiio.ImageBufAlgo.channels(image,(0,0,0) if n==1 else (0,0,0,1),('R','G','B') if n==1 else ('R','G','B','A'))
    image.specmod().attribute('Compression','webp:%d'%job['quality'])
    # 只换编码，不做颜色转换。
    image.set_write_format('uint8')
    if not image.write(job['to']): print('跳过',job['from'],image.geterror())
