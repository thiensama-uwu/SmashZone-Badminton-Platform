function createPrismaClient(PrismaClientCtor, serviceName) {
  const globalKey = `__prisma_${serviceName}`;
  if (process.env.NODE_ENV !== "production" && global[globalKey]) {
    return global[globalKey];
  }

  const client = new PrismaClientCtor();
  if (process.env.NODE_ENV !== "production") {
    global[globalKey] = client;
  }
  return client;
}

module.exports = {
  createPrismaClient,
};

