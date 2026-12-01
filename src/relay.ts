import { randomBytes } from 'node:crypto';
import { verifyHomeHello } from './identity.js';
import {
  type ErrorCode,
  type HelloFrame,
  MAX_CLIENTS_PER_INSTANCE,
  type MsgFrame,
  type ServerFrame,
} from './protocol.js';

// Transport-agnostic peer handle so the relay core is unit-testable.
export interface PeerSocket {
  send(frame: ServerFrame): void;
  close(code: ErrorCode): void;
}

interface Instance {
  home: { socket: PeerSocket } | undefined;
  clients: Map<string, PeerSocket>;
}

export interface Registration {
  role: 'home' | 'client';
  instance: string;
  peer: string;
}

export class Relay {
  private readonly instances = new Map<string, Instance>();

  get instanceCount(): number {
    return this.instances.size;
  }

  private instance(id: string): Instance {
    let entry = this.instances.get(id);
    if (entry === undefined) {
      entry = { home: undefined, clients: new Map() };
      this.instances.set(id, entry);
    }
    return entry;
  }

  private dropIfEmpty(id: string): void {
    const entry = this.instances.get(id);
    if (entry !== undefined && entry.home === undefined && entry.clients.size === 0) {
      this.instances.delete(id);
    }
  }

  hello(frame: HelloFrame, nonce: Buffer, socket: PeerSocket): Registration | ErrorCode {
    if (frame.role === 'home') {
      if (!verifyHomeHello(frame.instance, frame.pubkey, frame.sig, nonce)) {
        return 'bad_hello';
      }
      const entry = this.instance(frame.instance);
      // Last registration wins: a restarted home server replaces a stale socket.
      entry.home?.socket.close('replaced');
      entry.home = { socket };
      return { role: 'home', instance: frame.instance, peer: 'home' };
    }
    const entry = this.instance(frame.instance);
    if (entry.clients.size >= MAX_CLIENTS_PER_INSTANCE) {
      this.dropIfEmpty(frame.instance);
      return 'instance_full';
    }
    const peer = randomBytes(6).toString('base64url');
    entry.clients.set(peer, socket);
    return { role: 'client', instance: frame.instance, peer };
  }

  relay(from: Registration, frame: MsgFrame): ErrFrameOrNull {
    const entry = this.instances.get(from.instance);
    if (entry === undefined) return { t: 'err', code: 'no_home' };
    if (from.role === 'client') {
      if (entry.home === undefined) return { t: 'err', code: 'no_home' };
      entry.home.socket.send({ t: 'msg', from: from.peer, payload: frame.payload });
      return null;
    }
    if (frame.to === undefined) return { t: 'err', code: 'bad_message' };
    const client = entry.clients.get(frame.to);
    if (client === undefined) return { t: 'err', code: 'peer_gone', peer: frame.to };
    client.send({ t: 'msg', from: 'home', payload: frame.payload });
    return null;
  }

  leave(registration: Registration, socket: PeerSocket): void {
    const entry = this.instances.get(registration.instance);
    if (entry === undefined) return;
    if (registration.role === 'home') {
      // A replaced home's late close must not evict its successor.
      if (entry.home?.socket !== socket) return;
      entry.home = undefined;
      for (const client of entry.clients.values()) {
        client.send({ t: 'gone', peer: 'home' });
      }
    } else {
      if (entry.clients.get(registration.peer) !== socket) return;
      entry.clients.delete(registration.peer);
      entry.home?.socket.send({ t: 'gone', peer: registration.peer });
    }
    this.dropIfEmpty(registration.instance);
  }
}

type ErrFrameOrNull = { t: 'err'; code: ErrorCode; peer?: string } | null;
