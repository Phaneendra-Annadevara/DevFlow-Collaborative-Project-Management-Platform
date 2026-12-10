import { AppError } from '../utils/app-error.js';
import { verifyJwt } from '../utils/jwt.js';

/**
 * Require a valid Bearer JWT and populate req.user from verified token claims.
 */
export function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      throw new AppError('Authentication required', 401);
    }

    const [scheme, token, ...extra] = authHeader.trim().split(/\s+/);
    if (scheme !== 'Bearer' || !token || extra.length > 0) {
      throw new AppError('Authorization header must use Bearer <token> format', 401);
    }

    const payload = verifyJwt(token);
    const userId = typeof payload.sub === 'string' ? payload.sub : payload.userId;

    if (typeof userId !== 'string' || !userId.trim()) {
      throw new AppError('Invalid authentication token subject', 401);
    }

    req.user = {
      id: userId,
      email: typeof payload.email === 'string' ? payload.email : undefined
    };

    next();
  } catch (err) {
    next(err);
  }
}
