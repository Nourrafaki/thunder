import { z } from "zod";

/**
 * Contrats partagés entre la caisse (renderer), le service local et le futur portail.
 * Chaque commande d'écriture porte une clé d'idempotence (cahier des charges §7, règle 3).
 */

export const CONTRACT_VERSION = 1;

export const idSchema = z.string().min(1).max(64);
export const minorSchema = z.number().int().safe();
export const positiveMinorSchema = minorSchema.min(0);
export const qtyMilliSchema = z.number().int().positive();
export const bpSchema = z.number().int().min(0).max(10_000);
export const idempotencyKeySchema = z.string().min(8).max(128);

export const paymentMethodSchema = z.enum(["cash", "card_terminal", "mobile", "transfer", "check", "credit", "other"]);

export const discountSchema = z.object({
  kind: z.enum(["percent", "fixed"]),
  value: z.number().int().min(0),
  reason: z.string().max(200).optional()
});

export const saleLineCommandSchema = z.object({
  productId: idSchema,
  qtyMilli: qtyMilliSchema,
  discount: discountSchema.optional(),
  performerEmployeeId: idSchema.nullable().optional(),
  shares: z.array(z.object({ employeeId: idSchema, shareBp: bpSchema })).max(10).optional()
});

export const paymentCommandSchema = z.object({
  method: paymentMethodSchema,
  amountMinor: minorSchema.positive(),
  reference: z.string().max(100).optional()
});

export const completeSaleCommandSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  lines: z.array(saleLineCommandSchema).min(1).max(500),
  ticketDiscount: discountSchema.optional(),
  payments: z.array(paymentCommandSchema).min(1).max(10),
  customerId: idSchema.nullable().optional(),
  note: z.string().max(500).optional(),
  heldCartId: idSchema.optional()
});
export type CompleteSaleCommand = z.infer<typeof completeSaleCommandSchema>;

export const returnSaleCommandSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  originalSaleId: idSchema,
  lines: z.array(z.object({ saleLineId: idSchema, qtyMilli: qtyMilliSchema })).min(1),
  refundMethod: paymentMethodSchema,
  reason: z.string().min(2).max(300)
});
export type ReturnSaleCommand = z.infer<typeof returnSaleCommandSchema>;

export const holdCartCommandSchema = z.object({
  label: z.string().max(80).optional(),
  cart: z.object({
    lines: z.array(saleLineCommandSchema).min(1),
    ticketDiscount: discountSchema.optional(),
    note: z.string().max(500).optional()
  })
});

export const openCashSessionCommandSchema = z.object({
  openingMinor: positiveMinorSchema,
  blind: z.boolean().optional()
});

export const cashMovementCommandSchema = z.object({
  kind: z.enum(["in", "out"]),
  amountMinor: minorSchema.positive(),
  reason: z.string().min(2).max(300)
});

export const closeCashSessionCommandSchema = z.object({
  countedMinor: positiveMinorSchema,
  comment: z.string().max(500).optional()
});

export const productUpsertSchema = z.object({
  id: idSchema.optional(),
  sku: z.string().max(64).optional(),
  name: z.string().min(1).max(200),
  nameAr: z.string().max(200).optional(),
  categoryId: idSchema.nullable().optional(),
  unit: z.string().max(16).default("pc"),
  kind: z.enum(["product", "service"]).default("product"),
  priceMinor: positiveMinorSchema,
  costMinor: positiveMinorSchema.nullable().optional(),
  taxRateBp: bpSchema.default(0),
  priceIncludesTax: z.boolean().default(true),
  barcodes: z.array(z.string().min(3).max(64)).max(10).default([]),
  trackStock: z.boolean().default(true),
  stockThresholdMilli: z.number().int().min(0).nullable().optional(),
  isFavorite: z.boolean().default(false),
  isActive: z.boolean().default(true),
  expectedVersion: z.number().int().optional()
});
export type ProductUpsert = z.infer<typeof productUpsertSchema>;

export const importRowSchema = z.object({
  sku: z.string().optional(),
  name: z.string(),
  barcode: z.string().optional(),
  price: z.union([z.string(), z.number()]),
  cost: z.union([z.string(), z.number()]).optional(),
  taxRate: z.union([z.string(), z.number()]).optional(),
  category: z.string().optional(),
  unit: z.string().optional(),
  stock: z.union([z.string(), z.number()]).optional()
});
export type ImportRow = z.infer<typeof importRowSchema>;

export const stockAdjustCommandSchema = z.object({
  productId: idSchema,
  qtyMilli: z.number().int().refine((v) => v !== 0, "quantité nulle"),
  kind: z.enum(["receipt", "correction", "loss", "inventory"]),
  reason: z.string().min(2).max(300)
});

export const loginCommandSchema = z.object({
  username: z.string().min(1).max(64),
  pin: z.string().min(4).max(12)
});

export const createUserCommandSchema = z.object({
  displayName: z.string().min(1).max(100),
  username: z.string().min(1).max(64),
  pin: z.string().min(4).max(12),
  roleCodes: z.array(z.string()).min(1),
  isEmployee: z.boolean().default(true)
});

export const dateRangeSchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime()
});

export const setupCommandSchema = z.object({
  tenantName: z.string().min(1).max(120),
  activity: z.enum(["retail", "restaurant", "salon"]).default("retail"),
  currency: z.string().length(3).default("MAD"),
  country: z.string().length(2).default("MA"),
  timezone: z.string().default("Africa/Casablanca"),
  branchName: z.string().min(1).max(120),
  branchCode: z.string().min(1).max(8).default("S1"),
  terminalName: z.string().min(1).max(120).default("Caisse 1"),
  terminalCode: z.string().min(1).max(8).default("C1"),
  owner: z.object({
    displayName: z.string().min(1).max(100),
    username: z.string().min(1).max(64),
    pin: z.string().min(4).max(12)
  })
});
export type SetupCommand = z.infer<typeof setupCommandSchema>;

/** Codes d'erreur transportés jusqu'à l'interface (message + solution, cf. §10). */
export const ERROR_CODES = [
  "FORBIDDEN",
  "UNAUTHENTICATED",
  "VALIDATION",
  "NOT_FOUND",
  "DISCOUNT_ABOVE_CAP",
  "NO_OPEN_CASH_SESSION",
  "CASH_SESSION_ALREADY_OPEN",
  "PRODUCT_INACTIVE",
  "UNKNOWN_BARCODE",
  "INVALID_BARCODE",
  "DUPLICATE_BARCODE",
  "RETURN_EXCEEDS_SOLD",
  "VERSION_CONFLICT",
  "LOCKED",
  "INVALID_PIN",
  "INVALID_AMOUNT",
  "INVALID_QUANTITY",
  "INVALID_RATE",
  "INVALID_DISCOUNT",
  "INVALID_SHARES",
  "INVALID_PAYMENT",
  "OVERPAYMENT_NON_CASH",
  "EMPTY_SALE",
  "INTERNAL"
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiError {
  code: ErrorCode | string;
  message: string;
  details?: Record<string, unknown>;
}
