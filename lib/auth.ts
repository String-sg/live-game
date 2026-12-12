import { scrypt, randomBytes, timingSafeEqual } from 'crypto';

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_PARAMS = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

// util.promisify(scrypt) drops the options overload, so tsc (and next build)
// rejected the four-argument calls. Wrap the callback form instead.
function scryptAsync(passphrase: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(passphrase, salt, keylen, SCRYPT_PARAMS, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const hash = await scryptAsync(passphrase, salt, KEY_BYTES);
  return `${salt}:${hash.toString('hex')}`;
}

export async function verifyPassphrase(passphrase: unknown, stored: string): Promise<boolean> {
  if (typeof passphrase !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (salt.length !== SALT_BYTES * 2 || hashHex.length !== KEY_BYTES * 2) return false;
  const storedHash = Buffer.from(hashHex, 'hex');
  const candidateHash = await scryptAsync(passphrase, salt, KEY_BYTES);
  if (candidateHash.length !== storedHash.length) return false;
  return timingSafeEqual(candidateHash, storedHash);
}
