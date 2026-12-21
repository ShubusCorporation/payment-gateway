import {
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  Inject,
  forwardRef,
} from '@nestjs/common';
import {createHash, randomUUID} from 'node:crypto';
import Redis from 'ioredis';
import {Pool} from 'pg';
import {ReceiptAdapter, ReceiptItemInput} from './receipt.adapter';
import {YooKassaProvider} from './yookassa.provider';
import {PaymentRequest} from './payment-provider.interface';
import {RecurringProcessor} from '../subscriptions/recurring.processor';

@Injectable()
export class PaymentsService implements OnModuleDestroy {
  private readonly redis = new Redis(
    process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    {lazyConnect: true, maxRetriesPerRequest: 2}
  );
  private readonly db = new Pool({connectionString: process.env.DATABASE_URL});

  constructor(
    private readonly provider: YooKassaProvider,
    private readonly receipts: ReceiptAdapter,
    @Inject(forwardRef(() => RecurringProcessor))
    private readonly recurringProcessor: RecurringProcessor
  ) {}

  async onModuleDestroy() {
    if (this.redis.status === 'ready')
      await this.redis.quit().catch(() => undefined);
    else this.redis.disconnect();
    await this.db.end();
  }

  /**
   * Creates a new payment via the payment provider (YooKassa), handles idempotency
   * using Redis and PostgreSQL, validates receipt items, and logs payment events.
   *
   * @param {any} input - The payment creation payload containing amount, customerId, items, and optional metadata.
   * @param {string} idempotencyKey - Unique key to guarantee idempotent payment creation.
   * @param {'widget' | 'link'} [mode='widget'] - Payment confirmation mode (`'widget'` for embedded or `'link'` for redirect).
   * @returns {Promise<{ paymentId: string; providerPaymentId: string; status: string; amount: any; confirmationToken?: string; paymentUrl?: string }>} The created payment details and confirmation data.
   * @throws {ConflictException} If validation fails (invalid amount, missing `customerId`, mismatched receipt total), if the idempotency key is already used with a different payload, or if a request with the same key is currently in progress.
   */
  async create(
    input: any,
    idempotencyKey: string,
    mode: 'widget' | 'link' = 'widget'
  ) {
    const amount = Number(input.amount);

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      throw new ConflictException(
        'Сумма должна быть положительной и указана с точностью до копеек'
      );
    }

    if (!input.customerId) {
      throw new ConflictException('Требуется customerId');
    }

    const requestHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    const cacheKey = `idempotency:${idempotencyKey}`;

    await this.redis.connect().catch((e: any) => {
      if (!String(e.message).includes('already')) {
        throw e;
      }
    });

    const cached = await this.redis.get(cacheKey);

    if (cached) {
      const value = JSON.parse(cached);

      if (value.requestHash !== requestHash) {
        throw new ConflictException(
          'Ключ идемпотентности уже использован для другого запроса'
        );
      }

      if (value.response) {
        return value.response;
      }
    }

    const claim = await this.redis.set(
      `${cacheKey}:lock`,
      '1',
      'PX',
      30000,
      'NX'
    );

    if (!claim) {
      const existing = await this.db.query(
        'SELECT request_hash, response FROM idempotency_records WHERE idempotency_key = $1',
        [idempotencyKey]
      );

      if (existing.rowCount) {
        if (existing.rows[0].request_hash !== requestHash) {
          throw new ConflictException(
            'Ключ идемпотентности уже использован для другого запроса'
          );
        }

        if (existing.rows[0].response) {
          return existing.rows[0].response;
        }
      }

      throw new ConflictException('Запрос с этим ключом уже обрабатывается');
    }

