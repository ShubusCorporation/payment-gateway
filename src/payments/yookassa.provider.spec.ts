import {ServiceUnavailableException} from '@nestjs/common';
import {YooKassaProvider} from './yookassa.provider';

describe('YooKassaProvider', () => {
  const provider = new YooKassaProvider();
  const originalShopId = process.env.YOOKASSA_SHOP_ID;
  const originalSecret = process.env.YOOKASSA_SECRET_KEY;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env.YOOKASSA_SHOP_ID = 'test-shop';
    process.env.YOOKASSA_SECRET_KEY = 'test-secret';
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
    if (originalShopId === undefined) delete process.env.YOOKASSA_SHOP_ID;
    else process.env.YOOKASSA_SHOP_ID = originalShopId;
    if (originalSecret === undefined) delete process.env.YOOKASSA_SECRET_KEY;
    else process.env.YOOKASSA_SECRET_KEY = originalSecret;
  });

  it('creates a payment using Basic Auth and the provider idempotency header', async () => {
    const payload = {id: 'yk-1', status: 'pending'};
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => payload,
    } as Response);
    const request = {amount: {value: '10.00', currency: 'RUB'}, capture: true};

    await expect(provider.createPayment(request, 'idem-1')).resolves.toEqual(
      payload
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.yookassa.ru/v3/payments',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('test-shop:test-secret').toString('base64')}`,
          'Idempotence-Key': 'idem-1',
        }),
        body: JSON.stringify(request),
      })
    );
  });

  it('surfaces provider error code and response details', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({code: 'invalid_request', description: 'Bad request'}),
    } as Response);
    await expect(
      provider.createPayment(
        {amount: {value: '1.00', currency: 'RUB'}},
        'idem-2'
      )
    ).rejects.toMatchObject({
      message: 'Bad request',
      code: 'invalid_request',
      status: 400,
      providerResponse: {code: 'invalid_request'},
    });
  });

  it('requires both test shop credentials', async () => {
    delete process.env.YOOKASSA_SECRET_KEY;
    await expect(provider.getPayment('payment-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies a webhook against the current payment status', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({id: 'payment-1', status: 'succeeded'}),
    } as Response);
    await expect(
      provider.verifyWebhook({
        event: 'payment.succeeded',
        object: {id: 'payment-1', status: 'succeeded'},
      })
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.yookassa.ru/v3/payments/payment-1',
      expect.objectContaining({method: 'GET'})
    );
  });

  it('captures a payment with an optional amount and idempotency key', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({id: 'payment-1', status: 'succeeded'}),
    } as Response);
    await provider.capturePayment(
      'payment-1',
      {value: '5.00', currency: 'RUB'},
      'capture-key'
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.yookassa.ru/v3/payments/payment-1/capture',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({amount: {value: '5.00', currency: 'RUB'}}),
        headers: expect.objectContaining({'Idempotence-Key': 'capture-key'}),
      })
    );
  });

  it('creates a refund linked to the source payment', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({id: 'refund-1', status: 'succeeded'}),
    } as Response);
    await provider.refund(
      'payment-1',
      {value: '5.00', currency: 'RUB'},
      'refund-key'
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.yookassa.ru/v3/refunds',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          payment_id: 'payment-1',
          amount: {value: '5.00', currency: 'RUB'},
        }),
      })
    );
  });

  it('charges a saved payment method without including widget confirmation data', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({id: 'payment-2', status: 'pending'}),
    } as Response);
    await provider.chargeRecurring(
      'method-1',
      {
        amount: {value: '10.00', currency: 'RUB'},
        confirmation: {type: 'embedded'},
      },
      'recurring-key'
    );
    const request = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string
    );
    expect(request).toMatchObject({
      payment_method_id: 'method-1',
      capture: true,
    });
    expect(request).not.toHaveProperty('confirmation');
  });

  it('rejects unsupported webhook events without calling the API', async () => {
    await expect(
      provider.verifyWebhook({
        event: 'payment.created',
        object: {id: 'payment-1'},
      })
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
