import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  SPEED_PRESETS, characterSections, curveOf, presetIdFor, withStrength, easeAt, easeCharacterSections, expandEasedKeys, isDense, retimeKeys, retimeTracks,
} from '../three/speedCurves.js'
import {
  initAnimation, setAnimationModel, addGeneratedClip, clipFromTracks, exportClipJSON, findClip, importClipJSON, scrub, selectClip,
  selectEdit, getClipSpeed,
} from '../three/animation.js'
import { keyBone, keyTransform } from '../three/carryEdits.js'
import { describeCharacterSpeed, setCharacterKeySpeed, setClipSections } from '../three/speedEdit.js'
import { switchToClip } from '../three/clipSwitch.js'
import { undoScene, redoScene } from '../three/sceneHistory.js'
import SpeedCurveEditor from '../panels/SpeedCurveEditor.jsx'

const preset = (id) => SPEED_PRESETS.find((p) => p.id === id).ease
const quatX = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a).toArray()

describe('the shapes', () => {
  it('start at 0, end at 1 and do what they say', () => {
    for (const { ease } of SPEED_PRESETS) {
      expect(easeAt(ease, 0)).toBe(0)
      expect(easeAt(ease, 1)).toBe(1)
    }
    expect(easeAt(preset('in'), 0.25)).toBeLessThan(0.15)
    expect(easeAt(preset('out'), 0.25)).toBeGreaterThan(0.4)
    expect(easeAt(preset('inout'), 0.5)).toBeCloseTo(0.5)
    expect(easeAt('hold', 0.99)).toBe(0)
    expect(easeAt('bounce', 1 / 2.75)).toBeCloseTo(1)
    expect(easeAt('bounce', 1.5 / 2.75)).toBeCloseTo(0.75)
  })
})

describe('strength', () => {
  it('makes a curve gentler or stronger and keeps its name', () => {
    const at = (strength) => easeAt(withStrength(preset('in'), strength), 0.5)
    expect(at(0.1)).toBeLessThan(0.5)
    expect(at(0.5)).toBeLessThan(at(0.1))
    expect(at(1)).toBeLessThan(at(0.5))
    expect(at(2)).toBeLessThan(at(1))
    expect(presetIdFor(withStrength(preset('in'), 2))).toBe('in')
    expect(curveOf(withStrength(preset('inout'), 2)).every((v) => v >= 0 && v <= 1)).toBe(true)
  })

  it('sets how high a bounce goes, never missing the landing', () => {
    const top = 1.5 / 2.75
    expect(easeAt(withStrength('bounce', 0.5), top)).toBeCloseTo(0.875)
    expect(easeAt(withStrength('bounce', 2), top)).toBeCloseTo(0.5)
    expect(easeAt(withStrength('bounce', 2), 1 / 2.75)).toBeCloseTo(1)
    expect(easeAt(withStrength('bounce', 0.5), 1)).toBe(1)
  })

  it('goes back to the plain shape at 100%, and leaves Hold and Steady alone', () => {
    expect(withStrength(withStrength('bounce', 0.5), 1)).toBe('bounce')
    expect(withStrength('hold', 0.5)).toBe('hold')
    expect(withStrength(null, 0.5)).toBe(null)
  })
})

