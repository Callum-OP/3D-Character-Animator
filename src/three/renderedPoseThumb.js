import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { analyseHands, analyticHandPose, handPoseToBoneQuats, handPosesFromBVH, migrateHandPose, restQuatLookup, rigsForSide } from './handPose.js'
import { applyClipFrame, posedBoneBounds, representativeClipTime } from './poseThumb.js'
import { entryBVHText, entryPoseText, isBVHEntry } from './poseLibraryFiles.js'
import { retargetLibraryPreview, retargetPreviewBVH } from './posePreviewRetarget.js'

const SIZE = 192
// Thumbnails are cached (IndexedDB) after their first render, so the hidden renderer and its character
// are only needed in short bursts. Free them once the queue has been idle this long; the next uncached
// thumbnail rebuilds them.
const IDLE_RELEASE_MS = 20000
let runtimePromise
let renderQueue = Promise.resolve()
let pending = 0
let idleTimer = null

function normalizeName(name) {
  return String(name || '').replace(/^(mixamorig)?[:_\-.]*/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase()
}

function findBone(root, sourceName) {
  if (!root || !sourceName) return null
  const exact = root.getObjectByName(sourceName) || root.getObjectByProperty('uuid', sourceName)
  if (exact) return exact
  const wanted = normalizeName(sourceName)
  let found = null
  root.traverse((object) => {
    if (!found && object.isBone) {
      const name = normalizeName(object.name)
      if (name === wanted || name.endsWith(wanted) || wanted.endsWith(name)) found = object
    }
  })
  return found
}

async function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = new Promise(async (resolve, reject) => {
      let renderer
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
      } catch (error) {
        reject(error)
        return
      }
      renderer.setSize(SIZE, SIZE, false)
      renderer.setPixelRatio(1)
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.setClearColor(0x000000, 0)
      const scene = new THREE.Scene()
      scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 2.4))
      const key = new THREE.DirectionalLight(0xffffff, 2.8)
      key.position.set(3, 5, 4)
      scene.add(key)
      const rim = new THREE.DirectionalLight(0xbad8ff, 1.25)
      rim.position.set(-4, 2, -3)
      scene.add(rim)
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
      try {
        const gltf = await new GLTFLoader().loadAsync('/models/Base_rigged.glb')
        const root = gltf.scene
        root.updateWorldMatrix(true, true)
        const bounds = new THREE.Box3().setFromObject(root)
        const size = bounds.getSize(new THREE.Vector3())
        const scale = 2 / Math.max(size.y, 0.001)
        root.scale.setScalar(scale)
        root.position.set(0, -bounds.min.y * scale, 0)
        root.updateWorldMatrix(true, true)
        const rest = []
        root.traverse((object) => {
          if (object.isBone) rest.push({
            object,
            position: object.position.clone(),
            quaternion: object.quaternion.clone(),
          })
        })
        scene.add(root)
        resolve({ renderer, scene, camera, root, rest })
      } catch (error) {
        renderer.dispose()
        reject(error)
      }
    })
  }
  return runtimePromise
}

function reset(runtime) {
  for (const item of runtime.rest) {
    item.object.position.copy(item.position)
    item.object.quaternion.copy(item.quaternion)
  }
  runtime.root.updateWorldMatrix(true, true)
}

async function applyEntry(runtime, entry) {
  const { root } = runtime
  if (entry.kind === 'body') {
    if (isBVHEntry(entry)) {
      // retargeted like applying it (and like the live preview), not copied bone-for-bone
      const clip = await retargetPreviewBVH(await entryPoseText(entry), root, entry.name)
      applyClipFrame(root, clip, 0, (name) => findBone(root, name))
    } else if (entry.data?.rig) {
      applyClipFrame(root, retargetLibraryPreview(entry, root), 0, (name) => findBone(root, name))
    } else {
      for (const [name, value] of Object.entries(entry.data?.bones || {})) {
        const bone = findBone(root, name)
        if (bone && value?.length >= 4) bone.quaternion.set(value[0], value[1], value[2], value[3])
      }
    }
  } else if (entry.kind === 'hand') {
    const bones = []
    root.traverse((object) => { if (object.isBone) bones.push(object) })
    const rigs = rigsForSide(analyseHands(bones, restQuatLookup(runtime.rest)), 'R')
    let poses
    if (entry.source === 'basic') {
      poses = Object.fromEntries(rigs.map((rig) => [rig.side, analyticHandPose(rig, entry)]))
    } else if (isBVHEntry(entry)) {
      const { BVHLoader } = await import('three/examples/jsm/loaders/BVHLoader.js')
      poses = handPosesFromBVH(new BVHLoader().parse(await entryPoseText(entry)))
    } else {
      poses = Object.fromEntries(Object.entries(entry.data?.poses || {}).map(([side, pose]) => [side, migrateHandPose(pose)]))
    }
    for (const rig of rigs) {
      const pose = poses?.[rig.side] || poses?.L || poses?.R
      if (!pose) continue
      for (const [name, value] of Object.entries(handPoseToBoneQuats(rig, pose))) {
        const bone = root.getObjectByName(name)
        if (bone) bone.quaternion.set(value[0], value[1], value[2], value[3])
      }
    }
  } else if (entry.kind === 'animation') {
    let clip
    let resolver = null
    if (isBVHEntry(entry)) {
      clip = await retargetPreviewBVH(await entryBVHText(entry), root, entry.name)
    } else {
      const json = entry.data?.clip
      clip = entry.data?.rig ? retargetLibraryPreview(entry, root) : THREE.AnimationClip.parse(json?.clip || json)
    }
    applyClipFrame(root, clip, representativeClipTime(clip), (name) => findBone(root, resolver?.(name) || name))
  }
  root.updateWorldMatrix(true, true)
}

