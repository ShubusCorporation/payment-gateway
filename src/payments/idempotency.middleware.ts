import {Injectable, NestMiddleware} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {Request, Response, NextFunction} from 'express';

@Injectable()
export class IdempotencyMiddleware implements NestMiddleware {
  use(
    req: Request & {idempotencyKey?: string},
    _res: Response,
    next: NextFunction
  ) {
    const key = req.header('Idempotency-Key')?.trim();
    if (req.method === 'POST' && req.path.startsWith('/payments') && !key) {
      _res
        .status(400)
        .json({
          statusCode: 400,
          message: 'Требуется заголовок Idempotency-Key',
        });
      return;
    }
    if (key) {
      if (key.length > 255) {
        _res
          .status(400)
          .json({
            statusCode: 400,
            message: 'Idempotency-Key длиннее 255 символов',
          });
        return;
      }
      req.idempotencyKey = key;
    } else req.idempotencyKey = randomUUID();
    next();
  }
}
