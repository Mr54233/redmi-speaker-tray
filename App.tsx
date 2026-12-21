// Redmi 电脑音箱托盘控制（nsh 版）：托盘 + 控制面板 + 音量提示（滚轮、旋钮）。
import { cleanup, colorScheme, effect, Image, mount, setColorScheme, Scroll, type Bounds, type Signal, signal, Storage, Text, View } from "nsh";
import { Window, Tray, Application, displays, type WindowRef } from "nsh/desktop";
import { Speaker, Autostart, type SpeakerStatus } from "redmispeakertray-native";
import { Panel } from "./src/Panel";
import { theme, type Scheme } from "./src/look";
// 托盘图标：按音量分档，深浅两套（Windows 通知区域的原生做法：线条随主题色）。
import trayDarkMute from "./assets/tray-dark-mute.png";
import trayDark0 from "./assets/tray-dark-0.png";
import trayDark1 from "./assets/tray-dark-1.png";
import trayDark2 from "./assets/tray-dark-2.png";
import trayLightMute from "./assets/tray-light-mute.png";
import trayLight0 from "./assets/tray-light-0.png";
import trayLight1 from "./assets/tray-light-1.png";
import trayLight2 from "./assets/tray-light-2.png";

type SchemeChoice = "system" | "light" | "dark";
/** OSD 的位置：屏幕中下（Windows 原生音量条的位置）或屏幕正中。 */
type OsdPos = "bottom" | "center";
const OSD_POS_IDS: Record<OsdPos, number> = { bottom: 0, center: 1 };
const OSD_POS_REV: Record<number, OsdPos> = { 0: "bottom", 1: "center" };
const OSD_POS_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "屏幕中下"], [1, "屏幕居中"]];
function isOsdPos(v: string | null): v is OsdPos { return v === "bottom" || v === "center"; }

/** 音量等级 → 百分比。必须和 Rust 侧 `SpeakerStatus::volume_percent` 完全一致（等级 × 6，满级 100）。 */
function percentOf(level: number) {
  if (level < 0) return -1;
  if (level >= 16) return 100;
  return level * 6;
}

const PANEL = { width: 380, height: 720 };

const speaker = new Speaker();

/** 托盘图标：静音 / 低 / 中 / 高。 */
function trayIcon(s: SpeakerStatus | null, scheme: Scheme) {
  const dark = scheme === "dark";
  if (!s) return dark ? trayDark1 : trayLight1;
  const v = s.volumePercent;
  if (v <= 0) return dark ? trayDarkMute : trayLightMute;
  if (v < 34) return dark ? trayDark0 : trayLight0;
  if (v < 67) return dark ? trayDark1 : trayLight1;
  return dark ? trayDark2 : trayLight2;
}

