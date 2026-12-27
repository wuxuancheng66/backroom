# Backroom

A browser-based 3D co-op horror exploration game built with **Node.js**, **WebSockets (`ws`)**, and **Three.js**. Supports solo play and up to 4-player rooms via 4-character room codes.

> **Source-only repository:** This public repository contains the complete game server, shared simulation/collision/AI engine, Three.js web client code, and automated test suites (`v2.3.0`). Large local binary asset bundles (3D level meshes, navigation grids, textures, actor animations, and vendored Three.js files) are excluded from Git.

## Highlights

- **Authoritative Node.js + WebSocket Server (`server.mjs`)**: Manages rooms, 4-player state synchronization, token-bucket rate limiting, WebRTC voice signaling, voice/movement noise detection, and server-side game progression.
- **Shared Client/Server Physics & Navigation (`shared/`)**:
  - `realgrid.js` — Capsule collision, multi-floor/stair climbing, and gravity shared between client and server.
  - `levelgen.js` — Deterministic seeded level generation across 9 themed levels (*Level 0 — The Lobby*, *Habitable Zone*, *Pipe Dreams*, *Level Fun*, *Level !*, *Poolrooms*, *Kitty's House*, *Level End*, and *9223372036854775807*).
  - `monsters.js` — Per-entity AI tuning for patrol, sound investigation, line-of-sight pursuit, turn-rate limits, and attack hit timing.
  - `interactions.js` & `kitty.js` — Aim/distance interaction checks and level-specific mechanics.
- **Three.js Web Client (`web/`)**: First-person 3D rendering, procedural/material textures, spatial audio, WebRTC voice chat with microphone RMS noise capture, mobile touch controls, and puzzle UI overlays.
- **Automated Regression Suite (`tests/`)**: Node.js built-in test runner coverage for collision/multi-floor stairs, monster perception/regressions, server room/world logic, client runtime state, and headless browser checks.

## Project Structure

```text
.
├── server.mjs          # HTTP static server + WebSocket multiplayer server
├── shared/             # Shared physics, level generation, monster AI, interactions
├── web/                # Three.js client (index.html, css/, js/)
├── tests/              # Unit, integration, and browser regression tests
├── tools/              # CDP helper and Cloudflare Quick Tunnel script
└── package.json
```

## Running Locally

Because gameplay and room state run over a live WebSocket server (`/ws`), this project requires a Node.js runtime (≥ 22) rather than static hosting alone:

```bash
npm install
npm start
# Open http://localhost:8787/
```

To run with the full 3D visual assets, place the corresponding `rebuilt/`, `tex/`, `actors/`, `ui-source/`, `puzzle-models/`, `entity/`, and `vendor/` directories under `web/`.

For quick LAN or public playtesting behind campus/NAT networks, `tools/tunnel.sh` wraps `cloudflared tunnel` over HTTP/2.

## Showcase

Part of [Wu Xuancheng's Portfolio](https://wuxuancheng66.github.io/ai-showcase/20-backroom/).
