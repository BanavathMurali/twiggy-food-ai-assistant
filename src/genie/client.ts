import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import type { Commerce } from "../commerce.js";
import { CommerceError } from "../errors.js";
import { createMcpServer } from "../mcp.js";
import type { Profile } from "../policies.js";
import type { ToolTrace } from "./contracts.js";

const toolError = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }),
});

export async function connectGenie(
  commerce: Commerce,
  profile: Profile,
  trace?: (trace: ToolTrace) => void,
) {
  const server = createMcpServer(commerce, profile);
  const client = new Client({ name: "twiggy-genie-web", version: "0.1.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
  } catch (error) {
    await server.close();
    throw error;
  }
  return {
    async call<S extends z.ZodType>(name: string, schema: S, args: Record<string, unknown> = {}): Promise<z.output<S>> {
      const id = randomUUID();
      trace?.({ id, name, status: "running" });
      try {
        const result = await client.callTool({ name, arguments: args });
        if (result.isError) {
          const content = Array.isArray(result.content) ? result.content[0] : undefined;
          if (content?.type === "text") {
            const outcome = toolError.parse(JSON.parse(content.text)).error;
            throw new CommerceError(outcome.code, outcome.message, 422, outcome.details);
          }
          throw new Error("MCP tool returned an invalid error.");
        }
        const data = schema.parse(result.structuredContent);
        trace?.({ id, name, status: "done" });
        return data;
      } catch (error) {
        trace?.({ id, name, status: "error", detail: error instanceof CommerceError ? error.code : undefined });
        throw error;
      }
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

export type GenieClient = Awaited<ReturnType<typeof connectGenie>>;
