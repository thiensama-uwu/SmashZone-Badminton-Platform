const test = require("node:test"), assert = require("node:assert/strict");
const { requireAuth } = require("./auth"), { signAccessToken } = require("../utils/jwt");
test("existing JWT requires a live active account and uses current roles", async () => {
  const jwtSecret = "test-only", token = signAccessToken({ sub: "u", roles: ["admin"] }, jwtSecret);
  const req = () => ({ headers: { authorization: "Bearer " + token } });
  let state = "active";
  const middleware = requireAuth({ jwtSecret, checkAccount: async () => {
    if (state !== "active") throw Object.assign(Error(state), { status: state === "locked" ? 401 : 503 });
    return { roles: ["customer"] };
  } });
  const r = req(); let error; await middleware(r, {}, e => error = e);
  assert.equal(error, undefined); assert.deepEqual(r.auth.roles, ["customer"]);
  state = "locked"; await middleware(req(), {}, e => error = e); assert.equal(error.status, 401);
  state = "offline"; await middleware(req(), {}, e => error = e); assert.equal(error.status, 503);
});
