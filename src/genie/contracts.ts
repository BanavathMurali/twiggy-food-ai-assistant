import { z } from "zod";
import {
  constraintsSchema,
  evalProfileSchema,
  searchSchema,
  type Cart,
  type DeliveryPoint,
  type EvalProfile,
  type Order,
  type Preview,
} from "../contracts.js";

export const webProfileSchema = evalProfileSchema.extend({
  address: z.string().trim().max(240).default(""),
});

export const languageSchema = z.enum(["english", "hinglish"]);
export const catalogueInputSchema = searchSchema.pick({
  query: true,
  cuisine: true,
  max_price: true,
  min_spice_level: true,
  max_eta_minutes: true,
  diet: true,
});
export const approvalSchema = z.strictObject({
  confirmation_id: z.uuid(),
  stage: z.enum(["preview", "reconfirm"]),
});

const languageField = { language: languageSchema.default("english") };
const dishId = z.string().regex(/^D\d{4}$/);
export const chatInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("message"),
    text: z.string().trim().min(1).max(1_000),
    approval: approvalSchema.optional(),
    ...languageField,
  }),
  z.strictObject({ kind: z.literal("select"), dish_id: dishId, ...languageField }),
  z.strictObject({
    kind: z.literal("catalogue_add"),
    dish_id: dishId,
    constraints: constraintsSchema.optional(),
    ...languageField,
  }),
  z.strictObject({
    kind: z.literal("quantity"),
    dish_id: dishId,
    quantity: z.number().int().min(0).max(99),
    ...languageField,
  }),
  z.strictObject({ kind: z.literal("preview"), ...languageField }),
  z.strictObject({ kind: z.literal("approve"), approval: approvalSchema, ...languageField }),
  z.strictObject({ kind: z.literal("cancel"), order_id: z.uuid(), ...languageField }),
]);

export type Language = z.infer<typeof languageSchema>;
export type ChatInput = z.infer<typeof chatInputSchema>;
export type CatalogueInput = z.infer<typeof catalogueInputSchema>;
export type WebProfile = EvalProfile & { address: string; budget: number | null; delivery_point: DeliveryPoint | null };
export type Review = Preview & { stage: "preview" | "reconfirm"; reconfirmation_id?: string };
export type ToolTrace = { id: string; name: string; status: "running" | "done" | "error"; detail?: string };
export type DishChoice = {
  id: string;
  name: string;
  restaurant: string;
  restaurant_id: string;
  price: number;
  quantity: number;
  eta_minutes: number;
  veg_type: string;
  allergens: string[];
};
export type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  language: Language;
  trace?: ToolTrace[];
  choices?: DishChoice[];
};
export type GenieSnapshot = {
  cloud_voice?: boolean;
  gemini_transcription?: boolean;
  live_voice?: boolean;
  chat_expires_at?: string | null;
  easy_voice?: boolean;
  user: { name: string; email: string };
  profile: WebProfile | null;
  cart: Cart | null;
  order: Order | null;
  review: Review | null;
  messages: Message[];
};
export type GenieEvent =
  | { type: "tool"; trace: ToolTrace }
  | { type: "cart"; cart: Cart }
  | { type: "order"; order: Order }
  | { type: "review"; review: Review | null }
  | { type: "action_error"; message: string }
  | { type: "delta"; text: string }
  | { type: "complete"; messages: Message[]; chat_expires_at?: string | null }
  | { type: "error"; message: string };
