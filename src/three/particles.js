import * as THREE from 'three'
import { useStore } from '../store.js'
import { projectChangeStamp } from './projectDirty.js'
import {
  MAX_PARTICLES, STRIDE, TransformHistory, evaluateParticles, isEndless, particlePreset, previewSettings,
} from './particleMath.js'

// ---------------------------------------------------------------------------
// Particle effects, the drawing.
//
// An effect is an ordinary scene object (objects.js, kind 'particles') whose root is an empty group: moving, keyframing,
// attaching to a bone, undo and saving all work on that. What is drawn (one instanced quad mesh, plus a small marker to
// click) lives directly in the scene, NOT under the root, so nothing that walks a model's meshes (exports, look styles,
// culling, copying) ever meets it. updateParticles() runs before every draw and makes the drawn set match the objects.
// ---------------------------------------------------------------------------

const VERTEX = `
  attribute vec3 iPos;
  attribute vec3 iVel;
  attribute vec3 iLook; // size, rotation, seed
  attribute vec4 iColor;
  attribute float iHeat;
  uniform float uStretch;
  uniform float uHeight; // drawing height in pixels
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vSeed;
  varying float vHeat;
  void main() {
    vHeat = iHeat;
    vUv = position.xy * 2.0;
    vColor = iColor;
    vSeed = iLook.z;
    vec4 mv = viewMatrix * vec4(iPos, 1.0);
    // Never thinner than about a pixel (it would break up into dots): fainter instead.
    float pixel = projectionMatrix[3][3] == 0.0 ? 2.0 * max(-mv.z, 0.0) / (projectionMatrix[1][1] * uHeight) : 0.0;
    float size = max(iLook.x, pixel * 1.3);
    vColor.a *= clamp(iLook.x / size, 0.0, 1.0);
    vColor.a *= smoothstep(0.03, 0.35, -mv.z); // do not fill the screen when one passes the camera
    if (uStretch > 0.0) {
      vec2 v = (viewMatrix * vec4(iVel, 0.0)).xy * uStretch;
      float len = length(v);
      vec2 along = len > 1e-5 ? v / len : vec2(0.0, 1.0);
      mv.xy += vec2(-along.y, along.x) * position.x * size + along * position.y * (size + len);
    } else {
      float c = cos(iLook.y), s = sin(iLook.y);
      mv.xy += mat2(c, s, -s, c) * position.xy * size;
    }
    gl_Position = projectionMatrix * mv;
  }
`

const FRAGMENT = `
  uniform int uShape;
  uniform float uBrightness;
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vSeed;
  varying float vHeat;
  uniform bool uFire;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    float d = length(vUv);
    float a;
    if (uShape == 0) { // puff: a soft ball with ragged, cloudy edges
      vec2 p = vUv * 1.6 + vSeed * 40.0;
      float n = noise(p) * 0.6 + noise(p * 2.3) * 0.4;
      a = smoothstep(1.0, 0.1, d + (n - 0.5) * 0.7) * smoothstep(1.0, 0.75, d) * (0.6 + 0.4 * n);
    } else if (uShape == 1) { // streak
      a = (1.0 - smoothstep(0.3, 1.0, abs(vUv.x))) * (1.0 - smoothstep(0.5, 1.0, abs(vUv.y)));
    } else { // star: a bright core with four thin rays
      float rays = max(0.0, 1.0 - d) * 0.012 / (abs(vUv.x * vUv.y) + 0.012);
      a = clamp(exp(-d * d * 26.0) + rays * 0.85 + 0.12 * max(0.0, 1.0 - d), 0.0, 1.0);
    }
    a *= vColor.a;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vColor.rgb * (uFire ? mix(1.0, uBrightness, vHeat) : uBrightness), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb *= a;
    if (uFire) gl_FragColor.a *= 1.0 - 0.35 * vHeat; // flame lets some light through, so it glows; smoke covers
  }
`

const SHAPES = { puff: 0, streak: 1, star: 2 }
const IDLE_FRAME_MS = 16 // plus the wait for the next screen refresh: about 30 frames a second

const systems = new Map() // object entry -> system
const scratch = new Float32Array(MAX_PARTICLES * STRIDE)
const order = []
const depth = new Float32Array(MAX_PARTICLES)
const from = new THREE.Color()
const to = new THREE.Color()
const _pos = new THREE.Vector3()
const _size = new THREE.Vector2()
let idleTimer = null
let changeStamp = null
let markerGeometry = null

const clock = { last: { globalTime: 0, currentTime: 0, objectAnimTime: 0 }, source: 'globalTime', time: 0, playing: false, offset: 0, span: 0 }

