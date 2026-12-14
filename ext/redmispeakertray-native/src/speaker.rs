//! 协议层：枚举音箱、收发帧、解析状态，并以 `#[class] Speaker` 暴露给 TSX。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use nsh_core::prelude::*;

use crate::tray_wheel::{self, WheelHub};
use crate::win::{self, HANDLE, INVALID_HANDLE_VALUE};

pub const VID: u16 = 0x2717;
pub const PID: u16 = 0x5086;
pub const USAGE_PAGE: u16 = 0xFF00;
pub const USAGE: u16 = 0x55AA;

const HEAD0: u8 = 0xA5;
const HEAD1: u8 = 0x5A;
const ADDR: u8 = 0xFC;
const TAIL: u8 = 0x16;

// 命令码。写命令统一为 [cmd, 0x02, 0x01, value]。
pub const CMD_QUERY: u8 = 0x70;
pub const CMD_LIGHT_EFFECT: u8 = 0x30;
pub const CMD_LIGHT_BRIGHTNESS: u8 = 0x31;
pub const CMD_LIGHT_TONE_FLAG: u8 = 0x32;
pub const CMD_RGB_FLAG: u8 = 0x34;
pub const CMD_EQUALIZER_INDEX: u8 = 0x40;
pub const CMD_SOUND_TONE_FLAG: u8 = 0x41;
pub const CMD_VOLUME: u8 = 0x74;
pub const CMD_SLEEP_FLAG: u8 = 0x80;
pub const CMD_SLEEP_VALUE: u8 = 0x81;
pub const CMD_STANDBY_FLAG: u8 = 0x83;
pub const CMD_STANDBY_VALUE: u8 = 0x84;
pub const CMD_CHANNEL: u8 = 0x85;
pub const CMD_CHANNEL_PROMPT_FLAG: u8 = 0x86;
pub const CMD_CHANNEL_PROMPT: u8 = 0x87;
pub const CMD_SYLD_COLOR: u8 = 0x89;
pub const CMD_COLOR_FLOW_RATE: u8 = 0x8A;
pub const CMD_BREATHING_SPEED: u8 = 0x8B;
pub const CMD_EQUALIZER_BANDS: u8 = 0x8C;
pub const CMD_POWER_NOTICE_FLAG: u8 = 0x8E;
pub const CMD_MIX_LINE_FLAG: u8 = 0x8F;

/// 构造 256 字节帧：body = [cmd, len, payload...]。
pub fn frame(body: &[u8]) -> [u8; 256] {
    let mut f = [0u8; 256];
    f[0] = HEAD0; f[1] = HEAD1; f[2] = ADDR;
    f[3..3 + body.len()].copy_from_slice(body);
    f[3 + body.len()] = TAIL;
    f
}

/// 单字节写命令帧。
pub fn set_frame(cmd: u8, value: u8) -> [u8; 256] { frame(&[cmd, 0x02, 0x01, value]) }

pub fn query_frame() -> [u8; 256] { frame(&[CMD_QUERY, 0x03, 0x00]) }

/// 设备完整状态（TLV 解析而来）。字段名与 TSX 侧一致，`-1` 表示未知。
#[derive(Debug, Clone, Default)]
pub struct Status {
    pub volume_level: i32,
    pub channel: i32,
    pub channel_status: Vec<i32>,
    pub equalizer_index: i32,
    pub equalizer_bands: Vec<i32>,
    /// 音效提示音开关（1 开）。
    pub sound_tone_flag: i32,
    /// 开关机提示音（来自 TLV 0x42）。
    pub power_notice_flag: i32,
    /// 灯效模式 1..5。
    pub light_effect_index: i32,
    /// 灯效亮度 1..10。
    pub light_brightness: i32,
    /// 灯效提示音开关。
    pub light_tone_flag: i32,
    /// RGB 开关（1 开）。
    pub rgb_flag: i32,
    /// 律动颜色 0..2。
    pub syld_color: i32,
    /// 流动速度 0/1。
    pub color_flow_rate: i32,
    /// 呼吸速度 0/1。
    pub breathing_speed: i32,
    /// 自动休眠开关。
    pub sleep_flag: i32,
    /// 休眠时长（分钟）。
    pub sleep_value: i32,
    /// 待机开关。
    pub standby_flag: i32,
    /// 待机时长（分钟）。
    pub standby_value: i32,
    /// 通道提示音开关。
    pub channel_prompt_flag: i32,
    /// 通道提示音量 0..2。
    pub channel_prompt_level: i32,
}

