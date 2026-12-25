// Vite plugin: serves MediaPipe's WebAssembly (webcam motion capture) from the app itself, at mocap/wasm/. It is taken
// from the installed package, so it always matches the version of the JavaScript that drives it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/@mediapipe/tasks-vision')
const FILES = {
  'vision_wasm_internal.js': ['wasm/vision_wasm_internal.js', 'text/javascript'],
  'vision_wasm_internal.wasm': ['wasm/vision_wasm_internal.wasm', 'application/wasm'],
}

export default function mocapAssets() {
  return {
    name: 'animare-mocap-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = /\/mocap\/wasm\/([\w.]+)(?:\?.*)?$/.exec(req.url || '')?.[1]
        if (!name || !FILES[name]) return next()
        res.setHeader('Content-Type', FILES[name][1])
        fs.createReadStream(path.join(DIR, FILES[name][0])).pipe(res)
      })
    },
    generateBundle() {
      for (const [name, [file]] of Object.entries(FILES)) {
        this.emitFile({ type: 'asset', fileName: `mocap/wasm/${name}`, source: fs.readFileSync(path.join(DIR, file)) })
      }
    },
  }
}
