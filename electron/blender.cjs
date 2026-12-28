'use strict'
// Opening .blend files by running Blender itself, headless, to convert them to glTF.
//
// Why Blender and not a parser: a .blend file is a raw dump of Blender's internals —
// modifiers, shader node trees, rigs, drivers — so only Blender can turn one into
// what you actually see. We never bundle or link Blender: the user's own install is
// started as a separate program (see electron/BLENDER.md for the licensing notes).
//
//   renderer ──IPC──► registerBlenderIpc ──► convertBlend ──► blender -b … --python <script>
//                                                  ▲ temp copy of the files        │
//                                                  └──────────── .glb ◄────────────┘
//
// Everything here is plain Node (no Electron imports) except registerBlenderIpc, so
// the converter can be tested directly against a real or fake Blender executable.

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { exportFbx } = require('./fbxExport.cjs')

// glTF export has shipped with Blender since 2.80.
const MIN_VERSION = { major: 2, minor: 80 }
const MAX_INPUT_BYTES = 1.5 * 1024 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const LOG_LIMIT = 1024 * 1024

// ---------------------------------------------------------------------------
// The script Blender runs. Kept as a string (and written to the temp folder at
// conversion time) because Blender is an external process and cannot read files out
// of an Electron .asar archive.
// ---------------------------------------------------------------------------
const EXPORT_SCRIPT = String.raw`
import json
import os
import re
import struct
import sys
import traceback

import bpy


def log(*parts):
    print('[animare]', *parts, flush=True)


IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.tga', '.bmp', '.tif', '.tiff', '.webp', '.gif', '.exr', '.hdr', '.dds'}


def norm_name(name):
    # "Houses+Colorscheme.png", "houses_colorscheme.PNG" and "Houses Colorscheme.png" are one file
    return re.sub(r'[\s_+\-]+', ' ', name.lower()).strip()


def trailing_overlap(a, b):
    a = a.replace('\\', '/').lower().split('/')[::-1]
    b = b.replace('\\', '/').lower().split('/')[::-1]
    n = 0
    while n < len(a) and n < len(b) and a[n] == b[n]:
        n += 1
    return n


def relink_textures(root):
    # A .blend remembers where its textures were on the ARTIST'S machine ("//../../Unity/
    # Assets/Textures/wall.png", "C:\\Users\\me\\wall.png"), which never exists here. Find each
    # missing image by NAME anywhere in the folder we were given and point Blender at it.
    # The exporter silently drops a texture it can't find, so say so if one is truly absent.
    by_name, by_norm, by_stem = {}, {}, {}
    for dirpath, _dirs, names in os.walk(root):
        for n in names:
            full = os.path.join(dirpath, n)
            stem, ext = os.path.splitext(n)
            by_name.setdefault(n.lower(), []).append(full)
            by_norm.setdefault(norm_name(n), []).append(full)
            if ext.lower() in IMAGE_EXTS:
                by_stem.setdefault(norm_name(stem), []).append(full)

    def best(options, wanted):
        return sorted(options, key=lambda p: (-trailing_overlap(p, wanted), len(p)))[0] if options else None

    for img in bpy.data.images:
        if img.source != 'FILE' or not img.users or img.packed_file:
            continue
        raw = img.filepath_raw or img.filepath
        if not raw:
            continue
        if os.path.exists(bpy.path.abspath(raw)):
            continue
        # Newer Blenders can hand back a path with nothing after the last slash for a missing
        # file, so fall back to the image's own name rather than reporting an empty one.
        base = os.path.basename(raw.replace('\\', '/').rstrip('/')) or os.path.basename(img.filepath.replace('\\', '/').rstrip('/')) or img.name
        stem = os.path.splitext(base)[0]
        found = best(by_name.get(base.lower()), raw) or best(by_norm.get(norm_name(base)), raw) or best(by_stem.get(norm_name(stem)), raw)
        if found:
            img.filepath = found
            img.reload()
            log('relinked texture:', base, '->', os.path.relpath(found, root))
        else:
            log('warning: texture not found:', base)


# What colour a shader node contributes, for turning it into a Principled BSDF.
COLOR_SHADERS = {'BSDF_DIFFUSE', 'BSDF_TRANSLUCENT', 'BSDF_TOON', 'BSDF_VELVET', 'BSDF_SHEEN', 'SUBSURFACE_SCATTERING', 'BSDF_GLASS', 'BSDF_REFRACTION'}
METAL_SHADERS = {'BSDF_GLOSSY', 'BSDF_ANISOTROPIC', 'BSDF_REFLECTION'}
NOTHING_SHADERS = {'BSDF_TRANSPARENT', 'HOLDOUT'}


# A node group (someone's own shader, often a toon one) says what its colour is with one of these inputs.
GROUP_COLOR_INPUTS = ('base color', 'base colour', 'color', 'colour', 'diffuse', 'diffuse color', 'diffuse colour', 'albedo', 'main color', 'main colour', 'texture')


def group_color(node, depth):
    # The surface colour of a node group: its colour input, else whatever shader is inside it.
    inputs = {s.name.strip().lower(): s for s in reversed(list(node.inputs)) if s.type == 'RGBA'}
    for name in GROUP_COLOR_INPUTS:
        s = inputs.get(name)
        if s is not None:
            if s.links:
                return {'socket': s.links[0].from_socket, 'value': None, 'kind': 'diffuse'}
            return {'socket': None, 'value': tuple(s.default_value), 'kind': 'diffuse'}
    if not node.node_tree:
        return None
    for n in node.node_tree.nodes:
        if n.type != 'GROUP_OUTPUT':
            continue
        for s in n.inputs:
            if s.type == 'SHADER' and s.links:
                got = shader_color(s.links[0].from_node, depth + 1)
                # a socket inside the group cannot be wired to a node outside it
                if got and got['socket'] is None:
                    return got
    return None


def shader_color(node, depth=0):
    # -> {'socket': linked output socket or None, 'value': colour tuple, 'kind': 'diffuse'|'metal'|'emission'} or None
    if node is None or depth > 6:
        return None
    t = node.type
    if t == 'GROUP':
        return group_color(node, depth)
    if t == 'BSDF_PRINCIPLED':
        inp = node.inputs['Base Color']
        if inp.links:
            return {'socket': inp.links[0].from_socket, 'value': None, 'kind': 'diffuse'}
        return {'socket': None, 'value': tuple(inp.default_value), 'kind': 'diffuse'}
    if t in COLOR_SHADERS or t in METAL_SHADERS or t == 'EMISSION':
        inp = node.inputs.get('Color')
        if inp is None:
            return None
        kind = 'metal' if t in METAL_SHADERS else ('emission' if t == 'EMISSION' else 'diffuse')
        if inp.links:
            return {'socket': inp.links[0].from_socket, 'value': None, 'kind': kind}
        return {'socket': None, 'value': tuple(inp.default_value), 'kind': kind}
    if t in ('MIX_SHADER', 'ADD_SHADER'):
        first = 1 if t == 'MIX_SHADER' else 0
        found = []
        for sock in list(node.inputs)[first:first + 2]:
            if sock.links and sock.links[0].from_node.type not in NOTHING_SHADERS:
                got = shader_color(sock.links[0].from_node, depth + 1)
                if got:
                    found.append(got)
        # prefer the plain surface colour over a glossy/emissive layer on top of it
        found.sort(key=lambda g: {'diffuse': 0, 'metal': 1, 'emission': 2}[g['kind']])
        return found[0] if found else None
    return None


def matching_principled(nt, info):
    # Toon materials are often made by wiring a new shader in beside the old Principled BSDF. If that
    # is still there with the same colour, it is the better one to use: it has the roughness and so on.
    # (Same colour only: an untouched default grey one says nothing about the material.)
    for n in nt.nodes:
        if n.type != 'BSDF_PRINCIPLED' or n.outputs['BSDF'].links:
            continue
        inp = n.inputs['Base Color']
        if info['socket'] is not None:
            if inp.links and inp.links[0].from_socket == info['socket']:
                return n
        elif not inp.links and all(abs(a - b) < 0.004 for a, b in zip(inp.default_value, info['value'])):
            return n
    return None


def toon_tones(node, info):
    # What the app's Toon style should use for this material (read by src/three/drawnToon.js), from a
    # node group whose inputs are called 'Shadow Tint', 'Light Tint' and so on. None if it isn't one.
    if node.type != 'GROUP':
        return {'flat': True} if info['kind'] == 'emission' else None
    inputs = {s.name.strip().lower().replace('colour', 'color'): s for s in node.inputs}

    def value(name):
        s = inputs.get(name)
        if s is None or s.links:
            return None
        v = s.default_value
        return round(float(v), 4) if isinstance(v, (int, float)) else [round(float(x), 4) for x in list(v)[:3]]

    shadow = value('shadow tint')
    if not isinstance(shadow, list):
        return None
    tones = {'shadow': shadow, 'light': value('light tint'), 'shadowSize': value('shadow size'), 'lightSize': value('light size')}
    if (value('use light color') or 0) > 0.5:
        tones['lightColor'] = value('light color')
    return {k: v for k, v in tones.items() if v is not None}


def convert_shaders():
    # Blender's glTF exporter only understands the Principled BSDF. Older files — and a lot
    # of Cycles scenes — build materials from Diffuse / Glossy / Emission / Mix nodes, which
    # it exports as plain default white (colour AND texture lost). So give each such
    # material an equivalent Principled BSDF, fed by the same colour or texture.
    # -> {material name: tones for the app's Toon style}
    converted = 0
    tones = {}
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        outputs = [n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL']
        if not outputs:
            continue
        out = next((n for n in outputs if getattr(n, 'is_active_output', False)), outputs[0])
        surface = out.inputs.get('Surface')
        if surface is None or not surface.links or surface.links[0].from_node.type == 'BSDF_PRINCIPLED':
            continue
        info = shader_color(surface.links[0].from_node)
        if not info:
            continue
        tone = toon_tones(surface.links[0].from_node, info)
        if tone:
            tones[mat.name] = tone
        spare = matching_principled(nt, info)
        if spare:
            nt.links.new(spare.outputs['BSDF'], surface)
            converted += 1
            continue
        p = nt.nodes.new('ShaderNodeBsdfPrincipled')
        p.location = (out.location.x - 320, out.location.y)
        if info['socket'] is not None:
            nt.links.new(info['socket'], p.inputs['Base Color'])
        else:
            p.inputs['Base Color'].default_value = info['value']
        if info['kind'] == 'metal':
            p.inputs['Metallic'].default_value = 1.0
            p.inputs['Roughness'].default_value = 0.35
        else:
            p.inputs['Roughness'].default_value = 1.0  # matte, like a Diffuse BSDF
            for spec in ('Specular IOR Level', 'Specular'):
                if spec in p.inputs:
                    p.inputs[spec].default_value = 0.0
        if info['kind'] == 'emission':
            for name in ('Emission Color', 'Emission'):
                if name in p.inputs:
                    if info['socket'] is not None:
                        nt.links.new(info['socket'], p.inputs[name])
                    else:
                        p.inputs[name].default_value = info['value']
                    break
            if 'Emission Strength' in p.inputs:
                p.inputs['Emission Strength'].default_value = 1.0
        nt.links.new(p.outputs['BSDF'], surface)
        converted += 1
    if converted:
        log('converted', converted, 'materials to Principled BSDF so their colours and textures export')
    return tones


def is_drawn_outline(obj, mod):
    # The usual way to draw outlines in Blender: a Solidify modifier with flipped normals and a
    # material that hides back faces.
    if mod.type != 'SOLIDIFY' or not mod.use_flip_normals or not mod.show_viewport:
        return False
    slots = obj.material_slots
    ink = slots[min(mod.material_offset, len(slots) - 1)].material if len(slots) else None
    return bool(ink and ink.use_backface_culling and mod.material_offset)


def prepare_drawn_style():
    # Outline shells would be exported as a second, black copy of the model around the first. The app
    # draws its own outlines (which can be switched on and off), so leave the shells out.
    # A painted shadow is a point attribute called 'Shade'; glTF only takes names starting with '_'.
    shells, painted = 0, False
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        for mod in obj.modifiers:
            if is_drawn_outline(obj, mod):
                mod.show_viewport = False
                shells += 1
        shade = obj.data.attributes.get('Shade')
        if shade and shade.data_type == 'FLOAT' and shade.domain == 'POINT':
            shade.name = '_SHADE'
            painted = True
        elif '_SHADE' in obj.data.attributes:
            painted = True
    if shells:
        log('left out', shells, 'outline shells (the app draws its own outlines)')
    return painted


# ---- Outfits ----
# Blender has no outfit feature. What people do is keep one rig, put each set of clothes in a
# collection named after it ("Outfit_Hoodie", "Outfit_School", or folders inside "Outfits") and
# hide all but one. So: bring the hidden ones too, and note on each piece which outfits it is in.
OUTFIT_WORDS = {'outfit', 'outfits', 'costume', 'costumes', 'clothes', 'clothing', 'attire'}
OUTFIT_FOLDERS = {'outfits', 'costumes'}


def name_words(name):
    name = re.sub(r'\.\d{3}$', '', name)
    name = re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', name)
    return [w for w in re.split(r'[\s_\-.:]+', name) if w]


def outfit_label(name):
    # "Outfit_TshirtShorts" -> "Tshirt Shorts", "School outfit" -> "School", "Clothes" -> "Clothes", "Body" -> None
    words = name_words(name)
    if not words:
        return None
    if words[0].lower() in OUTFIT_WORDS:
        return ' '.join(words[1:] or words)
    if words[-1].lower() in OUTFIT_WORDS:
        return ' '.join(words[:-1])
    return None


def find_outfits(root):
    # -> [(label, collection)]
    found = []

    def walk(coll):
        for child in coll.children:
            words = name_words(child.name)
            if len(words) == 1 and words[0].lower() in OUTFIT_FOLDERS and len(child.children):
                found.extend((outfit_label(c.name) or ' '.join(name_words(c.name)) or c.name, c) for c in child.children)
                continue
            label = outfit_label(child.name)
            if label:
                found.append((label, child))
            else:
                walk(child)

    walk(root)
    return found


def rig_of(obj):
    for mod in obj.modifiers:
        if mod.type == 'ARMATURE' and mod.object:
            return mod.object
    parent = obj.parent
    while parent:
        if parent.type == 'ARMATURE':
            return parent
        parent = parent.parent
    return None


def is_shown(coll):
    # Is this collection switched on in the view layer (itself and everything above it)?
    def find(layer):
        if layer.collection == coll:
            return layer
        return next((hit for hit in map(find, layer.children) if hit), None)

    layer = find(bpy.context.view_layer.layer_collection)
    return bool(layer) and not layer.exclude and getattr(layer, 'is_visible', True)


def hidden_itself(obj):
    # Hidden with its own eye / monitor icon, rather than through its collection.
    try:
        return obj.hide_viewport or obj.hide_get()
    except RuntimeError:
        return False


def reveal(objects):
    # Showing a hidden collection would show everything else in it, so link just these objects
    # to a visible collection of our own. (In memory only: the file is never saved.)
    coll = bpy.data.collections.new('animare_export')
    bpy.context.scene.collection.children.link(coll)
    for obj in objects:
        coll.objects.link(obj)
    bpy.context.view_layer.update()
    for obj in objects:
        try:
            obj.hide_viewport = False
            obj.hide_set(False)
        except (AttributeError, RuntimeError) as err:
            log('warning: could not show', obj.name, '-', err)
    bpy.context.view_layer.update()


def include_outfits(visible):
    # visible: the objects that show in the file. Reveals the clothes of every outfit and the rigs that all
    # the meshes hang on. -> {object name: {'animareOutfits': [labels], 'animareHidden': True if not worn}}
    shown = set(visible)
    tags, extra = {}, []
    for label, coll in find_outfits(bpy.context.scene.collection):
        pieces = [o for o in coll.all_objects if o.type == 'MESH' and rig_of(o)]
        # Not just "a piece of it shows": a piece shared with the outfit being worn shows too.
        worn = [o for o in pieces if o in shown] if is_shown(coll) else []
        # A piece switched off by itself is a leftover, unless that is how the whole outfit was hidden.
        wanted = worn or [o for o in pieces if not hidden_itself(o)] or pieces
        for o in wanted:
            tag = tags.setdefault(o.name, {'animareOutfits': []})
            if label not in tag['animareOutfits']:
                tag['animareOutfits'].append(label)
            if o not in shown:
                tag['animareHidden'] = True
                if o not in extra:
                    extra.append(o)
        if wanted:
            log('outfit:', label, '(' + ('shown' if worn else 'hidden') + ',', len(wanted), 'parts)')

    # A hidden armature is normal (its bones get in the way), but the exporter leaves out what is
    # hidden, and the meshes then lose their skeleton and weights.
    for o in list(visible) + extra:
        rig = rig_of(o) if o.type == 'MESH' else None
        if rig and rig not in shown and rig not in extra:
            extra.append(rig)
            log('showing hidden armature:', rig.name)
    if extra:
        reveal(extra)
    return tags


def write_tags(glb_path, tags, tones=None):
    # Put the tags in the .glb as node extras. Not the exporter's own "custom properties" option:
    # that would also bring along every unrelated property in the file.
    if not tags and not tones:
        return
    with open(glb_path, 'rb') as f:
        data = f.read()
    size = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + size].decode('utf-8'))
    for node in doc.get('nodes', []):
        if 'mesh' in node and node.get('name') in tags:
            node['extras'] = {**node.get('extras', {}), **tags[node['name']]}
    for mat in doc.get('materials', []):
        if mat.get('name') in (tones or {}):
            mat['extras'] = {**mat.get('extras', {}), 'animareToon': tones[mat['name']]}
    text = json.dumps(doc, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    rest = data[20 + size:]
    with open(glb_path, 'wb') as f:
        f.write(struct.pack('<4sIIII', b'glTF', 2, 20 + len(text) + len(rest), len(text), 0x4E4F534A))
        f.write(text)
        f.write(rest)


def export(out_path, search_root):
    # The glTF exporter ships with Blender and is on by default; make sure.
    if not hasattr(bpy.ops.export_scene, 'gltf'):
        import addon_utils
        addon_utils.enable('io_scene_gltf2', default_set=False, persistent=False)

    relink_textures(search_root)
    tones = convert_shaders()
    painted_shade = prepare_drawn_style()

    exportable = {'MESH', 'ARMATURE'}
    if not any(o.type in exportable for o in bpy.data.objects):
        raise RuntimeError('This file has no meshes or armatures to export.')

    # Export what you can SEE: hidden helper objects are usually not part of the model.
    # If everything is hidden, fall back to exporting everything rather than nothing.
    visible = [o for o in bpy.context.view_layer.objects if o.type in exportable and o.visible_get()]
    use_visible = bool(visible)
    if not use_visible:
        log('no visible objects - exporting everything')
    tags = include_outfits(visible) if use_visible else {}

    # Applying modifiers (subdivision, mirror, array...) matches what the model looks like,
    # but the exporter can't keep shape keys (face morphs) while doing it, so a model with
    # shape keys is exported with its modifiers left unapplied instead.
    has_shape_keys = any(getattr(o.data, 'shape_keys', None) for o in bpy.data.objects if o.type == 'MESH')

    op = bpy.ops.export_scene.gltf
    supported = set(op.get_rna_type().properties.keys())
    wanted = {
        'filepath': out_path,
        'export_format': 'GLB',
        'use_selection': False,
        'use_visible': use_visible,
        'export_apply': not has_shape_keys,
        'export_animations': True,
        'export_skins': True,
        'export_morph': True,
        'export_materials': 'EXPORT',
        'export_image_format': 'AUTO',
        'export_cameras': False,
        'export_lights': False,
        'export_yup': True,
        'export_draco_mesh_compression_enable': False,
    }
    if painted_shade:
        wanted['export_attributes'] = True
    # Option names differ a little between Blender versions: pass only what this one knows.
    kwargs = {k: v for k, v in wanted.items() if k in supported}
    skipped = [k for k in wanted if k not in supported]
    if skipped:
        log('options this Blender does not have:', ', '.join(skipped))
    result = op(**kwargs)
    if 'FINISHED' not in result:
        raise RuntimeError('glTF export did not finish: ' + str(result))
    write_tags(out_path, tags, tones)
    log('exported', out_path)


def main():
    argv = sys.argv
    extra = argv[argv.index('--') + 1:] if '--' in argv else []
    if not extra:
        raise RuntimeError('no output path given')
    out_path = extra[0]
    # Where to look for textures: the whole folder we were given (default: beside the file).
    search_root = extra[1] if len(extra) > 1 else os.path.dirname(bpy.data.filepath)
    export(out_path, search_root)


try:
    main()
except Exception:
    traceback.print_exc()
    sys.stdout.flush()
    sys.exit(3)
`