impl Status {
    fn unknown() -> Self {
        Status {
            volume_level: -1, channel: -1, equalizer_index: -1, sound_tone_flag: -1, power_notice_flag: -1,
            light_effect_index: -1, light_brightness: -1, light_tone_flag: -1, rgb_flag: -1, syld_color: -1,
            color_flow_rate: -1, breathing_speed: -1, sleep_flag: -1, sleep_value: -1, standby_flag: -1,
            standby_value: -1, channel_prompt_flag: -1, channel_prompt_level: -1,
            ..Default::default()
        }
    }

    pub fn volume_percent(&self) -> i32 {
        if self.volume_level < 0 { -1 } else if self.volume_level >= 16 { 100 } else { self.volume_level * 6 }
    }
}

/// 解析状态应答：期望 A5 5A FC 70 03 <len> 之后为 TLV。
pub fn parse_status(r: &[u8]) -> Option<Status> {
    let o = if r.first() == Some(&0) { 1 } else { 0 };
    if r.len() < o + 7 { return None; }
    if r[o] != HEAD0 || r[o + 1] != HEAD1 || r[o + 2] != ADDR || r[o + 3] != CMD_QUERY { return None; }
    let data_len = r[o + 5] as usize;
    let start = o + 6;
    let end = r.len().min(start + data_len);
    let mut raw: Vec<(u8, &[u8])> = Vec::new();
    let mut i = start;
    while i + 2 <= end {
        let (id, len) = (r[i], r[i + 1] as usize);
        if id == TAIL || id == 0 { break; }
        if i + 2 + len > end { break; }
        raw.push((id, &r[i + 2..i + 2 + len]));
        i += 2 + len;
    }
    let get = |id: u8| -> i32 { raw.iter().find(|(k, _)| *k == id).and_then(|(_, v)| v.first()).map(|b| *b as i32).unwrap_or(-1) };
    let get_arr = |id: u8, f: fn(i32) -> i32| -> Vec<i32> {
        raw.iter().find(|(k, _)| *k == id).map(|(_, v)| v.iter().map(|b| f(*b as i32)).collect()).unwrap_or_default()
    };
    let channel_status = get_arr(CMD_CHANNEL, |x| x);
    let channel = channel_status.iter().position(|s| *s == 2).map(|k| k as i32 + 1).unwrap_or(-1);
    let mut st = Status::unknown();
    st.volume_level = get(CMD_VOLUME);
    st.channel = channel;
    st.channel_status = channel_status;
    st.equalizer_index = get(CMD_EQUALIZER_INDEX);
    st.equalizer_bands = get_arr(CMD_EQUALIZER_BANDS, |x| x - 6);
    st.sound_tone_flag = get(CMD_SOUND_TONE_FLAG);
    st.power_notice_flag = get(0x42);
    st.light_effect_index = get(CMD_LIGHT_EFFECT);
    st.light_brightness = get(CMD_LIGHT_BRIGHTNESS);
    st.light_tone_flag = get(CMD_LIGHT_TONE_FLAG);
    st.rgb_flag = get(CMD_RGB_FLAG);
    st.syld_color = get(CMD_SYLD_COLOR);
    st.color_flow_rate = get(CMD_COLOR_FLOW_RATE);
    st.breathing_speed = get(CMD_BREATHING_SPEED);
    st.sleep_flag = get(CMD_SLEEP_FLAG);
    st.sleep_value = get(CMD_SLEEP_VALUE);
    st.standby_flag = get(CMD_STANDBY_FLAG);
    st.standby_value = get(CMD_STANDBY_VALUE);
    st.channel_prompt_flag = get(CMD_CHANNEL_PROMPT_FLAG);
    st.channel_prompt_level = get(CMD_CHANNEL_PROMPT);
    Some(st)
}

