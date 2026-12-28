# 54 · Windows 单窗版原位换装与验收

2026-12-28 · [WIN-01](tickets/P4/WIN-01.md) · [验证记录](09-验证记录与样例.md) · [前一版记录](53-P4-Windows实装与同窗复验.md) · [阶段补测](52-P4-验收场景与补测清单.md)

**历史记录**　本文记录的单窗版 Bandi W19 Trial 0.1.0（`c0580c103a9f`）已卸载。开始菜单“班底 W19 实窗试用”现已切到 [W19 实装验收版](57-P4-Windows同版实装验收.md#归档后移除旧试用版)。下文描述当时的程序与命令。组织、项目和任务在当前工作台切换，左下角直接退出应用。原版另开组织窗口的入口及相应预载接口均已移除。普通应用仍为预览。

## 试用与版本核对

- 每次从菜单打开均为全新演练。仅选择本轮虚构目录，手动终端按当前 Windows 用户权限执行。体验命令为 `npm.cmd run preview:win:installed`。原进程正常退出后重开一次并保留本次草稿，使用 `npm.cmd run preview:win:installed -- --reopen`。
- 菜单链接由本机单独创建，控制器在仓库中，依赖已有的 Node.js、Playwright、系统 Windows PowerShell 与原包。保留 `release/Bandi-W19-Trial-0.1.0-c0580c103a9f/Bandi-W19-trial.msi`。直接运行 `Bandi.exe` 缺少本次许可会退出。卸载 MSI 不会自动移除这个链接。
- `npm.cmd run verify:win:installed` 只读核对当前用户登记和安装文件。与其他会话对照时，先看下表的**完整摘要**。同为 0.1.0 的不同包不能只按版本号、名称或文件数判断。要验证当前源码能否重现本轮程序，先 `npm.cmd run build` 再 `npm.cmd run smoke:win:trial`。当前构建与原清单有差异时停止，不以别的包替代。

## 换装记录

| 项目 | 核对结果 |
| --- | --- |
| 对象 | WIN-01，T01、T06、T08、T12。Windows 11 Pro 10.0.26300 x64，i9-14900HX，32 个逻辑核，47.6 GiB。Electron 45.8.2，内置 Node 24.24.0，Chromium 156.0.8078.159，Playwright 1.66.1 |
| 决定 | 用户起初要求保留当时已装包单独复验，随后明确改用最新代码出包，并批准只卸载本轮刚装的试用程序、原位安装新版。旧包的兼容范围随换装结束。普通预览未安装，不处理其他软件和已有资料 |
| 起点 | 基线 `101a94e` 加本机未提交单窗代码，含[同窗导航与退出](43-P2-工作总览与同窗切换.md)。构建前后、试跑后、打包后、换装前后逐次核对 192 份输入，摘要 `0da1892f6ac61e93199e3ac0de4f444a7e694000198f5064133925577721f68c` |
| 静态交付 | [MSI 核验](evidence/p4-win-msi-single-checked/静态核验.json)通过 11 表、16 个标准动作和 104 件文件。无自定义动作，未签名。MSI 159,805,440 字节，柜 159,606,251 字节 |
| 安装包 SHA-256 | `c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f` |
| [清单 SHA-256](evidence/p4-win-msi-single-checked/manifest.json) | `c66b785e8195ba143e81284cfee582843357fe0905787b2a7bcdcca7651ca5d9` |
| 系统结果 | [换装与菜单凭证](evidence/p4-win-single-state/安装核对.json)记录 14:25:11 至 14:25:18（UTC+8）。旧程序卸载一次，新程序安装一次，退出码均为 0。未提权，未重启。旧产品状态 5 → −1，新产品 −1 → 5，当前用户本地功能 3。104 个组件标记、104 件落盘文件和 379,825,139 字节全部一致 |
| 文件与资料 | 旧产品只移除本轮安装器登记的程序和组件。旧 MSI、[原实装回执](evidence/p4-win-installed-state/安装核对.json)、原图、所有原测试库和虚构目录均保留。未迁移或手工清理其他目录 |

两个包使用不同产品号，安装目录和组件位置相同。先用单窗构建跑三档输入、导航和双回报，再复核交付原包、按完整清单重跑双回报。核实旧产品当前用户登记、全树及没有正在使用的同路径进程后，才用系统 [Windows Installer](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/msiexec) 精确卸载旧产品。确认长短目录及组件标记均已释放后，重新核对新包摘要和产品号再安装。未使用覆盖复制、手工删目录或按名称批量卸载。

[构建输入索引](evidence/p4-win-single-state/构建输入.json)列出 `desktop`、`src` 的应用源码和资源、入口、依赖清单与打包脚本。按仓库相对路径正序拼接 UTF-8 路径、一个零字节及文件 SHA-256 的原始字节，最后取 SHA-256。要排查其他会话的改动，可在仓库根目录用 `Get-FileHash -Algorithm SHA256 -LiteralPath .\src\useWorkspace.ts` 与索引中同一文件对照，忽略摘要字母大小写。索引保存打包时的原始字节摘要，切换检出环境后，行尾转换也会产生差异。后续源码改动不会自动写入已安装程序。

## 已安装的单窗交互

四批共 **11 个新库、21 次启动、28 张原图**，内容区高度 900。启动前核验[用户登记](../scripts/win-installed-state.ps1)、[文件](../scripts/win-installed-files.mjs)和本轮许可。同库重开只认原进程已正常退出、原样本、原库身份及未变更的安装程序。自动化操作期间记录创建窗口事件，检查结束时仍须是原主窗。旧预载属性即使值为空也拒绝。

| 宽度 | 同一终端列 × 行 | 两次模拟回执至主窗可见 | 合成读回 / 已同步 | 跨项目额外开窗 |
| --- | --- | --- | --- | --- |
| 1440 | [107 × 12](evidence/p4-win-single/无工具-便携包终端-1440.png) | [15 / 12 毫秒](evidence/p4-win-single/双回报-预编辑-1440.png) | [14 / 833 毫秒](evidence/p4-win-single-input/实窗包-中文草稿-1440.png) | [0](evidence/p4-win-single-navigation/无工具-回到原项目-1440.png) |
| 1280 | [98 × 12](evidence/p4-win-single/无工具-便携包终端-1280.png) | [18 / 14 毫秒](evidence/p4-win-single/双回报-预编辑-1280.png) | [6 / 830 毫秒](evidence/p4-win-single-input/实窗包-中文草稿-1280.png) | [0](evidence/p4-win-single-navigation/无工具-回到原项目-1280.png) |
| 1024 | [102 × 12](evidence/p4-win-single/无工具-便携包终端-1024.png) | [14 / 48 毫秒](evidence/p4-win-single/双回报-预编辑-1024.png) | [6 / 826 毫秒](evidence/p4-win-single-input/实窗包-中文草稿-1024.png) | [0](evidence/p4-win-single-navigation/无工具-回到原项目-1024.png) |

- [输入与焦点](evidence/p4-win-single-input/实窗键盘复核.json)用了 1 库、2 次启动、4 图。启动到可编辑 588 毫秒，含自动化附着。隔离路径下两款客户端均未检测到。三档键盘往返、草稿隔离、[窄屏抽屉](evidence/p4-win-single-input/实窗包-详情抽屉-1024.png)关闭后还原焦点、末档重开读回原稿均通过。
- [终端和双回报](evidence/p4-win-single/实窗包复核.json)用了 4 库、7 次启动、9 图。手动终端启动至定位回显 3131 毫秒，两次缩放同步 12、8 毫秒。1024 收起右栏。两项分别完成一次，通知期间保持同一轮预编辑、焦点、收件人和光标，[两行草稿](evidence/p4-win-single/双回报-未发稿-1024.png)重开仍在，原任务和额度保持。新计时从同窗队列回执开始，旧版从副窗按钮开始，两者不作速度比较。
- [项目切换与取消退出](evidence/p4-win-single-navigation/同窗切换与取消退出.json)用了 3 库、6 次启动、3 图。各档首启及重开均没有多开窗口。同名文件分属前端和服务。浏览服务文件时终端仍位于前端。其他项目和主会话取不到原终端输出，取消退出保留原会话，正常退出重开后宿主会话数为 0。
- [队列恢复](evidence/p4-win-single-queue/未决队列与迟到回报.json)用了 3 库、6 次启动、12 图。三项各有一次额度，两个名额。每档[暂停商城](evidence/p4-win-single-queue/暂停未决-1440.png)时订单继续运行，[重开](evidence/p4-win-single-queue/重开核对占用-1280.png)两项均待核实。核停商城并补记订单完成后，释放两个名额，[清单仍等待调度](evidence/p4-win-single-queue/旧回执不调度-1024.png)。刷新无新增执行，[主动调度](evidence/p4-win-single-queue/主动调度清单-1024.png)仅启动一次。八个时点名额占用依次 2、2、2、1、0、0、1、0。

普通菜单环境和仅保留系统搜索目录的环境都能启动并正常关闭。专用空窗测试代为确认退出，正常重开能读回本轮草稿，再次独立启动为空，异常退出 19 时只启动一次。手动试用不代替本人确认操作。逐张目视核实左下角“退出应用”、原文、终端、草稿、详情与队列。滚动区边缘未显示完整的非当前卡由原回合记录核实，关键操作可见，未见路径泄露。截图沿用夹具文件名，实际来源按各批安装回执、原件及图像摘要核对。

## 实装版三档负载

[已安装窗口](../scripts/win-load-window.mjs)为 1440 × 900，每轮在前台切换会话和输入。另用[原生 Codex 进程](../scripts/win_client_load.py) 0.180.0-alpha.5.1，逐路新建只读线程和虚构目录。在独立环境等待本机环回固定响应，保留原生审批和宿主限制，跨会话记忆关闭。三轮均一次通过，共 6 库、6 次窗口启动、15 个客户端进程和 9 张输入图，第三方请求为零。与前四批合计 **17 库、27 次启动、37 张实装图**，不含菜单和控制器专项。

| 顺序与原始读数 | 启动至可编辑 | 零路读回 / 同步 | 单路读回 / 同步 | 四路读回 / 同步 | 单路 / 四路全部实收 | 四路最长等齐 |
| --- | ---: | --- | --- | --- | --- | ---: |
| [0 → 1 → 4](evidence/p4-win-single-load/本机三档负载.json) | 570 | [10 / 824](evidence/p4-win-single-load/中文草稿-0.png) | [6 / 832](evidence/p4-win-single-load/中文草稿-1.png) | [5 / 822](evidence/p4-win-single-load/中文草稿-4.png) | 540 / 803 | 56 |
| [1 → 4 → 0](evidence/p4-win-single-load-140/本机三档负载.json) | 564 | [8 / 826](evidence/p4-win-single-load-140/中文草稿-0.png) | [8 / 825](evidence/p4-win-single-load-140/中文草稿-1.png) | [7 / 830](evidence/p4-win-single-load-140/中文草稿-4.png) | 487 / 725 | 12 |
| [4 → 0 → 1](evidence/p4-win-single-load-401/本机三档负载.json) | 629 | [7 / 825](evidence/p4-win-single-load-401/中文草稿-0.png) | [6 / 827](evidence/p4-win-single-load-401/中文草稿-1.png) | [9 / 828](evidence/p4-win-single-load-401/中文草稿-4.png) | 482 / 776 | 28 |

均为毫秒。读回从合成输入开始，显示已同步包含草稿防抖。实收从首路进程启动至最后一路抵达环回端，等齐是先到请求等待最后一路的时间。每组耗时 4570 至 4925，含约 4 秒人为等待。不能据此推算真实调度等待或模型响应。

| 独立客户端数 | 应用五进程工作集 | 客户端工作集 | 相近时点合计 | 应用五进程 CPU 百分比 |
| --- | --- | --- | --- | --- |
| 0 | 548.66 / 581.55 / 587.13 | 无 | 548.66 / 581.55 / 587.13 | 0.01 / 0.38 / 1.42 |
| 1 | 550.59 / 583.75 / 590.24 | 112.44 / 112.77 / 113.62 | 663.03 / 696.53 / 703.01 | 0.01 / 0.37 / 1.33 |
| 4 | 547.96 / 584.41 / 588.46 | 451.43 / 451.55 / 452.43 | 999.39 / 1036.85 / 1040.02 | 0.01 / 0.34 / 1.34 |

每档三轮各取三次。先加总同一采样序号的各进程读数，再对九个点取最小值、中位数和最大值。工作集单位为 MiB，共享页会重复计数。独立客户端在等齐后的采样期 CPU 增量为零，未覆盖启动和收尾。只保留本轮有效组，未混入前一版的读数或沿用异常计数例外。

## 复用与复查

沿用[既有对照及来源](51-P4-Windows目录包核对.md#参考与复跑)。Mira 0.0.928 的 Craft Anything 观察用于核对[当前窗口切换项目](43-P2-工作总览与同窗切换.md)。Orca `6e9a164` 的运行位置、Duolo `dddbecb` 的目录区分和 OpenMausBot `0dba7ae` 的工具边界沿用既有源码对照。未引入第三方实现。已有的[终端、目录和回报](../scripts/win-trial-smoke.mjs)、[W18 八个时点](../scripts/recovery-queue.mjs)与原生环回均可复用。现有证据足以核对本轮单窗换装，无需新增其他产品调用。

旧包用组织副窗按钮触发模拟完成，无法复验已经移除该入口的程序。新版[在主窗提交原队列回执](../scripts/win-receipts.mjs)，[监视窗口创建](../scripts/win-window.mjs)和原窗身份，临时多开再关闭也算失败。专项确认主窗没有“窗口选项”“另开组织窗口”或 `orgSecondary`、`openOrgWindow` 接口。旧版仅保留离线证据，未在产品中加入兼容分支。

| 复查命令 | 本轮结果与适用范围 |
| --- | --- |
| `npm.cmd run verify:win:installed`、`npm.cmd run test:win:installed` | 当前用户登记和 104 件文件通过。14 项核验覆盖原件替换、目录变化、重开和签发失败 |
| `npm.cmd run smoke:win:installed`、`npm.cmd run smoke:win:installed:input`、`npm.cmd run smoke:win:installed:nav`、`npm.cmd run smoke:win:installed:queue` | 对应四批实装交互。复跑不带 `--report`，保留原档。复制签发对象、过期许可均拒绝 |
| `npm.cmd run verify:win:trial` | [18 项离线复查](../scripts/win-trial-evidence-test.mjs)通过。普通预览、初版实窗和单窗版按不同清单核对。两代实装及初版未安装副本共 72 张交互图，另核实单窗版构建输入 |
| `npm.cmd run test:win:load` | [28 项核查](../scripts/test_win_load_profile.py)通过，含预览、首次安装和单窗版三批共 9 轮及 27 张图。复查命令本身不启动客户端 |
| `npm.cmd run test:win:trial`、`npm.cmd run test:win`、`npm.cmd run test:window:evidence`、`npm.cmd run test:msi` | 15、12、11、23 项和 PowerShell 静态反例通过。`npm.cmd run verify:msi:trial` 与 `npm.cmd run verify:msi` 分别重验单窗版 104 件及普通预览 89 件 |
| `npm.cmd run build`、`npm.cmd run smoke:win:trial` | 构建与同清单副本通过。复查时由当前工作区生成的程序文件与版本仍逐件匹配安装清单 |
| `npm.cmd test`、Python 单元测试 | 分别通过 650、275 项。各专项与全量有重合，不相加 |
| `npm.cmd run smoke:rec`、`npm.cmd run smoke:win:input`、`npm.cmd run smoke:win` | W18 的 18 组恢复与单窗双回报通过。另测普通预览目录包时，键盘检查有一次未通过，未留到足以定位的细节。保持相同断言连跑三次均通过，原因未明。与实装版记录分开 |

## 后续核对

- **T01** 已核对目录、同名文件、终端和侧栏切换。还需在同一候选补测实际检出、差异和目录移动。
- **T06** 已核对模拟回报、名额和停止。待应用可调度真实任务时，核对两项实际回报期间 Windows 中文输入法候选窗、焦点、收件人与草稿。测空闲、单项和四项的实际资源、等待与完成耗时后，由用户确认阈值。
- **T08** 只验证了隔离路径下未发现客户端的工作台。应用内真实客户端检测、配置变化和策略限制仍待核对。
- **T12** 已核对关闭、取消、重开和迟到回报。还需验证实际引擎断线、结果未知和过期决定时的恢复。
- **责任和结论** 由 [WIN-01](tickets/P4/WIN-01.md) 继续补验，同一可调度候选就绪后安排复测。发布决策责任人待定。[QA-01](tickets/P4/QA-01.md) 仍需在同一候选验证 T01 至 T15。本轮完成单窗版实际换装与限定场景，未通过整卡及发布验收。
