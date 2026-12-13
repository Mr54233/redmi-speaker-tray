// 旋钮 OSD：外部（另一个会话，等于音箱旋钮 / 另一台电脑）改音量后，轮询回读到变化 → 弹 OSD 显示确切百分比。
import { expect, open, test } from "nsh/test";
import { Speaker } from "redmispeakertray-native";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("外部改音量 → OSD 弹出并显示新百分比，1.2 秒后消失", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 380, height: 720, storage: { panelOpen: "0" } });
  await sleep(2500); // 面板关着：等两轮轮询，让 app 读到设备基线
  const dev = new Speaker();
  const before = (await dev.status()).volumeLevel;
  const other = before >= 8 ? before - 3 : before + 3;
  try {
    expect(app.windowIds()).not.toContain("osd");
    await dev.set(0x74, other); // app 不知道这次写入：对它来说就是旋钮
    await app.waitUntil(() => app.window("osd").state()?.visible === true, { timeout: 6000 });
    expect(app.texts().some((t) => t.trim() === String(other * 6))).toBe(true);
    await app.waitUntil(() => app.window("osd").state()?.visible !== true, { timeout: 4000 });
  } finally {
    await dev.set(0x74, before);
    dev.dispose();
  }
});

test("关闭「旋钮音量提示」后外部改音量不再弹", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 380, height: 720, storage: { panelOpen: "0", knobOsd: "off" } });
  await sleep(2500);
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
