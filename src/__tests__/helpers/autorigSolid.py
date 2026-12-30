"""Checks of the Auto Rigger's handling of layered clothing, run in Blender:
blender --background --factory-startup --python-exit-code 3 --python autorigSolid.py -- autorig.py"""
import importlib.util
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('autorig', sys.argv[sys.argv.index('--') + 1])
rig = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rig)

# --- left and right bones swap (with the names the rig really uses)
names = ['Hips', 'LeftArm', 'RightArm', 'LeftHandThumb1', 'RightHandThumb1']
assert rig.mirror_names(names) == [0, 2, 1, 4, 3], rig.mirror_names(names)

bpy.ops.wm.read_factory_settings(use_empty=True)


def tube(name, r, length=1.0, at=(0, 0, 0)):
    """an open tube along Z (a sleeve)"""
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=r, depth=length, location=at, end_fill_type='NOTHING')
    o = bpy.context.active_object
    o.name = name
    return o


def ball(name, r, at=(0, 0, 0)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=r, location=at)
    o = bpy.context.active_object
    o.name = name
    return o


# --- a body inside a shirt inside a jacket is one solid, and only its outside is left to solve on
voxel = 0.02
layers = [ball('Skin', 0.30), ball('Shirt', 0.34), ball('Jacket', 0.38)]
pts = np.concatenate([rig.world_vertices(o) for o in layers])
solid, origin = rig.solid_cells(rig.surface_points(layers, voxel * 0.5), voxel)
mid = np.floor((np.zeros(3) - origin) / voxel).astype(int)
assert solid[tuple(mid)], 'the middle of the body is inside'
assert not solid[0].any() and not solid[-1].any(), 'the outside stays outside'
assert abs(solid.sum() * voxel ** 3 / (4 / 3 * np.pi * 0.38 ** 3) - 1) < 0.2, 'the solid is about as big as the outer layer'
assert rig.buried_share(pts, solid, origin, voxel) > 0.25
proxy = rig.make_solid(rig.make_proxy(layers, 0.76, 0.76 / voxel), solid, origin, voxel)
r = np.linalg.norm(rig.world_vertices(proxy), axis=1)
assert r.min() > 0.34, 'no inner layer is left (%.3f)' % r.min()
assert r.max() < 0.42
assert rig.is_closed(proxy)

# --- a single surface has nothing buried
one = [ball('Single', 0.38)]
solid, origin = rig.solid_cells(rig.surface_points(one, voxel * 0.5), voxel)
assert rig.buried_share(rig.world_vertices(one[0]), solid, origin, voxel) < 0.01

# --- a hollow sleeve is not filled from its open ends into the room around it
sleeve = [tube('Sleeve', 0.2)]
solid, origin = rig.solid_cells(rig.surface_points(sleeve, voxel * 0.5), voxel)
assert not solid[0].any() and not solid[:, 0].any()

# --- trousers whose legs overlap across the middle line: the join is found from the surface, and each leg keeps its side
arm_data = bpy.data.armatures.new('Armature')
arm = bpy.data.objects.new('Armature', arm_data)
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
for side, x in (('Left', 0.09), ('Right', -0.09)):
    for bone, a, b in (('UpLeg', 0.9, 0.5), ('Leg', 0.5, 0.1)):
        e = arm_data.edit_bones.new(side + bone)
        e.head, e.tail = (x, 0, a), (x, 0, b)
bpy.ops.object.mode_set(mode='OBJECT')
verts, edges = [], []
RING = 24
CROTCH = 0.82


def leg(x):
    start = len(verts)
    levels = np.arange(0.1, CROTCH + 1e-6, 0.02)
    for z in levels:
        for k in range(RING):
            a = 2 * np.pi * k / RING
            verts.append((x + 0.1 * np.cos(a), 0.1 * np.sin(a), z))    # 0.1 wide 0.09 from the middle: it reaches over it
    for i in range(len(levels)):
        for k in range(RING):
            edges.append((start + i * RING + k, start + i * RING + (k + 1) % RING))
            if i:
                edges.append((start + i * RING + k, start + (i - 1) * RING + k))
    return start, len(verts)


