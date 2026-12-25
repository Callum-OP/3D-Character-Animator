import { buildFrame } from './frame.js'

// ---------------------------------------------------------------------------
// The camera, and MediaPipe's face / body / hand trackers on it. Everything runs on this device: the trackers and
// their models are part of the app (public/mocap, and vite.config.js for the WebAssembly), nothing is downloaded and
// no picture leaves the page.
//
// @mediapipe/tasks-vision is held at 0.10.35 on purpose: from 1.0 it reports usage to Google, with no way to turn
// that off (see electron/WEBCAM_MOCAP.md). Do not update it without checking that.
// ---------------------------------------------------------------------------

const asset = (name) => new URL(`mocap/${name}`, document.baseURI).href

export function cameraSupported() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

export function cameraErrorMessage(err) {
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'The camera is blocked. Allow it for this app (in the browser’s address bar, or Windows Settings → Privacy & security → Camera), then try again.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found. Plug one in, then try again.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy. Close other apps that use it (video calls, the Camera app), then try again.'
    default:
      return err?.message || 'The camera could not be started.'
  }
}

export async function openCamera(deviceId) {
  if (!cameraSupported()) throw new Error('This browser does not let pages use a camera here.')
  const size = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: deviceId ? { ...size, deviceId: { exact: deviceId } } : size })
  } catch (err) {
    throw new Error(cameraErrorMessage(err))
  }
}

export async function listCameras() {
  const all = (await navigator.mediaDevices?.enumerateDevices?.()) || []
  return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }))
}

const SETUP = {
  face: { cls: 'FaceLandmarker', model: 'face_landmarker.task', extra: { numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true } },
  pose: { cls: 'PoseLandmarker', model: 'pose_landmarker_full.task', extra: { numPoses: 1 } },
  hands: { cls: 'HandLandmarker', model: 'hand_landmarker.task', extra: { numHands: 2 } },
}

// processor: 'auto' (graphics card, else processor) | 'gpu' | 'cpu'
export function createTracker({ processor = 'auto' } = {}) {
  const tasks = {}
  const making = {}
  const last = {} // latest result of each, for frames where it is skipped
  let used = null
  let closed = false
  let clock = 0
  let cost = 0
  let turn = 0

  async function make(kind) {
    const vision = await import('@mediapipe/tasks-vision')
    const files = { wasmLoaderPath: asset('wasm/vision_wasm_internal.js'), wasmBinaryPath: asset('wasm/vision_wasm_internal.wasm') }
    const { cls, model, extra } = SETUP[kind]
    // The first picture takes far longer than the rest (the graphics card builds its programs), and is where a graphics
    // card that cannot do it fails: get that over with here.
    const create = async (delegate) => {
      const made = await vision[cls].createFromOptions(files, { baseOptions: { modelAssetPath: asset(model), delegate }, runningMode: 'VIDEO', ...extra })
      const blank = document.createElement('canvas')
      blank.width = 64
      blank.height = 48
      blank.getContext('2d').fillRect(0, 0, 64, 48)
      clock = Math.max(clock + 1, Math.round(performance.now()))
      try {
        made.detectForVideo(blank, clock)
      } catch (err) {
        made.close()
        throw err
      }
      return made
    }
    let task
    let on = processor === 'cpu' ? 'cpu' : 'gpu'
    if (processor === 'cpu') task = await create('CPU')
    else {
      try {
        task = await create('GPU')
      } catch (err) {
        if (processor === 'gpu') throw err
        task = await create('CPU')
        on = 'cpu'
      }
    }
    if (closed) return task.close()
    tasks[kind] = task
    used = on
  }

  return {
    get used() { return used },
    // Milliseconds one frame takes, on average.
    get cost() { return cost },
    // Load what is needed and let go of what is not.
    async prepare(needs) {
      for (const kind of Object.keys(SETUP)) {
        if (!needs[kind] && tasks[kind]) {
          tasks[kind].close()
          delete tasks[kind]
          delete making[kind]
          delete last[kind]
        }
      }
      // One at a time: they share a loader that does not like being started twice at once.
      for (const kind of Object.keys(SETUP)) {
        if (!needs[kind] || closed) continue
        making[kind] = making[kind] || make(kind)
        try {
          await making[kind]
        } catch (err) {
          delete making[kind]
          throw new Error(`The ${kind === 'pose' ? 'body' : kind} tracker could not start: ${err?.message || err}`)
        }
      }
    },
    // Track one picture. Returns { frame, image } (image: the points as they lie in the picture, for drawing).
    track(video, needs) {
      const now = performance.now()
      clock = Math.max(clock + 1, Math.round(now)) // must always go up
      const size = { width: video.videoWidth || video.width, height: video.videoHeight || video.height }
      if (!size.width || !size.height) return null
      // On a slow machine the face and the hands take turns, so the body still gets every frame.
      const share = cost > 45 && needs.pose && needs.hands && needs.face
      turn++
      for (const kind of ['pose', 'face', 'hands']) {
        if (!needs[kind] || !tasks[kind]) delete last[kind]
        else if (!share || kind === 'pose' || (kind === 'face') === (turn % 2 === 0)) last[kind] = tasks[kind].detectForVideo(video, clock)
      }
      cost = cost ? cost * 0.9 + (performance.now() - now) * 0.1 : performance.now() - now
      const frame = buildFrame({ t: now / 1000, face: last.face, pose: last.pose, hands: last.hands, ...size })
      return { frame, image: { face: last.face?.faceLandmarks?.[0], pose: last.pose?.landmarks?.[0], hands: last.hands?.landmarks || [] } }
    },
    close() {
      closed = true
      for (const task of Object.values(tasks)) task.close()
      for (const kind of Object.keys(tasks)) delete tasks[kind]
    },
  }
}
