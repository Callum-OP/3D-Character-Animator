// ---------------------------------------------------------------------------
// Crash recovery.
//
// While the project has unsaved changes (real edits: camera / view moves don't count, see projectDirty.js),
// a snapshot of it is kept in IndexedDB, refreshed at most every 30 s and only once editing has paused. When
// the project is saved, cleared or the app closes normally the snapshot is dropped. If the app ends any other
// way (crash, power cut, killed process) the snapshot is still there next launch, and the person is asked
// whether to recover it.
//
// Kept cheap:
//  - Nothing is written while there are no unsaved changes, or when nothing changed since the last snapshot.
//  - Model / image files are stored as native Blobs (no base64), each one once: a later snapshot that still
//    uses the same file only refers to it. Files no longer used are deleted.
//  - The snapshot record is the same one Save produces, minus its files, so it is small.
//
// "Closed normally" is a flag in localStorage set on start and cleared on pagehide (which a crash never
// reaches). In the browser only the first tab of the app takes part (Web Locks), so a second tab never
// mistakes the first one's live work for a crash.
// ---------------------------------------------------------------------------

import { openDB, RECOVERY_STORE } from './localdb.js'
import { useStore } from '../store.js'
import { getProjectData } from './scene.js'
import { isProjectDirty, isProjectLoading, projectChangeStamp } from './projectDirty.js'
import { hasPendingSaves } from './projectStore.js'

const SNAPSHOT_KEY = 'snapshot'
const BLOB_PREFIX = 'blob:'
const BLOB_REF = '__recoveryBlob__'
const RUNNING_FLAG = 'animare.session.running'
const LOCK_NAME = 'animare-session'

export const TICK_MS = 5000 // how often to look for changes
export const MIN_INTERVAL_MS = 30000 // shortest gap between two snapshots

// ---------------------------------------------------------------------------
// IndexedDB helpers
// ---------------------------------------------------------------------------

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore(mode, fn) {
  const db = await openDB()
  try {
    const tx = db.transaction(RECOVERY_STORE, mode)
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error || new Error('Recovery write aborted'))
    })
    const result = await fn(tx.objectStore(RECOVERY_STORE))
    await done
    return result
  } finally {
    db.close()
  }
}

// ---------------------------------------------------------------------------
// Blob de-duplication: each Blob gets an id the first time it is stored.
// ---------------------------------------------------------------------------

const sessionPrefix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
let blobCounter = 0
let blobIds = new WeakMap() // Blob -> id (weak: a deleted model's file can still be freed)
let storedBlobIds = new Set() // ids currently in the store (strings only)

function blobId(blob) {
  let id = blobIds.get(blob)
  if (!id) {
    id = `${sessionPrefix}-${++blobCounter}`
    blobIds.set(blob, id)
  }
  return id
}

// Copy-on-write walk: only the objects/arrays on the path to a Blob are copied, so large keyframe arrays are
// shared with the live record instead of duplicated.
function stripBlobs(value, found) {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const id = blobId(value)
    found.set(id, value)
    return { [BLOB_REF]: id }
  }
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value
  if (Array.isArray(value)) {
    let out = value
    for (let i = 0; i < value.length; i++) {
      const v = value[i]
      if (!v || typeof v !== 'object') continue
      const nv = stripBlobs(v, found)
      if (nv !== v) {
        if (out === value) out = value.slice()
        out[i] = nv
      }
    }
    return out
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return value
  let out = value
  for (const k in value) {
    const v = value[k]
    if (!v || typeof v !== 'object') continue
    const nv = stripBlobs(v, found)
    if (nv !== v) {
      if (out === value) out = { ...value }
      out[k] = nv
    }
  }
  return out
}

function restoreBlobs(value, blobs) {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value
  if (value[BLOB_REF]) return blobs.get(value[BLOB_REF]) ?? null
  if (Array.isArray(value)) return value.map((v) => restoreBlobs(v, blobs))
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return value
  const out = {}
  for (const k in value) out[k] = restoreBlobs(value[k], blobs)
  return out
}

// ---------------------------------------------------------------------------
// Snapshot write / read / clear
// ---------------------------------------------------------------------------

let hasSnapshot = false

export async function writeSnapshot() {
  const project = useStore.getState().currentProject
  const found = new Map()
  const record = stripBlobs(getProjectData(), found)
  const snapshot = {
    savedAt: Date.now(),
    name: project?.name || null,
    handle: project?.handle ?? null,
    record,
  }
  const fresh = [...found].filter(([id]) => !storedBlobIds.has(id))
  const stale = [...storedBlobIds].filter((id) => !found.has(id))
  await withStore('readwrite', (store) => {
    for (const [id, blob] of fresh) store.put(blob, BLOB_PREFIX + id)
    for (const id of stale) store.delete(BLOB_PREFIX + id)
    try {
      store.put(snapshot, SNAPSHOT_KEY)
    } catch {
      // A handle that can't be stored (shouldn't happen): keep the work, lose only the "Save goes back to" link.
      store.put({ ...snapshot, handle: null }, SNAPSHOT_KEY)
    }
  })
  for (const [id] of fresh) storedBlobIds.add(id)
  for (const id of stale) storedBlobIds.delete(id)
  hasSnapshot = true
}

export async function clearSnapshot() {
  await withStore('readwrite', (store) => store.clear())
  storedBlobIds = new Set()
  hasSnapshot = false
}

