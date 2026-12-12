import * as THREE from 'three'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'

// ---------------------------------------------------------------------------
// Shiny floor: a glossy floor that mirrors the characters and props standing on it.
//
// A planar reflection: the scene is drawn once more, upside down, into a small texture, and the
// floor shows that texture faded towards its edge. Only characters, props and lights take part in
// that extra draw — gizmos, bone dots, the grid, light/camera helpers and the floor's own decals
// are hidden for it — so the reflection never shows editing clutter.
//
// Cost, kept low on purpose:
//   • memory: the reflection is drawn at HALF the viewport's size with no multisampling: about
//     8 MB on a 1080p window. It is freed while the floor is off.
//   • time: one extra scene draw per frame, only while the floor is on and in view.
// Off by default; the Quality preset (Potato) and "Reduce expensive effects" switch it off.
// ---------------------------------------------------------------------------

const REFLECTION_SCALE = 0.5 // of the drawing size

const FloorShader = {
  name: 'ShinyFloorShader',
  uniforms: {
    color: { value: null }, // unused; Reflector sets it
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uStrength: { value: 0.5 },
    uTexel: { value: new THREE.Vector2(1 / 512, 1 / 512) },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec2 vLocal;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vLocal = position.xy; // the floor is a unit circle, so this runs 0..1 from the centre out
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uStrength;
    uniform vec2 uTexel;
    varying vec4 vUv;
    varying vec2 vLocal;
    #include <logdepthbuf_pars_fragment>
    void main() {
      #include <logdepthbuf_fragment>
      // A touch of blur: a polished floor rather than a perfect mirror (and no jagged edges
      // from the half-size reflection).
      vec2 uv = vUv.xy / vUv.w;
      vec4 c = texture2D(tDiffuse, uv) * 0.4;
      c += texture2D(tDiffuse, uv + vec2(1.5, 0.5) * uTexel) * 0.15;
      c += texture2D(tDiffuse, uv + vec2(-1.5, -0.5) * uTexel) * 0.15;
      c += texture2D(tDiffuse, uv + vec2(0.5, -1.5) * uTexel) * 0.15;
      c += texture2D(tDiffuse, uv + vec2(-0.5, 1.5) * uTexel) * 0.15;
      // Fade out towards the floor's edge so it never ends in a hard line.
      float fade = 1.0 - smoothstep(0.25, 1.0, length(vLocal));
      gl_FragColor = vec4(c.rgb, c.a * uStrength * fade);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}

const f = {
  mesh: null,
  enabled: false,
  allowed: true, // the Quality preset / performance settings permit it
  strength: 0.5,
  keep: null, // (object) => true for scene children that should appear in the reflection
  hidden: [],
  size: new THREE.Vector2(),
}

// `keep(child)` decides which of the scene's direct children are drawn into the reflection.
export function initShinyFloor(scene, keep) {
  if (f.mesh) return f.mesh
  f.keep = keep
  const mesh = new Reflector(new THREE.CircleGeometry(1, 64), {
    textureWidth: 1,
    textureHeight: 1,
    clipBias: 0.003,
    multisample: 0,
    shader: FloorShader,
  })
  mesh.name = '(shiny floor)'
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = 0.001 // a hair above the ground plane, so it draws over it
  mesh.renderOrder = -1.5 // after the ground, before the shadows that sit on top of it
  mesh.visible = false
  mesh.material.transparent = true
  mesh.material.depthWrite = false
  mesh.material.uniforms.uStrength.value = f.strength
  mesh.material.userData.outlineParameters = { visible: false } // never outlined (and never drawn twice)
  // Reflector's own setup is drawn with a 1x1 texture; the real size follows the drawing size
  // just before each reflection draw.
  mesh.getRenderTarget().texture.generateMipmaps = false
  mesh.getRenderTarget().dispose() // nothing allocated until the floor is first shown

  const drawReflection = mesh.onBeforeRender
  mesh.onBeforeRender = function onBeforeRender(renderer, sceneArg, camera, ...rest) {
    renderer.getDrawingBufferSize(f.size)
    const w = Math.max(1, Math.round(f.size.x * REFLECTION_SCALE))
    const h = Math.max(1, Math.round(f.size.y * REFLECTION_SCALE))
    const target = mesh.getRenderTarget()
    if (target.width !== w || target.height !== h) target.setSize(w, h)
    mesh.material.uniforms.uTexel.value.set(1 / w, 1 / h)

    // Hide everything that is not a character, prop or light for the reflection draw only.
    const hidden = f.hidden
    hidden.length = 0
    for (const child of sceneArg.children) {
      if (child === mesh || !child.visible || child.isLight) continue
      if (f.keep && f.keep(child)) continue
      child.visible = false
      hidden.push(child)
    }
    try {
      drawReflection.call(this, renderer, sceneArg, camera, ...rest)
    } finally {
      for (const child of hidden) child.visible = true
      hidden.length = 0
    }
  }

  scene.add(mesh)
  f.mesh = mesh
  return mesh
}

function sync() {
  if (!f.mesh) return
  const on = f.enabled && f.allowed
  if (!on && f.mesh.visible) f.mesh.getRenderTarget().dispose() // give the memory back
  f.mesh.visible = on
}

export function setShinyFloor(enabled, strength) {
  f.enabled = !!enabled
  if (strength != null) f.strength = THREE.MathUtils.clamp(Number(strength) || 0, 0, 1)
  if (f.mesh) f.mesh.material.uniforms.uStrength.value = f.strength
  sync()
}

// The Quality preset / "Reduce expensive effects" can forbid it without changing the setting.
export function setShinyFloorAllowed(allowed) {
  f.allowed = !!allowed
  sync()
}

// Follow the ground plane (same centre and size).
export function placeShinyFloor(x, y, z, radius) {
  if (!f.mesh) return
  f.mesh.position.set(x, y + 0.001, z)
  f.mesh.scale.set(radius, radius, 1)
}

export function isShinyFloorOn() {
  return !!(f.mesh && f.mesh.visible)
}

export function disposeShinyFloor() {
  if (!f.mesh) return
  f.mesh.parent?.remove(f.mesh)
  f.mesh.geometry.dispose()
  f.mesh.dispose()
  f.mesh = null
  f.keep = null
}
