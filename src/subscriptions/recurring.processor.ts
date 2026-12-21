import {Injectable, OnModuleDestroy, OnModuleInit} from '@nestjs/common';
import {Job, Queue, Worker} from 'bullmq';
import Redis from 'ioredis';
import {PaymentStatus, Prisma} from '../generated/prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {YooKassaProvider} from '../payments/yookassa.provider';
import {NotificationsService} from './notifications.service';

const connection = {
  url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  maxRetriesPerRequest: null as null,
};

interface RecurringChargeJobData {
  subscriptionId: string;
  attempt: number;
}

/**
 * Background worker responsible for processing recurring subscription charges via BullMQ and YooKassa.
 *
 * How it works (Self-Rescheduling Loop):
 * - Instead of relying on a periodic database cron scanner, this processor implements recurring billing
 *   as a chain of single delayed jobs in Redis.
 * - When a subscription is created, an initial immediate charge job is enqueued via `schedule()`.
 * - Upon each successful charge, the worker advances `nextChargeAt` in PostgreSQL and schedules
 *   the next delayed job `intervalDays` into the future, continuing the cycle as long as both
 *   the subscription and payment method remain active.
 * - On `insufficient_funds` failures, it executes a dunning retry loop (up to 3 attempts spaced
 *   24 hours apart) before marking the charge as failed.
 */
@Injectable()
export class RecurringProcessor implements OnModuleInit, OnModuleDestroy {
  private queue!: Queue<RecurringChargeJobData>;
  private worker!: Worker<RecurringChargeJobData>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: YooKassaProvider,
    private readonly notifications: NotificationsService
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
    this.queue = new Queue<RecurringChargeJobData>('recurring-charges', {
      connection: new Redis(connection.url, {maxRetriesPerRequest: null}),
    });