// { savedAt, name, handle } of the snapshot left behind, or null.
export async function peekSnapshot() {
  const snap = await withStore('readonly', (store) => request(store.get(SNAPSHOT_KEY)))
  if (!snap || !snap.record) return null
  return { savedAt: snap.savedAt, name: snap.name, handle: snap.handle }
}

// The full project record (files restored) plus name/handle, ready for applyProjectData.
export async function readSnapshot() {
  const [snap, keys, values] = await withStore('readonly', (store) =>
    Promise.all([request(store.get(SNAPSHOT_KEY)), request(store.getAllKeys()), request(store.getAll())])
  )
  if (!snap || !snap.record) return null
  const blobs = new Map()
  keys.forEach((key, i) => {
    if (typeof key !== 'string' || !key.startsWith(BLOB_PREFIX) || !values[i]) return
    const id = key.slice(BLOB_PREFIX.length)
    blobs.set(id, values[i])
    // Already stored: later snapshots refer to these files instead of copying them again.
    blobIds.set(values[i], id)
    storedBlobIds.add(id)
  })
  hasSnapshot = true
  return { name: snap.name, handle: snap.handle, savedAt: snap.savedAt, record: restoreBlobs(snap.record, blobs) }
}

// ---------------------------------------------------------------------------
// The session: detecting an unclean exit and keeping the snapshot current
// ---------------------------------------------------------------------------

function readFlag() {
  try {
    return localStorage.getItem(RUNNING_FLAG)
  } catch {
    return null
  }
}
function writeFlag(value) {
  try {
    localStorage.setItem(RUNNING_FLAG, value)
  } catch {
    /* storage blocked: recovery still snapshots, it just can't tell a crash from a normal close */
  }
}

// Only one tab/window of the app keeps a snapshot. Resolves true when this one holds the lock (or the
// browser has no Web Locks, in which case it just goes ahead).
function claimSession() {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null
  if (!locks?.request) return Promise.resolve(true)
  return new Promise((resolve) => {
    locks
      .request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        resolve(!!lock)
        if (!lock) return undefined
        return new Promise(() => {}) // held for the life of the page
      })
      .catch(() => resolve(true))
  })
}

let pointerDown = false
let lastStamp = null // stamp when the last snapshot was written
let seenStamp = null // stamp seen at the previous tick (a snapshot waits until it stops changing)
let lastWriteAt = 0
let writing = false

function busy() {
  const s = useStore.getState()
  return pointerDown || writing || isProjectLoading() || hasPendingSaves() || s.playback === 'playing' || s.previewing
}

// One check: run from a timer. Exported for tests.
export async function recoveryTick(now = Date.now()) {
  if (writing) return
  try {
    if (!isProjectDirty()) {
      seenStamp = null
      lastStamp = null
      if (hasSnapshot) {
        writing = true
        await clearSnapshot()
      }
      return
    }
    const stamp = projectChangeStamp()
    const settled = stamp === seenStamp
    seenStamp = stamp
    if (stamp === lastStamp || !settled || now - lastWriteAt < MIN_INTERVAL_MS || busy()) return
    writing = true
    await writeSnapshot()
    lastStamp = projectChangeStamp() // gathering the data can itself touch the store: don't count that
    seenStamp = lastStamp
    lastWriteAt = now
  } catch (e) {
    console.warn('[crash recovery]', e)
  } finally {
    writing = false
  }
}

let started = false
let ticking = null

function startTicking() {
  if (!ticking) ticking = setInterval(recoveryTick, TICK_MS)
}

// Called once at app start. Resolves to { savedAt, name } when the last session ended without closing
// normally and left unsaved work: the caller then asks the person and calls recoverSnapshot() or
// discardSnapshot(). Resolves null otherwise, and snapshots start being kept straight away.
export async function startCrashRecovery() {
  if (started || typeof window === 'undefined' || typeof indexedDB === 'undefined') return null
  started = true
  if (!(await claimSession())) return null // another window of the app is already looking after this

  const crashed = readFlag() === '1'
  writeFlag('1')
  window.addEventListener('pagehide', () => writeFlag('0'))
  window.addEventListener('pageshow', () => writeFlag('1')) // back from the back/forward cache
  window.addEventListener('pointerdown', () => { pointerDown = true }, true)
  window.addEventListener('pointerup', () => { pointerDown = false }, true)
  window.addEventListener('pointercancel', () => { pointerDown = false }, true)

  let found = null
  try {
    found = await peekSnapshot()
    if (found && !crashed) {
      await clearSnapshot() // left over from a normal close (e.g. "Don't save"): nothing to offer
      found = null
    }
  } catch (e) {
    console.warn('[crash recovery]', e)
    found = null
  }
  // While the question is open nothing is snapshotted, so the work being offered can't be overwritten.
  if (!found) startTicking()
  return found
}

// "Recover": the snapshot's record and where it was saved, for the caller to load. The snapshot stays until
// the recovered work is saved (or replaced by a newer snapshot), so a second crash loses nothing either.
export async function recoverSnapshot() {
  try {
    return await readSnapshot()
  } finally {
    startTicking()
  }
}

// "Discard": forget it.
export async function discardSnapshot() {
  try {
    await clearSnapshot()
  } finally {
    startTicking()
  }
}

// Test hook.
export function resetCrashRecoveryForTests() {
  blobIds = new WeakMap()
  storedBlobIds = new Set()
  hasSnapshot = false
  lastStamp = null
  seenStamp = null
  lastWriteAt = 0
  writing = false
  pointerDown = false
  started = false
  clearInterval(ticking)
  ticking = null
}
