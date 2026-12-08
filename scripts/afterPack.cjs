'use strict'
// electron-builder afterPack hook: each Windows package (x64 / arm64) only ever loads the
// onnxruntime-node binaries for its own architecture (dist/binding.js requires
// bin/napi-v6/${process.platform}/${process.arch}/...), but node_modules holds both. Remove the other
// architecture's folder (~68 MB of DLLs) from the unpacked app before the installer/appx is made.

const fs = require('node:fs')
const path = require('node:path')

// builder-util's Arch enum
const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

exports.default = async function afterPack(context) {
  const arch = ARCH_NAMES[context.arch]
  if (!arch || arch === 'universal') return
  const platformDir = path.join(
    context.appOutDir, 'resources', 'app.asar.unpacked',
    'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', context.electronPlatformName,
  )
  if (!fs.existsSync(path.join(platformDir, arch))) return // never leave the app with no binary at all
  for (const entry of fs.readdirSync(platformDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== arch) {
      fs.rmSync(path.join(platformDir, entry.name), { recursive: true, force: true })
      console.log(`  • afterPack: removed onnxruntime-node ${context.electronPlatformName}/${entry.name} binaries from the ${arch} build`)
    }
  }
}
