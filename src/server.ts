import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { type WebSocket, WebSocketServer } from 'ws';
import {
  HELLO_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  parsePeerFrame,
  RATE_LIMIT_MESSAGES,
  RATE_LIMIT_WINDOW_MS,
} from './protocol.js';
import { type PeerSocket, type Registration, Relay } from './relay.js';

export interface SignalServerOptions {
  maxConnections?: number;
  log?: (line: string) => void;
}

export function createSignalServer(options: SignalServerOptions = {}): Server {
  const maxConnections = options.maxConnections ?? 256;
  const log = options.log ?? ((line: string) => console.log(new Date().toISOString(), line));
  const relay = new Relay();
  let connections = 0;

  const http = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, instances: relay.instanceCount, connections }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  http.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1' || connections >= maxConnections) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    connections += 1;
    const nonce = randomBytes(32);
    let registration: Registration | undefined;
    let windowStart = Date.now();
    let windowCount = 0;
    let alive = true;

    const peerSocket: PeerSocket = {
      send(frame) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
      },
      close(code) {
        peerSocket.send({ t: 'err', code });
        ws.close();
      },
    };

    const helloTimer = setTimeout(() => peerSocket.close('hello_timeout'), HELLO_TIMEOUT_MS);
    const pingTimer = setInterval(() => {
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, PING_INTERVAL_MS);
    ws.on('pong', () => {
      alive = true;
    });

    peerSocket.send({ t: 'challenge', v: PROTOCOL_VERSION, nonce: nonce.toString('base64url') });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        peerSocket.close('bad_message');
        return;
      }
      const now = Date.now();
      if (now - windowStart > RATE_LIMIT_WINDOW_MS) {
        windowStart = now;
        windowCount = 0;
      }
      windowCount += 1;
      if (windowCount > RATE_LIMIT_MESSAGES) {
        peerSocket.close('rate_limited');
        return;
      }
      const frame = parsePeerFrame(raw.toString());
      if (frame === undefined) {
        peerSocket.send({ t: 'err', code: 'bad_message' });
        return;
      }
      if (frame.t === 'hello') {
        if (registration !== undefined) {
          peerSocket.send({ t: 'err', code: 'bad_message' });
          return;
        }
        const outcome = relay.hello(frame, nonce, peerSocket);
        if (typeof outcome === 'string') {
          peerSocket.close(outcome);
          return;
        }
        registration = outcome;
        clearTimeout(helloTimer);
        log(`${registration.role} joined instance ${registration.instance.slice(0, 6)}…`);
        peerSocket.send({ t: 'ok', peer: registration.peer });
        return;
      }
      if (registration === undefined) {
        peerSocket.send({ t: 'err', code: 'not_registered' });
        return;
      }
      const error = relay.relay(registration, frame);
      if (error !== null) peerSocket.send(error);
    });

    ws.on('close', () => {
      connections -= 1;
      clearTimeout(helloTimer);
      clearInterval(pingTimer);
      if (registration !== undefined) {
        relay.leave(registration, peerSocket);
        log(`${registration.role} left instance ${registration.instance.slice(0, 6)}…`);
      }
    });
    ws.on('error', () => ws.terminate());
  });

  return http;
}
