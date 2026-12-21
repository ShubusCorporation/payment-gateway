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
        /* Added smooth transition for disabled/hover states */
        transition: background-color 0.2s, opacity 0.2s;
      }

      /* Prevent hover effect when button is disabled */
      button:hover:not(:disabled) {
        background: #064ec7;
      }

      /* Added visual feedback for disabled button state */
      button:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }

      #payment-form {
        margin-top: 18px;
      }

      #message {
        color: #b00020;
        margin-top: 12px;
      }
    </style>
  </head>
  <body>
    <h1>Оплата</h1>

    <label for="amount">Сумма, ₽</label>
    <!-- Added 'required' attribute for basic HTML5 validation -->
    <input id="amount" type="number" min="1" step="0.01" value="100" required />

    <label for="email">Email для чека</label>
    <!-- Added placeholder for better UX -->
    <input id="email" type="email" placeholder="example@mail.ru" required />

    <label for="description">Позиция</label>
    <!-- Added 'required' attribute -->
    <input id="description" value="Оплата заказа" required />

    <button id="pay" type="button">Перейти к оплате</button>

    <div id="payment-form"></div>
    <p id="message" role="status"></p>

    <script>
      window.DEFAULT_VAT_CODE = ${defaultVatCode};
    </script>
    <script src="https://yookassa.ru"></script>
    <script>
      const payButton = document.querySelector('#pay');
      const messageEl = document.querySelector('#message');
      // Cached input references for validation and reuse
      const amountInput = document.querySelector('#amount');
      const emailInput = document.querySelector('#email');
      const descriptionInput = document.querySelector('#description');
      let widget;

      // Added client-side form validation before sending request
      function validateForm() {
        const amount = Number(amountInput.value);
        const email = emailInput.value.trim();
        const description = descriptionInput.value.trim();

        if (!Number.isFinite(amount) || amount < 1) {
          return 'Укажите корректную сумму (минимум 1 ₽)';
        }

        if (!email || !emailInput.checkValidity()) {
          return 'Введите корректный email для получения чека';
        }

        if (!description) {
          return 'Укажите наименование позиции';
        }

        return null;
      }

      payButton.addEventListener('click', async () => {
        messageEl.textContent = '';

        // Stop execution and display error if validation fails
        const validationError = validateForm();
        if (validationError) {
          messageEl.textContent = validationError;
          return;
        }

        // Lock the button and update label to prevent duplicate submissions
        const originalButtonText = payButton.textContent;
        payButton.disabled = true;
        payButton.textContent = 'Загрузка...';

        try {
          const amount = Number(amountInput.value);
          // Trim whitespace from text inputs before payload creation
          const email = emailInput.value.trim();
          const description = descriptionInput.value.trim();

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
        } finally {
          // Restore button state regardless of request outcome
          payButton.disabled = false;
          payButton.textContent = originalButtonText;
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
