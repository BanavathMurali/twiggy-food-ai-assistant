import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fromNodeHeaders } from "better-auth/node";
import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { Commerce } from "../commerce.js";
import { cartSchema, orderInputSchema, orderSchema, searchResultSchema, searchSchema, type Order } from "../contracts.js";
import { CommerceError } from "../errors.js";
import { GenieTurn } from "./agent.js";
import { createLiveVoiceToken } from "./live-voice.js";
import type { WebAuth } from "./auth.js";
import { connectGenie, type GenieClient } from "./client.js";
import {
  catalogueInputSchema, chatInputSchema, webProfileSchema, type ChatInput, type GenieEvent,
  type GenieSnapshot, type Message, type ToolTrace,
} from "./contracts.js";
import { inferLanguage, type IntentReader, type ModelConfig } from "./intent.js";
import { GenieStore, type ThreadContext } from "./store.js";
import { recordingTypes, speakEasyVoice, speakReply, transcribe, transcribeWithGemini } from "./speech.js";

type RouterOptions = {
  auth: WebAuth;
  store: GenieStore;
  commerce: Commerce;
  intents: IntentReader;
  trustedOrigins: string[];
  model?: ModelConfig;
  voiceKey?: string;
  geminiVoiceKey?: string;
  easyVoiceKey?: string;
  liveVoiceKey?: string;
};

function writeEvent(res: Response, event: GenieEvent) {
  if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
}

function userMessage(input: ChatInput, context: ThreadContext) {
  switch (input.kind) {
    case "message": return input.text;
    case "select": return `Choose ${context.choices?.find((item) => item.id === input.dish_id)?.name ?? input.dish_id}`;
    case "catalogue_add": return `Add dish ${input.dish_id}`;
    case "quantity": return input.quantity ? `Set quantity to ${input.quantity}` : "Remove item";
    case "preview": return "Preview my cart";
    case "approve": return "Approve current order preview";
    case "cancel": return "Cancel my order";
  }
}

