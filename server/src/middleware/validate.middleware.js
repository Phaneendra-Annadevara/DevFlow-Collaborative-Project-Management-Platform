import { AppError } from '../utils/app-error.js';

function formatZodIssues(issues, source) {
  return issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : source,
    message: issue.message
  }));
}

/**
 * Validate request params, query, and/or body against Zod schemas.
 * Parsed outputs are attached to req.validatedParams, req.validatedQuery, and req.validatedBody.
 * @param {{ params?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, body?: import('zod').ZodTypeAny }} schemas
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const errors = [];

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) {
        errors.push(...formatZodIssues(result.error.issues, 'params'));
      } else {
        req.validatedParams = result.data;
      }
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) {
        errors.push(...formatZodIssues(result.error.issues, 'query'));
      } else {
        req.validatedQuery = result.data;
      }
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body);
      if (!result.success) {
        errors.push(...formatZodIssues(result.error.issues, 'body'));
      } else {
        req.validatedBody = result.data;
      }
    }

    if (errors.length > 0) {
      return next(new AppError('Validation failed', 400, errors));
    }

    return next();
  };
}
