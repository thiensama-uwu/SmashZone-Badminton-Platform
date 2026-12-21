const { AppError } = require("./errors");
const { createLogger } = require("./logger");
// One process-local breaker per explicitly selected dependency. No cached data fallback.
class CircuitBreaker {
  constructor({ threshold = 3, resetMs = 15000, clock = Date.now, onChange = () => {} } = {}) {
    Object.assign(this, { threshold, resetMs, clock, onChange });
    this.state = "CLOSED"; this.failures = 0; this.generation = 0;
  }
  transition(state) {
    this.state = state; this.generation++;
    this.onChange(state);
  }
  async execute(action) {
    if (this.state === "OPEN") {
      if (this.clock() < this.openUntil) throw this.unavailable();
      this.transition("HALF_OPEN");
    }
    if (this.state === "HALF_OPEN" && this.probing) throw this.unavailable();
    const probe = this.state === "HALF_OPEN", generation = this.generation;
    if (probe) this.probing = true;
    try {
      const result = await action();
      if (generation === this.generation) {
        this.failures = 0;
        if (probe) this.transition("CLOSED");
      }
      return result;
    } catch (error) {
      // Business 4xx responses prove the dependency is reachable.
      const dependencyFailure = error.status >= 500 || !error.status;
      if (generation === this.generation) {
        if (dependencyFailure && (probe || ++this.failures >= this.threshold)) {
          this.openUntil = this.clock() + this.resetMs;
          this.transition("OPEN");
        } else if (!dependencyFailure) {
          this.failures = 0;
          if (probe) this.transition("CLOSED");
        }
      }
      throw error;
    } finally { if (probe) this.probing = false; }
  }
  unavailable() { return new AppError(503, "CIRCUIT_OPEN", "Dịch vụ đang phục hồi.", null, { retryable: true, origin: "upstream" }); }
}
const breakers = new Map();
function dependencyCircuit(key) {
  if (!breakers.has(key)) breakers.set(key, new CircuitBreaker({
    onChange: state => createLogger().warn("Dependency circuit changed", { dependency: key, state }),
  }));
  return breakers.get(key);
}
module.exports = { CircuitBreaker, dependencyCircuit };
