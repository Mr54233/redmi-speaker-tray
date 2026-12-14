//! 托盘图标滚轮：app 侧实现（上游裁决 NSH 核心不收托盘滚轮事件，
//! longbridge/nsh#5893；维护者建议在 app 的 nshm Rust 扩展里用平台 API
//! 自行实现，Windows 上不要用占 UI 线程的全局钩子）。
//!
//! 通知区域只转发点击（NIN_SELECT），从不给图标宿主窗口发
//! WM_MOUSEWHEEL——要收到滚轮只有自己装低级鼠标钩子（WH_MOUSE_LL）。
//! 本模块把钩子装在**自己的泵线程**上，不占 nsh 引擎/UI 线程：钩子回调
//! 只做「读快照 + 比矩形 + 入队」，微秒级；不调 shell、不分配。
//!
//! 图标矩形缓存为物理像素（Shell_NotifyIconGetRect 与钩子的 pt 同一
//! 坐标系，不参与任何 DPI 换算，任务栏屏 150%、应用屏 100% 也不出错）。
//! 矩形在启用时查一次；滚轮落在缓存外时由泵线程节流重查（500ms 一次，
//! 经 WM_RST_REFRESH 投到泵窗口），图标被移动或重建后自动愈合。监视
//! 状态是 `Cell<Option<Watch>>`（Copy）：Windows 在本线程等待跨进程
//! 调用期间也会投递钩子回调，跨调用持借用会 panic。
//!
//! 原始 delta 经共享队列（`WheelHub`）交给引擎侧：`Callback::post`
//! 只能在引擎线程上调用（nsh-core 文档），所以 `enable_wheel` 起一个
//! 50ms 的 `timer` 循环任务在引擎线程上 drain 并回调 JS；任务在
//! `disable_wheel` 或 epoch 失配时自然退出。

use std::cell::Cell;
use std::collections::VecDeque;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WAIT_OBJECT_0, WPARAM};
use windows::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForSingleObject, INFINITE,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::Shell_NotifyIconGetRect;
use windows::Win32::UI::Shell::NOTIFYICONIDENTIFIER;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW, KillTimer,
    RegisterClassW, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, CW_USEDEFAULT, HHOOK,
    PostMessageW, SetTimer, HMENU, MSG, MsgWaitForMultipleObjects, MSLLHOOKSTRUCT,
    PEEK_MESSAGE_REMOVE_TYPE, PeekMessageW,
    PM_REMOVE, QS_ALLINPUT, QS_ALLPOSTMESSAGE, WM_TIMER, WINDOW_EX_STYLE, WINDOW_STYLE, WH_MOUSE_LL, WM_APP,
    WM_MOUSEWHEEL, WNDCLASSW,
};

/// 滚轮一个刻度 = 120 原始单位。
const ONE_NOTCH: f64 = 120.0;
/// 一次 miss 之后多久内不再请求重查。
const REFRESH_IDLE: Duration = Duration::from_millis(500);
/// 图标在 nsh 平台 crate 里的固定 uID（tray.rs `const UID: u32 = 1`）。
const NSH_TRAY_UID: u32 = 1;
/// 本模块私有消息：避开 nsh 已占用的 WM_APP+1..+15。
const WM_RST_REFRESH: u32 = WM_APP + 16;
/// 我们的隐藏泵窗口类名。
const PUMP_CLASS: PCWSTR = w!("RstTrayWheelPump");
/// 矩形未知时的重试定时器 id（泵窗口上）。
const RETRY_TIMER: usize = 1;
/// 重试间隔：图标一般在一两帧内出现。
const RETRY_MS: u32 = 150;

thread_local! {
    /// 钩子；null = 未装。只由泵线程读写。
    static HOOK: Cell<HHOOK> = const { Cell::new(HHOOK(std::ptr::null_mut())) };
    /// 监视状态（Copy）。钩子只读快照，从不持借用。
    static WATCH: Cell<Option<Watch>> = const { Cell::new(None) };
    /// 上次重查请求的时刻（节流）。钩子线程。
    static LAST_REFRESH: Cell<Option<Instant>> = const { Cell::new(None) };
    /// 当前 epoch（泵线程记录，钩子读）。
    static CURRENT_EPOCH: Cell<u64> = const { Cell::new(0) };
    /// 泵窗口句柄（泵线程）。
    static PUMP_HWND: Cell<isize> = const { Cell::new(0) };
}

