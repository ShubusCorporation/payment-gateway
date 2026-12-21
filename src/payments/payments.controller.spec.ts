import {
  PaymentsController,
  YooKassaWebhookController,
} from './payments.controller';

describe('PaymentsController', () => {
  const service = {
    create: jest.fn(),
    capture: jest.fn(),
    refund: jest.fn(),
    getPayment: jest.fn(),
    handleWebhook: jest.fn(),
  };

  beforeEach(() => jest.clearAllMocks());

  it('passes the middleware idempotency key to widget payment creation', () => {
    const controller = new PaymentsController(service as any);
    const result = controller.create({amount: 10}, {
      idempotencyKey: 'key-1',
    } as any);
    expect(service.create).toHaveBeenCalledWith(
      {amount: 10},
      'key-1',
      'widget'
    );
    expect(result).toBeUndefined();
  });

  it('creates a redirect payment link', () => {
    const controller = new PaymentsController(service as any);
    controller.createLink({amount: 10}, {idempotencyKey: 'link-key'} as any);
    expect(service.create).toHaveBeenCalledWith(
      {amount: 10},
      'link-key',
      'link'
    );
  });

  it('delegates capture and refund operations with stable fallback keys', () => {
    const controller = new PaymentsController(service as any);
    controller.capture('payment-1');
    controller.refund('payment-1', 2.5);
    expect(service.capture).toHaveBeenCalledWith(
      'payment-1',
      'capture:payment-1'
    );
    expect(service.refund).toHaveBeenCalledWith(
      'payment-1',
      2.5,
      'refund:payment-1:2.5'
    );
  });

  it('preserves the original webhook body bytes when delegating', () => {
    const controller = new YooKassaWebhookController(service as any);
    const body = {event: 'payment.succeeded'};
    const rawBody = Buffer.from('{ "event": "payment.succeeded" }');
    controller.receive(body, {rawBody} as any);
    expect(service.handleWebhook).toHaveBeenCalledWith(
      body,
      rawBody.toString('utf8')
    );
  });
});
