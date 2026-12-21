//! Redmi 电脑音箱（VID 0x2717 / PID 0x5086，B02 代）厂商 HID 协议的 Rust 实现。
//!
//! 走 MI_04 的 vendor-defined HID 集合（UsagePage 0xFF00 / Usage 0x55AA），
//! 通过 hidclass 的 IOCTL 直接发 SET_REPORT(Output) / GET_REPORT(Input)。
//! 帧格式：`A5 5A FC [cmd] [len] [payload...] 16`，整体补零到 256 字节。
//! 全部命令已在 C# 版本上对设备逐条实测（见 PROTOCOL.md）。

#![allow(clippy::missing_safety_doc)]

#[cfg(target_os = "windows")]
mod speaker;
#[cfg(target_os = "windows")]
mod tray_wheel;
#[cfg(target_os = "windows")]
mod autostart;
#[cfg(target_os = "windows")]
mod win;

use nsh_core::prelude::*;

/// 本扩展向 TSX 导出的内容：`import { Speaker } from "redmispeakertray-native"`。
#[native_module("redmispeakertray-native")]
fn native(registry: &mut Registry) {
    #[cfg(target_os = "windows")]
    registry
        .class::<speaker::Speaker>()
        .module::<autostart::Autostart>();
}