const test = require("node:test");
const assert = require("node:assert/strict");
const { stableResponse } = require("./helpers/stable-response");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const base = process.env.GATEWAY_URL || "http://127.0.0.1:3100";
if (!["http://127.0.0.1:3100", "http://127.0.0.1:3190"].includes(base))
  throw Error("Requires the isolated Docker demo gateway on 3100");
const evidenceFile = path.resolve(
  __dirname,
  "../../artifacts/confirmed-overlap-api-result.json",
);
const evidence = {
  startedAt: new Date().toISOString(),
  gateway: base,
  cases: [],
};
async function request(method, route, token, body, key) {
  const response = await fetch(base + route, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, body: await response.json() };
}
async function api(...args) {
  const result = await request(...args);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${args[0]} ${args[1]}: ${result.status} ${result.body?.message || ""}`,
  );
  return result.body;
}
async function eventually(read, check) {
  for (let i = 0; i < 80; i++) {
    const result = await read();
    if (check(result)) return result;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail("Event propagation did not finish");
}
test(
  "confirmed paid booking rejects exact and partial HTTP overlaps without changing the old booking or balances",
  { timeout: 120000 },
  async (t) => {
    const runId = randomUUID();
    const password = "DemoPass123!";
    const admin = (
      await api("POST", "/auth/login", null, {
        email: "admin@badminton.local",
        password: "Password@123",
      })
    ).accessToken;
    async function customer(label) {
      return (
        await api("POST", "/auth/register", null, {
          email: `confirmed.${label}.${runId}@example.com`,
          password,
          fullName: "Confirmed overlap " + label,
        })
      ).accessToken;
    }
    const owner = await customer("owner");
    const challenger = await customer("challenger");
    const courtName = "Confirmed overlap " + runId;
    const court = await api("POST", "/courts", admin, {
      name: courtName,
      defaultPrice: 100000,
      address: "Vị trí mô phỏng kiểm thử",
      latitude: 15,
      longitude: 107,
    });
    const date = new Date(Date.now() + 15 * 86400000)
      .toISOString()
      .slice(0, 10);
    let bookingId, paymentId, systemBefore;
    const slots = (startTime, endTime) => ({
      courtId: court.id,
      date,
      segments: [{ startTime, endTime }],
    });
    try {
      assert.equal((await api("GET", "/wallet/me", owner)).balance, 500000);
      assert.equal(
        (await api("GET", "/wallet/me", challenger)).balance,
        500000,
      );
      systemBefore = (await api("GET", "/wallet/system", admin)).balance;
      const held = await api(
        "POST",
        "/bookings/hold",
        owner,
        slots("09:00", "10:00"),
        randomUUID(),
      );
      bookingId = held.booking.id;
      const booking = await api("POST", "/bookings", owner, { bookingId });
      assert.equal(booking.totalAmount, 100000);
      const payment = await eventually(
        () => api("GET", `/payments/by-booking/${bookingId}`, owner),
        (p) => !!p,
      );
      paymentId = payment.id;
      await api("POST", `/payments/${paymentId}/pay`, owner, {}, randomUUID());
      await eventually(
        () => api("GET", `/bookings/${bookingId}`, owner),
        (b) => b.status === "CONFIRMED",
      );
      async function snapshot() {
        const [
          original,
          payment,
          payer,
          other,
          system,
          payerLedger,
          otherLedger,
          payerBookings,
          otherBookings,
          availability,
        ] = await Promise.all([
          api("GET", `/bookings/${bookingId}`, owner),
          api("GET", `/payments/${paymentId}`, owner),
          api("GET", "/wallet/me", owner),
          api("GET", "/wallet/me", challenger),
          api("GET", "/wallet/system", admin),
          api("GET", "/wallet/history", owner),
          api("GET", "/wallet/history", challenger),
          api("GET", "/bookings/history", owner),
          api("GET", "/bookings/history", challenger),
          api("GET", `/courts/availability?courtId=${court.id}&date=${date}`),
        ]);
        return stableResponse({
          original,
          payment,
          payer,
          other,
          system,
          payerLedger,
          otherLedger,
          payerBookings,
          otherBookings,
          occupied: availability.slots.filter(
            (s) => s.startTime >= "09:00" && s.startTime < "10:00",
          ),
        });
      }
      const before = await snapshot();
      assert.equal(before.original.status, "CONFIRMED");
      assert.equal(before.payment.status, "COMPLETED");
      assert.equal(before.payer.balance, 400000);
      assert.equal(before.other.balance, 500000);
      assert.equal(before.system.balance, systemBefore + 100000);
      assert.equal(before.original.reservations.length, 1);
      assert.equal(before.original.reservations[0].status, "BOOKED");
      assert.equal(before.occupied.length, 2);
      assert.ok(
        before.occupied.every(
          (s) => s.status === "BOOKED" && s.bookingId === bookingId,
        ),
      );
      const cases = [
        ["exact same payer", owner, "09:00", "10:00"],
        ["exact other payer", challenger, "09:00", "10:00"],
        ["overlap start boundary", challenger, "08:30", "09:30"],
        ["overlap end boundary", challenger, "09:30", "10:30"],
        ["contain entire confirmed booking", challenger, "08:30", "10:30"],
        ["inside confirmed booking", challenger, "09:00", "09:30"],
      ];
      evidence.fixture = {
        courtId: court.id,
        bookingId,
        paymentId,
        date,
        startTime: "09:00",
        endTime: "10:00",
        amount: 100000,
      };
      evidence.before = before;
      for (const [label, actor, start, end] of cases)
        await t.test(label, async () => {
          const input = slots(start, end);
          const response = await request(
            "POST",
            "/bookings/hold",
            actor,
            input,
            randomUUID(),
          );
          const item = {
            label,
            request: { method: "POST", path: "/bookings/hold", body: input },
            response,
          };
          evidence.cases.push(item);
          assert.equal(response.status, 409);
          assert.equal(response.body.code, "SLOT_UNAVAILABLE");
          assert.equal(
            response.body.message,
            "Khung giờ vừa được người khác đặt. Vui lòng chọn phương án khác.",
          );
          assert.equal(response.body.details.alternatives.sameDay.length, 3);
          assert.equal(response.body.details.alternatives.otherDays.length, 3);
          assert.deepEqual(
            await snapshot(),
            before,
            "Rejected request changed booking, payment, wallets, ledgers, history or reservations",
          );
          item.unchanged = true;
          console.log(
            `${label}: HTTP ${response.status} ${response.body.code}; booking/payment/wallets/ledgers unchanged`,
          );
        });
      await t.test(
        "nine concurrent exact and partial overlaps from another customer",
        async () => {
          const results = await Promise.all(
            Array.from({ length: 9 }, (_, i) => {
              const c = cases[1 + (i % (cases.length - 1))];
              return request(
                "POST",
                "/bookings/hold",
                challenger,
                slots(c[2], c[3]),
                randomUUID(),
              );
            }),
          );
          evidence.concurrent = results;
          assert.ok(
            results.every(
              (r) => r.status === 409 && r.body.code === "SLOT_UNAVAILABLE",
            ),
          );
          assert.deepEqual(await snapshot(), before);
        },
      );
      evidence.after = await snapshot();
      assert.deepEqual(evidence.after, before);
      evidence.result = evidence.cases.every((c) => c.unchanged)
        ? "PASS"
        : "FAIL";
      console.log(
        JSON.stringify({
          bookingStatus: evidence.after.original.status,
          paymentStatus: evidence.after.payment.status,
          payerBalance: evidence.after.payer.balance,
          otherCustomerBalance: evidence.after.other.balance,
          systemBeforePayment: systemBefore,
          systemAfterAttempts: evidence.after.system.balance,
          originalBookingVersion: evidence.after.original.version,
          oldBookingUnchanged: true,
          rejectedRequests: evidence.cases.length + evidence.concurrent.length,
        }),
      );
    } finally {
      evidence.finishedAt = new Date().toISOString();
      fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
      fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2) + "\n");
      if (bookingId) {
        await api(
          "POST",
          `/bookings/${bookingId}/cancel`,
          owner,
          {},
          randomUUID(),
        );
        await eventually(
          () => api("GET", `/bookings/${bookingId}`, owner),
          (b) => b.status === "REFUNDED" || b.status === "CANCELLED",
        );
        assert.equal((await api("GET", "/wallet/me", owner)).balance, 500000);
        assert.equal(
          (await api("GET", "/wallet/system", admin)).balance,
          systemBefore,
        );
        console.log(
          "Cleanup: only test booking canceled and test payment refunded; payer restored to 500000 and system restored.",
        );
      }
      assert.equal(
        (await api("GET", `/courts/${court.id}`, admin)).name,
        courtName,
      );
      await api("DELETE", `/courts/${court.id}`, admin);
      console.log(
        "Full HTTP responses and before/after snapshots: artifacts/confirmed-overlap-api-result.json",
      );
    }
  },
);
