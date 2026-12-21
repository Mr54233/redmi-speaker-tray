//! 「静默自启」：识别这次启动是不是登录项拉起的。
//!
//! nsh 的 `Application.setLaunchAtLogin(true)` 往
//! `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 写一个值（值名 = app id，
//! 数据 = 带引号的 exe 路径，没有参数）。那个入口区分不了「登录时被拉起」和「手动
//! 启动」，所以开自启后给那条命令追加 `--autostart`：登录启动时进程命令行带上它，
//! app 就知道这次是自启。（nsh 的登录项状态只比 exe 路径（引号前那段），带参数仍
//! 读作已启用；关自启时 nsh 会把整个值删掉。）

use nsh_core::prelude::*;

/// 登录项命令行里的标记参数。
const FLAG: &str = "--autostart";
/// nsh 的登录项在 HKCU 的 Run 键里用的值名：app id。
const APP_ID: &str = "com.mr54.redmispeakertray";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const HKCU: isize = 0x8000_0001u32 as i32 as isize;
const RRF_RT_REG_SZ: u32 = 0x0000_0002;
const REG_SZ: u32 = 1;

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegGetValueW(hkey: isize, subkey: *const u16, value: *const u16, flags: u32, typ: *mut u32, data: *mut u8, size: *mut u32) -> i32;
    fn RegSetKeyValueW(hkey: isize, subkey: *const u16, value: *const u16, typ: u32, data: *const u8, size: u32) -> i32;
}

/// 开机自启的静默启动支持（TS: `import { Autostart } from "redmispeakertray-native"`）。
#[module]
pub(crate) struct Autostart;

#[module]
impl Autostart {
    /// 这次启动是登录项拉起的吗（命令行带 `--autostart`）。
    pub fn launched_by_login() -> bool {
        std::env::args().any(|a| a == FLAG)
    }

    /// 给登录项的命令追加 `--autostart`（若还没有）。打开「开机自动启动」后调用。
    pub fn mark_login_item() -> Result<bool, String> {
        let Some(cmd) = read_command() else {
            return Err("没有找到开机自启项（先打开「开机自动启动」）".into());
        };
        if cmd.split_whitespace().any(|w| w == FLAG) {
            return Ok(false);
        }
        write_command(&format!("{cmd} {FLAG}"))?;
        Ok(true)
    }
}

/// 读登录项的命令行（值不存在 / 读失败 → None）。
fn read_command() -> Option<String> {
    unsafe {
        let key = crate::win::wide(RUN_KEY);
        let val = crate::win::wide(APP_ID);
        let mut size = 0u32;
        let rc = RegGetValueW(HKCU, key.as_ptr(), val.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), &mut size);
        if rc != 0 || size == 0 { return None; }
        let mut buf = vec![0u16; size as usize / 2 + 1];
        let rc = RegGetValueW(HKCU, key.as_ptr(), val.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr() as *mut u8, &mut size);
        if rc != 0 { return None; }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..n]))
    }
}

/// 写登录项的命令行（REG_SZ）。
fn write_command(cmd: &str) -> Result<(), String> {
    let w: Vec<u16> = cmd.encode_utf16().collect();
    unsafe {
        let key = crate::win::wide(RUN_KEY);
        let val = crate::win::wide(APP_ID);
        let rc = RegSetKeyValueW(HKCU, key.as_ptr(), val.as_ptr(), REG_SZ, w.as_ptr() as *const u8, (w.len() * 2) as u32);
        if rc != 0 { return Err(format!("写自启项失败 (Win32={rc})")); }
    }
    Ok(())
}