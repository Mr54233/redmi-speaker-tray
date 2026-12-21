// 控制面板：通道/音量、音效（模式 + 10 段 EQ）、灯效、电源。
// nsh 响应式约定：组件收 props 对象，JSX 里直接读 props.status()（不能经辅助函数）。
import { cleanup, signal, Text, View, type Signal } from "nsh";
import { Slider } from "nsh/base";
import type { Speaker, SpeakerStatus } from "redmispeakertray-native";
import { Row, Section, Segmented, SelectRow, SliderRow, SmallButton, Toggle } from "./ui";
import { sliderLook, sliderLookVertical, theme, type Scheme } from "./look";

const CMD = {
  lightEffect: 0x30, lightBrightness: 0x31, lightToneFlag: 0x32, rgbFlag: 0x34,
  equalizerIndex: 0x40, soundToneFlag: 0x41, volume: 0x74,
  sleepFlag: 0x80, sleepValue: 0x81, standbyFlag: 0x83, standbyValue: 0x84,
  channel: 0x85, channelPromptFlag: 0x86, channelPrompt: 0x87,
  syldColor: 0x89, colorFlowRate: 0x8a, breathingSpeed: 0x8b,
  powerNoticeFlag: 0x8e,
} as const;

const EQ_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "均衡"], [1, "低音"], [2, "人声"], [3, "游戏"], [4, "电影"]];
/**
 * EQ 预设（−6..+6，10 段：60 125 250 500 1k 2k 4k 8k 16k 20k）。与音效模式无关：
 * 点一个就把这 10 个值写进当前模式的 EQ 槽，等于一次把滑块拖到位；之后仍可手动微调。
 * 固件每个音效模式各存一套 EQ（出厂全 0），切模式不会丢。
 * 依据：这台音箱实测中低频偏多、3k–8k 有凹陷（耳机大家坛频响帖），各预设都先补
 * 这个坑、再按用途取舍。
 */
const EQ_PRESETS: ReadonlyArray<readonly [string, number[]]> = [
  ["清晰", [0, -1, -2, -1, 0, 1, 3, 3, 2, 0]], // 修箱子声、补清晰度，接近平直
  ["重低音", [4, 3, 1, 0, 0, 0, 1, 2, 1, 0]], // 下盘加厚，250Hz 不堆（防浑），高频留一点保持清晰
  ["人声突出", [-1, -1, -2, -1, 1, 3, 3, 2, 0, 0]], // 砍箱子声，2k–4k 把人声推到前面，8k 收着防齿音
  ["脚步声", [2, 1, 0, 0, 0, 2, 4, 4, 2, 0]], // 脚步/枪声在 2k–8k，拉高定位感；低频给点冲击
  ["影院", [3, 2, 0, 0, 0, 1, 2, 3, 2, 0]], // 低频氛围 + 对白清晰(2–4k) + 高频宽敞感
  ["平直", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], // 全零（出厂状态）
];
const sameBands = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const LIGHT_NAMES: ReadonlyArray<readonly [number, string]> = [[1, "律动"], [2, "霓虹"], [3, "极光"], [4, "炉火"], [5, "呼吸"]];
const COLOR_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "红"], [1, "蓝"], [2, "紫"]];
const SPEED_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "标准"], [1, "快"]];
const CHANNEL_NAMES: ReadonlyArray<readonly [number, string]> = [[1, "USB"], [2, "蓝牙"], [3, "AUX"]];
const PROMPT_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "关"], [1, "低"], [2, "高"]];
const BAND_NAMES = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

