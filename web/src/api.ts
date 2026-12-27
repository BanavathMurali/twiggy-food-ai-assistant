import type { SearchResult } from "../../src/contracts";
import type { CatalogueInput, ChatInput, GenieEvent, GenieSnapshot } from "../../src/genie/contracts";

export class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, method = "GET", payload?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal,
  });
  const result = await response.json();
  if (!response.ok) {
    throw new RequestError(result.error?.message ?? result.message ?? "The request could not be completed.", response.status);
  }
  return result as T;
}

export const loadGenie = () => api<GenieSnapshot>("/api/genie/state");
export const searchCatalogue = (filters: CatalogueInput, signal: AbortSignal) =>
  api<SearchResult>("/api/genie/catalogue", "POST", filters, signal);

export async function streamTurn(input: ChatInput, receive: (event: GenieEvent) => void, signal: AbortSignal) {
  const response = await fetch("/api/genie/chat", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
  });
  if (!response.ok) {
    const data = await response.json();
    throw new RequestError(data.error?.message ?? "Genie could not start the conversation.", response.status);
  }
  if (!response.body) throw new Error("The chat stream is unavailable.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffered += decoder.decode(value, { stream: !done });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line) as GenieEvent;
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "complete") completed = true;
        receive(event);
      }
      if (done) break;
    }
    if (!completed) throw new Error("The reply was interrupted. The cart has been refreshed.");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
