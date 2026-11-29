function startReminderCron(service, config) {
  const run = () => {
    service.runReminderSweep().catch((error) => {
      config.logger.error("Reminder cron sweep failed", { reason: error.message });
    });
  };

  // Run initial sweep shortly after startup so broker connection has time to settle
  const initialTimer = setTimeout(run, 5000);
  const intervalTimer = setInterval(run, config.reminderCronIntervalMs);

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}

module.exports = {
  startReminderCron,
};
