const { z } = require("zod");

const imageUrlSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      value.startsWith("/api/uploads/") ||
      /^\/courts\/[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(?:svg|png|jpe?g|webp|gif)$/.test(
        value,
      ) ||
      /^https?:\/\//.test(value) ||
      /^data:image\//.test(value),
    { message: "Invalid image URL" },
  );

const listCourtsQuerySchema = z.object({
  sort: z.enum(["oldest", "newest", "name"]).default("oldest"),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  search: z.string().optional().default(""),
  includeInactive: z
    .preprocess((v) => v === true || v === "true", z.boolean())
    .default(false),
  includeDeleted: z
    .preprocess((v) => v === true || v === "true", z.boolean())
    .default(false),
});

const createCourtSchema = z.object({
  policy: z
    .object({
      refundBeforeHours: z.number().int().min(0),
      refundPercent: z.number().int().min(0).max(100),
      rescheduleBeforeHours: z.number().int().min(0),
    })
    .optional(),

  branchId: z.string().min(1).optional(),
  name: z.string().min(2),
  surface: z.string().min(1).optional(),
  description: z.string().optional(),
  imageUrl: imageUrlSchema.optional(),
  additionalImages: z.array(imageUrlSchema).max(5).optional(),
  defaultPrice: z.number().int().positive().optional(),
  slots: z
    .array(
      z.object({
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
      }),
    )
    .optional(),
  address: z.string().trim().min(1, "Vui lòng nhập địa chỉ sân."),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const updateCourtSchema = z
  .object({
    policy: z
      .object({
        refundBeforeHours: z.number().int().min(0),
        refundPercent: z.number().int().min(0).max(100),
        rescheduleBeforeHours: z.number().int().min(0),
      })
      .optional(),
    defaultPrice: z.number().int().positive().max(100000000).optional(),
    branchId: z.string().min(1).optional(),
    name: z.string().min(2).optional(),
    surface: z.string().min(1).optional(),
    description: z.string().optional().nullable(),
    imageUrl: imageUrlSchema.optional().nullable(),
    additionalImages: z.array(imageUrlSchema).max(5).optional(),
    status: z.string().optional(),
    address: z.string().trim().min(1).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .superRefine((value, context) => {
    const keys = ["address", "latitude", "longitude"];
    if (keys.some((k) => value[k] !== undefined))
      for (const key of keys)
        if (value[key] === undefined)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: "Địa chỉ và hai tọa độ phải được cập nhật cùng nhau.",
          });
  });

const availabilityQuerySchema = z.object({
  courtId: z.string().min(1),
  date: z.string().min(1),
});

const priceScheduleSchema = z.object({
  type: z.string().min(1),
  priority: z.number().int().positive(),
  price: z.number().int().positive(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  dates: z.array(z.string()).optional(),
});

const policySchema = z.object({
  refundBeforeHours: z.number().int().min(0).optional(),
  refundPercent: z.number().int().min(0).max(100).optional(),
  rescheduleBeforeHours: z.number().int().min(0).optional(),
});

const quoteSchema = z.object({
  courtId: z.string().min(1),
  date: z.string().min(1),
  startTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  endTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  segments: z
    .array(z.object({ startTime: z.string(), endTime: z.string() }))
    .min(1)
    .max(48)
    .optional(),
});

module.exports = {
  listCourtsQuerySchema,
  createCourtSchema,
  updateCourtSchema,
  availabilityQuerySchema,
  priceScheduleSchema,
  policySchema,
  quoteSchema,
};