export function Panel(props: {
  speaker: Speaker;
  status: Signal<SpeakerStatus | null>;
  onChange: () => void;
  /** 当前外观（Accessor：在 JSX 里读才跟随主题）。 */
  scheme: () => Scheme;
  schemeChoice: Signal<"system" | "light" | "dark">;
  onSchemeChoice: (c: "system" | "light" | "dark") => void;
  autostart: Signal<boolean>;
  onAutostart: (on: boolean) => void;
  /** 静默自启：自启时不展开面板（只留托盘图标）。 */
  silentAutostart: Signal<boolean>;
  onSilentAutostart: (on: boolean) => void;
  /** 滚轮音量提示的位置。 */
  osdPos: Signal<"bottom" | "center">;
  onOsdPos: (p: "bottom" | "center") => void;
  /** 外部音量改动（音箱旋钮）弹提示的开关。 */
  knobOsd: Signal<boolean>;
  onKnobOsd: (on: boolean) => void;
  /** 面板发起的音量：App 记为本地操作，轮询回读时不再当旋钮改动弹 OSD。 */
  onVolumeSent: (level: number) => void;
}) {
  const sc = () => props.scheme();
  const hint = signal("");
  const eqDraft = signal<number[] | null>(null);
  const confirmZero = signal(false); // 归零要点两下：一把抹平当前模式的曲线太容易误触。
  let eqTimer: ReturnType<typeof setTimeout> | undefined;
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { clearTimeout(hintTimer); clearTimeout(eqTimer); });

  const show = (msg: string) => {
    hint.set(msg);
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.set(""), 3500);
  };

  const send = async (cmd: number, value: number, what: string) => {
    try {
      const r = await props.speaker.set(cmd, value);
      if (r === "rejected") show(`设备拒绝了「${what}」`);
      else if (r !== "ack") show(`「${what}」失败: ${r}`);
      props.onChange();
    } catch (e) { show(String(e)); }
  };

  /** 把 10 段真正写给设备；失败时撤回本地预演，面板按设备实际值重画。 */
  const writeEq = async (bands: number[]) => {
    try {
      const r = await props.speaker.setEqualizer(bands);
      if (r !== "ack") show(`EQ 写入失败: ${r}`);
    } catch (e) { show(String(e)); }
    eqDraft.set(null);
    props.onChange();
  };
  /** 拖滑块：连续改动防抖 400ms，停下再写。 */
  const sendEq = (bands: number[]) => {
    eqDraft.set(bands);
    clearTimeout(eqTimer);
    eqTimer = setTimeout(() => void writeEq(bands), 400);
  };
  /** 点预设 / 归零：离散动作，立刻写，不防抖（防抖的定时器会被快速连点或重渲染清掉）。 */
  const sendEqNow = (bands: number[]) => {
    clearTimeout(eqTimer);
    eqDraft.set(bands);
    void writeEq(bands);
  };

  const bands = () => eqDraft() ?? props.status()?.equalizerBands ?? [];
  const changeBand = (i: number, v: number) => {
    const a = [...bands()];
    while (a.length < 10) a.push(0);
    a[i] = v;
    void sendEq(a);
  };
  const flag = (v: number | null | undefined) => v === 1;

  const t = () => theme(sc());

  return (
    <View style={{ backgroundColor: t().page }} class="flex-1 flex-col px-4">
      {/* 音量是这块面板的主角：大号等宽数字 + 滑块，通道在右侧切换。 */}
      <View class="pt-1 pb-3">
        <View class="flex-row items-end justify-between pb-2">
          <View class="flex-row items-baseline gap-1.5">
            <Text style={{ color: t().base }} class="font-mono text-[34px] leading-none tabular-nums">{props.status()?.volumePercent ?? "--"}</Text>
            <Text style={{ color: t().faint }} class="text-[15px]">%</Text>
          </View>
          <Segmented scheme={sc} value={props.status()?.channel} options={CHANNEL_NAMES} onChange={(v) => void send(CMD.channel, v, "通道")} />
        </View>
        <Slider
          {...sliderLook(sc)}
          value={props.status()?.volumePercent ?? 0}
          min={0}
          max={100}
          step={6}
          accessibilityLabel="音量"
          onChange={({ value }) => {
            const v = value as number;
            const lv = v >= 100 ? 16 : Math.round(v / 6);
            props.onVolumeSent(lv);
            void send(CMD.volume, lv, "音量");
          }}
          class="w-full"
        />
        <View class="flex-row justify-between pt-0.5">
          <Text style={{ color: t().faint }} class="font-mono text-[10px] tabular-nums">0</Text>
          <Text style={{ color: t().faint }} class="font-mono text-[10px] tabular-nums">100</Text>
        </View>
      </View>

      <Section scheme={sc} title="音效">
        <Segmented scheme={sc} value={props.status()?.equalizerIndex} options={EQ_NAMES} onChange={(v) => void send(CMD.equalizerIndex, v, "音效模式")} />
        {/* 预设与模式无关：点一个就把 10 段写进当前模式，相当于一次把滑块拖到位。 */}
        <View class="pt-2">
          <Text style={{ color: t().base }} class="text-[12px]">套用 EQ 预设</Text>
          <View class="flex-row flex-wrap gap-1.5 pt-1.5">
            {EQ_PRESETS.map(([name, curve]) => (
              <SmallButton scheme={sc} label={sameBands(bands(), curve as number[]) ? name + " ✓" : name} onPress={() => { confirmZero.set(false); void sendEqNow([...curve]); }} />
            ))}
          </View>
        </View>
        <View class="flex-row items-center justify-between pt-1">
          <Text style={{ color: t().faint }} class="text-[11px]">当前模式（{EQ_NAMES.find(([id]) => id === props.status()?.equalizerIndex)?.[1] ?? "—"}）的 10 段 EQ · <Text style={{ color: t().faint }} class="font-mono text-[10px] tabular-nums">±6 dB</Text></Text>
          {confirmZero() ? (
            <View class="flex-row gap-1.5">
              <SmallButton scheme={sc} label="确认归零" onPress={() => { confirmZero.set(false); void sendEqNow([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); }} />
              <SmallButton scheme={sc} label="取消" onPress={() => confirmZero.set(false)} />
            </View>
          ) : (
            <SmallButton scheme={sc} label="归零" onPress={() => confirmZero.set(true)} />
          )}
        </View>
        <View class="h-[100px] flex-row justify-between">
          <EqBand scheme={sc} i={0} value={bands()[0] ?? 0} onChange={(v) => changeBand(0, v)} />
          <EqBand scheme={sc} i={1} value={bands()[1] ?? 0} onChange={(v) => changeBand(1, v)} />
          <EqBand scheme={sc} i={2} value={bands()[2] ?? 0} onChange={(v) => changeBand(2, v)} />
          <EqBand scheme={sc} i={3} value={bands()[3] ?? 0} onChange={(v) => changeBand(3, v)} />
          <EqBand scheme={sc} i={4} value={bands()[4] ?? 0} onChange={(v) => changeBand(4, v)} />
          <EqBand scheme={sc} i={5} value={bands()[5] ?? 0} onChange={(v) => changeBand(5, v)} />
          <EqBand scheme={sc} i={6} value={bands()[6] ?? 0} onChange={(v) => changeBand(6, v)} />
          <EqBand scheme={sc} i={7} value={bands()[7] ?? 0} onChange={(v) => changeBand(7, v)} />
          <EqBand scheme={sc} i={8} value={bands()[8] ?? 0} onChange={(v) => changeBand(8, v)} />
          <EqBand scheme={sc} i={9} value={bands()[9] ?? 0} onChange={(v) => changeBand(9, v)} />
        </View>
        <Toggle scheme={sc} label="切换音效时播放提示音" checked={flag(props.status()?.soundToneFlag)} onChange={(on) => void send(CMD.soundToneFlag, on ? 1 : 0, "音效提示音")} />
        <Toggle scheme={sc} label="开关机提示音" checked={flag(props.status()?.powerNoticeFlag)} onChange={(on) => void send(CMD.powerNoticeFlag, on ? 1 : 0, "开关机提示音")} />
      </Section>

      <Section scheme={sc} title="灯效">
        <Toggle scheme={sc} label="RGB 灯效" checked={flag(props.status()?.rgbFlag)} onChange={(on) => void send(CMD.rgbFlag, on ? 1 : 0, "RGB")} />
        <Segmented scheme={sc} value={props.status()?.lightEffectIndex} options={LIGHT_NAMES} onChange={(v) => void send(CMD.lightEffect, v, "灯效")} />
        <SliderRow scheme={sc} label="亮度" value={props.status()?.lightBrightness ?? 1} min={1} max={10} step={1} display={`${props.status()?.lightBrightness ?? "--"}`} onChange={(v) => void send(CMD.lightBrightness, v, "亮度")} />
        <SelectRow scheme={sc} label="律动颜色">
          <Segmented scheme={sc} value={props.status()?.syldColor} options={COLOR_NAMES} onChange={(v) => void send(CMD.syldColor, v, "颜色")} />
        </SelectRow>
        <SelectRow scheme={sc} label="流动速度">
          <Segmented scheme={sc} value={props.status()?.colorFlowRate} options={SPEED_NAMES} onChange={(v) => void send(CMD.colorFlowRate, v, "流速")} />
        </SelectRow>
        <SelectRow scheme={sc} label="呼吸速度">
          <Segmented scheme={sc} value={props.status()?.breathingSpeed} options={SPEED_NAMES} onChange={(v) => void send(CMD.breathingSpeed, v, "呼吸")} />
        </SelectRow>
        <Toggle scheme={sc} label="切换灯效时播放提示音" checked={flag(props.status()?.lightToneFlag)} onChange={(on) => void send(CMD.lightToneFlag, on ? 1 : 0, "灯效提示音")} />
      </Section>

      <Section scheme={sc} title="电源">
        <Toggle scheme={sc} label="无信号自动休眠" checked={flag(props.status()?.sleepFlag)} onChange={(on) => void send(CMD.sleepFlag, on ? 1 : 0, "休眠")} />
        <SliderRow scheme={sc} label="休眠时长" value={props.status()?.sleepValue ?? 15} min={15} max={45} step={1} display={`${props.status()?.sleepValue ?? "--"}分`} onChange={(v) => void send(CMD.sleepValue, v, "休眠时长")} />
        <Toggle scheme={sc} label="待机" checked={flag(props.status()?.standbyFlag)} onChange={(on) => void send(CMD.standbyFlag, on ? 1 : 0, "待机")} />
        <SliderRow scheme={sc} label="待机时长" value={props.status()?.standbyValue ?? 15} min={15} max={45} step={1} display={`${props.status()?.standbyValue ?? "--"}分`} onChange={(v) => void send(CMD.standbyValue, v, "待机时长")} />
        <Toggle scheme={sc} label="切换通道时播放提示音" checked={flag(props.status()?.channelPromptFlag)} onChange={(on) => void send(CMD.channelPromptFlag, on ? 1 : 0, "通道提示音")} />
        <SelectRow scheme={sc} label="提示音量">
          <Segmented scheme={sc} value={props.status()?.channelPromptLevel} options={PROMPT_NAMES} onChange={(v) => void send(CMD.channelPrompt, v, "提示音量")} />
        </SelectRow>
      </Section>

      <Section scheme={sc} title="设置">
        <SelectRow scheme={sc} label="外观">
          <Segmented
            scheme={sc}
            value={SCHEME_IDS[props.schemeChoice()] ?? 0}
            options={SCHEME_NAMES}
            onChange={(v) => props.onSchemeChoice(SCHEME_IDS_REV[v] ?? "system")}
          />
        </SelectRow>
        <Toggle scheme={sc} label="开机自动启动" checked={props.autostart()} onChange={(on) => props.onAutostart(on)} />
        <Toggle scheme={sc} label="静默自启（不打开面板）" checked={props.silentAutostart()} onChange={(on) => props.onSilentAutostart(on)} />
        <Toggle scheme={sc} label="旋钮音量提示" checked={props.knobOsd()} onChange={(on) => props.onKnobOsd(on)} />
        <SelectRow scheme={sc} label="音量提示位置">
          <Segmented
            scheme={sc}
            value={OSD_IDS[props.osdPos()] ?? 0}
            options={OSD_NAMES}
            onChange={(v) => props.onOsdPos(OSD_REV[v] ?? "bottom")}
          />
        </SelectRow>
      </Section>

      <View class="h-3" />
      {hint() ? (
        <View style={{ borderColor: t().danger, backgroundColor: t().dangerBg }} class="mb-3 rounded-md border px-2 py-1.5">
          <Text style={{ color: t().danger }} class="text-[11px]">{hint()}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** 一段 EQ：竖向滑块 + 等宽的频率名。 */
function EqBand(props: { scheme: () => Scheme; i: number; value: number; onChange: (v: number) => void }) {
  const t = () => theme(props.scheme());
  return (
    <View class="flex-1 items-center">
      <View class="h-[80px] items-center justify-center">
        <Slider
          {...sliderLookVertical(props.scheme)}
          value={props.value}
          min={-6}
          max={6}
          step={1}
          axis="vertical"
          accessibilityLabel={BAND_NAMES[props.i] ?? ""}
          onChange={({ value }) => props.onChange(value as number)}
        />
      </View>
      <Text style={{ color: t().faint }} class="mt-1 font-mono text-[9.5px] tabular-nums">{BAND_NAMES[props.i]}</Text>
    </View>
  );
}

const SCHEME_IDS: Record<"system" | "light" | "dark", number> = { system: 0, light: 1, dark: 2 };
const SCHEME_IDS_REV: Record<number, "system" | "light" | "dark"> = { 0: "system", 1: "light", 2: "dark" };
const SCHEME_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "跟随系统"], [1, "浅色"], [2, "深色"]];
const OSD_IDS: Record<"bottom" | "center", number> = { bottom: 0, center: 1 };
const OSD_REV: Record<number, "bottom" | "center"> = { 0: "bottom", 1: "center" };
const OSD_NAMES: ReadonlyArray<readonly [number, string]> = [[0, "屏幕中下"], [1, "屏幕居中"]];