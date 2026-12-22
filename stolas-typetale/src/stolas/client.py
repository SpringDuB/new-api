"""HTTPS connections to the public Stolas API and anonymous artifact downloads."""

import ipaddress
import json
import re
import socket
import time
from urllib.parse import urljoin, urlsplit

import requests

SITE = "https://stolas.cc"
MIB = 1024 * 1024


class Problem(Exception):
    """Only messages safe to show in TypeTale."""


class NetworkError(Problem):
    def __init__(self, message, status=0):
        self.status = status
        super().__init__(message)


def public_url(url):
    if not isinstance(url, str) or len(url) > 16384 or re.search(r"[\x00-\x20\\]", url):
        raise Problem("素材地址无效。")
    try:
        parts = urlsplit(url)
        if (
            parts.scheme != "https"
            or not parts.hostname
            or parts.username is not None
            or parts.port not in (None, 443)
            or parts.fragment
        ):
            raise Problem("素材需要公网 HTTPS 链接。")
        addresses = socket.getaddrinfo(parts.hostname, 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(addr[4][0]).is_global for addr in addresses):
            raise Problem("素材地址必须是公网地址。")
    except (ValueError, OSError, UnicodeError):
        raise Problem("无法解析素材地址，请检查链接及网络。") from None
    return url


def _check(response):
    status = response.status_code
    if 200 <= status < 300:
        return
    hint = {
        400: "请核对所选模型的参数、素材要求和内容限制。",
        401: "API Key 无效或已过期，请重新连接。",
        402: "请检查主站余额和令牌额度。",
        403: "请检查令牌可用分组、模型权限和额度。",
        404: "模型、任务或资源不存在，可能已过期。",
        409: "文件尚未就绪，请稍后取回。",
        410: "主站资源已过期。",
        413: "参考素材过大，请压缩后重试。",
        429: "请求过于频繁或额度不足，请检查并发设置和主站额度。",
    }.get(status, "主站或文件服务暂时不可用，请稍后查询任务。")
    rid = response.headers.get("X-Oneapi-Request-Id", "")
    if re.fullmatch(r"[A-Za-z0-9_-]{6,96}", rid) and "sk-" not in rid:
        hint += " 请求编号 " + rid
    raise NetworkError(f"HTTP {status} · {hint}", status)


class Client:
    def __init__(self, key):
        self._key = key
        self.session = requests.Session()
        self.session.trust_env = False  # no .netrc credentials or inherited proxy auth on downloads
        self.session.headers.update({"User-Agent": "StolasAI-TypeTale/1.0", "Accept-Encoding": "identity"})

    def close(self):
        self.session.close()

    def _request(self, method, url, *, auth, timeout, **kwargs):
        headers = {}
        if auth:
            if not self._key or not url.startswith(SITE + "/v1/"):
                raise Problem("请先连接 Stolas 主站。")
            headers["Authorization"] = "Bearer " + self._key
        self.session.cookies.clear()
        return self.session.request(
            method,
            url,
            headers=headers,
            allow_redirects=False,
            stream=True,
            timeout=(min(10, timeout), timeout),
            **kwargs,
        )

    def api(self, path, *, timeout=20, body=None, files=None):
        """One HTTP attempt. In particular a paid POST is never replayed or redirected."""
        if not path.startswith("/v1/") and path != "/api/pricing":
            raise Problem("主站接口无效。")
        method = "GET" if body is None else "POST"
        payload = {"data": body, "files": files} if files else {"json": body}
        limit = 96 * MIB if path.startswith("/v1/images/") else 8 * MIB
        deadline = time.monotonic() + timeout
        try:
            with self._request(
                method, SITE + path, auth=path != "/api/pricing", timeout=timeout, **payload
            ) as response:
                _check(response)
                data = bytearray()
                for chunk in response.iter_content(128 * 1024):
                    if time.monotonic() > deadline:
                        raise NetworkError("主站响应超时。")
                    if len(data) + len(chunk) > limit:
                        raise Problem("主站响应过大。")
                    data.extend(chunk)
                result = json.loads(data)
        except requests.RequestException:
            raise NetworkError("主站连接中断或超时，请检查网络。") from None
        except (ValueError, UnicodeError):
            raise Problem("主站没有返回可读的 JSON 数据。") from None
        if not isinstance(result, dict) or result.get("success") is False:
            raise Problem("主站未接受请求，请检查令牌权限和模型设置。")
        return result

    def download(self, url, output, *, limit, timeout, authenticated=False):
        """Only the constructed /videos/{id}/content request can carry authorization."""
        deadline = time.monotonic() + timeout
        try:
            for _ in range(5):
                if not authenticated:
                    public_url(url)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise Problem("文件下载超时。")
                with self._request("GET", url, auth=authenticated, timeout=min(60, remaining)) as response:
                    if response.is_redirect:
                        url = urljoin(url, response.headers["Location"])
                        authenticated = False
                        continue
                    _check(response)
                    length = int(response.headers.get("Content-Length", 0))
                    if length > limit or response.status_code != 200:
                        raise Problem("文件过大或仅返回了部分内容。")
                    written = 0
                    for chunk in response.iter_content(256 * 1024):
                        if time.monotonic() > deadline:
                            raise Problem("文件下载超时。")
                        written += len(chunk)
                        if written > limit:
                            raise Problem("生成文件超过下载限制。")
                        output.write(chunk)
                    if not written or (
                        length and written != length and not response.headers.get("Content-Encoding")
                    ):
                        raise Problem("下载内容不完整，请稍后取回。")
                    return
            raise Problem("下载跳转次数过多。")
        except (requests.RequestException, ValueError):
            raise NetworkError("文件下载中断，请稍后取回。") from None