// Which moment to show. { live: true } = nothing is playing or scrubbed: run on the wall clock so it can be seen and tuned.
export function particleClock(s, { globalRunning = false, exact = false } = {}) {
  const shot = s.recording || s.previewing
  const playing = s.playback === 'playing' || !!s.objectAnimPlaying
  let source = clock.source
  if (globalRunning) source = 'globalTime'
  else if (s.playback === 'playing') source = 'currentTime'
  else if (s.objectAnimPlaying) source = 'objectAnimTime'
  else {
    // Paused: whichever playhead moved last is the one being looked at (moving the shared one moves the others too).
    source = ['globalTime', 'currentTime', 'objectAnimTime'].find((key) => s[key] !== clock.last[key]) || source
    if (!(s[source] > 0)) source = ['globalTime', 'currentTime', 'objectAnimTime'].find((key) => s[key] > 0) || source
  }
  for (const key of Object.keys(clock.last)) clock.last[key] = s[key]
  clock.source = source
  const time = Number(s[source]) || 0
  const live = !playing && !shot && !exact && !(time > 0)

  // Playing round and round: carry an endless effect on past the join instead of jumping back with the clip.
  if (live || shot || exact) clock.offset = 0
  else if (playing) {
    if (!clock.playing && Math.abs(time - clock.time) > 0.25) clock.offset = 0 // started afresh, not gone round
    else if (time < clock.time - 1e-4) {
      clock.span = clock.time - time + 1 / 60
      clock.offset += clock.span
    }
  } else if (Math.abs(time - clock.time) > 0.05) clock.offset = 0 // scrubbed
  clock.time = time
  clock.playing = playing
  return { live, time, offset: clock.offset, span: clock.span }
}

function makeSystem(entry, scene) {
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3))
  // Unused by the shader. The outline effect draws anything without normals a second time.
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { uFire: { value: false }, uShape: { value: 0 }, uStretch: { value: 0 }, uBrightness: { value: 1 }, uHeight: { value: 1080 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    blending: THREE.CustomBlending, // the shader multiplies by opacity itself, so see-through PNGs come out right
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  })
  material.userData.outlineParameters = { visible: false }
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'Particles'
  mesh.frustumCulled = false
  mesh.renderOrder = 2
  mesh.userData.isParticles = true
  mesh.raycast = () => {}
  mesh.onBeforeRender = (renderer) => {
    material.uniforms.uHeight.value = renderer.getRenderTarget()?.height || renderer.getDrawingBufferSize(_size).y || 1080
  }

  markerGeometry ||= new THREE.OctahedronGeometry(1)
  const marker = new THREE.Mesh(markerGeometry, new THREE.MeshBasicMaterial({
    color: 0x6fc3ff, wireframe: true, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false,
  }))
  marker.material.userData.outlineParameters = { visible: false }
  marker.name = 'Particle marker'
  marker.renderOrder = 998
  marker.visible = false
  scene.add(mesh, marker)
  return { mesh, marker, capacity: 0, live: new TransformHistory(400), timeline: new TransformHistory(), wasLive: false }
}

function disposeSystem(system) {
  system.mesh.removeFromParent()
  system.marker.removeFromParent()
  system.mesh.geometry.dispose()
  system.mesh.material.dispose()
  system.marker.material.dispose()
}

function setCapacity(system, count) {
  if (system.capacity >= count) return
  const { geometry } = system.mesh
  geometry.dispose() // frees the smaller buffers
  for (const [name, size] of [['iPos', 3], ['iVel', 3], ['iLook', 3], ['iColor', 4], ['iHeat', 1]]) {
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size)
    attribute.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute(name, attribute)
  }
  system.capacity = count
}

function isShown(root, scene) {
  let node = root
  for (; node && node !== scene; node = node.parent) if (!node.visible) return false
  return node === scene
}

function fill(system, settings, n, camera) {
  const look = particlePreset(settings.preset).look
  const { geometry, material } = system.mesh
  setCapacity(system, settings.count)
  order.length = n
  for (let i = 0; i < n; i++) order[i] = i
  if (!look.additive && camera && look.shape === 'puff') { // far ones first, so smoke layers properly
    const e = camera.matrixWorldInverse.elements
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE
      depth[i] = e[2] * scratch[o] + e[6] * scratch[o + 1] + e[10] * scratch[o + 2]
    }
    order.sort((a, b) => depth[a] - depth[b])
  }
  from.set(settings.color)
  to.set(settings.colorEnd)
  const pos = geometry.attributes.iPos
  const vel = geometry.attributes.iVel
  const shape = geometry.attributes.iLook
  const color = geometry.attributes.iColor
  const heat = geometry.attributes.iHeat
  for (let i = 0; i < n; i++) {
    const o = order[i] * STRIDE
    const f = scratch[o + 9]
    pos.setXYZ(i, scratch[o], scratch[o + 1], scratch[o + 2])
    vel.setXYZ(i, scratch[o + 3], scratch[o + 4], scratch[o + 5])
    shape.setXYZ(i, scratch[o + 6], scratch[o + 7], scratch[o + 8])
    const hot = scratch[o + 11]
    heat.setX(i, hot)
    if (look.fire) { // yellow-hot, then ember red, then smoke
      const ember = hot * (1 - 0.6 * (1 - hot))
      color.setXYZW(i, to.r + (from.r - to.r) * hot, to.g + (from.g * ember - to.g) * hot, to.b + (from.b * ember * ember - to.b) * hot, scratch[o + 10])
    } else color.setXYZW(i, from.r + (to.r - from.r) * f, from.g + (to.g - from.g) * f, from.b + (to.b - from.b) * f, scratch[o + 10])
  }
  for (const attribute of [pos, vel, shape, color, heat]) {
    attribute.clearUpdateRanges()
    attribute.addUpdateRange(0, n * attribute.itemSize)
    attribute.needsUpdate = true
  }
  geometry.instanceCount = n
  material.uniforms.uShape.value = SHAPES[look.shape]
  material.uniforms.uFire.value = !!look.fire
  material.uniforms.uStretch.value = look.stretch || 0
  material.uniforms.uBrightness.value = settings.brightness
  material.blendDst = look.additive ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor
}

