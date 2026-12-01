import { sign as cryptoSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { instanceIdFromPublicKey } from '../src/identity.js';
import { createSignalServer } from '../src/server.js';

interface TestPeer {
  ws: WebSocket;
  frames: unknown[];
  next(matcher: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
  send(frame: unknown): void;
  close(): void;
}

function rawPublicKey(publicKey: KeyObject): Buffer {
  return Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32);
}

describe('drauf-signal relay', () => {
  let server: Server;
  let url: string;
  const peers: TestPeer[] = [];

  beforeEach(async () => {
    server = createSignalServer({ log: () => {} });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterEach(async () => {
    for (const peer of peers) peer.close();
    peers.length = 0;
    await new Promise((resolve) => server.close(resolve));
  });

  function connect(): Promise<TestPeer> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const frames: unknown[] = [];
      const waiters: Array<{
        matcher: (frame: Record<string, unknown>) => boolean;
        resolve: (frame: Record<string, unknown>) => void;
      }> = [];
      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
        const index = waiters.findIndex((w) => w.matcher(frame));
        if (index >= 0) {
          const [waiter] = waiters.splice(index, 1);
          waiter?.resolve(frame);
        } else {
          frames.push(frame);
        }
      });
      ws.on('error', reject);
      const peer: TestPeer = {
        ws,
        frames,
        next(matcher) {
          const buffered = frames.findIndex((f) => matcher(f as Record<string, unknown>));
          if (buffered >= 0) {
            const [frame] = frames.splice(buffered, 1);
            return Promise.resolve(frame as Record<string, unknown>);
          }
          return new Promise((resolveNext, rejectNext) => {
            const timer = setTimeout(() => rejectNext(new Error('frame timeout')), 4000);
            waiters.push({
              matcher,
              resolve: (frame) => {
                clearTimeout(timer);
                resolveNext(frame);
              },
            });
          });
        },
        send(frame) {
          ws.send(JSON.stringify(frame));
        },
        close() {
          ws.close();
        },
      };
      ws.on('open', () => {
        peers.push(peer);
        resolve(peer);
      });
    });
  }

  async function connectHome(privateKey: KeyObject, publicKey: KeyObject) {
    const instance = instanceIdFromPublicKey(rawPublicKey(publicKey));
    const home = await connect();
    const challenge = await home.next((f) => f.t === 'challenge');
    const sig = cryptoSign(null, Buffer.from(challenge.nonce as string, 'base64url'), privateKey);
    home.send({
      t: 'hello',
      v: 1,
      role: 'home',
      instance,
      pubkey: rawPublicKey(publicKey).toString('base64url'),
      sig: sig.toString('base64url'),
    });
    const ok = await home.next((f) => f.t === 'ok');
    expect(ok.peer).toBe('home');
    return { home, instance };
  }

  async function connectClient(instance: string) {
    const client = await connect();
    await client.next((f) => f.t === 'challenge');
    client.send({ t: 'hello', v: 1, role: 'client', instance });
    const ok = await client.next((f) => f.t === 'ok');
    return { client, peer: ok.peer as string };
  }

  it('relays payloads both ways between a client and its home', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const { home, instance } = await connectHome(privateKey, publicKey);
    const { client, peer } = await connectClient(instance);

    client.send({ t: 'msg', payload: 'ciphertext-up' });
    const up = await home.next((f) => f.t === 'msg');
    expect(up.from).toBe(peer);
    expect(up.payload).toBe('ciphertext-up');

    home.send({ t: 'msg', to: peer, payload: 'ciphertext-down' });
    const down = await client.next((f) => f.t === 'msg');
    expect(down.from).toBe('home');
    expect(down.payload).toBe('ciphertext-down');
  });

  it('rejects a home hello whose signature does not match the challenge', async () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const instance = instanceIdFromPublicKey(rawPublicKey(publicKey));
    const home = await connect();
    const challenge = await home.next((f) => f.t === 'challenge');
    const sig = cryptoSign(
      null,
      Buffer.from(challenge.nonce as string, 'base64url'),
      other.privateKey,
    );
    home.send({
      t: 'hello',
      v: 1,
      role: 'home',
      instance,
      pubkey: rawPublicKey(publicKey).toString('base64url'),
      sig: sig.toString('base64url'),
    });
    const err = await home.next((f) => f.t === 'err');
    expect(err.code).toBe('bad_hello');
  });

  it('rejects a home hello for an instance id the key does not hash to', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const home = await connect();
    const challenge = await home.next((f) => f.t === 'challenge');
    const sig = cryptoSign(null, Buffer.from(challenge.nonce as string, 'base64url'), privateKey);
    home.send({
      t: 'hello',
      v: 1,
      role: 'home',
      instance: 'AAAAAAAAAAAAAAAAAAAAAA',
      pubkey: rawPublicKey(publicKey).toString('base64url'),
      sig: sig.toString('base64url'),
    });
    const err = await home.next((f) => f.t === 'err');
    expect(err.code).toBe('bad_hello');
  });

  it('tells a client when no home is connected and notifies the home when a client leaves', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const instance = instanceIdFromPublicKey(rawPublicKey(publicKey));
    const { client } = await connectClient(instance);
    client.send({ t: 'msg', payload: 'anyone there?' });
    const err = await client.next((f) => f.t === 'err');
    expect(err.code).toBe('no_home');

    const { home } = await connectHome(privateKey, publicKey);
    const { client: second, peer } = await connectClient(instance);
    second.close();
    const gone = await home.next((f) => f.t === 'gone');
    expect(gone.peer).toBe(peer);
  });

  it('replaces a stale home registration and closes the old socket', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const { home: stale, instance } = await connectHome(privateKey, publicKey);
    const { home: fresh } = await connectHome(privateKey, publicKey);
    const replaced = await stale.next((f) => f.t === 'err');
    expect(replaced.code).toBe('replaced');

    const { client } = await connectClient(instance);
    client.send({ t: 'msg', payload: 'to the fresh home' });
    const up = await fresh.next((f) => f.t === 'msg');
    expect(up.payload).toBe('to the fresh home');
  });

  it('rejects oversized payloads and unknown frames without relaying them', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const { instance } = await connectHome(privateKey, publicKey);
    const { client } = await connectClient(instance);

    client.send({ t: 'msg', payload: 'x'.repeat(7000) });
    const tooBig = await client.next((f) => f.t === 'err');
    expect(tooBig.code).toBe('bad_message');

    client.send({ t: 'nonsense' });
    const unknown = await client.next((f) => f.t === 'err');
    expect(unknown.code).toBe('bad_message');
  });

  it('serves health with instance count', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    await connectHome(privateKey, publicKey);
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; instances: number };
    expect(body.ok).toBe(true);
    expect(body.instances).toBe(1);
  });
});
