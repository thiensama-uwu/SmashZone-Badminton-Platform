const PROTECTED_COUNTS = [
  {
    key: "authUsers",
    label: "auth users",
    model: "authUser",
    clientKey: "auth",
  },
  {
    key: "profiles",
    label: "profiles",
    model: "userProfile",
    clientKey: "user",
  },
  { key: "courts", label: "courts", model: "court", clientKey: "court" },
  {
    key: "bookings",
    label: "bookings",
    model: "booking",
    clientKey: "booking",
  },
  {
    key: "payments",
    label: "payments",
    model: "payment",
    clientKey: "payment",
  },
];

function isForceSeedEnabled(env = process.env) {
  return String(env.FORCE_SEED || "").toLowerCase() === "true";
}

function resolveClient(prismaOrClients, clientKey, model) {
  if (prismaOrClients && typeof prismaOrClients[model]?.count === "function") {
    return prismaOrClients;
  }
  if (
    prismaOrClients &&
    typeof prismaOrClients[clientKey]?.[model]?.count === "function"
  ) {
    return prismaOrClients[clientKey];
  }
  return prismaOrClients;
}

async function getProtectedCounts(prismaOrClients) {
  const entries = await Promise.all(
    PROTECTED_COUNTS.map(async ({ key, model, clientKey }) => {
      const client = resolveClient(prismaOrClients, clientKey, model);
      return [key, await client[model].count()];
    }),
  );
  return Object.fromEntries(entries);
}

function formatNonEmptyCounts(counts) {
  return PROTECTED_COUNTS.filter(({ key }) => Number(counts[key] || 0) > 0)
    .map(({ key, label }) => `${label}=${counts[key]}`)
    .join(", ");
}

async function assertSeedAllowed(prismaOrClients, env = process.env) {
  if (isForceSeedEnabled(env)) {
    return;
  }

  const counts = await getProtectedCounts(prismaOrClients);
  const nonEmptySummary = formatNonEmptyCounts(counts);
  if (nonEmptySummary) {
    throw new Error(
      `Refusing to run seed because database already has data (${nonEmptySummary}). ` +
        "Set FORCE_SEED=true only if you intentionally want to seed this database.",
    );
  }
}

module.exports = {
  assertSeedAllowed,
  getProtectedCounts,
  isForceSeedEnabled,
};
