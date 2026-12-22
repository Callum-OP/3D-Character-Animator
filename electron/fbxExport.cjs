'use strict'
// Writing .fbx files with the user's own Blender (the reverse of blender.cjs, which reads .blend files).
//
//   renderer ──glb(s)──► exportFbx ──► blender -b --python <script> ──► .fbx + textures ──► renderer
//
// The app builds a normal .glb of what is being exported; Blender only changes the container. One Blender
// run handles every model of an export, because starting it is the slow part. See electron/BLENDER.md.
//
// Plain Node, no Electron imports: the IPC handler lives with the other Blender ones in blender.cjs.

const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000 // every frame of every clip is evaluated, so allow longer than an import
const MAX_INPUT_BYTES = 1.5 * 1024 * 1024 * 1024

// Reads job.json: { models: [{ glb, fbx, prefix, fps, frames }], embed, result }.
// frames: how many frames the model's one animation has (0 = a still model).
const FBX_SCRIPT = String.raw`
import json
import os
import re
import sys
import traceback

import bpy


def log(*parts):
    print('[animare]', *parts, flush=True)


def safe(name):
    return re.sub(r'[^A-Za-z0-9._-]+', '_', name).strip('._') or 'texture'


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def run_op(op, **wanted):
    # Blender versions differ in which options they know: pass only those.
    known = {p.identifier for p in op.get_rna_type().properties}
    op(**{k: v for k, v in wanted.items() if k in known})



def upstream(socket, seen=None):
    # Every node feeding a socket, nearest first.
    seen = seen if seen is not None else []
    for link in socket.links:
        if link.from_node not in seen:
            seen.append(link.from_node)
            for s in link.from_node.inputs:
                upstream(s, seen)
    return seen


def tinted_image(image, tint, name):
    # FBX has a texture OR a colour, so a tinted texture has the tint multiplied into its pixels.
    import numpy as np
    w, h = image.size
    if not w or not h:
        return image
    px = np.empty(w * h * 4, dtype=np.float32)
    image.pixels.foreach_get(px)
    px = px.reshape(-1, 4)
    rgb = px[:, :3]
    if not image.is_float and image.colorspace_settings.name == 'sRGB':
        lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
        lin = np.clip(lin * np.array(tint[:3], dtype=np.float32), 0, 1)
        px[:, :3] = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    else:
        px[:, :3] = rgb * np.array(tint[:3], dtype=np.float32)
    out = bpy.data.images.new(name, w, h, alpha=True)
    out.colorspace_settings.name = image.colorspace_settings.name
    out.alpha_mode = 'CHANNEL_PACKED'
    out.pixels.foreach_set(px.ravel())
    out.update()
    return out


def flatten_colour(mat, bsdf, socket):
    # The FBX exporter only sees an image plugged STRAIGHT into the shader. The glTF importer puts
    # tint / vertex-colour nodes in between, which would silently drop the texture.
    if socket is None or not socket.is_linked:
        return
    direct = socket.links[0].from_node
    if direct.type == 'TEX_IMAGE':
        return
    nodes = upstream(socket)
    tex = next((n for n in nodes if n.type == 'TEX_IMAGE' and n.image), None)
    tint = [1.0, 1.0, 1.0]
    for n in nodes:
        if n.type in {'MIX', 'MIX_RGB'} and getattr(n, 'blend_type', '') == 'MULTIPLY':
            for s in n.inputs:
                if s.type == 'RGBA' and s.enabled and not s.is_linked:
                    tint = [a * b for a, b in zip(tint, s.default_value[:3])]
    tree = mat.node_tree
    for link in list(socket.links):
        tree.links.remove(link)
    if tex is None:
        socket.default_value = (*tint, 1.0)
        return
    if any(abs(t - 1.0) > 0.002 for t in tint):
        node = tree.nodes.new('ShaderNodeTexImage')
        node.image = tinted_image(tex.image, tint, safe(mat.name) + '_tinted')
        node.extension = tex.extension
        for link in list(tex.inputs['Vector'].links):
            tree.links.new(link.from_socket, node.inputs['Vector'])
        tex = node
    tree.links.new(tex.outputs['Color'], socket)


def flatten_alpha(mat, bsdf):
    socket = bsdf.inputs.get('Alpha')
    if socket is None or not socket.is_linked:
        return
    if socket.links[0].from_node.type == 'TEX_IMAGE':
        return
    # A cut-out goes through maths nodes; a factor through a multiply. Use the texture's own alpha.
    tex = next((n for n in upstream(socket) if n.type == 'TEX_IMAGE' and n.image), None)
    for link in list(socket.links):
        mat.node_tree.links.remove(link)
    if tex is not None:
        base = bsdf.inputs['Base Color']
        if base.is_linked and base.links[0].from_node.type == 'TEX_IMAGE':
            tex = base.links[0].from_node
        mat.node_tree.links.new(tex.outputs['Alpha'], socket)


def prepare_materials(prefix, tex_dir, embed):
    normals = set()
    used = {}
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if bsdf is None:
            continue
        flatten_colour(mat, bsdf, bsdf.inputs.get('Base Color'))
        flatten_colour(mat, bsdf, bsdf.inputs.get('Emission Color') or bsdf.inputs.get('Emission'))
        flatten_alpha(mat, bsdf)
        slots = (('Base Color', 'BaseColor'), ('Emission Color', 'Emission'), ('Emission', 'Emission'),
                 ('Alpha', 'Alpha'), ('Normal', 'Normal'))
        for sock_name, label in slots:
            sock = bsdf.inputs.get(sock_name)
            if sock is None or not sock.is_linked:
                continue
            for n in upstream(sock):
                if n.type == 'TEX_IMAGE' and n.image:
                    if n.image not in used:
                        used[n.image] = safe(prefix + '_' + mat.name + '_' + label)
                    if label == 'Normal':
                        normals.add(n.image)
    # Real files on disk, with readable names: Unity and others look textures up by file name.
    os.makedirs(tex_dir, exist_ok=True)
    taken = set()
    normal_files = []
    for image, base in used.items():
        ext = '.jpg' if image.file_format == 'JPEG' and image.packed_file else '.png'
        name = base
        i = 2
        while name.lower() in taken:
            name = base + '_' + str(i)
            i += 1
        taken.add(name.lower())
        dest = os.path.join(tex_dir, name + ext)
        try:
            packed = image.packed_file.data if image.packed_file else None
            if packed and (packed[:4] == b'\x89PNG' or packed[:2] == b'\xff\xd8'):
                with open(dest, 'wb') as f:
                    f.write(packed)
            else:
                image.file_format = 'PNG'
                image.filepath_raw = dest
                image.save()
            if image.packed_file:
                image.unpack(method='REMOVE')
            image.source = 'FILE'
            image.filepath = dest
            image.name = name
            if embed:
                image.pack()
            if image in normals:
                normal_files.append(name + ext)
        except Exception as err:
            log('warning: could not write texture', name, err)
    return normal_files


def tidy_skinned_meshes(scene):
    # When a skinned mesh has animated shape keys the glTF importer leaves its node behind as an empty and makes a
    # new object named after the mesh data. The app names that data after the node, so put the two back together.
    stem = lambda name: re.sub(r'\.\d{3}$', '', name)
    for ob in [o for o in scene.objects if o.type == 'MESH' and o.parent and o.parent.type == 'ARMATURE']:
        wanted = stem(ob.data.name)
        left = next((o for o in scene.objects if o.type == 'EMPTY' and not o.children and stem(o.name) == wanted), None)
        if left is not None:
            bpy.data.objects.remove(left, do_unlink=True)
            ob.name = wanted


def convert(model, job, root):
    reset()
    scene = bpy.context.scene
    scene.name = 'Take 001'  # becomes the name of the animation in the file
    fps = max(1, int(round(model.get('fps') or 30)))
    scene.render.fps = fps
    scene.render.fps_base = 1.0
    run_op(bpy.ops.import_scene.gltf, filepath=os.path.join(root, model['glb']), disable_bone_shape=True,
           import_pack_images=True)
    scene = bpy.context.scene
    for coll in list(bpy.data.collections):
        if coll.name.startswith('glTF_not_exported'):  # the importer's bone display shape
            for ob in list(coll.objects):
                bpy.data.objects.remove(ob, do_unlink=True)
    tidy_skinned_meshes(scene)
    if not any(ob.type in {'MESH', 'ARMATURE'} for ob in scene.objects):
        raise RuntimeError('There is nothing to export in ' + model['fbx'])
    frames = int(model.get('frames') or 0)
    scene.render.fps = fps
    scene.frame_start = 0
    scene.frame_end = max(1, frames - 1)
    scene.frame_set(0)
    out = os.path.join(root, 'out', model['fbx'])
    out_dir = os.path.dirname(out)
    tex_dir = os.path.join(root, 'embedded') if job['embed'] else os.path.join(out_dir, 'Textures')
    os.makedirs(out_dir, exist_ok=True)
    normal_files = prepare_materials(model.get('prefix') or 'model', tex_dir, job['embed'])
    run_op(
        bpy.ops.export_scene.fbx,
        filepath=out,
        use_selection=False,
        object_types={'EMPTY', 'ARMATURE', 'MESH'},
        axis_forward='-Z',
        axis_up='Y',
        apply_unit_scale=True,
        apply_scale_options='FBX_SCALE_ALL',  # objects keep scale 1 (Unity would otherwise show 100)
        bake_space_transform=False,  # not safe for armatures
        use_mesh_modifiers=False,  # keeps shape keys; there are no modifiers but the armature
        mesh_smooth_type='OFF',
        add_leaf_bones=False,
        use_armature_deform_only=False,
        bake_anim=frames > 1,
        bake_anim_use_all_bones=True,
        bake_anim_use_nla_strips=False,
        bake_anim_use_all_actions=False,  # one take: the frame range set above
        bake_anim_force_startend_keying=True,
        bake_anim_step=1.0,
        bake_anim_simplify_factor=0.0,
        path_mode='COPY' if job['embed'] else 'RELATIVE',
        embed_textures=bool(job['embed']),
    )
    if not os.path.exists(out):
        raise RuntimeError('Blender did not write ' + model['fbx'])
    return {'fbx': model['fbx'], 'normalMaps': normal_files}


try:
    root = sys.argv[sys.argv.index('--') + 1]
    with open(os.path.join(root, 'job.json'), encoding='utf-8') as f:
        job = json.load(f)
    results = [convert(m, job, root) for m in job['models']]
    with open(os.path.join(root, 'result.json'), 'w', encoding='utf-8') as f:
        json.dump({'models': results}, f)
except Exception:
    traceback.print_exc()
    sys.exit(3)
`

