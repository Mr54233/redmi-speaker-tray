# Redmi 电脑音箱托盘控制

用 [Native Shell (nsh)](https://github.com/longbridge/nsh) 写的 **Redmi 电脑音箱** 托盘工具。
直接走音箱的 USB 厂商 HID 协议，**不需要 Xiaomi C-HUB**，一个 25 MB 的 exe，无运行时依赖。

| 深色 | 浅色 |
|---|---|
| ![深色](docs/panel-dark.png) | ![浅色](docs/panel-light.png) |

## 功能

**托盘**
- 图标随音量分档（静音 / 低 / 中 / 高，Windows 原生喇叭样式），深浅两套随系统主题切换
- tooltip 实时显示音量（`Redmi 音箱 48%`）
- **单击** 开↔关面板，**双击** 打开面板
- 右键菜单：打开/收起面板、托盘滚轮调节音量（默认关）、退出
- **滚轮调音量**（可选）：悬停图标滚动即 ±1 级，屏幕中下弹出音量提示（位置可改）
- **旋钮音量提示**：拧音箱上的旋钮（或 C-HUB、别的电脑改音量），停手约半秒内弹出音量提示显示当前音量，停 3 秒；本工具自己发起的改动不重复弹。设置里可关
- 面板贴着托盘图标弹出，矮屏幕自动缩短，内容可滚动

**控制面板**（覆盖 C-HUB 全部可控项）

| 分组 | 功能 |
|---|---|
| 通道与音量 | USB / 蓝牙 / AUX 切换；音量 16 级 |
| 音效 | 5 种音效模式；**6 个 EQ 预设一键套用**（清晰/重低音/人声突出/脚步声/影院/平直，写进当前模式，与其他模式互不影响，面板显示 ✓ 标记当前曲线）；10 段 EQ（±6 dB）可手动微调；音效提示音；开关机提示音 |
| 灯效 | RGB 开关；5 种灯效；亮度；律动颜色；流动速度；呼吸速度；灯效提示音 |
| 电源 | 自动休眠开关 + 时长；待机开关 + 时长；通道提示音开关 + 音量 |
| 设置 | 外观（跟随系统 / 浅色 / 深色）；开机自启；静默自启（默认开，自启时不弹面板只留托盘）；旋钮音量提示开关；音量提示位置 |

平时每 1.5 秒轮询设备；发现音量在变（拧旋钮中）就切到 150ms 快轮询，稳定后弹提示再切回。外部改动（C-HUB、机身旋钮）自动同步。所有设置持久化。

> 音箱的旋钮是纯本地的：它改音箱内部音量，但不向 USB 上报事件，只能靠轮询发现。所以旋钮提示是"停手约半秒后弹"，做不到鼠标滚轮那种即时的每格反馈。

## 运行要求

- Windows 10 1809+ / Windows 11（x64）
- **无运行时依赖**：不需要 .NET、不需要 nsh、不需要 Rust
- 音箱通过 **USB 数据线** 连接并开机（蓝牙 / AUX 模式下此协议不可用）
- 仅在 **PID 0x5086** 这一代固件上验证过

## 安装

到 [Releases](../../releases) 下载 `RedmiSpeakerTray.zip`，解压后运行 `RedmiSpeakerTray.exe`。
开机自启在面板底部的「设置」里打开。默认**静默自启**：登录启动只在托盘留图标，不弹面板；把「静默自启（不打开面板）」关掉，自启时会像手动打开一样展开面板。

## 从源码构建

需要 [nsh CLI](https://github.com/longbridge/nsh) 和 Rust 1.97+。

```powershell
nsh check                              # 类型检查
nsh test                               # headless 端到端测试（会真实操作音箱）
nsh test --target windows Shot.test.tsx  # 真实平台截图
nsh package --target windows -o out --icon assets/app-icon.png
```

> 托盘滚轮由本项目的 Rust 扩展自己实现，不依赖 nsh 的任何非公开能力，普通 nsh 发行版即可构建。
> 通知区域只转发点击、从不转发滚轮，所以扩展在自己的消息泵线程上装低级鼠标钩子：
> 钩子回调只读缓存的图标矩形并投递原始增量，事件在引擎线程换算并回调 JS。
> （曾向上游提议把该能力放进核心，维护者裁定不收，改为 app 侧实现：
> [longbridge/nsh#5893](https://github.com/longbridge/nsh/pull/5893)。）

## 项目结构

```
App.tsx                  入口：托盘、主题、面板定位、滚轮 OSD
App.test.tsx             headless 端到端测试（驱动真实设备并回读）
Shot.test.tsx            真实平台截图测试
src/Panel.tsx            控制面板
src/ui.tsx               排版原语：Section / Row / Segmented / Toggle / SliderRow
src/look.ts              设计 token（浅深两套）与滑块、开关外观
assets/                  托盘图标（按音量 × 主题）、应用图标
ext/redmispeakertray-native/   Rust 扩展：HID 协议层 + 托盘滚轮
  src/speaker.rs           收发、TLV 解析、#[class] Speaker
  src/tray_wheel.rs        托盘滚轮：独立泵线程上的低级鼠标钩子 + 图标矩形缓存
  src/win.rs               最小 Win32 FFI（setupapi / hid / kernel32）
PROTOCOL.md              厂商 HID 协议逆向笔记
```

## 致谢与说明

- 界面设计遵循 [@antfu/design](https://github.com/antfu/design) 的 token 体系与排版规则。
- 协议通过对 Xiaomi C-HUB 抓包逆向得出，细节见 [PROTOCOL.md](PROTOCOL.md)。
- 本项目与 Xiaomi 无关，仅供个人学习与使用。

## License

[MIT](LICENSE)