// Protocol v1. Changing any wire shape requires bumping PROTOCOL_VERSION and
// keeping the old version accepted for one release cycle.
export const PROTOCOL_VERSION = 1;

export const MAX_FRAME_BYTES = 8192;
export const MAX_PAYLOAD_CHARS = 6144;
export const HELLO_TIMEOUT_MS = 10_000;
export const PING_INTERVAL_MS = 30_000;
export const RATE_LIMIT_MESSAGES = 60;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const MAX_CLIENTS_PER_INSTANCE = 16;
export const INSTANCE_ID_LENGTH = 22;

export interface ChallengeFrame {
  t: 'challenge';
  v: number;
  nonce: string;
}

export interface HomeHelloFrame {
  t: 'hello';
  v: number;
  role: 'home';
  instance: string;
  pubkey: string;
  sig: string;
}

export interface ClientHelloFrame {
  t: 'hello';
  v: number;
  role: 'client';
  instance: string;
}

export type HelloFrame = HomeHelloFrame | ClientHelloFrame;

export interface OkFrame {
  t: 'ok';
  peer: string;
}

export interface MsgFrame {
  t: 'msg';
  to?: string;
  from?: string;
  payload: string;
}

export interface GoneFrame {
  t: 'gone';
  peer: string;
}

export type ErrorCode =
  | 'bad_message'
  | 'bad_hello'
  | 'hello_timeout'
  | 'instance_full'
  | 'no_home'
  | 'not_registered'
  | 'peer_gone'
  | 'rate_limited'
  | 'replaced'
  | 'unsupported_version';

export interface ErrFrame {
  t: 'err';
  code: ErrorCode;
  peer?: string;
}

export type ServerFrame = ChallengeFrame | OkFrame | MsgFrame | GoneFrame | ErrFrame;
export type PeerFrame = HelloFrame | MsgFrame;

const INSTANCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const B64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidInstanceId(value: unknown): value is string {
  return typeof value === 'string' && INSTANCE_PATTERN.test(value);
}

export function parsePeerFrame(raw: string): PeerFrame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const frame = value as Record<string, unknown>;
  if (frame.t === 'hello') {
    if (frame.v !== PROTOCOL_VERSION) return undefined;
    if (!isValidInstanceId(frame.instance)) return undefined;
    if (frame.role === 'client') {
      return { t: 'hello', v: PROTOCOL_VERSION, role: 'client', instance: frame.instance };
    }
    if (
      frame.role === 'home' &&
      typeof frame.pubkey === 'string' &&
      B64URL_PATTERN.test(frame.pubkey) &&
      frame.pubkey.length <= 64 &&
      typeof frame.sig === 'string' &&
      B64URL_PATTERN.test(frame.sig) &&
      frame.sig.length <= 128
    ) {
      return {
        t: 'hello',
        v: PROTOCOL_VERSION,
        role: 'home',
        instance: frame.instance,
        pubkey: frame.pubkey,
        sig: frame.sig,
      };
    }
    return undefined;
  }
  if (frame.t === 'msg') {
    if (typeof frame.payload !== 'string' || frame.payload.length > MAX_PAYLOAD_CHARS) {
      return undefined;
    }
    if (frame.to !== undefined && typeof frame.to !== 'string') return undefined;
    const msg: MsgFrame = { t: 'msg', payload: frame.payload };
    if (typeof frame.to === 'string') msg.to = frame.to;
    return msg;
  }
  return undefined;
}
