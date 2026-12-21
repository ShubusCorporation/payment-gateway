import {CheckoutController} from './checkout.controller';

describe('CheckoutController', () => {
  it('serves a checkout page that initializes the hosted YooKassa widget', () => {
    const response = {type: jest.fn().mockReturnThis(), send: jest.fn()};
    new CheckoutController().render(response as any);
    const html = response.send.mock.calls[0][0] as string;
    expect(response.type).toHaveBeenCalledWith('html');
    expect(html).toContain(
      'https://yookassa.ru/checkout-widget/v1/checkout-widget.js'
    );
    expect(html).toContain('new window.YooMoneyCheckoutWidget');
    expect(html).toContain("fetch('/payments'");
    expect(html).not.toMatch(/name=["'](?:card|cvv|pan)/i);
  });

  it('returns a payment completion page', () => {
    const response = {type: jest.fn().mockReturnThis(), send: jest.fn()};
    new CheckoutController().complete(response as any);
    expect(response.type).toHaveBeenCalledWith('html');
    expect(response.send.mock.calls[0][0]).toContain(
      'Статус платежа обновится'
    );
  });
});
