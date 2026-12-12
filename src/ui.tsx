// 面板的排版原语。nsh 的响应式约定：组件收 props 对象，在用到的地方读 props.x。
//
// 排版规则（取自 @antfu/design）：
// - 层级靠文字颜色：大部分 muted，数值 base，强调色只给「选中」；
// - 技术值（48%、1k、31Hz）一律等宽 + tabular；
// - 按钮是细边框灰字，hover 才亮；选中的分段 = 强调色文字 + 强调色边框；
// - 所有颜色来自 look.ts 的 token，浅深两套。
import { Text, View, type JSX } from "nsh";
import { Button, Slider, Switch } from "nsh/base";
import { sliderLook, switchLook, type Scheme, type Theme } from "./look";

/** 一个分组：小标题 + 内容，用细线与上一组分开。 */
export function Section(props: { scheme: () => Scheme; title: string; children?: JSX.Element }) {
  const t = () => props.scheme() === "dark" ? dark : light;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: t().line }} class="gap-2 py-3">
      <Text style={{ color: t().faint }} class="text-[11px] font-medium">{props.title}</Text>
      <View class="gap-1.5">{props.children}</View>
    </View>
  );
}

/** 一行：左标签（固定宽）+ 中间控件 + 右侧数值（等宽）。 */
export function Row(props: { scheme: () => Scheme; label: string; hint?: string; children?: JSX.Element }) {
  const t = () => theme(props.scheme());
  return (
    <View class="min-h-6 flex-row items-center gap-2.5">
      <Text style={{ color: t().muted, numberOfLines: 1 }} class="w-[72px] shrink-0 text-[12px]">{props.label}</Text>
      <View class="flex-1 flex-row items-center">{props.children}</View>
      {props.hint !== undefined ? (
        <Text style={{ color: t().base }} class="w-[44px] shrink-0 text-right font-mono text-[12px] tabular-nums">{props.hint}</Text>
      ) : null}
    </View>
  );
}

/** 分段选择：并排的细边框按钮，选中项用强调色。 */
export function Segmented<T extends number>(props: {
  scheme: () => Scheme;
  value: T | null | undefined;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const t = () => theme(props.scheme());
  return (
    <View class="flex-row flex-wrap gap-1">
      <Each of={props.options}>
        {(item: () => readonly [T, string]) => {
          const [v, label] = item();
          const on = () => props.value === v;
          const st = () => {
            const th = t();
            return on()
              ? { borderColor: th.activeBorder, backgroundColor: th.activeBg, opacity: 1 }
              : { borderColor: th.border, backgroundColor: "transparent", opacity: 0.8 };
          };
          return (
            <Button
              onPress={() => props.onChange(v)}
              disabled={props.disabled ?? false}
              class="items-center rounded border px-2 py-[3px] transition hover:opacity-100 active:opacity-100 disabled:pointer-events-none disabled:opacity-30"
              style={st()}
            >
              <Text style={{ color: on() ? t().primaryText : t().muted }} class={`text-[11.5px] ${on() ? "font-medium" : ""}`}>{label}</Text>
            </Button>
          );
        }}
      </Each>
    </View>
  );
}

/** 开关行：左标签，右侧开关。 */
export function Toggle(props: { scheme: () => Scheme; label: string; checked: boolean; onChange: (on: boolean) => void }) {
  const t = () => theme(props.scheme());
  return (
    <View class="min-h-6 flex-row items-center justify-between">
      <Text style={{ color: t().base }} class="text-[12px]">{props.label}</Text>
      <Switch {...switchLook(props.scheme, () => props.checked)} checked={props.checked} onChange={({ checked }) => props.onChange(checked)} />
    </View>
  );
}

/** 滑块行。 */
export function SliderRow(props: {
  scheme: () => Scheme;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <Row scheme={props.scheme} label={props.label} hint={props.display}>
      <Slider
        {...sliderLook(props.scheme)}
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        accessibilityLabel={props.label}
        onChange={({ value }) => props.onChange(value as number)}
        class="flex-1"
      />
    </Row>
  );
}

/** 小按钮（归零之类）。 */
export function SmallButton(props: { scheme: () => Scheme; label: string; onPress: () => void }) {
  const t = () => theme(props.scheme());
  return (
    <Button
      onPress={props.onPress}
      class="rounded border px-2 py-[3px] opacity-75 transition hover:opacity-100 active:opacity-100"
      style={{ borderColor: t().border, backgroundColor: "transparent" }}
    >
      <Text style={{ color: t().muted }} class="text-[11px]">{props.label}</Text>
    </Button>
  );
}

/** 下拉选择的等价物：一行标签 + 右侧分段（nsh 没有原生 select，用分段更直接）。 */
export function SelectRow(props: { scheme: () => Scheme; label: string; children?: JSX.Element }) {
  const t = () => theme(props.scheme());
  // 和 Row 同一个标签列：所有行的文字从同一位置起笔，控件一律靠右。
  return (
    <View class="min-h-6 flex-row items-center gap-2.5">
      <Text style={{ color: t().base, numberOfLines: 1 }} class="w-[72px] shrink-0 text-[12px]">{props.label}</Text>
      <View class="flex-1 flex-row items-center justify-end">{props.children}</View>
    </View>
  );
}

import { dark, light, theme } from "./look";