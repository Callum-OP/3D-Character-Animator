// @vitest-environment node
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as THREE from 'three'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { retargetPreviewBVH, previewModelFromRoot } from '../three/posePreviewRetarget.js'
import { buildNameMatch, buildSlotMapping, mergeNames, parseBVH, retargetParsed } from '../three/bvh.js'
import slide from '../poseLibrary/animation/action/slide.bvh?raw'
import run from '../poseLibrary/animation/locomotion/run.bvh?raw'
import sneak from '../poseLibrary/animation/locomotion/sneak.bvh?raw'
import sprint from '../poseLibrary/animation/locomotion/sprint.bvh?raw'

function sourceClip(text) {
  const { skeleton, clip } = new BVHLoader().parse(text)
  const root = skeleton.getBoneByName('Hips')
  const mixer = new THREE.AnimationMixer(root)
  mixer.clipAction(clip).play()
  return {
    clip,
    frame(index) {
      mixer.setTime(Math.min(index * 0.033333, clip.duration - 0.00001))
      root.updateMatrixWorld(true)
    },
    position(name) {
      return skeleton.getBoneByName(name).getWorldPosition(new THREE.Vector3())
    },
  }
}

function elbowAngle(pose, side) {
  const arm = pose.position(`${side}Arm`)
  const elbow = pose.position(`${side}ForeArm`)
  const hand = pose.position(`${side}Hand`)
  return THREE.MathUtils.radToDeg(arm.sub(elbow).angleTo(hand.sub(elbow)))
}

async function loadBase() {
  const file = fs.readFileSync('public/models/Base_rigged.glb')
  const gltf = await new GLTFLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
  return gltf.scene
}

// The clip as Import Animation / the library puts it on the character (travel kept).
async function importOnto(root, text, name) {
  const parsed = await parseBVH({ name: `${name}.bvh`, text: async () => text })
  const model = previewModelFromRoot(root)
  const targetNames = model.bones.map((bone) => bone.name)
  parsed.autoNames = buildNameMatch(targetNames, parsed.bones)
  const slots = buildSlotMapping(targetNames, parsed.bones, model.bones, parsed.skeleton.bones)
  const { names, hip } = mergeNames(parsed.autoNames, slots)
  const { clip } = await retargetParsed(parsed, model, names, hip, name, { preserveFootRest: true })
  return clip
}

describe('travelling presets start where the character stands', () => {
  // These files' saved rest pose was captured metres away from their first frame; the clip must not start there.
  it.each([['slide', slide], ['run', run], ['sprint', sprint]])('%s', async (name, text) => {
    const root = await loadBase()
    root.updateMatrixWorld(true)
    const hips = root.getObjectByName('Hips') || root.getObjectByProperty('isBone', true)
    const rest = hips.getWorldPosition(new THREE.Vector3())
    const clip = await importOnto(root, text, name)
    const mixer = new THREE.AnimationMixer(root)
    mixer.clipAction(clip).play()
    mixer.setTime(0)
    root.updateMatrixWorld(true)
    const start = hips.getWorldPosition(new THREE.Vector3())
    expect(Math.hypot(start.x - rest.x, start.z - rest.z)).toBeLessThan(0.3)
  })
})

describe('polished animation presets', () => {
  it('ends the slide with the character standing up', async () => {
    const file = fs.readFileSync('public/models/Base_rigged.glb')
    const gltf = await new GLTFLoader().parseAsync(
      file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '',
    )
    const root = gltf.scene
    const clip = await retargetPreviewBVH(slide, root, 'Slide')
    const mixer = new THREE.AnimationMixer(root)
    mixer.clipAction(clip).play()
    const headAt = (t) => {
      mixer.setTime(t)
      root.updateMatrixWorld(true)
      return root.getObjectByName('Head').getWorldPosition(new THREE.Vector3()).y
    }
    const start = headAt(0)
    const low = Math.min(...[0.3, 0.4, 0.5, 0.6].map((f) => headAt(clip.duration * f)))
    const end = headAt(clip.duration - 0.00001)
    expect(low).toBeLessThan(start * 0.6) // it really goes down into the slide
    expect(end).toBeGreaterThan(start * 0.9) // and comes back up, not still on the floor
  })

  it('leans the sneak forward while keeping the feet above the floor', () => {
    const pose = sourceClip(sneak)
    for (const frame of [0, 10, 20, 30]) {
      pose.frame(frame)
      const hips = pose.position('Hips')
      const head = pose.position('Head')
      expect(hips.y).toBeLessThan(0.75)
      expect(head.y - hips.y).toBeLessThan(0.4)
      expect(head.z - hips.z).toBeGreaterThan(0.25)
      expect(pose.position('LeftToeBase').y).toBeGreaterThan(0)
      expect(pose.position('RightToeBase').y).toBeGreaterThan(0)
    }
  })

  // The last frame flows into the first like any other next frame (rather than repeating it), so the jump across
  // the loop seam just has to look like an ordinary step of the clip, not a pop.
  it('loops the sprint cleanly', () => {
    const run = sourceClip(sprint)
    for (const track of run.clip.tracks.filter((track) => track.name.endsWith('.quaternion'))) {
      const at = (i) => new THREE.Quaternion().fromArray(track.values, i * 4)
      const count = track.values.length / 4
      let largestStep = 0
      for (let i = 1; i < count; i++) largestStep = Math.max(largestStep, at(i).angleTo(at(i - 1)))
      expect(at(0).angleTo(at(count - 1)), track.name).toBeLessThanOrEqual(Math.max(largestStep * 1.5, 0.01))
    }
  })
})
