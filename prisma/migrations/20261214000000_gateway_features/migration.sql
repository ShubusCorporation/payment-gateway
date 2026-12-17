CREATE TABLE "idempotency_records" (
  "idempotency_key" VARCHAR(255) PRIMARY KEY,
  "request_hash" CHAR(64) NOT NULL,
  "payment_id" UUID,
  "response" JSONB,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "idempotency_records_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "payment_methods" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "customer_id" VARCHAR(255) NOT NULL,
  "provider" VARCHAR(50) NOT NULL,
  "provider_method_id" VARCHAR(255) NOT NULL UNIQUE,
  "card_last4" VARCHAR(4),
  "customer_email" VARCHAR(254),
  "customer_phone" VARCHAR(20),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "idempotency_records_payment_id_key" ON "idempotency_records"("payment_id");

CREATE TABLE "subscriptions" (
  "id" UUID PRIMARY KEY,
  "customer_id" VARCHAR(255) NOT NULL,
  "payment_method_id" UUID NOT NULL REFERENCES "payment_methods"("id") ON DELETE RESTRICT,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "currency" VARCHAR(3) NOT NULL DEFAULT 'RUB',
  "interval_days" INTEGER NOT NULL CHECK ("interval_days" > 0),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "next_charge_at" TIMESTAMPTZ NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "subscriptions_due_idx" ON "subscriptions"("active", "next_charge_at");
