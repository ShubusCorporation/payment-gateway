import {IdempotencyMiddleware} from './idempotency.middleware';

describe('IdempotencyMiddleware', () => {
  let middleware: IdempotencyMiddleware;
  let response: any;
  let next: jest.Mock;

  beforeEach(() => {
    middleware = new IdempotencyMiddleware();
    response = {status: jest.fn().mockReturnThis(), json: jest.fn()};
    next = jest.fn();
  });

  it('rejects payment creation without an Idempotency-Key', () => {
    const req: any = {
      method: 'POST',
      path: '/payments',
      header: () => undefined,
    };
    middleware.use(req, response, next);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('trims and attaches the supplied key', () => {
    const req: any = {
      method: 'POST',
      path: '/payments',
      header: () => '  request-123  ',
    };
    middleware.use(req, response, next);
    expect(req.idempotencyKey).toBe('request-123');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('rejects keys longer than 255 characters', () => {
    const req: any = {
      method: 'POST',
      path: '/payments/links',
      header: () => 'x'.repeat(256),
    };
    middleware.use(req, response, next);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows webhook requests without a caller key and assigns an internal key', () => {
    const req: any = {
      method: 'POST',
      path: '/webhooks/yookassa',
      header: () => undefined,
    };
    middleware.use(req, response, next);
    expect(req.idempotencyKey).toEqual(expect.any(String));
    expect(next).toHaveBeenCalledTimes(1);
  });
});
