// 旋钮 OSD：外部（另一个会话，等于音箱旋钮 / 另一台电脑）改音量，稳定后弹一次、停 3 秒。
import { expect, open, test } from "nsh/test";
import { Speaker } from "redmispeakertray-native";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("拧动中不弹；拧完后弹最终值，停约 3 秒", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 380, height: 720, storage: { panelOpen: "0" } });
  await sleep(2000);
  const dev = new Speaker();
  const before = (await dev.status()).volumeLevel;
  const step = before >= 8 ? -1 : 1;
  const vis = () => app.window("osd").state()?.visible === true;
  try {
    expect(vis()).toBe(false);
    // 连拧 3 格，每格 ~100ms（真人拧旋钮的节奏；比 150ms 快轮询还快，中间值不该弹）
    let lv = before;
    for (let i = 0; i < 3; i++) { lv += step; await dev.set(0x74, lv); }
    expect(vis()).toBe(false); // 刚拧完，还没判定稳定，不弹
    // 拧完：两轮稳定（~1.2s）后弹，显示最终值
    await app.waitUntil(vis, { timeout: 3000 });
    expect(app.texts().some((t) => t.trim() === String(lv * 6))).toBe(true);
    const shownAt = Date.now();
    await sleep(2400);
    expect(vis()).toBe(true); // 3 秒内一直在
    await app.waitUntil(() => !vis(), { timeout: 1500 });
    expect(Date.now() - shownAt).toBeGreaterThanOrEqual(2400);
    expect(Date.now() - shownAt).toBeLessThan(4200);
  } finally {
    await dev.set(0x74, before);
    dev.dispose();
  }
});

test("关闭「旋钮音量提示」后外部改音量不再弹", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 380, height: 720, storage: { panelOpen: "0", knobOsd: "off" } });
  await sleep(2000);
  const dev = new Speaker();
  const before = (await dev.status()).volumeLevel;
  const other = before >= 8 ? before - 2 : before + 2;
  try {
    await dev.set(0x74, other);
    await sleep(3500);
    expect(app.window("osd").state()?.visible ?? false).toBe(false);
  } finally {
    await dev.set(0x74, before);
    dev.dispose();
  }
});