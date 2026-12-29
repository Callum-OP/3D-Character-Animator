import * as THREE from 'three'
import { drawnToneOf, SCENE_LEVEL } from './drawnToon.js'
import { makeStrokeTile, STROKE_TILE_SIZE } from './brushStrokes.js'

// ---------------------------------------------------------------------------
// Low-Poly (materialMode 'lowpoly') and Hand-Painted ('painted') shading
//
// Both are toon materials with the rim-light hook, like the Toon style (drawnToon.js), and replace
// only the diffuse shading at the end of the shader. So cast shadows, placed lights, night mode,
// glow, rim light, recolouring and the material looks keep working on top.
//
//   lowpoly  every triangle is one flat tone, from a cool shade to a warm light. The big triangles
//            themselves come from lowPoly.js.
//   painted  the light falls in a few soft tones whose edges are broken up by brush strokes, each
//            stroke is a slightly different colour, shadows turn cool and light turns warm, and the
//            texture's own edges are dabbed. The strokes stick to the surface, so they move with
//            the character instead of swimming.
// ---------------------------------------------------------------------------

const LOWPOLY_KEY = 'charanim-lowpoly-v1'
const PAINTED_KEY = 'charanim-painted-v1'

// World size of one repeat of the stroke tile at stroke size 1. Characters are about 1.7 tall.
export const TILE_WORLD = 0.55

const CAST = `
	// A shadow cast by something else becomes the style's own shadow tone, not a second darkening.
	float styCast = uShadowDarkness > 0.001 && dsLightSum > 0.0001 ? clamp( dsLitSum / dsLightSum, 0.0, 1.0 ) : 1.0;
	dsLitSum = dsLightSum;
`
const FINISH = `
	outgoingLight = ( styFlat > 0.5 ? max( styBase * drawnLevel, totalEmissiveRadiance ) : styTone * drawnLevel + totalEmissiveRadiance ) + dsPlaced;
`

const LOWPOLY_MAIN = `
{
	${CAST}
	${SCENE_LEVEL}
	vec3 styBase = diffuseColor.rgb;
	float styKey = dot( normalize( normal ), normalize( vRimLightDir ) );
	float styLit = min( smoothstep( -0.7, 1.0, styKey ), mix( 0.5, 1.0, styCast ) );
	styLit = mix( styLit, 1.0, styLift );
	vec3 styTone = styBase * mix( vec3( 0.34, 0.36, 0.52 ), vec3( 1.26, 1.21, 1.12 ), styLit );
	${FINISH}
}
`

const PAINTED_VERTEX_PARS = `
varying vec3 vPaintPos;
varying vec3 vPaintNormal;
uniform float paintScale;
`
// The shape as modelled, before bones and shape keys move it: that is what the strokes stick to.
const PAINTED_VERTEX_MAIN = `
vPaintPos = position * paintScale;
vPaintNormal = normal;
`
const PAINTED_PARS = `
varying vec3 vPaintPos;
varying vec3 vPaintNormal;
uniform sampler2D paintStrokes;
uniform float paintStrength;
vec3 paintDab = vec3( 0.0 ); // this stroke: how light, how warm, and its bristle marks (all -0.5 .. 0.5)
vec3 paintSample() {
	vec3 w = pow( abs( normalize( vPaintNormal ) ), vec3( 6.0 ) );
	w /= w.x + w.y + w.z;
	vec3 s = texture2D( paintStrokes, vPaintPos.zy ).rgb * w.x + texture2D( paintStrokes, vPaintPos.xz ).rgb * w.y + texture2D( paintStrokes, vPaintPos.xy ).rgb * w.z;
	return s - 0.5;
}
`
// The texture is looked up a little to one side, by a different amount for each stroke. A #define, because
// the Material looks (textureLook.js) replace the map lookup itself and must be shifted the same way.
const PAINTED_MAP = `
paintDab = paintSample() * paintStrength;
#ifdef USE_MAP
	vec2 paintUv = vMapUv + paintDab.xy * 0.006;
	#define vMapUv paintUv
#endif
#include <map_fragment>
#ifdef USE_MAP
	#undef vMapUv
#endif
`
const PAINTED_MAIN = `
{
	${CAST}
	${SCENE_LEVEL}
	vec3 styBase = diffuseColor.rgb;
	float styKey = dot( normalize( normal ), normalize( vRimLightDir ) ) + paintDab.x * 0.55 + paintDab.z * 0.2;
	float styCastEdge = smoothstep( 0.25, 0.75, styCast + paintDab.x * 0.5 );
	float styMid = min( smoothstep( -0.32, 0.02, styKey ), styCastEdge );
	float styHigh = smoothstep( 0.52, 0.86, styKey ) * styCastEdge;
	styMid = mix( styMid, 1.0, styLift );
	// each stroke is its own mix of the colour: lighter or darker, warmer or cooler
	vec3 styPaint = styBase * ( 1.0 + paintDab.x * 0.13 + paintDab.z * 0.09 ) * ( 1.0 + paintDab.y * vec3( 0.08, 0.0, -0.08 ) );
	styPaint *= mix( 0.90, 1.06, smoothstep( -0.2, 0.7, styKey ) ); // the form turns gently inside the middle tone
	float styGrey = dot( styPaint, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 styShade = max( mix( vec3( styGrey ), styPaint, 1.2 ), vec3( 0.0 ) ) * vec3( 0.52, 0.48, 0.68 );
	vec3 styLight = styPaint * vec3( 1.20, 1.13, 1.0 ) + vec3( 0.10, 0.07, 0.02 ) * styGrey; // in proportion, so black cloth stays black
	vec3 styTone = mix( styShade, mix( styPaint, styLight, styHigh ), styMid );
	${FINISH}
}
`

