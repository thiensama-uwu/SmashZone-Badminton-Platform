function createRateLimiter({ limit, windowMs, lockMs = 0 }) {
  const bucket = new Map();

  function isAllowed(key) {
    const now = Date.now();
    const current = bucket.get(key) || {
      count: 0,
      resetAt: now + windowMs,
      lockUntil: 0,
    };

    if (current.lockUntil && current.lockUntil > now) {
      return { allowed: false, remaining: 0, resetAt: current.lockUntil };
    }

    if (current.resetAt <= now) {
      current.count = 0;
      current.resetAt = now + windowMs;
    }

    current.count += 1;
    if (current.count > limit) {
      current.lockUntil = lockMs ? now + lockMs : current.resetAt;
      bucket.set(key, current);
      return { allowed: false, remaining: 0, resetAt: current.lockUntil };
    }

    bucket.set(key, current);
    return {
      allowed: true,
      remaining: Math.max(limit - current.count, 0),
      resetAt: current.resetAt,
    };
  }
  isAllowed.inspect = (key) => {
    const c = bucket.get(key);
    return { allowed: !c?.lockUntil || c.lockUntil <= Date.now() };
  };
  isAllowed.reset = (key) => bucket.delete(key);
  return isAllowed;
}

module.exports = { createRateLimiter };
