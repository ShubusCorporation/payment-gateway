import {Injectable, ServiceUnavailableException} from '@nestjs/common';
import {IPaymentProvider, PaymentRequest} from './payment-provider.interface';

@Injectable()
export class YooKassaProvider implements IPaymentProvider {
  private readonly baseUrl = 'https://api.yookassa.ru/v3';

  private get auth() {
    const shop = process.env.YOOKASSA_SHOP_ID;
    const secret = process.env.YOOKASSA_SECRET_KEY;
    if (!shop || !secret)
      throw new ServiceUnavailableException(
        'ЮKassa не настроена: задайте YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY'
      );
    return `Basic ${Buffer.from(`${shop}:${secret}`).toString('base64')}`;
  }

  private async request(
    path: string,
    method: string,
    body?: unknown,
    key?: string
  ) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: this.auth,
        Accept: 'application/json',
        ...(body ? {'Content-Type': 'application/json'} : {}),
        ...(key ? {'Idempotence-Key': key} : {}),
      },
      ...(body ? {body: JSON.stringify(body)} : {}),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error: any = new Error(
        result.description ?? `ЮKassa вернула HTTP ${response.status}`
      );
      error.code = result.code;
      error.status = response.status;
      error.providerResponse = result;
      throw error;
    }
    return result;
  }

  createPayment(request: PaymentRequest, idempotencyKey: string) {
    return this.request('/payments', 'POST', request, idempotencyKey);
  }
  capturePayment(
    paymentId: string,
    amount?: {value: string; currency: string},
    idempotencyKey: string = crypto.randomUUID()
  ) {
    return this.request(
      `/payments/${encodeURIComponent(paymentId)}/capture`,
      'POST',
      amount ? {amount} : {},
      idempotencyKey
    );
  }
  refund(
    paymentId: string,
    amount: {value: string; currency: string},
    idempotencyKey: string
  ) {
    return this.request(
      '/refunds',
      'POST',
      {payment_id: paymentId, amount},
      idempotencyKey
    );
  }
  getPayment(paymentId: string) {
    return this.request(`/payments/${encodeURIComponent(paymentId)}`, 'GET');
  }
  chargeRecurring(
    paymentMethodId: string,
    request: PaymentRequest,
    idempotencyKey: string
  ) {
    return this.createPayment(
      {
        ...request,
        confirmation: undefined,
        payment_method_id: paymentMethodId,
        capture: true,
      },
      idempotencyKey
    );
  }
  async verifyWebhook(notification: any) {
    const id = notification?.object?.id;
    if (
      !id ||
      ![
        'payment.succeeded',
        'payment.waiting_for_capture',
        'payment.canceled',
        'refund.succeeded',
      ].includes(notification?.event)
    )
      return false;
    const path = notification.event.startsWith('refund.')
      ? `/refunds/${encodeURIComponent(id)}`
      : `/payments/${encodeURIComponent(id)}`;
    const actual = await this.request(path, 'GET');
    return actual.id === id && actual.status === notification.object.status;
  }
}
