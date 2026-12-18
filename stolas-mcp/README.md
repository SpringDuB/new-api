# Stolas MCP（本地预览版）

这是在用户电脑上运行的 **stdio MCP Server**，不是主站的模型渠道插件。智能体通过它操作个人画布和创作任务；推理、权限校验、扣费、素材存储和短剧调度仍在服务端。不要在 MCP 配置里填写主站密码、API Key 或浏览器 Cookie。

## 试用前提

- 先部署配套的 `orange-canvas` 前后端，配置已有的 Stolas 登录桥接与 HTTPS 公网地址。需要从主站同步图片和视频目录时，开启 `CANVAS_STOLAS_MODEL_CATALOG_SYNC=true`。目前授权保存在一个 Canvas API 进程的内存中，不适合直接部署为无粘性的多副本服务。
- 本机安装 Node.js 22.19+。从源码构建时在此目录执行 `bun install --frozen-lockfile`、`bun run test`。运行不需要 Bun。本包尚未发布到 npm；不要安装同名陌生包。

## 安装到智能体

推荐从主站登录后进入「无限画布 → 连接智能体」（`/agents`）。选择 Codex 或 Claude Code，核对 Windows 选项，按需开启短剧或本地素材。先复制注册命令到本机终端执行，再按需运行 Skills 安装命令。重启客户端，发送页面上的登录示例，按提示回到系统浏览器授权。不要从陌生站点复制可执行命令。

主站 `web/` 的 `bun run dev` 和 `bun run build` 会自动生成 `/stolas/mcp/stolas-mcp-<版本>.tgz`，由主站静态资源提供，不需要发布到 npm。部署时须允许未登录的客户端通过 HTTPS 获取该路径（不能重定向到登录页）；首次使用 `npx` 需要联网下载依赖。升级客户端版本时保留已分发的旧包地址，或让用户按页面提示移除旧注册再重新注册；不要用不同内容覆盖已发布版本。页面开关只改变新命令，不修改现有客户端。

### 从源码运行

下列命令在本目录的 PowerShell 中执行；选择所用的客户端即可。保留构建目录和依赖。macOS / Linux 可把 `$entry` 换为 `"$PWD/dist/cli.js"`。

```powershell
$entry = (Resolve-Path .\dist\cli.js).Path
codex mcp add stolas -- node $entry --drama
claude mcp add --transport stdio --scope user stolas -- node $entry --drama
```

也可在此目录执行 `npm pack`，将生成的 `.tgz` 分给内测用户。用户运行 `npm install -g <压缩包绝对路径>`，再把上述命令的 `node $entry` 换为 `stolas-mcp`。安装依赖需要可访问 npm。其他支持 stdio 的客户端配置 `command: node`、`args: [入口绝对路径, "--drama"]` 即可。将 MCP 运行在浏览器所在的电脑上，而非远程容器或 SSH 主机。

| 可选启动参数 | 效果 |
| --- | --- |
| `--origin https://canvas.example.com` | 改用指定的可信 Canvas HTTPS 根域，默认 `https://canvas.stolas.cc`。不要填主站地址。 |
| `--drama` | 注册短剧工具；去掉并重启 MCP 即关闭。还需平台启用短剧并由用户在浏览器单独授权。 |
| `--local-media` | 在用户主目录下创建 `Stolas/Input` 和 `Stolas/Output`，只从前者上传，向后者下载。不可与自定义目录同时使用。 |
| `--input-dir <绝对目录>` / `--output-dir <绝对目录>` | 分别开启上传、下载。仅使用事先创建的专用素材目录，不要指向用户主目录。仅处理目录第一层的图片、视频和音频文件，下载不覆盖现有文件。 |

## 官方 Skills

`stolas-creation` 负责选模型、确认费用和查任务；`stolas-canvas` 负责个人画布、分镜和参考节点；`stolas-drama` 负责短剧草稿、关联精修画布和制作审批，只有指定 `--drama` 才安装。Skills 是工作流指引，不是授权；即便安装了短剧 Skill，未开启对应 MCP 工具和浏览器权限也不能操作短剧。

从源码安装时执行 `node dist/cli.js install-skills --client codex` 或 `node dist/cli.js install-skills --client claude --drama`。分别写入当前用户的 `~/.agents/skills` 和 `~/.claude/skills`。安装遇到同名目录会跳过，升级时先备份并移走需要更新的目录。停用时只需将对应的 `stolas-*` 目录移出该位置并重启智能体。移除 MCP 或关闭短剧选项不会删除已有 Skill。

## 从对话开始

1. 说「连接 Stolas」。`stolas_login` 将打开浏览器。确认主站账号后授予本次权限。**付费提交默认 0 次**，只在需要生成时增加；共享选区和短剧权限均默认关闭。回到客户端用 `stolas_status` 检查本地连接，`account_info` 查询在线状态、余额和剩余次数。
2. 说「列出可用图片模型及价格，先不要生成」。`list_models` 返回该账号在画布目录实际可用的文本、图片、视频和音频模型，并不是绕过权限的全站模型列表。确认后 `generate` 可独立提交任务，`get_task` 查询结果。若提交超时，先用原 `requestId` 查询，不要换 ID 重发。提交次数按请求尝试扣减，校验失败或重复请求也可能占用一次；同一 ID 和相同参数不会重复创建已保存的生成任务。
3. 说「新建《雨夜》自由画布，排三个镜头文字节点，先给我链接」。`canvas_list/read/create/edit` 支持操作已保存的个人画布，无需一直开着网页。编辑按旧值校验，冲突后重新读取。媒体生成使用 `canvas_read` 的 `snapshotHash` 和参考节点，结果写回画布。文本可先独立生成，再写入文字节点。暂不支持团队画布和删除节点。
4. 开启共享后，可说「读取我在授权浏览器中选中的节点，以此为参考做一张竖版海报」。`canvas_selection` 读取最近共享的选区，超过 45 秒没有更新即失效；先核对画布与选中节点。不会接管鼠标或读取其他标签页。
5. 短剧模式下可说「把这篇小说建成 9:16 短剧草稿，不要开工」。`drama_create` 使用平台推荐设置，媒体默认为手动模式。`drama_list/read/canvas` 用于查找作品、进度及已有精修画布。用户明确同意后才可 `drama_start`；`drama_pause` 暂停后续调度。**一次开工可能触发多次模型扣费，提交次数不是金额上限。** 已经提交的任务不会因退出 MCP 自动取消。

例如：「在刚创建的短剧下新建《第一集分镜》精修画布，排入三个文字节点，先不生图。」`drama_canvas_create` 会创建真正关联该作品的画布；可继续用 `canvas_edit`、`generate` 在里面制作。若需要复用已有画布，先用 `drama_canvas` 查找。

## 退出与撤销

`stolas_logout` 撤销当前授权。也可从「连接智能体 → 管理授权」进入 Canvas 的 `/mcp/connect`，用 `account_info` 返回的 `connectionId` 核对并撤销单条授权，或撤销当前账号所有本地授权。清单只表示尚未过期的授权，不代表设备在线。查看和单独撤销需要最近 10 分钟内的主站登录。每个 MCP 进程单独连接，凭据只存在内存中，最长一小时。重启、授权过期、退出原画布会话或主站身份失效后需重新连接。登录使用系统浏览器和临时 `127.0.0.1` 端口，请勿转发回调链接。只批准自己刚刚发起的请求。
