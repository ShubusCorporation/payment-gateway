import {BadRequestException, Injectable} from '@nestjs/common';

export interface ReceiptItemInput {
  description: string;
  quantity: number;
  amount: number; // rubles per unit
  vatCode: number;
  paymentMode?: string;
  paymentSubject?: string;
}

@Injectable()
export class ReceiptAdapter {
  build(items: ReceiptItemInput[], contact: {email?: string; phone?: string}) {
    if (!items?.length || (!contact.email && !contact.phone)) {
      throw new BadRequestException(
        'Для чека нужны позиции и email или телефон клиента'
      );
    }
    const receiptItems = items.map(item => {
      if (
        !item.description ||
        !Number.isInteger(item.quantity) ||
        item.quantity <= 0 ||
        !Number.isFinite(item.amount) ||
        item.amount <= 0 ||
        !Number.isInteger(item.vatCode) ||
        item.vatCode < 1 ||
        item.vatCode > 12
      ) {
        throw new BadRequestException(
          'Некорректная позиция чека (vatCode: 1..12)'
        );
      }
      return {
        description: item.description.slice(0, 128),
        quantity: String(item.quantity),
        amount: {
          value: (Math.round(item.amount * 100) / 100).toFixed(2),
          currency: 'RUB',
        },
        vat_code: item.vatCode,
        payment_mode: item.paymentMode ?? 'full_payment',
        payment_subject: item.paymentSubject ?? 'commodity',
      };
    });
    return {
      customer: {
        ...(contact.email ? {email: contact.email} : {}),
        ...(contact.phone ? {phone: contact.phone} : {}),
      },
      items: receiptItems,
    };
  }
}
