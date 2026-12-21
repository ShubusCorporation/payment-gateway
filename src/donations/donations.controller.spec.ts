import {BadRequestException} from '@nestjs/common';
import {DonationsController} from './donations.controller';

describe('DonationsController', () => {
  function makeController(mockCaptcha = true) {
    const controller = Object.create(DonationsController.prototype) as any;
    controller.payments = {
      create: jest.fn().mockResolvedValue({paymentId: 'local-1'}),
    };
    controller.redis = {
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn().mockResolvedValue(1),
    };
    if (mockCaptcha)
      jest.spyOn(controller, 'verifyCaptcha').mockResolvedValue(undefined);
    return controller;
  }

  const request = {
    ip: '203.0.113.5',
    header: (name: string) =>
      (
        ({
          'x-device-fingerprint': 'browser-fingerprint-123',
          'Idempotency-Key': 'donation-key-1',
        }) as Record<string, string>
      )[name],
  } as any;

  it('creates a widget payment after passing amount, fingerprint and CAPTCHA checks', async () => {
    const controller = makeController();
    const body = {
      amount: 75.5,
      email: 'donor@example.org',
      captchaToken: 'captcha-token',
    };

    await expect(controller.create(body, request)).resolves.toEqual({
      paymentId: 'local-1',
    });
    expect(controller.verifyCaptcha).toHaveBeenCalledWith(
      'captcha-token',
      request.ip
    );
    expect(controller.payments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 75.5,
        email: body.email,
        savePaymentMethod: false,
        items: [expect.objectContaining({description: 'Донат', amount: 75.5})],
      }),
      'donation-key-1',
      'widget'
    );
  });

  it('rejects donations below 50 rubles', async () => {
    const controller = makeController();
    await expect(
      controller.create({amount: 49.99}, request)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(controller.redis.incr).not.toHaveBeenCalled();
    expect(controller.payments.create).not.toHaveBeenCalled();
  });

  it('requires a device fingerprint', async () => {
    const controller = makeController();
    await expect(
      controller.create({amount: 50}, {...request, header: () => undefined})
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(controller.payments.create).not.toHaveBeenCalled();
  });

  it('rejects amounts with more than two decimal places', async () => {
    const controller = makeController();
    await expect(
      controller.create({amount: 50.001}, request)
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects CAPTCHA failures without creating a payment', async () => {
    const controller = makeController();
    (controller.verifyCaptcha as jest.Mock).mockRejectedValue(
      new BadRequestException('invalid captcha')
    );
    await expect(
      controller.create({amount: 50, captchaToken: 'bad'}, request)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(controller.payments.create).not.toHaveBeenCalled();
  });

  it('verifies Cloudflare Turnstile tokens server-side', async () => {
    const controller = makeController(false);
    process.env.CAPTCHA_PROVIDER = 'turnstile';
    process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret';
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({
        ok: true,
        json: async () => ({success: true}),
      } as Response);
    try {
      await (controller as any).verifyCaptcha('token-1', '203.0.113.5');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        expect.objectContaining({
          body: new URLSearchParams({
            secret: 'turnstile-secret',
            token: 'token-1',
            remoteip: '203.0.113.5',
          }),
        })
      );
    } finally {
      fetchMock.mockRestore();
      delete process.env.CAPTCHA_PROVIDER;
      delete process.env.TURNSTILE_SECRET_KEY;
    }
  });
});
