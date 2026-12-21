import {MiddlewareConsumer, Module, NestModule} from '@nestjs/common';
import {IdempotencyMiddleware} from './idempotency.middleware';
import {
  PaymentsController,
  YooKassaWebhookController,
} from './payments.controller';
import {PaymentsService} from './payments.service';
import {ReceiptAdapter} from './receipt.adapter';
import {YooKassaProvider} from './yookassa.provider';

@Module({
  controllers: [PaymentsController, YooKassaWebhookController],
  providers: [PaymentsService, ReceiptAdapter, YooKassaProvider],
  exports: [PaymentsService, YooKassaProvider],
})
export class PaymentsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(IdempotencyMiddleware).forRoutes(PaymentsController);
  }
}