export function frameRenderedPoseThumb(runtime, entry) {
  const { root, camera } = runtime
  root.updateWorldMatrix(true, true)
  if (entry.kind === 'hand') {
    const bones = []
    root.traverse((object) => { if (object.isBone) bones.push(object) })
    const rigs = analyseHands(bones, restQuatLookup(runtime.rest))
    const rig = rigs.find((item) => item.side === 'R') || rigs[0]
    const hand = rig?.hand
    const box = new THREE.Box3()
    const points = []
    if (hand) {
      hand.traverse((object) => {
        if (!object.isBone) return
        const point = object.getWorldPosition(new THREE.Vector3())
        points.push(point)
        box.expandByPoint(point)
      })
    }
    const center = box.isEmpty() ? new THREE.Vector3(0, 1.5, 0) : box.getCenter(new THREE.Vector3())
    const palmUp = rig?.frame
      ? new THREE.Vector3(0, 1, 0).applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()).multiply(rig.frame.handLocal))
      : new THREE.Vector3(0, 1, 0)
    const palmNormal = rig?.frame
      ? new THREE.Vector3(0, 0, 1).applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()).multiply(rig.frame.handLocal))
      : new THREE.Vector3(0, 0, 1)
    const palmRight = palmUp.clone().cross(palmNormal).normalize()
    let width = 0.15
    let height = 0.15
    for (const point of points) {
      const offset = point.clone().sub(center)
      width = Math.max(width, Math.abs(offset.dot(palmRight)))
      height = Math.max(height, Math.abs(offset.dot(palmUp)))
    }
    const half = Math.max(width, height) * 1.2
    camera.left = -half
    camera.right = half
    camera.top = half
    camera.bottom = -half
    camera.position.copy(center).add(palmNormal.multiplyScalar(Math.max(half * 3, 1)))
    camera.up.copy(palmUp)
    camera.lookAt(center)
  } else {
    const box = new THREE.Box3().setFromObject(root, true)
    if (box.isEmpty()) box.copy(posedBoneBounds(root, entry.kind === 'animation' ? 0.16 : 0.12))
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const half = Math.max(size.y, size.x, 0.001) * 0.575
    camera.left = -half
    camera.right = half
    camera.top = half
    camera.bottom = -half
    camera.position.set(center.x, center.y, center.z + Math.max(size.z, half) * 3)
    camera.up.set(0, 1, 0)
    camera.lookAt(center)
  }
  camera.updateProjectionMatrix()
}

async function capture(entry) {
  const runtime = await loadRuntime()
  reset(runtime)
  await applyEntry(runtime, entry)
  frameRenderedPoseThumb(runtime, entry)
  runtime.renderer.render(runtime.scene, runtime.camera)
  return new Promise((resolve, reject) => {
    runtime.renderer.domElement.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not capture thumbnail')), 'image/webp', 0.82)
  })
}

function releaseRuntime() {
  idleTimer = null
  if (pending || !runtimePromise) return
  const released = runtimePromise
  runtimePromise = undefined
  released.then((runtime) => {
    runtime.scene.traverse((object) => {
      object.geometry?.dispose()
      const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : []
      for (const material of materials) {
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose()
        material.dispose()
      }
    })
    runtime.renderer.dispose()
    runtime.renderer.forceContextLoss() // give the WebGL context back now rather than whenever it is collected
  }, () => undefined)
}

export function renderedPoseThumb(entry) {
  pending++
  clearTimeout(idleTimer)
  idleTimer = null
  const next = renderQueue.then(() => capture(entry), () => capture(entry))
  renderQueue = next.catch(() => undefined)
  next.catch(() => undefined).then(() => {
    pending--
    if (!pending) idleTimer = setTimeout(releaseRuntime, IDLE_RELEASE_MS)
  })
  return next
}
