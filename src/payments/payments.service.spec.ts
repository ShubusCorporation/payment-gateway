import {createHash} from 'node:crypto';
import {ConflictException, NotFoundException} from '@nestjs/common';
import {PaymentsService} from './payments.service';

describe('PaymentsService', () => {
  const input = {
    amount: 25,
    customerId: 'customer-1',
    email: 'buyer@example.org',
    items: [{description: 'Item', quantity: 1, amount: 25, vatCode: 1}],
  };

  function makeService() {
    const service = Object.create(PaymentsService.prototype) as any;
    service.provider = {
      createPayment: jest.fn().mockResolvedValue({
        id: 'yk-payment-1',
        status: 'pending',
        amount: {value: '25.00', currency: 'RUB'},
        confirmation: {
          confirmation_token: 'token-1',
          confirmation_url: 'https://pay.example/1',
        },
      }),
      getPayment: jest.fn(),
      capturePayment: jest
        .fn()
        .mockResolvedValue({id: 'yk-payment-1', status: 'succeeded'}),
      refund: jest
        .fn()
        .mockResolvedValue({id: 'yk-refund-1', status: 'succeeded'}),
      verifyWebhook: jest.fn().mockResolvedValue(true),
    };
    service.receipts = {
      build: jest
        .fn()
        .mockReturnValue({customer: {email: input.email}, items: []}),
    };
    service.recurringProcessor = {
      schedule: jest.fn().mockResolvedValue(undefined),
      handleChargeFailure: jest.fn().mockResolvedValue(undefined),
    };
    service.redis = {
      connect: jest.fn().mockResolvedValue('OK'),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };
    service.db = {
      query: jest.fn(async (sql: string) => {
        if (
          sql.includes(
            'SELECT id, external_id, status, amount, currency FROM payments'
          )
        ) {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'local-payment-1',
                external_id: null,
                status: 'pending',
                amount: '2500',
                currency: 'RUB',
              },
            ],
          };
        }
        if (sql.includes('INSERT INTO idempotency_records'))
          return {rowCount: 1, rows: [{idempotency_key: 'idem-1'}]};
        return {rowCount: 1, rows: []};
      }),
      connect: jest.fn(),
    };
    return service as PaymentsService & any;
  }

  it('creates a widget payment and persists its idempotent response', async () => {
    const service = makeService();
    const result = await service.create(input, 'idem-1');

    expect(result).toEqual({
      paymentId: 'local-payment-1',
      providerPaymentId: 'yk-payment-1',
      status: 'pending',
      amount: {value: '25.00', currency: 'RUB'},
      confirmationToken: 'token-1',
      paymentUrl: 'https://pay.example/1',
    });
    expect(service.provider.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: {value: '25.00', currency: 'RUB'},
        confirmation: {type: 'embedded'},
        save_payment_method: false,
      }),
      'idem-1'
    );
    expect(
      service.db.query.mock.calls.some(
        ([, params]: [string, any[]]) =>
          params?.[2] === 'payment.create.request'
      )
    ).toBe(true);
    expect(service.db.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE idempotency_records'),
      ['local-payment-1', result, 'idem-1']
    );
    expect(service.redis.set).toHaveBeenCalledWith(
      'idempotency:idem-1',
      expect.any(String),
      'EX',
      86400
    );
    expect(service.redis.del).toHaveBeenCalledWith('idempotency:idem-1:lock');
  });

  it('returns a cached response for the same key and payload without creating another payment', async () => {
    const service = makeService();
    const requestHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    const cachedResponse = {paymentId: 'existing', status: 'pending'};
    service.redis.get.mockResolvedValue(
      JSON.stringify({requestHash, response: cachedResponse})
    );

    await expect(service.create(input, 'idem-1')).resolves.toEqual(
      cachedResponse
    );
    expect(service.db.query).not.toHaveBeenCalled();
    expect(service.provider.createPayment).not.toHaveBeenCalled();
  });

  it('rejects reuse of an idempotency key with a different payload', async () => {
    const service = makeService();
    service.redis.get.mockResolvedValue(
      JSON.stringify({
        requestHash: 'another-payload',
        response: {paymentId: 'old'},
      })
    );

    await expect(service.create(input, 'idem-1')).rejects.toBeInstanceOf(
      ConflictException
    );
    expect(service.provider.createPayment).not.toHaveBeenCalled();
  });

  it('rejects an invalid amount before touching Redis or PostgreSQL', async () => {
    const service = makeService();
    await expect(
      service.create({...input, amount: 10.001}, 'idem-1')
    ).rejects.toBeInstanceOf(ConflictException);
    expect(service.redis.connect).not.toHaveBeenCalled();
    expect(service.db.query).not.toHaveBeenCalled();
  });

  it('rejects a receipt total that does not match the payment total', async () => {
    const service = makeService();
    const mismatch = {...input, items: [{...input.items[0], amount: 20}]};
    await expect(service.create(mismatch, 'idem-1')).rejects.toBeInstanceOf(
      ConflictException
    );
    expect(service.provider.createPayment).not.toHaveBeenCalled();
  });

  it('records a verified payment webhook and schedules the next subscription cycle after commit', async () => {
    const service = makeService();
    const calls: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        calls.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
        if (sql.includes('SELECT id, status FROM payments'))
          return {
            rowCount: 1,
            rows: [{id: 'local-payment-1', status: 'pending'}],
          };
        if (sql.includes('SELECT id, interval_days FROM subscriptions'))
          return {rowCount: 1, rows: [{id: 'sub-1', interval_days: 30}]};
        return {rowCount: 1, rows: []};
      }),
      release: jest.fn(),
    };
    service.db.connect.mockResolvedValue(client);
    const raw =
      '{ "event": "payment.succeeded", "object": { "id": "yk-payment-1" } }';
    const notification = {
      event: 'payment.succeeded',
      object: {
        id: 'yk-payment-1',
        status: 'succeeded',
        metadata: {subscription_id: 'sub-1'},
      },
    };

    await expect(service.handleWebhook(notification, raw)).resolves.toEqual({
      accepted: true,
    });
    expect(service.provider.verifyWebhook).toHaveBeenCalledWith(notification);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('payment_events'),
      [expect.any(String), 'local-payment-1', 'payment.succeeded', raw]
    );
    expect(calls.at(-1)).toBe('COMMIT');
    expect(service.recurringProcessor.schedule).toHaveBeenCalledWith(
      'sub-1',
      30 * 86_400_000,
      0,
      expect.any(Number)
    );
    expect(client.release).toHaveBeenCalled();
  });

  it('does not renew a subscription twice for a duplicate success webhook', async () => {
    const service = makeService();
    service.db.connect.mockResolvedValue({
      query: jest.fn(async (sql: string) =>
        sql.includes('SELECT id, status FROM payments')
          ? {rowCount: 1, rows: [{id: 'local-payment-1', status: 'succeeded'}]}
          : {rowCount: 1, rows: []}
      ),
      release: jest.fn(),
    });

    await service.handleWebhook(
      {
        event: 'payment.succeeded',
        object: {
          id: 'yk-payment-1',
          status: 'succeeded',
          metadata: {subscription_id: 'sub-1'},
        },
      },
      '{}'
    );

    expect(service.recurringProcessor.schedule).not.toHaveBeenCalled();
  });

  it('rolls back and rejects webhooks for unknown payments', async () => {
    const service = makeService();
    const client = {
      query: jest.fn(async (sql: string) =>
        sql.includes('SELECT id, status FROM payments')
          ? {rowCount: 0, rows: []}
          : {rowCount: 1, rows: []}
      ),
      release: jest.fn(),
    };
    service.db.connect.mockResolvedValue(client);

    await expect(
      service.handleWebhook(
        {
          event: 'payment.succeeded',
          object: {id: 'missing', status: 'succeeded'},
        },
        '{}'
      )
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.release).toHaveBeenCalled();
  });

  it('captures a known payment and records the provider response', async () => {
    const service = makeService();
    service.db.query.mockImplementation(async (sql: string) =>
      sql.includes(
        'SELECT id, external_id, amount, currency, status FROM payments'
      )
        ? {
            rowCount: 1,
            rows: [
              {
                id: 'local-payment-1',
                external_id: 'yk-payment-1',
                amount: '2500',
                currency: 'RUB',
                status: 'waiting_for_capture',
              },
            ],
          }
        : {rowCount: 1, rows: []}
    );

    await expect(
      service.capture('local-payment-1', 'capture-key')
    ).resolves.toEqual({
      paymentId: 'local-payment-1',
      providerPaymentId: 'yk-payment-1',
      status: 'succeeded',
    });
    expect(service.provider.capturePayment).toHaveBeenCalledWith(
      'yk-payment-1',
      undefined,
      'capture-key'
    );
    expect(
      service.db.query.mock.calls.some(
        ([, params]: [string, any[]]) =>
          params?.[2] === 'payment.capture.response'
      )
    ).toBe(true);
  });

  it('rejects capture for an unknown payment', async () => {
    const service = makeService();
    service.db.query.mockResolvedValue({rowCount: 0, rows: []});
    await expect(
      service.capture('missing', 'capture-key')
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(service.provider.capturePayment).not.toHaveBeenCalled();
  });

  it('creates a refund and records its response', async () => {
    const service = makeService();
    service.db.query.mockImplementation(async (sql: string) =>
      sql.includes('SELECT id, external_id FROM payments')
        ? {
            rowCount: 1,
            rows: [{id: 'local-payment-1', external_id: 'yk-payment-1'}],
          }
        : {rowCount: 1, rows: []}
    );

    await expect(
      service.refund('local-payment-1', 5.25, 'refund-key')
    ).resolves.toEqual({id: 'yk-refund-1', status: 'succeeded'});
    expect(service.provider.refund).toHaveBeenCalledWith(
      'yk-payment-1',
      {value: '5.25', currency: 'RUB'},
      'refund-key'
    );
  });

  it('rejects invalid refund amounts without contacting the provider', async () => {
    const service = makeService();
    await expect(
      service.refund('local-payment-1', -1, 'refund-key')
    ).rejects.toBeInstanceOf(ConflictException);
    expect(service.provider.refund).not.toHaveBeenCalled();
  });
});
