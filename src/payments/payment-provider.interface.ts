export interface PaymentRequest {
  amount: {value: string; currency: string};
  description?: string;
  confirmation?: {type: 'embedded' | 'redirect'; return_url?: string};
  capture?: boolean;
  save_payment_method?: boolean;
  merchant_customer_id?: string;
  payment_method_id?: string;
  receipt?: Record<string, unknown>;
  metadata?: Record<string, string>;
}

export interface IPaymentProvider {
  createPayment(request: PaymentRequest, idempotencyKey: string): Promise<any>;
  capturePayment(
    paymentId: string,
    amount?: {value: string; currency: string},
    idempotencyKey?: string
  ): Promise<any>;
  refund(
    paymentId: string,
    amount: {value: string; currency: string},
    idempotencyKey: string
  ): Promise<any>;
  chargeRecurring(
    paymentMethodId: string,
    request: PaymentRequest,
    idempotencyKey: string
  ): Promise<any>;
  verifyWebhook(notification: any): Promise<boolean>;
  getPayment(paymentId: string): Promise<any>;
}
