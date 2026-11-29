const { PrismaClient, Prisma } = require("../generated/prisma");
const { createPrismaClient } = require("../../../shared/lib/create-prisma-client");

module.exports = {
  prisma: createPrismaClient(PrismaClient, "payment_service"),
  Prisma,
};

