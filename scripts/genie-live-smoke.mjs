import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const origin = process.env.TWIGGY_BASE_URL ?? "http://127.0.0.1:4103";
const [recording] = process.argv.slice(2);
assert.ok(recording, "Pass a WAV asking for restaurants serving dosa and idli.");
const browser = await chromium.launch({
  executablePath: process.env.TWIGGY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-audio-capture=" + resolve(recording) + "%noloop"],
});
try {
  const page = await browser.newPage({ permissions: ["microphone"] });
  if (process.env.TWIGGY_DEBUG_LIVE) {
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const keys = Object.keys(JSON.parse(String(payload)));
        if (!keys.includes("realtimeInput")) console.log("Sent", keys);
      });
      socket.on("framereceived", ({ payload }) => console.log("Received", Object.keys(JSON.parse(String(payload)))));
      socket.on("socketerror", () => console.log("WebSocket error"));
    });
    page.on("pageerror", (error) => console.log("Page error", error.message));
  }
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.sampleRate === 24_000) window.genieLiveAudioStarted = true;
      return start.apply(this, args);
    };
  });
  await page.goto(origin);
  await page.getByRole("button", { name: "Create an account", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Live voice test");
  await page.getByLabel("Email address").fill(randomUUID() + "@example.test");
  await page.getByLabel("Password").fill(randomUUID());
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByLabel("City", { exact: true }).selectOption("Bengaluru");
  await page.getByRole("button", { name: "Start ordering" }).click();
  await page.getByRole("button", { name: "Talk to Genie", exact: true }).click();
  const studio = page.getByRole("dialog", { name: "Talk to Genie" });
  const [lookup] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/voice/live-search")),
    studio.getByRole("button", { name: "Start live voice" }).click(),
    studio.getByText("Live microphone on", { exact: true }).waitFor(),
  ]);
  assert.equal(lookup.status(), 200);
  const menu = await lookup.json();
  assert.ok(menu.restaurants.length, "Expected matching restaurants.");
  for (const restaurant of menu.restaurants) {
    assert.ok(restaurant.dishes.some((dish) => /dosa/i.test(dish.name)));
    assert.ok(restaurant.dishes.some((dish) => /idli/i.test(dish.name)));
  }
  await page.waitForFunction(() => window.genieLiveAudioStarted);
  await studio.getByRole("button", { name: "End live voice" }).click();
  await studio.getByRole("button", { name: "Start live voice" }).waitFor();
  const snapshot = await (await page.request.get(origin + "/api/genie/state")).json();
  assert.equal(snapshot.cart.items.length, 0);
  assert.equal(snapshot.order, null);
  console.log("Live microphone, both-dish MCP search, streamed audio, session stop, and untouched checkout verified.");
} finally {
  await browser.close();
}
