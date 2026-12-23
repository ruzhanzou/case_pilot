import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const sample = process.env.CASEPILOT_QWEN_ASR_TEST_WAV;
test.skip(!sample, "Requires an isolated Qwen ASR instance and a synthetic Mandarin WAV");
test.use({ video: "off", trace: "off" });

test("Qwen recognizes Mandarin through the recorder and only updates the draft", async ({ page }, info) => {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const account = await page.request.post(api + "/auth/register", { data: {
    email: "asr-" + crypto.randomUUID() + "@casepilot.test", password: "CasePilot123!", display_name: "QA",
  } });
  expect(account.ok()).toBeTruthy();
  const space = (await account.json()).spaces[0].id;
  const models = await page.request.get(api + "/generation-models?space_id=" + space);
  expect(await models.json()).toMatchObject({dictation_available: true, dictation_format: "wav16"});

  // Only replace the microphone. Exercise MediaRecorder, PCM conversion, the API and actual inference.
  await page.addInitScript(base64 => {
    localStorage.setItem("casepilot.locale.v1", "zh-CN");
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const source = context.createBufferSource();
      const destination = context.createMediaStreamDestination();
      source.buffer = await context.decodeAudioData(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer);
      source.connect(destination);
      source.onended = () => { document.documentElement.dataset.finishedPlaying = "true"; };
      await context.resume();
      source.start(context.currentTime + 0.4);
      return destination.stream;
    };
  }, readFileSync(sample!, "base64"));

  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/messages")) submitted.push(req.url());
  });
  await page.goto("/workbench");
  const composer = page.locator(".new-conversation__composer");
  const input = composer.locator("textarea");
  await input.fill("Android");
  await composer.getByRole("button", { name: "语音输入" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-finished-playing", "true");
  const response = page.waitForResponse(r => r.url().endsWith("/dictation") && r.request().method() === "POST",
    {timeout: 90_000});
  await composer.getByRole("button", { name: "停止并转写" }).click();
  const result = await response;
  expect(result.ok(), await result.text()).toBeTruthy();
  expect(result.request().headers()["content-type"]).toBe("audio/wav");
  await expect(input).toHaveValue(/^Android\n.*打开音乐/);
  await page.screenshot({path: info.outputPath("dictation.png")});
  await input.fill("已编辑的语音草稿");
  await expect(input).toHaveValue("已编辑的语音草稿");
  expect(submitted).toEqual([]);
});
