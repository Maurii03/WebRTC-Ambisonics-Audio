# WebRTC-Ambisonics-Audio

Real-time streaming of 16-channel audio (third-order ambisonics, ACN/SN3D) over
WebRTC + the Web Audio API, rendered to binaural with Omnitone.

The project is organized into three main areas:

| Directory | What it is |
|-----------|------------|
| `client/` | Browser client code: engine, AudioWorklets, app-mcu, bundle, tests, and the home page (`index.html`) |
| `mcu/` | Go/Pion MCU server: wire protocol, Opus codec, jitter buffer, per-room audio mixer, WebSocket signaling |
| `bridges/` | Python bridges for 16-channel audio input (ASIO on Windows, PipeWire on Linux, Swift for MetaWear sensors) |

---

## Quick start — MCU (multi-user)

1. Start the Go MCU server:

   ```sh
   cd mcu && go run ./cmd/mcu
   ```

2. Open the MCU client in 2+ browsers:

   ```
   python3 -m http.server 8000   # from the repo root
   ```

   then navigate to `http://localhost:8000/client/index.html`, pick the **MCU** mode,
   set a room id, and connect.

The MCU sums every client's soundfield and returns each one its mix-minus stream.
With a single client the mix is silence; with N clients each hears everyone else.

---

## Using a Zylia ZM-1 microphone

1. **Connect** a 3rd-order Ambisonics microphone (e.g. Zylia ZM-1) to your PC.

2. **Open REAPER** and add the Zylia Ambisonics Converter plugin on the input track.
   Set the track to 16 channels and configure the plugin to output 3rd-order ACN/SN3D.

3. **Route the audio to Firefox:**

   - **macOS** — Install [BlackHole 16ch](https://existential.audio/blackhole/) and
     set it as the REAPER output device.
   - **Windows** — Run the ASIO bridge:
     ```sh
     cd bridges && pip install -r requirements.txt
     python asio_ws_bridge.py [FRAME_SIZE]
     ```
   - **Linux** — Run the PipeWire bridge:
     ```sh
     cd bridges && pip install -r requirements.txt
     PIPEWIRE_LATENCY="960/48000" pw-jack python pipewire_ws_bridge.py [FRAME_SIZE]
     ```

4. **Serve the client:**
   ```sh
   python3 -m http.server 8000   # from the repo root
   ```
   Then open `http://localhost:8000/client/index.html`.

5. **Select the audio input in the webapp:**
   - **macOS** — Click **Scan Devices**, pick the BlackHole 16ch input, and also
     select the output device (headphones).
   - **Windows / Linux** — Click **Connect WS Bridge** (the bridge sends audio
     to the browser over a local WebSocket; output selection is not required).

6. **Click Connect.**

---

## Structure

### `client/` — browser code

| File | Purpose |
|------|---------|
| `engine.js` | Core AmbisonicsNode: WebRTC + WebAudio pipeline, encode/decode, jitter buffering, PLC |
| `app-mcu.js` | MCU-specific UI and wiring (imports engine, bundle, worklets) |
| `worklet-sender.js` / `worklet-receiver.js` | AudioWorklet processors for capture / playback |
| `wire-format.js` | 9-byte header marshal/parse (legacy per-channel packets) |
| `bundle.js` | Bundled wire-format v2 (multi-channel packets + R=2 redundancy) |
| `pdv-stats.js` | Packet Delay Variation ring buffer + percentile |
| `prebuffer-math.js` | Dynamic jitter-buffer prefill calculation |
| `plc.js` | Packet Loss Concealment (hold + decay) |
| `silence.js` | Silence detection for ambisonic frames |
| `wav-export.js` | WAV header builder + Float32 interleave |
| `head-sensor-math.mjs` | Quaternion / rotation-matrix functions (ESM, Node-testable) |
| `tests/` | Unit tests for the modules above (Node.js) |

### `mcu/` — Go MCU server

| Package | What it does |
|---------|--------------|
| `cmd/mcu` | Entry point, config, HTTP + signaling wiring |
| `internal/proto` | Wire-format packet build/parse (pure Go) |
| `internal/codec` | Mono Opus encode/decode (cgo via hraban/opus) |
| `internal/signaling` | WebSocket SDP/ICE endpoint |
| `internal/session` | Per-connection PeerConnection + DataChannel + audio pipeline |
| `internal/room` | Per-room audio mixer (B-format summation, O(1)/client) |
| `internal/audio` | Jitter buffer (timestamp-indexed ring, ported from worklet-receiver.js) |
| `internal/turn` | Cloudflare TURN credential provider |

See `mcu/cmd/mcu/README.md` for build, test, and run instructions.

### `bridges/` — audio input bridges

| File | Platform | What it does |
|------|----------|--------------|
| `asio_ws_bridge.py` | Windows | ASIO → WebSocket (16-channel capture) |
| `pipewire_ws_bridge.py` | Linux | PipeWire/JACK → WebSocket (16-channel capture) |
| `swift-bridge/` | iOS/macOS | MetaWear head-sensor + audio bridge |

---

## Prerequisites

- Go 1.22+ (for the MCU; go.mod sets 1.24, toolchain auto-downloads)
- Python 3.10+ (for the bridges)
- C compilers and system libraries for codec support (see `mcu/cmd/mcu/README.md`)

---

## Running tests

### JavaScript unit tests (pure Node, no dependencies)

```sh
node client/tests/wire-format.test.mjs
node client/tests/pdv-stats.test.mjs
node client/tests/prebuffer-math.test.mjs
node client/tests/plc.test.mjs
node client/tests/wav-export.test.mjs
node client/tests/silence.test.mjs
```

### Go MCU tests

```sh
cd mcu && go test ./...
```

### Python bridge tests

```sh
cd bridges && pip install -r requirements.txt
python3 asio_ws_bridge.py --help          # Windows
python3 pipewire_ws_bridge.py --help      # Linux

# Swift bridge (macOS/iOS)
cd bridges/swift-bridge && swift build && python3 test_swift_bridge.py
```

---

## Credits

This project builds on the following open-source libraries:

**Browser client**
- [Omnitone](https://github.com/GoogleChrome/omnitone) — HOA binaural renderer (Google Chrome team)
- [WebCodecs](https://www.w3.org/TR/webcodecs/), [Web Audio API](https://www.w3.org/TR/webaudio/), [WebRTC](https://www.w3.org/TR/webrtc/) — W3C/IETF standards

**MCU server** (`mcu/`)
- [Pion WebRTC](https://github.com/pion/webrtc) — Go WebRTC stack
- [hraban/opus](https://github.com/hraban/opus) — Go Opus bindings

**Python bridges** (`bridges/`)
- [sounddevice](https://python-sounddevice.readthedocs.io) — cross-platform audio I/O
- [websockets](https://github.com/python-websockets/websockets) — WebSocket server

**Swift bridge** (`bridges/swift-bridge/`)
- [MetaWear-Swift-Combine-SDK](https://github.com/mbientlab/MetaWear-Swift-Combine-SDK) — MetaMotionR sensor fusion (MbientLab)
