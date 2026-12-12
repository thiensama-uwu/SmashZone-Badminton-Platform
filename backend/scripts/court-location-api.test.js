const test = require("node:test"),
  assert = require("node:assert/strict"),
  { randomUUID } = require("node:crypto"),
  fs = require("node:fs");
const { api, request } = require("./helpers/alternative-fixture");
test(
  "court image/location API contract, customer visibility and live radius updates",
  { timeout: 90000 },
  async (t) => {
    const id = randomUUID(),
      courts = [],
      results = [];
    const admin = (
      await api("POST", "/auth/login", null, {
        email: "admin@badminton.local",
        password: "Password@123",
      })
    ).accessToken;
    const customer = (
      await api("POST", "/auth/register", null, {
        email: "location.api." + id + "@example.com",
        password: "DemoPass123!",
        fullName: "Location API",
      })
    ).accessToken;
    const base = {
      name: "Location " + id,
      address: "Vị trí giả lập gốc",
      latitude: 15,
      longitude: 107,
      defaultPrice: 100000,
      imageUrl: "/courts/default-court.svg",
    };
    try {
      const origin = await api("POST", "/courts", admin, base);
      courts.push(origin);
      const target = await api("POST", "/courts", admin, {
        ...base,
        name: base.name + " target",
        address: "Vị trí xa cũ",
        latitude: 15.1,
      });
      courts.push(target);
      const wallet = await api("GET", "/wallet/me", customer),
        history = await api("GET", "/wallet/history", customer);
      await t.test(
        "creating courts without an address or either coordinate is rejected",
        async () => {
          for (const patch of [
            { address: undefined },
            { address: "   " },
            { latitude: undefined },
            { longitude: undefined },
            { latitude: 91 },
            { imageUrl: "/courts/../a.svg" },
          ]) {
            const r = await request("POST", "/courts", admin, {
              ...base,
              ...patch,
            });
            if (r.status === 201) courts.push(r.data);
            results.push(r);
            assert.equal(r.status, 400);
          }
        },
      );
      await t.test(
        "saving a complete editor payload with the existing static image succeeds",
        async () => {
          const r = await request("PATCH", "/courts/" + target.id, admin, {
            ...base,
            name: target.name,
            address: target.address,
            latitude: target.latitude,
            longitude: target.longitude,
            status: "ACTIVE",
            additionalImages: [],
            policy: {
              refundBeforeHours: 24,
              refundPercent: 100,
              rescheduleBeforeHours: 6,
            },
          });
          results.push(r);
          assert.equal(r.status, 200);
          assert.equal(r.data.imageUrl, base.imageUrl);
        },
      );
      await t.test(
        "location changes require address and both coordinates in one PATCH and failed changes do not write",
        async () => {
          const before = await api("GET", "/courts/" + target.id);
          for (const body of [
            { address: "New address only" },
            { latitude: 15.01 },
            { latitude: 15.01, longitude: 107 },
            { address: "New", latitude: 15.01 },
            { address: "New", latitude: null, longitude: null },
          ]) {
            const r = await request(
              "PATCH",
              "/courts/" + target.id,
              admin,
              body,
            );
            results.push(r);
            assert.equal(r.status, 400);
          }
          assert.deepEqual(await api("GET", "/courts/" + target.id), before);
        },
      );
      await t.test(
        "customers see the saved location and the radius immediately follows new coordinates",
        async () => {
          const body = {
            courtId: origin.id,
            date: new Date(Date.now() + 20 * 86400000)
              .toISOString()
              .slice(0, 10),
            segments: [{ startTime: "09:00", endTime: "10:00" }],
            groups: ["otherCourts"],
            radiusKm: 5,
          };
          const search = () =>
            api("POST", "/bookings/alternatives", customer, body);
          assert.equal(
            (await search()).groups.otherCourts.items.some(
              (c) => c.courtId === target.id,
            ),
            false,
          );
          const changed = await api("PATCH", "/courts/" + target.id, admin, {
            address: "Vị trí gần mới (giả lập)",
            latitude: 15.01,
            longitude: 107,
            imageUrl: base.imageUrl,
          });
          const publicCourt = await api("GET", "/courts/" + target.id);
          assert.equal(publicCourt.address, changed.address);
          assert.equal(publicCourt.latitude, 15.01);
          assert.equal(publicCourt.longitude, 107);
          const near = (await search()).groups.otherCourts.items.find(
            (c) => c.courtId === target.id,
          );
          assert.ok(near);
          assert.ok(near.distanceKm < 2);
          assert.equal(near.address, changed.address);
          await api("PATCH", "/courts/" + target.id, admin, {
            address: "Vị trí xa mới (giả lập)",
            latitude: 15.15,
            longitude: 107,
          });
          assert.equal(
            (await search()).groups.otherCourts.items.some(
              (c) => c.courtId === target.id,
            ),
            false,
          );
        },
      );
      await t.test(
        "geocoding is restricted to admin and validates queries before contacting upstream",
        async () => {
          assert.equal(
            (await request("GET", "/courts/location/search?query=Demo")).status,
            401,
          );
          assert.equal(
            (
              await request(
                "GET",
                "/courts/location/search?query=Demo",
                customer,
              )
            ).status,
            403,
          );
          assert.equal(
            (await request("GET", "/courts/location/search?query=a", admin))
              .status,
            400,
          );
          assert.equal(
            (
              await request(
                "GET",
                "/courts/location/reverse?latitude=91&longitude=107",
                admin,
              )
            ).status,
            400,
          );
        },
      );
      await t.test(
        "editing location and searching leave customer balance, ledger and bookings unchanged",
        async () => {
          assert.deepEqual(await api("GET", "/wallet/me", customer), wallet);
          assert.deepEqual(
            await api("GET", "/wallet/history", customer),
            history,
          );
          assert.equal(
            (await api("GET", "/bookings/history", customer)).items.length,
            0,
          );
        },
      );
      fs.writeFileSync(
        "artifacts/court-location-api-result.json",
        JSON.stringify(
          { testedAt: new Date().toISOString(), results },
          null,
          2,
        ),
      );
    } finally {
      for (const c of courts) {
        const current = await api("GET", "/courts/" + c.id, admin);
        assert.equal(current.name, c.name);
        await api("DELETE", "/courts/" + c.id, admin);
      }
    }
  },
);
