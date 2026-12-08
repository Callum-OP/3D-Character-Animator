import { useEffect, useState } from 'react'
import { useStore } from '../store.js'
import { applyProjectData } from '../three/scene.js'
import { discardSnapshot, recoverSnapshot, startCrashRecovery } from '../three/crashRecovery.js'
import { markProjectRecovered } from '../three/projectDirty.js'

// Shown at launch when the app did not close properly last time and there were unsaved changes
// (see three/crashRecovery.js). Recover loads them back, still unsaved; Discard forgets them.
export default function RecoveryPrompt() {
  const [found, setFound] = useState(null) // { savedAt, name }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    startCrashRecovery()
      .then((snap) => {
        if (!cancelled && snap) setFound(snap)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  async function onRecover() {
    setBusy(true)
    setError(null)
    try {
      const snap = await recoverSnapshot()
      if (!snap) throw new Error('The recovery data could not be read.')
      await applyProjectData(snap.record)
      // Save goes back to the file it came from; the work stays marked unsaved until it is.
      useStore.getState().setCurrentProject(snap.name || snap.handle ? { name: snap.name || 'Recovered', handle: snap.handle ?? null } : null)
      markProjectRecovered()
      setFound(null)
    } catch (e) {
      setError(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  async function onDiscard() {
    setBusy(true)
    await discardSnapshot().catch(() => {})
    setBusy(false)
    setFound(null)
  }

  if (!found) return null
  const when = found.savedAt ? new Date(found.savedAt).toLocaleString() : null
  return (
    <div className="help-backdrop" role="presentation">
      <div className="help-modal close-guard" role="alertdialog" aria-modal="true" aria-labelledby="recovery-title">
        <h2 id="recovery-title">Recover last session?</h2>
        <p className="help-intro">
          The app did not close properly last time and there were unsaved changes
          {found.name ? <> to “{found.name}”</> : null}
          {when ? <> (last backed up {when})</> : null}. Do you want to recover them?
        </p>
        {error && (
          <div className="save-error-details" role="alert">
            <strong>Recovery failed</strong>
            <p>{error}</p>
          </div>
        )}
        <div className="close-guard-actions">
          <button className="btn" onClick={onRecover} disabled={busy} autoFocus>
            {busy ? 'Recovering…' : 'Recover'}
          </button>
          <button className="btn secondary" onClick={onDiscard} disabled={busy}>
            Discard
          </button>
        </div>
      </div>
    </div>
  )
}
