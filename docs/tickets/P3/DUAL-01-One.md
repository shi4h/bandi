# DUAL-01 · One 多引擎适配与本机验收

**[2026-12-28 · W19 实测](../../55-P4-第三方Codex单窗问答与实测.md)**　下文为原合入时的证据。后续独立宿主复用了实例注册、选择与撤销，在个人主会话得到真实外部回答，普通构建继续预览。

2026-12-28 · [任务卡](DUAL-01.md) · [个人可信电脑决策](../../adr/0012-个人可信电脑与引擎准入.md) · [执行引擎规格](../../specs/04-Agent执行引擎/README.md) · [原双仓实测](../../50-P3-受控项目引擎联调.md)

**开放范围**　普通应用可用本地草稿与受限检测。只有独立宿主能登记当前范围内的执行实例。窗口不能提交账号、报告、命令、地址或工作目录。普通构建没有预授权实例。没有改动数据库、历史记录、窗口请求格式或成员默认值。

## 源码对照和复用

用 `git ls-remote` 核实 [One 的 custom/main](https://github.com/jroell/one/tree/5408ca06ac60e3b230c6dfda047c2f3b51247857) 为 `5408ca06ac60e3b230c6dfda047c2f3b51247857`，按该提交读取源码。根许可为 MIT，版权归 T3 Tools Inc.，已保留[原许可](../../../desktop/providers/one/LICENSE)及构建产物中的声明。

- [接入说明](https://github.com/jroell/one/blob/5408ca06ac60e3b230c6dfda047c2f3b51247857/docs/internals/03_providers.md)规定按实例路由、被动探测、能力不足即限制。对照 `provider-core/server/ProviderAdapter.ts`、`driver.ts` 和 `apps/server/src/provider/ProviderInstanceRegistry.ts`，沿用驱动与实例分离、按实例管理状态和按用途声明能力的边界。
- [身份函数](../../../desktop/providers/one/identity.ts)取自 `packages/provider-core/src/server/driver.ts` 和 `instanceIdentity.ts`，用于实例快照和会话归属分组，班底另加范围。去除展示字段并改用本地类型。[模式解析](../../../desktop/providers/one/sessionConfig.ts)直接使用 `packages/provider-acp/src/server/sessionConfig.ts` 的 `parseSessionModeState`，仅保留新会话所需结构。没有导入账户、历史、MCP、自动更新或工作区环境。
- 核对 `packages/provider-*` 各包清单及 `apps/server/src/provider` 的 Codex、Antigravity 实现。核心包、ACP、ACP Registry、Copilot、Cursor、FX、Kiro、Muse、OpenCode、Pi 和测试包都标为私有。核心依赖 workspace 内的 contracts、shared 和 Effect 4.2.2，ACP 还依赖 diff，部分专用驱动需要厂商 SDK。整套服务同时管理原生进程、凭据和工作区，班底只抽取可独立使用的代码，未新增运行依赖。
- 其余产品沿用[原对照](../../48-P3-双引擎准入与阻塞记录.md#对照与复用)。班底保留确认分工、按次审批、同窗核对和版本验收，适配器没有写入、命令或签收端口。

## 宿主如何接入

[服务](../../../desktop/service.ts)每次启动新建 [ProviderInstances](../../../desktop/providers/registry.ts)。先用 `register` 提供独立配置和端口，再用 `select(scopeId,instanceId,purpose)` 明确选择。通过 `list(scopeId)` 被动查看，`remove` 撤销原实例，`close` 撤销整组。实例按范围和实例号定位。端口、账号及运行目录由宿主分别创建，不能在两个账号之间复用可变对象。每个实例默认只承载一轮。停止跟踪不代表远端已经停止。

| 用途 | 调用路径 | 限制 |
| --- | --- | --- |
| 个人问答 | 草稿覆盖或 Bot 默认值 → [问答实例](../../../desktop/providers/questions.ts) → 核对 → 受理 → 原历史 | `profileRef` 必须与实例号相等。核对绑定选择代次和同批 E01–E04。缺证、超长、不支持选区或换实例时保留草稿。只向传输端发送规则、问题和编号片段 |
| 开发提议与补充 | 确认版单步覆盖或任职默认值 → [项目路由](../../../desktop/providers/project.ts) → 原尝试和控制管道 | [W17 策略](../../../desktop/providers/policy.ts)只接受虚构 Codex 提议。补充须有独立接收能力、原实例、安全暂停与新回合。写入和命令各自审批 |
| 独立复核 | 本人交接 → [核权](../../../desktop/projectReview.ts) → 领取 → [结算](../../../desktop/projectHandoff.ts) | 只允许原连接、原任务、不同任职和指定二版，Antigravity 专用对端复核。错号、撤权或失联不能签收和重发。仅已证实未启动可退预留 |
| 扩展驱动 | [通用 ACP](../../../desktop/providers/acp.ts) 或自己的 `QuestionDriver` → 注册 `question` 端口 | 本轮实现单轮纯文本子集。宿主提供独立空目录、受限管道、超时、关闭及同配置实测。不能由 ACP 模式名推断权限。无自动登录、切换模型、工具回调、原生续跑或通用项目执行 |

[独立问答包](../../../scripts/send-smoke.mjs)示范如何通过编译期注入登记。新驱动可用 `acpQuestions({agentName, modeId, maxBytes, excerpts, inspect, connect})` 构造端口。连接器只接受本轮管道，按 JSON-RPC 帧收发。初始化只声明空客户端能力，要求会话主动报告有效模式和模型。遇到额外配置种类、非文本通知或错会话停止收件。专用 Antigravity 仍使用原 Python 适配器，通用层不添加厂商特例。现有草稿和分工目标仍限 Codex 与 Antigravity，没有把第三方客户端冒充成二者或开放任意命令。

## 本机验证

在独立工作树安装锁定依赖，先执行 `npm run build`。下列结果分开计数，专项与全量有重合。

| 复现入口 | 本轮观察 |
| --- | --- |
| PowerShell 设置 `$env:BANDI_TEST_PYTHON=(Get-Command python).Source` 后执行 `npm test` | 662 项通过，零跳过。含实际 SQLite 受理、原件与任职变化、按次审批、复核和指定版验收，另含 Python 虚构对端 |
| `npm test -- --dual` | 68 项通过。含同驱动两账号、换回原实例、卸载、受限选区、隔离作用域、ACP 分组选项、错误模型、握手期间撤权与迟到答复 |
| `npm run test:project`、`npm run test:window:evidence` | 139 项和 11 项通过。窗口观察最初仍查旧副窗表达式，同步现有单窗观察脚本后重测通过 |
| `npm run smoke:send`、`npm run smoke:task`、`npm run smoke:project`、`npm run smoke:review`、`npm run smoke:dual` | 三档实窗。模拟回包，实际本机审批与操作。写入和命令次数依次为 0/0、1/0、1/1。登录追加到二版，分页不变。重载撤权、重复决定、原件变化、重开验收及普通预览受限均通过 |

**真实客户端，未向外部模型发题**

- `python -B -X utf8 -m scripts.provider_loopback <已核实的本机 codex.exe 绝对路径>` 使用 P1 固定的 0.180.0。传入程序真实路径，目录联接别名会被拒绝。三组本机预检和预置记忆反例通过。实窗受理后经实例路由与真实 app-server 完成一次调用，模型答复由环回端合成，重载后仍对应第 3、5 段，没有再次调用。
- `python -B -X utf8 -m scripts.provider_loopback --agy (Get-Command agy.exe).Source` 在独立 Windows 作业中核验 Antigravity 1.6.4、登录状态、专用定义、ACP 空会话与只读模式，正常闭管。业务提问 0 次，未重做真实二版复核。
- W17 另用 0.180.0-alpha.5.1 做原线程环回预检。候选配置被 `PROFILE` 拒绝，观察到本机四项输入，原策略要求七项。没有放宽模板或启用该配置的真实开发、取消和恢复。旧报告中的真实双仓结果仅属原批次。
- 原调用与预算继续由 `attempts`、`queue_calls` 及原控制器分别记录。通用 ACP 不估算金额，不能将未报告用量当作免费。本轮没有普通项目外发、跨账号共享、自动重试或系统级沙箱结论。
