const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const {
  createFixture,
  api,
  request,
} = require("./helpers/alternative-fixture");
test(
  "real alternative search API: filters, OR combinations, pagination, bounds, read-only effects and stale booking conflict",
  { timeout: 180000 },
  async (t) => {
    const f = await createFixture(),
      results = [];
    try {
      const before = await f.snapshot();
      await t.test(
        "admin list can find newly created courts beyond the original first page",
        async () => {
          const query = new URLSearchParams({
            includeInactive: "true",
            includeDeleted: "true",
            sort: "newest",
            limit: "1",
            search: f.prefix,
          });
          const first = await api("GET", "/courts?" + query, f.admin);
          assert.equal(first.pagination.total, 14);
          assert.equal(first.items[0].id, f.inactive.id);
          query.set("page", "2");
          const second = await api("GET", "/courts?" + query, f.admin);
          assert.equal(second.items[0].id, f.missing.id);
        },
      );
      for (let mask = 1; mask < 8; mask++)
        await t.test("checkbox combination " + mask, async () => {
          const groups = f.body.groups.filter((_, i) => mask & (1 << i));
          const r = await api("POST", "/bookings/alternatives", f.token, {
            ...f.body,
            groups,
          });
          assert.deepEqual(Object.keys(r.groups), groups);
          assert.equal(r.search.radiusKm, 5);
          assert.equal(r.search.days, 7);
          for (const group of Object.values(r.groups)) {
            assert.equal(group.items.length, 3);
            assert.equal(group.pageSize, 3);
            assert.equal(group.hasMore, true);
          }
          if (r.groups.otherCourts) {
            assert.equal(r.groups.otherCourts.items[0].courtId, f.courts[2].id);
            assert.ok(
              r.groups.otherCourts.items.every(
                (x) => x.price === 100000 && x.distanceKm <= 5,
              ),
            );
          }
          if (r.groups.otherDays)
            assert.ok(
              r.groups.otherDays.items.every(
                (x) =>
                  x.courtId === f.origin.id &&
                  x.date !== f.date &&
                  JSON.stringify(x.segments) ===
                    JSON.stringify(f.body.segments),
              ),
            );
          if (r.groups.sameDay)
            assert.ok(
              r.groups.sameDay.items.every(
                (x) =>
                  x.courtId === f.origin.id &&
                  x.date === f.date &&
                  x.offsetMinutes !== 0,
              ),
            );
          results.push({ groups, result: r });
        });
      await t.test(
        "pages are three results, exclude booked/missing/inactive/far and never duplicate entries",
        async () => {
          const found = [];
          for (let page = 1; page <= 3; page++) {
            const r = await api("POST", "/bookings/alternatives", f.token, {
              ...f.body,
              groups: ["otherCourts"],
              page,
            });
            assert.equal(r.groups.otherCourts.items.length, 3);
            assert.equal(r.groups.otherCourts.hasMore, page < 3);
            found.push(...r.groups.otherCourts.items.map((x) => x.courtId));
          }
          assert.deepEqual(
            found,
            f.courts.slice(2, 11).map((c) => c.id),
          );
          assert.equal(new Set(found).size, 9);
          const last = await api("POST", "/bookings/alternatives", f.token, {
            ...f.body,
            groups: ["otherDays"],
            page: 3,
          });
          assert.equal(last.groups.otherDays.items.length, 1);
          assert.equal(last.groups.otherDays.hasMore, false);
        },
      );
      await t.test(
        "radius/horizon/whole-play window, empty group and missing origin coordinates",
        async () => {
          const r = await api("POST", "/bookings/alternatives", f.token, {
            ...f.body,
            days: 1,
            radiusKm: 2,
            timeWindow: { startTime: "10:00", endTime: "11:00" },
          });
          assert.equal(r.groups.otherDays.items.length, 1);
          assert.equal(r.groups.sameDay.items.length, 1);
          assert.deepEqual(r.groups.sameDay.items[0].segments, [
            { startTime: "10:00", endTime: "11:00" },
          ]);
          assert.ok(r.groups.otherCourts.items.every((x) => x.distanceKm <= 2));
          const empty = await api("POST", "/bookings/alternatives", f.token, {
            ...f.body,
            groups: ["sameDay"],
            timeWindow: { startTime: "09:00", endTime: "10:00" },
          });
          assert.equal(empty.groups.sameDay.items.length, 0);
        },
      );
      await t.test(
        "invalid controls and unauthorized search are rejected",
        async () => {
          assert.equal(
            (await request("POST", "/bookings/alternatives", null, f.body))
              .status,
            401,
          );
          for (const change of [
            { groups: [] },
            { groups: ["all"] },
            { groups: ["sameDay", "sameDay"] },
            { days: 8 },
            { radiusKm: 20 },
            { page: 101 },
            { pageSize: 20 },
            { date: "2026-02-30" },
            { segments: [{ startTime: "09:15", endTime: "10:00" }] },
          ]) {
            const r = await request("POST", "/bookings/alternatives", f.token, {
              ...f.body,
              ...change,
            });
            assert.equal(r.status, 400);
          }
          assert.equal(
            (
              await request("PATCH", "/courts/" + f.origin.id, f.admin, {
                latitude: 91,
              })
            ).status,
            400,
          );
        },
      );
      await t.test(
        "search, retries and pagination leave bookings, payment, all wallet balances and ledgers unchanged",
        async () => {
          assert.deepEqual(await f.snapshot(), before);
        },
      );
      await t.test(
        "a recommendation occupied after search cannot be booked over",
        async () => {
          const r = await api("POST", "/bookings/alternatives", f.token, {
              ...f.body,
              groups: ["otherCourts"],
            }),
            option = r.groups.otherCourts.items[0];
          await f.hold(option.courtId, option.segments, f.other);
          const rejected = await request("POST", "/bookings/hold", f.token, {
            courtId: option.courtId,
            date: option.date,
            segments: option.segments,
          });
          assert.equal(rejected.status, 409);
          assert.equal(rejected.data.code, "SLOT_UNAVAILABLE");
          assert.deepEqual(await f.snapshot(), before);
          results.push({ staleOption: option, response: rejected });
        },
      );
      fs.writeFileSync(
        "artifacts/alternative-search-api-result.json",
        JSON.stringify(
          {
            testedAt: new Date().toISOString(),
            before,
            after: await f.snapshot(),
            results,
          },
          null,
          2,
        ),
      );
    } finally {
      await f.cleanup();
    }
  },
);
