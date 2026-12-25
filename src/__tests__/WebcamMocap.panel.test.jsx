import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'

const tracker = { prepare: vi.fn(async () => {}), track: vi.fn(() => null), close: vi.fn(), cost: 10 }
const openCamera = vi.fn()
vi.mock('../three/mocap/tracker.js', () => ({ cameraSupported: () => true, createTracker: vi.fn(() => tracker), listCameras: async () => [], openCamera: (...a) => openCamera(...a) }))
let can = { face: true, body: true, head: true, hands: true }
const session = { show: vi.fn(() => ({ ok: true })), setOptions: vi.fn(), setNeutral: vi.fn(() => true), startRecording: vi.fn(() => ({ playing: false })), stopRecording: vi.fn(), end: vi.fn(), recording: false }
const saveTakeAsClip = vi.fn(() => ({ name: 'Nod', seconds: 2 }))
vi.mock('../three/mocap/session.js', async (original) => ({ ...(await original()), describeMocap: () => can, createMocapSession: () => session, saveTakeAsClip: (...a) => saveTakeAsClip(...a), addTakeToAnimation: vi.fn() }))

import WebcamMocapPanel from '../panels/WebcamMocapPanel.jsx'
import { useStore } from '../store.js'

const button = (name) => screen.getByRole('button', { name })
const stopTrack = vi.fn()
const start = async () => {
  fireEvent.click(button('Start camera'))
  await waitFor(() => button('● Record'))
}

beforeEach(() => {
  vi.clearAllMocks()
  can = { face: true, body: true, head: true, hands: true }
  session.recording = false
  openCamera.mockResolvedValue({ getTracks: () => [{ stop: stopTrack }], getVideoTracks: () => [{ addEventListener: () => {} }] })
  HTMLMediaElement.prototype.play = vi.fn(async () => {})
  useStore.setState({ modelInfo: { name: 'Hero', clipNames: [] }, activeCharacterId: 'c1' })
})
afterEach(cleanup)

describe('webcam mocap window', () => {
  it('does not touch the camera until asked, and lets go of it on close', async () => {
    const { unmount } = render(<WebcamMocapPanel onClose={() => {}} />)
    expect(openCamera).not.toHaveBeenCalled()
    await start()
    expect(tracker.prepare).toHaveBeenCalledWith({ face: true, pose: false, hands: false })
    unmount()
    expect(stopTrack).toHaveBeenCalled()
    expect(tracker.close).toHaveBeenCalled()
    expect(session.end).toHaveBeenCalled()
  })

  it('says what went wrong with the camera', async () => {
    openCamera.mockRejectedValue(new Error('No camera was found.'))
    render(<WebcamMocapPanel onClose={() => {}} />)
    fireEvent.click(button('Start camera'))
    expect((await screen.findByRole('alert')).textContent).toBe('No camera was found.')
    expect(button('Start camera').disabled).toBe(false)
  })

  it('explains what a character is missing', () => {
    can = { face: false, body: false, head: true, hands: false }
    render(<WebcamMocapPanel onClose={() => {}} />)
    expect(screen.getByText(/only its head will move/)).toBeTruthy()
    expect(button('Start camera').disabled).toBe(false)
    fireEvent.click(button('Full body'))
    expect(screen.getByText(/Rig a character/)).toBeTruthy()
    expect(button('Start camera').disabled).toBe(true)
  })

  it('loads only the trackers the chosen part needs', async () => {
    render(<WebcamMocapPanel onClose={() => {}} />)
    await start()
    await act(async () => fireEvent.click(button('Full body')))
    expect(session.setOptions).toHaveBeenCalledWith({ part: 'full' })
    expect(tracker.prepare).toHaveBeenLastCalledWith({ face: true, pose: true, hands: true })
  })

  it('records after the countdown, then saves the take under the name given', async () => {
    render(<WebcamMocapPanel onClose={() => {}} />)
    await start()
    fireEvent.change(screen.getByLabelText(/Countdown/), { target: { value: '0' } })
    session.startRecording.mockImplementation(() => { session.recording = true; return { playing: false } })
    session.stopRecording.mockReturnValue({ seconds: 2, start: 0, part: 'face', samples: [] })
    await act(async () => fireEvent.click(button('● Record')))
    fireEvent.click(button('■ Stop recording'))
    fireEvent.change(screen.getByLabelText('Clip name'), { target: { value: 'Nod' } })
    fireEvent.click(button('Save as new clip'))
    expect(session.end).toHaveBeenCalled() // the live pose is off the character before the clip goes on
    expect(saveTakeAsClip.mock.calls[0][1]).toBe('Nod')
    expect(screen.getByText(/Saved as the clip “Nod”/)).toBeTruthy()
  })

  it('turning the camera off while recording keeps the take', async () => {
    render(<WebcamMocapPanel onClose={() => {}} />)
    await start()
    fireEvent.change(screen.getByLabelText(/Countdown/), { target: { value: '0' } })
    session.startRecording.mockImplementation(() => { session.recording = true; return { playing: false } })
    session.stopRecording.mockReturnValue({ seconds: 2, start: 0, part: 'face', samples: [] })
    await act(async () => fireEvent.click(button('● Record')))
    fireEvent.click(button('Turn camera off'))
    expect(stopTrack).toHaveBeenCalled()
    expect(button('Save as new clip')).toBeTruthy()
  })

  it('a cancelled countdown records nothing', async () => {
    render(<WebcamMocapPanel onClose={() => {}} />)
    await start()
    await act(async () => fireEvent.click(button('● Record')))
    fireEvent.click(button('■ Cancel'))
    expect(button('● Record')).toBeTruthy()
    expect(session.startRecording).not.toHaveBeenCalled()
  })
})

describe('webcam mocap privacy', () => {
  // MediaPipe 1.0 and later report usage to Google. See electron/WEBCAM_MOCAP.md before changing the version.
  it('the installed tracker has nowhere to report to', () => {
    const dir = path.resolve('node_modules/@mediapipe/tasks-vision')
    const code = fs.readFileSync(path.join(dir, 'vision_bundle.mjs'), 'utf8') + fs.readFileSync(path.join(dir, 'wasm/vision_wasm_internal.js'), 'utf8')
    // (type.googleapis.com/… are only protobuf type names, never fetched); toBe keeps a failure from printing the bundle
    expect(/https?:\/\/[\w.-]*googleapis\.com|odml\.pa|\/v1\/log|sendBeacon/.test(code)).toBe(false)
    expect(JSON.parse(fs.readFileSync('package.json', 'utf8')).devDependencies['@mediapipe/tasks-vision']).toMatch(/^\d/) // exact, no ^ or ~
  })

  it('its models are part of the app', () => {
    for (const f of ['face_landmarker', 'pose_landmarker_full', 'hand_landmarker']) expect(fs.statSync(`public/mocap/${f}.task`).size).toBeGreaterThan(1e6)
  })
})
