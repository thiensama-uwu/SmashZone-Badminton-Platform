const { PrismaClient, Prisma } = require("../generated/prisma");
const { createPrismaClient } = require("../../../shared/lib/create-prisma-client");

module.exports = {
  prisma: createPrismaClient(PrismaClient, "booking_service"),
  Prisma,
};

