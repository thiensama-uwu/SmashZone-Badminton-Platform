function startReminderCron(service, config) {
  const interval = config.reminderCronIntervalMs;
  if (!Number.isInteger(interval) || interval < 1000 || interval > 2147483647)
    throw new Error("Invalid REMINDER_CRON_INTERVAL_MS");
  const run = () => {
    service.runReminderSweep().then((summary) => {
      config.logger.info("Reminder sweep", summary);
    }).catch((error) => {
      config.logger.warn("Reminder cron sweep failed; will retry", {
        reason: error.message,
      });
    });
  };

  // Run initial sweep shortly after startup so dependencies have time to settle
  const initialTimer = setTimeout(run, Math.min(5000, interval / 2));
  const intervalTimer = setInterval(run, config.reminderCronIntervalMs);
  initialTimer.unref();
  intervalTimer.unref();

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}

module.exports = {
  startReminderCron,
};
