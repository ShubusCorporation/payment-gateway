import {
  BadRequestException,
  Body,
  Controller,
  OnModuleDestroy,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { CreateSubscriptionDto } from '../dto/create-subscription.dto';
import { RecurringProcessor } from './recurring.processor';

@Controller('subscriptions')
export class SubscriptionsController implements OnModuleDestroy {
  private readonly db = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  constructor(private readonly recurring: RecurringProcessor) {}

  async onModuleDestroy() {
    await this.db.end();
  }

  /**
   * Creates a new recurring subscription for a customer and schedules the initial charge immediately.
   *
   * **How it works under the hood (Atomic Validation & Creation):**
   * Instead of running two separate queries (`SELECT` to validate, then `INSERT` to create),
   * this method uses an atomic `INSERT INTO ... SELECT` pattern. This prevents race conditions
   * (e.g., if a user deletes their payment method mid-request) and saves a database round-trip.
   *
   * **Payment Method Binding:**
   * - `body.paymentMethodId` corresponds to `provider_method_id`—an external token issued by the
   *   payment gateway (e.g., Stripe, YooKassa) representing a **specific saved payment instrument**
   *   (a particular bank card, SBP bank account, or wallet) belonging to this exact customer.
   * - The query verifies that this specific instrument is already saved in `payment_methods`,
   *   belongs to `body.customerId`, and has `active = true`.
   * - If found, its internal primary key (`id`) is resolved and stored as `payment_method_id`
   *   in the `subscriptions` table. If not found, 0 rows are inserted and a `400 Bad Request` is thrown.
   *
   * @param body - Validated subscription creation payload.
   * @returns Created subscription identifier and its initial `'active'` status.
   * @throws {BadRequestException} If the payment method does not exist, belongs to another customer, or is inactive.
   */
  @Post()
  async create(@Body() body: CreateSubscriptionDto) {
    const id = randomUUID();

    // Also typed query result <{ id: string }> instead of any
    const inserted = await this.db.query<{ id: string }>(
      `
      INSERT INTO subscriptions (
        id,
        customer_id,
        payment_method_id,
        amount,
        currency,
        interval_days,
        next_charge_at
      )
      SELECT
        $1,
        $2,
        id,
        $4,
        'RUB',
        $5,
        now()
      FROM payment_methods
      WHERE provider_method_id = $3
        AND customer_id = $2
        AND active = true
      RETURNING id
      `,
      [
        id,
        body.customerId,
        body.paymentMethodId,
        Math.round(body.amount * 100),
        body.intervalDays,
      ],
    );

    if (!inserted.rowCount) {
      throw new BadRequestException(
        'Способ оплаты не найден для клиента или не активен',
      );
    }

    await this.recurring.schedule(id);

    return { id, status: 'active' };
  }
}