let strokeTexture = null
export function getStrokeTexture() {
  if (strokeTexture) return strokeTexture
  const t = new THREE.DataTexture(makeStrokeTile(), STROKE_TILE_SIZE, STROKE_TILE_SIZE, THREE.RGBAFormat)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter // far away the strokes average out instead of sparkling
  t.generateMipmaps = true
  t.anisotropy = 4
  t.needsUpdate = true
  strokeTexture = t
  return t
}

const hasKey = (m, key) => typeof m.customProgramCacheKey === 'function' && String(m.customProgramCacheKey()).includes(key)
export const hasLowPolyHook = (material) => hasKey(material, LOWPOLY_KEY)
export const hasPaintedHook = (material) => hasKey(material, PAINTED_KEY)

// Chained after the rim hook, which provides the key light's direction.
function install(material, source, key, extraUniforms, edit) {
  const uniforms = {
    styFlat: { value: drawnToneOf(source).flat ? 1 : 0 }, // drawn lines and the like are never shaded
    styLift: { value: 0 },
    ...extraUniforms,
  }
  material.userData.stylisedUniforms = uniforms
  const prevCompile = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => String(prevKey.call(material)) + '|' + key
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float styFlat;\nuniform float styLift;')
    edit(shader)
  }
  material.needsUpdate = true
  return material
}

export function installLowPoly(material, source) {
  material.flatShading = true
  material.normalMap = null // fine surface relief would break up the flat facets
  return install(material, source, LOWPOLY_KEY, {}, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', LOWPOLY_MAIN + '\n#include <opaque_fragment>')
  })
}

export function installPainted(material, source) {
  const uniforms = {
    paintStrokes: { value: getStrokeTexture() },
    paintScale: { value: 1 },
    paintStrength: { value: 1 },
  }
  return install(material, source, PAINTED_KEY, uniforms, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + PAINTED_VERTEX_PARS)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + PAINTED_VERTEX_MAIN)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + PAINTED_PARS)
      .replace('#include <map_fragment>', PAINTED_MAP)
      .replace('#include <opaque_fragment>', PAINTED_MAIN + '\n#include <opaque_fragment>')
  })
}

/**
 * Live settings, no recompile.
 * lift 0..1 softens shadows; strength 0..1 is how visible the strokes are; size is the stroke size (1 = normal);
 * scale is how much bigger the mesh is drawn than its raw vertex data.
 */
export function updateStylised(material, { lift = 0, strength = 0.6, size = 1, scale = 1 } = {}) {
  for (const m of Array.isArray(material) ? material : [material]) {
    const u = m && m.userData && m.userData.stylisedUniforms
    if (!u) continue
    u.styLift.value = THREE.MathUtils.clamp(lift || 0, 0, 1)
    if (!u.paintScale) continue
    u.paintStrength.value = THREE.MathUtils.clamp(strength, 0, 1) / 0.6
    u.paintScale.value = scale / (TILE_WORLD * Math.max(0.1, size))
  }
}
