import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import 'dotenv/config';

// Extend the global BigInt interface so TypeScript recognizes `toJSON` without `as any`
declare global {
  interface BigInt {
    toJSON(): string;
  }
}

/**
 * Polyfill `BigInt.prototype.toJSON` for NestJS HTTP responses.
 * By default, `JSON.stringify` throws a `TypeError` when serializing `BigInt` values
 * (commonly returned by PostgreSQL drivers like `pg` for `BIGINT` columns).
 */
BigInt.prototype.toJSON = function (this: bigint) {
  return this.toString();
};

async function bootstrap() {
  // Enable `rawBody` to preserve the unparsed request buffer (required for verifying payment gateway webhook signatures)
  const app = await NestFactory.create(AppModule, { rawBody: true });

  /**
   * Enable global DTO validation via NestJS's built-in `ValidationPipe`.
   * Note: `class-validator` and `class-transformer` do not need to be imported here—
   * `ValidationPipe` dynamically loads them under the hood and reads the validation
   * metadata attached by decorators inside individual DTO classes.
   *
   * - `whitelist: true` strips any properties not explicitly defined in the DTO.
   * - `transform: true` instantiates the DTO class from plain JSON and applies `@Type()` coercions.
   */
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

  // Configure Express `trust proxy` to accurately resolve client IPs behind reverse proxies (e.g., Nginx, Cloudflare)
  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
