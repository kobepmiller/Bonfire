"""Rasterize the sample terminal output with Menlo, for the release preview."""
from PIL import Image
from pathlib import Path
import json, sys, subprocess
root=Path(__file__).resolve().parents[1]

def render(f):
    data=f.readline()
    if not data: return
    obj=json.loads(data)
    w,h=obj['w'],obj['h']
    scene=Image.frombytes('RGB',(w,h),f.read(w*h*4),'raw','BGRX')
    return scene.resize((w*2,h*2),Image.Resampling.NEAREST)

with subprocess.Popen(['node','tools/preview.mjs']+sys.argv[1:],cwd=root,stdout=subprocess.PIPE) as proc:
    im=render(proc.stdout)
    name=next((flag[2:].capitalize() for flag in ('--sessions','--help','--embers') if flag in sys.argv),'Bonfire')
    im.save(root/'dist'/(name+'.png'))
    if '--animate' in sys.argv:
        def frames():
            while im:=render(proc.stdout):
                yield im
        im.save(root/'dist'/'Bonfire.webp',save_all=True,append_images=frames(),duration=67,loop=0,quality=78,method=1)