describe('speed on keys', () => {
  const data = () => ({
    tracks: {
      Arm: [{ time: 0, quat: quatX(0) }, { time: 1, quat: quatX(1) }, { time: 2, quat: quatX(0) }],
      Leg: [{ time: 0, quat: quatX(0) }, { time: 2, quat: quatX(1) }],
    },
    root: [{ time: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] }, { time: 2, pos: [2, 0, 0], quat: [0, 0, 0, 1] }],
    meshes: {}, morphs: {}, cameras: { Cam: [{ time: 0 }] }, cuts: [], lights: {},
  })

  it('eases the whole body through the section, also what has no key at its ends', () => {
    const next = easeCharacterSections(data(), [{ start: 0, end: 1 }], 'hold')
    expect(next.root.map((k) => [k.time, k.pos[0], k.ease])).toEqual([[0, 0, 'hold'], [1, 1, undefined], [2, 2, undefined]])
    expect(next.tracks.Leg).toHaveLength(3)
    expect(characterSections(next).map((s) => s.ease)).toEqual(['hold', null])
    expect(next.cameras).toEqual(data().cameras)
    expect(characterSections(easeCharacterSections(next, [{ start: 0, end: 1 }], null)).map((s) => s.ease)).toEqual([null, null])
  })

  it('adds nothing when a steady section stays steady', () => {
    expect(easeCharacterSections(data(), [{ start: 1, end: 2 }], null).tracks.Leg).toHaveLength(2)
  })

  it('follows the curve once expanded, and leaves steady keys alone', () => {
    const steady = [{ time: 0, value: 0 }, { time: 1, value: 1 }]
    expect(expandEasedKeys(steady)).toBe(steady)
    const eased = expandEasedKeys([{ time: 0, value: 0, ease: preset('in') }, { time: 1, value: 1 }])
    const mid = eased.reduce((best, k) => (Math.abs(k.time - 0.5) < Math.abs(best.time - 0.5) ? k : best))
    expect(mid.value).toBeCloseTo(easeAt(preset('in'), mid.time))
  })

  it('survives keying the same moment again', () => {
    expect(keyBone([{ time: 0, quat: quatX(0), ease: 'hold' }], 0, quatX(1))[0].ease).toBe('hold')
    expect(keyTransform([{ time: 0, position: [0, 0, 0], ease: 'bounce' }], 0, { position: [1, 0, 0] })[0].ease).toBe('bounce')
  })

  it('tells a clip turned into keys from hand-made ones', () => {
    const at = (n, step) => Array.from({ length: n }, (_, i) => ({ start: i * step, end: (i + 1) * step }))
    expect(isDense(at(48, 1 / 24), 24)).toBe(true)
    expect(isDense(at(30, 0.25), 24)).toBe(false)
  })
})

describe('speed on a whole clip', () => {
  it('re-times tracks and shape keys the same way, keeping both ends', () => {
    const times = Array.from({ length: 31 }, (_, i) => i / 30)
    const track = new THREE.NumberKeyframeTrack('x.scale[x]', times, times)
    const ranges = [{ start: 0, end: 0.5, ease: preset('out') }, { start: 0.5, end: 1, ease: null }]
    const [out] = retimeTracks([track], ranges)
    const at = out.createInterpolant()
    expect(at.evaluate(0)[0]).toBeCloseTo(0)
    expect(at.evaluate(0.125)[0]).toBeCloseTo(0.5 * easeAt(preset('out'), 0.25), 2)
    expect(at.evaluate(0.5)[0]).toBeCloseTo(0.5)
    expect(at.evaluate(0.75)[0]).toBeCloseTo(0.75)
    expect(at.evaluate(1)[0]).toBeCloseTo(1)
    const keys = retimeKeys([{ time: 0, value: 0 }, { time: 1, value: 1 }], [{ start: 0, end: 1, ease: 'hold' }])
    expect(keys.map((k) => +k.value.toFixed(3))).toEqual([0, 0, 1])
  })
})

