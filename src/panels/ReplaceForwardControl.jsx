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
        onClick={() => on ? st().setRippleRootEdit(true) : st().setReplaceEditsForward(true)}
        aria-pressed={on}
        title="Replace every later key with what you key here, instead of carrying the change. Choose what is replaced with the list."
      >
        {on ? '✓ ' : ''}Replace edits forward
      </button>
      <select
        className="select"
        aria-label="What replace edits forward replaces"
        title="Choose what is replaced when Replace edits forward is enabled"
        value={scope}
        onChange={(e) => st().setReplaceEditsScope(e.target.value)}
      >
        <option value="both">Movement and poses</option>
        <option value="movement">Movement and rotation only</option>
        <option value="pose">Poses only</option>
      </select>
    </>
  )
}

export default memo(ReplaceForwardControl)
