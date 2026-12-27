import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const appURL = process.env.TWIGGY_BASE_URL ?? "http://127.0.0.1:4100";
const chrome = process.env.TWIGGY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const screenshots = process.env.TWIGGY_SCREENSHOTS;
const catalogue = JSON.parse(await readFile(new URL("../data/restaurants.json", import.meta.url), "utf8"));
const testPoint = catalogue.find(({ id }) => id === "R097");
if (screenshots) await mkdir(screenshots, { recursive: true });

const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(12_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const speech = { next: "", recognized: [], replies: [] };
    window.genieSpeechTest = speech;
    class FakeRecognition {
      start() {
        speech.recognized.push(this.lang);
        setTimeout(() => this.onresult?.({
          resultIndex: 0, results: [{ isFinal: true, 0: { transcript: speech.next } }],
        }), 15);
      }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    class FakeUtterance {
      constructor(text) { this.text = text; }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: FakeRecognition });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: FakeUtterance });
    Object.defineProperty(window, "speechSynthesis", { value: {
      cancel() {},
      getVoices: () => [{ name: "Test Hindi", lang: "hi-IN" }],
      speak(utterance) {
        speech.replies.push({ text: utterance.text, lang: utterance.lang });
        setTimeout(() => utterance.onend?.(), 15);
      },
    } });
  });

  const email = `genie-test-${randomUUID().slice(0, 12)}@example.test`;
  const password = randomUUID();
  await page.goto(appURL);
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-sign-in.png") });
  await page.getByRole("button", { name: "Create an account", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Genie Demo");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByRole("heading", { name: "Set up your profile" }).waitFor();
  await page.locator('select[name="city"]').selectOption("Bengaluru");
  await page.getByRole("textbox", { name: /Delivery address/ }).fill("Flat 12, PIN 560001");
  await page.getByLabel(/Default budget/).fill("300");
  await page.getByRole("button", { name: "peanut", exact: true }).click();
  await page.getByRole("button", { name: "Start ordering" }).click();
  await page.getByRole("heading", { name: "What are you craving?" }).waitFor();
  await page.locator(".catalogue-card").first().waitFor();
  const addressOnly = await (await page.request.get(new URL("/api/genie/state", appURL).href)).json();
  assert.equal(addressOnly.profile.address, "Flat 12, PIN 560001");
  assert.equal(addressOnly.profile.delivery_point, null);
  await page.getByRole("heading", { name: "Recommended in Bengaluru" }).waitFor();
  console.log("Genie signup, login session, and profile saved in Chromium.");
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-workspace.png") });

  const cart = page.getByRole("complementary", { name: "Cart and order tracking" });
  const openCart = () => page.getByRole("button", { name: /View cart/ }).click();
  const openOrders = () => page.getByRole("button", { name: "Orders", exact: true }).click();
  const closeDrawer = () => page.getByRole("button", { name: "Close cart drawer" }).click();
  const search = page.getByRole("textbox", { name: "Search dishes or restaurants" });
  await page.getByRole("button", { name: "Ready within 30 min" }).click();
  await page.waitForFunction(() => {
    const labels = [...document.querySelectorAll(".catalogue-time")];
    return labels.length > 0 && labels.every((label) => Number(label.textContent.match(/\d+/)?.[0]) <= 30);
  });
  await page.getByRole("button", { name: "Dosa", exact: true }).click();
  await page.getByRole("heading", { name: "Results for “dosa”" }).waitFor();
  await page.locator(".catalogue-card").first().getByRole("heading", { name: /dosa/i }).waitFor();
  await search.fill("Chole Bhature (Special)");
  await page.getByRole("button", { name: "Search catalogue" }).click();
  const originalDish = page.locator('.catalogue-card[data-dish-id="D2421"]');
  await originalDish.getByRole("button", { name: /Add Chole Bhature/ }).click();
  await openCart();
  await cart.getByRole("button", { name: /Place order/ }).waitFor();
  await cart.getByText("22 min estimated", { exact: true }).waitFor();
  await cart.getByRole("button", { name: /Decrease Chole Bhature.*quantity/ }).click();
  await cart.getByText("Your cart is empty", { exact: true }).waitFor();
  const checkoutState = await (await page.request.get(new URL("/api/genie/state", appURL).href)).json();
  assert.deepEqual(checkoutState.messages, [], "Add and quantity buttons must leave chat empty.");
  await closeDrawer();
  console.log("Discover searched the MCP catalogue, added a real dish and updated the live cart.");
  await page.getByRole("button", { name: "Ask Genie", exact: true }).click();

  const input = page.getByRole("textbox", { name: "Message Genie" });
  assert.equal(await input.inputValue(), "Chole Bhature (Special)");
  const beforeDictation = await page.locator(".user-message").count();
  await page.evaluate(() => { window.genieSpeechTest.next = "₹300 ke andar spicy veg, peanuts nahi"; });
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("textarea")?.value.includes("peanuts nahi"));
  assert.equal(await page.locator(".user-message").count(), beforeDictation);
  console.log("Dictation filled an editable draft without sending it.");

  const studio = page.getByRole("dialog", { name: "Talk to Genie" });
  async function speak(text, recognized = text) {
    await page.evaluate((request) => { window.genieSpeechTest.next = request; }, recognized);
    await studio.getByRole("button", { name: "Start speaking" }).click();
    const transcript = studio.getByRole("textbox", { name: "Review what Genie heard" });
    await transcript.waitFor();
    assert.equal(await transcript.inputValue(), recognized);
    if (recognized !== text) await transcript.fill(text);
    await studio.getByRole("button", { name: "Send transcript" }).click();
    await studio.getByText(text, { exact: true }).waitFor();
  }
  await page.getByRole("button", { name: "Voice chat", exact: true }).click();
  await speak("Chole Bhature (Special) from Dosa Junction 97, ₹300 ke andar, peanuts nahi, 30 minute ke andar.");
  await studio.getByRole("button", { name: /Place order/ }).waitFor();
  await studio.getByText("22 min estimated from the city reference", { exact: true }).waitFor();
  await page.waitForFunction(() => window.genieSpeechTest.replies.length >= 1);
  const speech = await page.evaluate(() => window.genieSpeechTest);
  assert.deepEqual(speech.recognized, ["hi-IN", "hi-IN"]);
  assert.equal(speech.replies[0].lang, "hi-IN");
  assert.match(speech.replies[0].text, /286 रुपये/);
  console.log("Spoken Hinglish request streamed MCP activity and produced a spoken ₹286 preview.");
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-voice.png") });
  await studio.getByRole("button", { name: "Close voice conversation" }).click();
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-preview.png") });

  await input.fill("make it two");
  await input.press("Enter");
  await page.getByText(/That would total ₹572, above your ₹300 limit/).waitFor();
  await openCart();
  await cart.getByRole("button", { name: "Preview order" }).click();
  await cart.getByRole("button", { name: /Place order/ }).waitFor();
  await closeDrawer();
  await page.getByRole("button", { name: "Voice chat", exact: true }).click();
  await speak("हाँ ऑर्डर कर दो");
  await studio.locator(".studio-receipt").waitFor();
  await studio.getByRole("button", { name: "Close voice conversation" }).click();
  await openCart();
  await cart.getByText("Your cart is empty", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await cart.getByText("Simulated", { exact: true }).waitFor();
  console.log("Budget-breaking edit rejected. A separate spoken approval placed the saved receipt.");

  if (process.argv.includes("--watch")) {
    await cart.locator(".timeline .current").filter({ hasText: "Delivered" }).waitFor({ timeout: 55_000 });
    console.log("The live browser order timeline reached Delivered without reloading.");
  }
  const receipt = await cart.locator(".receipt-info strong").textContent();
  await page.reload();
  await openOrders();
  await cart.getByText(receipt, { exact: true }).waitFor();
  await closeDrawer();
  await page.getByLabel("Account menu").click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("heading", { name: "Recommended in Bengaluru" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-mobile-discover.png") });
  await openOrders();
  await cart.getByText(receipt, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-mobile.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Orders" }).waitFor({ state: "hidden" });
  assert.deepEqual(pageErrors, []);
  console.log("Receipt persisted across reload and sign-in. The mobile cart view fit the viewport.");

  await page.setViewportSize({ width: 1440, height: 920 });
  await page.context().setGeolocation({ latitude: testPoint.lat, longitude: testPoint.lng });
  await page.context().grantPermissions(["geolocation"], { origin: new URL(appURL).origin });
  await page.getByLabel("Account menu").click();
  await page.getByRole("button", { name: "Preferences", exact: true }).click();
  await page.getByRole("button", { name: "Use my current location" }).click();
  await page.getByText("This pin will be used for nearby results and simulated delivery times.").waitFor();
  await page.getByLabel(/Default budget/).fill("400");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await page.getByText("Delivery pin set", { exact: true }).waitFor();
  const pinnedSearch = await page.request.post(new URL("/api/genie/catalogue", appURL).href, {
    data: { query: "Chole Bhature (Special)" },
  });
  assert.equal(pinnedSearch.status(), 200);
  const pinned = await pinnedSearch.json();
  assert.equal(pinned.eta_basis, "delivery_point");
  assert.equal(pinned.restaurants.flatMap((restaurant) => restaurant.matching_dishes)
    .find((item) => item.id === "D2421")?.eta_minutes, 10);
  console.log("Saving the location pin recalculated the same dish from 22 to 10 minutes.");

  await page.getByRole("button", { name: "Talk to Genie", exact: true }).click();
  await studio.getByLabel("Conversation language").selectOption("english");
  await speak("Just list restaurants near me");
  await studio.getByText(/Closest open restaurants to your saved delivery pin/).waitFor();
  await studio.getByText(/1\. Dosa Junction 97 · 0.00 km/).waitFor();
  await speak("Order a dosa for me under four hundred, ETA less than forty minutes",
    "Order a dosa for me under four hundred, ETA less than fourteen minutes");
  await studio.getByRole("button", { name: /Place order/ }).waitFor();
  await studio.getByText(/Shall I place this simulated order\?/).waitFor();
  const dosaState = await (await page.request.get(new URL("/api/genie/state", appURL).href)).json();
  assert.match(dosaState.cart.items[0].name, /dosa/i);
  assert.ok(dosaState.cart.total < 400 && dosaState.cart.eta.minutes < 40);
  assert.equal(dosaState.order.order_id.slice(0, 8).toUpperCase(), receipt.replace("Order ", ""));
  if (screenshots) await page.screenshot({ path: join(screenshots, "genie-voice-dosa.png") });
  await studio.getByRole("button", { name: "Close voice conversation" }).click();
  const removed = await page.request.post(new URL("/api/genie/chat", appURL).href, {
    data: { kind: "quantity", dish_id: dosaState.cart.items[0].dish_id, quantity: 0 },
  });
  assert.equal(removed.status(), 200);
  await removed.text();
  console.log(`Voice listed nearby restaurants and previewed ${dosaState.cart.items[0].name} from ${dosaState.cart.restaurant_name} for ₹${dosaState.cart.total} in ${dosaState.cart.eta.minutes} minutes.`);

  const profileResponse = await page.request.put(new URL("/api/genie/profile", appURL).href, {
    data: { city: "Pune", diet: "veg", allergens: [], budget: 2500, address: "" },
  });
  assert.equal(profileResponse.status(), 200);
  async function turn(text, approval, checkout = false) {
    const response = await page.request.post(new URL("/api/genie/chat", appURL).href, {
      data: checkout ? { kind: "approve", approval } : { kind: "message", language: "english", text, approval },
    });
    assert.equal(response.status(), 200);
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  }
  const preparation = await turn("Order 10 of D0412");
  const preview = preparation.find((event) => event.type === "review" && event.review)?.review;
  assert.equal(preview?.cart.total, 2280);
  const withoutReview = await turn("Yes, place this order");
  assert.equal(withoutReview.some((event) => event.type === "order"), false);
  const approval = { confirmation_id: preview.confirmation_id, stage: "preview" };
  const firstApproval = await turn(undefined, approval, true);
  assert.equal(firstApproval.some((event) => event.type === "order"), false);
  assert.ok(firstApproval.some((event) => event.review?.stage === "reconfirm"));
  const repeatedFirst = await turn(undefined, approval, true);
  assert.equal(repeatedFirst.some((event) => event.type === "order"), false);
  assert.ok(repeatedFirst.some((event) => event.type === "action_error"));
  const secondApproval = await turn(undefined, { ...approval, stage: "reconfirm" }, true);
  assert.equal(secondApproval.find((event) => event.type === "order")?.order?.cart.total, 2280);
  const messages = (events) => events.find((event) => event.type === "complete").messages;
  assert.deepEqual(messages(secondApproval), messages(withoutReview), "Checkout approvals must leave chat history unchanged.");
  console.log("Genie rejected approval without a visible preview and required two distinct approvals at ₹2,280.");
} finally {
  await browser.close();
}
