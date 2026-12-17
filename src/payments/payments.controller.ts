import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  create(@Body() body: any, @Req() req: Request & { idempotencyKey?: string }) { return this.payments.create(body, req.idempotencyKey!, 'widget'); }
  @Post('links')
  createLink(@Body() body: any, @Req() req: Request & { idempotencyKey?: string }) { return this.payments.create(body, req.idempotencyKey!, 'link'); }
  @Post(':id/capture')
  capture(@Param('id') id: string, @Headers('idempotency-key') key?: string) { return this.payments.capture(id, key ?? `capture:${id}`); }
  @Post(':id/refunds')
  refund(@Param('id') id: string, @Body('amount') amount: number, @Headers('idempotency-key') key?: string) { return this.payments.refund(id, amount, key ?? `refund:${id}:${amount}`); }
  @Get(':id')
  get(@Param('id') id: string) { return this.payments.getPayment(id); }
}

@Controller('webhooks/yookassa')
export class YooKassaWebhookController {
  constructor(private readonly payments: PaymentsService) {}
  @Post()
  receive(@Body() body: any, @Req() req: Request & { rawBody?: Buffer }) {
    return this.payments.handleWebhook(body, req.rawBody?.toString('utf8') ?? JSON.stringify(body));
  }
}
