import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { INSTANCE_ID_LENGTH } from './protocol.js';

// DER prefix of an Ed25519 SubjectPublicKeyInfo; appending the raw 32-byte key
// yields a complete SPKI document (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_RAW_KEY_BYTES = 32;

export function instanceIdFromPublicKey(rawPublicKey: Buffer): string {
  return createHash('sha256').update(rawPublicKey).digest('base64url').slice(0, INSTANCE_ID_LENGTH);
}

export function verifyHomeHello(
  instance: string,
  pubkeyB64url: string,
  sigB64url: string,
  nonce: Buffer,
): boolean {
  let rawKey: Buffer;
  let signature: Buffer;
  try {
    rawKey = Buffer.from(pubkeyB64url, 'base64url');
    signature = Buffer.from(sigB64url, 'base64url');
  } catch {
    return false;
  }
  if (rawKey.length !== ED25519_RAW_KEY_BYTES) return false;
  if (instanceIdFromPublicKey(rawKey) !== instance) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawKey]),
      format: 'der',
      type: 'spki',
    });
    return cryptoVerify(null, nonce, key, signature);
  } catch {
    return false;
  }
}
