// ---------------------------------------------------------------------------
// Pose serialization
//
// Rotations and optional rest-relative position offsets are keyed by bone name.
// Older pose-v1 files have only rotations and remain supported.
// ---------------------------------------------------------------------------

export const POSE_FORMAT = 'pose-v1'

// Serialize the current local rotation of each bone.
export function poseToJSON(bones, restPositions = null) {
  const out = {}
  const positionOffsets = {}
  for (const b of bones) {
    const q = b.quaternion
    out[b.name] = [q.x, q.y, q.z, q.w]
    const rest = restPositions?.get(b)
    if (rest && !b.position.equals(rest)) positionOffsets[b.name] = b.position.clone().sub(rest).toArray()
  }
  const pose = { format: POSE_FORMAT, bones: out }
  if (restPositions) pose.positionOffsets = positionOffsets
  return pose
}

// Validate the shape of a parsed pose file, throwing a legible error otherwise.
export function validatePose(json) {
  if (
    !json ||
    json.format !== POSE_FORMAT ||
    !json.bones ||
    typeof json.bones !== 'object' ||
    Array.isArray(json.bones)
  ) {
    throw new Error(`Not a valid pose file (expected format "${POSE_FORMAT}").`)
  }
  if (json.positionOffsets !== undefined && (!json.positionOffsets || typeof json.positionOffsets !== 'object' || Array.isArray(json.positionOffsets) ||
    Object.values(json.positionOffsets).some((pos) => !Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)))) {
    throw new Error('Not a valid pose file (invalid bone positions).')
  }
}

// Trigger a browser download of a pose JSON. No server round-trip.
export function downloadPose(json, baseName) {
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${baseName || 'pose'}.pose.json`
  a.click()
  URL.revokeObjectURL(url)
}

// Read + parse a pose File (from a file input).
export async function readPoseFile(file) {
  const text = await file.text()
  return JSON.parse(text)
}
