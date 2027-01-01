# 3D Character Poser & Animator

Animare 3D Animator is a low memory 3D character and scene animation tool for setting up and recording 3D animations. It is designed to import rigged characters or objects created from other 3D tools, move or pose them, animate them, set up cameras and shots, add attachable props to characters as well as physics (dangle, ragdoll or cloth physics), and export the final video all locally in the browser or as a desktop app.

The app keeps the original material look, supports character animation and
mocap retargeting, allows mesh-level edits for accessories and clothing, and adds sveral scene staging workflows such as cameras, lighting, art styles, scene props, root motion, cloth, and ragdoll-style motion. Allowing you to animate not just characters performing actions but also objects moving, cameras moving or camera cuts and changes to lighting. Everything runs client-side so no account required, no cloud or backend, and no file leaves your machine unless you explicitly export it.

## Features

- **Character import and viewing** — load rigged `.glb`, `.gltf`, and `.fbx`
  characters, inspect the rig, mesh count, bone count, and animation clips, and
  unload models to free GPU memory when switching assets.
- **Shading and lighting** — choose **Flat colour**, **Toon** (a flat 2D-drawing look with
  one crisp shadow colour and a bright edge), **Cartoon**, **Soft Anime**, **Hand-Painted** (visible brush strokes),
  **Low-Poly** (big flat facets; the model itself is not changed), **Studio** or **Realistic** shading,
  tune key-light direction/intensity/height, apply a screen-space outline,
  soften toon shading, and set how strongly skin edges light up (**Skin glow**), and override materials per mesh. Lighting presets include
  Front, Side, Rim, and Top, with optional ground shadowing, different preset styles include flat, anime, 2D anime, cel shaded, hand-painted, low-poly, realistic and noir.
  The **Material** tab changes the surfaces themselves, with matching Toon, 2D Anime, Hand-Painted (brush strokes) and
  Low-Poly (low-quality textures) presets.
- **Pose workflow** — select bones from the viewport or the bone tree, rotate or
  manipulate them with gizmos, save/load/reset poses as JSON, switch gizmo space,
  filter deform bones, and undo edits with a consistent pose history. Hand poses
  and curl controls support recognised finger rigs, including Mixamo Y Bot FBX rigs.
  In Pose mode, Move bends recognized limbs without stretching their bones, keeping
  hands and feet near their starting positions where possible. **Limit hip movement**
  stops the hips at the limbs' reach; **Let limbs follow** allows further movement,
  bringing hands and feet along when needed. Tick **Lock hip movement** to
  restore the previous hip Move behaviour. Library poses keep their hip movement
  when applied to a different rig, scaled to that character's hip height.
