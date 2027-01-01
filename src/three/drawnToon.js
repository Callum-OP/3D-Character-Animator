import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Toon style (materialMode 'drawn')
//
// The look of a flat 2D drawing: every surface is one flat colour, one hard-edged shadow
// tone and one bright edge on the lit side. It differs from Cartoon ('toon'), which shades
// with evenly spaced brightness bands: here the shadow is a separate, slightly cool COLOUR
// and the bright edge is a flat patch of a third colour, both cut with a crisp line.
//
// It works on any model, with shadow and edge colours worked out from the base colour. A
// material can also bring its own, in userData.animareToon (glTF "extras"). The .blend
// importer fills that in from a matching Blender node group (see electron/blender.cjs):
//
//   shadow      [r,g,b]  multiplies the base colour in shadow (linear)
//   light       [r,g,b]  multiplies the base colour on the bright edge (linear)
//   lightColor  [r,g,b]  or: the bright edge is exactly this colour
//   shadowSize  number   above 0 = more of the surface is in shadow
//   lightSize   number   above 0 = a wider bright edge
//   flat        true     never shaded (eyes, drawn lines)
//
// A mesh may also carry a `_SHADE` vertex attribute: how strongly each point is held in
// painted shadow (under a fringe, under the chin).
//
// The hook replaces only the diffuse shading at the end of the toon shader, so shadows cast
// by other things, placed lights, night mode, glow, rim light, recolouring and the material
// looks all keep working on top of it.
// ---------------------------------------------------------------------------

const KEY = 'charanim-drawn-v1'

// Where the shadow and the bright edge begin, as (normal . light direction).
const SHADOW_AT = -0.3
const EDGE_AT = 0.86

// Key light brightness at which the colours come out exactly as authored (the Toon preset's).
export const DRAWN_LIGHT_INTENSITY = 2

const AUTO_SHADOW = [0.63, 0.59, 0.66]
const AUTO_LIGHT = [1.25, 1.25, 1.25]

const isRgb = (v) => Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(Number.isFinite)
const number = (v, fallback) => (Number.isFinite(v) ? THREE.MathUtils.clamp(v, -2, 2) : fallback)
const tint = (v, fallback) => (isRgb(v) ? v.slice(0, 3).map((x) => THREE.MathUtils.clamp(x, 0, 20)) : fallback)

// Lines drawn as geometry (an "Outline" material) are ink: they are never shaded or outlined again.
export function isInkMaterial(material) {
  return /^outline(\b|_|$)/i.test((material && material.name) || '')
}

// The tones a material is drawn with. Whatever a file holds, this returns usable numbers.
export function drawnToneOf(material) {
  const raw = material && material.userData && material.userData.animareToon
  const own = raw && typeof raw === 'object' ? raw : {}
  return {
    shadow: tint(own.shadow, AUTO_SHADOW),
    light: tint(own.light, AUTO_LIGHT),
    lightColor: isRgb(own.lightColor) ? tint(own.lightColor) : null,
    shadowSize: number(own.shadowSize, 0),
    lightSize: number(own.lightSize, 0),
    flat: own.flat === true || isInkMaterial(material),
  }
}

// three's exporter puts an extra '_' in front of `_shade` (as `__SHADE`), so a model exported from
// the app and loaded again needs it renamed.
export function restorePaintedShade(geometry) {
  const saved = geometry && geometry.getAttribute && geometry.getAttribute('__shade')
  if (!saved) return
  if (!geometry.getAttribute('_shade')) geometry.setAttribute('_shade', saved)
  geometry.deleteAttribute('__shade')
}

const VERTEX_PARS = `
attribute float _shade;
varying float vDrawnShade;
varying vec3 vDrawnEdgeDir;
`

// The bright edge comes from further round the back than the key light, and a little lower.
const VERTEX_MAIN = `
vDrawnShade = _shade;
vec3 drawnEdge = vec3( rimLightDir.x * 0.819 + rimLightDir.z * 0.574, rimLightDir.y * 0.75, rimLightDir.z * 0.819 - rimLightDir.x * 0.574 );
vDrawnEdgeDir = normalize( ( viewMatrix * vec4( drawnEdge, 0.0 ) ).xyz );
`

