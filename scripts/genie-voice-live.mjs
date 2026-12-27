import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const origin = process.env.TWIGGY_BASE_URL ?? "http://127.0.0.1:4100";
const [request, approval] = process.argv.slice(2);
assert.ok(request && approval, "Supply WAV files for the request and separate approval.");
const chrome = process.env.TWIGGY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
async function withVoice(file, storageState, run) {
  const browser = await chromium.launch({ executablePath: chrome, args: [
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-audio-capture=" + resolve(file) + "%noloop",
  ] });
  try {
    const page = await browser.newPage({ permissions: ["microphone"], storageState });
    await page.addInitScript(() => {
      if (!window.speechSynthesis) return;
      const speak = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (utterance) => {
        window.genieSpokenReply = utterance.text;
        return speak(utterance);
      };
    });
    await page.goto(origin);
    return await run(page);
  } finally {
    await browser.close();
  }
}

async function speak(page) {
  const studio = page.getByRole("dialog", { name: "Talk to Genie" });
  await page.getByRole("button", { name: "Talk to Genie", exact: true }).click();
  await studio.getByLabel("Conversation language").selectOption("english");
  await studio.getByRole("button", { name: "Start speaking" }).click();
  await studio.getByText("Tap the microphone again to transcribe").waitFor();
  await page.waitForTimeout(4500);
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/voice/transcribe")),
    studio.getByRole("button", { name: "Stop microphone" }).click(),
  ]);
  const data = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(data));
  console.log("Gemini transcript:", data.text);
  const transcript = studio.getByRole("textbox", { name: "Review what Genie heard" });
  await transcript.waitFor();
  assert.equal(await transcript.inputValue(), data.text);
  await studio.getByRole("button", { name: "Send transcript" }).click();
  return studio;
}

const state = await withVoice(request, undefined, async (page) => {
  await page.getByRole("button", { name: "Create an account", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Voice demo");
  await page.getByLabel("Email address").fill(randomUUID() + "@example.test");
  await page.getByLabel("Password").fill(randomUUID());
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByLabel("City", { exact: true }).selectOption("Bengaluru");
  await page.getByLabel(/Default budget/).fill("400");
  await page.getByRole("button", { name: "Start ordering" }).click();
  const settings = await (await page.request.get(origin + "/api/genie/state")).json();
  if (settings.easy_voice) {
    const [audio] = await Promise.all([page.waitForResponse((res) => res.url().endsWith("/voice/reply")), speak(page)]);
    assert.equal(audio.status(), 200);
    assert.match(audio.headers()["content-type"], /^audio\/mpeg/);
    assert.ok((await audio.body()).length > 1000);
  } else {
    await speak(page);
    await page.waitForFunction(() => /dosa/i.test(window.genieSpokenReply ?? ""));
  }
  const snapshot = await (await page.request.get(origin + "/api/genie/state")).json();
  assert.match(snapshot.cart.items[0].name, /dosa/i);
  assert.ok(snapshot.cart.total < 400 && snapshot.cart.eta.minutes < 40);
  assert.equal(snapshot.order, null);
  console.log(`${settings.easy_voice ? "EasyVoice" : "Browser speech"} received the reply. Pending preview ₹${snapshot.cart.total}, ${snapshot.cart.eta.minutes} min.`);
  return page.context().storageState();
});

await withVoice(approval, state, async (page) => {
  const studio = await speak(page);
  await studio.getByText("Latest simulated order").waitFor();
  await studio.getByRole("button", { name: "Close voice conversation" }).click();
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  await page.locator(".timeline .current").filter({ hasText: "Delivered" }).waitFor({ timeout: 90_000 });
  const snapshot = await (await page.request.get(origin + "/api/genie/state")).json();
  assert.equal(snapshot.order.status, "DELIVERED");
  console.log("Separate spoken approval placed the simulated order. Tracking reached Delivered.");
});
