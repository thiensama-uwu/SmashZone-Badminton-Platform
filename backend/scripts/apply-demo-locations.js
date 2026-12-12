const { prisma } = require("../court-service/src/data/prisma");
const {
  CourtRepository,
} = require("../court-service/src/repositories/court-repository");
async function main() {
  if (process.env.DEMO_MODE !== "true")
    throw Error("Demo location update requires DEMO_MODE=true");
  try {
    const repository = new CourtRepository();
    for (const seed of require("../prisma/demo-courts")) {
      const court = await prisma.court.findUnique({ where: { id: seed.id } });
      if (
        !court ||
        court.deletedAt ||
        (court.name !== seed.legacyName && court.name !== seed.name)
      )
        continue;
      if (
        court.name === seed.name &&
        court.latitude !== null &&
        court.longitude !== null
      ) {
        if (
          [
            "/courts/quan-khu-5.svg",
            "/courts/chi-lang.svg",
            "/courts/son-tra.svg",
            "/courts/tien-son.svg",
          ].includes(court.imageUrl)
        )
          await repository.updateCourt(seed.id, { imageUrl: seed.imageUrl });
        continue;
      }
      const { id, legacyName, ...data } = seed;
      await repository.updateCourt(id, data);
      console.log("Applied fixed demo location: " + data.name);
    }
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
