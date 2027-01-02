import { MeshoptEncoder } from 'meshoptimizer/meshopt_encoder.module.js'
import { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.module.js'
import { buildTriangleLists } from './drawDetailBuild.js'

// Works out the triangle lists of drawDetail.js away from the app's own thread.
const ready = Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready])

self.onmessage = async ({ data }) => {
  let lists = null
  try {
    await ready
    lists = buildTriangleLists(data, MeshoptEncoder, MeshoptSimplifier)
  } catch (error) {
    console.warn('Drawing detail: could not prepare a part', error)
  }
  self.postMessage({ id: data.id, lists }, (lists || []).map((l) => l.index.buffer))
}