    this.worker = new Worker<RecurringChargeJobData>(
      'recurring-charges',
      job => this.charge(job),
      {connection: new Redis(connection.url, {maxRetriesPerRequest: null})}
    );
  }

  /**
   * Enqueues a recurring charge job in BullMQ.
   *
   * Why `cycleTimestamp` is optional on initial creation (e.g., from `SubscriptionsController`),
   * but required for scheduled cycles and dunning retries:
   * - On initial subscription creation, the subscription row has just been inserted (`nextChargeAt = now()`),
   *   so there is no prior job in the queue to collide with; omitting `cycleTimestamp` lets BullMQ
   *   auto-generate a unique `jobId` without requiring the controller to return/pass the DB timestamp.
   * - For subsequent billing cycles and dunning retries (inside `catch`), `cycleTimestamp` is passed
   *   (`subscription.nextChargeAt.getTime()`) to build a deterministic `jobId` scoped to the billing
   *   cycle and `attempt` number.
   * - BullMQ deduplicates jobs by `jobId` as long as a job with the same ID remains in Redis
   *   (including `completed`/`failed` sets retained via `removeOnComplete: 1000`). This prevents
   *   duplicate jobs for the same cycle/attempt from being enqueued, while still allowing
   *   subsequent attempts (`attempt + 1`) or future cycles (new `cycleTimestamp`) to be scheduled.
   */
  async schedule(
    subscriptionId: string,
    delayMs = 0,
    attempt = 0,
    cycleTimestamp?: number
  ) {
    const jobId = cycleTimestamp
      ? `sub-${subscriptionId}-${cycleTimestamp}-attempt-${attempt}`
      : undefined;

    await this.queue.add(
      'charge',
      {subscriptionId, attempt},
      {
        ...(jobId ? {jobId} : {}),
        delay: delayMs,
        // Disable BullMQ's built-in retries: automatic retries would reuse the same `jobId`
        // and fire unconditionally on any error (at BullMQ's own backoff schedule).
        // Instead, we handle retries manually in `charge()`'s catch block by scheduling
        // a brand-new delayed job (+24h) exclusively for `insufficient_funds` failures.
        attempts: 1,
        removeOnComplete: 1000,
        removeOnFail: 1000,
      }
    );
  }

  /**
   * Handles failed recurring charges both synchronously (from `charge()`'s `catch` block)
   * and asynchronously (from `PaymentsService.handleWebhook` when a `pending` payment transitions to `canceled`).
   */
  async handleChargeFailure(
    subscriptionId: string,
    attempt: number,
    options: {reason?: string; errorMessage?: string; nextChargeAt?: Date}
  ) {
    const insufficient =
      options.reason === 'insufficient_funds' ||
      /insufficient.?funds/i.test(options.errorMessage ?? '');

    if (insufficient && attempt < 3) {
      let cycleDate = options.nextChargeAt;
      if (!cycleDate) {
        const sub = await this.prisma.subscription.findFirst({
          where: {id: subscriptionId, active: true},
          select: {nextChargeAt: true},
        });
        if (!sub) return;
        cycleDate = sub.nextChargeAt;
      }

      const retryDelayMs = 24 * 60 * 60 * 1000;

      // `retryDelayMs` sets the 24h delay timer; `cycleDate.getTime()`
      // keeps `jobId` anchored to the unpaid billing cycle for deduplication
      await this.schedule(
        subscriptionId,
        retryDelayMs,
        attempt + 1,
        cycleDate.getTime()
      );

      await this.notifications.send('subscription.dunning.retry_scheduled', {
        subscriptionId,
        attempt: attempt + 1,
        retryAt: new Date(Date.now() + retryDelayMs).toISOString(),
      });
    } else {
      await this.notifications.send('subscription.charge.failed', {
        subscriptionId,
        attempt,
        error: options.errorMessage ?? options.reason ?? 'Payment canceled',
      });
    }
  }

  private async charge(job: Job<RecurringChargeJobData>) {
    const {subscriptionId, attempt} = job.data;

    // 1. Fetch active subscription details along with its active payment method.
    // The `active: true` checks act as a safeguard against charging subscriptions or cards
    // that were canceled/deactivated after this delayed BullMQ job was originally scheduled.
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        id: subscriptionId,
        active: true,
        paymentMethod: {
          active: true,
        },
      },
      include: {
        paymentMethod: {
          select: {
            providerMethodId: true,
            customerEmail: true,
            customerPhone: true,
          },
        },
      },
    });

    // Gracefully exit if the subscription/payment method no longer exists or was deactivated,
    // marking the BullMQ job as completed without triggering unnecessary retries.
    if (!subscription) {
      return;
    }

    /**
     * Generate a deterministic idempotency key scoped to the business billing cycle (`nextChargeAt`)
     * and the retry attempt number.
     *
     * Previous implementation:
     *   `const chargeKey = \`sub:${subscription.id}:${job.id}\`;`
     *
     * Why it was changed:
     * - Technical vs. Business identity: `job.id` is an internal BullMQ queue identifier. While it
     *   protects against retries of the exact same BullMQ job, it fails if two separate jobs are
     *   accidentally enqueued for the same billing period (e.g., via manual re-trigger, race condition,
     *   or queue recovery). Two different `job.id`s would produce two distinct `chargeKey`s, causing
     *   YooKassa to treat them as separate payments and double-charge the customer.
     * - Cycle-based deduplication: Tying the key to `subscription.nextChargeAt.toISOString()` guarantees
     *   that any duplicate job running for the same scheduled billing cycle generates the exact same
     *   `chargeKey`, so both PostgreSQL (`upsert`) and YooKassa (`Idempotence-Key`) reject the duplicate.
     * - Attempt suffix (`attempt-${attempt}`): Because `nextChargeAt` is not advanced when a payment
     *   fails (e.g., `insufficient_funds`), including `attempt` ensures that legitimate dunning retries
     *   scheduled 24 hours later receive a fresh idempotency key rather than colliding with the failed attempt.
     */
    const chargeKey = `sub:${subscription.id}:${subscription.nextChargeAt.toISOString()}:attempt-${attempt}`;

    // 2. Idempotently create a local payment record (equivalent to INSERT ... ON CONFLICT DO UPDATE).
    // If this job is retried with the same key, `update: {}` performs a no-op and returns the existing record ID.
    const localPayment = await this.prisma.payment.upsert({
      where: {idempotencyKey: chargeKey},
      update: {},
      create: {
        idempotencyKey: chargeKey,
        provider: 'yookassa',
        amount: subscription.amount,
        currency: subscription.currency,
        status: PaymentStatus.pending,
      },
      select: {id: true},
    });

    try {
      // 3. Log the outgoing charge request event for auditing
      await this.prisma.paymentEvent.create({
        data: {
          paymentId: localPayment.id,
          eventType: 'payment.recurring.request',
          rawPayload: {subscriptionId, attempt},
        },
      });

      const amountValue = (Number(subscription.amount) / 100).toFixed(2);
      const {paymentMethod} = subscription;

      // 4. Execute recurring charge request via YooKassa API
      const payment = await this.provider.chargeRecurring(
        paymentMethod.providerMethodId,
        {
          amount: {value: amountValue, currency: subscription.currency},
          description: `Подписка ${subscription.id}`,
          capture: true,
          // Merchant-scoped internal customer identifier (e.g., primary key from our `users`/`customers` table).
          // - Assigned once upon user registration/creation in our system and must remain immutable.
          // - Strictly isolated per merchant: it is NOT a global bank/government ID and differs across
          //   different stores or services, even for the same physical person.
          // - Required by YooKassa to verify that `providerMethodId` (the saved card token) actually
          //   belongs to this specific customer within our store's registry and to assist anti-fraud checks.
          merchant_customer_id: subscription.customerId,
          // Add metadata so that the YooKassa webhook knows which subscription to renew::
          metadata: {
            subscription_id: subscription.id,
            attempt: String(attempt),
          },
          receipt: {
            customer: {
              ...(paymentMethod.customerEmail
                ? {email: paymentMethod.customerEmail}
                : {}),
              ...(paymentMethod.customerPhone
                ? {phone: paymentMethod.customerPhone}
                : {}),
            },
            items: [
              {
                description: `Подписка ${subscription.id}`.slice(0, 128),
                quantity: '1',
                amount: {value: amountValue, currency: subscription.currency},
                // YooKassa VAT rate code required for 54-FZ fiscal receipts (defaults to `1` = No VAT / Без НДС;
                // e.g., 2 = 0%, 3 = 10%, 4 = 20%, 7 = 5%, 8 = 7%)
                vat_code: Number(process.env.DEFAULT_VAT_CODE ?? 1),
                payment_mode: 'full_payment',
                payment_subject: 'service',
              },
            ],
          },
        },
        chargeKey
      );

      // 5. Atomically update the local payment status and store the raw gateway response
      const [updated] = await this.prisma.$transaction([
        this.prisma.payment.updateMany({
          where: {
            id: localPayment.id,
            status: {not: PaymentStatus.succeeded},
          },
          data: {
            externalId: payment.id,
            status: payment.status as PaymentStatus,
          },
        }),
        this.prisma.paymentEvent.create({
          data: {
            paymentId: localPayment.id,
            eventType: 'payment.recurring.response',
            rawPayload: payment as unknown as Prisma.InputJsonValue,
          },
        }),
      ]);

      /**
       * 6. Handle the gateway payment outcome:
       * - On `succeeded`:
       *   1) Calculate the next billing timestamp (`86_400_000` ms = 24 hours in milliseconds).
       *   2) Persist the new `nextChargeAt` date in PostgreSQL so the billing cycle advances.
       *   3) Enqueue the next delayed BullMQ job (`attempt = 0`) scoped to `nextChargeAt.getTime()`
       *      to continue the self-rescheduling subscription loop.
       *   4) Notify the customer/system of the successful renewal.
       * - On `insufficient_funds`:
       *   Throw a tagged error to delegate execution to the `catch` block, which triggers
       *   the 24-hour dunning retry schedule instead of treating it as a fatal failure.
       * - Note: If `payment.status` is `pending` / `waiting_for_capture`, neither branch runs;
       *   finalization should be handled asynchronously via YooKassa webhooks (`payment.succeeded`).
       */
      if (payment.status === PaymentStatus.succeeded && updated.count > 0) {
        const intervalMs = subscription.intervalDays * 86_400_000;
        const nextChargeAt = new Date(Date.now() + intervalMs);

        await this.prisma.subscription.update({
          where: {id: subscription.id},
          data: {nextChargeAt},
        });

        await this.schedule(
          subscription.id,
          intervalMs,
          0,
          nextChargeAt.getTime()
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
        await this.prisma.payment.update({
          where: {id: localPayment.id},
          data: {status: PaymentStatus.canceled},
        });
      }

      await this.prisma.paymentEvent.create({
        data: {
          paymentId: localPayment.id,
          eventType: 'payment.recurring.failure',
          rawPayload: {
            code: error.code ?? null,
            message: error.message ?? 'Unknown error',
          },
        },
      });

      const reason =
        error.code === 'insufficient_funds'
          ? 'insufficient_funds'
          : error.providerResponse?.cancellation_details?.reason;

      await this.handleChargeFailure(subscription.id, attempt, {
        reason,
        errorMessage: error.message,
        nextChargeAt: subscription.nextChargeAt,
      });
    }
  }

  /**
   * Gracefully shuts down the BullMQ worker and queue on module teardown,
   * waiting for active jobs to finish before closing Redis connections.
   */
  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
