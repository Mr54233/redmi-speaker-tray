// 设备端到端测试：headless 运行（`nsh test`），真实驱动音箱并回读验证。
import { expect, open, test } from "nsh/test";
import { Speaker } from "redmispeakertray-native";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("面板读得到设备状态并显示真实数值", async () => {
  const app = await open("./App.tsx", { width: 380, height: 720, storage: { panelOpen: "1" } });
  await app.waitFor("text:音效");
  const texts = app.texts().join("|");
  expect(texts).toMatch(/\d+% · (USB|蓝牙|AUX)/);
  expect(texts).toMatch(/音量/);
});

test("点「低音」→ 设备音效变 1；点「电影」→ 变 4；最后恢复原值", async () => {
  const app = await open("./App.tsx", { width: 380, height: 720, storage: { panelOpen: "1" } });
  await app.waitFor("text:音效");
  const dev = new Speaker();
  const before = await dev.status();
  try {
    await app.press("低音");
    await sleep(1500);
    expect((await dev.status()).equalizerIndex).toBe(1);
    await app.press("电影");
    await sleep(1500);
    expect((await dev.status()).equalizerIndex).toBe(4);
  } finally {
    await dev.set(0x40, before.equalizerIndex);
    await sleep(600);
    expect((await dev.status()).equalizerIndex).toBe(before.equalizerIndex);
    dev.dispose();
  }
});

test("点「极光」切灯效 3，点「炉火」切 4；最后恢复原值", async () => {
  const app = await open("./App.tsx", { width: 380, height: 720, storage: { panelOpen: "1" } });
  await app.waitFor("text:音效");
  const dev = new Speaker();
  const before = await dev.status();
  try {
    await app.press("极光");
    await sleep(1500);
    expect((await dev.status()).lightEffectIndex).toBe(3);
    await app.press("炉火");
    await sleep(1500);
    expect((await dev.status()).lightEffectIndex).toBe(4);
  } finally {
    await dev.set(0x30, before.lightEffectIndex);
    await sleep(600);
    expect((await dev.status()).lightEffectIndex).toBe(before.lightEffectIndex);
    dev.dispose();
  }
});

test("点「蓝」→ 律动颜色变 1；最后恢复原值", async () => {
  const app = await open("./App.tsx", { width: 380, height: 720, storage: { panelOpen: "1" } });
  await app.waitFor("text:音效");
  const dev = new Speaker();
  const before = await dev.status();
  try {
    await app.press("蓝");
    await sleep(1300);
    expect((await dev.status()).syldColor).toBe(1);
  } finally {
    await dev.set(0x89, before.syldColor);
    await sleep(500);
    expect((await dev.status()).syldColor).toBe(before.syldColor);
    dev.dispose();
  }
});