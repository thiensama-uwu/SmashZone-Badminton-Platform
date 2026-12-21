const { prisma } = require("../data/prisma");
const {
  DbOutboxRepository,
  enqueue,
} = require("../../../shared/lib/db-messaging");

const IMAGE_MARKER_PREFIX = "\n\n[[CB_IMAGES]]";

function generateSlug(name) {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function splitDescriptionAndImages(description) {
  const raw = String(description || "");
  const idx = raw.indexOf(IMAGE_MARKER_PREFIX);
  if (idx === -1) return { description: raw || null, additionalImages: [] };

  const text = raw.slice(0, idx).trim();
  const payload = raw.slice(idx + IMAGE_MARKER_PREFIX.length).trim();
  try {
    const parsed = JSON.parse(payload);
    const additionalImages = Array.isArray(parsed)
      ? parsed.slice(0, 5).filter(Boolean)
      : [];
    return { description: text || null, additionalImages };
  } catch {
    return { description: raw || null, additionalImages: [] };
  }
}

function mergeDescriptionAndImages(description, additionalImages) {
  const base = String(description || "").trim();
  const images = Array.isArray(additionalImages)
    ? additionalImages.filter(Boolean).slice(0, 5)
    : [];
  if (images.length === 0) return base || null;
  return `${base}${IMAGE_MARKER_PREFIX}${JSON.stringify(images)}`;
}

function mapCourtOutput(court) {
  if (!court) return court;
  const { description, additionalImages } = splitDescriptionAndImages(
    court.description,
  );
  return {
    ...court,
    description,
    additionalImages,
  };
}

class CourtRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "courtOutboxEvent");
  }
  async writeCourt(eventType, action) {
    return prisma.$transaction(async (tx) => {
      const result = await action(tx);
      const courtId = result.courtId || result.id;
      await tx.court.update({
        where: { id: courtId },
        data: { version: { increment: 1 } },
      });
      const court = await tx.court.findUnique({
        where: { id: courtId },
        include: { priceSchedules: true, policy: true },
      });
      await enqueue(
        tx,
        "courtOutboxEvent",
        court.deletedAt ? "court.deleted" : eventType,
        courtId,
        { courtId, version: court.version, court: mapCourtOutput(court) },
      );
      return result.courtId ? result : mapCourtOutput(court);
    });
  }
  async listCourts({
    page = 1,
    limit = 20,
    search = "",
    includeInactive = false,
    includeDeleted = false,
    sort = "oldest",
  }) {
    const where = {
      ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
      ...(!includeInactive ? { status: "ACTIVE", deletedAt: null } : {}),
      ...(includeInactive && !includeDeleted ? { deletedAt: null } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.court.findMany({
        where,
        include: { priceSchedules: true, policy: true, slotTemplates: true },
        skip: (page - 1) * limit,
        take: limit,
        orderBy:
          sort === "name"
            ? [{ name: "asc" }, { id: "asc" }]
            : [
                { createdAt: sort === "newest" ? "desc" : "asc" },
                { id: "asc" },
              ],
      }),
      prisma.court.count({ where }),
    ]);

    return { items: items.map(mapCourtOutput), total };
  }

  async listCourtsByIds(ids, { activeOnly = false } = {}) {
    if (!ids.length) return [];
    const items = await prisma.court.findMany({
      where: {
        id: { in: ids },
        ...(activeOnly ? { status: "ACTIVE", deletedAt: null } : {}),
      },
      include: { priceSchedules: true, policy: true },
    });
    return items.map(mapCourtOutput);
  }

  async listActiveCourts({ limit = 3, excludeIds = [] } = {}) {
    const items = await prisma.court.findMany({
      where: {
        status: "ACTIVE",
        deletedAt: null,
        ...(excludeIds.length ? { id: { notIn: excludeIds } } : {}),
      },
      include: { priceSchedules: true, policy: true },
      take: limit,
      orderBy: { createdAt: "asc" },
    });
    return items.map(mapCourtOutput);
  }

  async countActiveCourts() {
    return prisma.court.count({ where: { status: "ACTIVE", deletedAt: null } });
  }

  async alternativeCatalog() {
    return prisma.court.findMany({
      where: {
        status: "ACTIVE",
        deletedAt: null,
        latitude: { not: null },
        longitude: { not: null },
      },
      include: { priceSchedules: true, slotTemplates: true },
    });
  }

  async createCourt(input) {
    const defaultSlots = Array.from({ length: 32 }, (_, i) => {
      const m = 360 + i * 30;
      const hm = (n) =>
        String(Math.floor(n / 60)).padStart(2, "0") +
        ":" +
        String(n % 60).padStart(2, "0");
      return { startTime: hm(m), endTime: hm(m + 30) };
    });

    const slug = input.slug || generateSlug(input.name);

    return this.writeCourt("court.created", (tx) =>
      tx.court.create({
        data: {
          branchId: input.branchId || "branch_hcm_1",
          name: input.name,
          slug,
          surface: input.surface || "PVC",
          description: mergeDescriptionAndImages(
            input.description,
            input.additionalImages,
          ),
          imageUrl: input.imageUrl || null,
          address: input.address || null,
          latitude: input.latitude != null ? input.latitude : null,
          longitude: input.longitude != null ? input.longitude : null,
          slotTemplates: {
            create: (input.slots && input.slots.length > 0
              ? input.slots
              : defaultSlots
            ).map((slot) => ({
              startTime: slot.startTime,
              endTime: slot.endTime,
            })),
          },
          priceSchedules: {
            create: [
              {
                type: "default",
                priority: 1,
                price: input.defaultPrice || 120000,
                dates: [],
              },
            ],
          },
          policy: {
            create: {
              refundBeforeHours: input.policy?.refundBeforeHours ?? 24,
              refundPercent: input.policy?.refundPercent ?? 100,
              rescheduleBeforeHours: input.policy?.rescheduleBeforeHours ?? 6,
            },
          },
        },
      }),
    );
  }

  async updateCourt(id, input, allowSoftDeleted = false) {
    const data = {};
    if (input.branchId !== undefined) data.branchId = input.branchId;
    if (input.name !== undefined) {
      data.name = input.name;
      data.slug = input.slug || generateSlug(input.name);
    }
    if (input.surface !== undefined) data.surface = input.surface;
    if (
      input.description !== undefined ||
      input.additionalImages !== undefined
    ) {
      const existing = await prisma.court.findUnique({
        where: { id },
        select: { description: true },
      });
      const existingParsed = splitDescriptionAndImages(existing?.description);
      data.description = mergeDescriptionAndImages(
        input.description !== undefined
          ? input.description
          : existingParsed.description,
        input.additionalImages !== undefined
          ? input.additionalImages
          : existingParsed.additionalImages,
      );
    }
    if (input.imageUrl !== undefined) data.imageUrl = input.imageUrl;
    if (input.address !== undefined) data.address = input.address;
    if (input.latitude !== undefined) data.latitude = input.latitude;
    if (input.longitude !== undefined) data.longitude = input.longitude;
    if (input.status !== undefined) data.status = input.status;
    if (input.deletedAt !== undefined) data.deletedAt = input.deletedAt;
    if (input.deletedBy !== undefined) data.deletedBy = input.deletedBy;
    if (allowSoftDeleted) {
      data.deletedAt = null;
      data.deletedBy = null;
    }
    return this.writeCourt("court.updated", async (tx) => {
      // The row lock serializes price/policy edits and their versioned snapshot.
      await tx.$executeRawUnsafe(
        "SELECT id FROM courts WHERE id=$1 FOR UPDATE",
        id,
      );
      if (input.defaultPrice !== undefined) {
        const latest = await tx.priceSchedule.findFirst({
          where: { courtId: id, type: "default" },
          orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
        });
        if (latest?.price !== input.defaultPrice) {
          if (latest)
            await tx.priceSchedule.update({
              where: { id: latest.id },
              data: { price: input.defaultPrice },
            });
          else
            await tx.priceSchedule.create({
              data: {
                courtId: id,
                type: "default",
                priority: 1,
                price: input.defaultPrice,
                dates: [],
              },
            });
        }
      }
      if (input.policy)
        await tx.policy.upsert({
          where: { courtId: id },
          create: { courtId: id, ...input.policy },
          update: input.policy,
        });
      return tx.court.update({ where: { id }, data });
    });
  }

  async getCourt(id, includeDeleted = false) {
    const court = await prisma.court.findUnique({
      where: { id },
      include: { priceSchedules: true, policy: true },
    });
    if (!includeDeleted && court && court.deletedAt !== null) {
      return null;
    }
    return mapCourtOutput(court);
  }

  async getCourtBySlug(slug) {
    const court = await prisma.court.findUnique({
      where: { slug },
      include: { priceSchedules: true, policy: true },
    });
    if (court && court.deletedAt !== null) {
      return null;
    }
    return mapCourtOutput(court);
  }

  async getSlots(courtId) {
    return prisma.courtSlotTemplate.findMany({
      where: { courtId },
      orderBy: { startTime: "asc" },
    });
  }

  async addPriceSchedule(courtId, input) {
    return this.writeCourt("court.price_updated", (tx) =>
      tx.priceSchedule.create({
        data: {
          courtId,
          type: input.type,
          priority: input.priority,
          price: input.price,
          startTime: input.startTime || null,
          endTime: input.endTime || null,
          dates: input.dates || [],
        },
      }),
    );
  }

  async addPolicy(courtId, input) {
    return this.writeCourt("court.updated", (tx) =>
      tx.policy.upsert({
        where: { courtId },
        update: {
          refundBeforeHours: input.refundBeforeHours,
          refundPercent: input.refundPercent,
          rescheduleBeforeHours: input.rescheduleBeforeHours,
        },
        create: {
          courtId,
          refundBeforeHours: input.refundBeforeHours ?? 24,
          refundPercent: input.refundPercent ?? 100,
          rescheduleBeforeHours: input.rescheduleBeforeHours ?? 6,
        },
      }),
    );
  }

  async getPolicies(courtId) {
    return prisma.policy.findUnique({ where: { courtId } });
  }

  async getPriceSchedules(courtId) {
    return prisma.priceSchedule.findMany({
      where: { courtId },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
    });
  }
}

module.exports = { CourtRepository };
