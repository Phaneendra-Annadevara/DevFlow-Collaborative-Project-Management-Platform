import crypto from 'node:crypto';
import { AppError } from './app-error.js';

const MIN_SECRET_LENGTH = 32;

function getJwtSecret(secretOverride) {
  const secret = secretOverride ?? process.env.JWT_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new AppError('Authentication configuration error', 500);
  }
  return secret;
}

function decodeBase64UrlJson(segment) {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Sign an HS256 JWT payload.
 * @param {Record<string, unknown>} payload
 * @param {{ secret?: string, expiresInSeconds?: number }} [options]
 * @returns {string}
 */
export function signJwt(payload, options = {}) {
  const secret = getJwtSecret(options.secret);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresInSeconds = options.expiresInSeconds ?? 3600;

  const fullPayload = {
    iat: nowSeconds,
    exp: nowSeconds + expiresInSeconds,
    ...payload
  };

  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');

  return `${signingInput}.${signatureB64}`;
}

/**
 * Verify an HS256 JWT token and return its decoded payload.
 * @param {string} token
 * @param {string} [secretOverride]
 * @returns {Record<string, unknown>}
 */
export function verifyJwt(token, secretOverride) {
  const secret = getJwtSecret(secretOverride);
  if (typeof token !== 'string') {
    throw new AppError('Invalid or missing authentication token', 401);
  }

  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new AppError('Invalid authentication token', 401);
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  if (!header || header.alg !== 'HS256') {
    throw new AppError('Unsupported authentication token algorithm', 401);
  }

  const expectedSig = crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest();
  let providedSig;
  try {
    providedSig = Buffer.from(signatureB64, 'base64url');
  } catch {
    throw new AppError('Invalid authentication token signature', 401);
  }

  if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
    throw new AppError('Invalid authentication token signature', 401);
  }

  const payload = decodeBase64UrlJson(payloadB64);
  if (!payload) {
    throw new AppError('Malformed authentication token payload', 401);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (payload.exp !== undefined) {
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
      throw new AppError('Authentication token has expired', 401);
    }
  }

  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds) {
      throw new AppError('Authentication token is not active yet', 401);
    }
  }

  return payload;
}
