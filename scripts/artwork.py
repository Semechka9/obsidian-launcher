"""Render the original voxel landscapes with Blender (blender -b -P scripts/artwork.py)."""
import bpy
import math
import os
import random
import struct
import sys
import zlib
from collections import defaultdict
from pathlib import Path
import numpy as np
from mathutils import Vector

DEST = Path(__file__).resolve().parents[1] / "public" / "art"
DEST.mkdir(parents=True, exist_ok=True)
SCENES = ["amethyst-horizons", "create-workshop", "vanilla-plus", "midnight-survival"]
PALETTES = [
    ("242046", "9675b5", "ffc5ce", "917eac", "64577c", "3b354d", "496271", "2e3e55", "757c8f"),
    ("695a70", "d5a18b", "ffd39b", "a39388", "94844d", "63524d", "788955", "444e39", "8f9a61"),
    ("536faa", "9bc2d7", "f4dfb0", "9baeb6", "8caa58", "68675a", "47794d", "284d42", "67915c"),
    ("0c1536", "384460", "db887c", "6d7288", "53656d", "3e414b", "455968", "283344", "6d7a84"),
]
def rgb(hexcode):
    return np.array([int(hexcode[i:i + 2], 16) / 255 for i in (0, 2, 4)])
def linear(c):
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
def png(file, pixels):
    h, w = pixels.shape[:2]
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))
    raw = b"".join(b"\0" + row.tobytes() for row in pixels)
    file.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 8)) + chunk(b"IEND", b""))
