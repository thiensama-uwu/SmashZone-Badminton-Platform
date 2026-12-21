class AppError extends Error {
  constructor(status, code, message, details, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.status = status || 500;
    this.code = code || "INTERNAL_ERROR";
    this.details = details || null;
    Object.assign(this, options);
  }
}
function isRetryable(error) {
  if (typeof error?.retryable === "boolean") return error.retryable;
  if (error instanceof SyntaxError || ["ZodError", "PrismaClientValidationError"].includes(error?.name)) return false;
  if (["P2002", "P2003", "P2025", "INVALID_EVENT"].includes(error?.code)) return false;
  if (error?.status >= 400 && error.status < 500) return [408, 425, 429].includes(error.status);
  return true; // Unknown faults get bounded broker retries, then DLQ for inspection.
}
function normalizeError(error) {
  if (error instanceof AppError) return error;
  const known = {
    P2002: [409, "CONFLICT", "Dữ liệu đã tồn tại."],
    P2003: [409, "REFERENCE_CONFLICT", "Dữ liệu đang được sử dụng."],
    P2025: [404, "NOT_FOUND", "Không tìm thấy dữ liệu."],
    P1001: [503, "DATABASE_UNAVAILABLE", "Dịch vụ đang tạm gián đoạn."],
    P1002: [503, "DATABASE_UNAVAILABLE", "Dịch vụ đang tạm gián đoạn."],
    P1017: [503, "DATABASE_UNAVAILABLE", "Dịch vụ đang tạm gián đoạn."],
    P2024: [503, "DATABASE_UNAVAILABLE", "Dịch vụ đang tạm gián đoạn."],
  }[error?.code];
  if (known) return new AppError(...known, null, { cause: error });
  if (error?.type === "entity.parse.failed") return new AppError(400, "INVALID_JSON", "Nội dung JSON không hợp lệ.");
  if (error?.type === "entity.too.large" || error?.code === "LIMIT_FILE_SIZE") return new AppError(413, "PAYLOAD_TOO_LARGE", "Nội dung vượt quá dung lượng cho phép.");
  if (error?.name === "MulterError") return new AppError(400, "VALIDATION_ERROR", "Tệp tải lên không hợp lệ.");
  return new AppError(500, "INTERNAL_ERROR", "Hệ thống gặp lỗi. Vui lòng thử lại sau.", null, { cause: error });
}
function errorResponse(error, correlationId) {
  const err = normalizeError(error), internal = err.status >= 500;
  return { code: err.code, message: internal
    ? (err.status === 500 ? "Hệ thống gặp lỗi. Vui lòng thử lại sau." : "Dịch vụ đang tạm gián đoạn. Vui lòng thử lại.")
    : err.message, details: internal ? null : require("./logger").sanitize(err.details), correlation_id: correlationId || null };
}
module.exports = { AppError, isRetryable, normalizeError, errorResponse };
