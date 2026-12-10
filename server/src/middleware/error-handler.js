export function errorHandler(err, _req, res, _next) {
  const status = Number(err.statusCode || err.status || 500);
  if (process.env.NODE_ENV !== 'production' && (process.env.NODE_ENV !== 'test' || status >= 500)) {
    console.error(err);
  }
  res.status(status).json({
    success: false,
    message: status >= 500 && process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    ...(Array.isArray(err.errors) ? { errors: err.errors } : {}),
    ...(process.env.NODE_ENV !== 'production' ? { stack: err.stack } : {})
  });
}