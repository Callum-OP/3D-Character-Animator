import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const projectData = vi.fn()
vi.mock('../three/scene.js', () => ({ getProjectData: () => projectData() }))

import { useStore } from '../store.js'
import { markProjectClean } from '../three/projectDirty.js'
import { DB_NAME, openDB, RECOVERY_STORE } from '../three/localdb.js'
import {
  MIN_INTERVAL_MS,
  clearSnapshot,
  peekSnapshot,
  readSnapshot,
  recoveryTick,
  resetCrashRecoveryForTests,
  startCrashRecovery,
} from '../three/crashRecovery.js'

function deleteDatabase(name) {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = req.onerror = req.onblocked = () => resolve()
  })
}

async function storedKeys() {
  const db = await openDB()
  const keys = await new Promise((resolve) => {
    const req = db.transaction(RECOVERY_STORE).objectStore(RECOVERY_STORE).getAllKeys()
    req.onsuccess = () => resolve(req.result)
  })
  db.close()
  return keys
}

const model = new File(['model bytes'], 'hero.glb', { type: 'model/gltf-binary' })
let lights = 0
const makeEdit = () => useStore.setState({ sceneLights: [{ id: ++lights, name: 'Light' }] })

// A snapshot is written once a change has sat still for one tick.
async function settleAndTick(t) {
  await recoveryTick(t)
  await recoveryTick(t + 1)
}

beforeEach(() => {
  resetCrashRecoveryForTests()
  markProjectClean()
  localStorage.clear()
  projectData.mockReset()
  projectData.mockImplementation(() => ({
    format: 'project-v2',
    characters: [{ id: 'c1', fileName: 'hero.glb', blob: model, animData: { frames: [1, 2, 3] } }],
    objects: [],
  }))
  useStore.setState({ currentProject: { name: 'Chase.3dcp', handle: 'C:/p/Chase.3dcp' }, playback: 'stopped' })
})

afterEach(async () => {
  vi.useRealTimers()
  await deleteDatabase(DB_NAME)
})

describe('crash recovery snapshots', () => {
  it('writes nothing while there are no unsaved changes', async () => {
    await settleAndTick(MIN_INTERVAL_MS * 2)
    expect(projectData).not.toHaveBeenCalled()
    expect(await peekSnapshot()).toBeNull()
  })

  it('snapshots unsaved work and restores it with its files', async () => {
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 2)
    expect(await peekSnapshot()).toMatchObject({ name: 'Chase.3dcp', handle: 'C:/p/Chase.3dcp' })

    const snap = await readSnapshot()
    const restored = snap.record.characters[0]
    expect(restored.animData).toEqual({ frames: [1, 2, 3] })
    // The file comes back from its own entry (fake-indexeddb can't clone Blob contents; browsers can).
    expect(restored.blob).toBeTruthy()
    expect(restored.blob).not.toHaveProperty('__recoveryBlob__')
    expect((await storedKeys()).filter((k) => k.startsWith('blob:'))).toHaveLength(1)
  })

  it('stores each file once and does not rewrite when nothing changed', async () => {
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 2)
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 4)
    expect(projectData).toHaveBeenCalledTimes(2)
    expect((await storedKeys()).filter((k) => k.startsWith('blob:'))).toHaveLength(1)

    await settleAndTick(MIN_INTERVAL_MS * 6) // no new edit
    expect(projectData).toHaveBeenCalledTimes(2)
  })

  it('waits for editing to pause and for the minimum interval', async () => {
    makeEdit()
    await recoveryTick(MIN_INTERVAL_MS * 2) // first sight of the change
    expect(projectData).not.toHaveBeenCalled()
    await recoveryTick(MIN_INTERVAL_MS * 2 + 1)
    expect(projectData).toHaveBeenCalledTimes(1)
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 2 + 10) // too soon after the last one
    expect(projectData).toHaveBeenCalledTimes(1)
  })

  it('drops the snapshot once the work is saved', async () => {
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 2)
    markProjectClean()
    await recoveryTick(MIN_INTERVAL_MS * 3)
    expect(await storedKeys()).toEqual([])
  })

  it('skips while playing back', async () => {
    makeEdit()
    useStore.setState({ playback: 'playing' })
    await settleAndTick(MIN_INTERVAL_MS * 2)
    expect(projectData).not.toHaveBeenCalled()
  })
})

describe('crash detection at start', () => {
  async function leaveSnapshot() {
    makeEdit()
    await settleAndTick(MIN_INTERVAL_MS * 2)
    resetCrashRecoveryForTests()
    markProjectClean()
  }

  it('offers the snapshot when the last session never closed normally', async () => {
    await leaveSnapshot()
    localStorage.setItem('animare.session.running', '1')
    expect(await startCrashRecovery()).toMatchObject({ name: 'Chase.3dcp' })
    expect(localStorage.getItem('animare.session.running')).toBe('1')
  })

  it('throws away a leftover snapshot after a normal close', async () => {
    await leaveSnapshot()
    localStorage.setItem('animare.session.running', '0')
    expect(await startCrashRecovery()).toBeNull()
    expect(await peekSnapshot()).toBeNull()
  })

  it('a normal close clears the running flag', async () => {
    await startCrashRecovery()
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem('animare.session.running')).toBe('0')
    await clearSnapshot()
  })
})