// ---------------------------------------------------------------------------
// Finding Blender
// ---------------------------------------------------------------------------

function parseVersion(text) {
  const m = /Blender\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(String(text || ''))
  if (!m) return null
  return { major: +m[1], minor: +m[2], patch: m[3] ? +m[3] : 0, text: `${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}` }
}

function isVersionSupported(v) {
  if (!v) return false
  return v.major > MIN_VERSION.major || (v.major === MIN_VERSION.major && v.minor >= MIN_VERSION.minor)
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return []
  }
}

// "Blender 4.2" > "Blender 3.6" > "Blender 2.93": compare the numbers, not the strings.
function versionKey(name) {
  const m = /(\d+)\.(\d+)/.exec(name)
  return m ? +m[1] * 1000 + +m[2] : 0
}

// Every place a Blender executable is commonly found, most specific first.
function candidatePaths({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const out = []
  const add = (p, source) => p && out.push({ path: p, source })

  add(env.BLENDER_PATH, 'BLENDER_PATH')

  const exeNames = platform === 'win32' ? ['blender.exe'] : ['blender']
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const exe of exeNames) add(path.join(dir, exe), 'PATH')
  }

  if (platform === 'win32') {
    // Only fall back to the default location when the environment says nothing, so a
    // caller-supplied env (tests, odd setups) is never second-guessed by the real machine.
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)
    if (!roots.length) roots.push('C:\\Program Files')
    for (const root of [...new Set(roots)]) {
      const base = path.join(root, 'Blender Foundation')
      const dirs = listDirs(base).filter((d) => /^Blender/i.test(d)).sort((a, b) => versionKey(b) - versionKey(a))
      for (const d of dirs) add(path.join(base, d, 'blender.exe'), 'Program Files')
      add(path.join(root, 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe'), 'Steam')
    }
  } else if (platform === 'darwin') {
    add('/Applications/Blender.app/Contents/MacOS/Blender', 'Applications')
    add(path.join(home, 'Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender'), 'Applications')
  } else {
    for (const p of ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender']) add(p, 'system')
    for (const d of listDirs('/opt').filter((d) => /^blender/i.test(d)).sort((a, b) => versionKey(b) - versionKey(a))) {
      add(path.join('/opt', d, 'blender'), 'system')
    }
  }
  return out
}

// A path the user chose wins; then the usual places.
function findBlender({ configuredPath, ...opts } = {}) {
  if (configuredPath && isFile(configuredPath)) return { path: configuredPath, source: 'chosen' }
  for (const c of candidatePaths(opts)) if (isFile(c.path)) return c
  return null
}

// ---------------------------------------------------------------------------
// Running Blender
// ---------------------------------------------------------------------------

// Run a process to completion, keeping (a bounded amount of) its output.
function run(command, args, { timeoutMs, cwd, onData } = {}) {
  return new Promise((resolve) => {
    let log = ''
    let timedOut = false
    let child
    try {
      // No shell: arguments are passed as an array, so file names can't be interpreted as commands.
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ code: null, log: '', spawnError: err })
      return
    }
    const collect = (chunk) => {
      const text = chunk.toString()
      log += text
      if (log.length > LOG_LIMIT) log = log.slice(-LOG_LIMIT)
      if (onData) {
        try {
          onData(text)
        } catch {
          /* a listener must never break the run */
        }
      }
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
        }, timeoutMs)
      : null
    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      resolve({ code: null, log, spawnError: err })
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({ code, log, timedOut })
    })
  })
}

