import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { DonationsController } from './donations.controller';

@Module({ imports: [PaymentsModule], controllers: [DonationsController] })
export class DonationsModule {}
