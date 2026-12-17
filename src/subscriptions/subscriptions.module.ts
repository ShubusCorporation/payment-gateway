import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { NotificationsService } from './notifications.service';
import { RecurringProcessor } from './recurring.processor';
import { SubscriptionsController } from './subscriptions.controller';

@Module({ imports: [PaymentsModule], controllers: [SubscriptionsController], providers: [RecurringProcessor, NotificationsService] })
export class SubscriptionsModule {}