// Windows exit codes that mean the OS (or security software) stopped the process rather than Blender failing.
const BLOCKED_EXIT_CODES = new Set([3221225781, 3221225477, 3221225794, 3221226505, 3221225786, -1073741819, -1073741515, -1073740791])

// STATUS_SYSTEM_INTEGRITY_POLICY_VIOLATION: a code-integrity policy (Smart App Control) refused one of its files.
const POLICY_EXIT_CODES = new Set([3236495362, -1058471934])

// A plain-language message when the launch looks blocked, else null.
function explainLaunchFailure(r, platform = process.platform) {
  if (r && POLICY_EXIT_CODES.has(r.code)) {
    return 'Blender is installed, but Windows blocked one of its files, so it cannot start. This is usually Smart App Control ' +
      '(Windows Security → App & browser control → Smart App Control settings), which can stop files it does not recognise even in genuine programs. ' +
      'Restarting the PC or installing the latest Blender from blender.org may clear it.'
  }
  const code = r?.spawnError?.code
  const log = r?.log || ''
  const denied = code === 'EPERM' || code === 'EACCES' || code === 'UNKNOWN' || /access is denied|operation did not complete successfully because the file contains a virus|blocked by/i.test(log)
  const killed = r && BLOCKED_EXIT_CODES.has(r.code) && !/autorig/i.test(log)
  if (!denied && !killed) return null
  if (platform === 'win32') {
    return 'Windows or your security software stopped Blender from running. Open Windows Security → Virus & threat protection → Protection history and allow the blocked item, ' +
      'add Blender and the Animare data folder to the exclusions, or turn off Controlled folder access for them. Then try again.'
  }
  return 'The system stopped Blender from running (permission denied). Check that the Blender executable is allowed to run and try again.'
}

