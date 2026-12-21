import {RecurringProcessor} from './recurring.processor';

describe('RecurringProcessor', () => {
  function makeProcessor() {
    const processor = Object.create(
      RecurringProcessor.prototype
    ) as RecurringProcessor;
    (processor as any).schedule = jest.fn().mockResolvedValue(undefined);
    (processor as any).notifications = {
      send: jest.fn().mockResolvedValue(undefined),
    };
    (processor as any).prisma = {subscription: {findFirst: jest.fn()}};
    return processor;
  }

  it('schedules dunning attempt 1 after 24 hours for insufficient funds', async () => {
    const processor = makeProcessor();
    const cycleDate = new Date('2026-12-19T10:00:00Z');

    await processor.handleChargeFailure('sub-1', 0, {
      reason: 'insufficient_funds',
      nextChargeAt: cycleDate,
    });

    expect((processor as any).schedule).toHaveBeenCalledWith(
      'sub-1',
      86_400_000,
      1,
      cycleDate.getTime()
    );
    expect((processor as any).notifications.send).toHaveBeenCalledWith(
      'subscription.dunning.retry_scheduled',
      expect.objectContaining({
        subscriptionId: 'sub-1',
        attempt: 1,
        retryAt: expect.any(String),
      })
    );
  });

  it('recognizes insufficient funds in a provider error message', async () => {
    const processor = makeProcessor();
    await processor.handleChargeFailure('sub-1', 1, {
      errorMessage: 'insufficient funds on card',
      nextChargeAt: new Date(),
    });
    expect((processor as any).schedule).toHaveBeenCalledWith(
      'sub-1',
      86_400_000,
      2,
      expect.any(Number)
    );
  });

  it('stops retrying after three dunning attempts and notifies failure', async () => {
    const processor = makeProcessor();
    await processor.handleChargeFailure('sub-1', 3, {
      reason: 'insufficient_funds',
    });
    expect((processor as any).schedule).not.toHaveBeenCalled();
    expect((processor as any).notifications.send).toHaveBeenCalledWith(
      'subscription.charge.failed',
      expect.objectContaining({attempt: 3})
    );
  });

  it('sends a failure notification without scheduling a retry for other reasons', async () => {
    const processor = makeProcessor();
    await processor.handleChargeFailure('sub-1', 0, {reason: 'card_expired'});
    expect((processor as any).schedule).not.toHaveBeenCalled();
    expect((processor as any).notifications.send).toHaveBeenCalledWith(
      'subscription.charge.failed',
      expect.objectContaining({error: 'card_expired'})
    );
  });

  it('charges an active subscription and queues its next billing cycle after success', async () => {
    const processor = makeProcessor();
    delete (processor as any).schedule;
    const subscription = {
      id: 'sub-1',
      customerId: 'customer-1',
      amount: 1250n,
      currency: 'RUB',
      intervalDays: 30,
      nextChargeAt: new Date('2026-12-19T10:00:00Z'),
      paymentMethod: {
        providerMethodId: 'pm-1',
        customerEmail: 'buyer@example.org',
        customerPhone: null,
      },
    };
    const updateMany = jest.fn().mockResolvedValue({count: 1});
    const paymentEventCreate = jest.fn().mockResolvedValue({});
    (processor as any).prisma = {
      subscription: {
        findFirst: jest.fn().mockResolvedValue(subscription),
        update: jest.fn().mockResolvedValue({}),
      },
      payment: {
        upsert: jest.fn().mockResolvedValue({id: 'payment-local-1'}),
        updateMany,
      },
      paymentEvent: {create: paymentEventCreate},
      $transaction: jest.fn().mockResolvedValue([{count: 1}, {}]),
    };
    (processor as any).provider = {
      chargeRecurring: jest
        .fn()
        .mockResolvedValue({id: 'yk-1', status: 'succeeded'}),
    };
    (processor as any).queue = {add: jest.fn().mockResolvedValue({})};

    await (processor as any).charge({
      data: {subscriptionId: 'sub-1', attempt: 0},
    });

    expect((processor as any).provider.chargeRecurring).toHaveBeenCalledWith(
      'pm-1',
      expect.objectContaining({
        amount: {value: '12.50', currency: 'RUB'},
        merchant_customer_id: 'customer-1',
        receipt: expect.objectContaining({
          customer: {email: 'buyer@example.org'},
        }),
      }),
      expect.stringContaining('sub:sub-1:')
    );
    expect((processor as any).prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({where: {id: 'sub-1'}})
    );
    expect((processor as any).queue.add).toHaveBeenCalledWith(
      'charge',
      {subscriptionId: 'sub-1', attempt: 0},
      expect.objectContaining({
        delay: 30 * 86_400_000,
        attempts: 1,
      })
    );
    expect((processor as any).notifications.send).toHaveBeenCalledWith(
      'subscription.charge.succeeded',
      {subscriptionId: 'sub-1', paymentId: 'yk-1'}
    );
  });

  it('turns a synchronous insufficient-funds response into a delayed dunning job', async () => {
    const processor = makeProcessor();
    delete (processor as any).schedule;
    const subscription = {
      id: 'sub-1',
      customerId: 'customer-1',
      amount: 1250n,
      currency: 'RUB',
      intervalDays: 30,
      nextChargeAt: new Date('2026-12-19T10:00:00Z'),
      paymentMethod: {
        providerMethodId: 'pm-1',
        customerEmail: null,
        customerPhone: null,
      },
    };
    const updateMany = jest.fn().mockResolvedValue({count: 1});
    (processor as any).prisma = {
      subscription: {findFirst: jest.fn().mockResolvedValue(subscription)},
      payment: {
        upsert: jest.fn().mockResolvedValue({id: 'payment-local-1'}),
        update: jest.fn(),
        updateMany,
      },
      paymentEvent: {create: jest.fn().mockResolvedValue({})},
      $transaction: jest.fn().mockResolvedValue([{count: 1}, {}]),
    };
    (processor as any).provider = {
      chargeRecurring: jest.fn().mockResolvedValue({
        id: 'yk-1',
        status: 'canceled',
        cancellation_details: {reason: 'insufficient_funds'},
      }),
    };
    (processor as any).queue = {add: jest.fn().mockResolvedValue({})};

    await (processor as any).charge({
      data: {subscriptionId: 'sub-1', attempt: 0},
    });

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({externalId: 'yk-1', status: 'canceled'}),
      })
    );
    expect((processor as any).queue.add).toHaveBeenCalledWith(
      'charge',
      {subscriptionId: 'sub-1', attempt: 1},
      expect.objectContaining({delay: 86_400_000})
    );
  });
});
