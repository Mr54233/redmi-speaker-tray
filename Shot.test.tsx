// 截图：需要真实平台（`nsh test --target windows Shot.test.tsx`）。深浅两套各一张。
// 0.10.0 起 --target 下测试文件拿不到原生模块（Speaker 在被 open 的 app 里），
// 所以测试只负责截图；设备状态（均衡模式 + 清晰曲线）由运行者用 knob 提前设好，
// 面板轮询 1.5 秒内同步出「清晰 ✓」。
import { expect, open, test } from "nsh/test";

test("面板外观（深色）", async () => {
  const app = await open("./App.tsx", { width: 380, height: 1100, storage: { panelOpen: "1", scheme: "dark" } });
  await app.waitFor("text:套用 EQ 预设");
  await sleep(1200); // 等一轮轮询，画面稳定
  const png = await app.screenshot(".nsh/panel-dark.png");
  expect(png.length).toBeGreaterThan(1000);
});

test("面板外观（浅色）", async () => {
  const app = await open("./App.tsx", { width: 380, height: 1100, storage: { panelOpen: "1", scheme: "light" } });
  await app.waitFor("text:套用 EQ 预设");
  await sleep(1200);
  const png = await app.screenshot(".nsh/panel-light.png");
  expect(png.length).toBeGreaterThan(1000);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));