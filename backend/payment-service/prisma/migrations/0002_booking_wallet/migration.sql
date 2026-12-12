-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "operation_id" TEXT,
ADD COLUMN     "paid_at" TIMESTAMP(3),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "refund_operation_id" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "claimed_by" TEXT,
ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "message_inbox" (
    "id" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_inbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_transfers" (
    "id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "from_wallet_id" TEXT,
    "to_wallet_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "booking_id" TEXT,
    "payment_id" TEXT,
    "actor_id" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "message_inbox_consumer_event_id_key" ON "message_inbox"("consumer", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_user_id_operation_key_key" ON "idempotency_records"("user_id", "operation", "key");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transfers_operation_id_key" ON "wallet_transfers"("operation_id");

-- CreateIndex
CREATE INDEX "wallet_transfers_from_wallet_id_created_at_idx" ON "wallet_transfers"("from_wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "wallet_transfers_to_wallet_id_created_at_idx" ON "wallet_transfers"("to_wallet_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_operation_id_key" ON "payments"("operation_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_refund_operation_id_key" ON "refunds"("refund_operation_id");


-- Preserve the settlement date of historical payments.
UPDATE payments SET paid_at=updated_at WHERE status IN ('COMPLETED','PARTIALLY_REFUNDED','REFUNDED');
ALTER TABLE wallets ADD CONSTRAINT wallet_nonnegative CHECK (balance>=0);
ALTER TABLE wallet_transfers ADD CONSTRAINT wallet_transfer_positive CHECK (amount>0);
