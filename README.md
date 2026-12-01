# drauf-signal

A minimal, content-blind WebRTC signaling relay for self-hosted [drauf](https://github.com/drauf-app/drauf) instances.

It is the only publicly exposed component of drauf's remote access (drauf#142): a drauf server and its paired mobile clients exchange encrypted WebRTC session descriptions through this relay to establish a direct (or TURN-relayed) DTLS data channel. The relay itself holds no accounts, stores nothing, and cannot read what it forwards.

## Security model

- **Every payload is opaque.** Clients encrypt signaling messages (including SDP and DTLS fingerprints) with a pre-shared key before sending, so the relay — and any TLS-terminating tunnel in front of it — sees only ciphertext. A fully compromised relay can deny service, nothing more.
- **Home registration is proven, not trusted.** An instance ID is derived from an Ed25519 public key (`base64url(sha256(pubkey))[0..22]`). To register as the home peer of an instance, a connection must present the matching public key and sign the server's per-connection nonce. Nobody can squat another instance's home slot.
- **Clients are anonymous** — they only name the instance they want to reach. Garbage reaches the home server as undecryptable noise and is dropped there.
- In-memory only, rate-limited, no persistence, no logs of payloads.

## Protocol v1

WebSocket at `/v1`, JSON text frames, max frame 8 KiB, max `payload` 6144 chars. The server pings every 30 s and drops unresponsive or unregistered (10 s) connections. Per-connection rate limit: 60 messages / 10 s.

```
server → {"t":"challenge","v":1,"nonce":"<base64url, 32 bytes>"}

home   → {"t":"hello","v":1,"role":"home","instance":"<id>",
          "pubkey":"<base64url raw Ed25519 key>","sig":"<base64url signature over nonce>"}
client → {"t":"hello","v":1,"role":"client","instance":"<id>"}
server → {"t":"ok","peer":"<peer id; 'home' for the home peer>"}

client → {"t":"msg","payload":"<ciphertext>"}            # always to its home
home   → {"t":"msg","to":"<peer>","payload":"<ciphertext>"}
server → {"t":"msg","from":"<peer|home>","payload":"<ciphertext>"}

server → {"t":"gone","peer":"<peer|home>"}               # counterpart disconnected
server → {"t":"err","code":"<code>"[,"peer":"<peer>"]}
```

Error codes: `bad_message`, `bad_hello`, `hello_timeout`, `instance_full`, `no_home`, `not_registered`, `peer_gone`, `rate_limited`, `replaced`, `unsupported_version`. A new home registration for the same instance replaces the old connection (`replaced`), so a restarted server recovers its slot immediately.

`GET /healthz` returns `{"ok":true,"instances":n,"connections":n}`.

## Running

```yaml
services:
  signal:
    image: ghcr.io/drauf-app/drauf-signal:0.1
    restart: unless-stopped
    ports:
      - "127.0.0.1:8787:8787"
```

Expose it through any HTTPS reverse proxy or outbound tunnel (e.g. `cloudflared tunnel --url http://localhost:8787`). Since payloads are ciphertext, a TLS-terminating tunnel provider learns nothing. Environment: `PORT` (default 8787), `MAX_CONNECTIONS` (default 256).

STUN and TURN are **not** part of this service by design: STUN must observe clients from outside their NAT and TURN needs a publicly routable relay, so both come from external providers and are configured in drauf's pairing payload.

## Development

```
pnpm install
pnpm run build   # tsc
pnpm run test    # vitest
pnpm run lint    # biome ci .
```

Conventional Commits, signed off (`git commit -s`, DCO). Work on branches and open a pull request. Protocol changes bump `PROTOCOL_VERSION` and keep the previous version accepted for one release cycle.

## License

[GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to its users.
