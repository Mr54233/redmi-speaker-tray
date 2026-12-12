# Redmi 电脑音箱 厂商 HID 协议（逆向笔记）

来源：Xiaomi C-HUB 2.4.3.0（`BeijingYuemeTechnologyCo.XiaomiC-HUBPreview2`），通过 Electron `--inspect` 注入 hook 抓到真实收发序列，并在 C-HUB 进程外独立复现验证。

## 设备枚举

```
USB\VID_2717&PID_5086            复合设备  "Redmi 电脑音箱"  (MV-SILICON)
  ├─ MI_00  USB Audio             扬声器 (Redmi 电脑音箱)   ← Windows 音量端点
  ├─ MI_01/02 USB Audio           麦克风
  ├─ MI_03  HID Consumer Control  旋钮 → 模拟音量键  (in=2 out=0 feat=0)
  └─ MI_04  HID Vendor 0xFF00/0x55AA                        ← 本协议使用的通道
             InputReportByteLength  = 257
             OutputReportByteLength = 257
             FeatureReportByteLength = 9
```

集合路径：`\\?\hid#vid_2717&pid_5086&mi_04#7&xxxxxxxx&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}`（中间的 `7&xxxxxxxx` 每台机器不同，需用 SetupDi 枚举 + HidP_GetCaps 按 VID/PID/UsagePage 匹配）。

## 传输方式

MI_04 **没有中断端点**，所有通信走默认控制管道：

| 方向 | 操作 | Windows API |
|---|---|---|
| 主机 → 设备 | `SET_REPORT` (Output, id 0) | `DeviceIoControl(IOCTL_HID_SET_OUTPUT_REPORT = 0x000B0195)`，buffer = `[0x00][256 字节帧]` |
| 设备 → 主机 | `GET_REPORT` (Input, id 0) | `DeviceIoControl(IOCTL_HID_GET_INPUT_REPORT = 0x000B01A2)`，buffer 257 字节 |

**注意**：`WriteFile` / `HidD_SetOutputReport` 对这个集合都不起作用（固件不认），必须用上述 IOCTL。C-HUB 走的是 libusb 的 HID 后端，其内部实现同样是这两个 IOCTL。

一次事务 = **一写一读配对**。写命令后紧跟一次读，读到的就是该命令的应答。

## 帧格式

```
A5 5A FC [cmd] [03] [len] [payload ...] 16 <补零到 256 字节>
└──┘ │  │    │   └──┘ └──┘
 帧头 │  │    │   子命令/地址 数据长度
      │  └────┴── 命令码
      └───────── 0xFC
```

读回时 buffer[0] 为 report id (0x00)，帧从 buffer[1] 开始。

## 命令（全部于 2026-12-11 逐条实测）

查询：`A5 5A FC 70 03 00 16`

单字节写命令统一为 `A5 5A FC [cmd] 02 01 [value] 16`：

| cmd | 用途 | 取值 | 回读 TLV | 实测 |
|---|---|---|---|---|
| 0x30 | 灯效模式 | 1 律动 2 霓虹 3 极光 4 炉火 5 呼吸 | 0x30 | ✓ |
| 0x31 | 灯效亮度 | 1..10 | 0x31 | ✓ |
| 0x32 | 灯效提示音 | 0/1 | 0x32 | ✓ |
| 0x34 | RGB 开关 | 0/1 | 0x34 | ✓ |
| 0x40 | 音效模式 | 0 均衡 1 低音 2 人声 3 游戏 4 电影 | 0x40 | ✓ 切换会联动该模式保存的 EQ 曲线 |
| 0x41 | 音效提示音 | 0/1 | 0x41 | ✓ |
| 0x74 | 音量 | 0..16（16=100%，其余 ×6%） | 0x74 | ✓ |
| 0x80 / 0x81 | 休眠开关 / 时长(分钟) | 0/1 / 15..45 | 0x80 / 0x81 | ✓ |
| 0x83 / 0x84 | 待机开关 / 时长(分钟) | 0/1 / 15..45 | 0x83 / 0x84 | ✓ |
| 0x85 | 输入通道 | **1 USB 2 蓝牙 3 AUX**（B02 从 1 起） | 0x85 `[usb,bt,aux]`，值 2=活动 1=可用 0=未接入 | ✓ 切到无信号的源会收到 `B7 02 00` 拒绝 |
| 0x86 | 通道提示音开关 | 0/1 | 0x86 | ✓ |
| 0x87 | 通道提示音量 | 0 关 1 低 2 高（3 被拒） | 0x87，**联动写 0x33 和 0x42** | ✓ |
| 0x89 | 拾音律动颜色 | 0 红 1 蓝 2 紫 | 0x89 | ✓ |
| 0x8A | 色彩流动速度 | 0 标准 1 快 | 0x8A | ✓ |
| 0x8B | 呼吸速度 | 0 标准 1 快 | 0x8B | ✓ |
| 0x8C | 10 段 EQ | `8C 02 0A v1..v10`，每段 = UI 值(−6..+6) + 6 | 0x8C | ✓ |
| 0x8E | 开关机提示音 | 0/1 | （不在查询帧；0x42 跟随 0x87） | ACK 但无法直接回读 |
| 0x8F | 混合声道 | 0/1 | （不在查询帧） | ACK 但无法回读 |
| 0x72 / 0x73 | 恢复出厂 / 重启 | `72 02 00` / `73 02 00` | — | 未测（危险/无必要） |

