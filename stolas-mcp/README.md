# Stolas Studio MCP

这是在用户电脑上运行的 **stdio MCP Server**，不是主站的模型渠道插件。智能体通过它操作个人画布和创作任务；推理、权限校验、扣费、素材存储和短剧调度仍在服务端。不要在 MCP 配置里填写主站密码、API Key 或浏览器 Cookie。

## 从 npm 安装

需要 Node.js 22.19+ 和本机的 Codex 或 Claude Code 命令行，运行时不需要 Bun。npm 包名为 `stolas-studio-mcp`，客户端内的服务器名仍为 `stolas`。请先打开主站「连接智能体」核对安装来源。只有主站已确认对应 npm 版本时才使用下面的命令；若页面提供 `.tgz`，请直接复制页面上的命令，不要另找同名包。

```sh
# Codex
codex mcp add stolas -- npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@0.1.0
npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@0.1.0 install-skills --client codex

# Claude Code
claude mcp add --transport stdio --scope user stolas -- npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@0.1.0
npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@0.1.0 install-skills --client claude
```

Windows 注册命令中的 `-- npx` 改为 `-- cmd /d /c npx`。安装 Skills 的命令不变。短剧制作需要给注册和安装两条命令都追加 `--drama`。已有旧注册时先运行 `codex mcp remove stolas` 或 `claude mcp remove --scope user stolas`，再重新注册，这不会删除已有 Skills。

推荐从主站登录后进入「无限画布 → 连接智能体」（`/agents`）。选择 Codex 或 Claude Code，核对 Windows 选项，按需开启短剧或本地素材。先复制注册命令到本机终端执行，再按需运行 Skills 安装命令。重启客户端，发送页面上的登录示例，按提示回到系统浏览器授权。不要从陌生站点复制可执行命令。

主站在构建时核对 npm 官方仓库的包名、版本和 SHA-512 完整性。验证通过后直接从 npm 安装，否则使用同次构建的 `/stolas/mcp/stolas-mcp-<版本>.tgz`。维护者应使用 `npm pack --json` 生成待发布文件并将 `integrity` 固定在 `web/rsbuild.config.ts`，发布同一份 `.tgz` 后重新构建主站。自部署用户可将 `--origin https://canvas.example.com` 追加到注册命令，指向已配置主站登录桥接的可信画布服务。不要用新内容覆盖已发布的旧包地址。页面开关只改变新命令，不修改现有客户端。

### 从源码运行

从源码构建时在此目录执行 `bun install --frozen-lockfile`、`bun run test`。下列命令在本目录的 PowerShell 中执行；选择所用的客户端即可。保留构建目录和依赖。macOS / Linux 可把 `$entry` 换为 `"$PWD/dist/cli.js"`。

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

从源码安装时执行 `node dist/cli.js install-skills --client codex` 或 `node dist/cli.js install-skills --client claude --drama`。分别写入当前用户的 `~/.agents/skills` 和 `~/.claude/skills`。

再次运行同一条安装命令即可更新。安装器先准备新版，再将同名旧目录（包括自定义文件）整体移入 `~/.agents/stolas-skill-backups/<时间戳>-<随机串>/` 或 `~/.claude/stolas-skill-backups/<时间戳>-<随机串>/`，并在终端输出路径。每次升级单独保留，不把备份放进 Skills 扫描目录。不会改动其他 Skill，也不会在未指定 `--drama` 时更新或删除已有短剧 Skill。遇到符号链接、目录联接或同名普通文件会停止，避免写入其他位置。

如需恢复，退出智能体，先移走对应的新目录，将备份中的同名目录放回 `skills` 后重启。移除 MCP 或关闭短剧选项不会删除已有 Skill。备份可能含私人修改，请自行妥善保管。

## 配置与执行已保存的节点

