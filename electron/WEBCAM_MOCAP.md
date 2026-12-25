# Webcam motion capture

Tools → **Webcam motion capture**. Drives the active character's face, upper body or full body live from a camera, and
records it. Works in the desktop app and on the hosted site (browsers need https or localhost).

Tracking is Google's MediaPipe Tasks (Apache-2.0): face (52 ARKit shapes and head pose), body (33 points) and hands
(21 points each). It runs on the device. The models are in `public/mocap/`; the WebAssembly is copied from
`node_modules` by `scripts/mocap-assets.mjs`, so it always matches the installed version. Nothing is downloaded at
runtime. Together they add about 32 MB to a build.

## Do not update `@mediapipe/tasks-vision` past 0.10.35 without reading this

From **1.0** the package sends usage metrics to `odml.pa.googleapis.com` while it runs, has no switch to turn that off,
and asks app makers to get users' consent for it. The app's privacy policy says it sends nothing, so the version is
pinned exactly in `package.json`, and `src/__tests__/WebcamMocap.panel.test.jsx` fails if the installed one contains
that address.

## How it works

- `src/three/mocap/tracker.js`: camera and MediaPipe. Graphics card first, main processor if that will not start.
- `frame.js`: MediaPipe's results → one frame in the character's axes; mirroring; smoothing (One Euro filter).
- `bodySolve.js`: frame → bone rotations on this rig, by aiming each limb from joint to joint. Roll comes from the
  bend of elbows and knees, and from the palm. Keeps the lower foot at floor height.
- `faceMap.js`, `faceDriver.js`: ARKit values → the character's shape keys, Face Rigger bones or own face bones.
- `session.js`: live display, recording, saving. `take.js`: a recording → keyframes at the animation's frame rate.
- `src/panels/WebcamMocapPanel.jsx`: the window.

## Limits

- One camera: depth is estimated, so moves straight towards the camera are the least accurate. For the best body
  motion from a video file, Pose Finder's larger model is more accurate, but not live.
- Jumps and steps towards or away from the camera are not followed (the lower foot is kept on the floor). "Follow side
  steps" does sideways movement.
- The tongue is not tracked, and puffed cheeks and nose wrinkles are read weakly.
- Parts out of view keep their last pose.
- Capture pauses while the app's window is minimised or completely covered, because the system stops drawing it.

The Store package declares the `webcam` capability (`package.json` → `build.appx`). The desktop app allows the camera
and refuses the microphone (`electron/origin.cjs`).
