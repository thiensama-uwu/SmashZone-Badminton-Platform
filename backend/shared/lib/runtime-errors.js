const { createLogger } = require("./logger");
function installFatalLogging(service) {
  const logger = createLogger(service);
  const fatal = reason => {
    const error = reason instanceof Error ? reason : new Error("Unhandled rejection", { cause: reason });
    logger.error("Process stopped after fatal error", { errorCode: "PROCESS_FATAL", error });
    // Do not continue serving after an uncaught exception. Docker handles restart.
    process.exit(1);
  };
  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);
  return logger;
}
module.exports = { installFatalLogging };