// → { version, problem }: problem says why Blender would not even tell its version (null when it did).
async function probe(blenderPath, runner = run) {
  const r = await runner(blenderPath, ['--version'], { timeoutMs: 30000 })
  const version = r.spawnError || r.code !== 0 ? null : parseVersion(r.log)
  if (version) return { version, problem: null }
  let problem = explainLaunchFailure(r)
  if (!problem && r.timedOut) problem = 'Blender took too long to start. Close other large programs and try again.'
  if (!problem && r.spawnError) problem = `Blender could not be started: ${r.spawnError.message}`
  if (!problem) problem = r.code === 0 ? 'The program chosen as Blender does not look like Blender. Choose it again in Settings.' : `Blender could not be started (code ${r.code}). Check that it opens on its own.`
  return { version: null, problem }
}

async function getVersion(blenderPath, runner = run) {
  return (await probe(blenderPath, runner)).version
}

// Why a Blender that was found can't be used → { code, error }. Only one whose version is known is called too old.
function whyUnusable(st) {
  if (st.version) return { code: 'too-old', error: `Blender ${st.version} is too old: version 2.80 or newer is needed.` }
  return { code: 'cannot-start', error: st.problem || 'Blender was found but could not be started. Check that it opens on its own.' }
}

// What the renderer shows in Settings.
async function getStatus({ configuredPath, runner = run, ...opts } = {}) {
  const found = findBlender({ configuredPath, ...opts })
  if (!found) return { available: false, path: null, source: null, version: null }
  const { version, problem } = await probe(found.path, runner)
  return {
    available: !!version && isVersionSupported(version),
    path: found.path,
    source: found.source,
    version: version ? version.text : null,
    tooOld: !!version && !isVersionSupported(version),
    problem,
  }
}

