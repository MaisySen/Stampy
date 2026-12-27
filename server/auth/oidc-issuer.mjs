// Standalone Stampies RS256 OIDC identity issuer.
// Server-only. Never import from client bundles or print key material.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const JWT_PATTERN = /^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{1,2048}$/;
const PIN_PATTERN = /^[0-9]{4,6}$/;
const DEFAULT_ACCESS_TTL_SECONDS = 900;

export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_SECONDS = 60;

export function hashToken(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new Error('Token must be a non-empty string.');
  }
  return createHash('sha256').update(raw).digest('hex');
}

export function generateOpaqueToken(byteLength = 32) {
  const token = randomBytes(byteLength).toString('base64url');
  return Object.freeze({ token, tokenHash: hashToken(token) });
}

function scryptHash(secret, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : randomBytes(16);
  const derived = scryptSync(secret, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function scryptVerify(secret, storedHash) {
  if (typeof secret !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) ||
      !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(expectedHex)) {
    return false;
  }
  try {
    const derived = scryptSync(secret, Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN, { N: n, r, p });
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) {
    throw new Error('Password must be between 8 and 256 characters.');
  }
  return scryptHash(password);
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 256) return false;
  return scryptVerify(password, storedHash);
}

export function validatePinFormat(pin) {
  return typeof pin === 'string' && PIN_PATTERN.test(pin);
}

export function hashPin(pin) {
  if (!validatePinFormat(pin)) {
    throw new Error('PIN must be 4 to 6 numeric digits.');
  }
  return scryptHash(pin);
}

export function verifyPin(pin, storedHash) {
  if (!validatePinFormat(pin)) return false;
  return scryptVerify(pin, storedHash);
}

function b64Json(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function parseJsonPart(part) {
  const parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid JWT JSON segment.');
  }
  return parsed;
}

function normalizeIssuer(issuer) {
  const url = new URL(issuer);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('OIDC issuer must be an HTTP(S) URL.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('OIDC issuer must not include credentials, query, or fragment.');
  }
  return url.toString();
}

export function createStampiesOidcIssuer({
  issuer,
  audience = 'stampies-api',
  privateKeyPem,
  keyId,
  allowEphemeral = false,
  clock = Date.now,
  accessTtlSeconds = DEFAULT_ACCESS_TTL_SECONDS,
} = {}) {
  if (typeof issuer !== 'string' || !issuer.trim()) {
    throw new Error('OIDC issuer URL is required.');
  }
  const normalizedIssuer = normalizeIssuer(issuer.trim());
  const issuerOrigin = new URL(normalizedIssuer).origin;
  if (typeof audience !== 'string' || !audience.trim()) {
    throw new Error('OIDC audience is required.');
  }
  if (typeof clock !== 'function') {
    throw new Error('OIDC clock must be a function.');
  }
  if (!Number.isInteger(accessTtlSeconds) || accessTtlSeconds < 60 || accessTtlSeconds > 3600) {
    throw new Error('OIDC access token TTL must be between 60 and 3600 seconds.');
  }

  let privateKey;
  let publicKey;
  const rawPem = typeof privateKeyPem === 'string' && privateKeyPem.trim()
    ? privateKeyPem.trim().replace(/\\n/g, '\n')
    : '';

  if (rawPem) {
    privateKey = createPrivateKey(rawPem);
    publicKey = createPublicKey(privateKey);
  } else if (allowEphemeral) {
    const generated = generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKey = generated.privateKey;
    publicKey = generated.publicKey;
  } else {
    throw new Error('STAMPIES_OIDC_PRIVATE_KEY_PEM is required when ephemeral keys are disabled.');
  }

  if (privateKey.asymmetricKeyType !== 'rsa' ||
      (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('OIDC signing key must be an RSA key of at least 2048 bits.');
  }

  const exportedPublicJwk = publicKey.export({ format: 'jwk' });
  const derivedKid = createHash('sha256')
    .update(`${exportedPublicJwk.n}.${exportedPublicJwk.e}`)
    .digest('base64url')
    .slice(0, 16);
  const kid = typeof keyId === 'string' && keyId.trim() ? keyId.trim() : `stampies-${derivedKid}`;

  const publicJwk = Object.freeze({
    ...exportedPublicJwk,
    kid,
    use: 'sig',
    alg: 'RS256',
  });

  function openidConfiguration() {
    return {
      issuer: normalizedIssuer,
      jwks_uri: `${issuerOrigin}/.well-known/jwks.json`,
      authorization_endpoint: `${issuerOrigin}/api/v1/auth/login`,
      token_endpoint: `${issuerOrigin}/api/v1/auth/refresh`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['none'],
    };
  }

  function jwks() {
    return { keys: [publicJwk] };
  }

  function signAccessToken({ sub, email, name, isPlatformAdmin = false, ttlSeconds = accessTtlSeconds } = {}) {
    if (typeof sub !== 'string' || sub.length < 1 || sub.length > 255) {
      throw new Error('Access token subject (sub) is required.');
    }
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
      throw new Error('Invalid access token TTL.');
    }
    const iat = Math.floor(clock() / 1000);
    const exp = iat + ttlSeconds;
    const header = { alg: 'RS256', kid, typ: 'at+jwt' };
    const payload = {
      iss: normalizedIssuer,
      aud: audience,
      sub,
      iat,
      exp,
      ...(typeof email === 'string' && email ? { email } : {}),
      ...(typeof name === 'string' && name ? { name } : {}),
      ...(isPlatformAdmin ? { isPlatformAdmin: true } : {}),
    };
    const signingInput = `${b64Json(header)}.${b64Json(payload)}`;
    const signature = sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
    return Object.freeze({
      token: `${signingInput}.${signature}`,
      expiresIn: ttlSeconds,
    });
  }

  async function verifyAccessToken(token) {
    if (typeof token !== 'string' || token.length > 12288 || !JWT_PATTERN.test(token)) {
      return null;
    }
    try {
      const [headerPart, payloadPart, signaturePart] = token.split('.');
      const header = parseJsonPart(headerPart);
      if (header.alg !== 'RS256' || header.kid !== kid ||
          header.crit !== undefined || header.jwk !== undefined ||
          header.jku !== undefined || header.x5u !== undefined) {
        return null;
      }
      const ok = verifySignature(
        'RSA-SHA256',
        Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'),
        publicKey,
        Buffer.from(signaturePart, 'base64url'),
      );
      if (!ok) return null;
      const claims = parseJsonPart(payloadPart);
      const nowSec = Math.floor(clock() / 1000);
      const skew = 30;
      const audOk = claims.aud === audience ||
        (Array.isArray(claims.aud) && claims.aud.includes(audience));
      if (claims.iss !== normalizedIssuer || !audOk ||
          typeof claims.sub !== 'string' || claims.sub.length < 1 || claims.sub.length > 255 ||
          !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
          claims.iat > nowSec + skew || claims.exp <= nowSec - skew ||
          claims.exp <= claims.iat || claims.exp - claims.iat > 3600) {
        return null;
      }
      return claims;
    } catch {
      return null;
    }
  }

  return Object.freeze({
    issuer: normalizedIssuer,
    audience,
    kid,
    openidConfiguration,
    jwks,
    signAccessToken,
    verifyAccessToken,
    generateRefreshToken: () => generateOpaqueToken(32),
    generateResetToken: () => generateOpaqueToken(32),
    hashPassword,
    verifyPassword,
    hashPin,
    verifyPin,
    validatePinFormat,
    hashToken,
  });
}