/// 钩子正在监视的内容。Copy。
#[derive(Clone, Copy)]
struct Watch {
    /// 图标矩形，物理像素。
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

/// 引擎侧与泵线程的交接：共享队列 + 当前 epoch。epoch 失配的投递被丢弃。
#[derive(Default)]
pub(crate) struct WheelHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    queue: VecDeque<(u64, i16)>,
    epoch: u64,
}

impl WheelHub {
    /// 泵线程：入队一个原始 delta（钩子路径上，微秒级）。
    fn push(&self, epoch: u64, raw: i16) {
        if let Ok(mut g) = self.inner.lock() {
            if g.epoch == epoch {
                g.queue.push_back((epoch, raw));
            }
        }
    }

    /// 引擎线程：把 epoch 内攒下的全部原始 delta 排空。
    pub(crate) fn drain(&self, epoch: u64) -> Vec<i16> {
        let Ok(mut g) = self.inner.lock() else {
            return Vec::new();
        };
        if g.epoch != epoch {
            return Vec::new();
        }
        g.queue.drain(..).map(|(_, raw)| raw).collect()
    }

    /// 换 epoch（旧的在途投递全部失效）。
    fn set_epoch(&self, epoch: u64) {
        if let Ok(mut g) = self.inner.lock() {
            g.epoch = epoch;
            g.queue.clear();
        }
    }
}

/// 单例 hub：钩子在泵线程，任务在引擎线程，两端经它交接。
static HUB: OnceLock<Arc<WheelHub>> = OnceLock::new();

fn hub() -> &'static Arc<WheelHub> {
    HUB.get_or_init(|| Arc::new(WheelHub { inner: Mutex::new(HubInner::default()) }))
}

enum Cmd {
    Enable(u64),
    Disable,
}

static CMD_TX: Mutex<Option<mpsc::Sender<Cmd>>> = Mutex::new(None);
static CMD_RX: Mutex<Option<mpsc::Receiver<Cmd>>> = Mutex::new(None);
/// 命令到达时置位（自动重置事件），泵线程在消息等待里同时等它。
static CMD_EVENT: OnceLock<isize> = OnceLock::new();

fn cmd_event() -> windows::Win32::Foundation::HANDLE {
    let raw = *CMD_EVENT.get_or_init(|| {
        // SAFETY: 常规事件创建（手动重置）；失败为空句柄，等待退化为纯消息。
        unsafe { CreateEventW(None, true, false, None).unwrap_or_default() }.0 as isize
    });
    windows::Win32::Foundation::HANDLE(raw as *mut _)
}

/// 引擎线程调用（speaker.rs 的 enable_wheel）：登记 epoch、通知泵线程装
/// 钩子。返回 hub 给任务循环 drain。
pub(crate) fn engine_enable(epoch: u64) -> Arc<WheelHub> {
    log::info!("wheel: enabled (epoch {epoch})");
    ensure_pump();
    hub().set_epoch(epoch);
    send(Cmd::Enable(epoch));
    Arc::clone(hub())
}

/// 引擎线程调用（disable_wheel）：epoch 作废，通知泵线程摘钩子。
pub(crate) fn engine_disable() {
    hub().set_epoch(0);
    send(Cmd::Disable);
}

fn send(cmd: Cmd) {
    if let Ok(tx) = CMD_TX.lock() {
        if let Some(tx) = tx.as_ref() {
            let sent = tx.send(cmd).is_ok();
            drop(tx);
            if sent {
                // SAFETY: 有效事件句柄。
                unsafe { let _ = SetEvent(cmd_event()); }
            }
        }
    }
}

/// 引擎线程：首次使用时建泵线程（进程级一次）。
fn ensure_pump() {
    let need = {
        let rx = CMD_RX.lock().map(|r| r.is_none()).unwrap_or(false);
        let tx = CMD_TX.lock().map(|t| t.is_none()).unwrap_or(false);
        rx && tx
    };
    if !need {
        return;
    }
    let (tx, rx) = mpsc::channel::<Cmd>();
    if let (Ok(mut t), Ok(mut r)) = (CMD_TX.lock(), CMD_RX.lock()) {
        if t.is_none() && r.is_none() {
            *t = Some(tx);
            *r = Some(rx);
            let _ = thread::Builder::new()
                .name("rst-tray-wheel".into())
                .spawn(pump_loop);
        }
    }
}

