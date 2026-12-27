import { once } from "node:events";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";
import { createApp } from "./app.js";
import { cityReferences, readCatalogue } from "./catalogue.js";
import { Commerce } from "./commerce.js";
import { initializeDatabase } from "./database.js";
import { createWebAuth, initializeAuth, localAuthSecret } from "./genie/auth.js";
import { createIntentReader } from "./genie/intent.js";
import { createGenieRouter } from "./genie/router.js";
import { genieGeminiModel } from "./genie/speech.js";
import { GenieStore } from "./genie/store.js";

const config = z.object({
  DATABASE_URL: z.string().optional(),
  BETTER_AUTH_URL: z.url().optional(),
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  GENIE_MODEL_URL: z.url().optional(),
  GENIE_MODEL: z.string().min(1).optional(),
  GENIE_MODEL_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  EASYVOICE_API_KEY: z.string().min(1).optional(),
  GENIE_BROWSER_PLAYBACK: z.enum(["true", "false"]).optional(),
  GENIE_LIVE_VOICE: z.enum(["true", "false"]).optional(),
  RENDER_EXTERNAL_URL: z.url().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  TWIGGY_HOST: z.string().default("127.0.0.1"),
  TWIGGY_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  TWIGGY_ALLOWED_HOSTS: z.string().optional(),
  TWIGGY_ALLOWED_ORIGINS: z.string().optional(),
  TWIGGY_SIMULATION_MINUTE_MS: z.coerce.number().int().min(100).max(60_000).default(2_000),
}).parse(process.env);

function commaList(value: string | undefined) {
  return value?.split(",").map((entry) => entry.trim()).filter(Boolean);
}

const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
pool.on("error", (error) => console.error("PostgreSQL connection error", error.message));

try {
  const port = config.TWIGGY_PORT ?? config.PORT ?? 4100;
  const local = ["127.0.0.1", "localhost", "::1"].includes(config.TWIGGY_HOST);
  const publicURL = config.BETTER_AUTH_URL ?? config.RENDER_EXTERNAL_URL;
  if (!local && (!publicURL || !config.BETTER_AUTH_SECRET || !config.DATABASE_URL)) {
    throw new Error("Set a public origin, BETTER_AUTH_SECRET and DATABASE_URL for a non-local Genie server.");
  }
  const baseURL = publicURL ?? `http://127.0.0.1:${port}`;
  const publicOrigin = new URL(baseURL);
  const catalogue = await readCatalogue();
  await initializeDatabase(pool, catalogue);
  const commerce = new Commerce(pool, cityReferences(catalogue.restaurants), config.TWIGGY_SIMULATION_MINUTE_MS);
  const trustedOrigins = [publicOrigin.origin, ...(local ? [
    `http://localhost:${port}`, "http://localhost:5173", "http://127.0.0.1:5173",
  ] : [])];
  const auth = createWebAuth(pool, {
    baseURL, trustedOrigins, secret: config.BETTER_AUTH_SECRET ?? await localAuthSecret(),
  });
  await initializeAuth(auth);
  const store = new GenieStore(pool);
  await store.pruneExpiredChats();
  const cleanup = setInterval(() => {
    void store.pruneExpiredChats().catch(() => console.error("Could not prune expired Genie chats."));
  }, 60_000).unref();
  const routes = createGenieRouter({
    auth, commerce, trustedOrigins, store,
    intents: createIntentReader(catalogue.restaurants, catalogue.dishes),
    voiceKey: config.OPENAI_API_KEY,
    geminiVoiceKey: config.GEMINI_API_KEY,
    liveVoiceKey: config.GENIE_LIVE_VOICE === "true" ? config.GEMINI_API_KEY : undefined,
    easyVoiceKey: config.GENIE_BROWSER_PLAYBACK === "true" ? undefined : config.EASYVOICE_API_KEY,
    model: config.GENIE_MODEL_URL && config.GENIE_MODEL ? {
      url: config.GENIE_MODEL_URL, model: config.GENIE_MODEL, apiKey: config.GENIE_MODEL_API_KEY,
    } : config.GEMINI_API_KEY ? {
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      model: genieGeminiModel,
      apiKey: config.GEMINI_API_KEY,
    } : undefined,
  });
  const app = createApp(commerce, {
    host: config.TWIGGY_HOST,
    allowedHosts: commaList(config.TWIGGY_ALLOWED_HOSTS) ?? (publicURL ? [publicOrigin.hostname] : undefined),
    allowedOrigins: [publicOrigin.origin, ...(commaList(config.TWIGGY_ALLOWED_ORIGINS) ?? [])],
    genie: { auth, routes, assets: fileURLToPath(new URL("../dist/web/", import.meta.url)) },
  });
  const server = app.listen(port, config.TWIGGY_HOST);
  await once(server, "listening");
  console.log(`Genie is available at ${baseURL}`);
  console.log(`Twiggy MCP available at ${new URL("/mcp", baseURL)}`);
  console.log(`Seeded ${catalogue.restaurants.length} restaurants and ${catalogue.dishes.length} dishes.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      clearInterval(cleanup);
      server.close(() => void pool.end());
    });
  }
} catch (error) {
  console.error("Twiggy startup failed", error instanceof Error ? error.message : error);
  await pool.end();
  process.exitCode = 1;
}
