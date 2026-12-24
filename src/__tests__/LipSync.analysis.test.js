// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { analyseSpeech, mouthShapes, shapesAt, VISEMES } from '../three/lipSyncAnalysis.js'
import { RATE, vowel, silence, hiss, join } from './helpers/speech.js'

const SPOKEN = { a: [750, 1250], e: [530, 1850], i: [300, 2300], o: [500, 900], u: [320, 1050] }
const shapesOf = (samples, options) => mouthShapes(analyseSpeech([samples], RATE), options)
const strongest = (w) => VISEMES.reduce((best, v) => (w[v] > w[best] ? v : best))
const total = (w) => VISEMES.reduce((s, v) => s + w[v], 0)

describe('listening to speech', () => {
  it('tells the five vowels apart', () => {
    const order = Object.keys(SPOKEN)
    const shapes = shapesOf(join(...order.flatMap((v) => [vowel(SPOKEN[v], 0.4), silence(0.2)])))
    expect(order.map((_, i) => strongest(shapesAt(shapes, i * 0.6 + 0.2)))).toEqual(order)
  })

  it('still does for a smaller voice, whose resonances are all higher', () => {
    const order = Object.keys(SPOKEN)
    const shapes = shapesOf(join(...order.flatMap((v) => [vowel(SPOKEN[v].map((f) => f * 1.17), 0.4, 210), silence(0.2)])))
    expect(order.map((_, i) => strongest(shapesAt(shapes, i * 0.6 + 0.2)))).toEqual(order)
  })

  it('shuts the mouth in pauses and opens it with the voice', () => {
    const shapes = shapesOf(join(silence(0.5), vowel(SPOKEN.a, 0.5), silence(0.5)))
    expect(total(shapesAt(shapes, 0.2))).toBeLessThan(0.02)
    expect(shapesAt(shapes, 0.75).a).toBeGreaterThan(0.5)
    expect(total(shapesAt(shapes, 1.3))).toBeLessThan(0.02)
  })

  it('closes the lips for a short stop between two vowels, not for a long pause', () => {
    const stop = shapesOf(join(vowel(SPOKEN.a, 0.4), silence(0.07), vowel(SPOKEN.a, 0.4)))
    expect(shapesAt(stop, 0.435).mbp).toBeGreaterThan(0.4)
    const pause = shapesOf(join(vowel(SPOKEN.a, 0.4), silence(0.6), vowel(SPOKEN.a, 0.4)))
    expect(shapesAt(pause, 0.7).mbp).toBeLessThan(0.05)
  })

  it('gives a weak hiss the F shape', () => {
    const shapes = shapesOf(join(silence(0.3), vowel(SPOKEN.a, 0.4), hiss(0.2, 0.02), vowel(SPOKEN.a, 0.4), silence(0.3)))
    expect(strongest(shapesAt(shapes, 0.8))).toBe('fv')
  })

  it('does nothing with silence, and copes with a file of almost no length', () => {
    const reading = analyseSpeech([silence(1)], RATE)
    expect(reading.silent).toBe(true)
    expect(total(shapesAt(mouthShapes(reading), 0.5))).toBe(0)
    expect(() => shapesOf(new Float32Array(3))).not.toThrow()
  })

  it('every weight is a number from 0 to 1, and outside the recording is 0', () => {
    const shapes = shapesOf(join(vowel(SPOKEN.i, 0.3), hiss(0.2, 0.3), vowel(SPOKEN.o, 0.3)), { smoothness: 0 })
    for (const v of VISEMES) for (const x of shapes[v]) expect(x >= 0 && x <= 1.0001).toBe(true)
    expect(total(shapesAt(shapes, -1))).toBe(0)
    expect(total(shapesAt(shapes, 99))).toBe(0)
  })

  it('listens to several minutes quickly', () => {
    const one = join(vowel(SPOKEN.a, 0.3), silence(0.1), vowel(SPOKEN.i, 0.3), silence(0.1))
    const long = new Float32Array(RATE * 120)
    for (let at = 0; at + one.length < long.length; at += one.length) long.set(one, at)
    const from = performance.now()
    shapesOf(long)
    expect(performance.now() - from).toBeLessThan(20000)
  })
})
