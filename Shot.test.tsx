// 截图：需要真实平台（`nsh test --target windows Shot.test.tsx`）。深浅两套各一张。
import { expect, open, test } from "nsh/test";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("面板外观（深色）", async () => {
  const app = await open("./App.tsx", { width: 380, height: 1100, storage: { panelOpen: "1", scheme: "dark" } });
  await app.waitFor("text:音效");
  await sleep(1500);
  const png = await app.screenshot(".nsh/panel-dark.png");
  expect(png.length).toBeGreaterThan(1000);
});

test("面板外观（浅色）", async () => {
  const app = await open("./App.tsx", { width: 380, height: 1100, storage: { panelOpen: "1", scheme: "light" } });
  await app.waitFor("text:音效");
  await sleep(1500);
  const png = await app.screenshot(".nsh/panel-light.png");
  expect(png.length).toBeGreaterThan(1000);
});
