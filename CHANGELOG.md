# Changelog

## [1.0.0] — 2025-07-06

### Added
- Go/Pion MCU server with WebSocket signaling, WebRTC PeerConnection, and DataChannel management
- Opus codec wrapper (encode/decode) via hraban/opus
- 16-channel jitter buffer (ported from browser worklet-receiver.js)
- Per-room audio mixer (B-format summation, O(1)/client) with VAD gating
- Bundled wire format v2 with R=2 base redundancy
- Browser client (`client/`): AmbisonicsNode engine, AudioWorklet capture/playback, PLC, PDV stats, WAV export
- Python bridges: ASIO (Windows) and PipeWire (Linux) 16-channel audio input
- Cloudflare TURN credential provider
- Head-sensor support via Swift bridge (iOS/macOS)

### Changed
- Reorganized from per-mode directories (`unidirectional/`, `bidirectional/`, `multiuser/`, `shared/`) to flat `client/` layout
- Replaced Node.js signaling server (`server.js`) with Go MCU
- All JS modules converted to ES modules
- Updated all source-of-truth references to match new file locations

### Removed
- Node.js signaling relay (`server.js`)
- Old `shared/`, `multiuser/`, `unidirectional/`, `bidirectional/` directory layout
- Python virtual environment from repository tree

### Fixed
- Test import paths to match source file locations
- Stale path references in comments across Go, JS, Python, and Markdown files