function App() {
  // 托盘常驻：没有窗口也不退出。
  Application.setQuitMode("explicit");

  // ---- 外观：跟随系统 / 浅色 / 深色，存起来下次沿用 ----
  const schemeChoice = signal<SchemeChoice>("system");
  void Storage.getItem("scheme").then((v) => {
    if (v === "light" || v === "dark" || v === "system") schemeChoice.set(v);
  });
  effect(() => setColorScheme(schemeChoice()));
  const setSchemeChoice = (c: SchemeChoice) => {
    schemeChoice.set(c);
    void Storage.setItem("scheme", c);
  };
  const scheme = () => colorScheme();

  // ---- OSD 位置：默认屏幕中下（和 Windows 原生音量条一致），可在设置里换 ----
  const osdPos = signal<OsdPos>("bottom");
  void Storage.getItem("osdPos").then((v) => { if (isOsdPos(v)) osdPos.set(v); });
  const setOsdPos = (p: OsdPos) => {
    osdPos.set(p);
    void Storage.setItem("osdPos", p);
  };

  // ---- 设备状态 ----
  const panel = signal<WindowRef | null>(null);
  const status = signal<SpeakerStatus | null>(null);
  // 面板是否打开（受控 open）：关闭按钮和 closePress 只是收起，进程留在托盘。
  // 默认收起（托盘单击才开）；headless 测试通过 Storage 的 panelOpen=1 让它一启动就展开。
  const shown = signal(false);
  void Storage.getItem("panelOpen").then((v) => { if (v === "1") shown.set(true); });
  let inFlight = false;
  // 最近一次本地发起、还没被轮询确认的音量等级。null = 没有未确认的本地操作。
  // 带时间戳：设备应用慢（命令在途）时回读还是旧值，别急着清，5 秒后兜底过期。
  let pendingVolume: { level: number; at: number } | null = null;
  const markPendingVolume = (level: number) => { pendingVolume = { level, at: Date.now() }; };
  // 外部音量改动（音箱旋钮、机身键）弹 OSD 的开关，默认开。轮询回读到的音量既不是
  // 上次的值、也对不上本地刚发的，就是外部改的。
  const knobOsd = signal(true);
  void Storage.getItem("knobOsd").then((v) => knobOsd.set(v !== "off"));
  const setKnobOsd = (on: boolean) => {
    knobOsd.set(on);
    void Storage.setItem("knobOsd", on ? "on" : "off");
  };

  // 旋钮 OSD 的节奏：拧动中回读一路在变，这时弹只会闪中间值。等它稳定——连续
  // 两轮（约 1.2 秒）回读同一个值 = 拧完了——再弹一次最终值，停 3 秒。
  // 本地操作（滚轮、滑块）期间回读可能是排队的中间旧值，一律不当旋钮（v1.1.0 的毛病）。
  // 旋钮拧动的发现：平时 1.5 秒慢慢轮询；一旦回读的音量变了，就切成 150ms 快轮询，
  // 直到它稳定（约 200ms 没再变）= 拧完了，弹一次最终值、停 3 秒，再回到慢轮询。
  // 这样从停手到出 OSD 约 0.2-0.4 秒，而平时不白白增加设备流量。
  const IDLE_MS = 1500;
  const FAST_MS = 150;
  let knobLevel: number | null = null; // 拧动过程中看到的最新值
  let knobStableAt = 0; // 它从什么时候起没再变
  let fastUntil = 0; // 快轮询到什么时候（拧动期间一直续）
  let timer: ReturnType<typeof setInterval> | undefined;
  let period = 0; // 当前定时器的周期，变了才重建
  const setPeriod = (ms: number) => {
    if (period === ms) return;
    period = ms;
    clearInterval(timer);
    timer = setInterval(refresh, ms);
  };
  const refresh = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const s = await speaker.status();
      const prev = status();
      const now = Date.now();
      if (pendingVolume && now - pendingVolume.at > 5000) pendingVolume = null;
      const lv = s.volumeLevel;
      if (pendingVolume === null && prev && knobOsd()) {
        if (lv !== prev.volumeLevel) {
          knobLevel = lv; // 还在拧
          knobStableAt = now;
          fastUntil = now + 3000;
        } else if (knobLevel !== null) {
          if (now - knobStableAt >= 200) {
            showOsd(percentOf(knobLevel), 3000); // 拧完了：显示准数，停 3 秒
            knobLevel = null;
            fastUntil = 0;
          }
        }
      } else {
        knobLevel = null;
        fastUntil = 0;
      }
      setPeriod(now < fastUntil ? FAST_MS : IDLE_MS);
      status.set(s);
    } catch {
      status.set(null);
      speaker.close();
    } finally {
      inFlight = false;
    }
  };
  cleanup(() => clearInterval(timer));
  setPeriod(IDLE_MS);
  void refresh();

  // ---- 面板开↔关，贴着托盘图标弹出 ----
  let trayBounds: Bounds | null = null;
  const placePanel = () => {
    const w = panel();
    if (!w || !trayBounds) return;
    const all = displays();
    const b = trayBounds;
    const bx = b.origin.x, by = b.origin.y, bw = b.size.width, bh = b.size.height;
    const d = all.find((dd) => bx >= dd.visibleBounds.origin.x && bx < dd.visibleBounds.origin.x + dd.visibleBounds.size.width) ?? all[0];
    const vb = d?.visibleBounds;
    const vx = vb?.origin.x ?? 0, vy = vb?.origin.y ?? 0, vw = vb?.size.width ?? 1280, vh = vb?.size.height ?? 800;
    const gap = 8, margin = 8;
    // 首选图标上方；上方放不下就放图标下方。高度按落点的剩余空间缩短（内容自己滚动）。
    const roomAbove = by - gap - (vy + margin);
    const above = roomAbove >= Math.min(320, PANEL.height);
    const top = above ? by - gap : by + bh + gap;
    const room = above ? roomAbove : vy + vh - margin - top;
    const height = Math.max(240, Math.min(PANEL.height, room));
    const y = above ? by - gap - height : top;
    // 右缘对齐图标右缘；超出工作区左右就收进来。
    const x = Math.max(vx + margin, Math.min(Math.round(bx + bw - PANEL.width), vx + vw - PANEL.width - margin));
    w.setBounds({ origin: { x, y }, size: { width: PANEL.width, height } });
  };  const openPanel = () => {
    shown.set(true);
    setTimeout(placePanel, 0);
  };
  // 单击与双击分开：Windows 的通知区域只报「选中」，不分几击，所以这里用单击延迟
  // 区分（系统的双击间隔，通常 500ms）。单击 = 开↔关面板；双击 = 打开面板（不收起），
  // 和系统音量图标的习惯一致。
  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  let clicks = 0;
  let lastClickAt = 0;
  const DOUBLE = 400;
  const trayClick = () => {
    const now = Date.now();
    clicks = now - lastClickAt < DOUBLE ? clicks + 1 : 1;
    lastClickAt = now;
    clearTimeout(clickTimer);
    if (clicks >= 2) {
      clicks = 0;
      lastClickAt = 0;
      openPanel();
      return;
    }
    clickTimer = setTimeout(() => {
      clicks = 0;
      togglePanel();
    }, DOUBLE);
  };
  const closePanel = () => shown.set(false);
  const togglePanel = () => (shown() ? closePanel() : openPanel());

  // ---- 开机自启 ----
  const autostart = signal(false);
  void Application.launchAtLogin().then((on) => {
    autostart.set(on);
    // 旧安装的登录项没有 --autostart 标记：开着自启就顺手补上。
    if (on) { try { Autostart.markLoginItem(); } catch { /* 忽略 */ } }
  }).catch(() => {});
  const setAutostart = (on: boolean) => {
    autostart.set(on);
    void Application.setLaunchAtLogin(on)
      // nsh 写的登录项命令只有 exe 路径；补上 --autostart 标记，登录拉起时才知道是自启。
      .then(() => { if (on) { try { Autostart.markLoginItem(); } catch (e) { console.warn("自启标记失败", e); } } })
      .catch((e) => console.warn("开机自启设置失败", e));
  };
  // 静默自启（默认开）：登录项拉起时不展开面板，只留托盘图标。关掉则自启时像手动
  // 打开一样把面板弹出来。只影响「登录自启」这一次启动；手动启动始终只留托盘。
  const silentAutostart = signal(true);
  const setSilentAutostart = (on: boolean) => {
    silentAutostart.set(on);
    void Storage.setItem("silentAutostart", on ? "on" : "off");
  };
  void Storage.getItem("silentAutostart").then((v) => {
    const silent = v !== "off";
    silentAutostart.set(silent);
    if (!silent && Autostart.launchedByLogin()) shown.set(true);
  });

  // ---- 托盘滚轮（app 侧 Rust 扩展实现；上游裁决核心不收托盘滚轮事件）----
  // 默认关闭；开启时 speaker.enable_wheel 在 Rust 里装钩子并回调本组件的
  // 处理器（返回的 stop 调用后任务退出、钩子摘除）。
  const wheelOn = signal(false);
  // enableWheel 的任务在 Rust 里常驻（disable_wheel 退出）；JS 侧只记开关。
  const startWheel = () => { void speaker.enableWheel((delta: number) => void stepVolume(delta > 0 ? 1 : -1)); };
  const stopWheel = () => { speaker.disableWheel(); };
  const setWheel = (on: boolean) => {
    wheelOn.set(on);
    void Storage.setItem("trayWheel", on ? "on" : "off");
    if (on) { startWheel(); } else { stopWheel(); }
  };
  void Storage.getItem("trayWheel").then((v) => {
    const on = v === "on";
    wheelOn.set(on);
    if (on) startWheel();
  });

  // ---- 滚轮 OSD：一个悬浮小窗，显示 1.2 秒；位置在设置里选 ----
  const osd = signal<WindowRef | null>(null);
  const osdLevel = signal(-1);
  let osdTimer: ReturnType<typeof setTimeout> | undefined;
  const placeOsd = () => {
    const w = osd();
    if (!w) return;
    const all = displays();
    // 托盘图标所在的屏幕；不知道图标在哪就用主屏。
    const b = trayBounds;
    const d = (b && all.find((dd) => b.origin.x >= dd.bounds.origin.x && b.origin.x < dd.bounds.origin.x + dd.bounds.size.width
      && b.origin.y >= dd.bounds.origin.y && b.origin.y < dd.bounds.origin.y + dd.bounds.size.height)) || all[0];
    const vb = d?.visibleBounds;
    const vx = vb?.origin.x ?? 0, vy = vb?.origin.y ?? 0, vw = vb?.size.width ?? 1280, vh = vb?.size.height ?? 800;
    const W = 220, H = 64, gap = 24;
    // 默认屏幕中下，和 Windows 原生音量条一个位置。
    let x = Math.round(vx + vw / 2 - W / 2);
    let y = Math.round(vy + vh - H - gap);
    if (osdPos() === "center") y = Math.round(vy + vh / 2 - H / 2);
    x = Math.max(vx + 8, Math.min(x, vx + vw - W - 8));
    y = Math.max(vy + 8, Math.min(y, vy + vh - H - 8));
    w.setBounds({ origin: { x, y } });
  };
  // refresh() 可能比这里先跑（启动时同步调用），所以用函数声明让它提升；
  // 真正弹的时候 osdLevel 等早已初始化（第一次轮询回来至少要几十毫秒）。
  /** 弹音量提示。滚轮 1.2 秒（快节奏）；旋钮拧完那一下停 3 秒，够看清数字。 */
  function showOsd(percent: number, ms = 1200) {
    // 面板开着时它自己就显示音量，不再弹 OSD。
    if (shown()) return;
    osdLevel.set(percent);
    setTimeout(placeOsd, 0);
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => osdLevel.set(-1), ms);
  }
  cleanup(() => clearTimeout(osdTimer));  cleanup(() => clearTimeout(clickTimer));

  const stepVolume = async (delta: number) => {
    const cur = status();
    if (!cur) return;
    // 16 级是确切的：本地先算出新等级，OSD 直接显示它，不等设备回执。
    // 百分比只认一个公式（Rust 侧的 SpeakerStatus::volume_percent：等级 × 6，满级 100），
    // 面板、OSD、托盘提示都读同一个字段，所以永远一致。
    const next = Math.max(0, Math.min(16, cur.volumeLevel + delta));
    if (next === cur.volumeLevel) return;
  const percent = percentOf(next);
  status.set({ ...cur, volumeLevel: next, volumePercent: percent });
  pendingVolume = { level: next, at: Date.now() };
  showOsd(percent);
    try {
      await speaker.setVolume(next);
      void refresh();
    } catch {
      // 发送失败：把本地预演撤回，按设备当前的位置重画。
      void refresh();
    }
  };

  // ---- 托盘 ----
  effect(() => {
    const s = status();
    const sc = scheme();
    Tray.set({
      icon: trayIcon(s, sc),
      tooltip: s ? `Redmi 音箱 ${s.volumePercent}%` : "Redmi 音箱 · 未连接",
      onClick: (e) => {
        trayBounds = e.bounds;
        trayClick();
      },
      menu: [
        { label: shown() ? "收起面板" : "打开面板", onSelect: togglePanel },
        {
          label: "托盘滚轮调节音量",
          checked: wheelOn(),
          onSelect: () => setWheel(!wheelOn()),
        },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  });
  cleanup(() => { stopWheel(); Tray.set(null); });

  return (
    <>
      <Window
        id="main"
        title="Redmi 电脑音箱"
        closeOnPress={false}
        ref={panel}
        open={shown()}
        defaultSize={{ width: PANEL.width, height: PANEL.height }}
        defaultPosition={{ x: 1600, y: 200 }}
        resizable={false}
        maximizable={false}
        onClosePress={closePanel}
        onOpenChange={(e) => { if (!e.open) shown.set(false); }}
      >
        <PanelBody status={status} schemeChoice={schemeChoice} onSchemeChoice={setSchemeChoice} autostart={autostart} onAutostart={setAutostart} silentAutostart={silentAutostart} onSilentAutostart={setSilentAutostart} osdPos={osdPos} onOsdPos={setOsdPos} knobOsd={knobOsd} onKnobOsd={setKnobOsd} onVolumeSent={markPendingVolume} refresh={refresh} />
      </Window>
      <Osd level={osdLevel} scheme={scheme} osdRef={osd} />
    </>
  );
}

/** 面板内容（在 <Window> 里渲染）。 */
function PanelBody(props: {
  status: Signal<SpeakerStatus | null>;
  schemeChoice: Signal<SchemeChoice>;
  onSchemeChoice: (c: SchemeChoice) => void;
  autostart: Signal<boolean>;
  onAutostart: (on: boolean) => void;
  silentAutostart: Signal<boolean>;
  onSilentAutostart: (on: boolean) => void;
  osdPos: Signal<OsdPos>;
  onOsdPos: (p: OsdPos) => void;
  knobOsd: Signal<boolean>;
  onKnobOsd: (on: boolean) => void;
  /** 面板滑块发起的音量等级：让轮询把它当本地操作，不当旋钮改动。 */
  onVolumeSent: (level: number) => void;
  refresh: () => void;
}) {
  const scheme = () => colorScheme();
  const t = () => theme(scheme());
  const ch = ["", "USB", "蓝牙", "AUX"] as const;
  return (
    <View style={{ backgroundColor: t().page }} class="flex-1 flex-col">
      <View class="flex-row items-center px-4 pt-3 pb-1">
        <Text style={{ color: t().muted }} class="text-[12px] font-medium">Redmi 电脑音箱</Text>
        <View class="flex-1" />
        <Text style={{ color: t().faint }} class="font-mono text-[11px] tabular-nums">
          {props.status()
            ? `${props.status()!.volumePercent}% · ${ch[Math.max(0, Math.min(3, props.status()!.channel))] ?? "—"}`
            : "连接中…"}
        </Text>
      </View>
      <Scroll class="flex-1">
        <Panel
          speaker={speaker}
          status={props.status}
          onChange={() => void props.refresh()}
          scheme={scheme}
          schemeChoice={props.schemeChoice}
          onSchemeChoice={props.onSchemeChoice}
          autostart={props.autostart}
          onAutostart={props.onAutostart}
          silentAutostart={props.silentAutostart}
          onSilentAutostart={props.onSilentAutostart}
          osdPos={props.osdPos}
          onOsdPos={props.onOsdPos}
          knobOsd={props.knobOsd}
          onKnobOsd={props.onKnobOsd}
          onVolumeSent={props.onVolumeSent}
        />
      </Scroll>
    </View>
  );
}

/** 音量提示（滚轮、旋钮共用）：屏幕中下的小浮窗，滚轮 1.2 秒、旋钮 3 秒后消失。 */
function Osd(props: { level: Signal<number>; scheme: () => Scheme; osdRef: Signal<WindowRef | null> }) {
  const open = () => props.level() >= 0;
  const t = () => theme(props.scheme());
  return (
    <Window
      id="osd"
      kind="popup"
      ref={props.osdRef}
      open={open()}
      frame="none"
      defaultSize={{ width: 220, height: 64 }}
      defaultPosition={{ x: 1500, y: 900 }}
      resizable={false}
      activate={false}
      focusable={false}
      taskbar={false}
      workspaces="all"
    >
      <View
        style={{ backgroundColor: t().page, borderColor: t().line, borderRadius: 12, boxShadow: "0 8px 24px rgba(0,0,0,0.28)" }}
        class="flex-1 flex-row items-center gap-3 border px-4"
      >
        <TrayGlyph scheme={props.scheme} level={props.level} />
        <View class="flex-1">
          <View style={{ backgroundColor: t().track }} class="h-1 w-full rounded-full">
            <View style={[{ backgroundColor: t().primary }, { width: `${Math.max(0, props.level())}%` }]} class="h-1 rounded-full" />
          </View>
        </View>
        <Text style={{ color: t().base }} class="w-10 text-right font-mono text-[16px] tabular-nums">{props.level()}</Text>
      </View>
    </Window>
  );
}

function TrayGlyph(props: { scheme: () => Scheme; level: Signal<number> }) {
  const src = () => trayIcon({ volumePercent: props.level() } as SpeakerStatus, props.scheme());
  return <ImageSrc src={src()} />;
}

function ImageSrc(props: { src: { url: string; size: { width: number; height: number } } }) {
  return <Image src={props.src} style={{ width: 22, height: 22 }} />;
}

mount(() => <App />);