import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Camera post-processing: Depth of Field, uniform Blur and Glow (bloom)
//
// Deliberately hand-rolled instead of three's examples/jsm/postprocessing
// (EffectComposer/BokehPass/UnrealBloomPass) so it can sit alongside the existing OutlineEffect
// wrapper with minimal plumbing and a small, predictable memory footprint: we render the normal
// (possibly outlined) frame into an offscreen target that also carries a depth texture, then draw
// one full-screen shader pass that blurs / glows it. When no effect is needed this module is
// entirely bypassed — render() returns false and the caller falls through to its normal
// renderer.render()/OutlineEffect path, so there is no cost when everything is off.
//
// The blur is a small fixed poisson-disk kernel rather than a true separable Gaussian; it's cheap
// (one pass) and visually reads as camera blur. DOF blurs only what's FARTHER than the focus
// distance — everything from the camera up to the focus point stays sharp (a foreground-in-focus
// look). The uniform Blur effect adds a flat radius on top, independent of depth.
//
// Glow (bloom): only parts brighter than white — glowing materials, glow regions, the hottest
// highlights — spill a soft halo. It is worked out at a QUARTER of the resolution (two tiny
// targets, about 1 MB on a 1080p window) and added in the same final pass. The caller only asks
// for it while something in the scene actually glows, so an ordinary scene never pays for the
// offscreen path at all.
//
// The final pass also does what the canvas would have done itself:
//   • tone mapping (three skips it when drawing into a render target, so without this the
//     Realistic look lost its filmic contrast whenever DOF was on), and the sRGB conversion;
//   • edge smoothing: the offscreen target is not multisampled (that would multiply its memory
//     several times over), so a light FXAA pass stands in for the canvas's MSAA.
//
// Memory: the full-size target is 8-bit (4 bytes/pixel) unless tone mapping or glow need values
// brighter than white, when it is half-float (8 bytes/pixel). It is freed as soon as no effect
// needs it.
// ---------------------------------------------------------------------------

const KERNEL = [
  [0, 0],
  [0.53, 0.14], [-0.53, 0.14], [0.31, -0.48], [-0.31, -0.48],
  [0.0, 0.6], [0.6, -0.2], [-0.6, -0.2], [0.2, 0.55], [-0.2, -0.55],
  [0.85, 0.2], [-0.85, -0.2],
]

// Glow is computed at 1/BLOOM_DIVISOR of the drawing size.
const BLOOM_DIVISOR = 4

const VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const FRAGMENT_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform sampler2D tBloom;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform bool uDofEnabled;
  uniform float uFocusDistance;
  uniform float uAperture; // 0..1, how quickly out-of-focus areas blur
  uniform float uMaxBlurPx;
  uniform bool uBlurEnabled;
  uniform float uBlurPx;
  uniform bool uBloomEnabled;
  uniform float uBloomStrength;
  uniform bool uFxaa;

  // Perspective depth -> linear view-space distance from the camera.
  float linearizeDepth(float z) {
    float ndc = z * 2.0 - 1.0;
    return (2.0 * uCameraNear * uCameraFar) / (uCameraFar + uCameraNear - ndc * (uCameraFar - uCameraNear));
  }

  // Edge-detection brightness of a (linear, possibly brighter-than-white) colour, squashed into
  // 0..1 so FXAA's thresholds behave the same before and after tone mapping.
  float edgeLuma(vec3 c) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    return sqrt(l / (1.0 + l));
  }

  // FXAA (the compact "console" variant): find the edge direction from the four diagonal
  // neighbours and blend along it. Alpha is blended too, so edges against a see-through
  // background are smoothed as well.
  vec4 fxaa(vec2 uv) {
    vec2 px = 1.0 / uResolution;
    vec4 cNW = texture2D(tDiffuse, uv + vec2(-1.0, -1.0) * px);
    vec4 cNE = texture2D(tDiffuse, uv + vec2(1.0, -1.0) * px);
    vec4 cSW = texture2D(tDiffuse, uv + vec2(-1.0, 1.0) * px);
    vec4 cSE = texture2D(tDiffuse, uv + vec2(1.0, 1.0) * px);
    vec4 cM = texture2D(tDiffuse, uv);
    float lNW = edgeLuma(cNW.rgb) + cNW.a * 0.5;
    float lNE = edgeLuma(cNE.rgb) + cNE.a * 0.5;
    float lSW = edgeLuma(cSW.rgb) + cSW.a * 0.5;
    float lSE = edgeLuma(cSE.rgb) + cSE.a * 0.5;
    float lM = edgeLuma(cM.rgb) + cM.a * 0.5;
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    if (lMax - lMin < max(0.0312, lMax * 0.125)) return cM; // flat area: nothing to smooth

    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
    float dirReduce = max((lNW + lNE + lSW + lSE) * (0.25 * (1.0 / 8.0)), 1.0 / 128.0);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * px;

    vec4 a = 0.5 * (
      texture2D(tDiffuse, uv + dir * (1.0 / 3.0 - 0.5)) +
      texture2D(tDiffuse, uv + dir * (2.0 / 3.0 - 0.5)));
    vec4 b = a * 0.5 + 0.25 * (
      texture2D(tDiffuse, uv + dir * -0.5) +
      texture2D(tDiffuse, uv + dir * 0.5));
    float lB = edgeLuma(b.rgb) + b.a * 0.5;
    return (lB < lMin || lB > lMax) ? a : b;
  }

  void main() {
    float dofRadiusPx = 0.0;
    if (uDofEnabled) {
      float depth = texture2D(tDepth, vUv).x;
      float dist = linearizeDepth(depth);
      // Only things FARTHER than the focus distance blur — everything from the camera up to
      // the focus point stays sharp, like a foreground-in-focus portrait shot rather than a
      // thin symmetric focal plane.
      float beyond = max(dist - uFocusDistance, 0.0);
      float coc = clamp(beyond / max(uAperture, 0.001), 0.0, 1.0);
      dofRadiusPx = coc * uMaxBlurPx;
    }
    float flatRadiusPx = uBlurEnabled ? uBlurPx : 0.0;
    float radiusPx = max(dofRadiusPx, flatRadiusPx);

    vec4 color;
    if (radiusPx < 0.6) {
      color = uFxaa ? fxaa(vUv) : texture2D(tDiffuse, vUv);
    } else {
      vec2 texel = radiusPx / uResolution;
      vec4 sum = texture2D(tDiffuse, vUv);
      float total = 1.0;
      ${KERNEL.slice(1).map((k) => `
      sum += texture2D(tDiffuse, vUv + vec2(${k[0].toFixed(4)}, ${k[1].toFixed(4)}) * texel);
      total += 1.0;`).join('')}
      color = sum / total;
    }

    if (uBloomEnabled) {
      vec3 glow = texture2D(tBloom, vUv).rgb * uBloomStrength;
      color.rgb += glow;
      // Over a see-through background the halo must still show: make it as opaque as it is bright.
      color.a = max(color.a, clamp(max(glow.r, max(glow.g, glow.b)), 0.0, 1.0));
    }

    gl_FragColor = color;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

// Glow, step 1: keep only what is brighter than white, shrinking to the small glow target.
// Four bilinear taps cover the 4x4 block of full-size pixels under each small pixel.
const BRIGHT_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uSrcTexel;
  uniform float uThreshold;
  uniform float uKnee;
  vec3 tap(vec2 o) { return texture2D(tDiffuse, vUv + o * uSrcTexel).rgb; }
  void main() {
    vec3 c = 0.25 * (tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0)));
    float br = max(c.r, max(c.g, c.b));
    // Soft knee, so the glow fades in instead of switching on at the threshold.
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
    gl_FragColor = vec4(c * contrib, 1.0);
  }
`

// Glow, step 2: a 9-tap Gaussian along one axis, done as 5 bilinear fetches.
const BLUR_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uDirection; // one texel along the blur axis, times the spread
  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb * 0.227027;
    c += texture2D(tDiffuse, vUv + uDirection * 1.384615).rgb * 0.316216;
    c += texture2D(tDiffuse, vUv - uDirection * 1.384615).rgb * 0.316216;
    c += texture2D(tDiffuse, vUv + uDirection * 3.230769).rgb * 0.070270;
    c += texture2D(tDiffuse, vUv - uDirection * 3.230769).rgb * 0.070270;
    gl_FragColor = vec4(c, 1.0);
  }
`

const state = {
  renderer: null,
  target: null, // WebGLRenderTarget with an attached depth texture
  targetType: THREE.UnsignedByteType,
  targetUsed: false, // the target's GPU memory has been allocated (it has been drawn into)
  bloomA: null,
  bloomB: null,
  bloomUsed: false,
  quadScene: null,
  quadCamera: null,
  quadMesh: null,
  material: null,
  brightMaterial: null,
  blurMaterial: null,
  dofEnabled: false,
  focusDistance: 5,
  aperture: 0.3,
  maxBlurPx: 12,
  blurEnabled: false,
  blurPx: 6,
  bloomEnabled: false,
  bloomStrength: 0.8,
  fxaa: true,
}

const _size = new THREE.Vector2()

function makeTarget(type, withDepth) {
  const options = { type, depthBuffer: true }
  if (withDepth) {
    const depthTexture = new THREE.DepthTexture()
    depthTexture.type = THREE.UnsignedIntType
    options.depthTexture = depthTexture
  }
  return new THREE.WebGLRenderTarget(1, 1, options)
}

