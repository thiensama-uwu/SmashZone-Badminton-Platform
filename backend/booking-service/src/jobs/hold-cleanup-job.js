function startHoldSweep(service, config) {
  setInterval(() => {
    service.sweepExpiredHolds().catch((error) => {
      config.logger.error("Hold sweep failed", { error });
    });
  }, config.holdSweepIntervalMs);
}

module.exports = {
  startHoldSweep,
};
