'use strict'

function isOwnOrigin(url, devUrl = '') {
  try {
    const parsed = new URL(url)
    // Node's URL.origin is "null" for custom schemes, even when Electron treats them as standard.
    if (parsed.protocol === 'app:' && parsed.host === 'app' && !parsed.username && !parsed.password) return true
    return !!devUrl && parsed.origin !== 'null' && parsed.origin === new URL(devUrl).origin
  } catch {
    return false
  }
}

// Whether the page may have a permission it asks for. The camera (webcam motion capture) is allowed, the microphone is
// not: `mediaTypes` is what the request names, and one that names nothing is refused.
const ALLOWED = new Set(['fileSystem', 'clipboard-sanitized-write', 'clipboard-read', 'fullscreen'])
function isAllowedPermission(permission, mediaTypes = []) {
  if (permission === 'media') return mediaTypes.length > 0 && mediaTypes.every((t) => t === 'video')
  return ALLOWED.has(permission)
}

module.exports = { isOwnOrigin, isAllowedPermission }