describe('on a character', () => {
  let root, arm
  beforeEach(() => {
    initAnimation({ requestRender() {}, setContinuousRender() {}, suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {} })
    root = new THREE.Group()
    arm = new THREE.Bone()
    arm.name = 'Arm'
    root.add(arm)
    setAnimationModel({ root, bones: [arm], meshes: [], clips: [] }, 'c1')
    useStore.setState({ activeCharacterId: 'c1', importedClipNames: [], animFps: 24, playback: 'stopped', activeClipName: null, playbackSource: 'edit' })
    useStore.getState().clearAnim()
  })
  const angle = () => 2 * Math.asin(Math.min(1, Math.abs(arm.quaternion.x)))

  it('plays, saves and reopens eased keys', () => {
    const tracks = { Arm: [{ time: 0, quat: quatX(0) }, { time: 1, quat: quatX(1) }] }
    const rootKeys = [{ time: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] }, { time: 1, pos: [10, 0, 0], quat: [0, 0, 0, 1] }]
    useStore.setState({ animDuration: 1 })
    useStore.getState().setAnimData({ tracks, root: rootKeys })
    expect(describeCharacterSpeed().kind).toBe('keys')
    setCharacterKeySpeed(describeCharacterSpeed().sections, preset('in'))
    const want = easeAt(preset('in'), 0.5)
    selectEdit(useStore.getState().animData, 1)
    scrub(0.5)
    expect(angle()).toBeCloseTo(want, 2)
    expect(root.position.x).toBeCloseTo(want * 10, 3)
    const data = useStore.getState().animData
    const name = clipFromTracks(data.tracks, 1, 'Eased', data.root)
    const again = importClipJSON(JSON.parse(JSON.stringify(exportClipJSON(name))))
    selectClip(again)
    scrub(0.5)
    expect(angle()).toBeCloseTo(want, 2)
    expect(root.position.x).toBeCloseTo(want * 10, 1)
    expect(findClip(again).editKeys.tracks.Arm[0].ease).toEqual(preset('in'))
  })

  it('shapes a copy of a clip, can be undone, and stays editable after saving', () => {
    const times = Array.from({ length: 25 }, (_, i) => i / 24)
    const name = addGeneratedClip(new THREE.AnimationClip('Walk', 1, [
      new THREE.QuaternionKeyframeTrack('Arm.quaternion', times, times.flatMap((t) => quatX(t))),
    ]))
    useStore.getState().addImportedClipName(name)
    switchToClip(name)
    const speed = describeCharacterSpeed()
    expect(speed).toMatchObject({ kind: 'clip', source: null })
    const made = setClipSections(speed.sections.map((s) => ({ ...s, ease: preset('out') })))
    expect(useStore.getState().activeClipName).toBe(made)
    scrub(0.25)
    expect(angle()).toBeCloseTo(easeAt(preset('out'), 0.25), 2)
    expect(findClip('Walk').tracks[0].times).toHaveLength(25)

    undoScene()
    scrub(0.25)
    expect(angle()).toBeCloseTo(0.25, 2)
    redoScene()
    scrub(0.25)
    expect(angle()).toBeCloseTo(easeAt(preset('out'), 0.25), 2)
    expect(setClipSections([{ start: 0, end: 1, ease: 'hold' }])).toBe(null) // no second copy
    expect(useStore.getState().importedClipNames).toHaveLength(2)

    const again = importClipJSON(JSON.parse(JSON.stringify(exportClipJSON(made))))
    expect(getClipSpeed(again)).toEqual({ source: 'Walk', sections: [{ time: 0, ease: 'hold' }] })
    useStore.getState().addImportedClipName(again)
    switchToClip(again)
    setClipSections([{ start: 0, end: 1, ease: null }])
    scrub(0.5)
    expect(angle()).toBeCloseTo(0.5, 2)
  })
})

describe('the editor', () => {
  afterEach(cleanup)
  const sections = [{ start: 0, end: 1, ease: null }, { start: 1, end: 2, ease: 'hold' }]
  function show(props) {
    const calls = []
    const result = render(<SpeedCurveEditor sections={sections} time={0.2} onChange={(...a) => calls.push(a)} onSelectTime={() => {}} onPlay={() => {}} playing={false} {...props} />)
    return { calls, ...result }
  }

  it('picks a shape for the part under the playhead', () => {
    const { calls } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Bounce' }))
    expect(calls).toEqual([[[0], 'bounce']])
  })

  it('applies a dragged dot once, when it is let go', () => {
    const { calls, container } = show()
    const graph = container.querySelector('.speed-graph')
    graph.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 150 })
    fireEvent.pointerDown(screen.getByRole('slider', { name: 'How it starts' }), { pointerId: 1 })
    fireEvent(graph, new MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 130 }))
    fireEvent(graph, new MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 136 }))
    expect(calls).toEqual([])
    fireEvent.pointerUp(graph)
    expect(calls).toHaveLength(1)
    expect(calls[0][1].slice(0, 2)).toEqual([0.5, 0])
  })

  it('changes the strength once, when the slider is let go', () => {
    const { calls } = show({ sections: [{ start: 0, end: 1, ease: 'bounce' }] })
    const slider = screen.getByRole('slider', { name: 'Strength' })
    fireEvent.change(slider, { target: { value: '80' } })
    fireEvent.change(slider, { target: { value: '50' } })
    expect(calls).toEqual([])
    fireEvent.pointerUp(slider)
    fireEvent.blur(slider)
    expect(calls).toEqual([[[0], { shape: 'bounce', strength: 0.5 }]])
  })

  it('has no dots for Hold and copies a shape to every part', () => {
    const { calls } = show({ time: 1.5 })
    expect(screen.queryByRole('slider')).toBe(null)
    fireEvent.click(screen.getByRole('button', { name: 'Use for all parts' }))
    expect(calls).toEqual([[[0, 1], 'hold']])
  })
})
