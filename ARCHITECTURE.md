# Twiggy Genie architecture

Twiggy runs as one Node.js web service backed by PostgreSQL. On Render, the service serves the React website and the remote MCP endpoint on the same HTTPS origin.

```mermaid
flowchart LR
    Browser[Genie browser] -->|HTTPS, session cookie| Web[Express and Better Auth]
    Client[MCP client] -->|Streamable HTTP, bearer token| Remote[Remote MCP at /mcp]
    Web --> Agent[Genie intent interpretation]
    Agent -->|In-process MCP client| Tools[Shared MCP tools]
    Remote --> Tools
    Tools --> Commerce[Commerce policies and simulator]
    Commerce --> DB[(PostgreSQL)]
    Fixtures[Supplied JSON catalogue] -->|Startup seed| DB
    Web -->|Recorded audio| Gemini[Gemini transcription and intent fallback]
    Web -->|English assistant reply| EasyVoice[EasyVoice synthesis]
    Web -->|Chat stream and tracking SSE| Browser
```

## Data and delivery estimates

The server validates and loads the supplied restaurant and dish JSON exactly as shipped. PostgreSQL keeps those catalogue records alongside user profiles, carts, confirmations, receipts and chat history. Startup applies the schema and seeds by catalogue ID. Restaurant descriptions are excluded from tool responses and agent prompts.

A saved delivery pin supplies one endpoint for the distance calculation, and the restaurant's supplied coordinates provide the other. Without a pin, a representative point from the selected city's catalogue is used. ETA adds dish preparation time to straight-line travel at a simulated 20 km/h. Address text is stored for reference. The application does not geocode it.

## Identity and checkout

The website uses Better Auth email/password sessions. Remote MCP uses an authenticated bearer token. The evaluation endpoint issues a short-lived token for a fresh test profile. Commerce reads ownership and saved constraints from the authenticated profile. The tool layer validates diet, allergens, availability, price and ETA against the catalogue.

Checkout starts with a preview and a short-lived confirmation ID tied to the current cart version. Changing the cart or delivery pin makes the old preview stale. An order above ₹2,000 requires a second approval. The simulator tracks approved orders from Placed through Delivered. The order event stream updates the browser's tracking view.

## Voice and deployment

The browser records each microphone turn. Gemini transcribes recordings and can interpret requests that fall outside the local parser. EasyVoice generates English reply audio. Hinglish playback uses the browser when OpenAI is absent. Those services process speech or wording. Menu selection, constraints, prices and status come from commerce through MCP.

The optional Gemini Live mode uses a short-lived, single-use token issued to a signed-in profile. The browser streams microphone and reply audio directly with Gemini. Its one delegated operation searches eligible dishes through the existing MCP tool. Cart edits, approvals, order placement, and tracking stay in the established checkout flow.

The Render Blueprint provisions one web service and an internal PostgreSQL database. Render supplies the HTTPS hostname and port and generates the session secret. Provider keys are configured as server secrets. The liveness check runs at `/health`. See the [deployment and verification instructions](README.md#deploy-on-render).
