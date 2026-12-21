import {Logger, ValidationPipe, type INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import type {Express} from 'express';
import {AppModule} from './app.module';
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

interface RouteInfo {
  method: string;
  path: string;
}

interface ExpressLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
  };
}

interface ExpressWithRouter extends Express {
  router?: {stack?: ExpressLayer[]};
  _router?: {stack?: ExpressLayer[]};
}

/**
 * Logs all registered HTTP routes to the console in a table format and warns
 * if any duplicate routes are detected (which would be silently shadowed by Express).
 *
 * @param app - Initialized NestJS application instance.
 */
function logRegisteredRoutes(app: INestApplication): void {
  const logger = new Logger('RouterExplorer');
  const expressApp = app.getHttpAdapter().getInstance<ExpressWithRouter>();

  // Express 5 stores routes in `router.stack`, while Express 4 uses `_router.stack`
  const router = expressApp.router ?? expressApp._router;
  if (!router?.stack) {
    return;
  }

  const routes: RouteInfo[] = [];

  for (const layer of router.stack) {
    if (!layer.route) {
      continue;
    }

    const {path, methods} = layer.route;
    const activeMethods = Object.keys(methods)
      .filter(method => methods[method])
      .map(method => method.toUpperCase());

    for (const method of activeMethods) {
      routes.push({method, path});
    }
  }

  // Detect duplicate `METHOD /path` pairs across controllers
  const seenRoutes = new Set<string>();
  for (const route of routes) {
    const routeKey = `${route.method} ${route.path}`;
    if (seenRoutes.has(routeKey)) {
      logger.warn(`Duplicate route detected: ${routeKey} (will be shadowed)`);
    }
    seenRoutes.add(routeKey);
  }

  console.table(routes);
}

async function bootstrap() {
  // Enable `rawBody` to preserve the unparsed request buffer (required for verifying payment gateway webhook signatures)
  const app = await NestFactory.create(AppModule, {rawBody: true});

  /**
   * Enable global DTO validation via NestJS's built-in `ValidationPipe`.
   * Note: `class-validator` and `class-transformer` do not need to be imported here—
   * `ValidationPipe` dynamically loads them under the hood and reads the validation
   * metadata attached by decorators inside individual DTO classes.
   *
   * - `whitelist: true` strips any properties not explicitly defined in the DTO.
   * - `transform: true` instantiates the DTO class from plain JSON and applies `@Type()` coercions.
   */
  app.useGlobalPipes(new ValidationPipe({transform: true, whitelist: true}));

  // Configure Express `trust proxy` to accurately resolve client IPs behind reverse proxies (e.g., Nginx, Cloudflare)
  app
    .getHttpAdapter()
    .getInstance<Express>()
    .set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));

  await app.listen(process.env.PORT ?? 3000);

  // Print the route table on startup outside of production for easier debugging
  if (process.env.NODE_ENV !== 'production') {
    logRegisteredRoutes(app);
  }
}

void bootstrap();
