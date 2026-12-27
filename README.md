# Twiggy Genie

Genie is a signed-in web ordering assistant backed by a PostgreSQL commerce API and authenticated MCP tools. The catalogue is seeded from the supplied `data/restaurants.json` and `data/dishes.json` with the original 120 restaurant IDs and 3,000 dish IDs. All amounts are in rupees.

## Start the service

Use Node.js 22.7.5 or later and a dedicated PostgreSQL database. Set `DATABASE_URL` or the standard PostgreSQL connection variables for that database.

```sh
npm ci
npm run build
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/twiggy' npm start
```

The service creates its tables and seeds the catalogue at startup. It binds to `127.0.0.1:4100` by default and serves MCP at `/mcp`. For the local socket database initialized in this workspace, the start command is:

```sh
PGHOST="$PWD/.local/pgsocket" PGPORT=55432 PGUSER=twiggy PGDATABASE=twiggy npm start
```

## Deploy on Render

The [Render Blueprint](render.yaml) deploys the website, API, and `/mcp` from the same GitHub branch. It provisions a free Node web service and a free Render PostgreSQL database with private connectivity. The free database expires after 30 days, and the free web instance can sleep while idle. See [Render's free plan limits](https://render.com/docs/free).

1. Push the project files to the GitHub repository. Check that `data/restaurants.json`, `data/dishes.json`, and `render.yaml` are included. Local databases, local provider keys, and `.env` files are ignored.
2. In Render, create a **Blueprint**, connect that repository, and choose `main`. Enter freshly issued `GEMINI_API_KEY` and `EASYVOICE_API_KEY` values in the secret fields. The Blueprint generates `BETTER_AUTH_SECRET` and uses the internal database URL.
3. Once Render reports **Live**, copy the public HTTPS URL. The server uses Render's `PORT` and `RENDER_EXTERNAL_URL` for the listener and auth origin. Set `BETTER_AUTH_URL` only if the canonical origin changes, such as when adding a custom domain.
4. For subsequent changes, open a pull request against `main`. Merges deploy through Render's GitHub connection.

### Verify the hosted service

Use the Render URL in place of the placeholder below. The voice check uses signed-in web sessions and two WAV samples. The Inspector check uses an isolated bearer-token profile over Streamable HTTP. Both checks create simulated orders and watch them reach Delivered.

```sh
export TWIGGY_BASE_URL=https://YOUR-SERVICE.onrender.com
curl --fail --silent --show-error "$TWIGGY_BASE_URL/health"
node scripts/genie-voice-live.mjs /path/to/request.wav /path/to/approval.wav
npm run smoke:inspector -- --watch
```

For the interactive Inspector, select **Streamable HTTP** and set the URL to the hosted `/mcp` endpoint. Get a fresh token from the hosted `/api/eval/token` route and send it as a Bearer token. If a client includes an `Origin` header, add its exact origin to Render's `TWIGGY_ALLOWED_ORIGINS` variable. CLI Inspector works without that extra setting. See [architecture](ARCHITECTURE.md) for request and trust boundaries.

## Use the Genie website

Chat messages and recent dish choices expire after 10 minutes without a chat turn. The cart, profile, and order receipts persist. Checkout confirmations retain their separate five-minute expiry.

Open [Genie](http://127.0.0.1:4100), create a local account, and save your city, diet, allergens, and optional address and budget. Discover recommends dishes from the selected city’s supplied catalogue and offers filters such as Ready within 30 min and Within your budget. Use **Ask Genie** beside search to take your draft into chat, or **View cart** to open checkout from either screen. The drawer switches to tracking when checkout completes. Sign in with the same account to recover the conversation, cart, and latest receipt.

For a demo, set Bengaluru, Vegetarian, a ₹300 budget, and the peanut exclusion. Ask for `Chole Bhature (Special) from Dosa Junction 97, under ₹300, no peanuts, within 30 minutes.` The catalogue price is ₹286, with a 22-minute city-based estimate. Ask to make it two to see the budget check, then preview the one-item cart and approve it. Tracking runs on the accelerated simulator clock.

**Dictate** transcribes into the composer for review before sending. **Talk to Genie** opens a voice session with a transcript, cart, budget, and explicit microphone control. Start speaking to send a finalized transcript and hear Genie's reply. Choose **Hinglish** for Hindi and English requests. In browsers that offer the matching on-device speech pack, **Enable on-device speech** downloads it through the browser. Otherwise recognition uses the browser’s normal speech service.

Typed requests and transcripts that you review and explicitly send go to `POST /api/genie/chat`. Genie calls the same tool registry as Inspector through an in-process MCP client. Tool activity, reply text, and cart updates stream back to the website, while order status is pushed over SSE. The browser speaks Genie's reply. Cart and checkout buttons update the order without adding a chat turn. To approve an order by voice, wait for the current preview and send a separate approval, for example `हाँ, ऑर्डर कर दो`. Totals above ₹2,000 require a second approval.

Genie can interpret common text and Hinglish requests locally. For broader phrasing, set `GENIE_MODEL_URL` to an OpenAI-compatible chat-completions endpoint, `GENIE_MODEL` to its model name, and `GENIE_MODEL_API_KEY` if the endpoint requires one. The optional model extracts search intent. Catalogue facts, cart decisions, and approvals come from the MCP flow.

### Enable OpenAI voice and Gemini chat

Set these server environment variables before starting Genie. Keep the values in an ignored local environment file or your host's secret settings.

| Variable | Enables |
| --- | --- |
| `OPENAI_API_KEY` | `gpt-transcribe` for microphone turns and `gpt-realtime-2.1-mini` for spoken replies. OpenAI API billing is separate from ChatGPT. |
| `GEMINI_API_KEY` | Gemini 3.8 Flash for chat interpretation and Gemini 3.5 Flash-Lite for microphone transcription. OpenAI takes precedence for transcription when configured. Set `GENIE_MODEL` to override the chat model, and optionally set `GENIE_MODEL_URL` and `GENIE_MODEL_API_KEY` for a custom endpoint. |
| `GENIE_BROWSER_PLAYBACK` | Render sets this to `true` to use browser speech for Gemini replies. Set it to `false` to enable EasyVoice if its key is configured. |
| `GENIE_LIVE_VOICE` | Set to `true` to opt into Gemini Live 1 using the existing `GEMINI_API_KEY`. The default keeps the current voice clip flow. |
| `EASYVOICE_API_KEY` | EasyVoice’s free `nova` voice for English replies. Hinglish playback uses browser speech when OpenAI is absent. |

For a local `.env` file, build with `npm run build` and start with `node --env-file=.env dist/server.js`. Keep your existing database settings in the environment. Create keys in the [OpenAI dashboard](https://platform.openai.com/api-keys) and [Google AI Studio](https://aistudio.google.com/apikey).

With either transcription provider configured, tap the mic to record and tap again to send. Clips stop automatically after 18 seconds. Dictation fills an editable draft. Voice chat sends the transcript through Genie and reads the resulting reply. Recordings go to the selected transcription provider, and reply text goes to the selected speech provider. Cloud voice routes require a signed-in profile. With neither transcription key configured, Genie uses browser recognition.

### Try real-time voice on a review build

Set `GENIE_LIVE_VOICE=true` with an unbilled Gemini API project to try Gemini Live 1 within Google's free-tier quota. In **Talk to Genie**, choose **Start live voice**, allow microphone access, and ask a menu question. The model streams audio replies. Choose **End live voice** to disconnect. The preview session also ends after two minutes. Live voice uses authenticated MCP menu lookup. To order, use Discover and approve the existing checkout preview. Text chat uses Gemini 3.8 Flash by default for model-based interpretation.

```sh
TWIGGY_BASE_URL=http://127.0.0.1:4103 node scripts/genie-live-smoke.mjs /path/to/menu-question.wav
```

Use an English WAV with three seconds of silence followed by “Which restaurants near me serve both dosa and idli?” The lead-in gives the connection time to open before the test prompt. The test verifies streamed audio, matching dishes and a cart that stays empty.

On Render, use the **web service → Environment → Add Environment Variable** controls to set `GENIE_LIVE_VOICE` on a separate preview service. The free mode needs no OpenAI key. For a paid OpenAI trial, add `OPENAI_API_KEY` in a test service's Environment settings and keep the value out of GitHub. In this codebase, that key enables the existing OpenAI clip transcription and speech pipeline. GPT-Live itself would require a separate integration. See [Google Live pricing](https://aistudio.google.com/docs/pricing#gemini-live-1), [OpenAI GPT-Live pricing](https://developers.openai.com/api/docs/models/gpt-live-1.2) and [Render secret settings](https://render.com/docs/configure-environment-variables).

Local sessions use an auth secret generated in the ignored `.local` directory. Set `BETTER_AUTH_URL` and a strong `BETTER_AUTH_SECRET` when running Genie on a non-local host.

### Delivery location and ETA

The demo accepts pins within 50 km of the selected city’s catalogue reference point. If an older saved pin falls outside that area, Genie shows a city-based estimate until you correct the pin.

Save your flat number, street and PIN code as delivery instructions. The supplied dataset includes restaurant coordinates and city names. Turning a customer address into a point requires a separate address-lookup service. For this dataset-only build, select **Use my current location** while at the address, or enter both coordinates for a different address. Genie uses the saved pin or the catalogue’s city reference point for the ETA. The simulation adds straight-line travel at 20 km/h to preparation time.

Changing the city or pin recalculates upcoming search and cart estimates and invalidates the current checkout preview. For example, `D2421` is estimated at 22 minutes from Bengaluru’s city reference and 10 minutes from the supplied `R097` coordinates used as a test pin. Orders keep the ETA from their approved preview.

External MCP clients can call `set_delivery_location` with `{"delivery_point":{"lat":12.96591,"lng":77.54639}}` for the same dataset-based test point. For “list restaurants near me” use `search_restaurants` with `{"sort_by":"distance"}`. Check the returned `eta_basis` to distinguish the saved pin from the city reference. For “a dosa under ₹400 in less than 40 minutes,” pass `{"query":"dosa","query_kind":"dish","max_total":399,"max_eta_minutes":39}`. Carry those limits into `add_to_cart` and obtain explicit approval after previewing.

### Verify Genie in Chromium

```sh
npm run smoke:genie -- --watch
```

This runs signup, editable dictation, spoken Hinglish input and output, streamed cart and tracking, and both checkout approvals through the browser. The script supplies simulated speech events to verify the application paths. Set `TWIGGY_CHROME_PATH` if Chrome is installed somewhere other than the default macOS path. Set `TWIGGY_SCREENSHOTS` to capture the sign-in, cart preview, and mobile tracking screens.

### Live provider voice test and intent evaluation

With Gemini and EasyVoice enabled, this browser test takes two short WAV files as microphone input. Use an English request such as “Order a dosa under four hundred rupees and under forty minutes” and a separate approval such as “Yes, place this order.” The test checks the returned audio, checks the price and ETA before approving, and watches live tracking reach Delivered.

```sh
node scripts/genie-voice-live.mjs /path/to/request.wav /path/to/approval.wav
node scripts/eval-intents.mjs /path/to/supplied/intents.json
```

The intent runner creates a fresh user for every supplied case. See [EVAL_RESULTS.md](EVAL_RESULTS.md) for the full score, latency, tool-call counts, estimated free-tier cost, and catalogue conflicts.

### Editorial photograph

The [Paneer Biryani](web/src/assets/paneer-biryani.jpg), [Chole Bhature](web/src/assets/chole-bhature-editorial.jpg), [Mysore Masala Dosa](web/src/assets/mysore-masala-dosa.jpg), [Kadai Paneer](web/src/assets/kadai-paneer.jpg), and [Pani Puri](web/src/assets/pani-puri.jpg) photographs are editorial artwork generated with the built-in ImageGen tool. The app reads catalogue prices, locations, availability, and allergens from MCP.

<details>
<summary>Image generation prompt</summary>

> Use case: photorealistic-natural. Asset type: field-to-table food editorial photograph for the Twiggy Genie website. Generate a wide horizontal composition, approximately 3:2. Show one beautifully styled, authentic plate of chole bhature, the catalogue dish, with two gently puffed golden bhature and a small deep bowl of dark chickpea chole on a simple table setting. Magazine cover quality food photography from a 45 degree near-overhead angle, natural side light, warm bakery-gold highlights and a rich olive green table in soft shadow, detailed crisp bread and glossy chickpeas. Keep the main dish and bowl within the right hand 55 percent of the composition, comfortably framed away from all edges so the image still crops well, extending the deep matte olive green table into the left side for live interface text. A quiet restrained composition, sophisticated tactile ceramic and linen, genuine depth of field, weekend lunch feeling. Food editorial only. No text anywhere, no typography, no labels, no logos, no illustration, no border, no watermarks, no imitation of any food brand or restaurant.

</details>

<details>
<summary>Catalogue photo prompts</summary>

> Use case: photorealistic-natural. Asset type: a single dish image for an Indian food catalogue card. Subject: [one dish below]. Editorial food photography, wide horizontal 3:2 crop, a centered, appetizing dish with room at all edges, 45 degree tabletop camera angle, genuine restaurant plating, calm natural side light with warm highlights, sharply detailed food, soft neutral surroundings. This is illustrative editorial photography of the named dish only. No other main dishes, no people, no brand, no logos, no writing, no graphics, no borders.

- Mysore masala dosa, an authentic golden crepe with a light crisp texture, elegantly folded with a hint of red masala and potato at the edge, served on a shallow dark forest-green ceramic plate
- Kadai paneer, a single well-composed blackened iron kadai of paneer and colorful peppers in a rich tomato masala, on a pale warm linen table
- Pani puri, a plate of four crisp golden puris filled for serving with a small cup of green pani beside them on a warm sand-colored table

</details>

## Use the MCP endpoint

### Get a test token

`POST /api/eval/token` creates a fresh isolated user and returns `{"token":"…"}`. Use these profile values to try the Bengaluru flow below.

```sh
curl --fail-with-body -sS http://127.0.0.1:4100/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
```

Use the token as `Authorization: Bearer <token>` for MCP and commerce API calls. It expires after 24 hours. Diet values are `veg`, `jain`, `eggetarian`, and `nonveg`. Use the catalogue's allergen tags in tool arguments. The budget field is optional for test profiles whose fixture only specifies diet, allergens, and city.

### Try it in MCP Inspector

Run `npm run inspector` for the web Inspector. Select **Streamable HTTP** and use `http://127.0.0.1:4100/mcp` as the server URL. Use the Inspector proxy and enter the test token in the bearer token field, or set the custom `Authorization` header. Connect and list the tools.

| Step | Tool | Arguments |
| --- | --- | --- |
| Read the menu | `get_menu` | `{"restaurant_id":"R097"}` |
| Add a dish | `add_to_cart` | `{"dish_id":"D2421","quantity":1}` |
| Check the ₹286 cart | `view_cart` | `{}` |
| Preview | `preview_order` | `{}` |
| Place after approving the exact preview | `place_order` | `{"confirmation_id":"<ID from preview_order>"}` |
| Track the saved order | `track_order` | `{"order_id":"<ID from place_order>"}` |

The same flow is scripted with the official Inspector CLI:

```sh
npm run smoke:inspector
npm run smoke:inspector -- --watch
```

`--watch` follows the order through `DELIVERED` on the default accelerated clock. The local Inspector dependency is pinned to v1.0.10 for compatibility with the installed Node 24 runtime. A newer Inspector can connect using Streamable HTTP.

### Checkout rules

- Use dish IDs from search or the menu. An item can be added only if the restaurant is open, is in the user's city, and the dish satisfies the saved diet, declared allergens, budget, and any stricter cart constraints. Each cart contains dishes from one restaurant. `update_cart` sets absolute quantities, with zero removing a line.
- `search_restaurants` can filter by cuisine, dish or restaurant name, diet, allergen exclusions, price, rating, spice, and ETA. `max_price` is per dish and `max_total` includes the requested quantity. Model-facing menus and search results use the structured catalogue fields.
- The ETA is the dish prep time plus straight-line travel at 20 km/h, rounded up to minutes. For a cart, use the longest prep time. A city-only test profile uses the most central existing restaurant coordinate in that city.
- `preview_order` issues a five-minute confirmation for the current user's exact cart version. Edits require a new preview. The client collects explicit user approval. Retrying a successful placement within the preview lifetime returns the existing receipt.
- Above ₹2,000, the first `place_order` call returns `RECONFIRMATION_REQUIRED` and a `reconfirmation_id`. Collect a separate approval and call `place_order` with both IDs. A Pune test profile with a ₹2,500 budget can exercise this path with ten `D0412` dishes for ₹2,280.
- The receipt is simulated and persists in PostgreSQL. Tracking advances through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. One simulated minute takes two seconds by default. `TWIGGY_SIMULATION_MINUTE_MS` changes that clock for newly placed orders. Cancellation is available until preparation starts.

## Commerce REST API

The authenticated REST routes and MCP tools use the same commerce service.

| Method and path | Operation |
| --- | --- |
| `POST /api/restaurants/search` | Search the catalogue |
| `GET /api/restaurants/:restaurant_id/menu` | Read a menu |
| `GET /api/cart` | View the user's cart |
| `POST /api/cart/items` | Add a quantity |
| `PATCH /api/cart/items` | Set quantities, swap, or remove |
| `POST /api/orders/preview` | Create a confirmation |
| `POST /api/orders` | Place an approved order |
| `GET /api/orders/:order_id` | Track an order |
| `POST /api/orders/:order_id/cancel` | Cancel an order |

`npm test` uses `TWIGGY_TEST_DATABASE_URL`, `DATABASE_URL`, or the standard PostgreSQL connection variables. It seeds a temporary schema and checks authentication, catalogue grounding, cart rules, confirmation expiry and replay, user isolation, second approval, and tracking.
