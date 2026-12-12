const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
class PaymentService {
  constructor({ repository, config, outboxWorker, httpClient = requestJson }) {
    this.repository = repository;
    this.config = config;
    this.outboxWorker = outboxWorker;
    this.httpClient = httpClient;
  }
  wake() {
    this.outboxWorker?.wakeUp();
  }
  async getWallet(actor) {
    const result = await this.repository.getWallet(actor.sub);
    this.wake();
    return result;
  }
  async history(actor) {
    return this.repository.walletHistory(actor.sub);
  }
  async system() {
    return this.repository.getSystemWallet();
  }
  async topUp(input, actor, key) {
    if (!actor?.roles?.includes("admin"))
      throw new AppError(403, "FORBIDDEN", "Chỉ quản trị viên được nạp tiền.");
    const profiles = await this.httpClient(
      "GET",
      `${this.config.userServiceUrl}/internal/profiles/batch?ids=${encodeURIComponent(input.userId)}`,
      { headers: { "x-internal-token": this.config.internalServiceToken } },
    );
    if (!profiles.items?.some((p) => p.userId === input.userId))
      throw new AppError(
        404,
        "USER_NOT_FOUND",
        "Không tìm thấy người nhận tiền.",
      );
    const result = await this.repository.topUp(
      input.userId,
      input.amount,
      actor,
      key,
      input.note,
    );
    this.wake();
    return result;
  }
  async pay(id, actor, key, correlationId) {
    try {
      const result = await this.repository.pay(id, actor, key, correlationId);
      if (result.expired)
        throw new AppError(
          409,
          "PAYMENT_EXPIRED",
          "Yêu cầu thanh toán đã hết hạn. Vui lòng đặt lại.",
        );
      return result;
    } finally {
      this.wake();
    }
  }
  async byBooking(id, actor, operationId) {
    return this.repository.byBooking(id, actor, operationId);
  }
  async chargeByBooking(bookingId, actor, correlationId) {
    if (!actor?.roles?.some((r) => ["admin", "staff"].includes(r)))
      throw new AppError(403, "FORBIDDEN", "Staff role required.");
    let payment = null;
    for (let i = 0; i < 50; i++) {
      payment = await this.byBooking(bookingId, actor);
      if (payment) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!payment)
      throw new AppError(
        503,
        "PAYMENT_NOT_READY",
        "Yêu cầu thanh toán đang được chuẩn bị. Vui lòng thử lại.",
      );
    return this.pay(
      payment.id,
      actor,
      `staff:${payment.operationId}`,
      correlationId,
    );
  }
  async getPayment(id, actor) {
    return this.repository.getPayment(id, actor);
  }
  async listRefunds() {
    return this.repository.listRefunds();
  }
  async sweepPendingPayments() {
    await this.repository.sweep();
    this.wake();
  }
}
module.exports = { PaymentService };
