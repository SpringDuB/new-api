"""A shared Windows credential. The web pane and the host parameter store never see the key."""

import ctypes
import hashlib
import re
from ctypes import wintypes

from .client import Problem

TARGET = "Stolas/TypeTale/stolas.cc/v1"


class _CredentialDialog(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD),
        ("parent", wintypes.HWND),
        ("message", wintypes.LPCWSTR),
        ("caption", wintypes.LPCWSTR),
        ("banner", wintypes.HBITMAP),
    ]


def _vault():
    try:
        import pywintypes  # Load the pywintypes DLL before win32cred in embedded Python.
        import win32cred

        return win32cred, pywintypes.error
    except (ImportError, OSError):
        raise Problem("无法使用 Windows 凭据管理器，请使用包含 pywin32 的字字动画 Windows 版。") from None


def account(key):
    return hashlib.sha256(("stolas-typetale/" + key).encode()).hexdigest()[:24]


def read():
    vault, error = _vault()
    try:
        data = vault.CredRead(TARGET, vault.CRED_TYPE_GENERIC)
        return data["CredentialBlob"].decode("utf-16-le")
    except error as exc:
        if exc.winerror == 1168:
            return ""
        raise Problem("无法读取 Windows 凭据，请重新连接主站。") from None
    except (KeyError, UnicodeError):
        raise Problem("本机凭据格式有误，请重新连接主站。") from None


def prompt():
    vault, _ = _vault()
    # WinDLL releases the GIL while the user interacts with the modal system dialog.
    show = ctypes.WinDLL("credui.dll").CredUIPromptForCredentialsW
    show.argtypes = [
        ctypes.POINTER(_CredentialDialog),
        wintypes.LPCWSTR,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.LPWSTR,
        wintypes.ULONG,
        wintypes.LPWSTR,
        wintypes.ULONG,
        wintypes.LPBOOL,
        wintypes.DWORD,
    ]
    show.restype = wintypes.DWORD
    dialog = _CredentialDialog(
        ctypes.sizeof(_CredentialDialog),
        None,
        "请在密码框粘贴主站 API Key（sk- 开头）。请勿输入登录密码。\n"
        "验证通过后保存在 Windows 凭据管理器，供图片和视频插件共用。",
        "Stolas AI · stolas.cc",
        None,
    )
    user = ctypes.create_unicode_buffer("Stolas API Key", vault.CREDUI_MAX_USERNAME_LENGTH + 1)
    password = ctypes.create_unicode_buffer(vault.CREDUI_MAX_PASSWORD_LENGTH + 1)
    flags = (
        vault.CREDUI_FLAGS_ALWAYS_SHOW_UI
        | vault.CREDUI_FLAGS_GENERIC_CREDENTIALS
        | vault.CREDUI_FLAGS_KEEP_USERNAME
        | vault.CREDUI_FLAGS_DO_NOT_PERSIST
    )
    try:
        status = show(
            ctypes.byref(dialog),
            TARGET,
            None,
            0,
            user,
            len(user),
            password,
            len(password),
            ctypes.byref(wintypes.BOOL(False)),
            flags,
        )
        if status == 1223:
            raise Problem("已取消，原连接保持不变。") from None
        if status:
            raise Problem("无法打开 Windows 凭据窗口。")
        key = password.value.strip()
    finally:
        ctypes.memset(ctypes.addressof(password), 0, ctypes.sizeof(password))
    if not re.fullmatch(r"sk-[\x21-\x7e]{8,253}", key):
        raise Problem("请使用 Stolas 主站创建的 sk- 开头的 API Key。")
    return key


def save(key):
    vault, error = _vault()
    try:
        vault.CredWrite(
            {
                "Type": vault.CRED_TYPE_GENERIC,
                "TargetName": TARGET,
                "UserName": "Stolas API Key",
                "CredentialBlob": key,
                "Persist": vault.CRED_PERSIST_LOCAL_MACHINE,
            }
        )
    except error:
        raise Problem("连接成功，但 Windows 未能保存凭据，原配置未替换。") from None


def forget():
    vault, error = _vault()
    try:
        vault.CredDelete(TARGET, vault.CRED_TYPE_GENERIC)
    except error as exc:
        if exc.winerror != 1168:
            raise Problem("无法清除 Windows 凭据。") from None
