# Универсальный платежный шлюз

Пет-проект на NestJS, PostgreSQL и Redis. Ввод карты выполняет размещенный виджет ЮKassa в браузере; Node.js получает только токен подтверждения и никогда не принимает номер карты или CVV. Это поддерживает сценарий интеграции для оценки PCI DSS SAQ A, но одна архитектура приложения сама по себе не подтверждает соответствие PCI DSS или DORA.

## Запуск

1. Создайте тестовый магазин ЮKassa и укажите значения из тестового магазина в `.env`.
2. Укажите `DATABASE_URL`, `REDIS_URL` и секрет CAPTCHA; Redis уже должен быть запущен локально.
3. Примените миграции: `npx prisma migrate deploy`.
4. Запустите приложение: `npm run start:dev`.
5. Откройте `http://localhost:3000/checkout`.

```env
DATABASE_URL=postgresql://user:password@localhost:5432/payment_gateway
REDIS_URL=redis://127.0.0.1:6379
YOOKASSA_SHOP_ID=your_test_shop_id
YOOKASSA_SECRET_KEY=your_test_secret_key
PAYMENT_RETURN_URL=http://localhost:3000/payment/complete
DEFAULT_VAT_CODE=1
TRUST_PROXY_HOPS=0
CAPTCHA_PROVIDER=turnstile
TURNSTILE_SECRET_KEY=your_secret
# CAPTCHA_PROVIDER=yandex использует YANDEX_SMARTCAPTCHA_SECRET
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
# HTTP endpoint вашей почтовой интеграции, принимает {subject,text,...details}
EMAIL_WEBHOOK_URL=
```

## API

- `POST /payments` — платеж с подтверждением `embedded`; обязателен `Idempotency-Key`.
- `POST /payments/links` — платеж с подтверждением `redirect`; возвращает ссылку ЮKassa.
- `POST /payments/:id/capture` и `POST /payments/:id/refunds` — захват и возврат.
- `POST /webhooks/yookassa` — webhook; приложение сверяет актуальный статус с API ЮKassa и сохраняет исходное тело в `payment_events`.
- `POST /subscriptions` — подписка по ранее сохраненному `paymentMethodId`.
- `POST /donations` — донат от 50 ₽ с проверкой CAPTCHA и ограничением частоты.

Пример `POST /payments`:

```json
{
  "amount": 499.00,
  "description": "Заказ 42",
  "customerId": "customer-42",
  "email": "buyer@example.org",
  "items": [
    { "description": "Подписка", "quantity": 1, "amount": 499.00, "vatCode": 1 }
  ],
  "savePaymentMethod": true
}
```

Сумма чека должна совпадать с суммой платежа. Передавайте VAT-код, соответствующий налоговому режиму магазина и товару. С 2026 года API ЮKassa предусматривает новые коды 11/12 для повышенных ставок НДС; правильный выбор кода требует настройки под конкретный магазин.

## Аудит и ограничения

Новые таблицы добавлены миграцией `20261214000000_gateway_features`; существующие `payments` и `payment_events` используются как задано. События запросов, ответов и уведомлений добавляются в `payment_events`; изменение/удаление событий блокируется правилами БД из исходной миграции. Не выдавайте приложению права изменять эти правила.

Для реальной эксплуатации дополнительно нужны проверка входных данных и авторизация клиента, секретное хранилище, HTTPS, ограничение доверия к прокси, мониторинг очередей, ротация ключей, политика хранения персональных данных, согласия на рекуррентные списания и тестирование восстановления после сбоев. Демо-страница `/checkout` не является полноценным магазином. Email-уведомления отправляются через настроенный HTTP endpoint, Telegram — через Bot API.
