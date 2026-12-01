# CLAUDE.md – drauf-signal

Minimal, content-blind WebRTC signaling relay for self-hosted drauf instances. The design
discussion and the consuming feature live in `drauf-app/drauf` issue #142 — read it before
changing anything here.

## What this service is (and must stay)

- A dumb ciphertext shuttle: `{to, from, payload}` frames between one "home" peer and its
  clients per instance ID. It never parses, stores or logs payloads.
- Deliberately tiny. Features that need state, accounts or payload inspection belong in the
  drauf server, not here. When in doubt, reject scope.
- The only publicly exposed component of drauf remote access. Dependencies stay minimal
  (currently only `ws`) and pinned; every addition needs a strong reason.

## Conventions (same as the drauf repo)

- English everywhere; TypeScript strict; Biome for format/lint; Vitest for tests.
- Conventional Commits, every commit signed off (`git commit -s`, DCO).
- Never commit to `main`. Branch + pull request; the maintainer reviews before merging.
- Pin dependency versions. Tests with every change.
- Protocol changes bump `PROTOCOL_VERSION` in `src/protocol.ts`, keep the previous version
  accepted for one release cycle, and are coordinated with the drauf server's `remote/`
  module and the iOS client via issues in the respective repos.

## Layout

- `src/protocol.ts` – wire types, limits, frame parsing (the protocol spec mirror)
- `src/identity.ts` – instance-ID derivation + Ed25519 home verification
- `src/relay.ts` – transport-agnostic relay core (unit-testable)
- `src/server.ts` – HTTP/WebSocket wiring, rate limiting, health endpoint
- `test/` – end-to-end tests over real WebSockets

## Releases

Tags `v*` build and push `ghcr.io/drauf-app/drauf-signal` (multi-arch) via the Release
workflow. The README's compose example pins the moving minor tag.
