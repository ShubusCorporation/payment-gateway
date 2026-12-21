import {BadRequestException} from '@nestjs/common';
import {ReceiptAdapter} from './receipt.adapter';

describe('ReceiptAdapter', () => {
  const adapter = new ReceiptAdapter();
  const item = {
    description: 'Подписка',
    quantity: 2,
    amount: 125.5,
    vatCode: 4,
  };

  it('creates a 54-FZ receipt with customer contact and default item flags', () => {
    expect(adapter.build([item], {email: 'buyer@example.org'})).toEqual({
      customer: {email: 'buyer@example.org'},
      items: [
        {
          description: 'Подписка',
          quantity: '2',
          amount: {value: '125.50', currency: 'RUB'},
          vat_code: 4,
          payment_mode: 'full_payment',
          payment_subject: 'commodity',
        },
      ],
    });
  });

  it('accepts a phone number when email is absent', () => {
    expect(adapter.build([item], {phone: '+79990000000'}).customer).toEqual({
      phone: '+79990000000',
    });
  });

  it.each([[], null as any])('rejects a receipt without positions', items => {
    expect(() => adapter.build(items, {email: 'buyer@example.org'})).toThrow(
      BadRequestException
    );
  });

  it('requires an email or phone for a fiscal receipt', () => {
    expect(() => adapter.build([item], {})).toThrow(BadRequestException);
  });

  it.each([
    {...item, quantity: 0},
    {...item, quantity: 1.5},
    {...item, amount: Number.NaN},
    {...item, vatCode: 0},
    {...item, vatCode: 13},
    {...item, description: ''},
  ])('rejects invalid receipt item %j', invalidItem => {
    expect(() =>
      adapter.build([invalidItem], {email: 'buyer@example.org'})
    ).toThrow(BadRequestException);
  });

  it('truncates descriptions to the provider limit', () => {
    const receipt = adapter.build([{...item, description: 'x'.repeat(140)}], {
      phone: '+79990000000',
    });
    expect(receipt.items[0].description).toHaveLength(128);
  });
});
