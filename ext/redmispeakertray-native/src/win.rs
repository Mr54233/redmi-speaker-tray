//! 最小 Win32 FFI：setupapi / hid / kernel32，只声明本项目用到的函数。

#![allow(non_snake_case, non_camel_case_types, dead_code)]

use std::ffi::c_void;

pub type HANDLE = *mut c_void;
pub type HWND = *mut c_void;

#[repr(C)]
pub struct POINT { pub x: i32, pub y: i32 }
pub type BOOL = i32;
pub type DWORD = u32;
pub type ULONG = u32;
pub type USHORT = u16;

pub const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
pub const GENERIC_READ: DWORD = 0x8000_0000;
pub const GENERIC_WRITE: DWORD = 0x4000_0000;
pub const FILE_SHARE_READ: DWORD = 0x0000_0001;
pub const FILE_SHARE_WRITE: DWORD = 0x0000_0002;
pub const OPEN_EXISTING: DWORD = 3;
pub const DIGCF_PRESENT: DWORD = 0x02;
pub const DIGCF_DEVICEINTERFACE: DWORD = 0x10;

// CTL_CODE(FILE_DEVICE_KEYBOARD=0x0B, fn, METHOD_IN_DIRECT=1 / METHOD_OUT_DIRECT=2, FILE_ANY_ACCESS)
pub const IOCTL_HID_SET_OUTPUT_REPORT: DWORD = (0x0B << 16) | (101 << 2) | 1; // 0x000B0195
pub const IOCTL_HID_GET_INPUT_REPORT: DWORD = (0x0B << 16) | (104 << 2) | 2; // 0x000B01A2

#[repr(C)]
pub struct GUID { pub Data1: u32, pub Data2: u16, pub Data3: u16, pub Data4: [u8; 8] }

#[repr(C)]
pub struct HIDD_ATTRIBUTES { pub Size: DWORD, pub VendorID: USHORT, pub ProductID: USHORT, pub VersionNumber: USHORT }

#[repr(C)]
pub struct HIDP_CAPS {
    pub Usage: USHORT, pub UsagePage: USHORT,
    pub InputReportByteLength: USHORT, pub OutputReportByteLength: USHORT, pub FeatureReportByteLength: USHORT,
    pub Reserved: [USHORT; 17],
    pub NumberLinkCollectionNodes: USHORT, pub NumberInputButtonCaps: USHORT, pub NumberInputValueCaps: USHORT,
    pub NumberInputDataIndices: USHORT, pub NumberOutputButtonCaps: USHORT, pub NumberOutputValueCaps: USHORT,
    pub NumberOutputDataIndices: USHORT, pub NumberFeatureButtonCaps: USHORT, pub NumberFeatureValueCaps: USHORT,
    pub NumberFeatureDataIndices: USHORT,
}

#[repr(C)]
pub struct SP_DEVICE_INTERFACE_DATA { pub cbSize: DWORD, pub InterfaceClassGuid: GUID, pub Flags: DWORD, pub Reserved: usize }

#[link(name = "hid")]
unsafe extern "system" {
    pub fn HidD_GetHidGuid(hidGuid: *mut GUID);
    pub fn HidD_GetAttributes(h: HANDLE, a: *mut HIDD_ATTRIBUTES) -> BOOL;
    pub fn HidD_GetPreparsedData(h: HANDLE, pp: *mut HANDLE) -> BOOL;
    pub fn HidD_FreePreparsedData(pp: HANDLE) -> BOOL;
    pub fn HidP_GetCaps(pp: HANDLE, caps: *mut HIDP_CAPS) -> ULONG;
}

#[link(name = "setupapi")]
unsafe extern "system" {
    pub fn SetupDiGetClassDevsW(classGuid: *const GUID, enumerator: *const u16, hwnd: HANDLE, flags: DWORD) -> HANDLE;
    pub fn SetupDiEnumDeviceInterfaces(set: HANDLE, dev: HANDLE, classGuid: *const GUID, index: DWORD, data: *mut SP_DEVICE_INTERFACE_DATA) -> BOOL;
    pub fn SetupDiGetDeviceInterfaceDetailW(set: HANDLE, data: *const SP_DEVICE_INTERFACE_DATA, detail: *mut c_void, size: DWORD, required: *mut DWORD, dev: HANDLE) -> BOOL;
    pub fn SetupDiDestroyDeviceInfoList(set: HANDLE) -> BOOL;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    pub fn CreateFileW(name: *const u16, access: DWORD, share: DWORD, sa: *mut c_void, disp: DWORD, flags: DWORD, tmpl: HANDLE) -> HANDLE;
    pub fn CloseHandle(h: HANDLE) -> BOOL;
    pub fn DeviceIoControl(h: HANDLE, code: DWORD, inBuf: *mut c_void, inSize: DWORD, outBuf: *mut c_void, outSize: DWORD, returned: *mut DWORD, ov: *mut c_void) -> BOOL;
    pub fn GetLastError() -> DWORD;
}

/// Windows 宽字符串（以 NUL 结尾）。
pub fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() }

/// 读 NUL 结尾的宽字符串。
pub unsafe fn from_wide(p: *const u16) -> String {
    let mut n = 0usize;
    while *p.add(n) != 0 { n += 1; }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
}

pub unsafe fn last_error() -> DWORD { GetLastError() }