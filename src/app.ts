import { hostHeaderValidation, localhostHostValidation } from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { toNodeHandler } from "better-auth/node";
import express, { type ErrorRequestHandler, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Commerce } from "./commerce.js";
import {
  addInputSchema, evalProfileSchema, menuInputSchema, orderInputSchema,
  placeInputSchema, searchSchema, updateInputSchema,
} from "./contracts.js";
import { CommerceError } from "./errors.js";
import type { WebAuth } from "./genie/auth.js";
import { createMcpServer } from "./mcp.js";
import type { Profile } from "./policies.js";

type AppOptions = {
  host?: string;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  genie?: { auth: WebAuth; routes: Router; assets: string };
};

export function createApp(commerce: Commerce, options: AppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  if (options.allowedHosts) {
    app.use(hostHeaderValidation(options.allowedHosts));
  } else if (["127.0.0.1", "localhost", "::1"].includes(options.host ?? "127.0.0.1")) {
    app.use(localhostHostValidation());
  }
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  if (options.genie) {
    app.all("/api/auth/*splat", toNodeHandler(options.genie.auth));
  }
  app.use(express.json({ inflate: false }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.post("/api/eval/token", async (req, res) => {
    const profile = evalProfileSchema.parse(req.body);
    res.json(await commerce.createEvalToken(profile));
  });

  const authenticated = (run: (req: Request, profile: Profile) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      const profile = await commerce.authenticate(req.get("Authorization"));
      res.json(await run(req, profile));
    };

  app.post("/api/restaurants/search", authenticated((req, profile) =>
    commerce.search(profile, searchSchema.parse(req.body ?? {}))));
  app.get("/api/restaurants/:restaurant_id/menu", authenticated((req, profile) =>
    commerce.menu(profile, menuInputSchema.parse(req.params).restaurant_id)));
  app.get("/api/cart", authenticated((_req, profile) => commerce.viewCart(profile)));
  app.post("/api/cart/items", authenticated((req, profile) =>
    commerce.addToCart(profile, addInputSchema.parse(req.body))));
  app.patch("/api/cart/items", authenticated((req, profile) =>
    commerce.updateCart(profile, updateInputSchema.parse(req.body))));
  app.post("/api/orders/preview", authenticated((_req, profile) => commerce.previewOrder(profile)));
  app.post("/api/orders", authenticated((req, profile) =>
    commerce.placeOrder(profile, placeInputSchema.parse(req.body))));
  app.get("/api/orders/:order_id", authenticated((req, profile) =>
    commerce.trackOrder(profile, orderInputSchema.parse(req.params).order_id)));
  app.post("/api/orders/:order_id/cancel", authenticated((req, profile) =>
    commerce.cancelOrder(profile, orderInputSchema.parse(req.params).order_id)));

  const allowedOrigins = new Set(options.allowedOrigins);
  app.use("/mcp", (req, res, next) => {
    const origin = req.get("Origin");
    if (origin && !allowedOrigins.has(origin)) {
      res.status(403).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed." } });
      return;
    }
    next();
  });
  app.post("/mcp", async (req, res) => {
    const profile = await commerce.authenticate(req.get("Authorization"));
    const server = createMcpServer(commerce, profile);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => {
      void server.close().catch((error: unknown) => console.error("MCP close failed", error));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", async (req, res) => {
    await commerce.authenticate(req.get("Authorization"));
    res.status(405).set("Allow", "POST").json({
      jsonrpc: "2.0", id: null, error: { code: -32000, message: "Method not allowed." },
    });
  });

  if (options.genie) {
    app.use("/api/genie", options.genie.routes);
    app.use(express.static(options.genie.assets));
  }

  const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
    } else if (error instanceof CommerceError) {
      if (error.httpStatus === 401) res.set("WWW-Authenticate", 'Bearer realm="twiggy"');
      res.status(error.httpStatus).json(error.payload());
    } else if (error instanceof z.ZodError) {
      res.status(400).json({
        error: {
          code: "INVALID_INPUT",
          message: "The request does not match the input schema.",
          details: error.issues.map(({ path, message }) => ({ path, message })),
        },
      });
    } else if (error instanceof SyntaxError && "status" in error && error.status === 400) {
      res.status(400).json({ error: { code: "INVALID_JSON", message: "The request body must be JSON." } });
    } else if (error instanceof Error && "status" in error && error.status === 413) {
      res.status(413).json({ error: { code: "BODY_TOO_LARGE", message: "The request body is too large." } });
    } else {
      console.error("Request failed", error instanceof Error ? error.message : "Unknown error");
      res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "The request could not be completed." } });
    }
  };
  app.use(errorHandler);
  return app;
}
