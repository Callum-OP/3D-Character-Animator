import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Motion path: outlines of the frames before and after the current one
//
// Nothing is added to the scene and no copy of the character is kept. After the normal frame is drawn, the
// character itself is posed at each neighbouring frame, drawn as a flat silhouette into one off-screen mask, and
// only the edge of that mask is drawn over the canvas. The caller (animation.js / objects.js) poses it and puts it
// back. One mask, no depth buffer, and it is freed when the option is switched off.
// ---------------------------------------------------------------------------

export const MOTION_PATH_BEFORE = '#ff9d2e'
export const MOTION_PATH_AFTER = '#36b8ff'
const LINE_WIDTH = 1.6 // CSS pixels
const MASK_LAYER = 31

// The neighbouring moments to outline: `count` each side, `gap` frames apart, inside the animation. Farthest first,
// so the nearest ones are drawn on top. → [{ time, side: 'before' | 'after', opacity }]
export function motionPathTimes(time, { fps, count, gap, duration, visibility = 1 }) {
  const out = []
  if (!(fps > 0) || !(duration > 0)) return out
  for (let k = count; k >= 1; k--) {
    const offset = (k * gap) / fps
    const opacity = visibility * (1 - (0.7 * (k - 1)) / Math.max(1, count))
    if (time - offset >= -1e-6) out.push({ time: Math.max(0, time - offset), side: 'before', opacity })
    if (time + offset <= duration + 1e-6) out.push({ time: Math.min(duration, time + offset), side: 'after', opacity })
  }
  return out
}

let gpu = null

function ensureGpu() {
  if (gpu) return gpu
  const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false })
  const line = new THREE.ShaderMaterial({
    uniforms: {
      uMask: { value: target.texture },
      uStep: { value: new THREE.Vector2() },
      uColor: { value: new THREE.Color() },
      uOpacity: { value: 1 },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    // Just outside the silhouette: some neighbour is inside it, this pixel is not.
    fragmentShader: `
      varying vec2 vUv;
      uniform sampler2D uMask;
      uniform vec2 uStep;
      uniform vec3 uColor;
      uniform float uOpacity;
      float at( float x, float y ) { return texture2D( uMask, vUv + vec2( x, y ) * uStep ).a; }
      void main() {
        float near = max( max( at( 1.0, 0.0 ), at( -1.0, 0.0 ) ), max( at( 0.0, 1.0 ), at( 0.0, -1.0 ) ) );
        near = max( near, max( max( at( 0.7, 0.7 ), at( -0.7, 0.7 ) ), max( at( 0.7, -0.7 ), at( -0.7, -0.7 ) ) ) );
        float edge = near * ( 1.0 - at( 0.0, 0.0 ) );
        if ( edge < 0.01 ) discard;
        gl_FragColor = vec4( uColor, edge * uOpacity );
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), line)
  quad.frustumCulled = false
  const lineScene = new THREE.Scene()
  lineScene.add(quad)
  const maskScene = new THREE.Scene()
  maskScene.matrixWorldAutoUpdate = false // the caller has already updated the posed model
  gpu = { target, line, quad, lineScene, maskScene, camera: new THREE.Camera(), solid: maskMaterial(), cutouts: new WeakMap() }
  return gpu
}

function maskMaterial(params = {}) {
  return new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, fog: false, toneMapped: false, ...params,
  })
}

// See-through textures (hair cards, lashes) keep their cut-out shape instead of showing as flat cards.
function maskFor(material) {
  if (Array.isArray(material)) return material.map(maskFor)
  const cutout = material && (material.transparent || material.alphaTest > 0) && (material.map || material.alphaMap)
  if (!cutout) return gpu.solid
  let mask = gpu.cutouts.get(material)
  if (!mask) {
    mask = maskMaterial({ alphaTest: 0.4 })
    gpu.cutouts.set(material, mask)
  }
  if (mask.map !== (material.map || null) || mask.alphaMap !== (material.alphaMap || null)) {
    mask.map = material.map || null
    mask.alphaMap = material.alphaMap || null
    mask.needsUpdate = true
  }
  return mask
}

function drawSilhouette(renderer, camera, root, meshes) {
  const swapped = []
  const cameraLayers = camera.layers.mask
  try {
    for (const mesh of meshes) {
      swapped.push({ mesh, material: mesh.material, layers: mesh.layers.mask })
      mesh.material = maskFor(mesh.material)
      mesh.layers.enable(MASK_LAYER)
    }
    camera.layers.set(MASK_LAYER)
    gpu.maskScene.children = [root] // borrowed, not re-parented
    renderer.setRenderTarget(gpu.target)
    renderer.setClearColor(0x000000, 0)
    renderer.clear()
    renderer.render(gpu.maskScene, camera)
  } finally {
    gpu.maskScene.children = []
    camera.layers.mask = cameraLayers
    for (const { mesh, material, layers } of swapped) {
      mesh.material = material
      mesh.layers.mask = layers
    }
  }
}

const _size = new THREE.Vector2()
const _clear = new THREE.Color()

// `withPoses(ghosts, draw)` poses the subject for each ghost and calls draw(ghost, root, meshes), then restores it.
export function renderMotionPath(renderer, camera, ghosts, withPoses) {
  if (!ghosts.length) return
  const { target, line, lineScene, camera: flat } = ensureGpu()
  renderer.getDrawingBufferSize(_size)
  if (target.width !== _size.x || target.height !== _size.y) target.setSize(_size.x, _size.y)
  const width = LINE_WIDTH * renderer.getPixelRatio()
  line.uniforms.uStep.value.set(width / _size.x, width / _size.y)

  const previous = {
    target: renderer.getRenderTarget(),
    autoClear: renderer.autoClear,
    infoReset: renderer.info.autoReset,
    shadows: renderer.shadowMap.autoUpdate,
    alpha: renderer.getClearAlpha(),
  }
  renderer.getClearColor(_clear)
  renderer.autoClear = false
  renderer.info.autoReset = false // the stats readout keeps describing the scene
  renderer.shadowMap.autoUpdate = false
  try {
    withPoses(ghosts, (ghost, root, meshes) => {
      drawSilhouette(renderer, camera, root, meshes)
      renderer.setRenderTarget(previous.target)
      // Written straight to the canvas, so the colour stays exactly as given.
      line.uniforms.uColor.value.set(ghost.side === 'before' ? MOTION_PATH_BEFORE : MOTION_PATH_AFTER).convertLinearToSRGB()
      line.uniforms.uOpacity.value = ghost.opacity
      renderer.render(lineScene, flat)
    })
  } finally {
    renderer.setRenderTarget(previous.target)
    renderer.setClearColor(_clear, previous.alpha)
    renderer.autoClear = previous.autoClear
    renderer.info.autoReset = previous.infoReset
    renderer.shadowMap.autoUpdate = previous.shadows
  }
}

export function disposeMotionPath() {
  if (!gpu) return
  gpu.target.dispose()
  gpu.line.dispose()
  gpu.quad.geometry.dispose()
  gpu.solid.dispose()
  gpu = null
}
