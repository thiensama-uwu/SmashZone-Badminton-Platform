function startReconcileJob(service, config) {
  setInterval(() => {
    service.sweepPendingPayments().catch((error) => {
      config.logger.error("Payment timeout sweep failed", { error });
    });
  }, config.reconcileIntervalMs);
}

module.exports = {
  startReconcileJob,
};
