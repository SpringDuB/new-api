# Stolas AI 字字动画插件

两款独立的 Windows 生成插件均使用 [Stolas 主站](https://stolas.cc)。有一款就可以使用，安装两款后共用当前 Windows 用户的主站凭据。模型和生成参数分别保存。

| 插件 | 解压到字字动画的用户插件目录 | 用法 |
| --- | --- | --- |
| Stolas AI 图片插件 | `image_plugins/stolas_ai_image/` | 文生图、参考图和多图编辑。可按模型选比例、分辨率、画质 |
| Stolas AI 视频插件 | `video_plugins/stolas_ai_video/` | 文生视频、首尾帧或多媒体参考。可选固定秒数或跟随分镜 |

## 开始使用

从主站「字字动画插件」下载合集后，按包内的 [安装与使用.md](安装与使用.md) 操作。合集已包含 `image_plugins` 和 `video_plugins` 两个目录，可一次解压到字字动画的 `_internal/user_resources/plugins/` 下。以下步骤也适用于单独安装。

1. 将对应的 ZIP 解压到 `image_plugins` 或 `video_plugins` 下。ZIP 已含插件名文件夹，确保其中能直接看到 `main.py`。本次验证的 Windows 版用户插件根目录是字字动画安装目录下的 `_internal/user_resources/plugins/`。升级时保留现有 `config.json`。
2. 完全退出并重启字字动画。打开作品，在「图片模型管理」或「视频模型管理」的「自定义插件」页选择对应插件。
3. 点击「连接主站」，将主站生成的 `sk-` 开头的 API Key 粘贴到 Windows 安全窗口的**密码框**。请勿输入网站登录密码。首次验证会获取令牌模型列表和主站公开目录。若另一款插件已打开，点「刷新模型」。
4. 选择模型和规格。插件优先列出可上传本地参考图的模型。编辑分镜后点击生成，主站按令牌、模型和实际用量结算。更换令牌后请重新选择模型。配置变更仅应用于新任务。
5. 批量任务由字字动画拆分。每次调用保存一个结果，插件会把通过格式与解码检查的文件写到原作品目录。图片与视频可以使用相同的分镜、轮次和槽位。

## 模型和素材

模型列表根据 `GET /v1/models` 和公开 `GET /api/pricing` 筛选。目录在内存中缓存 5 分钟，刷新时重新获取。选项以当前令牌的权限、模型规格和已适配的协议为准。部分旧模型的主站目录和仓库默认适配器存在差异，已限制不兼容的参数组合，见 [catalog.py](src/stolas/catalog.py)。

- 图片可从 `gpt-image-2` 或 `ac-seedream-5-0-lite` 开始。文生图默认同步，可在「高级设置」改用主站异步任务。带参考图时走同步编辑接口。负面提示词作为避免事项附加在正文末尾。
- 视频可用 `sd25-full-per-video` 接收本地图片、视频和音频。需要首尾帧时可选支持该能力的豆包 Seedance 模型。尾帧须搭配首帧，首尾帧和普通参考素材分开使用。「跟随分镜」将时长向上取整到秒，超出支持范围时会提示选择固定时长。
- 本地素材支持 PNG、JPEG、静态 WebP、MP4、MOV、MP3 和 WAV，合计最多 64 MiB。实际数量、类型和时长还受模型及字字动画模型族限制。只接受公网链接的模型无法直接使用本地素材。插件不会借助第三方图床上传素材。
- 有些模型仅在部分令牌下可用。列表中的模型示例和规格可能随主站更新。

## 任务中断与恢复

- 提交前先保存本机记录。已收到任务编号的异步任务可在「待取回」中查询并取回，或者用原参数、原素材和原槽位继续。手动取回后在字字动画使用「找回未记录的生成结果」归入分镜。
- 对于同步生成或未收到任务编号的请求，请先在主站核对任务和扣费情况。插件不会自动重发结果不明的生成请求。确认后可以移除记录。移除本地记录不会取消主站任务。
- 记录放在 `%LOCALAPPDATA%\Stolas\TypeTale\` 下，按插件和密钥指纹隔离，含原作品输出路径、模型、任务编号、时间及请求摘要。没有原文提示词、参考文件内容或密钥。换回原密钥可以查看相应的待取回任务。卸载前应先核对这些记录。
- 「断开」清除两款插件共用的 Windows 凭据。要撤销密钥，请到主站操作。卸载时退出字字动画，移除对应的 `stolas_ai_image` 或 `stolas_ai_video` 文件夹即可。

## 构建与验证

本机字字动画内置的 Python 3.12 提供 requests、Pillow、pywin32、OpenCV 和 mutagen。安装包内置界面与 i18next，运行时使用宿主的 PluginSDK。仓库的 PasswordInput 和 UpstreamModelSelection 依赖 React 组件环境，字字动画的独立 iframe 由 PluginSDK 提供控件样式和通信。密钥通过 Windows 原生对话框输入。

在仓库根目录执行以下 PowerShell 命令。构建需要已安装 `web/` 的依赖，UI 测试还需要 puppeteer-core 和本机 Chromium 浏览器。

```powershell
$runtime = Join-Path $env:USERPROFILE 'Downloads\字字动画\_internal'
$python = Join-Path $runtime 'python-3.12\python.exe'
& $python -B .\stolas-typetale\build.py
& $python -B .\stolas-typetale\tests\test_plugins.py -v
$env:NODE_PATH = (Resolve-Path -LiteralPath '.\stolas-motion\node_modules').Path
node .\stolas-typetale\tests\ui.mjs $runtime 'C:\Program Files\Google\Chrome\Application\chrome.exe'
```

两个单独安装包和一个合集输出到 `dist/`。发布新版本时更新 `build.py` 中的 `VERSION`，执行 `& $python -B .\stolas-typetale\build.py --release`。将 `web/public/stolas/typetale/` 下的版本化 ZIP 与 `web/src/features/typetale/release.json` 一起提交。主站直接分发已验证的合集，前端构建无需安装 Python。

Python 测试对照两个单独安装包检查合集，并以模拟 HTTP 响应验证请求、素材排序、时长、去重、断点取回、失败与文件回写。Windows 凭据读写测试使用临时目标和虚构值，退出时删除测试凭据。UI 测试使用宿主 SDK 和模拟宿主消息进行交互。生成测试未使用真实付费令牌。

## 凭据和传输

密钥通过主站模型查询验证后，存入 Windows 凭据管理器的 `Stolas/TypeTale/stolas.cc/v1`。宿主配置只存密钥指纹和生成选项。请只安装可信的本地插件，同一 Windows 用户运行的其他进程也可能访问该用户的通用凭据。请求只向主站 `/v1/` 发送授权头，公开目录、外部结果地址和下载跳转均不携带该头。

核对了 [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/releases/tag/v5.0.0_release) 的 V12.2.1、V12.3.2、V13.3.1、V14.2.1 和 V16.2.5，参考 [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)、[Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)、[Secrets Management](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) 和 [REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)。已测试 TLS 降级拒绝、跨站跳转不转发密钥、过期或切换密钥、错误脱敏、取消输入和重复提交保护。尚未进行完整的 ASVS 审计。

两款插件的 v1.0.0 版本均已由使用者在字字动画中跑通真实生成流程。