async function listFiles(dir, base = dir) {
  const out = []
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await listFiles(full, base)))
    else if (e.isFile()) out.push(path.relative(base, full).replace(/\\/g, '/'))
  }
  return out
}

// models: [{ name, glb, fps, frames }]; name is the file name without extension (made safe and unique here).
// embedTextures: put the images inside each .fbx (one file); otherwise they come back in Textures/.
// → { files: [{ path, data }], models: [{ name, fbx, normalMaps }], warnings }
async function exportFbx({ blenderPath, models, embedTextures = true, timeoutMs = DEFAULT_TIMEOUT_MS, tmpRoot = os.tmpdir(), runner }) {
  const { run, errorTail, relevantLines } = require('./blender.cjs') // here, not at the top: the two files use each other
  if (!Array.isArray(models) || !models.length) throw new Error('Nothing to export.')
  const taken = new Set()
  const entries = models.map((m) => {
    const data = Buffer.from(m.glb && m.glb.buffer ? new Uint8Array(m.glb.buffer, m.glb.byteOffset, m.glb.byteLength) : m.glb || [])
    if (data.toString('latin1', 0, 4) !== 'glTF') throw new Error('The model to export is not valid.')
    // eslint-disable-next-line no-control-regex
    const base = String(m.name || 'model').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'model'
    let name = base
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}_${i}`
    taken.add(name.toLowerCase())
    return { name, data, fps: Number(m.fps) || 30, frames: Math.max(0, Math.floor(Number(m.frames) || 0)) }
  })
  if (entries.reduce((n, e) => n + e.data.length, 0) > MAX_INPUT_BYTES) throw new Error('These models are too large to export.')

  const root = await fsp.mkdtemp(path.join(tmpRoot, 'animare-fbx-'))
  try {
    const job = { embed: !!embedTextures, models: [] }
    for (const [i, e] of entries.entries()) {
      await fsp.writeFile(path.join(root, `in${i}.glb`), e.data)
      job.models.push({ glb: `in${i}.glb`, fbx: `${e.name}.fbx`, prefix: e.name, fps: e.fps, frames: e.frames })
    }
    await fsp.writeFile(path.join(root, 'job.json'), JSON.stringify(job))
    const script = path.join(root, 'export_fbx.py')
    await fsp.writeFile(script, FBX_SCRIPT)
    const args = ['--background', '--factory-startup', '--disable-autoexec', '-noaudio', '--python-exit-code', '3', '--python', script, '--', root]
    const r = await (runner || run)(blenderPath, args, { timeoutMs, cwd: root })
    if (r.spawnError) throw new Error(`Blender could not be started: ${r.spawnError.message}`)
    if (r.timedOut) throw new Error(`Blender took longer than ${Math.round(timeoutMs / 60000)} minutes and was stopped.`)
    let result = null
    try {
      result = JSON.parse(await fsp.readFile(path.join(root, 'result.json'), 'utf8'))
    } catch {
      result = null
    }
    if (r.code !== 0 || !result) throw new Error(`Blender could not write the FBX file.\n${errorTail(r.log)}`.trim())
    const outDir = path.join(root, 'out')
    const files = []
    for (const rel of await listFiles(outDir)) files.push({ path: rel, data: await fsp.readFile(path.join(outDir, rel)) })
    return {
      files,
      models: result.models.map((m, i) => ({ name: entries[i].name, fbx: m.fbx, normalMaps: m.normalMaps })),
      warnings: relevantLines(r.log),
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { FBX_SCRIPT, exportFbx }
