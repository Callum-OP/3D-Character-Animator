import * as THREE from 'three'

// Shader warm-up: compile new shaders in the background instead of freezing the app.
//
// Switching the look (Realistic, Studio, Cartoon...), the film look, environment lighting, shadows on/off,
// a new light or a new model all need new shader programs. three compiles a program the first time it draws
// with it and then WAITS for the GPU driver to finish, which on Windows (Direct3D under ANGLE) takes about a
// third of a second per physically based (Studio / Realistic) shader: changing the film look on a scene with
// two characters froze the whole app for over two seconds.
//
// With the KHR_parallel_shader_compile extension the driver compiles in the background and can be asked,
// without waiting, whether a program is ready. So before an on-screen draw this hands everything that is
// about to be drawn to renderer.compile(), and if any program is still compiling it says "not yet": the
// viewport keeps showing the previous frame (the canvas preserves it) and the app stays responsive, and the
// frame is drawn, exactly as it would have been, once every program is ready.
//
// The check only runs when something that picks shaders has changed (a fingerprint of the drawn materials,
// lights, shadows, environment and output settings), so ordinary frames pay a quick walk of the scene and
// nothing more. Without the extension it always answers "draw now", which is the old behaviour.

export const MAX_WAIT_MS = 8000 // never hold the old frame longer than this, whatever the driver does

// Everything that is about to be drawn: visible meshes / lines / points / sprites (invisible subtrees are
// skipped, as three's own render does), and the lights, which decide which shader variant is needed.
function gatherDrawn(scene, outDrawn) {
  outDrawn.length = 0
  scene.traverseVisible((o) => {
    if (o.isMesh || o.isLine || o.isPoints || o.isSprite) {
      if (o.material) outDrawn.push(o)
    }
  })
  return outDrawn
}

// A number that changes whenever a different set of shader programs could be needed. Collisions only
// mean a skipped check (the old behaviour for that one frame), never a wrong picture.
export function shaderFingerprint(renderer, scene, drawn, renderTarget = null) {
  let h = 17
  const mix = (v) => {
    h = (Math.imul(h, 31) + (v | 0)) | 0
  }
  mix(renderer.toneMapping)
  mix(renderer.shadowMap?.enabled ? 1 : 0)
  mix(renderer.shadowMap?.type ?? 0)
  mix(renderTarget ? 1 : 0)
  mix(scene.environment ? scene.environment.id : -1)
  mix(scene.fog ? 1 : 0)
  let lights = 0
  let shadows = 0
  scene.traverseVisible((o) => {
    if (!o.isLight) return
    lights++
    mix(o.type.length)
    if (o.castShadow) shadows++
  })
  mix(lights)
  mix(shadows)
  for (const o of drawn) {
    mix(o.id)
    mix(o.receiveShadow ? 1 : 0)
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    for (const m of mats) {
      if (!m) continue
      mix(m.id)
      if (!versionChurns(m)) mix(m.version)
    }
  }
  return h
}

// three itself bumps the version of these on every draw (it draws them twice, back faces then front faces,
// flipping material.side and needsUpdate each time), so their version says nothing about new shaders.
function versionChurns(m) {
  return m.side === THREE.DoubleSide && ((m.transparent && !m.forceSinglePass) || m.transmission > 0)
}

export function parallelCompileSupported(renderer) {
  try {
    return !!renderer?.extensions?.has?.('KHR_parallel_shader_compile')
  } catch {
    return false
  }
}

export function createShaderWarmup() {
  const drawn = []
  let lastFingerprint = null
  let waiting = null // programs still compiling
  let waitingSince = 0
  let offscreenProbe = null // 1x1 target: compiles the variant used when the scene draws off-screen (effects)

  // A stand-in "scene" for renderer.compile(): only the drawn objects, so nothing hidden is compiled.
  // Lights, environment and fog still come from the real scene (compile's third argument).
  const subset = {
    traverse(fn) {
      for (const o of drawn) fn(o)
    },
    traverseVisible() {},
  }

  function stillCompiling() {
    if (!waiting) return false
    waiting = waiting.filter((p) => !p.isReady())
    if (waiting.length === 0) waiting = null
    return !!waiting
  }

  return {
    // true: draw now. false: some shaders are still compiling in the background, keep the last frame.
    // offscreen: the scene is about to be drawn into a render target (camera effects), whose shader
    // variant differs (no tone mapping: the effects pass applies it at the end).
    ready(renderer, scene, camera, { offscreen = false, now = performance.now() } = {}) {
      if (!renderer || !scene || !camera || !parallelCompileSupported(renderer)) return true
      if (waiting) {
        if (stillCompiling() && now - waitingSince < MAX_WAIT_MS) return false
        waiting = null
        return true
      }
      gatherDrawn(scene, drawn)
      const fp = shaderFingerprint(renderer, scene, drawn, offscreen)
      if (fp === lastFingerprint) {
        drawn.length = 0
        return true
      }
      const before = renderer.getRenderTarget()
      try {
        if (offscreen) {
          offscreenProbe ||= new THREE.WebGLRenderTarget(1, 1)
          renderer.setRenderTarget(offscreenProbe)
        }
        renderer.compile(subset, camera, scene)
        // As it stands after compiling (compile can touch material versions too).
        lastFingerprint = shaderFingerprint(renderer, scene, drawn, offscreen)
      } catch {
        lastFingerprint = fp
        return true // let the normal draw deal with (and report) whatever went wrong
      } finally {
        if (offscreen) renderer.setRenderTarget(before)
        drawn.length = 0
      }
      // Every program still compiling, not just each material's latest: a transparent double-sided material
      // gets two (back faces, then front faces), and both are drawn.
      const pending = []
      for (const program of renderer.info?.programs || []) {
        if (program && typeof program.isReady === 'function' && !program.isReady()) pending.push(program)
      }
      if (pending.length === 0) return true
      waiting = pending
      waitingSince = now
      return false
    },
    // Something may need new shaders even though the fingerprint can't see it (e.g. a context restore).
    reset() {
      lastFingerprint = null
      waiting = null
    },
    isWaiting() {
      return !!waiting
    },
    dispose() {
      offscreenProbe?.dispose()
      offscreenProbe = null
      waiting = null
      lastFingerprint = null
      drawn.length = 0
    },
  }
}
