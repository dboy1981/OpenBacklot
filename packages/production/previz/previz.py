"""按一份 JSON 描述在 Blender 里搭白模、排动作和机位，渲出给视频模型看的参考片。

用法（Blender 4.2 及以上，后台运行，不开界面）：
  Blender -b -P previz.py -- 描述.json 输出目录 [--still 0,1.5,3]
不带 --still 时渲 previz.mp4；带上时只渲这几秒的静帧（still-<秒>.jpg），用来先核对站位。
渲好的 MP4 用开放片场 attach_media 的 previz_video 用途挂到镜头上。写法见技能「白模预演」。

坐标：x 向右（东），y 向里（北），z 向上，单位米。人物脚底在 at 点，facing 是脸朝的角度（0 为 +x，90 为 +y）。

描述的结构（只列用得到的键）：
{
  "fps": 24, "seconds": 6, "size": [720, 1280],
  "sky": [0.66, 0.70, 0.74], "sun": {"elevation": 28, "azimuth": 110, "energy": 3},
  "objects": [
    {"name": "雪地", "kind": "box", "at": [0, 0, -0.25], "size": [30, 26, 0.5], "color": "snow"},
    {"name": "石柱", "kind": "rod", "from": [3, 1.5, 1.8], "to": [3, 1.5, 8], "radius": 0.6, "color": "white"},
    {"name": "台阶", "kind": "stairs", "at": [2.4, 0, 0], "steps": 9, "depth": 0.32, "rise": 0.2, "width": 5, "color": "jade"},
    {"name": "庚辰", "kind": "figure", "at": [0, 0, 0], "facing": 180, "height": 1.85, "body": "white", "trim": "gold",
     "keys": [{"t": 2.2, "at": [0.15, 0, 0]}, {"t": 3.4, "at": [2.2, 0, 0], "lean": 13}]},
    {"name": "黑虎", "kind": "ball", "at": [-2, 0, 2], "radius": 1, "scale": [2.2, 1, 1], "color": "ink",
     "keys": [{"t": 0, "at": [-3, 0, 3]}, {"t": 0.4, "at": [-1.2, 0, 1.6]}]}
  ],
  "cameras": [
    {"name": "石台侧面", "from": 0, "at": [-4.6, -13.5, 2.2], "look": [1.2, 0, 2.9], "lens": 50},
    {"name": "崖口反打", "from": 4, "at": [-6.6, -0.8, 1.6], "look": [-10, 0, 1.55], "lens": 85}
  ]
}
kind 可选 box、ball、rod、cone、stairs、figure、group（空物体，只用来带着别的物体一起动）、
point（看不见的点，当手、脚等关节用，可以单独排动作）、link（一根连着两个物体的杆，两头跟着它们走，
写 from、to 两个物体名，适合手臂、绳子：手的 point 动了，手臂跟着伸缩）。
趴着、吊着的人用 group 加 box、ball、point、link 自己拼，参见技能「白模预演」。
同一场景的多个镜头可以共用一份场景描述：在镜头描述里写 "include": ["悬崖平台.json"]（路径相对镜头描述所在目录），
场景文件里放 objects（地面、崖壁、地标等不动的东西）和 sky、sun；镜头描述只写人物、动作和机位，同名的键以镜头描述为准。
机位也可以写 keys：[{"t": 0, "at": [...], "look": [...], "lens": 80}, {"t": 4, "at": [...]}]，做推拉摇移。
任何物体都可以写 parent（父物体的 name）和 keys；keys 里可写 at、rot（角度）、scale、lean（figure 的前后倾角）、hide（true 时缩到看不见）。
color 可写预置名（snow、rock、jade、white、gold、ink、red、dark、skin、stele、glow、cloud）或 [r, g, b]。
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

COLORS = {
    'snow': (0.93, 0.94, 0.95), 'rock': (0.25, 0.28, 0.30), 'jade': (0.86, 0.87, 0.84), 'white': (0.97, 0.97, 0.95),
    'gold': (0.85, 0.62, 0.12), 'ink': (0.05, 0.05, 0.06), 'red': (0.80, 0.12, 0.06), 'dark': (0.16, 0.15, 0.15),
    'skin': (0.82, 0.68, 0.56), 'stele': (0.33, 0.42, 0.40), 'glow': (1.0, 1.0, 0.92), 'cloud': (0.88, 0.89, 0.90),
}


def parse_args(argv):
    args = argv[argv.index('--') + 1:] if '--' in argv else []
    if len(args) < 2:
        raise SystemExit('用法：Blender -b -P previz.py -- 描述.json 输出目录 [--still 0,1.5,3]')
    stills = None
    if '--still' in args:
        stills = [float(x) for x in args[args.index('--still') + 1].split(',')]
    return args[0], args[1], stills


class Builder:
    def __init__(self, spec):
        self.spec = spec
        self.fps = int(spec.get('fps', 24))
        self.materials = {}
        self.objects = {}
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.scene = bpy.context.scene

    def frame(self, seconds):
        return round(seconds * self.fps) + 1

    def material(self, color):
        rgb = tuple(COLORS[color]) if isinstance(color, str) else tuple(color)
        key = rgb
        if key not in self.materials:
            m = bpy.data.materials.new(str(color))
            m.diffuse_color = (*rgb, 1)
            m.use_nodes = True
            bsdf = m.node_tree.nodes.get('Principled BSDF')
            bsdf.inputs['Base Color'].default_value = (*rgb, 1)
            bsdf.inputs['Roughness'].default_value = 0.9
            self.materials[key] = m
        return self.materials[key]

    def finish(self, obj, name, color, parent=None):
        obj.name = name
        if color is not None and obj.data is not None:
            obj.data.materials.append(self.material(color))
        if parent is not None:
            obj.parent = parent
        return obj

    def box(self, name, at, size, color, parent=None):
        bpy.ops.mesh.primitive_cube_add(location=at)
        o = bpy.context.object
        o.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
        return self.finish(o, name, color, parent)

    def ball(self, name, at, radius, color, parent=None, scale=(1, 1, 1)):
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=radius, location=at)
        o = bpy.context.object
        o.scale = scale
        return self.finish(o, name, color, parent)

    def rod(self, name, start, end, radius, color, parent=None, cone=False):
        a, b = Vector(start), Vector(end)
        d = b - a
        if cone:
            bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=radius, radius2=0, depth=d.length, location=(a + b) / 2)
        else:
            bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=radius, depth=d.length, location=(a + b) / 2)
        o = bpy.context.object
        o.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
        return self.finish(o, name, color, parent)

    def empty(self, name, at=(0, 0, 0), parent=None):
        o = bpy.data.objects.new(name, None)
        o.location = at
        self.scene.collection.objects.link(o)
        if parent is not None:
            o.parent = parent
        return o

    def link(self, item):
        """一根两头分别跟着 from、to 两个物体的杆：杆沿自身 Y 轴，长 1 米，根部在原点，靠约束拉到位。"""
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=item.get('radius', 0.06), depth=1, location=(0, 0, 0))
        o = bpy.context.object
        for v in o.data.vertices:
            v.co = Vector((v.co.x, v.co.z + 0.5, v.co.y))
        self.finish(o, item['name'], item.get('color', 'white'))
        follow = o.constraints.new('COPY_LOCATION')
        follow.target = self.objects[item['from']]
        stretch = o.constraints.new('STRETCH_TO')
        stretch.target = self.objects[item['to']]
        stretch.rest_length = 1.0
        stretch.volume = 'NO_VOLUME'
        return o

    def stairs(self, item, parent):
        root = self.empty(item['name'], item.get('at', (0, 0, 0)), parent)
        depth, rise, width = item.get('depth', 0.32), item.get('rise', 0.2), item.get('width', 4)
        for i in range(int(item.get('steps', 9))):
            h = rise * (i + 1)
            self.box(f"{item['name']}{i + 1}", (depth * (i + 0.5), 0, h / 2), (depth, width, h), item.get('color', 'jade'), root)
        return root

    def figure(self, item, parent):
        """站立的人形：脚底在原点，正面朝 +x，整体按 facing 转向。颜色分衣、饰、皮肤三样，够模型认出谁是谁。"""
        root = self.empty(item['name'], item.get('at', (0, 0, 0)), parent)
        root.rotation_euler = (0, 0, math.radians(item.get('facing', 0)))
        k = item.get('height', 1.8) / 1.8
        body, trim, skin, legs = item.get('body', 'white'), item.get('trim', 'gold'), item.get('skin', 'skin'), item.get('legs', 'ink')
        torso = self.empty(item['name'] + '·上身', (0, 0, 0.92 * k), root)   # 绕胯转，lean 就是上身前后倾
        n = item['name']
        self.rod(n + '·左腿', (0.18 * k, -0.12 * k, 0), (0.05 * k, -0.12 * k, 0.92 * k), 0.10 * k, legs, root)
        self.rod(n + '·右腿', (-0.2 * k, 0.12 * k, 0), (-0.05 * k, 0.12 * k, 0.92 * k), 0.10 * k, legs, root)
        self.box(n + '·身', (0, 0, 0.30 * k), (0.34 * k, 0.50 * k, 0.62 * k), body, torso)
        self.box(n + '·甲', (0.03 * k, 0, 0.38 * k), (0.36 * k, 0.46 * k, 0.32 * k), trim, torso)
        self.ball(n + '·头', (0.02 * k, 0, 0.76 * k), 0.13 * k, skin, torso)
        self.rod(n + '·鼻', (0.12 * k, 0, 0.76 * k), (0.24 * k, 0, 0.76 * k), 0.04 * k, skin, torso, cone=True)
        for side in (-1, 1):
            self.rod(f'{n}·臂{side}', (0, side * 0.27 * k, 0.52 * k), (0.40 * k, side * 0.40 * k, 0.40 * k), 0.06 * k, body, torso)
        for extra in item.get('carry', []):   # 手里的东西，坐标相对上身
            self.build(extra, torso)
        root['torso'] = torso.name
        return root

    def build(self, item, parent=None):
        if isinstance(parent, str):
            parent = self.objects[parent]
        if item.get('parent'):
            parent = self.objects[item['parent']]
        kind, color = item.get('kind', 'box'), item.get('color', 'white')
        at = item.get('at', (0, 0, 0))
        if kind == 'box':
            o = self.box(item['name'], at, item['size'], color, parent)
        elif kind == 'ball':
            o = self.ball(item['name'], at, item.get('radius', 0.5), color, parent, item.get('scale', (1, 1, 1)))
        elif kind in ('rod', 'cone'):
            o = self.rod(item['name'], item['from'], item['to'], item.get('radius', 0.1), color, parent, cone=kind == 'cone')
        elif kind == 'stairs':
            o = self.stairs(item, parent)
        elif kind == 'figure':
            o = self.figure(item, parent)
        elif kind in ('group', 'point'):
            o = self.empty(item['name'], at, parent)
        elif kind == 'link':
            o = self.link(item)
        else:
            raise SystemExit(f"{item['name']} 的 kind 不认识：{kind}")
        if 'rot' in item and kind not in ('rod', 'cone', 'figure'):
            o.rotation_euler = tuple(math.radians(a) for a in item['rot'])
        self.objects[item['name']] = o
        for child in item.get('children', []):
            self.build(child, o)
        return o

    def animate(self, item):
        o = self.objects[item['name']]
        keys = item.get('keys', [])
        if not keys:
            return
        torso = bpy.data.objects.get(o.get('torso')) if 'torso' in o else None
        base_scale = tuple(o.scale)
        # 第 0 秒先记下初始状态，后面的 key 才有起点
        start = {'t': 0, 'at': list(o.location), 'lean': item.get('lean', 0)}
        if 'rot' in item:
            start['rot'] = item['rot']
        if 'facing' in item:
            start['facing'] = item['facing']
        for key in ([start] if keys[0]['t'] > 0 else []) + keys:
            f = self.frame(key['t'])
            if 'at' in key:
                o.location = key['at']
                o.keyframe_insert('location', frame=f)
            if 'facing' in key:
                o.rotation_euler = (0, 0, math.radians(key['facing']))
                o.keyframe_insert('rotation_euler', frame=f)
            if 'rot' in key:
                o.rotation_euler = tuple(math.radians(a) for a in key['rot'])
                o.keyframe_insert('rotation_euler', frame=f)
            if 'scale' in key or 'hide' in key:
                o.scale = (0.001, 0.001, 0.001) if key.get('hide') else tuple(key.get('scale', base_scale))
                o.keyframe_insert('scale', frame=f)
            if 'lean' in key and torso is not None:
                torso.rotation_euler = (0, math.radians(key['lean']), 0)
                torso.keyframe_insert('rotation_euler', frame=f)

    def cameras(self):
        cams = self.spec.get('cameras') or []
        if not cams:
            raise SystemExit('至少要有一个机位（cameras）')
        for item in cams:
            data = bpy.data.cameras.new(item['name'])
            data.lens = item.get('lens', 50)
            data.sensor_fit = 'VERTICAL'
            data.sensor_height = 36
            cam = bpy.data.objects.new(item['name'], data)
            cam.location = item['at']
            self.scene.collection.objects.link(cam)
            aim = self.empty(item['name'] + '·看向', item['look'])
            track = cam.constraints.new('TRACK_TO')
            track.target = aim
            track.track_axis = 'TRACK_NEGATIVE_Z'
            track.up_axis = 'UP_Y'
            # 物理景深（DoF）：按焦段与 f-stop 真实模拟电影浅景深虚化
            dof_spec = item.get('dof')
            if isinstance(dof_spec, dict):
                data.dof.use_dof = True
                data.dof.aperture_fstop = float(dof_spec.get('fstop', 2.8))
                target_name = dof_spec.get('focus_target')
                if target_name and target_name in self.objects:
                    data.dof.focus_object = self.objects[target_name]
                elif 'focus_distance' in dof_spec:
                    data.dof.focus_distance = float(dof_spec['focus_distance'])
                else:
                    data.dof.focus_object = aim
            for key in item.get('keys', []):
                f = self.frame(key['t'])
                if 'at' in key:
                    cam.location = key['at']
                    cam.keyframe_insert('location', frame=f)
                if 'look' in key:
                    aim.location = key['look']
                    aim.keyframe_insert('location', frame=f)
                if 'lens' in key:
                    data.lens = key['lens']
                    data.keyframe_insert('lens', frame=f)
            # 确定性手持呼吸微晃（Handheld）：无随机噪声，按张力频率输出可复现有机晃动
            hh = item.get('handheld')
            if isinstance(hh, dict) and float(hh.get('strength', 0)) > 0:
                strength = min(0.25, max(0.005, float(hh.get('strength', 0.035))))
                freq = min(3.0, max(0.3, float(hh.get('freq', 1.1))))
                base_at = Vector(item['at'])
                total_sec = float(self.spec.get('seconds', 5))
                step_sec = 0.25
                t = 0.0
                while t <= total_sec + 1e-4:
                    f = self.frame(t)
                    dx = strength * math.sin(2 * math.pi * freq * t)
                    dz = strength * 0.7 * math.sin(2 * math.pi * (freq * 0.67) * t + 0.9)
                    cam.location = (base_at.x + dx, base_at.y, base_at.z + dz)
                    cam.keyframe_insert('location', frame=f)
                    t += step_sec
            marker = self.scene.timeline_markers.new(item['name'], frame=self.frame(item.get('from', 0)))
            marker.camera = cam
            if item.get('from', 0) == 0:
                self.scene.camera = cam
        if self.scene.camera is None:
            self.scene.camera = self.scene.objects[cams[0]['name']]

    def light(self):
        world = bpy.data.worlds.new('天色')
        world.use_nodes = True
        bg = world.node_tree.nodes['Background']
        rig = self.spec.get('lighting_rig')
        ratio_map = {'2:1': (3.0, 1.5, 0.75), '4:1': (3.6, 0.9, 0.48), '8:1': (4.2, 0.52, 0.22), '16:1': (5.0, 0.28, 0.10)}
        if isinstance(rig, dict):
            ratio_key = str(rig.get('key_to_fill', '4:1'))
            key_e, fill_e, sky_e = ratio_map.get(ratio_key, (3.6, 0.9, 0.48))
            bg.inputs[0].default_value = (*self.spec.get('sky', (0.18, 0.24, 0.32)), 1)
            bg.inputs[1].default_value = float(rig.get('sky_energy', sky_e))
            self.scene.world = world
            # 主光（Key）
            key_data = bpy.data.lights.new('主光Key', 'SUN')
            key_data.energy = float(rig.get('key_energy', key_e))
            key_data.color = tuple(rig.get('key_color', (1.0, 0.92, 0.80)))
            key_obj = bpy.data.objects.new('主光Key', key_data)
            key_az = float(rig.get('key_azimuth', 125))
            key_el = float(rig.get('key_elevation', 32))
            key_obj.rotation_euler = (math.radians(90 - key_el), 0, math.radians(key_az))
            self.scene.collection.objects.link(key_obj)
            # 辅光（Fill，对侧柔光，按光比压低）
            fill_data = bpy.data.lights.new('辅光Fill', 'SUN')
            fill_data.energy = float(rig.get('fill_energy', fill_e))
            fill_data.color = tuple(rig.get('fill_color', (0.68, 0.80, 1.0)))
            fill_obj = bpy.data.objects.new('辅光Fill', fill_data)
            fill_obj.rotation_euler = (math.radians(90 - max(15, key_el - 8)), 0, math.radians((key_az + 160) % 360))
            self.scene.collection.objects.link(fill_obj)
            # 轮廓逆光（Rim，将人物与暗背景分离）
            rim_energy = float(rig.get('rim_energy', 1.8 if ratio_key in ('8:1', '16:1') else 1.0))
            if rim_energy > 0:
                rim_data = bpy.data.lights.new('轮廓光Rim', 'SUN')
                rim_data.energy = rim_energy
                rim_data.color = tuple(rig.get('rim_color', (0.95, 0.96, 1.0)))
                rim_obj = bpy.data.objects.new('轮廓光Rim', rim_data)
                rim_obj.rotation_euler = (math.radians(90 - 22), 0, math.radians((key_az + 210) % 360))
                self.scene.collection.objects.link(rim_obj)
            return
        bg.inputs[0].default_value = (*self.spec.get('sky', (0.66, 0.70, 0.74)), 1)
        bg.inputs[1].default_value = 0.9
        self.scene.world = world
        sun_spec = self.spec.get('sun', {})
        sun = bpy.data.objects.new('太阳', bpy.data.lights.new('太阳', 'SUN'))
        sun.data.energy = sun_spec.get('energy', 3)
        sun.rotation_euler = (math.radians(90 - sun_spec.get('elevation', 35)), 0, math.radians(sun_spec.get('azimuth', 110)))
        self.scene.collection.objects.link(sun)

    def run(self, out, stills):
        spec = self.spec
        width, height = spec.get('size', (720, 1280))
        self.scene.render.resolution_x, self.scene.render.resolution_y = width, height
        self.scene.render.resolution_percentage = 100
        self.scene.render.fps = self.fps
        self.scene.frame_start, self.scene.frame_end = 1, round(spec['seconds'] * self.fps)
        # 先搭实物，最后搭 link：它的两头要先存在
        for item in spec['objects']:
            if item.get('kind') != 'link':
                self.build(item)
        for item in spec['objects']:
            if item.get('kind') == 'link':
                self.build(item)
        def walk(items):
            for item in items:
                yield item
                yield from walk(item.get('children', []) + item.get('carry', []))
        for item in walk(spec['objects']):
            self.animate(item)
        for action in bpy.data.actions:
            for curve in getattr(action, 'fcurves', []):
                for point in curve.keyframe_points:
                    point.interpolation = 'BEZIER'
        self.cameras()
        self.light()
        self.scene.render.engine = 'BLENDER_EEVEE_NEXT'
        if hasattr(self.scene.eevee, 'taa_render_samples'):
            self.scene.eevee.taa_render_samples = 4
        self.scene.view_settings.view_transform = 'Standard'
        if stills:
            self.scene.render.image_settings.file_format = 'JPEG'
            for t in stills:
                self.scene.frame_set(self.frame(t))
                self.scene.render.filepath = f'{out}/still-{t:.1f}.jpg'
                bpy.ops.render.render(write_still=True)
            return
        r = self.scene.render
        r.image_settings.file_format = 'FFMPEG'
        r.ffmpeg.format = 'MPEG4'
        r.ffmpeg.codec = 'H264'
        r.ffmpeg.constant_rate_factor = 'HIGH'
        r.ffmpeg.audio_codec = 'NONE'
        r.filepath = f'{out}/previz.mp4'
        bpy.ops.render.render(animation=True)


def load_spec(spec_file):
    """读镜头描述，把 include 的场景文件并进来：场景里的物体排在前面，sky、sun 等以镜头描述为准。"""
    with open(spec_file, encoding='utf-8') as fh:
        spec = json.load(fh)
    base = os.path.dirname(os.path.abspath(spec_file))
    objects = []
    merged = {}
    for name in spec.pop('include', []):
        scene = load_spec(os.path.join(base, name))
        objects += scene.pop('objects', [])
        merged.update(scene)
    merged.update({k: v for k, v in spec.items() if k != 'objects'})
    merged['objects'] = objects + spec.get('objects', [])
    names = [o['name'] for o in merged['objects']]
    dup = sorted({n for n in names if names.count(n) > 1})
    if dup:
        raise SystemExit('场景文件和镜头描述里有重名的物体：' + '、'.join(dup))
    return merged


if __name__ == '__main__':
    spec_file, out_dir, still_times = parse_args(sys.argv)
    os.makedirs(out_dir, exist_ok=True)
    Builder(load_spec(spec_file)).run(out_dir, still_times)