### 写应答与拒绝

- 接受：设备原样回显所发帧（`A5 5A FC cmd len payload 16`），按 len 定位帧尾判 ACK
- 拒绝：回显 `A5 5A FC B7 02 00 16`（如切到未接入的 AUX、提示音量=3）

### 查询应答

```
A5 5A FC 70 03 53 | 30 01 02 | 31 01 0A | ... | 74 01 05 | ... | 16
└─ 帧头 ────────┘ └TLV(id len value)…────────────────────┘
                  0x30=灯效 2  0x31=亮度 10        0x74=音量 5 → 30%
```

`buffer[o+5]` = 0x53 为 TLV 区总长度（83 字节），TLV 从 `buffer[o+6]` 开始，每个 TLV 为 `[id][len][value×len]`，以 `0x16` 结束。

### 写应答

设备原样回显所发帧：`A5 5A FC 74 02 01 0C 16`。解析时以「帧头 + cmd 匹配 + 帧尾 0x16 位于 payload 末尾」判为 ACK。

## 音量映射

```
level 0  → 0%
level 1  → 6%
...
level 15 → 90%
level 16 → 100%   (特殊：16 不是 96% 而是 100%)
```

百分比 → 等级：`percent >= 100 ? 16 : round(percent / 6)`。

## 已知参数 ID（TLV id，均为查询帧实测值）

| id | 含义 | 示例值 |
|---|---|---|
| 0x30 | 灯效索引 | 2 |
| 0x31 | 灯效亮度 | 10 |
| 0x32 | 灯效提示音开关 | 0 |
| 0x33 | 色彩流动速度 | 0 |
| 0x34 | RGB 开关 | 1 |
| 0x40 | 音效模式索引 | 0 |
| 0x41 | 音效提示音开关 | 1 |
| 0x42 | 开关机音效 | 0 |
| 0x71 | 灯效索引(?) | 39 |
| 0x74 | **音量 0..16** | 3 |
| 0x75 | 混合声道开关 | 1 |
| 0x80 | 休眠开关 | 1 |
| 0x81 | 休眠时长(分钟) | 45 |
| 0x82/0x83/0x84 | 待机开关/时长/… | |
| 0x85 | 通道状态数组 `[usb,bt,aux]`，2=活动 1=可用 0=未接入 | `[2,1,0]` = 当前 USB |
| 0x8C | 10 段 EQ 值（len=10） | `06 05 04 05 06 07 09 09 08 06` |

（其它命令 — 音效/灯效/声道切换 — 帧格式相同，仅 cmd 和 payload 不同，可参考 C-HUB 渲染层代码 `UpgradeDialog-*.js` 中的 `UpdateXxx()` 函数。）

## 与 C-HUB 的关系

- C-HUB 的 `sendReport` IPC 对这台机器上的 B02 代设备（PID 0x5086）走 libusb 路径：`SET_REPORT(Output, wValue=0x0200, wIndex=3)` + `GET_REPORT(Input, wValue=0x0100, wIndex=3)`，各 256 字节
- libusb 的 HID 后端按 SetupDi 枚举顺序把 HID 集合映射到接口号；**先 claim MI_03 会导致 control transfer 选错句柄**（消费者控制集合无 Output report → `LIBUSB_ERROR_IO`），只 claim MI_04 即可。本工具直接用 IOCTL，绕开了这个坑
- C-HUB 本身没有注册为开机自启（MSIX manifest 无 `startupTask`），不启动它不影响本工具

## 验证脚本

`tools/` 下保留了逆向与验证脚本：

- `ioctl_io.ps1` / `pair_io.ps1` — 纯 PowerShell 复现协议（DeviceIoControl）
- `caps2.ps1` — 枚举两个 HID 集合的 caps
- `cdp_run.js` + `injected_*.js` — 通过 CDP 注入 C-HUB 主进程抓取真实调用
- `launch_insp.py` — 以 `--inspect` 启动 C-HUB