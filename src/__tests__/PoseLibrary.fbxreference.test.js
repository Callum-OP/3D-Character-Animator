// @vitest-environment jsdom
// Checks a real Mixamo FBX clip, retargeted the way the Pose Library imports it, against the clip the same FBX gives
// through Export mocap -> Import mocap on the base character. Uses the local references/ folder (not in git), so it
// is skipped where those files are missing.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { captureLibraryRig, retargetLibraryClip } from '../three/libraryRetarget.js'
import { pickLibraryClips } from '../three/poseLibraryFiles.js'
import { collapseNestedBoneDuplicates } from '../three/loadModel.js'
import { previewModelFromRoot, retargetPreviewBVH } from '../three/posePreviewRetarget.js'

const FBX = 'references/Running Slide.fbx'
const REF = 'references/Running slide.bvh'
const BASE = 'public/models/Base_rigged.glb'
const have = [FBX, REF, BASE].every((p) => fs.existsSync(p))

const buf = (p) => {
  const f = fs.readFileSync(p)
  const ab = new ArrayBuffer(f.length)
  new Uint8Array(ab).set(f)
  return ab
}
const loadBase = async () => {
  const scene = (await new GLTFLoader().parseAsync(buf(BASE), '')).scene
  scene.updateMatrixWorld(true)
  return scene
}

describe('Mixamo FBX clips in the Pose Library', () => {
  it.skipIf(!have)('match the mocap round trip on the base character (no broken back)', async () => {
    const fbx = new FBXLoader().parse(buf(FBX), '')
    fbx.updateMatrixWorld(true)
    // Skin order, as loadModel lists them (the order that used to twist the spine).
    const set = new Set()
    fbx.traverse((o) => { if (o.isSkinnedMesh) for (const b of o.skeleton.bones) set.add(b) })
    fbx.traverse((o) => { if (o.isBone) set.add(o) })
    const bones = collapseNestedBoneDuplicates([...set])
    const rig = captureLibraryRig({ root: fbx, bones })
    const nodes = []
    fbx.traverse((o) => { if (rig.nodes.some((n) => n.uuid === o.uuid)) nodes.push(o) })
    const [clip] = pickLibraryClips(fbx.animations, nodes)

    const a = await loadBase()
    const b = await loadBase()
    const mine = retargetLibraryClip({ clip: clip.toJSON() }, rig, previewModelFromRoot(a))
    const ref = await retargetPreviewBVH(fs.readFileSync(REF, 'utf8'), b, 'ref')
    const ma = new THREE.AnimationMixer(a)
    ma.clipAction(mine).play()
    const mb = new THREE.AnimationMixer(b)
    mb.clipAction(ref).play()
    // Spine1 is left out: the reference was made before mixamorigSpine1 was matched by name, so it kept that bone
    // straight and put its bend into Spine2. Spine2's world rotation (and everything above it) still has to agree.
    const names = ['Hips', 'Spine', 'Spine2', 'Neck', 'Head', 'LeftArm', 'RightForeArm', 'LeftUpLeg', 'RightLeg']
    let worst = 0
    for (let t = 0; t < clip.duration; t += 0.1) {
      ma.setTime(t); a.updateMatrixWorld(true)
      mb.setTime(t); b.updateMatrixWorld(true)
      for (const n of names) {
        const qa = a.getObjectByName(n).getWorldQuaternion(new THREE.Quaternion())
        const qb = b.getObjectByName(n).getWorldQuaternion(new THREE.Quaternion())
        worst = Math.max(worst, THREE.MathUtils.radToDeg(qa.angleTo(qb)))
      }
    }
    expect(worst).toBeLessThan(6)
  }, 120000)
})
