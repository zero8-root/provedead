import type { HttpRequest, HttpResponse, NextFn } from './router.js';

export function errorHandler(
  err: Error,
  req: HttpRequest,
  res: HttpResponse,
  next: NextFn
): void {
  res.statusCode = 500;
  res.body = JSON.stringify({ error: err.message, path: req.path });
}