// Files come from the renderer, so treat every path as untrusted: relative, inside
// the temp folder, nothing sneaky.
function safeRelativePath(p) {
  const s = String(p || '').replace(/\\/g, '/')
  if (!s || s.includes('\0') || s.startsWith('/') || /^[a-z]:/i.test(s)) throw new Error(`Invalid file path: ${JSON.stringify(p)}`)
  const parts = s.split('/').filter((seg) => seg && seg !== '.')
  if (!parts.length || parts.some((seg) => seg === '..')) throw new Error(`Invalid file path: ${JSON.stringify(p)}`)
  return parts.join('/')
}

function relevantLines(log) {
  const lines = String(log || '').split(/\r?\n/)
  const warnings = []
  for (const line of lines) {
    // Old files trigger a burst of harmless colour-management notices when opened in a newer
    // Blender ("view transform 'Filmic Log' not found, setting to 'Filmic'") — not worth showing.
    if (/color_management|colour_management/i.test(line)) continue
    if (/\bwarning\b/i.test(line) || /^\s*\[animare\] (options|no visible)/i.test(line)) {
      const clean = line.trim().replace(/^\[animare\]\s*(warning:\s*)?/i, '')
      if (clean && !warnings.includes(clean)) warnings.push(clean)
    }
  }
  return warnings.slice(0, 12)
}

