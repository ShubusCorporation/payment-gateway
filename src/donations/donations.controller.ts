import {
  BadRequestException,
  Body,
  Controller,
  OnModuleDestroy,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {Throttle, ThrottlerGuard} from '@nestjs/throttler';
import type {Request} from 'express';
import Redis from 'ioredis';
import {createHash, randomUUID} from 'node:crypto';
import {PaymentsService} from '../payments/payments.service';

@Controller('donations')
@UseGuards(ThrottlerGuard)
export class DonationsController implements OnModuleDestroy {
  private readonly redis = new Redis(
    process.env.REDIS_URL ?? 'redis://127.0.0.1:6379'
  );
  constructor(private readonly payments: PaymentsService) {}
  async onModuleDestroy() {
    if (this.redis.status === 'ready') await this.redis.quit();
    else this.redis.disconnect();
  }

  @Post()
  @Throttle({default: {limit: 5, ttl: 60_000}})
  async create(@Body() body: any, @Req() req: Request) {
    const amount = Number(body.amount);
    if (
      !Number.isFinite(amount) ||
      amount < 50 ||
      Math.round(amount * 100) !== amount * 100
    )
      throw new BadRequestException('Минимальный донат — 50 ₽');
    const fingerprint = String(req.header('x-device-fingerprint') ?? '').trim();
    if (fingerprint.length < 8 || fingerprint.length > 200)
      throw new BadRequestException('Требуется X-Device-Fingerprint');
    const fingerprintHash = createHash('sha256')
      .update(fingerprint)
      .digest('hex');
    const ipKey = `donation:ip:${req.ip ?? 'unknown'}`;
    const ipAttempts = await this.redis.incr(ipKey);
    if (ipAttempts === 1) await this.redis.expire(ipKey, 60);
    if (ipAttempts > 20)
      throw new BadRequestException('Превышен лимит попыток с этого IP');
    const attempts = await this.redis.incr(`donation:fp:${fingerprintHash}`);
    if (attempts === 1)
      await this.redis.expire(`donation:fp:${fingerprintHash}`, 3600);
    if (attempts > 10)
      throw new BadRequestException(
        'Превышен лимит попыток с этого устройства'
      );
    await this.verifyCaptcha(String(body.captchaToken ?? ''), req.ip ?? '');
    return this.payments.create(
      {
        amount,
        description: String(body.description ?? 'Донат').slice(0, 100),
        customerId: String(body.customerId ?? fingerprintHash),
        email: body.email,
        phone: body.phone,
        savePaymentMethod: false,
        items: [
          {
            description: 'Донат',
            quantity: 1,
            amount,
            vatCode: Number(body.vatCode ?? process.env.DEFAULT_VAT_CODE ?? 1),
            paymentMode: 'full_payment',
            paymentSubject: 'service',
          },
        ],
      },
      req.header('Idempotency-Key')?.trim() || `donation:${randomUUID()}`,
      'widget'
    );
  }

  private async verifyCaptcha(token: string, remoteIp: string) {
    if (!token) throw new BadRequestException('Не пройдена проверка CAPTCHA');
    const provider = process.env.CAPTCHA_PROVIDER ?? 'turnstile';
    const secret =
      provider === 'yandex'
        ? process.env.YANDEX_SMARTCAPTCHA_SECRET
        : process.env.TURNSTILE_SECRET_KEY;
    if (!secret) throw new BadRequestException('Проверка CAPTCHA не настроена');
    const url =
      provider === 'yandex'
        ? 'https://smartcaptcha.cloud.yandex.ru/validate'
        : 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
    const form = new URLSearchParams({
      secret,
      token,
      ...(remoteIp
        ? {[provider === 'yandex' ? 'ip' : 'remoteip']: remoteIp}
        : {}),
    });
    const response = await fetch(url, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: form,
      signal: AbortSignal.timeout(10000),
    });
    const result: any = await response.json().catch(() => ({}));
    if (
      !response.ok ||
      (provider === 'yandex' ? result.status !== 'ok' : result.success !== true)
    )
      throw new BadRequestException('Токен CAPTCHA недействителен');
  }
}