function makeBloomTarget() {
  return new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })
}

export function initPostFX(renderer) {
  state.renderer = renderer

  state.target = makeTarget(state.targetType, true)
  state.bloomA = makeBloomTarget()
  state.bloomB = makeBloomTarget()

  state.material = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tDepth: { value: null },
      tBloom: { value: null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCameraNear: { value: 0.1 },
      uCameraFar: { value: 100 },
      uDofEnabled: { value: false },
      uFocusDistance: { value: state.focusDistance },
      uAperture: { value: state.aperture },
      uMaxBlurPx: { value: state.maxBlurPx },
      uBlurEnabled: { value: false },
      uBlurPx: { value: state.blurPx },
      uBloomEnabled: { value: false },
      uBloomStrength: { value: state.bloomStrength },
      uFxaa: { value: state.fxaa },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    depthTest: false,
    depthWrite: false,
  })

  state.brightMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uSrcTexel: { value: new THREE.Vector2(1, 1) },
      uThreshold: { value: 1.0 },
      uKnee: { value: 0.35 },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: BRIGHT_SHADER,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })

  state.blurMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uDirection: { value: new THREE.Vector2(1, 0) },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: BLUR_SHADER,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(
    [-1, -1, 0, 3, -1, 0, -1, 3, 0], 3,
  ))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(
    [0, 0, 2, 0, 0, 2], 2,
  ))
  state.quadMesh = new THREE.Mesh(geometry, state.material)
  state.quadMesh.frustumCulled = false

  state.quadScene = new THREE.Scene()
  state.quadScene.add(state.quadMesh)
  state.quadCamera = new THREE.Camera() // untransformed, unused by the shader
}

export function isPostFXActive() {
  return state.dofEnabled || state.blurEnabled
}

export function setDepthOfField(enabled, focusDistance, aperture, maxBlurPx) {
  state.dofEnabled = !!enabled
  if (focusDistance != null) state.focusDistance = focusDistance
  if (aperture != null) state.aperture = aperture
  if (maxBlurPx != null) state.maxBlurPx = maxBlurPx
  if (!state.material) return
  state.material.uniforms.uDofEnabled.value = state.dofEnabled
  state.material.uniforms.uFocusDistance.value = state.focusDistance
  state.material.uniforms.uAperture.value = state.aperture
  state.material.uniforms.uMaxBlurPx.value = state.maxBlurPx
  releaseTargetIfIdle()
}

// The effect's render target is a full-size colour + depth texture (tens of MB). It is only needed while
// an effect is on; three allocates it again by itself the next time one is switched on.
function releaseTargetIfIdle() {
  if (!state.dofEnabled && !state.blurEnabled && !state.bloomEnabled && state.target) {
    state.target.dispose()
    state.targetUsed = false
  }
  if (!state.bloomEnabled) releaseBloom()
}

function releaseBloom() {
  if (!state.bloomUsed) return
  state.bloomA?.dispose()
  state.bloomB?.dispose()
  state.bloomUsed = false
}

export function setBlurEffect(enabled, blurPx) {
  state.blurEnabled = !!enabled
  if (blurPx != null) state.blurPx = blurPx
  if (!state.material) return
  state.material.uniforms.uBlurEnabled.value = state.blurEnabled
  state.material.uniforms.uBlurPx.value = state.blurPx
  releaseTargetIfIdle()
}

// Glow (bloom). `strength` scales the halo (0..2). It only runs on frames whose caller says
// something glows (see renderPostFX), so switching it on costs nothing in an ordinary scene.
export function setBloomEffect(enabled, strength) {
  state.bloomEnabled = !!enabled
  if (strength != null) state.bloomStrength = Math.max(0, Number(strength) || 0)
  if (!state.material) return
  state.material.uniforms.uBloomStrength.value = state.bloomStrength
  releaseTargetIfIdle()
}

// Light edge smoothing in the effects pass; on when the canvas itself smooths edges.
export function setPostFXEdgeSmoothing(on) {
  state.fxaa = !!on
  if (state.material) state.material.uniforms.uFxaa.value = state.fxaa
}

// Kept for callers that size the target eagerly; renderPostFX also follows the drawing size by
// itself, which covers exports that change the canvas size without going through a resize.
export function resizePostFX(width, height, pixelRatio = 1) {
  if (!state.target) return
  const w = Math.max(1, Math.round(width * pixelRatio))
  const h = Math.max(1, Math.round(height * pixelRatio))
  state.target.setSize(w, h)
  if (state.material) state.material.uniforms.uResolution.value.set(w, h)
}

// Whether a frame needs the effects path: a camera effect is on, or glow is on and the caller
// reports that something in view glows.
export function postFXNeeded({ glow = false } = {}) {
  return state.dofEnabled || state.blurEnabled || (state.bloomEnabled && !!glow)
}

