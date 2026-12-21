const { AsyncLocalStorage } = require("node:async_hooks");
const { createId } = require("../utils/ids");
const storage = new AsyncLocalStorage();
const validId = value => typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value);
const context = () => storage.getStore() || {};
function runWithContext(values, action) { return storage.run({ ...context(), ...values }, action); }
function runTask(name, action) {
  return runWithContext({ correlationId: createId("job"), operationId: createId(name) }, action);
}
module.exports = { context, runWithContext, runTask, validId };