/// 写命令的应答：原样回显 = 接受；`B7 02 00` = 拒绝。
pub fn classify(r: &[u8], cmd: u8) -> WriteResult {
    let o = if r.first() == Some(&0) { 1 } else { 0 };
    if r.len() < o + 6 { return WriteResult::NoAck; }
    if r[o] != HEAD0 || r[o + 1] != HEAD1 || r[o + 2] != ADDR { return WriteResult::NoAck; }
    if r[o + 3] == 0xB7 { return WriteResult::Rejected; }
    if r[o + 3] != cmd { return WriteResult::NoAck; }
    let len = r[o + 4] as usize;
    let tail = if len <= 2 { o + 7 } else { o + 6 + len };
    if tail < r.len() && r[tail] == TAIL { WriteResult::Ack } else { WriteResult::NoAck }
}

/// 写命令结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteResult { Ack, Rejected, NoAck, Error }

impl WriteResult {
    fn as_str(self) -> &'static str {
        match self { WriteResult::Ack => "ack", WriteResult::Rejected => "rejected", WriteResult::NoAck => "noack", WriteResult::Error => "error" }
    }
}

/// 枚举所有 HID 接口路径。
unsafe fn enumerate() -> Vec<String> {
    let mut out = Vec::new();
    let mut guid = win::GUID { Data1: 0, Data2: 0, Data3: 0, Data4: [0; 8] };
    win::HidD_GetHidGuid(&mut guid);
    let set = win::SetupDiGetClassDevsW(&guid, std::ptr::null(), std::ptr::null_mut(), win::DIGCF_PRESENT | win::DIGCF_DEVICEINTERFACE);
    if set == INVALID_HANDLE_VALUE { return out; }
    let mut i: u32 = 0;
    loop {
        let mut data = win::SP_DEVICE_INTERFACE_DATA { cbSize: std::mem::size_of::<win::SP_DEVICE_INTERFACE_DATA>() as u32, InterfaceClassGuid: win::GUID { Data1: 0, Data2: 0, Data3: 0, Data4: [0; 8] }, Flags: 0, Reserved: 0 };
        if win::SetupDiEnumDeviceInterfaces(set, std::ptr::null_mut(), &guid, i, &mut data) == 0 { break; }
        i += 1;
        let mut required: u32 = 0;
        win::SetupDiGetDeviceInterfaceDetailW(set, &data, std::ptr::null_mut(), 0, &mut required, std::ptr::null_mut());
        let mut buf = vec![0u8; required as usize];
        // SP_DEVICE_INTERFACE_DETAIL_DATA: cbSize (DWORD) + DevicePath (WSTR)。x64 上路径偏移 4。
        let cb = if std::mem::size_of::<usize>() == 8 { 8u32 } else { 6u32 };
        buf[0..4].copy_from_slice(&cb.to_ne_bytes());
        if win::SetupDiGetDeviceInterfaceDetailW(set, &data, buf.as_mut_ptr() as *mut _, required, &mut required, std::ptr::null_mut()) != 0 {
            let p = buf.as_ptr().add(4) as *const u16;
            out.push(win::from_wide(p));
        }
    }
    win::SetupDiDestroyDeviceInfoList(set);
    out
}

