// 控件外观与设计 token（nsh/base 的组件不带样式，都要 app 自己画）。
//
// 遵循 @antfu/design 的 token 体系（antfu/design 的 token 体系）：
// - 语义 token：bg-base / bg-sunken / bg-raised / color-base / color-muted / color-faint / border-base；
// - 每个颜色都有浅、深两个值，由 `theme()` 按当前外观取，`dark:` 类同理；
// - 强调色 primary 只给「选中」和进度，不铺大色块；
// - 按钮是细边框灰字（btn-action），选中的分段 = 强调色文字 + 强调色边框 + bg-active；
// - 技术值用等宽字体（在 ui.tsx 里）。
import type { ViewStyle } from "nsh";

export type Scheme = "light" | "dark";

export interface Theme {
  /** 页面底色（bg-base）。 */
  page: string;
  /** 再深/浅一层的底（bg-secondary）：分区标题栏。 */
  secondary: string;
  /** 浮起的一层（bg-raised）：卡片。 */
  raised: string;
  /** 凹槽（bg-sunken）：分段轨道、开关关闭态。 */
  sunken: string;
  /** hover 时的底。 */
  hover: string;
  /** 中性的线（border-base）。 */
  line: string;
  /** 控件的边框。 */
  border: string;
  /** 文字：主要内容（color-base）。 */
  base: string;
  /** 文字：次要（color-muted）。 */
  muted: string;
  /** 文字：更淡（color-faint）。 */
  faint: string;
  /** 强调色（primary），深色外观下亮一档。 */
  primary: string;
  /** 强调色的文字（color-active）。 */
  primaryText: string;
  /** 选中项的底（bg-active）。 */
  activeBg: string;
  /** 选中项的边框（border-active）。 */
  activeBorder: string;
  /** 错误/警告（error）。 */
  danger: string;
  dangerBg: string;
  /** 滑块轨道。 */
  track: string;
  /** 开关关闭态的轨道。 */
  switchOff: string;
  /** 把手。 */
  knob: string;
}

export const light: Theme = {
  page: "#ffffff",
  secondary: "#f6f6f6",
  raised: "rgba(255,255,255,0.65)",
  sunken: "rgba(0,0,0,0.10)",
  hover: "rgba(0,0,0,0.06)",
  line: "rgba(153,153,153,0.22)",
  border: "rgba(153,153,153,0.35)",
  base: "#262626",
  muted: "#525252",
  faint: "#8d8d8d",
  primary: "#16a34a",
  primaryText: "#15803d",
  activeBg: "rgba(22,163,74,0.10)",
  activeBorder: "rgba(22,163,74,0.45)",
  danger: "#dc2626",
  dangerBg: "rgba(220,38,38,0.08)",
  track: "rgba(0,0,0,0.18)",
  knob: "#ffffff",
  /** 开关关闭态的轨道（比 sunken 更实一点，浅色下才看得见）。 */
  switchOff: "rgba(0,0,0,0.22)",
};

export const dark: Theme = {
  page: "#111111",
  secondary: "#101010",
  raised: "rgba(0,0,0,0.60)",
  sunken: "rgba(255,255,255,0.07)",
  hover: "rgba(153,153,153,0.12)",
  line: "rgba(153,153,153,0.16)",
  border: "rgba(153,153,153,0.30)",
  base: "#e5e5e5",
  muted: "#a3a3a3",
  faint: "#6b6b6b",
  primary: "#52e8a0",
  primaryText: "#52e8a0",
  activeBg: "rgba(82,232,160,0.12)",
  activeBorder: "rgba(82,232,160,0.45)",
  danger: "#f87171",
  dangerBg: "rgba(248,113,113,0.10)",
  track: "rgba(153,153,153,0.20)",
  knob: "#e5e5e5",
  switchOff: "rgba(255,255,255,0.16)",
};

export const themes: Record<Scheme, Theme> = { light, dark };

/** 当前外观的 token（在 effect / JSX 里读才跟随主题）。 */
export function theme(scheme: Scheme): Theme {
  return themes[scheme];
}

/** 横向滑块：3pt 轨道、12pt 圆钮。`t` 要在样式里读才跟随主题。 */
export function sliderLook(scheme: () => Scheme) {
  const t = () => theme(scheme());
  return {
    trackClass: "h-5 justify-center px-1 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed",
    indicatorClass: "h-[3px] rounded-full",
    get indicatorStyle(): ViewStyle {
      return { backgroundColor: t().track };
    },
    rangeClass: "rounded-full",
    get rangeStyle(): ViewStyle {
      return { backgroundColor: t().primary };
    },
    thumbClass: "rounded-full transition duration-100 hover:brightness-110 active:brightness-90 focus-visible:outline-2 focus-visible:outline-[rgba(82,232,160,0.5)]",
    get thumbStyle(): ViewStyle {
      const tk = t();
      return { width: 12, height: 12, backgroundColor: tk.knob, borderWidth: 1, borderColor: tk.primary };
    },
  };
}

/** 竖向滑块（EQ）：3pt 轨道、横向 12×5 的钮。 */
export function sliderLookVertical(scheme: () => Scheme) {
  const t = () => theme(scheme());
  return {
    trackClass: "w-5 h-full items-center py-1 cursor-pointer",
    indicatorClass: "w-[3px] h-full rounded-full",
    get indicatorStyle(): ViewStyle {
      return { backgroundColor: t().track };
    },
    rangeClass: "rounded-full",
    get rangeStyle(): ViewStyle {
      return { backgroundColor: t().primary };
    },
    thumbClass: "rounded-full transition duration-100 hover:brightness-110 active:brightness-90",
    get thumbStyle(): ViewStyle {
      const tk = t();
      return { width: 12, height: 5, backgroundColor: tk.knob, borderWidth: 1, borderColor: tk.primary };
    },
  };
}

/** 开关：30×16 轨道 + 12pt 钮。`on`、`scheme` 在样式里读才跟随。 */
export function switchLook(scheme: () => Scheme, on: () => boolean) {
  const t = () => theme(scheme());
  return {
    trackClass: "cursor-pointer transition duration-150 motion-reduce:transition-none",
    get trackStyle(): ViewStyle {
      return {
        width: 30,
        height: 16,
        borderRadius: 8,
        padding: 2,
        backgroundColor: on() ? t().primary : t().switchOff,
      };
    },
    get thumbStyle(): ViewStyle {
      return {
        position: "absolute",
        left: 2,
        top: 2,
        width: 12,
        height: 12,
        borderRadius: 6,
        backgroundColor: t().knob,
        transform: [{ translateX: on() ? 14 : 0 }],
      };
    },
  };
}