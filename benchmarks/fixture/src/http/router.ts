export type HttpRequest = { path: string };
export type HttpResponse = { statusCode: number; body: string };
export type NextFn = (err?: Error) => void;
export type NormalMiddleware = (req: HttpRequest, res: HttpResponse, next: NextFn) => void;
export type ErrorMiddleware = (err: Error, req: HttpRequest, res: HttpResponse, next: NextFn) => void;
export type AnyMiddleware = NormalMiddleware | ErrorMiddleware;

export function runMiddlewareStack(
  stack: AnyMiddleware[],
  req: HttpRequest,
  res: HttpResponse
): HttpResponse {
  let currentError: Error | undefined;

  for (const fn of stack) {
    const isErrorHandler = fn.length === 4;
    if (currentError && isErrorHandler) {
      let nextErr: Error | undefined;
      (fn as ErrorMiddleware)(currentError, req, res, (err?: Error) => {
        nextErr = err;
      });
      currentError = nextErr;
    } else if (!currentError && !isErrorHandler) {
      (fn as NormalMiddleware)(req, res, (err?: Error) => {
        if (err) currentError = err;
      });
    }
  }

  if (currentError) {
    throw currentError;
  }

  return res;
}
