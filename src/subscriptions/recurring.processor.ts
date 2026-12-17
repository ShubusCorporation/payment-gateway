import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { PaymentStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { YooKassaProvider } from '../payments/yookassa.provider';
import { NotificationsService } from './notifications.service';

const connection = {
  url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  maxRetriesPerRequest: null as null,
};

interface RecurringChargeJobData {
  subscriptionId: string;
  attempt: number;
}

@Injectable()
export class RecurringProcessor implements OnModuleInit, OnModuleDestroy {
  private queue!: Queue<RecurringChargeJobData>;
  private worker!: Worker<RecurringChargeJobData>;

  constructor(
    private readonly prisma: PrismaService,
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
    this.queue = new Queue<RecurringChargeJobData>('recurring-charges', {
      connection: new Redis(connection.url, { maxRetriesPerRequest: null }),
    });

    this.worker = new Worker<RecurringChargeJobData>(
      'recurring-charges',
      (job) => this.charge(job),
      { connection: new Redis(connection.url, { maxRetriesPerRequest: null }) },
    );
  }

  async schedule(subscriptionId: string, delayMs = 0, attempt = 0) {
    await this.queue.add(
      'charge',
      { subscriptionId, attempt },
      { delay: delayMs, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 },
    );
  }

  private async charge(job: Job<RecurringChargeJobData>) {
    const { subscriptionId, attempt } = job.data;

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

    const chargeKey = `sub:${subscription.id}:${job.id}`;

    // 2. Idempotently create a local payment record (equivalent to INSERT ... ON CONFLICT DO UPDATE).
    // If this job is retried with the same key, `update: {}` performs a no-op and returns the existing record ID.
    const localPayment = await this.prisma.payment.upsert({
      where: { idempotencyKey: chargeKey },
      update: {},
      create: {
        idempotencyKey: chargeKey,
        provider: 'yookassa',
        amount: subscription.amount,
        currency: subscription.currency,
        status: PaymentStatus.pending,
      },
      select: { id: true },
    });

    try {
      // 3. Log the outgoing charge request event for auditing
      await this.prisma.paymentEvent.create({
        data: {
          paymentId: localPayment.id,
          eventType: 'payment.recurring.request',
          rawPayload: { subscriptionId, attempt },
        },
      });

      const amountValue = (Number(subscription.amount) / 100).toFixed(2);
      const { paymentMethod } = subscription;

      // 4. Execute recurring charge request via YooKassa API
      const payment = await this.provider.chargeRecurring(
        paymentMethod.providerMethodId,
        {
          amount: { value: amountValue, currency: subscription.currency },
          description: `Подписка ${subscription.id}`,
          capture: true,
          merchant_customer_id: subscription.customerId,
          receipt: {
            customer: {
              ...(paymentMethod.customerEmail ? { email: paymentMethod.customerEmail } : {}),
              ...(paymentMethod.customerPhone ? { phone: paymentMethod.customerPhone } : {}),
            },
            items: [
              {
                description: `Подписка ${subscription.id}`.slice(0, 128),
                quantity: '1',
                amount: { value: amountValue, currency: subscription.currency },
                vat_code: Number(process.env.DEFAULT_VAT_CODE ?? 1),
                payment_mode: 'full_payment',
                payment_subject: 'service',
              },
            ],
          },
        },
        chargeKey,
      );

      // 5. Atomically update the local payment status and store the raw gateway response
      await this.prisma.$transaction([
        this.prisma.payment.update({
          where: { id: localPayment.id },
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

      // 6. Handle payment outcome: advance billing cycle on success or trigger dunning on insufficient funds
      if (payment.status === PaymentStatus.succeeded) {
        const nextChargeAt = new Date(Date.now() + subscription.intervalDays * 86_400_000);

        await this.prisma.subscription.update({
          where: { id: subscription.id },
          data: { nextChargeAt },
        });

        await this.schedule(subscription.id, subscription.intervalDays * 86_400_000);
        await this.notifications.send('subscription.charge.succeeded', {
          subscriptionId,
          paymentId: payment.id,
        });
      } else if (payment.cancellation_details?.reason === 'insufficient_funds') {
        throw Object.assign(new Error('Недостаточно средств'), { code: 'insufficient_funds' });
      }
    } catch (error: any) {
      if (error.providerResponse?.status === 'canceled') {
        await this.prisma.payment.update({
          where: { id: localPayment.id },
          data: { status: PaymentStatus.canceled },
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

      const insufficient =
        error.code === 'insufficient_funds' ||
        error.providerResponse?.cancellation_details?.reason === 'insufficient_funds' ||
        /insufficient.?funds/i.test(error.message ?? '');

      if (insufficient && attempt < 3) {
        const retryDelayMs = 24 * 60 * 60 * 1000;
        await this.schedule(subscription.id, retryDelayMs, attempt + 1);
        await this.notifications.send('subscription.dunning.retry_scheduled', {
          subscriptionId,
          attempt: attempt + 1,
          retryAt: new Date(Date.now() + retryDelayMs).toISOString(),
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

  /**
   * Gracefully shuts down the BullMQ worker and queue on module teardown,
   * waiting for active jobs to finish before closing Redis connections.
   */
  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
