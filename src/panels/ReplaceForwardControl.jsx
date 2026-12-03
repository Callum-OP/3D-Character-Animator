import { memo } from 'react'
import { useStore } from '../store.js'

// "Replace edits forward": the alternative to Carry edits forward. Instead of nudging every later key by the change
// you made, every later key takes the value you just keyed. The scope picks what gets replaced.
function ReplaceForwardControl() {
  const on = useStore((s) => s.replaceEditsForward)
  const scope = useStore((s) => s.replaceEditsScope)
  const st = useStore.getState
  return (
    <>
      <button
        className="btn secondary"
        onClick={() => st().setReplaceEditsForward(!on)}
        aria-pressed={on}
        title="Replace every later key with what you key here, instead of carrying the change. Choose what is replaced with the list."
      >
        {on ? '✓ ' : ''}Replace edits forward
      </button>
      {on && (
        <select
          className="select"
          aria-label="What replace edits forward replaces"
          value={scope}
          onChange={(e) => st().setReplaceEditsScope(e.target.value)}
        >
          <option value="both">Movement and poses</option>
          <option value="movement">Movement and rotation only</option>
          <option value="pose">Poses only</option>
        </select>
      )}
    </>
  )
}

export default memo(ReplaceForwardControl)
