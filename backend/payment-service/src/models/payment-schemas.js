const { z } = require("zod");
const topUpSchema = z.object({
  userId: z.string().min(1),
  amount: z.number().int().positive().max(100000000),
  note: z.string().max(200).optional(),
});
module.exports = { topUpSchema };
