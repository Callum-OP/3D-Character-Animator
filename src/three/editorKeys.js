// What counts as "the editor's keys" when deciding whether there is anything to save, keep or replace: joints,
// position and shape keys (a face animation or lip sync can be made of shape keys alone). Pure.

export function hasMorphTracks(morphs) {
  return Object.values(morphs || {}).some((byName) => Object.values(byName || {}).some((keys) => keys?.length))
}

export function hasEditorKeys(data) {
  return Object.values(data?.tracks || {}).some((keys) => keys?.length) || (data?.root || []).length > 0 || hasMorphTracks(data?.morphs)
}

// Every key time in the data (joints, position, shape keys).
export function editorKeyTimes(data) {
  const lists = [...Object.values(data?.tracks || {}), data?.root || []]
  for (const byName of Object.values(data?.morphs || {})) lists.push(...Object.values(byName || {}))
  return lists.flatMap((keys) => (keys || []).map((k) => k.time))
}

// Equal for equal keys. Shape keys are put in a fixed order (a clip stores them by mesh name, the editor by number),
// and left out altogether when there are none.
export function editorKeysFingerprint(data) {
  const parts = [data?.tracks || {}, data?.root || []]
  if (hasMorphTracks(data?.morphs)) {
    const sorted = []
    for (const mesh of Object.keys(data.morphs).sort()) {
      for (const name of Object.keys(data.morphs[mesh] || {}).sort()) {
        if (data.morphs[mesh][name]?.length) sorted.push([mesh, name, data.morphs[mesh][name]])
      }
    }
    parts.push(sorted)
  }
  return JSON.stringify(parts)
}
