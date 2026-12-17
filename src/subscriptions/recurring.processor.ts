import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { YooKassaProvider } from '../payments/yookassa.provider';
import { NotificationsService } from './notifications.service';

const connection = {
  url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  maxRetriesPerRequest: null as null,
};

@Injectable()
export class RecurringProcessor implements OnModuleInit, OnModuleDestroy {
  private queue!: Queue;
  private worker!: Worker;
  private readonly db = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  constructor(
    private readonly provider: YooKassaProvider,
    private readonly notifications: NotificationsService,
  ) {}

   /**
   * Initializes the BullMQ queue and background worker automatically when the NestJS module starts.
   *
   * Execution & Lifecycle Notes:
   * - `onModuleInit()` is invoked automatically by NestJS during application bootstrap (`app.listen()`).
   * - Instantiating `new Worker(...)` starts polling the `'recurring-charges'` Redis queue immediately
   *   because BullMQ sets `autorun: true` by default (no explicit `.run()` call is required).
   * - Storing the instance in `this.worker` prevents garbage collection and allows graceful shutdown
   *   via `this.worker.close()` inside `onModuleDestroy()`, ensuring in-flight charges complete before exit.
   * - Architecture caveat: The worker runs in the same Node.js process as the HTTP server. For high-load
   *   production environments, consider moving the worker to a standalone background process/container.
   */
  async onModuleInit() {
    this.queue = new Queue('recurring-charges', {
      connection: new Redis(connection.url, { maxRetriesPerRequest: null }),
    });
    this.worker = new Worker('recurring-charges', (job) => this.charge(job), {
      connection: new Redis(connection.url, { maxRetriesPerRequest: null }),
    });
  }

  async schedule(subscriptionId: string, delayMs = 0, attempt = 0) {
    await this.queue.add(
      'charge',
      { subscriptionId, attempt },
      {
        delay: delayMs,
        attempts: 1,
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    );
  }

  private async charge(job: Job<{ subscriptionId: string; attempt: number }>) {
    const { subscriptionId, attempt } = job.data;

    // Fetch active subscription details along with its active payment method.
    // The `active = true` checks act as a safeguard against charging subscriptions or cards
    // that were canceled/deactivated after this delayed BullMQ job was originally scheduled.
    const result = await this.db.query(
      `
      SELECT
        s.id,
        s.customer_id,
        s.amount,
        s.currency,
        s.interval_days,
        s.payment_method_id,
        pm.provider_method_id,
        pm.customer_email,
        pm.customer_phone
      FROM subscriptions s
      JOIN payment_methods pm ON pm.id = s.payment_method_id
      WHERE s.id = $1
        AND s.active = true
        AND pm.active = true
      `,
      [subscriptionId],
    );

    if (!result.rowCount) {
      return;
    }

    const subscription = result.rows[0];
    const chargeKey = `sub:${subscription.id}:${job.id}`;

    const localPaymentId = (
      await this.db.query(
        `
        INSERT INTO payments (
          id,
          idempotency_key,
          provider,
          amount,
          currency,
          status
        )
        VALUES (
          gen_random_uuid(),
          $1,
          'yookassa',
          $2,
          $3,
          'pending'
        )
        ON CONFLICT (idempotency_key)
        DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
        RETURNING id
        `,
        [chargeKey, String(subscription.amount), subscription.currency],
      )
    ).rows[0].id;

    try {
      await this.db.query(
        `
        INSERT INTO payment_events (
          id,
          payment_id,
          event_type,
          raw_payload
        )
        VALUES (
          gen_random_uuid(),
          $1,
          $2,
          $3
        )
        `,
        [localPaymentId, 'payment.recurring.request', { subscriptionId, attempt }],
      );

      const payment = await this.provider.chargeRecurring(
        subscription.provider_method_id,
        {
          amount: {
            value: (Number(subscription.amount) / 100).toFixed(2),
            currency: subscription.currency,
          },
          description: `Подписка ${subscription.id}`,
          capture: true,
          merchant_customer_id: subscription.customer_id,
          receipt: {
            customer: {
              ...(subscription.customer_email
                ? { email: subscription.customer_email }
                : {}),
              ...(subscription.customer_phone
                ? { phone: subscription.customer_phone }
                : {}),
            },
            items: [
              {
                description: `Подписка ${subscription.id}`.slice(0, 128),
                quantity: '1',
                amount: {
                  value: (Number(subscription.amount) / 100).toFixed(2),
                  currency: subscription.currency,
                },
                vat_code: Number(process.env.DEFAULT_VAT_CODE ?? 1),
                payment_mode: 'full_payment',
                payment_subject: 'service',
              },
            ],
          },
        },
        chargeKey,
      );

      await this.db.query(
        `
        UPDATE payments
        SET external_id = $1,
            status = $2,
            updated_at = now()
        WHERE id = $3
        `,
        [payment.id, payment.status, localPaymentId],
      );

      await this.db.query(
        `
        INSERT INTO payment_events (
          id,
          payment_id,
          event_type,
          raw_payload
        )
        VALUES (
          gen_random_uuid(),
          $1,
          $2,
          $3
        )
        `,
        [localPaymentId, 'payment.recurring.response', payment],
      );

      if (payment.status === 'succeeded') {
        await this.db.query(
          `
          UPDATE subscriptions
          SET next_charge_at = now() + ($1::text || ' days')::interval,
              updated_at = now()
          WHERE id = $2
          `,
          [subscription.interval_days, subscription.id],
        );

        await this.schedule(
          subscription.id,
          Number(subscription.interval_days) * 86400000,
        );

        await this.notifications.send('subscription.charge.succeeded', {
          subscriptionId,
          paymentId: payment.id,
        });
      } else if (
        payment.cancellation_details?.reason === 'insufficient_funds'
      ) {
        throw Object.assign(new Error('Недостаточно средств'), {
          code: 'insufficient_funds',
        });
      }
    } catch (error: any) {
      if (error.providerResponse?.status === 'canceled') {
        await this.db.query(
          `
          UPDATE payments
          SET status = 'canceled',
              updated_at = now()
          WHERE id = $1
          `,
          [localPaymentId],
        );
      }

      await this.db.query(
        `
        INSERT INTO payment_events (
          id,
          payment_id,
          event_type,
          raw_payload
        )
        VALUES (
          gen_random_uuid(),
          $1,
          $2,
          $3
        )
        `,
        [
          localPaymentId,
          'payment.recurring.failure',
          { code: error.code ?? null, message: error.message },
        ],
      );

      const insufficient =
        error.code === 'insufficient_funds' ||
        error.providerResponse?.cancellation_details?.reason ===
          'insufficient_funds' ||
        /insufficient.?funds/i.test(error.message ?? '');

      if (insufficient && attempt < 3) {
        await this.schedule(subscription.id, 24 * 60 * 60 * 1000, attempt + 1);
        await this.notifications.send('subscription.dunning.retry_scheduled', {
          subscriptionId,
          attempt: attempt + 1,
          retryAt: new Date(Date.now() + 86400000).toISOString(),
        });
      } else {
        await this.notifications.send('subscription.charge.failed', {
          subscriptionId,
          attempt,
          error: error.message,
        });
      }
    }
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
    await this.db.end();
  }
}