/// 泵线程主循环：注册窗口类、建隐藏窗口，按命令装/摘钩子，泵消息。
fn pump_loop() {
    // SAFETY: 常规窗口注册与创建。
    unsafe {
        let hinstance = HINSTANCE(
            GetModuleHandleW(None).map(|h| h.0).unwrap_or(std::ptr::null_mut()),
        );
        let class = WNDCLASSW {
            lpfnWndProc: Some(pump_proc),
            hInstance: hinstance,
            lpszClassName: PUMP_CLASS,
            ..Default::default()
        };
        RegisterClassW(&class);
        let _hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PUMP_CLASS,
            w!(""),
            WINDOW_STYLE(0),
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            0,
            0,
            None,
            Some(HMENU::default()),
            Some(hinstance),
            None,
        );
    }
    loop {
        while let Ok(cmd) = rx_cmd() {
            match cmd {
                Cmd::Enable(epoch) => attach(epoch),
                Cmd::Disable => detach(),
            }
        }
        // SAFETY: 零初始化的 MSG 是合法的空消息结构。
        let mut msg = unsafe { std::mem::zeroed::<MSG>() };
        // 泵掉已到的消息（含 WM_RST_REFRESH 与钩子投递）。
        // SAFETY: 标准消息泵；msg 是本地零初始化结构。
        unsafe {
            while PeekMessageW(&mut msg, None, 0, 0, PEEK_MESSAGE_REMOVE_TYPE(PM_REMOVE.0)).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        // 等到「有消息」或「有命令」二者之一，不忙等。低级钩子回调由
        // 系统在本线程进入消息等待时投递，所以必须用消息感知的等待。
        // SAFETY: 一个有效的事件句柄。
        unsafe {
            let _ = MsgWaitForMultipleObjects(Some(&[cmd_event()]), false, INFINITE,
                QS_ALLINPUT | QS_ALLPOSTMESSAGE);
            if WaitForSingleObject(cmd_event(), 0) == WAIT_OBJECT_0 {
                let _ = ResetEvent(cmd_event());
            }
        }
    }
}

fn rx_cmd() -> Result<Cmd, ()> {
    let rx = CMD_RX.lock().map_err(|_| ())?;
    rx.as_ref().ok_or(())?.try_recv().map_err(|_| ())
}

/// 泵线程：装钩子 + 缓存一次图标矩形。
fn attach(epoch: u64) {

    CURRENT_EPOCH.with(|e| e.set(epoch));
    refresh_rect();
    log::info!("wheel: icon frame {:?}", WATCH.get().map(|x| (x.left, x.top, x.right, x.bottom)));
    // 图标可能还没显示（app 启动早期就开了滚轮）：矩形查不到时用一个
    // 短定时器重试，查到就停。钩子在矩形未知时会放行所有滚轮，没有这
    // 个重试它就永远等不到自愈的机会。
    if WATCH.get().is_none() {
        arm_retry();
    }
    if HOOK.with(|h| h.get().0.is_null()) {
        // SAFETY: 钩子回调在本线程的消息循环上投递；窗口已建好。
        let hook = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), None, 0) };
        match &hook {
            Ok(_) => log::info!("wheel: hook installed"),
            Err(e) => log::warn!("wheel: hook not installed: {e:?}"),
        }
        if let Ok(hook) = hook {
            HOOK.with(|h| h.set(hook));
        }
    }
}

/// 泵线程：摘钩子、清状态。
fn detach() {
    CURRENT_EPOCH.with(|e| e.set(0));
    let hook = HOOK.with(|h| h.replace(HHOOK(std::ptr::null_mut())));
    if !hook.0.is_null() {
        // SAFETY: attach 装上的钩子，已不再使用。
        let _ = unsafe { UnhookWindowsHookEx(hook) };
    }
    WATCH.set(None);
    LAST_REFRESH.set(None);
    disarm_retry();
}

/// 泵线程：向 shell 重查图标矩形并缓存（跨进程调用，绝不在钩子回调里做）。
fn refresh_rect() {
    let Some(hwnd) = find_nsh_host() else {
        WATCH.set(None);
        return;
    };
    let id = NOTIFYICONIDENTIFIER {
        cbSize: std::mem::size_of::<NOTIFYICONIDENTIFIER>() as u32,
        hWnd: HWND(hwnd as *mut _),
        uID: NSH_TRAY_UID,
        ..Default::default()
    };
    // SAFETY: id 是完整结构体；rect 由 shell 填。
    match unsafe { Shell_NotifyIconGetRect(&id) } {
        Ok(rect) => {
            WATCH.set(Some(Watch {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
            }));
            disarm_retry();
        }
        Err(_) => {
            WATCH.set(None);
            arm_retry();
        }
    }
}