    try {
      const reservation = await this.db.query(
        `INSERT INTO idempotency_records(idempotency_key, request_hash) VALUES ($1, $2)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING idempotency_key`,
        [idempotencyKey, requestHash]
      );

      if (!reservation.rowCount) {
        const existing = await this.db.query(
          'SELECT request_hash, response FROM idempotency_records WHERE idempotency_key = $1',
          [idempotencyKey]
        );

        if (existing.rows[0].request_hash !== requestHash) {
          throw new ConflictException(
            'Ключ идемпотентности уже использован для другого запроса'
          );
        }

        if (existing.rows[0].response) {
          return existing.rows[0].response;
        }
      }

      const receipt = this.receipts.build(input.items, {
        email: input.email,
        phone: input.phone,
      });
      const receiptTotal = input.items.reduce(
        (sum: number, item: ReceiptItemInput) =>
          sum + Math.round(item.amount * 100) * item.quantity,
        0
      );

      if (receiptTotal !== Math.round(amount * 100)) {
        throw new ConflictException(
          'Сумма позиций чека не совпадает с суммой платежа'
        );
      }

      const paymentId = randomUUID();
      const total = BigInt(Math.round(amount * 100));

      await this.db.query(
        `INSERT INTO payments(id, idempotency_key, provider, amount, currency, status) VALUES($1, $2, 'yookassa', $3, 'RUB', 'pending')
         ON CONFLICT(idempotency_key) DO NOTHING`,
        [paymentId, idempotencyKey, total.toString()]
      );

      const payment = await this.db.query(
        'SELECT id, external_id, status, amount, currency FROM payments WHERE idempotency_key = $1',
        [idempotencyKey]
      );
      const local = payment.rows[0];

      await this.db.query(
        'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
        [
          randomUUID(),
          local.id,
          'payment.create.request',
          JSON.stringify(input),
        ]
      );

      const providerRequest: PaymentRequest = {
        amount: {value: amount.toFixed(2), currency: 'RUB'},
        description: String(input.description ?? 'Оплата заказа').slice(0, 128),
        confirmation:
          mode === 'widget'
            ? {type: 'embedded'}
            : {
                type: 'redirect',
                return_url:
                  input.returnUrl ??
                  process.env.PAYMENT_RETURN_URL ??
                  'http://localhost:3000/payment/complete',
              },
        capture: true,
        save_payment_method: Boolean(input.savePaymentMethod),
        merchant_customer_id: String(input.customerId),
        receipt,
        metadata: {local_payment_id: local.id},
      };

      await this.db.query(
        'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
        [
          randomUUID(),
          local.id,
          'payment.provider.create.request',
          JSON.stringify(providerRequest),
        ]
      );

      const external = local.external_id
        ? await this.provider.getPayment(local.external_id)
        : await this.provider.createPayment(providerRequest, idempotencyKey);

      await this.db.query(
        'UPDATE payments SET external_id = $1, status = $2, updated_at = now() WHERE id = $3',
        [external.id, external.status, local.id]
      );

      await this.db.query(
        'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
        [
          randomUUID(),
          local.id,
          'payment.create.response',
          JSON.stringify(external),
        ]
      );

      const response = {
        paymentId: local.id,
        providerPaymentId: external.id,
        status: external.status,
        amount: external.amount,
        confirmationToken: external.confirmation?.confirmation_token,
        paymentUrl: external.confirmation?.confirmation_url,
      };

      await this.db.query(
        'UPDATE idempotency_records SET payment_id = $1, response = $2, updated_at = now() WHERE idempotency_key = $3',
        [local.id, response, idempotencyKey]
      );

      await this.redis.set(
        cacheKey,
        JSON.stringify({requestHash, response}),
        'EX',
        86400
      );

      return response;
    } finally {
      await this.redis.del(`${cacheKey}:lock`);
    }
  }

  async handleWebhook(body: any, rawPayload: string) {
    if (!(await this.provider.verifyWebhook(body))) {
      throw new ConflictException(
        'Webhook не прошел проверку статуса в ЮKassa'
      );
    }
    const object = body.object;
    const externalPaymentId = body.event.startsWith('refund.')
      ? object.payment_id
      : object.id;
    const client = await this.db.connect();

    let subscriptionToRenew: {
      id: string;
      intervalMs: number;
      nextChargeAt: Date;
    } | null = null;
    let failedCharge: {
      subscriptionId: string;
      attempt: number;
      reason?: string;
    } | null = null;

    try {
      await client.query('BEGIN');

      // Блокируем строку платежа и получаем его статус ДО прихода вебхука
      const found = await client.query(
        'SELECT id, status FROM payments WHERE external_id=$1 FOR UPDATE',
        [externalPaymentId]
      );
      if (!found.rowCount) throw new NotFoundException('Платеж не найден');

      const paymentId = found.rows[0].id;
      const previousStatus = found.rows[0].status;

      if (body.event.startsWith('payment.')) {
        await client.query(
          'UPDATE payments SET status=$1,updated_at=now() WHERE id=$2',
          [object.status, paymentId]
        );
      }

      await client.query(
        'INSERT INTO payment_events(id,payment_id,event_type,raw_payload) VALUES($1,$2,$3,$4::jsonb)',
        [randomUUID(), paymentId, body.event, rawPayload]
      );

      // Сохранение карты при первой оплате (ваш существующий код)
      if (
        object.status === 'succeeded' &&
        object.payment_method?.id &&
        object.payment_method?.saved
      ) {
        const requestEvent = await client.query(
          `SELECT raw_payload FROM payment_events WHERE payment_id=$1 AND event_type='payment.create.request' ORDER BY created_at DESC LIMIT 1`,
          [paymentId]
        );
        const requestPayload = requestEvent.rows[0]?.raw_payload ?? {};
        const contact = requestPayload.receipt?.customer ?? {};
        await client.query(
          `INSERT INTO payment_methods(customer_id,provider,provider_method_id,card_last4,customer_email,customer_phone,active)
           VALUES($1,'yookassa',$2,$3,$4,$5,true) ON CONFLICT(provider_method_id) DO NOTHING`,
          [
            String(object.merchant_customer_id ?? ''),
            object.payment_method.id,
            object.payment_method.card?.last4 ?? null,
            contact.email ?? null,
            contact.phone ?? null,
          ]
        );
      }

      /**
       * Asynchronous Recurring Subscription Finalization (Webhook Fallback):
       *
       * Why this is needed:
       * - When `RecurringProcessor` initiates an auto-charge via `chargeRecurring()`, YooKassa may respond
       *   synchronously with `pending` instead of an immediate `succeeded` or `canceled` status.
       * - In that case, the BullMQ worker exits without advancing `nextChargeAt` or scheduling retries,
       *   delegating finalization to this webhook handler.
       *
       * Concurrency & Idempotency Guarantees:
       * - `SELECT ... FOR UPDATE` on `payments` serializes concurrent execution if YooKassa delivers the
       *   webhook at the exact same millisecond that `RecurringProcessor` receives its HTTP response.
       * - Checking `previousStatus !== 'succeeded'` ensures the subscription is renewed and the next
       *   BullMQ job is scheduled strictly once—even if the synchronous worker already finalized the cycle
       *   or if YooKassa retries the same webhook multiple times.
       * - Similarly, checking `previousStatus === 'pending'` on `canceled` events prevents duplicate dunning
       *   retries when `RecurringProcessor` has already handled a synchronous cancellation in its `catch` block.
       * - All BullMQ scheduling calls (`schedule` / `handleChargeFailure`) are deferred until AFTER `COMMIT`
       *   so Redis never receives jobs for rolled-back database transactions.
       */

      // 1. Асинхронный успех рекуррентного платежа (был pending -> стал succeeded)
      const subscriptionId = object.metadata?.subscription_id;
      if (
        subscriptionId &&
        previousStatus !== 'succeeded' &&
        object.status === 'succeeded'
      ) {
        // Explicitly cast `$1::uuid` because `subscriptionId` arrives from gateway metadata as a plain string,
        // while `subscriptions.id` is defined as `@db.Uuid` in PostgreSQL.
        const subRes = await client.query(
          'SELECT id, interval_days FROM subscriptions WHERE id=$1::uuid AND active=true FOR UPDATE',
          [subscriptionId]
        );

        if (subRes.rowCount) {
          const intervalMs = Number(subRes.rows[0].interval_days) * 86_400_000;
          const nextChargeAt = new Date(Date.now() + intervalMs);

          await client.query(
            'UPDATE subscriptions SET next_charge_at=$1, updated_at=now() WHERE id=$2::uuid',
            [nextChargeAt, subscriptionId]
          );

          subscriptionToRenew = {id: subscriptionId, intervalMs, nextChargeAt};
        }
      }

      // 2. Асинхронный отказ рекуррентного платежа (был pending -> стал canceled)
      if (
        subscriptionId &&
        previousStatus === 'pending' &&
        object.status === 'canceled'
      ) {
        failedCharge = {
          subscriptionId,
          attempt: Number(object.metadata?.attempt ?? 0),
          reason: object.cancellation_details?.reason,
        };
      }

      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    // Планируем задачи в BullMQ строго после успешного COMMIT в БД
    if (subscriptionToRenew) {
      await this.recurringProcessor.schedule(
        subscriptionToRenew.id,
        subscriptionToRenew.intervalMs,
        0,
        subscriptionToRenew.nextChargeAt.getTime()
      );
    }

    if (failedCharge) {
      await this.recurringProcessor.handleChargeFailure(
        failedCharge.subscriptionId,
        failedCharge.attempt,
        {reason: failedCharge.reason}
      );
    }

    return {accepted: true};
  }

  /**
   * Retrieves payment details by its internal or external identifier.
   *
   * @param {string} id - The internal (`id`) or external (`external_id`) payment identifier.
   * @returns {Promise<Record<string, any>>} The payment record from the database.
   * @throws {NotFoundException} If no payment is found with the specified identifier.
   */
  async getPayment(id: string) {
    const result = await this.db.query(
      'SELECT id, external_id, status, amount, currency, created_at FROM payments WHERE id = $1 OR external_id = $1',
      [id]
    );

    if (!result.rowCount) {
      throw new NotFoundException('Платеж не найден');
    }

    return result.rows[0];
  }

  /**
   * Captures a previously authorized payment via the payment provider,
   * updates its status in the database, and logs the request/response events.
   *
   * @param {string} id - The internal (`id`) or external (`external_id`) payment identifier.
   * @param {string} idempotencyKey - The idempotency key for the provider request.
   * @returns {Promise<{ paymentId: string; providerPaymentId: string; status: string }>} The payment identifiers and updated status.
   * @throws {NotFoundException} If the payment is not found or lacks an external identifier (`external_id`).
   */
  async capture(id: string, idempotencyKey: string) {
    const result = await this.db.query(
      'SELECT id, external_id, amount, currency, status FROM payments WHERE id = $1 OR external_id = $1',
      [id]
    );

    if (!result.rowCount || !result.rows[0].external_id) {
      throw new NotFoundException('Платеж не найден');
    }

    const payment = result.rows[0];

    await this.db.query(
      'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
      [
        randomUUID(),
        payment.id,
        'payment.capture.request',
        JSON.stringify({payment_id: payment.external_id}),
      ]
    );

    const external = await this.provider.capturePayment(
      payment.external_id,
      undefined,
      idempotencyKey
    );

    await this.db.query(
      'UPDATE payments SET status = $1, updated_at = now() WHERE id = $2',
      [external.status, payment.id]
    );

    await this.db.query(
      'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
      [
        randomUUID(),
        payment.id,
        'payment.capture.response',
        JSON.stringify(external),
      ]
    );

    return {
      paymentId: payment.id,
      providerPaymentId: external.id,
      status: external.status,
    };
  }

  /**
   * Issues a full or partial refund for a payment via the payment provider
   * and logs the request/response events to the database.
   *
   * @param {string} id - The internal (`id`) or external (`external_id`) payment identifier.
   * @param {number} amount - The refund amount (must be a positive number with up to two decimal places).
   * @param {string} idempotencyKey - The idempotency key for the provider request.
   * @returns {Promise<any>} The refund response from the payment provider.
   * @throws {ConflictException} If the refund amount is less than or equal to zero, not a finite number, or has more than two decimal places.
   * @throws {NotFoundException} If the payment is not found or lacks an external identifier (`external_id`).
   */
  async refund(id: string, amount: number, idempotencyKey: string) {
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      throw new ConflictException(
        'Сумма возврата должна быть положительной и указана с точностью до копеек'
      );
    }

    const result = await this.db.query(
      'SELECT id, external_id FROM payments WHERE id = $1 OR external_id = $1',
      [id]
    );

    if (!result.rowCount || !result.rows[0].external_id) {
      throw new NotFoundException('Платеж не найден');
    }

    await this.db.query(
      'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
      [
        randomUUID(),
        result.rows[0].id,
        'payment.refund.request',
        JSON.stringify({
          payment_id: result.rows[0].external_id,
          amount: {value: amount.toFixed(2), currency: 'RUB'},
        }),
      ]
    );

    const external = await this.provider.refund(
      result.rows[0].external_id,
      {value: amount.toFixed(2), currency: 'RUB'},
      idempotencyKey
    );

    await this.db.query(
      'INSERT INTO payment_events(id, payment_id, event_type, raw_payload) VALUES($1, $2, $3, $4)',
      [
        randomUUID(),
        result.rows[0].id,
        'payment.refund.response',
        JSON.stringify(external),
      ]
    );

    return external;
  }
}
