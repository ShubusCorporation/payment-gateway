import {BadRequestException} from '@nestjs/common';
import {CreateSubscriptionDto} from '../dto/create-subscription.dto';
import {SubscriptionsController} from './subscriptions.controller';

describe('SubscriptionsController', () => {
  function makeController(rowCount: number) {
    const controller = Object.create(SubscriptionsController.prototype) as any;
    controller.db = {
      query: jest
        .fn()
        .mockResolvedValue({rowCount, rows: rowCount ? [{id: 'sub-1'}] : []}),
    };
    controller.recurring = {schedule: jest.fn().mockResolvedValue(undefined)};
    return controller;
  }

  it('creates a subscription only for an active payment method owned by the customer', async () => {
    const controller = makeController(1);
    const dto = Object.assign(new CreateSubscriptionDto(), {
      customerId: 'customer-1',
      paymentMethodId: 'method-1',
      amount: 125.5,
      intervalDays: 30,
    });

    await expect(controller.create(dto)).resolves.toEqual({
      id: expect.any(String),
      status: 'active',
    });
    expect(controller.db.query).toHaveBeenCalledWith(
      expect.stringContaining('AND customer_id = $2'),
      expect.arrayContaining([
        expect.any(String),
        'customer-1',
        'method-1',
        12550,
        30,
      ])
    );
    expect(controller.recurring.schedule).toHaveBeenCalledWith(
      expect.any(String)
    );
  });

  it('rejects a payment method that does not belong to the customer', async () => {
    const controller = makeController(0);
    const dto = Object.assign(new CreateSubscriptionDto(), {
      customerId: 'customer-1',
      paymentMethodId: 'someone-elses-card',
      amount: 125.5,
      intervalDays: 30,
    });

    await expect(controller.create(dto)).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(controller.recurring.schedule).not.toHaveBeenCalled();
  });
});
