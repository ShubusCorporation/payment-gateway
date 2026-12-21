import {Injectable} from '@nestjs/common';
import * as nodemailer from 'nodemailer';

@Injectable()
export class NotificationsService {
  private transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  async send(event: string, details: Record<string, unknown>) {
    const message = `${event}: ${JSON.stringify(details)}`;
    const tasks: Promise<unknown>[] = [];

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      tasks.push(
        fetch(
          `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
          {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
              chat_id: process.env.TELEGRAM_CHAT_ID,
              text: message,
            }),
            signal: AbortSignal.timeout(10000),
          }
        )
      );
    }
    /*
      if (process.env.EMAIL_WEBHOOK_URL) {
        tasks.push(fetch(process.env.EMAIL_WEBHOOK_URL, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subject: event, text: message, ...details }), signal: AbortSignal.timeout(10000),
        }));
      }
    */
    if (process.env.SMTP_USER && process.env.SMTP_PASS) {
      tasks.push(
        this.transporter.sendMail({
          from: process.env.SMTP_USER,
          to: process.env.SMTP_USER,
          subject: event,
          text: message,
        })
      );
    }

    await Promise.allSettled(tasks);
  }
}