- **Face Rigger and expressions** — Tools → **Face Rigger…** gives a character's
  face expressions, as shape keys (the standard, and the default) or as **face
  bones**, in the browser as well as the desktop app (no Blender needed). It finds
  the face mesh (by the head bone, or the top of the model; a face split into one
  part per material is picked up whole, and so is one mesh holding several materials, each part rigged as what it
  is) and places 17 markers (eye centres, upper and lower eyelid edges, eye
  corners, brows, mouth corners, lips, nose, chin and jaw hinge; the lids and mouth corners are fitted to the
  openings in the skin, and closed lips to the crease between them; the window also picks whether to keep, add or replace the inside of the mouth, and says why),
  which you check and drag in front and side views, with
  left/right mirroring and undo. You can preview any shape or expression before
  building. Separate eye, brow and mouth parts place their markers exactly, which
  suits flat anime faces. It adds up to the full set of 52 shape keys named like Apple ARKit's (`jawOpen`,
  `mouthSmileLeft`, `eyeBlinkRight`, `mouthRollLower`, `tongueOut`…), so face capture data drives them directly, built at the rest pose and taken through
  each vertex's skinning so they move correctly on rigged faces. Each
  expression preset can also be added as a shape key of its own (`Expr Smile`,
  `Expr Sad`…), so expressions appear in the shape-key sliders. Lips that touch
  are told apart by the mesh's connections, so the mouth really opens; teeth and
  tongue pieces behind the lips follow the jaw as one piece, and a tongue (the model's own or a generated one)
  sticks out for `tongueOut`. Meshes stored as loose triangles work too. It can also make a
  **mouth inside** (the inside of the mouth, upper and lower teeth and a tongue,
  each optional, with your own colours, size, depth and teeth placement), added
  to a face that has none or replacing the model's own while the rig is on. It is
  fitted behind the face's skin and covers its mouth opening, and opens with the jaw.
  Lips modelled as one joined surface can be cut apart along the lip line so they
  open (removing the rig puts them back). Eyes look up, down,
  in and out: eyeballs (a separate eye mesh, or eyeballs inside the face) turn
  about one shared centre, the lids follow a little, and a flat painted eye's
  iris and pupil slide while its white stays put. Eyelashes ride on the lid
  edge, and brows made as their own part move whole. A smaller essential
  set uses less memory, and the model's own shape keys are kept. Marker
  layouts can be saved and reused: on the same model they load exactly, and on
  another model they are fitted to that face's eyes. The bone version adds 22
  face bones under the head (jaw, tongue, lips, mouth corners, cheeks, nose, brows,
  eyelids and eyes) skinned with the same weights. They only turn, never move, so
  they pose, key, and export like body bones, BVH included. The face rig is saved with
  projects and scene layouts, exported in glTF/GLB, and undoable. The **Face** tab of
  the Pose Library (and *Face & Expressions* in the Pose panel) has 31 expression
  presets (happy, sad, angry, surprised, winks, visemes for speech…) with a
  strength slider, a replace or add-on-top mode, and saving of your own
  expressions. They drive face shape keys or face bones, whichever the character
  has (shape keys first when it has both, with a choice). A character with no
  face rig gets a note saying so. Presets also work on characters that already have face shape keys
  named the ARKit, Character Creator, Blender, VRM or VRoid way. **Key position**
  in Animate keys the face.
- **Sound and lip sync** — import a voice or music (WAV, MP3, OGG, M4A, FLAC; up to 10 minutes) from **Sound & lip sync** in
  Animate, File → Import, or by dropping it on the viewport. It is drawn as a waveform on the timeline, plays in step with
  the animation, is saved in the project, and goes into recorded videos (MP4 and WebM). Set its start time and volume, or
  mute it. **Generate lip sync** listens to the voice and writes mouth keyframes on the selected character, on its
  face shape keys or its face bones, with **Strength** and **Smooth** sliders. It runs on your computer and works in any language.
  The lips do most of the talking: the jaw moves gently, and on a face with a mouthClose shape (the Face Rigger's has one)
  the lips close over it instead of it snapping shut.
  Vowels and pauses follow the voice; lip-closing sounds (M, B, P) are a best guess, and music or several voices at once
  confuse it. Redoing it replaces only its own keys and other mouth keys while the sound plays; eyes, brows and body are kept.
  One sound per scene; image sequences, BVH and 3D exports do not include it.
- **Mesh editing** — work in Mesh mode to move, rotate, and scale individual
  parts such as eyes, hair, clothing, accessories, and facial features. Each mesh
  part has its own transform controls, reset tools, pivot behaviour, and trackable
  undo history.
- **Animation** — play baked animation clips or build in-app keyframe
  animation for bones, parts, cameras, lights, and root motion. Set duration,
  FPS, scrub the timeline, preview playback, and save/load clips locally.
- **Motion path** — tick **Motion path** in Animate to outline where the character
  (or the selected keyed object) is on the frames before (orange) and after (blue)
  the current one. Choose how many outlines to show each side and how many frames
  apart they are, and turn down their visibility if they are too bright. It is hidden during playback and never appears in exports.
- **Speed curves** — open **Speed** in Animate, pick the
  part between two keys and choose **Steady**, **Ease in**, **Ease out**, **Ease in & out**,
  **Hold** or **Bounce**, or drag the two dots on the curve to shape it yourself. A **Strength** slider makes the
  effect gentler or stronger. It works on
  your own keyframes and on moving objects. Imported and built-in clips get one curve for the
  whole clip, which can be split into parts; the change goes into a copy, so the original
  clip is never altered.
- **Cameras and shots** — place multiple cameras from the current view, look
  through any camera, adjust FOV, keyframe camera motion, and add cuts to switch
  camera views at specific times. Rendering and video export follow the active
  camera and cut timing. The main camera (the free view) can also follow the
  active character as it moves.
- **Mix clips** — turn two clips into one: play one and then the other with a smooth
  change (walk to run, matched so the steps line up), or both at once (a wave from
  the arms over a walk). In Animate, under **Clips → Mix two clips**; the originals are kept.
- **Mocap import and retargeting** — import BVH motion capture, auto-map bones by
  body part and side, manually correct any mapping in the mapping editor, and
  retarget motion onto the loaded rig. Converted clips can be applied as a pose or
  baked into editable keyframes.
- **Webcam motion capture** (Tools menu) — your character copies your face, upper body
  or whole body live from a camera, including fingers. Record a take and save it as a
  new clip, or add just the face to an animation you already have. Tracking runs on
  your own computer: the picture is never saved or sent anywhere.
- **Tidy Poses** (Tools menu) — clean up a clip's foot sliding, shaky jitter,
  floor clipping and over-rotated joints, and optionally turn it into a
  seamless loop. It can also add travel from the footsteps (easing to a stop
  after the last stride), keep every pose on the ground by its lowest body
  part with adjustable smoothness, and make the upper or lower body move more
  subtly or more exaggerated. Works on any of the active character's clips (baked,
  imported, or mocap-retargeted); the source clip is only changed if you
  explicitly choose to replace it. Saving selects the result as the active
  clip so you can play/scrub it immediately from the Animate panel.
- **Scene props and layout** — add backgrounds and props from `.glb`, `.gltf`, or
  `.fbx`, arrange them in the scene, move/rotate/scale them, select multiple
  objects together, and save/load scene layouts. Props can follow a character
  bone, with attach/detach changes keyed to the All animation playhead. The app
  also supports root motion capture for characters that walk through the scene
  instead of staying fixed in place.
- **Particles** — add **smoke, sparks, rain, magic sparkles, a magic swirl, a magic burst or a fiery explosion** from **Add particles** in the
  Objects panel (or Edit → Add → Particles). An effect is an object like any other: move, turn and resize it, keyframe it, or
  attach it to a bone or another object. Change its amount, size, speed, spread, colours, brightness and more, and set
  when it starts and how long it lasts. It runs live while nothing is playing; once you play or scrub, every
  frame is worked out from the timeline, so videos and image sequences always match. Smoke and sparks from a moving
  effect are left behind in the air (after an edit, play once from the start so the path is known before scrubbing).
  Bright effects shine with **Glow** on. Particles are not lit, cast no shadows and are not included in 3D exports.
- **Cloth and secondary motion** — enable cloth simulation on selected meshes to
  drape clothing or accessories against the character body, with live simulation
  controls, optional spatially indexed collisions with other visible meshes or
  with the unmoving faces of the same mesh,
  and a reset/restore workflow. Dangle-bone physics adds lightweight
  jiggle and secondary motion for hair, accessories, and loose parts.
- **Game cloth and hair** — clothes and hair that move the way they do in a game: a few swinging points carry each garment and
  keep it off the body, and the graphics card moves the mesh, so dense models stay quick. In Mesh mode, **Add cloth & hair physics**
  finds the clothing and hair by the names of the parts and gives each a fitting preset (hidden outfits too); or select parts and
  use **Mesh Physics → Game cloth**. Presets: T-shirt, shirt under a jacket, hoodie, jacket, long coat, shorts, trousers, skirt,
  cape, scarf, short hair, long hair, and ponytail / tail / ears, each with sliders for looseness, springiness, drag, gravity and
  how it is held. Long hair modelled as separate locks swings lock by lock (**Separate locks**; hair set up before this setting moves
  as one mass until it is raised), and a jacket or hoodie stays off the shirt under it, and a loose shirt off the waistband it hangs over. Parts of one garment (split by material, or its cords and pockets) move as one. A character with several outfits has them all set up at once, each by
  what is in it: clothes of one outfit never touch or push those of another, and hair or shorts worn with more than one can have
  their own settings while an outfit is on (**Own settings in …**). It runs while playing, in recorded
  videos and in **Save all as images**; paused or scrubbed frames and 3D exports have the clean pose. See `src/three/gameCloth.js`.
- **Add bones to hair, hoods and capes** — in Mesh mode, pick faces across one or more compatible skinned parts, choose how many bones and chains, and the bones and skin weights are built for you. New rigs attach to the original skeleton by default; attaching one added rig to another is an explicit opt-in. Duplicate a rig with its physics, then edit its face selection and settings. The newest rig controls overlapping faces. Deleting never removes dependent rigs automatically. Rigs are saved with projects and scene layouts, restored before saved poses, included in glTF/GLB exports, and undoable.
- **Blend clothing with body** — in either Pose view, blend the original body skinning with the added-bone skinning so clothing can follow body bends while its added bones can still swing during animation. This is an approximate blend, limited to the four strongest retained influences, not a cloth simulation. It applies to rigs created with Add bones, whose original weights are available; existing imported dangle bones are not changed. Turning it off restores the added-bone weights. The setting is saved per character with projects and scene layouts.
- **Object ragdoll** — select a 3D object (or several) and press **Ragdoll** in Animate → **Ragdoll, slice and explode**: it falls over from where it
  is at the playhead, bumping into the ground, scenery, characters and the other falling objects. **Push** and **Falls** set how
  hard and which way it is knocked. The fall is saved as ordinary movement keys.
- **Explosion** — right under Ragdoll, for objects (Animate → **Ragdoll, slice and explode**) and characters (Animate → **Character** → Ragdoll, slice and explode). **Explode**
  breaks it into solid chunks at the playhead that fly, tumble and land. **Pieces** and **Strength** set how many and how hard;
  **Explosion effects** adds a fireball that turns into smoke. The original is not deleted: it shows until the blast, and
  undoing (or deleting the "pieces" object) makes it whole again. Chunks do not push other objects, and 3D exports hold the
  chunks as they are at the current moment, without their movement.
- **Slice** — in the same place, for objects and characters. Press **Draw slices** and drag lines across it in the view: each line
  cuts through whatever it crosses, so you can take off an arm and leave the body whole. **+ Level** and **+ Upright** add straight
  cuts through the middle, and every slice has a slider to move it. Then the pieces **Fall apart**, **Explode**, or become
  **Separate objects**: real objects in place of the original, with no simulation (a character is hidden, not deleted). Undo reverses it.
  **Put back together** (also under Explosion) removes the pieces and their fall at any time; **Clear slices** does so too.
- **Limp pieces (ragdoll)** — a tick box in Slice and Explosion for characters, on to begin with. Each piece keeps its joints, so arms and
  legs fold and flop as they land instead of falling as stiff lumps. Dangle bones (hair, tails) are worked out as part of the fall;
  soft cloth and swing areas keep moving on the pieces while playing. The full cloth simulation (Drape) does not run on pieces.
- **Ragdoll and physics-based motion** — bake a ragdoll-style animation from a
  posed character or motion clip, then reuse it as a generated clip with the same
  timeline and export flow as other animation data.
- **Light and camera keyframing** — animate lights as part of the same timeline,
  giving you more control over cinematic presentation and interactive shot setups.
- **Export pipeline** — save or copy transparent PNG stills at 1×/2×/4× viewport sizes
  (clipboard copying requires a browser that supports image clipboard writes),
  record WebM video from the current camera view, export animation clips as BVH,
  and use fullscreen capture for screen recordings and presentation work. Play
  All and video export can optionally stop when the shortest active character
  clip ends.
- **Blender outfits** (desktop app, needs Blender) — a `.blend` with its clothes in collections such as `Outfit_School`
  and `Outfit_Hoodie` opens with all of them, wearing the one that was visible. Switch with **Outfit** in the
  right-click menu, the Objects panel or the Parts panel (Mesh mode). See `electron/BLENDER.md` for the names it recognises.
- **Hide everything else** — `Shift+H`, the right-click menu or the button in the Objects and Parts panels leaves only
  the selection showing (in Mesh mode, only the selected parts of that model); use it again to bring the rest back. 3D
  exports leave out hidden objects and parts, unless you switch that off in the Export panel.
- **FBX and Unity export** (desktop app, needs Blender 2.80+ installed) — save the scene as one `.fbx` with its
  skeletons, textures and selected animations, or as a `.unitypackage`: every character and object as its own
  `.fbx` at its own origin, with every clip named and split, textures, and the import settings (Humanoid or Generic rig,
  normal maps) already made. Double-click it with a Unity project open. Object motion, cameras and lights are not
  included, and see-through materials may need their Surface Type set in Unity.
  With **Add physics setup** on (Export panel ▸ Export to Unity), each character also gets a prefab: its Game cloth and
  hair move in Unity as they do in the app (on the graphics card, so it costs little), all outfits are there with a switcher, and materials and an animator are set up.
- **Extra usability tools** — one-click presets, help overlays, per-part hide/
  show controls, FPS/memory readouts, a reference grid, and a practical UI tuned
  for quick iteration.

### Supported file formats

| Format        | Extensions     | Notes                                                        |
| ------------- | -------------- | ----------------------------------------------------- |
| glTF (binary) | `.glb`         | Recommended. Rig + baked animations carry over.             |
| glTF (JSON)   | `.gltf`        | Self-contained files; external `.bin`/textures aren't fetched. |
| Autodesk FBX  | `.fbx`         | Loaded on demand (the FBX parser is code-split).            |

> **Draco compression is not supported yet.** If a Blender glTF export uses it,
> re-export with *Compression* unchecked — the app surfaces a clear message if it
> hits a Draco file.

## Getting started

Requires [Node.js](https://nodejs.org/) 18+.

```bash
npm install
npm run dev        # start the Vite dev server (prints a local URL)
```

Then open the printed URL, and either click **Load .glb / .gltf / .fbx** or drag
a model file onto the viewport.

### Other scripts

```bash
npm run build         # production build into dist/
npm run preview       # serve the production build locally
npm run test          # run all vitest unit tests
npm run test:watch    # run tests in watch mode
npm run package:itch  # build and create 3d-character-animator-itch.zip (Windows)
```

### itch.io upload

For a zip file to use in sites like itch.io run:

```bash
npm install
npm run package:itch
```

On the itch.io embedded page, the host or browser may block image clipboard
access and the ability for the app to open project files.

### Run as a desktop app (Electron)

```bash
npm run electron:dev    # Vite dev server (HMR) + Electron window
npm run electron:start  # production build of the frontend, opened in Electron
```

Windows installers (NSIS, x64 + arm64) are produced in `release/` with:

```bash
npm run electron:build
```

The desktop shell lives in [`electron/main.cjs`](electron/main.cjs): hardware
acceleration stays on, page/pinch zoom is locked (the app zooms the 3D camera
itself), and the renderer is sandboxed. WebGL context loss (GPU reset) is
handled in `src/three/scene.js`.

If a project save fails, a warning stays visible until acknowledged. The desktop
app waits for ongoing saves before closing; if saving fails, it stays open so
you can retry, cancel, or explicitly choose **Don't save** to discard changes.
In browsers without file-system access, saving uses a download, whose completion
cannot be verified by the app.

### Build for the Microsoft Store (MSIX)

Build and package the desktop app for the Microsoft Store (both arm64 and x64)
in one command:

```bash
npm run build-store
```

This outputs `release/Animare3DAnimator_<version>.msixbundle` — a single
multi-architecture bundle to upload to Partner Center. The per-architecture
`.appx` files electron-builder creates are alongside it in `release/`.
The MSIX package targets Windows 10 version 1809 (build 17763) or later.
The package identity (`appx` block in `package.json`) must match the identity
Partner Center gives the listing; the Store tile images are in `build/appx/`.
> The command runs: clean `release`, build the frontend, package x64 and arm64
> with electron-builder, then combine them into one `.msixbundle`. Needs the
> Windows SDK (for `makeappx`).

## Deployment (GitHub Pages)

The app is a pure static site, so it deploys to GitHub Pages with no backend. A
workflow at [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds
and publishes `dist/` on every push to `main`.

One-time setup: in the repo, go to **Settings → Pages → Build and deployment →
Source** and select **GitHub Actions**. After the next push to `main`, the site
goes live at:

```
https://callum-op.github.io/3D-Character-Animator/
```

Because this is a *project* Pages site (served from a `/<repo>/` subpath), the
Vite build sets `base: '/3D-Character-Animator/'` (see `vite.config.js`). Local
`dev`/`preview` still run at `/`. If the repo is renamed, update that `base`.

## Usage

1. **Export** your character from Blender as `.glb` (glTF binary, with rig and any
   baked animations), or use an `.fbx`.
2. **Load** it via the button or by dragging the file onto the viewport.
3. **Orbit** with the mouse (left-drag rotate, right-drag pan, scroll to zoom).
   The camera automatically frames the model on load.
4. The **Model** panel shows the name, format, mesh count, bone count, and any
   animation clips. **Unload model** frees its GPU memory.
5. The **Material** panel picks the shading mode (Unlit / Toon / Standard), the
   toon shadow-band count, the key-light intensity/direction/height (ignored in
   Unlit mode), an optional black outline with a width slider, a global **Soften**
   control, and **per-mesh** overrides (outline on/off + Full/Soft/Flat shading —
   set the face mesh to *Flat* with its outline off to keep it clean).
6. The **Pose** panel lists the rig's bones. Click a bone dot in the viewport or
   a name in the tree to select it, then drag the rotate gizmo. Save/Load/Reset
   poses (JSON), Undo edits, toggle the bone overlay, filter names, hide
   non-deform bones, and switch the gizmo between local/world space.
7. The **Animation** panel plays baked clips (pick one, then Play/scrub/loop/speed)
   or authors an in-app keyframe animation: pose a bone, set the insert time, and
   **Key bone** / **Key all posed** to add keyframes, then Play to preview and
   Save/Load the animation as JSON. (Stop returns to the rest pose so you can keep
   editing.) Under **Clip / mocap** you can also **Import mocap (.bvh)** to
   retarget a motion onto the rig (a mapping editor appears — accept the
   auto-guess or correct any bone slot, then **Retarget**), and turn any clip into
   a single pose (**Frame → pose**) or editable keyframes (**Bake → keys**).
   Duplicate clip names on a character are automatically numbered, including
   clips restored from projects and imported from BVH, Pose Finder, or clip files.
   In the **Clips** tab, tick clips in playback order to combine them; use the
   row menu for clip tools or × to delete an imported or generated clip. Press ×
   on a checked clip to delete all checked imported or generated clips; built-in
   clips are kept.
   **Ground clip** creates a copy that keeps the character's lowest visible mesh
   point at the ground level during playback and scrubbing, including when it
   would otherwise be below the floor. The setting is saved with the clip and
   project; BVH exports sample it at the export frame rate.
   BVH exports include an Animare rest-pose comment after the motion data so
   reimporting preserves the first pose and joint orientations. The motion
   data remains standard BVH, but some other readers may reject the trailing
   comment. Removing it reverts Animare's importer to first-frame rest-pose
   estimation. BVH is sampled at
   the export frame rate and carries root translation and joint rotations,
   not animated scale or non-root joint translation.
   **Tools ▸ Webcam motion capture…** drives the character from a camera. Choose
   **Face & head**, **Upper body** or **Full body**, press **Start camera**, sit or
   stand naturally and press **Set neutral pose**, then **Record**. Save the take
   as a new clip, or add it to the current animation from the playhead. The face
   needs shape keys (**Tools ▸ Face Rigger…** can add them); the body needs a
   humanoid skeleton. Details: [electron/WEBCAM_MOCAP.md](electron/WEBCAM_MOCAP.md).
   From the title bar's **Tools** menu, **Tidy Poses…** cleans up foot
   sliding, jitter and floor clipping on any of the character's clips, and
   can turn one into a seamless loop. Pick a clip and a preset (or leave
   everything at its default — it's safe to run as-is), hit **Run** to see
   a plain-language summary of what changed, then **Save as new clip**
   (the original is left alone) or tick **Replace the original** to
   overwrite it instead, with a confirmation first.
8. Switch to **Mesh** mode (toolbar or key `3`) to adjust individual parts: click
   a part in the viewport or the **Parts** list, drag the gizmo (`W` move /
   `E` rotate / `R` resize) or type exact values, and **Key part** to animate it
   on the timeline.
   The grey outer circle on the Resize and combined Transform widgets resizes
   all axes together: drag away from the centre to grow, or towards it to shrink.
   In viewport settings, **Transform outer circle** can instead be set to Rotate;
   Resize is the default. Selections without combined resizing retain rotation.
9. The **Cameras** panel places cameras: orbit until the shot looks right, then
   **+ Add camera (from this view)**. Select a camera to move, rotate, or resize
   its visible body with the Object-mode gizmo; use the viewport's frame button
   to focus on it. The Objects, Cameras, and Lights panels provide exact
   position, rotation, and scale fields; transform edits and viewport framing
   can be undone with Ctrl+Z. Click 📷 (or press `0`) to look through it — PNG export and
   **Record video** capture that view. Key its transform from the Animate panel
   or **Key camera** at two times to glide between placements; **Cut here**
   switches the view to that camera at the insert time, so several cameras can
   cover one animation like film shots (the view cuts automatically during
   playback and recording). Tick **Main camera follows active character** to
   make the free view move as far as the character does, on Play, when stepping
   or scrubbing either way, and in exports; it is saved with the project, and
   placed cameras are not affected. Placed lights can likewise be selected, transformed,
   framed, and keyed from Animate.
10. The **View** panel toggles the reference grid and switches between a
    transparent background (the default, for compositing) and a solid colour.

## Tech stack

- **[Vite](https://vitejs.dev/) + [React](https://react.dev/)** (JavaScript, not TypeScript)
- **[Three.js](https://threejs.org/)** — `GLTFLoader`, `FBXLoader`, `OrbitControls`
- **[Zustand](https://github.com/pmndrs/zustand)** for app state
- **[MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe)** (Apache-2.0) for webcam tracking
- **[Electron](https://www.electronjs.org/)** for the packaged Windows desktop build (MS Store)

## Project structure

```
src/
  App.jsx               # top-level layout: viewport + sidebar
  index.css             # global styles
  main.jsx              # React entry point
  store.js              # Zustand store (UI + model info)
  three/
    scene.js            # scene manager singleton (on-demand rendering, disposal)
    loadModel.js        # format dispatch: GLTFLoader / FBXLoader + deep dispose
    materials.js        # unlit/toon/standard material modes (non-destructive)
    outline.js          # inverted-hull outline via three's OutlineEffect
    posing.js           # bone gizmo, pickable bone dots, undo, rest pose
    poses.js            # pose JSON format + file save/load
    animation.js        # AnimationMixer: baked clips + in-app keyframe clips
    bvh.js              # BVH mocap import + retarget onto the loaded rig
    objects.js          # scene props/backgrounds + move/rotate/scale gizmo
    meshedit.js         # Mesh mode: pick parts, pivot-centred gizmo, keyframes
    cameras.js          # placeable cameras: rigs, view-through, cuts, keyframes
    materials.js        # material layer management
    clipLibrary.js      # animation clip management
    clothmod.js         # cloth simulation
    lights.js           # scene lighting
    limits.js           # bone rotation/position limits
    localdb.js          # local storage via IndexedDB
    ragdoll.js          # ragdoll physics
    mocap/              # webcam motion capture: tracking, solving, recording
    undoPriority.js     # undo system state priority
    Viewport.jsx        # canvas host + drag-and-drop + mode/keyboard shortcuts
  panels/
    Accordion.jsx       # collapsible panel component
    EditableValue.jsx   # editable input field component
    TabGroup.jsx        # tab switcher component
    RadialScale.jsx     # radial scaling tool UI
electron/                # Electron desktop shell
  main.cjs               # main process: window, app:// protocol, GPU/zoom settings
build/                   # packaging resources (app icon, Store tile images)
scripts/                 # itch.io packaging, Electron dev runner, Store bundling
```

## Possible Future Work

### Auto Rigger
The desktop Auto Rigger uses an installed Blender to generate a humanoid skeleton and weights locally. Generated bones have unprefixed names such as `Hips` and `LeftUpLeg`; previously exported models are not renamed. Check the detected markers in both views before rigging; existing skeletons are replaced. Upper-leg weights are separated near the centre seam, thumb tips follow their distal bone when their ownership is clear, and nearby layers receive smoothly blended weights. A dressed body (skin inside a shirt inside a jacket) is weighted as one solid, so the layers bend together instead of ballooning apart, and where trouser legs touch, the crotch is read from how their surfaces join. Parts named as hair follow the head all the way down (swing them with Game cloth), and headphones, glasses or a hat keep their shape and follow one bone; hair and headwear are also ignored when the neck is looked for, so name those parts. Skinning cannot guarantee collision-free clothing in every pose, so test animations and refine the rig as needed. Facial shape keys are made separately by the Face Rigger (see Features). Future work could include in-app weight editing and painting the face shapes by hand.

### Pose Saving
While the app works well at importing mocap files for animation it is not as great when it comes to building animations from scratch, the first thing to combat this would be a way to directly save and access poses, maybe even with a preset library of not just full body poses but also hand poses so users are not starting from scratch. This could be improved further with sliders, especially for hands a slider to change and transition from open hand to closed fist.

### Change Packager?
Changing the packager for the app? 
Originally Tauri had been used briefly but encountered issues with some of the keyboard controls and features not being accessible such as zoom and scroll and was unable to find an alternative way to get them working so Electron was used instead. While Electron works at keeping the app exactly how it should look and work on the web it increases the size of the app and increases memory usage, with this being a low memory app decreasing memory usage is important. Rebuilding app from scratch to not need Electron would be too much work and other alternative packagers may have the same issues as Tauri anyway, will continue to experiment with this to see what options are available and whether they are worth it, supposedly there isn't much difference in resting memory usage between Tauri and Electron anyway only file size. For now Electron is the safe option, the app works well with it and there are no issues that will change the functionality of the app.