// Bring what is drawn in line with the scene's particle objects at the current moment. Called before every draw.
//   entries   [{ root, particles }] from objects.js
//   onScreen  an ordinary viewport frame (not an exported one): the markers may show
//   exact     a frame of an image sequence: the timeline's own time, even at 0
//   moment    which moment it is, from particleClock
export function updateParticles(entries, { scene, camera, floorY = 0, globalRunning = false, onScreen = true, exact = false, redraw, moment = null } = {}) {
  for (const [entry, system] of systems) {
    if (entries.includes(entry)) continue
    disposeSystem(system)
    systems.delete(entry)
  }
  if (!entries.length || !scene) return
  const s = useStore.getState()
  moment ||= particleClock(s, { globalRunning, exact })
  const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0
  // After an edit the recorded path may be wrong: forget it, and it is recorded again on the next play.
  const stamp = projectChangeStamp()
  const edited = stamp !== changeStamp
  changeStamp = stamp
  const markers = onScreen && s.mode === 'object' && !s.recording && !s.previewing
  camera?.updateMatrixWorld()
  let running = false

  for (const entry of entries) {
    let system = systems.get(entry)
    if (!system) systems.set(entry, (system = makeSystem(entry, scene)))
    const shown = isShown(entry.root, scene)
    system.mesh.visible = shown
    system.marker.visible = shown && markers
    if (edited) system.timeline.clear()
    if (!shown) continue
    entry.root.updateWorldMatrix(true, false)
    const current = entry.root.matrixWorld.elements

    let settings = entry.particles
    let time
    let matrixAt
    const live = moment.live && !(settings.quiet && s.selectedObjectId !== entry.id)
    if (live) {
      running = true
      settings = previewSettings(settings)
      time = now
      if (!system.wasLive) system.live.clear()
      system.live.record(now, current)
      matrixAt = (born) => system.live.at(born) || system.live.earliest() || current
    } else {
      system.timeline.record(moment.time, current)
      const carry = isEndless(settings) ? moment.offset : 0
      time = moment.time + carry
      matrixAt = (born) => {
        let t = born - carry
        // Born before the join: where it was at the end of the last time round.
        const earlier = t < 0 && carry ? system.timeline.at(t + moment.span) : null
        return earlier || system.timeline.at(Math.max(0, t)) || current
      }
    }
    system.wasLive = live
    if (settings.follow) matrixAt = () => current
    fill(system, settings, evaluateParticles(settings, time, matrixAt, scratch, floorY), camera)

    if (system.marker.visible) {
      system.marker.position.setFromMatrixPosition(entry.root.matrixWorld)
      const distance = camera ? _pos.setFromMatrixPosition(camera.matrixWorld).distanceTo(system.marker.position) : 4
      system.marker.scale.setScalar(Math.max(distance * 0.018, 1e-4))
      system.marker.updateMatrixWorld()
    }
  }

  if (running && onScreen && redraw && !idleTimer) {
    idleTimer = setTimeout(() => {
      idleTimer = null
      redraw()
    }, IDLE_FRAME_MS)
  }
}

// The effect whose marker is under a ray, or null.
export function pickParticles(raycaster) {
  let best = null
  for (const [entry, { marker }] of systems) {
    if (!marker.visible) continue
    const reach = marker.scale.x * 1.4 // a little generous: the marker is small
    if (raycaster.ray.distanceToPoint(marker.position) > reach) continue
    const distance = raycaster.ray.origin.distanceTo(marker.position)
    if (!best || distance < best.distance) best = { entry, distance }
  }
  return best?.entry || null
}

// Does any visible effect shine brighter than white (so Glow has something to work on)?
export function particlesGlow() {
  for (const [entry, { mesh }] of systems) {
    const { look } = particlePreset(entry.particles.preset)
    if (mesh.visible && (look.additive || look.fire) && entry.particles.brightness > 1) return true
  }
  return false
}

export function disposeParticles() {
  clearTimeout(idleTimer)
  idleTimer = null
  for (const system of systems.values()) disposeSystem(system)
  systems.clear()
  markerGeometry?.dispose()
  markerGeometry = null
}
