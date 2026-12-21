function createPrismaClient(PrismaClientCtor, serviceName) {
  const globalKey = `__prisma_${serviceName}`;
  if (process.env.NODE_ENV !== "production" && global[globalKey]) {
    return global[globalKey];
  }

  const client = new PrismaClientCtor({
    errorFormat: "minimal",
    transactionOptions: { maxWait: 15000, timeout: 20000 },
  });
  if (process.env.NODE_ENV !== "production") {
    global[globalKey] = client;
  }
  return client;
}

module.exports = {
  createPrismaClient,
};