left, right = leg(0.09), leg(-0.09)
seat = len(verts)
verts.append((0, 0, CROTCH + 0.01))
edges += [(seat, left[1] - RING // 2), (seat, right[1] - RING)]
co = np.array(verts)
split = rig.leg_split(co, np.array(edges), arm, 1.8)
assert split is not None
z, side = split
assert abs(z - CROTCH) < 0.03, 'crotch at %.3f' % z
upper = co[:, 2] > 0.55
for (a, b), want in ((left, 1.0), (right, -1.0)):
    sel = np.zeros(len(co), dtype=bool)
    sel[a:b] = True
    sel &= upper & (co[:, 2] < z)
    assert sel.any() and (side[sel] == want).all(), 'a leg keeps its side even where it reaches over the middle line'
names = ['Hips', 'LeftUpLeg', 'RightUpLeg']
W = np.tile([0.0, 0.5, 0.5], (len(co), 1))
W2, _ = rig.crotch_profile(W, co, arm, names, 1.8, 0.0, z, leg=side)
low = (co[:, 2] < z - 0.03) & upper
assert (W2[low & (side > 0), 2] < 1e-6).all() and (W2[low & (side < 0), 1] < 1e-6).all(), 'no share of the other thigh'
assert np.allclose(W2.sum(axis=1), 1)
# a skirt (one tube all the way down) has no legs to split
assert rig.leg_split(co[left[0]:left[1]] * [2, 1, 1], np.array([e for e in edges if max(e) < left[1]]), arm, 1.8) is None

# --- long hair hangs from the head all the way down; headphones in several pieces follow one bone; clothes are left alone
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.object.armature_add()
frame = bpy.context.active_object
bpy.ops.object.mode_set(mode='EDIT')
frame.data.edit_bones.remove(frame.data.edit_bones[0])
for name, lo, hi in (('Spine2', 1.2, 1.4), ('Neck', 1.4, 1.5), ('Head', 1.5, 1.75)):
    b = frame.data.edit_bones.new(name)
    b.head, b.tail = (0, 0, lo), (0, 0, hi)
bpy.ops.object.mode_set(mode='OBJECT')


def piece(name, r, at, length=None):
    o = tube(name, r, length) if length else ball(name, r)
    o.data.transform(Matrix.Translation(at))    # like the pipeline, which applies every transform first
    return {'obj': o, 'rigid': False, 'reason': 'body'}


parts = [piece('Body', 0.2, (0, 0, 1.2)), piece('HairStrands', 0.05, (0, 0.1, 1.35), 0.7), piece('Headphones_1', 0.04, (0.08, 0, 1.42)),
         piece('Headphones_2', 0.04, (-0.08, 0, 1.42)), piece('Shirt', 0.25, (0, 0, 1.2)), piece('KneeCap', 0.05, (0.1, 0, 0.5)), piece('BodyHair', 0.05, (0, 0, 0.9))]
marks = {'head': Vector((0, 0, 1.5)), 'upper_chest': Vector((0, 0, 1.3))}
count = rig.bind_hair_and_worn(parts, marks, frame)
assert count == 3, count
bound = {p['obj'].name: p.get('bind') for p in parts}
assert bound['HairStrands'] == 'Head' and parts[1]['rigid'], bound
assert bound['Headphones_1'] == bound['Headphones_2'] == 'Neck', bound
assert not any(bound[k] for k in ('Body', 'Shirt', 'KneeCap', 'BodyHair')), bound
assert rig.bind_hair_and_worn([piece('Hair', 0.1, (0, 0, 1.6))], marks, frame) == 0, 'a wig alone is rigged like anything else'
print('ok')