// The reason a conversion failed, as short as possible: the Python error message
// ("RuntimeError: This file has no meshes…") if there is one, else the last log lines.
function errorTail(log) {
  const lines = String(log || '').split(/\r?\n/).filter((l) => l.trim())
  const reasons = []
  for (const l of lines) {
    const m = /^\s*(?:[A-Za-z_.]*(?:Error|Exception)):\s*(.+)$/.exec(l)
    if (m && !reasons.includes(m[1].trim())) reasons.push(m[1].trim())
  }
  if (reasons.length) return reasons.slice(-2).join('\n')
  return lines.slice(-6).join('\n')
}

// files: [{ path, data }] (data: Buffer / Uint8Array / ArrayBuffer), main: the .blend's path in `files`.
// → { glb: Buffer, warnings: string[], log: string }; throws an Error with a user-readable message.
async function convertBlend({ blenderPath, files, main, timeoutMs = DEFAULT_TIMEOUT_MS, tmpRoot = os.tmpdir(), runner = run }) {
  if (!blenderPath || !isFile(blenderPath)) throw new Error('Blender was not found. Choose its executable in Settings.')
  if (!Array.isArray(files) || !files.length) throw new Error('No files to convert.')

  const entries = files.map((f) => ({ rel: safeRelativePath(f.path), data: Buffer.from(f.data.buffer ? new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength) : f.data) }))
  const mainRel = safeRelativePath(main)
  if (!entries.some((e) => e.rel === mainRel)) throw new Error('The .blend file is missing from the files sent.')
  if (!/\.blend$/i.test(mainRel)) throw new Error('Only .blend files can be converted.')
  const total = entries.reduce((n, e) => n + e.data.length, 0)
  if (total > MAX_INPUT_BYTES) throw new Error('These files are too large to convert.')

  const root = await fsp.mkdtemp(path.join(tmpRoot, 'animare-blend-'))
  try {
    const work = path.join(root, 'work') // the model + its textures, laid out as they were
    const tools = path.join(root, 'tools') // our script and the output
    await fsp.mkdir(tools, { recursive: true })
    for (const e of entries) {
      const dest = path.join(work, e.rel)
      if (!path.resolve(dest).startsWith(path.resolve(work) + path.sep)) throw new Error(`Invalid file path: ${e.rel}`)
      await fsp.mkdir(path.dirname(dest), { recursive: true })
      await fsp.writeFile(dest, e.data)
    }
    const scriptPath = path.join(tools, 'export.py')
    const outPath = path.join(tools, 'out.glb')
    await fsp.writeFile(scriptPath, EXPORT_SCRIPT)

    const args = [
      '--background',
      '--factory-startup', // ignore the user's add-ons / startup files
      '--disable-autoexec', // NEVER run scripts embedded in the file: it may come from anywhere
      '-noaudio',
      '--python-exit-code', '3', // a failing script fails the process
      path.join(work, mainRel),
      '--python', scriptPath,
      '--', outPath, work,
    ]
    const r = await runner(blenderPath, args, { timeoutMs, cwd: work })

    if (r.spawnError) throw new Error(`Blender could not be started: ${r.spawnError.message}`)
    if (r.timedOut) throw new Error(`Blender took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`)
    let glb = null
    try {
      glb = await fsp.readFile(outPath)
    } catch {
      glb = null
    }
    if (r.code !== 0 || !glb || glb.length < 20) {
      throw new Error(`Blender could not convert this file.\n${errorTail(r.log)}`.trim())
    }
    if (glb.toString('latin1', 0, 4) !== 'glTF') throw new Error('Blender produced an invalid file.')
    return { glb, warnings: relevantLines(r.log), log: r.log }
  } finally {
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// Electron wiring (the only part that needs Electron)
// ---------------------------------------------------------------------------

function registerBlenderIpc({ ipcMain, dialog, app, deps = {} }) {
  const status = deps.getStatus || getStatus
  const version = deps.getVersion || getVersion
  const convert = deps.convertBlend || convertBlend
  const writeFbx = deps.exportFbx || exportFbx
  const configFile = () => path.join(app.getPath('userData'), 'blender.json')
  const readConfig = () => {
    try {
      return JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {}
    } catch {
      return {}
    }
  }
  const writeConfig = (cfg) => fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2))

  ipcMain.handle('animare:blender-status', () => status({ configuredPath: readConfig().path }))

  ipcMain.handle('animare:blender-choose', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose the Blender executable',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Blender', extensions: ['exe'] }] : [],
    })
    if (res.canceled || !res.filePaths[0]) return status({ configuredPath: readConfig().path })
    const chosen = res.filePaths[0]
    const detected = await version(chosen)
    if (!detected) return { ...(await status({ configuredPath: readConfig().path })), error: (await status({ configuredPath: chosen })).problem || 'That does not look like Blender.' }
    writeConfig({ ...readConfig(), path: chosen })
    return status({ configuredPath: chosen })
  })

  ipcMain.handle('animare:blender-clear', () => {
    writeConfig({ ...readConfig(), path: null })
    return status({})
  })

  // Run `job(blender)` with the user's Blender, or say why it can't be used.
  const withBlender = async (job) => {
    try {
      const st = await status({ configuredPath: readConfig().path })
      if (!st.path) {
        return { ok: false, code: 'not-found', error: 'Blender was not found. Install it from blender.org, or choose its location in Settings.' }
      }
      if (!st.available) {
        return { ok: false, ...whyUnusable(st) }
      }
      return { ok: true, ...(await job(st.path)), blenderVersion: st.version }
    } catch (err) {
      return { ok: false, code: 'failed', error: err && err.message ? err.message : String(err) }
    }
  }

  ipcMain.handle('animare:blender-convert', (_e, payload = {}) =>
    withBlender(async (blenderPath) => {
      const { glb, warnings } = await convert({ blenderPath, files: payload.files, main: payload.main })
      return { glb, warnings }
    }))

  ipcMain.handle('animare:blender-export-fbx', (_e, payload = {}) =>
    withBlender((blenderPath) => writeFbx({ blenderPath, models: payload.models, embedTextures: payload.embedTextures !== false })))
}

module.exports = {
  EXPORT_SCRIPT,
  MIN_VERSION,
  parseVersion,
  isVersionSupported,
  candidatePaths,
  findBlender,
  getVersion,
  explainLaunchFailure,
  whyUnusable,
  getStatus,
  safeRelativePath,
  convertBlend,
  registerBlenderIpc,
  run,
  relevantLines,
  errorTail,
}