/// 在 HID 接口里找音箱的 vendor 集合。
pub fn find_path() -> Option<String> {
    unsafe {
        for path in enumerate() {
            let w = win::wide(&path);
            let h = win::CreateFileW(w.as_ptr(), 0, win::FILE_SHARE_READ | win::FILE_SHARE_WRITE, std::ptr::null_mut(), win::OPEN_EXISTING, 0, std::ptr::null_mut());
            if h == INVALID_HANDLE_VALUE { continue; }
            let mut attr = win::HIDD_ATTRIBUTES { Size: std::mem::size_of::<win::HIDD_ATTRIBUTES>() as u32, VendorID: 0, ProductID: 0, VersionNumber: 0 };
            let mut pp: HANDLE = std::ptr::null_mut();
            let ok = win::HidD_GetAttributes(h, &mut attr) != 0
                && win::HidD_GetPreparsedData(h, &mut pp) != 0;
            if ok {
                let mut caps = win::HIDP_CAPS {
                    Usage: 0, UsagePage: 0, InputReportByteLength: 0, OutputReportByteLength: 0, FeatureReportByteLength: 0,
                    Reserved: [0; 17], NumberLinkCollectionNodes: 0, NumberInputButtonCaps: 0, NumberInputValueCaps: 0,
                    NumberInputDataIndices: 0, NumberOutputButtonCaps: 0, NumberOutputValueCaps: 0, NumberOutputDataIndices: 0,
                    NumberFeatureButtonCaps: 0, NumberFeatureValueCaps: 0, NumberFeatureDataIndices: 0,
                };
                let hit = win::HidP_GetCaps(pp, &mut caps) == 0x0011_0000
                    && attr.VendorID == VID
                    && attr.ProductID == PID
                    && caps.UsagePage == USAGE_PAGE
                    && caps.InputReportByteLength >= 257
                    && caps.OutputReportByteLength >= 257;
                win::HidD_FreePreparsedData(pp);
                win::CloseHandle(h);
                if hit { return Some(path); }
            } else {
                win::CloseHandle(h);
            }
        }
    }
    None
}

/// 一次会话：打开后命令级配对收发。
/// 裸句柄的 Send 包装：HANDLE 只是个内核对象编号，跨线程持有是安全的
///（关闭由 Mutex 串行化的唯一所有者在 Drop 里完成）。
struct SendHandle(HANDLE);
unsafe impl Send for SendHandle {}

struct Session {
    handle: SendHandle,
}

impl Session {
    fn open() -> Result<Self, String> {
        let path = find_path().ok_or("未找到 Redmi 电脑音箱（请确认已通过 USB 连接并开机）")?;
        unsafe {
            let w = win::wide(&path);
            let h = win::CreateFileW(w.as_ptr(), win::GENERIC_READ | win::GENERIC_WRITE, win::FILE_SHARE_READ | win::FILE_SHARE_WRITE, std::ptr::null_mut(), win::OPEN_EXISTING, 0, std::ptr::null_mut());
            if h == INVALID_HANDLE_VALUE { return Err(format!("打开音箱失败 (Win32={})", win::last_error())); }
            Ok(Session { handle: SendHandle(h) })
        }
    }

    /// 写一帧，紧跟读一帧（设备要求成对）。
    unsafe fn transfer(&self, f: &[u8; 256]) -> Result<[u8; 257], String> {
        let mut buf = [0u8; 257];
        buf[1..].copy_from_slice(f);
        let ok = win::DeviceIoControl(self.handle.0, win::IOCTL_HID_SET_OUTPUT_REPORT, buf.as_mut_ptr() as *mut _, 257, buf.as_mut_ptr() as *mut _, 257, std::ptr::null_mut(), std::ptr::null_mut());
        if ok == 0 { return Err(format!("SET_OUTPUT_REPORT 失败 (Win32={})", win::last_error())); }
        let mut rb = [0u8; 257];
        let ok = win::DeviceIoControl(self.handle.0, win::IOCTL_HID_GET_INPUT_REPORT, rb.as_mut_ptr() as *mut _, 257, rb.as_mut_ptr() as *mut _, 257, std::ptr::null_mut(), std::ptr::null_mut());
        if ok == 0 { return Err(format!("GET_INPUT_REPORT 失败 (Win32={})", win::last_error())); }
        Ok(rb)
    }
}

