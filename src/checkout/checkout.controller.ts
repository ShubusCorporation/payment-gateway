import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';

@Controller()
export class CheckoutController {
  @Get('checkout')
  render(@Res() response: Response) {
    const defaultVatCode = Number(process.env.DEFAULT_VAT_CODE ?? 0);

    const html = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Оплата</title>
    <style>
      body {
        font: 16px system-ui, -apple-system, sans-serif;
        max-width: 520px;
        margin: 48px auto;
        padding: 0 20px;
        color: #18212b;
      }

      label {
        display: block;
        margin: 14px 0 6px;
      }

      input,
      button {
        box-sizing: border-box;
        width: 100%;
        padding: 12px;
        border: 1px solid #ccd3dc;
        border-radius: 8px;
        font: inherit;
      }

      button {
        margin-top: 16px;
        background: #075be8;
        color: #ffffff;
        border: 0;
        cursor: pointer;
      }

      button:hover {
        background: #064ec7;
      }

      #payment-form {
        margin-top: 18px;
      }

      #message {
        color: #b00020;
      }
    </style>
  </head>
  <body>
    <h1>Оплата</h1>

    <label for="amount">Сумма, ₽</label>
    <input id="amount" type="number" min="1" step="0.01" value="100" />

    <label for="email">Email для чека</label>
    <input id="email" type="email" required />

    <label for="description">Позиция</label>
    <input id="description" value="Оплата заказа" />

    <button id="pay" type="button">Перейти к оплате</button>

    <div id="payment-form"></div>
    <p id="message" role="status"></p>

    <script>
      window.DEFAULT_VAT_CODE = ${defaultVatCode};
    </script>
    <script src="https://yookassa.ru/checkout-widget/v1/checkout-widget.js"></script>
    <script>
      const payButton = document.querySelector('#pay');
      const messageEl = document.querySelector('#message');
      let widget;

      payButton.addEventListener('click', async () => {
        messageEl.textContent = '';

        try {
          const amount = Number(document.querySelector('#amount').value);
          const email = document.querySelector('#email').value;
          const description = document.querySelector('#description').value;

          const items = [
            {
              description,
              quantity: 1,
              amount,
              vatCode: Number(window.DEFAULT_VAT_CODE || 1),
              paymentMode: 'full_payment',
              paymentSubject: 'commodity',
            },
          ];

          const res = await fetch('/payments', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'Idempotency-Key': crypto.randomUUID(),
            },
            body: JSON.stringify({
              amount,
              email,
              customerId: email,
              description,
              items,
            }),
          });

          const data = await res.json();

          if (!res.ok) {
            throw new Error(data.message || 'Не удалось создать платеж');
          }

          if (widget) {
            widget.destroy();
          }

          widget = new window.YooMoneyCheckoutWidget({
            confirmation_token: data.confirmationToken,
            return_url: \`\${location.origin}/payment/complete\`,
          });

          await widget.render('payment-form');
        } catch (error) {
          messageEl.textContent = error.message;
        }
      });
    </script>
  </body>
</html>`;

    response.type('html').send(html);
  }

  @Get('payment/complete')
  complete(@Res() response: Response) {
    const html = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <title>Оплата завершена</title>
  </head>
  <body>
    <p>Спасибо. Статус платежа обновится после подтверждения ЮKassa.</p>
  </body>
</html>`;

    response.type('html').send(html);
  }
}
