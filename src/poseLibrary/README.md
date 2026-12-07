# Pose Library presets

Drop `.bvh` files into these folders and rebuild (or restart `npm run dev`) — they show up in the
**Pose Library** menu in the title bar. There is no list to edit.

| Folder        | What each file is                                   | How it is used                          |
| ------------- | --------------------------------------------------- | --------------------------------------- |
| `body/`       | A full-body pose — the last frame of the file is the pose  | Retargeted onto the character (same bone auto-matching as Import Animation) |
| `hand/`       | A hand pose — last frame, with finger bones            | Works on any rig, left or right hand    |
| `animation/`  | A whole animation                                   | Added as a clip, like Import Animation  |

* Sub-folders become filter chips (`body/sitting/cross-legged.bvh` → category **Sitting**).
* The file name becomes the pose name (`arms_crossed.bvh` → **Arms Crossed**).
* Hand files may hold one hand or both. A right-hand pose can be put on a left hand and vice versa.
* Body poses leave the fingers alone unless "Keep current hand poses" is switched off.
* Keep pose files single-frame; long animations belong in `animation/`.
* Newly saved body poses and clips include their source rest rig and are automatically retargeted to other rigs. Retargeted clips transfer bone rotations and hip translation, not source-specific mesh, morph or editable keyframe data. Older saved poses and clips without a source rig cannot be retargeted; save them again from their original character to enable retargeting.
* BVH files exported from Pose Finder or Animare end with a `# AnimareRestPose` line holding the exact rest pose the file was captured against. Leave it in: a single-frame pose is measured against it, and without it the retarget has to guess. It is kept when a pose is cut from frame 0.
* Sub-folders are categories, so `body/standing/`, `body/gesture/` and `body/action/` each get their own filter chip.
* Clips that travel (walking, sprinting, sliding, climbing) keep moving through the scene. The "Keep movement" tick next to Rendered cards (Animation tab) turns that off so they play on the spot; it is the same setting as "Remove built-in movement" in Animate. Previews always show the move on the spot.
* People can add their own types (for example "Dance") for the poses and animations they save, and move saved items between types from a card's menu. Preset types always come from these folders.
* **Add from file…** (or dropping files on the library) adds your own files without rebuilding. A `.bvh` is kept as it is and behaves exactly like a preset (on Body and Hand its last frame is the pose). On the Animation tab, a 3D model (FBX, GLB, glTF, DAE, .blend, zip/rar) is opened off-screen and each real animation in it becomes an entry with its source rig. Clips with no length, clips where nothing moves (T-pose / "Take 001" placeholders) and exact duplicates are skipped.
* **Export as BVH** (card ⤓ button or right-click menu) writes any body pose or animation out as a `.bvh`, including presets, imported files and clips you saved from Animate. Saved clips are written from their source rig, with a `# AnimareRestPose` line so they come back in exactly. The ⋯ menu can export all of yours on a tab as one zip. Hand poses made in the app are stored finger by finger and can't be exported as BVH.