/// 进程内找 nsh 的托盘宿主窗口：类名 NshWindow（window.rs `const CLASS`）
/// 的第一个窗口。单应用进程里即为目标；找不到（面板应用还没窗口）返回
/// None，之后随 miss 重查愈合。
fn find_nsh_host() -> Option<isize> {
    // SAFETY: 类名常量。
    let hwnd = unsafe { FindWindowW(PUMP_NSH_CLASS, None) }.ok()?;
    Some(hwnd.0 as isize)
}

const PUMP_NSH_CLASS: PCWSTR = w!("NshWindow");

/// 钩子回调（指针关键路径）：读快照、比矩形、入队或放行。
unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 || wparam.0 as u32 != WM_MOUSEWHEEL {
        // SAFETY: 原样放行。
        return unsafe { CallNextHookEx(None, code, wparam, lparam) };
    }
    let Some(watch) = WATCH.get() else {
        // 矩形还未知：让泵线程去查（节流），这一下放行。
        ask_refresh();
        // SAFETY: as above.
        return unsafe { CallNextHookEx(None, code, wparam, lparam) };
    };
    // SAFETY: 低级鼠标钩子的 lparam 是 MSLLHOOKSTRUCT。
    let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
    let (x, y) = (info.pt.x, info.pt.y);
    if x >= watch.left && x < watch.right && y >= watch.top && y < watch.bottom {
        // 命中：原始 delta（高 16 位的有符号 WHEEL_DELTA 计数）交给引擎。
        let raw = ((info.mouseData >> 16) as u16) as i16;
        let epoch = CURRENT_EPOCH.get();
        hub().push(epoch, raw);
        // 吞掉：不让图标下的内容滚动。
        LRESULT(1)
    } else {
        // miss：节流请求泵线程重查（跨进程调用绝不在钩子回调里做）。
        ask_refresh();
        // SAFETY: 原样放行。
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }
}

/// 泵窗口过程：WM_RST_REFRESH → 重查矩形（泵线程，不占钩子路径）。
unsafe extern "system" fn pump_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if PUMP_HWND.get() == 0 {
        PUMP_HWND.set(hwnd.0 as isize);
    }
    if msg == WM_RST_REFRESH {
        refresh_rect();
        return LRESULT(0);
    }
    if msg == WM_TIMER && wparam.0 == RETRY_TIMER {
        refresh_rect();
        return LRESULT(0);
    }
    // SAFETY: 默认处理。
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// 钩子线程：请泵线程重查矩形（节流）。跨进程调用绝不在钩子回调里做。
fn ask_refresh() {
    let due = LAST_REFRESH.get().is_none_or(|t| t.elapsed() >= REFRESH_IDLE);
    if !due {
        return;
    }
    LAST_REFRESH.set(Some(Instant::now()));
    let hwnd = PUMP_HWND.get();
    if hwnd != 0 {
        // SAFETY: post 到我们自己的活窗口。
        let _ = unsafe {
            PostMessageW(
                Some(HWND(hwnd as *mut _)),
                WM_RST_REFRESH,
                WPARAM(0),
                LPARAM(0),
            )
        };
    }
}

/// 泵线程：矩形未知时用短定时器反复重试（图标可能还没显示）。
fn arm_retry() {
    let hwnd = PUMP_HWND.get();
    if hwnd != 0 {
        // SAFETY: 在泵窗口上设定时器，回调是 WM_TIMER。
        unsafe {
            SetTimer(Some(HWND(hwnd as *mut _)), RETRY_TIMER, RETRY_MS, None);
        }
    }
}

/// 泵线程：矩形查到了，停掉重试。
fn disarm_retry() {
    let hwnd = PUMP_HWND.get();
    if hwnd != 0 {
        // SAFETY: 停掉 arm_retry 设的定时器。
        unsafe {
            let _ = KillTimer(Some(HWND(hwnd as *mut _)), RETRY_TIMER);
        }
    }
}

/// 引擎侧任务用的：把原始计数换成格数（f64，高分辨率滚轮保留分数）。
pub(crate) fn notches(raw: i16) -> f64 {
    f64::from(raw) / ONE_NOTCH
}

#[cfg(test)]
mod tests {
    use super::notches;

    #[test]
    fn raw_counts_become_notches_and_fractions() {
        assert_eq!(notches(120), 1.0);
        assert_eq!(notches(-120), -1.0);
        assert_eq!(notches(240), 2.0);
        // 高分辨率滚轮的三分之一格：保留，不取整。
        assert!((notches(40) - 1.0 / 3.0).abs() < 1e-9);
        assert!((notches(-40) + 1.0 / 3.0).abs() < 1e-9);
    }
}