/**
 * @fileoverview Payment and YooKassa Webhook Controllers.
 *
 * ### NestJS Decorators Cheat Sheet (Used in this file):
 * - `@Controller(prefix)` — Marks a class as an HTTP controller and defines the base route prefix for all its handlers.
 * - `@Post(path?)` / `@Get(path?)` — Maps a class method to an HTTP `POST` or `GET` request at the specified sub-path (or controller root if omitted).
 * - `@Body(property?)` — Extracts the parsed request payload (JSON). If a `property` name is passed, extracts only that specific field.
 * - `@Param(name)` — Extracts a dynamic route parameter from the URL path (e.g., `:id` in `/payments/:id`).
 * - `@Headers(name)` — Retrieves the value of a specific HTTP header from the incoming request (e.g., `idempotency-key`).
 * - `@Req()` — Injects the underlying platform request object (Express `Request`) to access custom properties added by middlewares/guards (e.g., `idempotencyKey`, `rawBody`).
 */

import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { PaymentsService } from './payments.service';

/**
 * Extended Express Request interface including custom properties
 * populated by upstream middlewares or guards.
 */
interface CustomRequest extends Request {
  idempotencyKey?: string;
  rawBody?: Buffer;
}

/**
 * Controller handling payment creation, captures, refunds, and status lookups.
 * Base route: /payments
 */
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Creates a new payment intended for an embedded widget flow.
   * POST /payments
   *
   * @param body Payload containing payment details.
   * @param req HTTP request object containing the idempotencyKey.
   * @returns The newly created payment object.
   */
  @Post()
  create(@Body() body: any, @Req() req: CustomRequest) {
    return this.payments.create(body, req.idempotencyKey!, 'widget');
  }

  /**
   * Creates a new payment with a hosted payment link.
   * POST /payments/links
   *
   * @param body Payload containing payment link details.
   * @param req HTTP request object containing the idempotencyKey.
   * @returns The newly created payment object with a redirect URL.
   */
  @Post('links')
  createLink(@Body() body: any, @Req() req: CustomRequest) {
    // TODO: Replace @Req() with a custom @IdempotencyKey() param decorator to decouple from Express Request
    return this.payments.create(body, req.idempotencyKey!, 'link');
  }

  /**
   * Captures (confirms) a previously authorized two-stage payment.
   * POST /payments/:id/capture
   *
   * @param id Unique identifier of the payment.
   * @param key Optional idempotency key from the request headers.
   * @returns The updated payment object after capture.
   */
  @Post(':id/capture')
  capture(
    @Param('id') id: string,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.payments.capture(id, key ?? `capture:${id}`);
  }

  /**
   * Initiates a full or partial refund for a completed payment.
   * POST /payments/:id/refunds
   *
   * @param id Unique identifier of the payment.
   * @param amount Monetary amount to refund.
   * @param key Optional idempotency key from the request headers.
   * @returns The created refund object.
   */
  @Post(':id/refunds')
  refund(
    @Param('id') id: string,
    @Body('amount') amount: number,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.payments.refund(id, amount, key ?? `refund:${id}:${amount}`);
  }

  /**
   * Retrieves the current details and status of a payment by its ID.
   * GET /payments/:id
   *
   * @param id Unique identifier of the payment.
   * @returns The payment details.
   */
  @Get(':id')
  get(@Param('id') id: string) {
    return this.payments.getPayment(id);
  }
}

/**
 * Controller for receiving and processing asynchronous webhook events from YooKassa.
 * Base route: /webhooks/yookassa
 */
@Controller('webhooks/yookassa')
export class YooKassaWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Processes incoming payment status notifications from YooKassa.
   * POST /webhooks/yookassa
   *
   * @param body Parsed JSON webhook payload.
   * @param req HTTP request object containing rawBody for signature verification.
   * @returns Processing result from the payments service.
   */
  @Post()
  receive(@Body() body: any, @Req() req: CustomRequest) {
    const rawPayload = req.rawBody?.toString('utf8') ?? JSON.stringify(body);
    return this.payments.handleWebhook(body, rawPayload);
  }
}
