import {plainToInstance} from 'class-transformer';
import {validate} from 'class-validator';
import {CreateSubscriptionDto} from './create-subscription.dto';

describe('CreateSubscriptionDto', () => {
  it('converts numeric request strings and accepts valid subscription data', async () => {
    const dto = plainToInstance(CreateSubscriptionDto, {
      customerId: 'customer-1',
      paymentMethodId: 'method-1',
      amount: '199.50',
      intervalDays: '30',
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.amount).toBe(199.5);
    expect(dto.intervalDays).toBe(30);
  });

  it('rejects missing identifiers, nonpositive amount and an invalid interval', async () => {
    const dto = plainToInstance(CreateSubscriptionDto, {
      customerId: '',
      paymentMethodId: '',
      amount: '0',
      intervalDays: '0.5',
    });
    const errors = await validate(dto);
    expect(errors.map(error => error.property)).toEqual(
      expect.arrayContaining([
        'customerId',
        'paymentMethodId',
        'amount',
        'intervalDays',
      ])
    );
  });

  it('rejects amounts with more than two decimal places', async () => {
    const dto = plainToInstance(CreateSubscriptionDto, {
      customerId: 'customer-1',
      paymentMethodId: 'method-1',
      amount: '12.345',
      intervalDays: 30,
    });
    expect(
      (await validate(dto)).some(error => error.property === 'amount')
    ).toBe(true);
  });
});
