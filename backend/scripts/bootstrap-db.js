const { execFileSync } = require("node:child_process");
const { getProtectedCounts } = require("../prisma/seed-guard");
const names = ["auth", "user", "court", "booking", "payment"];
async function main() {
  execFileSync(process.execPath, [require.resolve("./prisma-all"), "deploy"], {
    stdio: "inherit",
  });
  const clients = Object.fromEntries(
    names.map((name) => [
      name,
      require(`../${name}-service/src/data/prisma`).prisma,
    ]),
  );
  try {
    const counts = await getProtectedCounts(clients);
    if (Object.values(counts).some((n) => n > 0)) {
      if (process.env.DEMO_MODE === "true")
        execFileSync(
          process.execPath,
          [require.resolve("./apply-demo-locations")],
          { stdio: "inherit" },
        );
      console.log("Existing data retained; demo seed skipped.");
      return;
    }
  } finally {
    await Promise.all(
      Object.values(clients).map((client) => client.$disconnect()),
    );
  }
  execFileSync(process.execPath, [require.resolve("../prisma/seed")], {
    stdio: "inherit",
  });
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
