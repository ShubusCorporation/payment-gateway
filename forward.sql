-- DropForeignKey
ALTER TABLE "idempotency_records" DROP CONSTRAINT "idempotency_records_payment_id_fkey";

-- AlterTable
ALTER TABLE "idempotency_records" ALTER COLUMN "updated_at" DROP DEFAULT;

-- CreateTable
CREATE TABLE "payment_methods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" VARCHAR(255) NOT NULL,
    "provider" VARCHAR(50) NOT NULL,
    "provider_method_id" VARCHAR(255) NOT NULL,
    "card_last4" VARCHAR(4),
    "customer_email" VARCHAR(254),
    "customer_phone" VARCHAR(20),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "customer_id" VARCHAR(255) NOT NULL,
    "payment_method_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'RUB',
    "interval_days" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "next_charge_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_methods_provider_method_id_key" ON "payment_methods"("provider_method_id");

-- CreateIndex
CREATE INDEX "subscriptions_active_next_charge_at_idx" ON "subscriptions"("active", "next_charge_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_payment_id_key" ON "idempotency_records"("payment_id");

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_payment_method_id_fkey" FOREIGN KEY ("payment_method_id") REFERENCES "payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