function syncTargetSize(w, h) {
  if (state.target.width !== w || state.target.height !== h) state.target.setSize(w, h)
  state.material.uniforms.uResolution.value.set(w, h)
}

// The full-size target must hold values brighter than white when tone mapping or glow will read
// them; otherwise 8 bits per channel is enough (and half the memory).
function ensureTargetType(type) {
  if (state.targetType === type) return
  state.target.dispose()
  state.target.depthTexture?.dispose()
  state.target = makeTarget(type, true)
  state.targetType = type
  state.targetUsed = false
}

function drawQuad(material, target) {
  const renderer = state.renderer
  state.quadMesh.material = material
  renderer.setRenderTarget(target)
  renderer.render(state.quadScene, state.quadCamera)
}

function renderBloom(w, h) {
  const bw = Math.max(1, Math.round(w / BLOOM_DIVISOR))
  const bh = Math.max(1, Math.round(h / BLOOM_DIVISOR))
  if (state.bloomA.width !== bw || state.bloomA.height !== bh) {
    state.bloomA.setSize(bw, bh)
    state.bloomB.setSize(bw, bh)
  }
  state.bloomUsed = true

  const bright = state.brightMaterial.uniforms
  bright.tDiffuse.value = state.target.texture
  bright.uSrcTexel.value.set(1 / w, 1 / h)
  drawQuad(state.brightMaterial, state.bloomA)

  // Two rounds of horizontal + vertical blur, the second wider: a tight core with a soft spread.
  const blur = state.blurMaterial.uniforms
  for (const spread of [1, 2.5]) {
    blur.tDiffuse.value = state.bloomA.texture
    blur.uDirection.value.set(spread / bw, 0)
    drawQuad(state.blurMaterial, state.bloomB)
    blur.tDiffuse.value = state.bloomB.texture
    blur.uDirection.value.set(0, spread / bh)
    drawQuad(state.blurMaterial, state.bloomA)
  }
}

// Renders `scene`/`camera` through the effects pipeline when an effect is needed, using
// `drawFn(target)` to do the actual (possibly outlined) scene draw into the given render target.
// Returns false — doing nothing — when no effect is needed, so the caller should fall back to its
// normal render path. `glow`: something in the scene glows (glow only runs then).
export function renderPostFX(camera, drawFn, { glow = false } = {}) {
  if (!state.renderer || !state.target) return false
  const bloomOn = state.bloomEnabled && !!glow
  if (!state.dofEnabled && !state.blurEnabled && !bloomOn) {
    // Glow is on but nothing glows right now: give the memory back until something does.
    if (state.targetUsed) {
      state.target.dispose()
      state.targetUsed = false
    }
    releaseBloom()
    return false
  }

  const renderer = state.renderer
  const hdr = bloomOn || renderer.toneMapping !== THREE.NoToneMapping
  ensureTargetType(hdr ? THREE.HalfFloatType : THREE.UnsignedByteType)

  renderer.getDrawingBufferSize(_size)
  const w = Math.max(1, Math.round(_size.x))
  const h = Math.max(1, Math.round(_size.y))
  syncTargetSize(w, h)

  const uniforms = state.material.uniforms
  uniforms.uCameraNear.value = camera.near
  uniforms.uCameraFar.value = camera.far

  const prevTarget = renderer.getRenderTarget()

  renderer.setRenderTarget(state.target)
  drawFn(state.target)
  state.targetUsed = true

  uniforms.uBloomEnabled.value = bloomOn
  if (bloomOn) {
    renderBloom(w, h)
    uniforms.tBloom.value = state.bloomA.texture
  } else {
    releaseBloom()
    uniforms.tBloom.value = null
  }

  uniforms.tDiffuse.value = state.target.texture
  uniforms.tDepth.value = state.target.depthTexture
  state.quadMesh.material = state.material
  renderer.setRenderTarget(prevTarget)
  renderer.render(state.quadScene, state.quadCamera)

  return true
}

export function disposePostFX() {
  if (state.target) {
    state.target.dispose()
    state.target.depthTexture?.dispose()
  }
  state.bloomA?.dispose()
  state.bloomB?.dispose()
  if (state.quadMesh) {
    state.quadMesh.geometry.dispose()
    state.material?.dispose()
    state.brightMaterial?.dispose()
    state.blurMaterial?.dispose()
  }
  state.renderer = null
  state.target = null
  state.targetUsed = false
  state.bloomA = null
  state.bloomB = null
  state.bloomUsed = false
  state.quadScene = null
  state.quadCamera = null
  state.quadMesh = null
  state.material = null
  state.brightMaterial = null
  state.blurMaterial = null
}