const FRAGMENT_PARS = `
varying float vDrawnShade;
varying vec3 vDrawnEdgeDir;
uniform vec3 drawnShadow;
uniform vec3 drawnLight;
uniform vec4 drawnLightColor; // rgb, and 1 when it is used instead of drawnLight
uniform vec4 drawnSizes; // shadow size, bright edge size, flat (1 = no shading), shadow lift
float drawnStep( float at, float v ) {
	float w = max( fwidth( v ) * 0.75, 0.004 ); // about one pixel wide: crisp, but not jagged
	return smoothstep( at - w, at + w, v );
}
`

// How bright the scene's own light is: 1 at the Toon preset's setting. (Also used by stylisedShading.js.)
export const SCENE_LEVEL = `
	vec3 drawnLevel = ambientLightColor / 0.6 * 0.25;
	#if NUM_DIR_LIGHTS > 0
		vec3 drawnSun = vec3( 0.0 );
		for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) drawnSun += directionalLights[ i ].color;
		drawnLevel += drawnSun * ${(0.75 / DRAWN_LIGHT_INTENSITY).toFixed(4)};
	#endif
`

const FRAGMENT_MAIN = `
{
	vec3 drawnN = normalize( normal );
	float drawnKey = dot( drawnN, normalize( vRimLightDir ) ) - drawnSizes.x - vDrawnShade;
	float drawnEdge = dot( drawnN, normalize( vDrawnEdgeDir ) ) + drawnSizes.y - vDrawnShade;
	// A shadow cast by something else is the same flat shadow tone, not a second darkening.
	float drawnCast = dsLightSum > 0.0001 ? clamp( dsLitSum / dsLightSum, 0.0, 1.0 ) : 1.0;
	drawnCast = uShadowDarkness > 0.001 ? smoothstep( 0.35, 0.65, drawnCast ) : 1.0;
	dsLitSum = dsLightSum;
	// skinGlow comes from the rim hook (materials.js), like the light direction.
	float drawnLit = min( drawnStep( ${SHADOW_AT.toFixed(2)}, drawnKey ), drawnCast );
	vec3 drawnBase = diffuseColor.rgb;
	vec3 drawnDark = drawnBase * mix( drawnShadow, vec3( 1.0 ), drawnSizes.w );
	vec3 drawnBright = mix( min( drawnBase * drawnLight, vec3( 1.0 ) ), drawnLightColor.rgb, drawnLightColor.w );
	vec3 drawnTone = mix( drawnDark, mix( drawnBase, drawnBright, drawnStep( ${EDGE_AT.toFixed(2)}, drawnEdge ) * skinGlow ), drawnLit );
	${SCENE_LEVEL}
	outgoingLight = drawnSizes.z > 0.5 ? max( drawnBase * drawnLevel, totalEmissiveRadiance ) : drawnTone * drawnLevel + totalEmissiveRadiance;
	outgoingLight += dsPlaced;
}
`

export function hasDrawnHook(material) {
  return typeof material.customProgramCacheKey === 'function' &&
    String(material.customProgramCacheKey()).includes(KEY)
}

// Turn a toon material that already has the rim-light hook into a Toon-style one. The rim hook
// provides the key light direction (followed live), so this must be chained after it.
export function installDrawnToon(material, source) {
  const tone = drawnToneOf(source)
  const uniforms = {
    drawnShadow: { value: new THREE.Vector3(...tone.shadow) },
    drawnLight: { value: new THREE.Vector3(...tone.light) },
    drawnLightColor: { value: new THREE.Vector4(...(tone.lightColor || [1, 1, 1]), tone.lightColor ? 1 : 0) },
    drawnSizes: { value: new THREE.Vector4(tone.shadowSize, tone.lightSize, tone.flat ? 1 : 0, 0) },
  }
  material.userData.drawnUniforms = uniforms
  const prevCompile = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => String(prevKey.call(material)) + '|' + KEY
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERTEX_PARS)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + VERTEX_MAIN)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAGMENT_PARS)
      .replace('#include <opaque_fragment>', FRAGMENT_MAIN + '\n#include <opaque_fragment>')
  }
  material.needsUpdate = true
  return material
}

// Soften shadows: 0 = the full shadow colour, 1 = no visible shadow. A live uniform.
export function setDrawnShadowLift(material, lift) {
  for (const m of Array.isArray(material) ? material : [material]) {
    const u = m && m.userData && m.userData.drawnUniforms
    if (u) u.drawnSizes.value.w = THREE.MathUtils.clamp(lift || 0, 0, 1)
  }
}