export function createGenieRouter(options: RouterOptions) {
  const { auth, store, commerce } = options;
  const router = Router();
  const trustedOrigins = new Set(options.trustedOrigins);
  let voiceWindow = 0;
  let voiceRequests = 0;

  function requireVoice(key = options.voiceKey) {
    if (!key) throw new CommerceError("VOICE_UNAVAILABLE", "Cloud voice is unavailable.", 503);
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== voiceWindow) {
      voiceWindow = minute;
      voiceRequests = 0;
    }
    if (voiceRequests >= 20) throw new CommerceError("VOICE_LIMIT", "Voice is busy. Try again in a minute.", 429);
    voiceRequests++;
    return key;
  }

  async function account(req: Request) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new CommerceError("NOT_SIGNED_IN", "Sign in to use Genie.", 401);
    return session.user;
  }

  async function profile(userId: string) {
    const saved = await store.getProfile(userId);
    if (!saved) throw new CommerceError("PROFILE_REQUIRED", "Save your delivery preferences first.", 409);
    return saved;
  }

  router.use((req, _res, next) => {
    const origin = req.get("Origin");
    if (req.method !== "GET" && origin && !trustedOrigins.has(origin)) {
      next(new CommerceError("ORIGIN_NOT_ALLOWED", "This site cannot access your Genie account.", 403));
      return;
    }
    next();
  });

  router.get("/state", async (req, res) => {
    const { id, name, email } = await account(req);
    const saved = await store.getProfile(id);
    const snapshot: GenieSnapshot = {
      cloud_voice: Boolean(options.voiceKey),
      gemini_transcription: !options.voiceKey && Boolean(options.geminiVoiceKey),
      live_voice: Boolean(options.liveVoiceKey),
      easy_voice: Boolean(options.easyVoiceKey),
      user: { name, email }, profile: null, cart: null, order: null, review: null, messages: [],
    };
    if (saved) {
      const { city, diet, allergens, budget, address, delivery_point } = saved;
      const [thread, latestOrderId] = await Promise.all([store.readThread(id), store.latestOrder(id)]);
      const mcp = await connectGenie(commerce, saved);
      try {
        snapshot.profile = { city, diet, allergens, budget, address,
          delivery_point: commerce.validDeliveryPoint(city, delivery_point) };
        snapshot.messages = thread.messages;
        snapshot.chat_expires_at = thread.messages.length ? thread.chat_expires_at?.toISOString() : null;
        snapshot.cart = await mcp.call("view_cart", cartSchema);
        const review = thread.context.review;
        if (review && (!delivery_point || snapshot.profile.delivery_point) &&
            review.cart.version === snapshot.cart.version && Date.parse(review.expires_at) > Date.now()) {
          snapshot.review = review;
        }
        const orderId = latestOrderId ?? thread.context.last_order_id;
        if (orderId) snapshot.order = await mcp.call("track_order", orderSchema, { order_id: orderId });
      } finally {
        await mcp.close();
      }
    }
    res.json(snapshot);
  });

  router.post("/voice/live-session", async (req, res) => {
    const { id } = await account(req);
    await profile(id);
    if (!options.liveVoiceKey) throw new CommerceError("VOICE_UNAVAILABLE", "Live voice is disabled.", 503);
    const key = requireVoice(options.liveVoiceKey);
    try {
      res.json(await createLiveVoiceToken(key));
    } catch {
      throw new CommerceError("VOICE_FAILED", "Could not start Gemini Live. Try voice clips or chat.", 502);
    }
  });

  router.post("/voice/live-search", async (req, res) => {
    const { id } = await account(req);
    const saved = await profile(id);
    if (!options.liveVoiceKey) throw new CommerceError("VOICE_UNAVAILABLE", "Live voice is disabled.", 503);
    const query = searchSchema.pick({
      query: true, dish_queries: true, max_total: true, max_eta_minutes: true, sort_by: true,
    }).strict().parse(req.body);
    const mcp = await connectGenie(commerce, saved);
    try {
      const result = await mcp.call("search_restaurants", searchResultSchema, { ...query, limit: 3 });
      res.json({
        city: saved.city, eta_basis: result.eta_basis,
        restaurants: result.restaurants.map((restaurant) => ({
          name: restaurant.name, distance_km: restaurant.distance_km, rating: restaurant.rating,
          dishes: restaurant.matching_dishes.slice(0, Math.max(3, query.dish_queries?.length ?? 0))
            .map(({ name, price, eta_minutes }) => ({ name, price, eta_minutes })),
        })),
      });
    } finally {
      await mcp.close();
    }
  });

  router.post("/voice/transcribe", express.raw({ type: [...recordingTypes.keys()], limit: "2mb", inflate: false }), async (req, res) => {
    const { id } = await account(req);
    await profile(id);
    const type = req.get("Content-Type")?.split(";")[0] ?? "";
    const extension = recordingTypes.get(type);
    if (!extension || !Buffer.isBuffer(req.body) || !req.body.length) {
      throw new CommerceError("INVALID_AUDIO", "Record a supported audio clip first.", 400);
    }
    const key = requireVoice(options.voiceKey ?? options.geminiVoiceKey);
    try {
      const text = options.voiceKey ? await transcribe(key, req.body, type, extension)
        : await transcribeWithGemini(key, req.body, type);
      res.json({ text });
    } catch (error) {
      if (error instanceof CommerceError) throw error;
      throw new CommerceError("VOICE_FAILED", "Could not transcribe this clip. Try again or type your request.", 502);
    }
  });

  router.post("/voice/reply", async (req, res) => {
    const { id } = await account(req);
    await profile(id);
    const { message_id } = z.strictObject({ message_id: z.uuid() }).parse(req.body);
    const { messages } = await store.readThread(id);
    const reply = messages.find((message) => message.id === message_id && message.role === "assistant");
    if (!reply) throw new CommerceError("REPLY_NOT_FOUND", "This reply is unavailable.", 404);
    const easyVoiceKey = reply.language === "english" ? options.easyVoiceKey : undefined;
    const key = requireVoice(easyVoiceKey);
    const connection = new AbortController();
    res.once("close", () => connection.abort());
    try {
      const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(20_000)]);
      const audio = easyVoiceKey ? await speakEasyVoice(key, reply.text, signal) : await speakReply(key, reply.text, signal);
      if (!res.destroyed) res.type(easyVoiceKey ? "audio/mpeg" : "audio/wav").send(audio);
    } catch {
      if (!res.destroyed) throw new CommerceError("VOICE_FAILED", "Could not generate this spoken reply.", 502);
    }
  });

  router.put("/profile", async (req, res) => {
    const { id } = await account(req);
    const input = webProfileSchema.parse(req.body);
    commerce.assertDeliveryPoint(input.city, input.delivery_point);
    const { city, diet, allergens, budget, address, delivery_point } = await store.saveProfile(id, {
      ...input, budget: input.budget ?? null, delivery_point: input.delivery_point ?? null,
    });
    res.json({ city, diet, allergens, budget, address, delivery_point });
  });

  router.post("/catalogue", async (req, res) => {
    const { id } = await account(req);
    const query = catalogueInputSchema.parse(req.body ?? {});
    const mcp = await connectGenie(commerce, await profile(id));
    try {
      res.json(await mcp.call("search_restaurants", searchResultSchema, { ...query, limit: 20 }));
    } finally {
      await mcp.close();
    }
  });

  router.post("/chat", async (req, res) => {
    const { id } = await account(req);
    const input = chatInputSchema.parse(req.body);
    await profile(id);
    const thread = await store.beginTurn(id);
    const conversational = input.kind === "message" || input.kind === "select";
    const text = userMessage(input, thread.context);
    const language = inferLanguage(text, input.language);
    const user: Message = { id: randomUUID(), role: "user", text, language };
    const traces = new Map<string, ToolTrace>();
    let mcp: GenieClient | undefined;
    let completed = false;
    const emit = (event: GenieEvent) => writeEvent(res, event);

    res.set({ "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    try {
      const saved = await profile(id);
      thread.context.last_order_id ??= await store.latestOrder(id);
      mcp = await connectGenie(commerce, saved, (trace) => {
        traces.set(trace.id, trace);
        emit({ type: "tool", trace });
      });
      const turn = new GenieTurn(mcp, saved, options.intents, language, thread.context, emit, options.model);
      const reply = await turn.run(input);
      if (!conversational) {
        const chat_expires_at = await store.finishTurn(id, thread.turnId, thread.messages, thread.context, false);
        completed = true;
        emit({ type: "complete", messages: thread.messages, chat_expires_at });
        return;
      }
      const assistant: Message = {
        id: randomUUID(), role: "assistant", language, ...reply, trace: [...traces.values()],
      };
      const messages = [...thread.messages, user, assistant].slice(-60);
      for (const chunk of reply.text.match(/\S+\s*/g) ?? []) {
        if (res.destroyed) break;
        emit({ type: "delta", text: chunk });
        await delay(7);
      }
      const chat_expires_at = await store.finishTurn(id, thread.turnId, messages, thread.context, true);
      completed = true;
      emit({ type: "complete", messages, chat_expires_at });
    } catch (error) {
      console.error("Genie turn failed", error instanceof Error ? error.message : "Unknown error");
      emit({ type: "error", message: "Genie could not finish the request. Check your cart and try again." });
    } finally {
      if (!completed) await store.releaseTurn(id, thread.turnId);
      await mcp?.close();
      if (!res.destroyed) res.end();
    }
  });

  router.get("/orders/:order_id/events", async (req, res) => {
    const { id } = await account(req);
    const saved = await profile(id);
    const { order_id } = orderInputSchema.parse(req.params);
    const mcp = await connectGenie(commerce, saved);
    const signal = new AbortController();
    res.once("close", () => signal.abort());
    try {
      const load = () => mcp.call("track_order", orderSchema, { order_id });
      const send = (order: Order) => res.write(`event: order\ndata: ${JSON.stringify(order)}\n\n`);
      let current = await load();
      res.set({ "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      if (!res.destroyed) send(current);
      const endsAt = Date.now() + 60_000;
      while (!signal.signal.aborted && Date.now() < endsAt
        && current.status !== "DELIVERED" && current.status !== "CANCELLED") {
        await delay(800, undefined, { signal: signal.signal });
        const next = await load();
        if (next.status !== current.status && !res.destroyed) send(next);
        current = next;
      }
    } catch (error) {
      if (!signal.signal.aborted) {
        if (!res.headersSent) throw error;
        console.error("Genie tracking stream ended", error instanceof Error ? error.message : "Unknown error");
      }
    } finally {
      await mcp.close();
      if (!res.destroyed && res.headersSent) res.end();
    }
  });
  return router;
}