`canvas_get_node_config` 读取图片、视频、音频节点公开的生成合同、引用和当前任务。`canvas_set_node_config` 使用 `revision` 和 `requestId` 局部更新模型、提示词和 `options`，不提交任务。先核对每项费用并取得确认，再传最新 `snapshotHash`、唯一 `requestId`、`confirmed: true`：`canvas_run_node` 原位执行空闲节点；`canvas_run_selection` 还需实时授权和 `canvas_selection` 返回的完全一致的选区；`canvas_run_workflow` 按指定 `nodeIds` 的依赖拓扑顺序逐步执行。每批 1–20 个目标，范围外的参考素材必须已就绪，不隐式追加生成。`canvas_retry_node` 需绑定的 `failedTaskId`、再次确认和新的请求 ID。

`get_task` 传原 `requestId` 查批次的 `order`、`steps`、`notSubmitted`，传 `taskId` 查单项。批次逐项按原有授权限额检查，前面已提交的任务不会因后续失败而撤销。失败、内容变化、授权失效、预算不足或调度服务重启时不再提交后续步骤；请先核实已执行的部分，切勿盲目重跑。

## 从对话开始

1. 说「用 Stolas Studio MCP 连接，不要用浏览器代替工具」。`stolas_login` 将打开系统浏览器。付费金额上限按本次连接的主站积分填写：默认 0，留空或 0 禁止付费，-1 不限额，正数最多六位小数。回到客户端用 `stolas_status` 检查连接，`account_info` 返回钱包、`budget` 和 `remainingBudget`。
2. 说「列出可用图片模型及价格，先不要生成」。正数限额要求主站和画布均升级，且 `list_models` 返回该模型的 `budgetReservation`。按任务费用上界（计量型按平台允许的最大用量）占用本次授权，不代表钱包实际扣款。入队后即使失败或实际费用较低也不自动返还有风险的额度。动态价格无法确认上界时拒绝提交。用户确认后调用 `generate`，用 `get_task` 查询结果。超时先按原 `requestId` 查询；相同请求重放不重复预占。
3. 说「在《雨夜》里从素材库找一张车站图，绑定到空节点并排版，先不生图」。用 `canvas_list/read/create/edit` 处理个人画布，`asset_list` 查素材，`canvas_attach_resource` 直接复用资源。`canvas_update_node` 调参，`canvas_auto_layout` 排版，`canvas_group` 分组或解组。用当前 `revision` 和唯一 `requestId` 提交，冲突就重读。确认后可用 `canvas_delete_nodes`、`canvas_delete_connections` 删除。`canvas_history` 查快照、撤销或恢复。媒体生成另用最新 `snapshotHash`。
4. `canvas_screenshot` 返回已保存画布的编号预览，`canvas_export` 返回画布或工作流 JSON，均无需网页。开启共享并在授权浏览器显示目标画布后，`canvas_selection` 读取最近选区（45 秒有效），`canvas_select_nodes` 和 `canvas_viewport` 向页面排队发送选区或视角指令（15 秒有效），不会接管鼠标。
5. 短剧模式下可用 `drama_create` 创建草稿、`drama_list/read/canvas` 查找进度与精修画布。只有不限额且用户明确同意时才可 `drama_start`；有限额度请在精修画布逐镜生成。`drama_pause` 暂停后续调度。已提交的任务不会因退出 MCP 自动取消。

例如：「在刚创建的短剧下新建《第一集分镜》精修画布，排入三个文字节点，先不生图。」`drama_canvas_create` 会创建真正关联该作品的画布；可继续用 `canvas_edit`、`generate` 在里面制作。若需要复用已有画布，先用 `drama_canvas` 查找。

## 退出与撤销

`stolas_logout` 撤销当前授权。也可从「连接智能体 → 管理授权」进入 Canvas 的 `/mcp/connect`，用 `account_info` 返回的 `connectionId` 核对并撤销单条授权，或撤销当前账号所有本地授权。清单只表示尚未过期的授权，不代表设备在线。查看和单独撤销需要最近 10 分钟内的主站登录。每个 MCP 进程单独连接，凭据只存在内存中，最长一小时。重启、授权过期、退出原画布会话或主站身份失效后需重新连接。登录使用系统浏览器和临时 `127.0.0.1` 端口，请勿转发回调链接。只批准自己刚刚发起的请求。