def landscape(kind):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rng = random.Random(628 + kind)
    hi, mid, horizon, haze, turf, rock, foliage, darkleaf, lightleaf = PALETTES[kind]
    groups = defaultdict(lambda: [[], []])
    materials = {}
    scene = bpy.context.scene
    def mat(name, color, emit=0, texture=True):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        tree = m.node_tree
        n, link = tree.nodes.new, tree.links.new
        bs = tree.nodes.get("Principled BSDF")
        bs.inputs["Roughness"].default_value = .84
        base = linear(rgb(color))
        if texture:
            geom = n("ShaderNodeNewGeometry")
            scale = n("ShaderNodeVectorMath"); scale.operation = 'SCALE'; scale.inputs['Scale'].default_value = 7
            link(geom.outputs['Position'], scale.inputs[0])
            cells = n("ShaderNodeVectorMath"); cells.operation = 'FLOOR'; link(scale.outputs[0], cells.inputs[0])
            noise = n("ShaderNodeTexNoise"); noise.inputs['Scale'].default_value = .32
            noise.inputs['Detail'].default_value = 1.7; link(cells.outputs[0], noise.inputs[0])
            ramp = n("ShaderNodeValToRGB")
            low, high = ramp.color_ramp.elements
            low.position, low.color = .2, (*np.clip(base * .52, 0, 1), 1)
            high.position, high.color = .77, (*np.clip(base * 1.55 + .008, 0, 1), 1)
            link(noise.outputs['Fac'], ramp.inputs['Fac']); link(ramp.outputs[0], bs.inputs['Base Color'])
        else:
            bs.inputs['Base Color'].default_value = (*base, 1)
        if emit:
            bs.inputs['Emission Color'].default_value = (*base, 1)
            bs.inputs['Emission Strength'].default_value = emit
        # Aerial perspective keeps the step silhouettes readable in distant terrain.
        path = n("ShaderNodeLightPath"); depth = n("ShaderNodeMapRange")
        depth.inputs['From Min'].default_value = 46; depth.inputs['From Max'].default_value = 178
        depth.inputs['To Max'].default_value = .94; link(path.outputs['Ray Length'], depth.inputs[0])
        fog = n("ShaderNodeEmission"); fog.inputs[0].default_value = (*linear(rgb(haze)), 1)
        viewed=n("ShaderNodeMath"); viewed.operation='MULTIPLY'; link(depth.outputs[0],viewed.inputs[0]); link(path.outputs['Is Camera Ray'],viewed.inputs[1])
        mix = n("ShaderNodeMixShader"); link(viewed.outputs[0], mix.inputs[0]); link(bs.outputs[0], mix.inputs[1])
        link(fog.outputs[0], mix.inputs[2]); link(mix.outputs[0], tree.nodes.get("Material Output").inputs[0])
        materials[name] = m
    for name, col in dict(top=turf, stone=rock, leaves=foliage, leafshade=darkleaf, leaftip=lightleaf,
                          soil="645167" if kind==0 else "695647", bark="514154", masonry="675474" if kind==0 else "78716a",
                          obsidian="312739", corner="524159", slate="575169", snow="b8a6d0" if kind==0 else "cdd9dc",
                          wood="a87951", timber="5f433b", brass="bc8251", copper="9f6044", plaster="c4ac87",
                          sand="b6ae8c", greystone="767583", grass="bb84bb" if kind==0 else lightleaf,
                          blossom="9e67a5", blossomlight="c79ac4", moss="687561", smoke="a299a4").items():
        mat(name,col)
    for name,col,em in [("water","454a75" if kind==0 else ("396d78" if kind<3 else "343857"),.10),
                        ("ripple","cdb6e1" if kind==0 else "b4c4b0",.38),("portal","9e43e9",.95),
                        ("darkportal","7436b3",.58),("pink","d384ff",1.2),("lilac","a371f4",.72),
                        ("crystal","8161d1",.44),("tip","eed2ff",1.0),("amber","ffcc72",2.4),
                        ("windows","f6b06b",1.15),("firefly","ead5fb",2.0)]:
        mat(name,col,em, name not in ("ripple","firefly"))
    water=materials["water"].node_tree.nodes.get("Principled BSDF")
    water.inputs['Metallic'].default_value=.48; water.inputs['Roughness'].default_value=.23
    def box(x,y,z,sx,sy,sz,material,angle=0):
        # Local Z starts at the bottom. Grouping cubes into meshes keeps the scene light.
        v, f = groups[material]; k=len(v)
        a,b=math.cos(angle),math.sin(angle)
        for h in (z,z+sz):
            for u,w in ((-.5,-.5),(.5,-.5),(.5,.5),(-.5,.5)):
                u,w=u*sx,w*sy
                v.append((x+u*a-w*b, y+u*b+w*a, h))
        for face in ((0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)):
            f.append(tuple(k+i for i in face))
    def height(x,y):
        # Broad islands, with an inlet opening toward the viewer.
        right=7.3-math.sqrt(((x-13)*.34)**2+((y-6)*.37)**2)
        left=6.8-math.sqrt(((x+22)*.44)**2+((y+1)*.29)**2)
        rear=3.2+2.5*math.sin(x*.13+y*.10) if y>28 else -8
        land=max(right,left,rear)+.77*math.sin(x*.48)+.65*math.cos(y*.55+x*.21)
        if (x-13)**2/64 + (y-5)**2/34<1: land=6.6
        return max(-1.6,math.floor(land/.75)*.75)
    box(0,80,-.8,520,430,.73,"water")
    for i in range(850):
        x,y=rng.uniform(-64,75),rng.uniform(-31,83)
        if height(x,y)<0:
            box(x,y,-.06,rng.uniform(.3,2.5),rng.uniform(.05,.14),.015,"ripple")
    tile=1.65
    for i in range(-30,34):
        for j in range(-14,36):
            x,y=i*tile,j*tile; h=height(x,y)
            if h<0: continue
            box(x,y,-2.1,tile+.006,tile+.006,h+1.9,"stone")
            box(x,y,h-.32,tile+.014,tile+.014,.35,"top" if h>.5 else ("slate" if kind==0 or kind==3 else "sand"))
            if h>1 and rng.random()<.20 and (x-13)**2+(y-5)**2>60:
                for _ in range(3):
                    box(x+rng.uniform(-.65,.65),y+rng.uniform(-.65,.65),h,.09,.12,rng.uniform(.18,.58),"grass")
    def pine(x,y,z,s,far=False):
        box(x,y,z,.65*s,.68*s,s*6.6,"bark")
        for level,width in enumerate([3.85,3.1,2.45,1.63,.88]):
            h=z+(1.2+level*1.19)*s
            material="leafshade" if level<2 else "leaves" if level<4 else "leaftip"
            box(x,y,h,width*s,width*.72*s,s*1.23,material)
            box(x,y,h+.08*s,width*.68*s,width*s,s*1.19,material)
            if not far and level<3:
                box(x-.25*s,y+.15*s,h+.9*s,width*.86*s,width*.70*s,.45*s,"leaves")
    def birch(x,y,z,s):
        box(x,y,z,.67*s,.72*s,4.1*s,"bark")
        for dx,dy,dz,wx,wy,hh in [(-1,0,2.7,2.8,2.7,1.8),(1.1,.2,3.1,2.7,2.8,1.8),(0,1.3,3.4,3,2.1,1.8),(0,-.7,3.6,3.1,2.2,1.7),(0,0,4.9,2.6,2.6,.95)]:
            box(x+dx*s,y+dy*s,z+dz*s,wx*s,wy*s,hh*s,"blossom" if dz<4 else "blossomlight")
    trees=[]
    for _ in range(720):
        x,y=rng.uniform(-51,54),rng.uniform(-15,62); h=height(x,y)
        near_hero=(-1<y<16 and 5<x<22) or (y<6 and x>7 and x<27)
        if near_hero or h<1 or (y<-7 and x>0) or any((x-xx)**2+(y-yy)**2<11 for xx,yy in trees): continue
        trees.append((x,y))
        size=rng.uniform(.62,1.45)*(1.03 if kind==2 else 1)
        (birch if kind==0 and rng.random()<.45 else pine)(x,y,h,size)
    # Stepped mountains with tiered ledges and snow strata on the far skyline.
    for row in range(2):
        for i in range(-45,45):
            x=i*3.2; y=79+row*29
            h=4+abs(math.sin(i*.22+row*1.5))**3*10+abs(math.sin(i*.49))**5*6 + row*3
            for tier in range(4):
                floor=tier*h*.23
                box(x,y+tier*1.75,floor,3.3,11-tier*1.7,max(1,math.floor(h*.28)),"snow" if tier==3 and h>16 else "greystone")
    def lamp(x,y,z,s=1):
        box(x,y,z,.4*s,.4*s,2.4*s,"timber")
        box(x,y,z+2.2*s,1.1*s,1.1*s,.27*s,"brass")
        box(x,y,z+2.45*s,.7*s,.71*s,.82*s,"amber")
        box(x,y,z+3.24*s,1.03*s,1.03*s,.3*s,"masonry")
    def geode(x,y,z,s):
        for k,(dx,dy,ht,rad,lean) in enumerate([(0,0,3.0,.85,.01),(1,0,1.8,.58,.38),(-.78,.2,2.15,.57,-.36),(.32,-.85,1.13,.49,.16)]):
            # Stepped, tilted, three-tone amethyst shards.
            for j in range(8):
                diameter=rad*(1 if j<4 else (8-j)/4)*s
                box(x+dx*s+j*lean*s*.24,y+dy*s+j*.023*s,z+j*ht*s/8,
                    diameter,diameter*.85,ht*s/8+.025,"crystal" if j<2 else "lilac" if j<5 else "pink" if j<7 else "tip",.18*k)
    x,y=13,5
    z=height(x,y)+.06
    for j in range(6):
        box(x,y-5-j*.95,z-j*.44,4.5+j*.18,1.4,.55,"masonry")
    for xx in (x-4.5,x+4.5): lamp(xx,y-3,z,1)
    if kind==0:
        # Ruined obsidian gateway built from individual, irregular masonry blocks.
        box(x,y,z,10.5,6.7,.7,"slate"); box(x,y,z+.68,8.9,5.2,.57,"masonry")
        z+=1.25
        u=1.28
        for i in range(-3,4):
            for j in range(9):
                if abs(i)==3 or j in (0,8):
                    box(x+i*u,y,z+j*u,u-.024,1.72,u-.026, "corner" if (i+j)%5==0 else "obsidian")
        for side in (-1,1):
            for j in range(6):
                box(x+side*4.15*u,y+.24,z+j*u,u-.03,2.08,u-.02,"masonry" if j%3==0 else "slate")
            box(x+side*4.15*u,y+.2,z+5.9*u,1.65,2.35,.57,"corner")
            geode(x+side*4.15*u,y+.2,z+6.4*u,.66)
        for i in range(-3,4): box(x+i*u,y,z+9*u,u,2,.35,"corner")
        box(x,y,z+u,5*u,.33,7*u,"portal")
        for ix in range(26):
            for iy in range(36):
                px,py=(ix-12.5)/13,(iy-17.5)/18
                radius=math.sqrt((px-.12)**2+(py+.16)**2)
                swirl=math.sin(radius*17-math.atan2(py+.16,px-.12)*2+.7*math.sin(px*7))
                if swirl>.77 or swirl<-.79:
                    box(x+px*2.5*u,y-.183,z+u+(iy+.05)*7*u/36,5*u/26+.008,.022,7*u/36+.008,
                        "lilac" if swirl>.77 else "darkportal")
        for _ in range(68):
            xx=x+rng.uniform(-3.05,3.05); zz=z+rng.uniform(1.36,10.02); w=rng.uniform(.08,.44)
            box(xx,y-.19,zz,w,.04,rng.uniform(.07,.25),rng.choice(["pink","darkportal","lilac"]))
        for xx,yy,s in [(6,-1,1.5),(20,.3,1.85),(24,4,2.0),(8.2,7,1.7),(17,9,1),(3,12,1.4),(-16,2,1.3),(27,10,2.85),(12,-7,.78)]:
            geode(xx,yy,height(xx,yy)+.08,s)
        for xx,yy in [(x-4.3,y-.9),(x+3.9,y-.95),(x+2.6,y-1.02)]:
            for j in range(rng.randrange(4,9)):
                box(xx+rng.choice([0,.25,-.25]),yy,z+9*u-j*.34,.41,.34,.38,"moss")
        for _ in range(41):
            xx=x+rng.uniform(-7.4,7.4); yy=y+rng.uniform(-4,2); zz=z+rng.uniform(0,11)
            s=rng.uniform(.028,.105); box(xx,yy,zz,s,s,s,"firefly")
    def cottage(x,y,z,s=1,roof="copper"):
        box(x,y,z,6*s,4.4*s,3.4*s,"plaster")
        for xx in (-2.8,0,2.8):
            box(x+xx*s,y-2.25*s,z,.23*s,.17*s,3.35*s,"timber")
        for xx in (-1.5,1.5): box(x+xx*s,y-2.33*s,z+1.18*s,.78*s,.14*s,1.09*s,"windows")
        for j in range(5):
            box(x,y,z+(3.15+j*.44)*s,6.75*s,(5.45-j*.95)*s,.48*s,roof)
        box(x+1.9*s,y+.6*s,z+4.25*s,.72*s,.83*s,1.85*s,"masonry")
    if kind==1:
        cottage(x-4,y,z,1.7); cottage(x+3.5,y+4,z,1.34)
        for j in range(8):
            box(x+2,y-2,z+j*1.08,4.9-j*.22,4.5-j*.19,1.1,"plaster" if j%3 else "timber")
        for j in range(4): box(x+2,y-2,z+8.5+j*.48,4.3-j,4.3-j,.52,"copper")
        cx,cy,cz=x+2,y-4.45,z+7.3
        for blade in range(4):
            a=blade*math.pi/2+.48
            for j in range(1,11):
                xx=cx+math.cos(a)*j*.47; zz=cz+math.sin(a)*j*.47
                box(xx,cy,zz,.52,.32,.52,"wood")
                if j>3:
                    for k in (1,2):
                        box(xx-math.sin(a)*k*.42,cy+.03,zz+math.cos(a)*k*.42,.52,.26,.52,"plaster")
        box(cx,cy-.1,cz,1.25,1,1.25,"brass")
        for k in range(8):
            box(x-6.8,y+1,z+k*1.3,1.55,1.55,1.28,"copper" if k in (0,5,7) else "masonry")
        for k in range(6):
            s=.55+k*.14
            box(x-6.8-k*.44,y+1+k*.16,z+10.8+k*.83,s,s,s*.72,"smoke")
        for j in range(6):
            box(x-6+j*.75,y-3.9,z+.2,.3,.3,2.6,"timber")
        box(x-4.1,y-3.9,z+1.8,4,.2,.22,"wood")
        for xx,yy in [(-21,3),(-16,8),(4,22)]: cottage(xx,yy,height(xx,yy),.94)
    if kind==2:
        cottage(x+1,y,z,1.1,"slate"); cottage(x-5,y+5,z,.79,"wood")
        for xx,yy,s in [(8,8,1.45),(19,7,1.6),(21,2,1.15),(4,7,1.1),(-17,0,1.35),(13,14,1.3)]: pine(xx,yy,height(xx,yy),s)
        for i in range(15): box(-2+i*.92,-4,1.54,1,2.1,.38,"wood")
        for i in (0,5,10,14): box(-2+i*.92,-4.9,-.6,.35,.35,3.3,"timber")
    if kind==3:
        cottage(x-1,y,z,1.55,"slate")
        for xx, yy, hh in [(x-4.8,y-2,8),(x+3.2,y-1,11),(x+.8,y+3,9)]:
            box(xx,yy,z,3.1,3.1,hh,"masonry")
            for j in range(5): box(xx,yy,z+hh+j*.67,4.4-j*.83,4.4-j*.83,.75,"slate")
            for h in [2.4,hh-2.1]: box(xx,yy-1.56,z+h,.55,.08,1.35,"windows")
    for name,(verts,faces) in groups.items():
        mesh=bpy.data.meshes.new(name); mesh.from_pydata(verts,[],faces); mesh.update()
        ob=bpy.data.objects.new(name,mesh); scene.collection.objects.link(ob); ob.data.materials.append(materials[name])
    cameras=[((30,-50,21),(1,5,10)),((35,-40,15),(2,6,9)),((-30,-42,19),(0,9,7)),((29,-48,17),(1,6,10))]
    location,aim=cameras[kind]
    bpy.ops.object.camera_add(location=location)
    cam=bpy.context.object; target=Vector(aim); cam.rotation_euler=(target-cam.location).to_track_quat('-Z','Y').to_euler()
    cam.data.lens=32; cam.data.clip_end=350; scene.camera=cam
    world=bpy.data.worlds.new("Sky fill"); world.use_nodes=True
    world.node_tree.nodes['Background'].inputs[0].default_value=(*linear(rgb("ac9ed7" if kind==0 else "c5c6cf")),1)
    world.node_tree.nodes['Background'].inputs[1].default_value=.72 if kind!=3 else .31; scene.world=world
    bpy.ops.object.light_add(type='SUN',location=(-25,7,22))
    sun=bpy.context.object; sun.rotation_euler=(Vector((0,3,0))-sun.location).to_track_quat('-Z','Y').to_euler()
    sun.data.energy=[3.0,3.6,3.3,1.65][kind]; sun.data.angle=.16
    sun.data.color=(*rgb(["f5d7ff","ffe0ab","ffefd1","d2c3ec"][kind]),)
    if kind==0:
        bpy.ops.object.light_add(type='AREA',location=(13,2,11))
        light=bpy.context.object; light.rotation_euler=(Vector((13,-5,3))-light.location).to_track_quat('-Z','Y').to_euler()
        light.data.energy=700; light.data.color=(.64,.17,1); light.data.shape='DISK'; light.data.size=9
    scene.render.engine='CYCLES'; scene.cycles.samples=10; scene.cycles.use_denoising=True
    scene.cycles.max_bounces=3
    scene.render.resolution_x=1440 if kind==0 else 1120; scene.render.resolution_y=650 if kind==0 else 550
    scene.render.resolution_percentage=100; scene.render.film_transparent=True
    scene.view_settings.view_transform='Standard'; scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGBA'
    temp=DEST/("." + SCENES[kind] + "-render.png"); scene.render.filepath=str(temp); bpy.ops.render.render(write_still=True)
    im=bpy.data.images.load(str(temp)); w,h=im.size
    data=np.empty(w*h*4,dtype=np.float32); im.pixels.foreach_get(data)
    data=data.reshape(h,w,4)[::-1].copy()
    fg=np.clip(data[:,:,:3],0,1)
    fg=np.where(fg<=.0031308,12.92*fg,1.055*fg**(1/2.4)-.055)
    fg = np.clip((fg - .058) / .942, 0, 1) ** (1.39 if kind in (0,3) else 1.19)
    luminance=fg @ np.array([.21,.72,.07])
    fg=np.clip(luminance[:,:,None]+(fg-luminance[:,:,None])*(1.32 if kind==0 else 1.16),0,1)
    xx=np.arange(w)[None,:,None]/w; yy=np.arange(h)[:,None,None]/h
    top,middle,bottom=rgb(hi),rgb(mid),rgb(horizon)
    blend=np.clip(yy/.52,0,1)**.83; sky=top+(middle-top)*blend+np.zeros_like(xx)
    glow=np.exp(-((xx-.79)/.36)**2-((yy-.39)/.32)**2)
    sky=sky*(1-.66*glow)+bottom*.66*glow
    for _ in range(140 if kind in (0,3) else 0):
        a,b=rng.randrange(w),rng.randrange(max(2,int(h*.47))); s=rng.choice([1,1,1,2])
        sky[b:b+s,a:a+s]=sky[b:b+s,a:a+s]*.43+np.array([.9,.84,1])*.57
    if kind in (0,3):
        mx,my=int(w*(.84 if kind==0 else .74)),int(h*.124); rad=int(h*(.033 if kind==0 else .058))
        disk=((np.arange(w)[None,:]-mx)//3*3)**2+((np.arange(h)[:,None]-my)//3*3)**2 < rad**2
        sky[disk]=rgb('ecd2fb' if kind==0 else 'ffb691')
    for _ in range(22):
        a,b=rng.randrange(w),rng.randrange(max(2,int(h*.38))); width=rng.randrange(25,130)
        tint=rgb('c5b1d3' if kind==0 or kind==3 else 'ffebd2')
        for j in range(rng.randint(2,4)):
            start=a+rng.randrange(-15,16); end=min(w,start+width); start=max(0,start)
            if end>start: sky[b+j*2:b+j*2+2,start:end]=sky[b+j*2:b+j*2+2,start:end]*.88+tint*.12
    final=fg*data[:,:,3:4]+np.clip(sky,0,1)*(1-data[:,:,3:4])
    png(DEST/(SCENES[kind]+".png"),(np.clip(final,0,1)*255+.5).astype(np.uint8))
    bpy.data.images.remove(im); temp.unlink(missing_ok=True)
    print("Rendered",SCENES[kind],flush=True)

requested=sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else SCENES
for name in requested: landscape(SCENES.index(name))