impl Drop for Session {
    fn drop(&mut self) { unsafe { win::CloseHandle(self.handle.0); } }
}

/// 共享会话：多个阻塞任务串行使用同一设备句柄。
type Shared = Arc<Mutex<Option<Session>>>;

fn with_session<T>(shared: &Shared, f: impl FnOnce(&Session) -> Result<T, String>) -> Result<T, String> {
    let mut g = shared.lock().map_err(|_| "lock".to_string())?;
    if g.is_none() { *g = Some(Session::open()?); }
    let sess = g.as_ref().ok_or("closed")?;
    f(sess)
}

/// 阻塞读取状态（带重试）。
fn read_status(shared: &Shared) -> Result<SpeakerStatus, String> {
    with_session(shared, |sess| {
        let mut last = "no status".to_string();
        for _ in 0..3 {
            match unsafe { sess.transfer(&query_frame()) } {
                Ok(r) => {
                    if let Some(st) = parse_status(&r) { return Ok(SpeakerStatus::from(st)); }
                    last = "应答不是状态帧".into();
                }
                Err(e) => last = e,
            }
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
        Err(last)
    })
}

/// 阻塞发送一帧并分类应答。
fn send_frame(shared: &Shared, f: [u8; 256], cmd: u8) -> Result<String, String> {
    with_session(shared, |sess| {
        let r = unsafe { sess.transfer(&f)? };
        Ok(classify(&r, cmd).as_str().to_string())
    })
}

/// 传给 TSX 的状态对象（纯数据）。
#[derive(Debug, Clone, JsObject)]
pub struct SpeakerStatus {
    /// 音量等级 0..16（-1 未知）。
    pub volume_level: i32,
    /// 音量百分比（-1 未知；16 级 = 100%，其余 ×6%）。
    pub volume_percent: i32,
    /// 当前通道：1 USB 2 蓝牙 3 AUX，-1 未知。
    pub channel: i32,
    /// 通道状态数组 [usb, bt, aux]：2 活动 1 可用 0 未接入。
    pub channel_status: Vec<i32>,
    /// 音效模式 0..4。
    pub equalizer_index: i32,
    /// 10 段 EQ，−6..+6。
    pub equalizer_bands: Vec<i32>,
    pub sound_tone_flag: i32,
    pub power_notice_flag: i32,
    pub light_effect_index: i32,
    pub light_brightness: i32,
    pub light_tone_flag: i32,
    pub rgb_flag: i32,
    pub syld_color: i32,
    pub color_flow_rate: i32,
    pub breathing_speed: i32,
    pub sleep_flag: i32,
    pub sleep_value: i32,
    pub standby_flag: i32,
    pub standby_value: i32,
    pub channel_prompt_flag: i32,
    pub channel_prompt_level: i32,
}

impl From<Status> for SpeakerStatus {
    fn from(s: Status) -> Self {
        let volume_percent = s.volume_percent();
        SpeakerStatus {
            volume_level: s.volume_level, volume_percent, channel: s.channel, channel_status: s.channel_status,
            equalizer_index: s.equalizer_index, equalizer_bands: s.equalizer_bands, sound_tone_flag: s.sound_tone_flag,
            power_notice_flag: s.power_notice_flag, light_effect_index: s.light_effect_index, light_brightness: s.light_brightness,
            light_tone_flag: s.light_tone_flag, rgb_flag: s.rgb_flag, syld_color: s.syld_color, color_flow_rate: s.color_flow_rate,
            breathing_speed: s.breathing_speed, sleep_flag: s.sleep_flag, sleep_value: s.sleep_value,
            standby_flag: s.standby_flag, standby_value: s.standby_value, channel_prompt_flag: s.channel_prompt_flag,
            channel_prompt_level: s.channel_prompt_level,
        }
    }
}

/// 命令码，TSX 侧用 `Speaker.CMD_*` 常量。
#[module]
pub struct SpeakerCmd;

#[module]
impl SpeakerCmd {
    /// 灯效模式（1 律动 2 霓虹 3 极光 4 炉火 5 呼吸）。
    pub fn light_effect() -> i32 { CMD_LIGHT_EFFECT as i32 }
    /// 灯效亮度（1..10）。
    pub fn light_brightness() -> i32 { CMD_LIGHT_BRIGHTNESS as i32 }
    /// 灯效提示音开关（0/1）。
    pub fn light_tone_flag() -> i32 { CMD_LIGHT_TONE_FLAG as i32 }
    /// RGB 灯效开关（0/1）。
    pub fn rgb_flag() -> i32 { CMD_RGB_FLAG as i32 }
    /// 音效模式（0 均衡 1 低音 2 人声 3 游戏 4 电影）。
    pub fn equalizer_index() -> i32 { CMD_EQUALIZER_INDEX as i32 }
    /// 音效提示音开关（0/1）。
    pub fn sound_tone_flag() -> i32 { CMD_SOUND_TONE_FLAG as i32 }
    /// 音量等级（0..16，16 = 100%）。
    pub fn volume() -> i32 { CMD_VOLUME as i32 }
    /// 自动休眠开关（0/1）。
    pub fn sleep_flag() -> i32 { CMD_SLEEP_FLAG as i32 }
    /// 休眠时长（15..45 分钟）。
    pub fn sleep_value() -> i32 { CMD_SLEEP_VALUE as i32 }
    /// 待机开关（0/1）。
    pub fn standby_flag() -> i32 { CMD_STANDBY_FLAG as i32 }
    /// 待机时长（15..45 分钟）。
    pub fn standby_value() -> i32 { CMD_STANDBY_VALUE as i32 }
    /// 输入通道（1 USB 2 蓝牙 3 AUX）。
    pub fn channel() -> i32 { CMD_CHANNEL as i32 }
    /// 通道提示音开关（0/1）。
    pub fn channel_prompt_flag() -> i32 { CMD_CHANNEL_PROMPT_FLAG as i32 }
    /// 通道提示音量（0 关 1 低 2 高）。
    pub fn channel_prompt() -> i32 { CMD_CHANNEL_PROMPT as i32 }
    /// 拾音律动颜色（0 红 1 蓝 2 紫）。
    pub fn syld_color() -> i32 { CMD_SYLD_COLOR as i32 }
    /// 色彩流动速度（0 标准 1 快）。
    pub fn color_flow_rate() -> i32 { CMD_COLOR_FLOW_RATE as i32 }
    /// 呼吸速度（0 标准 1 快）。
    pub fn breathing_speed() -> i32 { CMD_BREATHING_SPEED as i32 }
    /// 10 段 EQ。
    pub fn equalizer_bands() -> i32 { CMD_EQUALIZER_BANDS as i32 }
    /// 开关机提示音（0/1，设备接受但不在状态帧里）。
    pub fn power_notice_flag() -> i32 { CMD_POWER_NOTICE_FLAG as i32 }
    /// 混合声道（0/1，设备接受但不在状态帧里）。
    pub fn mix_line_flag() -> i32 { CMD_MIX_LINE_FLAG as i32 }
}

/// 暴露给 TSX 的音箱控制类：`new Speaker()`，`await speaker.status()`，`await speaker.set(cmd, value)`。
#[class]
pub struct Speaker {
    shared: Shared,
    /// 托盘滚轮的共享队列（enable 后非 None；disable 置回 None）。
    wheel_hub: Mutex<Option<Arc<WheelHub>>>,
   /// 当前滚轮 epoch：disable 时作废在途任务。
    wheel_epoch: Mutex<u64>,
}

#[class]
impl Speaker {
    /// 创建一个控制对象；不立即打开设备。
    pub fn new() -> Self {
        Speaker {
            shared: Arc::new(Mutex::new(None)),
            wheel_hub: Mutex::new(None),
            wheel_epoch: Mutex::new(0),
        }
    }

    /// 音箱是否已连接（枚举 HID，不打开）。
    pub fn connected(&self) -> bool {
        find_path().is_some()
    }

    /// 关闭会话（设备拔出后调用）。
    pub fn close(&self) {
        if let Ok(mut g) = self.shared.lock() { *g = None; }
    }

    /// 读取全部状态。
    pub fn status(this: Instance<Self>) -> Later<SpeakerStatus> {
        let shared = this.with(|s| s.shared.clone());
        Later::new(async move { blocking(move || read_status(&shared)).await.map_err(|e| e.to_string())? })
    }

    /// 发送单字节写命令：返回 "ack" / "rejected" / "noack" / "error"。
    pub fn set(this: Instance<Self>, cmd: i32, value: i32) -> Later<String> {
        let (cmd, value) = (cmd.clamp(0, 255) as u8, value.clamp(0, 255) as u8);
        let shared = this.with(|s| s.shared.clone());
        Later::new(async move { blocking(move || send_frame(&shared, set_frame(cmd, value), cmd)).await.map_err(|e| e.to_string())? })
    }

    /// 发送 10 段 EQ：bands 为 −6..+6。
    pub fn set_equalizer(this: Instance<Self>, bands: Vec<i32>) -> Result<Later<String>, String> {
        if bands.len() != 10 { return Err("需要 10 段".into()); }
        let mut body = vec![CMD_EQUALIZER_BANDS, 0x02, 10u8];
        body.extend(bands.iter().map(|b| (*b).clamp(-6, 6) as u8 + 6));
        let shared = this.with(|s| s.shared.clone());
        Ok(Later::new(async move { blocking(move || send_frame(&shared, frame(&body), CMD_EQUALIZER_BANDS)).await.map_err(|e| e.to_string())? }))
    }

    /// 设置音量等级 0..16。
    pub fn set_volume(this: Instance<Self>, level: i32) -> Later<String> {
        let level = level.clamp(0, 16) as u8;
        let shared = this.with(|s| s.shared.clone());
        Later::new(async move { blocking(move || send_frame(&shared, set_frame(CMD_VOLUME, level), CMD_VOLUME)).await.map_err(|e| e.to_string())? })
    }

    /// 开启托盘滚轮：装低级鼠标钩子（app 自己的泵线程，不占引擎线程），
    /// 用户在托盘图标上滚滚轮时回调 `listener(delta)`（格数，正上，高分
    /// 辨率滚轮带分数）。app 侧实现——上游裁决核心不收托盘滚轮事件
    /// （longbridge/nsh#5893）。
    // Callback::post 只能在引擎线程（nsh-core 文档），所以这里起一个
    // 50ms 的 timer 循环任务在引擎线程上 drain 共享队列再 post；任务在
    // disable 或 epoch 失配时自然退出。`this` 让实例活到任务结束。
    pub async fn enable_wheel(
        this: Instance<Self>,
        #[args(delta)] listener: Callback<f64>,
    ) {
        let epoch = {
            this.with_mut(|s| {
                let mut e = s.wheel_epoch.lock().expect("wheel epoch");
                *e += 1;
                *e
            })
        };
        let hub = tray_wheel::engine_enable(epoch);
        this.with_mut(|s| {
            *s.wheel_hub.lock().expect("wheel hub") = Some(hub.clone());
        });
        loop {
            timer(Duration::from_millis(50)).await;
            // 对象释放或 disable 后退出任务。
            let current = this.with(|s| *s.wheel_epoch.lock().expect("wheel epoch"));
            if current != epoch {
                break;
            }
            for raw in hub.drain(epoch) {
                listener.post(tray_wheel::notches(raw));
            }
        }
    }

    /// 关闭托盘滚轮：摘钩子、作废在途回调与任务。
    pub fn disable_wheel(&self) {
        if let Ok(mut e) = self.wheel_epoch.lock() {
            *e += 1; // 旧任务在下一个 50ms 失配退出
        }
        if let Ok(mut h) = self.wheel_hub.lock() {
            *h = None;
        }
       tray_wheel::engine_disable();
    }
}
