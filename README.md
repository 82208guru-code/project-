# FormCoach

FormCoach is a browser-based exercise form and repetition coach built with **React**, **TypeScript**, **MediaPipe Pose**, and **Gemini**. It tracks squats and bicep curls live from your webcam (or inside a camera-free Demo Mode), draws a real-time skeleton overlay with joint angle arcs, counts reps using a hysteresis state machine, plots joint angles over time, and turns strictly numeric session summaries into concise coaching tips.

> **Disclaimer — Not medical advice:** FormCoach is an educational fitness tool, not a medical device and not medical advice. It cannot diagnose injuries, clear you for exercise, or replace a certified trainer or healthcare professional. Stop exercising immediately if you experience sharp pain, dizziness, or discomfort.

## Features

- **Live Skeleton Overlay:** Runs MediaPipe Pose Landmarker in the browser and renders bones, active joint chains, and degree arcs directly over the video stream.
- **Squats & Bicep Curls:** Automatically chooses the most visible body side (left or right) and tracks primary range of motion plus secondary posture alignment.
- **Pure Angle Math & Hysteresis State Machine:** Joint angle calculations (`src/lib/angles.ts`) and repetition counting (`src/lib/repCounter.ts`) are isolated in pure, commented TypeScript modules with automated unit tests.
- **Real-Time Form Feedback:** Shows crisp visual cues (such as *Go lower*, *Keep your back straight*, *Curl higher*, *Keep your elbow tucked*, or *Extend fully at the bottom*) paired with optional Web Speech voice coaching.
- **Camera-Free Demo Mode:** Generates synthetic animated 33-point side-profile landmarks (including occasional form flaws) and runs them through the exact same angle engine, rep counter, skeleton renderer, and summary flow.
- **Session Summary & Angle Chart:** Displays rep counts, clean-form ratio, angle ranges, cue counts, per-rep breakdown, and an interactive joint-angle-over-time SVG chart with target threshold zones.
- **Numeric-Only Gemini Coaching Tips:** Sends only compact numeric summary fields to `POST /api/coaching-tips` on the Express server — **never video frames, images, or raw landmark arrays**.
- **Light & Dark Themes + Local History:** Supports a persisted light/dark toggle and saves session history locally in `localStorage`.
- **Mobile Friendly:** Responsive layout with touch-friendly controls (`>= 44px` hit targets) and a compact bottom tab bar on narrow screens.

## How Pose Estimation Works

1. **In-Browser Inference:** FormCoach loads `@mediapipe/tasks-vision` (`PoseLandmarker`, `pose_landmarker_lite` float16 model) locally using WebAssembly files served from `/mediapipe/wasm`. Inference runs on your GPU (WebGL) with automatic fallback to CPU.
2. **2D Aspect-Corrected Angles:** For each frame, the engine extracts 33 normalized body landmarks and computes the interior joint angle using the vector dot-product formula (scaled by the video aspect ratio so widescreen frames stay geometrically accurate).
   - **Squats:** Primary angle = hip → knee → ankle (`standing ≥ 155°`, `target depth ≤ 105°`). Secondary posture = hip → shoulder relative to vertical (`warn > 38°`).
   - **Bicep Curls:** Primary angle = shoulder → elbow → wrist (`extended ≥ 150°`, `target curl ≤ 55°`). Secondary posture = hip → shoulder → elbow (`warn > 28°`).
3. **Smoothing & Hysteresis:** An exponential moving average (`AngleSmoother`) dampens frame-to-frame jitter. Separate enter/exit thresholds prevent double-counting when a joint hovers near a boundary.
4. **No-Person & Visibility Gating:** Landmarks with low visibility pause rep counting cleanly instead of emitting false counts or skewing averages.

## Privacy Model

- **Zero Video Upload:** Webcam video stays strictly inside the browser `<video>` and `<canvas>` elements.
- **Strict Server Payload Validation:** `POST /api/coaching-tips` enforces a `16kb` JSON limit, rejects any media or landmark field names (`video`, `image`, `frame`, `landmarks`, etc.), and accepts only allowlisted numeric summary metrics.
- **No Cloud Database:** Workout history and preferences are saved exclusively in your browser's `localStorage`.

## Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and add your Gemini API key if you want post-session coaching tips:

```bash
cp .env.example .env
```

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
PORT="3000"
```

### 3. Run in Development

```bash
npm run dev
```

Open `http://localhost:3000` in a modern browser (Chrome, Edge, Safari, or Firefox). Note that webcam access requires `localhost` or `https://`.

### 4. Run Unit Tests

```bash
npm test
```

Tests verify angle geometry (right/straight/acute/folded angles, degenerate segments, aspect-ratio scaling), vertical torso lean, visibility gating, side selection, EMA smoothing, squat and bicep curl state machines, jitter rejection, glitch filtering, and chart downsampling.

### 5. Build for Production

```bash
npm run build
npm run start
```

During `npm run build`, the Vite config automatically copies the version-matched MediaPipe WASM files into `dist/mediapipe/wasm`.

## Known Limitations

- **2D Camera Perspective:** Monocular 2D poses compress depth. Standing directly facing the camera reduces squat knee-angle accuracy; a side or 45-degree angle works best.
- **Lighting & Framing:** Heavy backlighting, dim rooms, baggy clothing, or cropped limbs reduce MediaPipe landmark confidence and trigger visibility pauses.
- **Single-Side Occlusion:** The tracker automatically follows the clearer side of your body, so subtle left/right asymmetry on the occluded side may go unnoticed.
- **Model Download:** While video stays local and WASM files are served locally, the lightweight `.task` pose model file is fetched once in the browser from Google's MediaPipe model host on first Camera launch. Demo Mode works completely offline.
- **Scope of Coaching:** Automated tips rely solely on numeric angle summaries after the set and cannot replace visual assessment by a qualified coach or clinician.
