import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {seventhPackage,w20Package} from './w20-candidate.mjs'
import {undoProof,undoShots} from './w20-desk-undo-proof.mjs'
import {refusalProof,refusalShots} from './w20-desk-refusal-proof.mjs'
import {orgExpiryProof,orgExpiryShots} from './w20-org-expire-proof.mjs'
import {exportExpiryProof,exportExpiryShots} from './w20-export-expire-proof.mjs'
import {directChatProof,directChatShots} from './w20-direct-chat-proof.mjs'
import {orderProof,orderShots} from './w20-desk-order-proof.mjs'
import {inboxProof,inboxShots} from './w20-desk-inbox-proof.mjs'
import {deskRootsProof,deskRootsShots} from './w20-desk-roots-proof.mjs'
import {deskSplitProof,deskSplitShots} from './w20-desk-split-proof.mjs'
import {w20Package as sixthPackage} from './w20-sixth.mjs'
import {w20Package as fifthPackage} from './w20-fifth.mjs'
import {expiryProof,expiryShots} from './w20-doc-expire-proof.mjs'
import {queueExpiryProof,queueExpiryShots} from './w20-queue-expire-proof.mjs'
import {reviewDriftProof} from './w20-review-drift-proof.mjs'
import {crossModes,crossProof} from './w20-cross-context-proof.mjs'
import {briefDeskProof,briefDeskShots} from './w20-brief-desk-proof.mjs'
import {blockedProof,blockedShots} from './w20-queue-blocked.mjs'
import {materialProof,materialShots} from './w20-desk-material.mjs'
import {relocateProof,relocateShots} from './w20-desk-relocate.mjs'
import {w20Package as fourthPackage} from './w20-fourth.mjs'
import {w20Package as thirdPackage} from './w20-third.mjs'
import {w20Package as secondPackage} from './w20-second.mjs'
import {thirdProof,thirdShots} from './w20-third-proof.mjs'
import {boundaryProof} from './w20-history-boundary.mjs'
import {successionProof,successionShots} from './w20-succession-proof.mjs'
import {planProof,planShots} from './w20-plan-proof.mjs'
import {docsProof,docsShots} from './w20-docdesk-proof.mjs'
import {ownerProof,ownerShots,timedOwner} from './w20-ownership-proof.mjs'
import {visitProof,visitShots} from './w20-visit-proof.mjs'
import {staleViewProof} from './w20-stale-view-proof.mjs'
import {timeoutProof,timeoutShots} from './w20-timeout-proof.mjs'
import {pendingProof,pendingShots} from './w20-pending-exit-proof.mjs'
import {replayProof,replayShots} from './w20-plan-replay-proof.mjs'
import {extraLive,extraReopen,extraShots,extraProof,stopProof} from './w20-supplement-proof.mjs'
import {w20Package as firstPackage} from './w20-first.mjs'
import {directory,snapshot,parse,screenshot,resultSchema,approved} from './win-accept-archive.mjs'
import {safeJson} from './win-report.mjs'
import {verifySummary} from './win-msi-files.mjs'

const entry=fileURLToPath(import.meta.url),repo=dirname(dirname(entry))
// 首包至第八候选的原件按原相对路径独立归档。只读复核共用这个固定位置，绝不从报告字段或用户参数选择新目录。
export const historyEvidence=join(dirname(repo),'craft-archives','W20-20261229','docs','evidence')
const digest=/^[0-9a-f]{64}$/,batch=/^[a-z0-9_]{8}$/,indexName='核验索引.json'
const common=['basic','checkout','verify','expiry','drift','stop','ime','native','native-offline','load']
const cuts=['w20-cut-before','w20-cut-during','w20-cut-after']
// 第八候选新增的九项实传核验中，五项普通审批只收一笔开发计量，另外四项保留逐题实传。
const eighthShots={...undoShots,...refusalShots,...orgExpiryShots,...exportExpiryShots,...directChatShots}
// 普通工作区这四组各自同库重开，验证和投递始终为零，不纳入第八候选的实传清单。
const deskShots={...orderShots,...inboxShots,...deskRootsShots,...deskSplitShots}
const currentShots={...thirdShots,...successionShots,...planShots,...docsShots,...ownerShots,...visitShots,...pendingShots,...timeoutShots}
const live=new Set(['w20-review-time',...Object.keys(eighthShots),...crossModes,'w20-review-drift','doc-expire','queue-expire',...Object.keys(currentShots),...extraLive,...cuts,'w20-late','w20-changes','verify','stop','disconnect','ime','native','org','memory','paper','paper-full','qone','qtwo',
  'w20-block-write','w20-block-test','w20-block-undo','w20-desk-accept','qmemory','qreceive','qhead','qgate','qgate-file','qquota','qtransfer','paper-conflict','paper-native',
  'qread','qrule','qchain','qcut','qhold','org-roots','asklost','h10','h100','h1000','w20-login','w20-pair','w20-accept','w20-changed','w20-stale'])
const reopened=['w20-review-time',...Object.keys(directChatShots),'w20-review-drift','qisolate','qplan','qsuccession','docdesk','docdesk-full','docdesk-nogit','desk-material','w20-ownership','w20-pending-exit',...extraReopen,...cuts,'w20-late','drift','stop','offline','expiry','disconnect','disconnect-offline','desk-check','exit','asklost',
  'memory','org','qone','qtwo','qread','qhold','org-roots','qgate','qgate-file','qmemory','qquota','w20-queue','w20-pair','w20-pair-offline']

// 每个场景的顶层字段必须全等。通用的操作、来源、主窗新增只由对应驱动附加，安装前环回字段没有进入资格。
const task='外发 结果',login='外发 逐题传输 用途 原任务 同一进度 本机规则检查 计划成果验证 调用短信服务 额外窗口 模拟表单 改派'
const history='对照 实传',paper='路径 普通答复 自动建单 任务 生成 手工修改 交付历史 独立线程 退回意见 日期意见已解决 拍板人未知已保留 原件覆盖变化已阻断 导出版本 导出字节 截图 传输'
const chain='场景 项目 任务 步骤 依赖 循环阻断 确认前执行 等待依赖 等待名额 启动 完成 A1 A2 B1 A2调用 最终占用 验证 自动补发 实传 A1计量缺失 远端停止 截图'
const wrapped=['qone','qtwo','qread','qhold','org-roots','qgate','qgate-file','qmemory','qquota']
const block='范围 请求 开发用量 进度次数 响应字节 请求字节 耗时毫秒 费用 额外窗口 结果 截图'
const conflict='路径 选材 普通答复 自动建单 任务 生成 手工修改 交付历史 独立线程 退回意见 原条件保留 前两版引用顺序 第三版引用顺序 首项依据段号 拍板人依据段号 待本人核对 验收 导出 截图 传输'
const fields={
  ...Object.fromEntries(cuts.map(name=>[name,block])),
  'paper-conflict':conflict,'paper-native':conflict,
  'w20-changes':block,'w20-block-write':block,'w20-block-test':block,'w20-block-undo':block,
  qhead:'首版提议 交付 步骤 依赖 保存后任务 问答后任务 普通答复 重载原稿 确认版本 唯一交付 队列尝试 操作审批 截图 实传',
  qgate:'结果','qgate-file':'结果',qmemory:'结果',qquota:'结果',
  qreceive:'任务 原版 新版 已记录 只读签收 单独确认纳入 仅规则原文核验 逐项依据 已核实停止 任务计次 其余任务未变 开发交付已验 截图 实传',
  qtransfer:'场景 普通答复 转入前任务 选入定稿 确认任务 步骤 独立复核 本次引擎 下份默认 原稿回查 执行尝试 截图 实传',
  'org-roots':'结果',qchain:chain,qcut:chain,qhold:'结果',
  qrule:'项目规则分钟 本次分钟 后续分钟 后续引用 步骤引擎 任职默认 独立已确认计划 项目调度 独立核验次数 本题答复 自动补发 截图 实传',
  brief:'场景 范围 比较 乙停任后 丙换任后 独立草案 手调无副作用 重载后勾选 查询前 查询后 本人入口 说明 截图',
  'desk-check':'重建控制器 原库复用 新建对话 草稿逐字相同 任务 外发 原资格复用',
  exit:'外部请求 模拟启动 未决停止 仍在运行 排队 关面板原稿保留 标题栏取消 系统退出取消 未保存类别 提示无正文 关闭后新增启动 截图 重开',
  lead:'场景 任期 同版确认成功 旧决定撤下 撤权后 联系 独立改派 计数 操作申请及旧许可 截图',
  memory:'场景 组合五 新建本地对话 实答建议 取消确认撤销 撤销后原核对失效 撤销保留草稿 新题编号命中 原生守卫 截图 实传 重开',
  org:'场景 项目 团队 同一公共身份 排除甲专属 任职问答 撤销后本地排除 原答复与引用重载 目录授权 宽度 截图 实传 重开',
  paper,'paper-full':paper,h10:history,h100:history,h1000:history,qone:'结果',qtwo:'结果',qread:'结果',
  asklost:'场景 本地受理 本地领取 实传 在途可见 点击停止跟踪 增量事件 正文字符 题号命中 本机状态 在途停止已观察 远端停止 重开',
  plan:'场景 独立草案 取消 同号重送新增 拦截 提议 确认前未执行 冻结 保留 分工 计数 说明 截图',
  roots:'场景 额外窗口 宽度 零目录项目 首次勾选 另行关联 未选目录 越界链接已排除 未知模块单独刷新 真实仓库 已有工作树 同名文件 差异 '+
    '原终端位置不变 跨范围拒绝回放 手动终端退出码 移动后阻断 同名替身未接管 主动重选原件 原件一致 目录未自动授权 截图 外部历史',
  rules:'项目规则分钟 本次分钟 后续分钟 后续引用 步骤引擎 任职默认 独立已确认计划 项目调度',
  'w20-deny-command':task,'w20-deny-write':task,'w20-dependency':task,'w20-drift':task,'w20-undo':task,
  'w20-queue':task,'w20-receipt':task,'w20-recovery':task,'w20-schedule':task,'w20-login':login,'w20-login-offline':login,
  'w20-pair-offline':'外发 原窗','w20-pair':'外发 原窗 两项写完至确认停止毫秒 停止至另一项收齐毫秒 远端停止 费用 两路'
}

// 本批虚构夹具的固定投影。只接受用于计数、阶段和受控比较的字段，禁止在嵌套对象附带用户正文。
const nested=new Set(('下游未启动 输入写完未关闭 失联后检查器已退出 应用层观察 主进程阳性 服务阳性 已选目录枚举阳性 已选文件打开阳性 外部读取尝试 外部枚举尝试 外部其他访问 两进程签收 '+
  'after attempts before checks done extraWindows held name observed ordersUnchanged parallel passed paused '+
  'reopened revision simulated stoppedLocally version 一名额阻断 上移后 丙请求 个人回合 中断时 主动调度新增启动 乙读数 争用启动 事实命中 交付 交付人 仅打断首项 '+
  '仅期限 任务 任务数 任职 任职默认 停止 允许 全选 共享额度 写入 分工模拟 分页未变 区分前序与名额 原件一致 原卡字段 原回合待核实 原备注保留 原尝试待核实 原库重开 原操作及时间可查 原版 原答复与引用一致 '+
  '取消退出保留原窗 另一项目启动 可直接发送 同一进度 对照 对照模拟完成 追加入口 同库重开 同时占用 名额 后端约定未变 后续分钟 后续引用 后续编辑保留 含糊追问待指定 启动已有文件 命令 命令启动 命令回执 命令正常退出 响应字节 回执 场景 均无前序 '+
  '外发 外部请求 失效 实报Token 实窗枚举次数 实窗读取次数 宽度 对照任务未变 尝试 已选规则 并发批准请求 开发失败后冻结复核 开始毫秒 影响 恢复后 恢复核对原配置 截图 手选前随机记录 手选后项目 执行 '+
  '投影字节 拒绝 拼接任职拒绝 按次查询 排队 排除未选 接收 提议 撤权后旧定位跳转 操作 新增授权 新增窗口 新增队列尝试 新建项目 无关步骤继续 旧任务执行 旧决定被拒 旧命令已失效 旧命令待批 旧待办失效 普通问题 '+
  '普通问题新增任务 普通题 最后一次额度调度请求 最终占用 期限 未自动补发 本人草案 本地问答记录 本次分钟 本题答复 来源 核对 模拟启动 模拟来源 模拟结束 模拟迟到回执 次条独立恢复 步骤 步骤引擎 版本 独立反向许可 '+
  '独立回报 独立已确认计划 独立核验次数 独立问答 实传 用户原备注保留 用途 甲读数 登录版本 登记 目录 相对时间 真实复核 真实开发 确认到答复毫秒 确认前执行 确认点击 窗口 等待与影响 纳入 结束占用 结束毫秒 结果 '+
  '结算 耗时毫秒 范围 草案可见 观察 计量新增 请求字节 调用 负责人私聊不含任期记录 费用 越权拒绝 跨范围查询拒绝 跨范围标记 迟到回执新增启动 追加不自动启动 追加后新增启动 追问未自动派发 选入记忆 '+
  '重交冲突 重开 重开一致 重开占用 重开新增执行 重开逐字一致 重提新许可 重试后独立恢复 队列尝试 隔离搜索路径无Orca入口 需独立重验 项目 项目规则分钟 项目调度 顺序 额外窗口 首任务启动 首组等待名额 验证 '+
  '高度 原题原答复一致 取消保留 撤销保留 可选记忆 已验证状态 原问答调用 状态 新增领取 新增计量 同一受理 原文一致 本机状态 验证资格沿用 普通题投影字节 普通题许可 传输次数 count guardMs '+
  'firstDeltaMs answerMs ruleChars questionChars excerptChars packetBytes packetChars queueMs firstReplyMs '+
  'acceptedMs visibleMs deltas firstHttpByteMs 等待口径 首响口径 历史 四证 关键约束 选段 普通题调用 重读 index startedMs requestMs '+
  'permittedMs releasedMs barrierMs sentMs firstByteMs receivedMs endedMs tokens requestBytes responseBytes '+
  '双卡同时执行 打断后乙仍在执行 同一公共身份 本人新对话 个人有效索引 甲有效索引 乙有效索引 索引与全表一致 原预览失效 已用甲规则 乙选入规则 乙答复排除 原稿保留 原对话可查 本地聊天独立 回合独立 '+
  '组别 资料段数 验证时限毫秒 核对时剩余毫秒 自然等待毫秒 原预览自动失效 原稿逐字相同 原资格复用 原题外发 受理 新增主窗 '+
  '方式 独立会话 初始额度 并发决定 先占步骤 被阻步骤 已预留 实际启动 已收件 等待额度 重开已用 追加额度 追加后新增调用 操作授权 '+
  '原生父目录 同仓不同检出 公共身份 项目任职 本地目录 各自索引 任职问答 重开原答复与引用 跨范围拒绝 私聊隔离 重开计量新增 '+
  '依赖 循环阻断 等待依赖 启动 共同执行 打断时B1执行中 结论 A1 A2 B1 A2调用 完成 重开新增计量 自动补发 远端停止 '+
  '检查 已验证 原命令仍失效 新增执行 原交付 现任 改派版 旧命令 旧回执保留 私聊排除 沿用验证 新增调用').split(' '))
const labels=new Set(('A 商城|AI 总管|Antigravity|B 订单|C 报表|CLI|Codex|Mira|Orca|T01|T02|T04、T05|T11|T14|T15|after|ask|at|before|counts|'+
  'expiry|fields|item|login|resend|scopeId|stamp|state|stopped|todo|verify|viewId|wrong|专业成员|个人清单|个人空间|主会话|乙组|'+
  '仅可见一项待验收|仅登记本地方案，队列执行、真实审批、旧版迟到回执另核。|仅讨论|任务详情|养老服务平台|内容周刊|内部周报|写入|前端|双交付人|另见审批专项|启动|商城系统|复核|外部合作|完整草案|小周|小林|小禾|小程序|'+
  '小谭|已失效|已授权|已暂存|已领取|开发登录|待指定|待核实|循环依赖|快捷核对|批准未领取|拟原方案变更|整理说明|普通问题|暂停|月度核对|有任职的总管|服务|未暂存|未知|未跟踪|未验证|本批隔离实窗|'+
  '本机核对后逐字选用|本机模拟队列|本机现任权限内的原草案|核验待派发、待验收和外部交接，商城为本地模拟。待授权对照未验。|模拟已停止|模拟已接收|正常退出|灯会乙|灯会甲|独立回合接收登录补充|独立复核|用户|甲组|'+
  '登录|研发|空输入退出|第 0 秒可登录|第 299 秒可登录|第 300 秒被拒绝|第 301 秒被拒绝|等待|组合一|组合三|翻页|脚本代点|表头准备提议|重发后旧码失效，新码可登录|错误输入被拒绝|'+
  '队列草稿|零交付人|项目会话|项目草稿|项目负责人|本机业务核对|本机模拟队列与主窗真实退出流程|独立工作区入口|本机模拟接收|本机合成提议|本机合成对照|真实第三方 Codex|已选第三方|'+
  '本机 Codex 与已选第三方|脚本代点写入并单独确认新版|服务受理至写入宿主|服务受理至首段正文|服务受理至完整答复|失败|已完成|T12|'+
  '虚构双仓固定表头|最后一次额度|原窗协议并发提交|T08 同一核对自然过期|纯文字|虚构选区|'+
  'T03|T11 同库多范围|完整草案原冲突|本机系统选框|本批固定原件|T02 双工作树|前序打断|前序通过|并行打断|可核对|已观测|未观测|已暂停|小舟|手工|引擎|仅模拟|已失效未领取').split('|'))

// 由受控实窗各阶段的固定标签和宽度列举允许的图片。路径、题号、任意用户标题均不能成为文件名。
const shots={
  // 旧签收演练只登记图片。它没有真实投递，不能进入上面的实传集合。
  ...deskShots,...eighthShots,...currentShots,...materialShots,...relocateShots,...blockedShots,...briefDeskShots,...expiryShots,...queueExpiryShots,...extraShots,...replayShots,
  'w20-cut-before':'实提议-待批写入-1440 实提议-重开核对-1440',
  'w20-cut-during':'实提议-待批写入-1280 实提议-重开核对-1280',
  'w20-cut-after':'实提议-待批写入-1024 实提议-重开核对-1024',
  qmemory:'T11-甲已选-1440 记忆核对-1-1440 记忆核对-2-1280 T11-乙无选区-1280 记忆核对-3-1024 T11-甲已撤销-1280 T11-同库重开-1024',
  qreceive:'T05-记录-1440 T05-接收-1280 T05-纳入-1280 T05-文字核验-1024',
  qtransfer:'T03-任职记录单选-1440 T03-仅复核步骤覆盖-1280 T03-回查首版定稿-1024 T03-下份仍用默认-1280',
  'paper-conflict':'T10-原冲突-本次选区-1440 T10-原冲突-无接收方保稿-1024 T10-原冲突-本次核对-1280 T10-原冲突-首版-1440 '+
    'T10-原冲突-手工比较-1024 T10-原冲突-退回核对-1280 T10-原冲突-第三版待核对-1440 T10-原冲突-逐项依据-1280',
  'w20-changes':'实提议-待批写入-1280 实提议-重提写入-1280 实提议-反向失效-1280',
  'w20-block-write':'实提议-待批写入-1280 实提议-拒绝写入-1280',
  'w20-block-test':'实提议-待批写入-1280 实提议-拒绝测试-1280',
  'w20-block-undo':'实提议-待批写入-1280 实提议-单独撤销-1280',
  qgate:'T08-待确认-1440 T08-到期保稿-1280 T08-无客户端重开-1024',
  qhead:'T04-总管首版草稿-1440 T04-另题发送前-1280 T04-原稿重载核对-1024 T04-已确认未执行-1280',
  qquota:'额度-两步待发-1440 额度-仅一项收件-1280 额度-重开保留已用-1024 额度-追加仍待核对-1024',
  'org-roots':'T02-甲目录-1440 T02-甲核对-1280 T02-乙目录-1280 T02-乙核对-1024',
  'rules-review':'组合五-本次对照-1440 组合五-本次对照-1024 组合五-默认对照-1280',
  qrule:'组合五-核对两项-1440 组合五-本次答复-1280 组合五-下次答复-1024',
  qchain:'依赖-等待前序-1440 依赖-等待名额-1280 依赖-三步完成-1024',
  qcut:'依赖-等待前序-1440 依赖-打断保留占用-1280 依赖-独立任务完成-1024',
  qhold:'依赖-双名额待发-1440 依赖-并行后核对-1280 依赖-重开原状态-1024',
  'brief':'T15-按次选择-1440 T15-仅比较期限-1440 T15-窄屏查询边界-1024 T15-全选建议顺序-1024 T15-外部与空缺-1024 T15-手动上移-1280 T15-原项目交接-1280 '+
    'T15-同名任务外部依赖-1280 T15-单独确认任务影响-1280 T15-甲一项乙零项-1280 T15-撤权后旧定位未跳转-1280 T15-退任期间拒收旧详情-1280 T15-乙零项转为未知-1280 '+
    'T15-甲迟到只留乙-1280 T15-重载后授权清空-1280 T15-跨项目各自待确认-1280 T15-换任撤下原编辑器-1280 T15-丙换任后仅可见部分-1280 T15-本人选甲乙-1280 '+
    'T15-本人刷新甲零乙一-1280 T15-本人仅选乙-1280',
  'exit':'暂停未决-1440 重开核对占用-1280 旧回执不调度-1280 主动调度清单-1280',
  'lead':'T14-首任-1440 T14-公共身份独立任职-1440 T14-首版交接-1440 T14-同版换任冲突-1280 T14-原任期只读-1280 T14-原任务部分暂停-1280 T14-仅讨论-1280 '+
    'T14-拟原方案变更-1280 T14-待指定-1024 T14-单独核对改派-1024 T14-确认后的交付人-1024',
  'memory':'记忆核对-1-1440 记忆核对-2-1280 记忆核对-3-1024',
  'org':'任职问答核对-1440 任职问答核对-1280 任职问答核对-1024',
  'paper':'T10-快捷-本次选区-1440 T10-快捷-本次核对-1280 T10-快捷-首版-1440 T10-快捷-手工比较-1024 T10-快捷-退回核对-1280 T10-快捷-仍缺拍板人-1280 '+
    'T10-快捷-验收重载-1440',
  'paper-full':'T10-完整-本次选区-1440 T10-完整-无接收方保稿-1024 T10-完整-本次核对-1280 T10-完整-首版-1440 T10-完整-手工比较-1024 T10-完整-退回核对-1280 '+
    'T10-完整-仍缺拍板人-1280 T10-完整-验收重载-1440',
  // 拆单实窗已追加三份原图。逐张要求回查、重复提示和主会话状态，缺件和多件仍一律拒绝。
  'plan':'T04-T05-回查拆单结果-1440 T04-T05-重复原文提示另建-1440 T04-T05-主会话追加进度-1280 T04-T05-拆单核对-1440 T04-T05-三份独立草案-1440 T04-T05-循环依赖-1440 T04-T05-首版分工-1440 T04-T05-首版核对-1440 '+
    'T04-T05-负责人和专业成员-1440 T04-T05-追问先选任务-1440 T04-T05-讨论-1280 T04-T05-独立草案-1280 T04-T05-变更提议-1280 '+
    'T04-T05-项目补充前核对-1280 T04-T05-仅冻结相关分支-1280 T04-T05-详情回查项目补充-1280 T04-T05-加入新成员核对-1024 T04-T05-新版本与署名-1024',
  'qone':'组合一-已占用1名额-1440 组合一-三任务一问答归零-1280 组合一-重开原答复-1024',
  'qtwo':'组合一-已占用2名额-1440 组合一-三任务一问答归零-1280 组合一-重开原答复-1024',
  'roots':'T01-无目录项目-1440 T01-勾选两仓-1440 T01-仅更新原模块-1440 T01-分层变更-1440 T01-分层变更-1280 T01-已有工作树-1280 T01-分层变更-1024 '+
    'T01-检出详情-1024 T01-文件与原终端-1280 T01-第二仓终端-1280 T01-同名替换阻断-1280 T01-重选原件-1280',
  'w20-login':'登录-写入申请-1280 登录-写入回执-1280 登录-命令待批-1280 登录-新版分工-1280 登录-分页原状-1280 '+
    '登录-模拟表单-1280 登录-独立改派-1280 登录-原版历史-1280',
  'w20-receipt':'T06-主会话登记待核实-1440 T06-停止后仍需签收-1440 T06-签收未纳入-1440 T06-重开原稿已签收-1280 T06-主会话已纳入未验证-1280 T06-详情同一进度-1280 '+
    'T06-项目同一进度-1024 T06-对照两项独立完成-1024',
  'w20-schedule':'T06-独立草案-1440 T06-三项已确认-1440 T06-项目并发与排队-1440 T06-普通问题单独受理-1440 T06-含糊追问待指定-1024 T06-结束占用归零-1280',
}
shots['paper-native']=shots['paper-conflict']
shots['qgate-file']=shots.qgate
shots['w20-login-offline']=shots['w20-login']

/** 固定错误不会包含传入值。命令行仅按阶段和合法批次短名给出诊断，文件系统异常一律脱敏。 */
function check(ok,reason='场景回执或计数不符'){
  if(!ok)throw new ArchiveError(reason)
}
class ArchiveError extends Error {}

/** 对已核实的原始字节计算全长摘要，归档复查只比较实际文件，不用重新排版后的副本替代原件。 */
function hash(bytes){
  return createHash('sha256').update(bytes).digest('hex')
}

/** 运行器、档案和静态清单各用独立登记。相同的 0.1.0 不足以区分产品，不能从待验报告反推准用哪一包。 */
const versions=[
  {trial:'w20',product:'Bandi W20 Candidate',pin:firstPackage},
  {trial:'w20-r2',product:'Bandi W20 Candidate 2',pin:secondPackage},
  {trial:'w20-r3',product:'Bandi W20 Candidate 3',pin:thirdPackage},
  {trial:'w20-r4',product:'Bandi W20 Candidate 4',pin:fourthPackage},
  {trial:'w20-r5',product:'Bandi W20 Candidate 5',pin:fifthPackage},
  {trial:'w20-r6',product:'Bandi W20 Candidate 6',pin:sixthPackage},
  {trial:'w20-r7',product:'Bandi W20 Candidate 7',pin:seventhPackage},
  {trial:'w20-r8',product:'Bandi W20 Candidate 8',pin:w20Package}
]

/** 输入固定登记与该版归档目录，按原始清单和当前用户安装记录重建身份。只核档案，不依赖在机程序和安装包。 */
function basis(base,pin,{product,trial}){
  check(digest.test(pin.package)&&digest.test(pin.manifest),'候选尚未登记')
  const folder=join(dirname(base),'p4-'+trial+'-msi-checked'),id=directory(folder)
  const raw=snapshot(join(folder,'manifest.json'),65536),manifest=parse(raw)
  const receipt=parse(snapshot(join(folder,'静态核验.json'),65536)),ok=receipt.校验
  // 与驱动使用同一份完整包和清单摘要，逐件合计后通过当前用户产品的静态属性核对。
  check(hash(raw)===pin.manifest&&receipt.清单摘要===pin.manifest&&ok.msiSha256===pin.package&&
    typeof receipt.构建.sha256==='string'&&digest.test(receipt.构建.sha256)&&
    new Set([pin.manifest,pin.package,receipt.构建.sha256]).size===3,'静态原件不符')
  // 此处没有安装包本体，仍要求归档静态检查得出的二进制件数和大小是有效整数。
  check(Number.isSafeInteger(ok.msiBytes)&&Number.isSafeInteger(ok.bytes)&&ok.bytes>0)
  check(manifest.version==='0.1.0'&&receipt.构建.version===manifest.version&&manifest.files.length<=1024&&
    manifest.files.length>0&&manifest.files.every(f=>Number.isSafeInteger(f.size)&&f.size>=0&&digest.test(f.sha256)))
  verifySummary({ok,files:manifest.files,digest:{msiBytes:ok.msiBytes,msiSha256:pin.package},trial})
  // 安装位置只接受静态核验中的相对产品目录。组件标记、文件数与总字节须分别与本次实装记录相符。
  const installed=parse(snapshot(join(base,'安装核对.json'),65536))
  check(equal(installed,{产品:product,版本:ok.version,当前用户:true,产品状态:5,本地功能状态:3,
    组件标记:ok.verified,文件数:ok.files,总字节:ok.bytes,安装位置:ok.root})&&directory(folder)===id,'安装登记不符')
  return {来源:'当前用户实装',安装:installed,构建:receipt.构建.sha256,包:pin.package,清单:pin.manifest,原件复核:true}
}

/** 只接受固定对象及完整键集合。不得把工作区、失败诊断或用户内容拼入允许的计量对象。 */
function exactKeys(value,keys){
  check(value&&typeof value==='object'&&!Array.isArray(value)&&equal(Object.keys(value).sort(),keys.split(' ').sort()),'回执字段不符')
}

/** 逐层限定结果可携带的值。未知用量保持原样，已知用量也不允许字符串、估算或替代性账单。 */
function resultValues(value,depth=0){
  check(depth<16)
  if(value===null||typeof value==='boolean'||Number.isSafeInteger(value))return
  if(typeof value==='string'){
    // 模拟调度留存固定 UTC 时点，其他字符串只能是预先登记的标签。
    const utc=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
    check(labels.has(value)||utc.test(value)&&Number.isFinite(Date.parse(value)),'结果含未核准文字')
    return
  }
  // 截图必须在本轮固定清单内，另由取图入口逐项确认，不能在普通字符串位置传入图片名。
  if(Array.isArray(value)){
    check(value.length<=128)
    for(const child of value)resultValues(child,depth+1)
    return
  }
  check(typeof value==='object')
  // 费用与远端停止无独立来源，不能把本机动作转写成肯定状态或零花费。
  for(const [key,actual] of Object.entries(value)){
    check(depth===0||nested.has(key),'嵌套回执字段不符')
    if(key==='截图')continue
    if(key==='费用'||key==='远端停止')check(actual===null)
    if(key==='tokens'||key==='实报Token')check(actual===null||Number.isSafeInteger(actual)&&actual>=0)
    resultValues(actual,depth+1)
  }
}

/** 核对逐题真实收发的完整计量。非空字节数来自上游原始回执，不能以真值或耗时估算。 */
function measured(row){
  check([row.请求字节,row.响应字节].every(n=>Number.isSafeInteger(n)&&n>0))
  check(Number.isSafeInteger(row.耗时毫秒)&&row.耗时毫秒>=0&&row.费用===null)
  check(row.实报Token===null||Number.isSafeInteger(row.实报Token)&&row.实报Token>0)
}

/** 三步依赖的验收按同库状态判定。打断只支持待核实，双发未观察到同时执行也保留原批次。 */
function dependencyProof(mode,s,second){
  check(s.项目===2&&s.任务===2&&s.步骤===3&&s.依赖===1&&s.循环阻断===true&&s.确认前执行===0&&s.等待依赖===1)
  check(s.B1==='已完成'&&s.远端停止===null&&s.自动补发===0)
  if(mode==='qhold'){
    exactKeys(s,'场景 项目 任务 步骤 名额 依赖 循环阻断 确认前执行 等待依赖 启动 验证 实传 共同执行 打断时B1执行中 结论 A1 A2 B1 A2调用 最终占用 完成 重开逐字一致 重开新增计量 自动补发 远端停止 额外窗口 截图'+
      (second?' 双卡同时执行 打断后乙仍在执行':''))
    const unknown=s.A1==='待核实'
    check(s.场景==='并行打断'&&s.名额===2&&s.启动===2&&s.验证===8&&s.A2调用===0&&s.额外窗口===0&&s.重开新增计量===0)
    // 两次验证后的本题若只留下单份计量，另一份保持未知。不得将未知算作完成或可重新领取。
    check(typeof s.共同执行==='boolean'&&typeof s.打断时B1执行中==='boolean'&&s.完成===s.重开逐字一致)
    // 事务重叠不等于看到了两张卡片。新报告另存画面观察，任一侧未观察就不能判定通过。
    check(!s.打断时B1执行中||unknown&&s.共同执行)
    if(second)check(typeof s.双卡同时执行==='boolean'&&typeof s.打断后乙仍在执行==='boolean'&&(!s.打断后乙仍在执行||unknown))
    const visible=!second||s.双卡同时执行&&s.打断后乙仍在执行
    check(s.结论===(visible&&s.共同执行&&s.打断时B1执行中&&unknown?'已观测':'未观测'))
    check(unknown?s.A2==='已暂停'&&s.最终占用===1&&s.完成===1:
      s.A1==='已完成'&&s.A2==='可核对'&&s.最终占用===0&&s.完成===2&&s.实传.length===10)
    return
  }
  const cut=mode==='qcut'
  check(s.等待名额===1&&s.场景===(cut?'前序打断':'前序通过')&&s.启动===(cut?2:3)&&s.完成===(cut?1:3))
  check(s.A1===(cut?'待核实':'已完成')&&s.A2===(cut?'已暂停':'已完成')&&s.A2调用===(cut?0:1))
  check(s.最终占用===(cut?1:0)&&s.验证===(cut?8:12)&&typeof s.A1计量缺失==='boolean'&&(cut||!s.A1计量缺失))
}

/** 一库六时点对照三种有效索引。任何未确认建议生效、已撤销内容复现或重开补发都拒绝归档。 */
function memoryDesk(source) {
  const {截图,实传,...proof}=source
  check(Array.isArray(截图)&&Array.isArray(实传))
  check(equal(proof,{场景:'T11 同库多范围',同一公共身份:true,本人新对话:3,个人有效索引:[0,0,1,0,0,0],
    甲有效索引:[1,1,1,1,0,0],乙有效索引:[0,0,0,0,0,0],索引与全表一致:true,原预览失效:true,
    已用甲规则:1,乙选入规则:0,乙答复排除:true,原稿保留:true,原对话可查:6,原资格复用:false,同库重开:1,
    重开计量新增:0,本地聊天独立:4,回合独立:4,新增主窗:0}))
}

/** 周报保留原条件，退回后按本版意见重排。只收待本人逐条核对的两份依据，禁止把未知姓名当成已核实。 */
function paperConflict(mode,s) {
  check(s.路径==='完整草案原冲突'&&s.选材===(mode==='paper-native'?'本机系统选框':'本批固定原件'))
  check(s.普通答复===1&&s.自动建单===0&&s.任务===1&&s.生成===2&&s.手工修改===1&&s.独立线程===true&&s.退回意见===2)
  check(equal(s.交付历史,[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']])&&s.原条件保留===true)
  const prior=s.前两版引用顺序,third=s.第三版引用顺序
  check(Array.isArray(prior)&&prior.length===2&&equal(prior[0],prior[1])&&Array.isArray(prior[0])&&Array.isArray(third))
  // 三份来源每版恰好各列一次。首两版先列原计划，第三版的第一条改为来自任务清单的准备进展。
  for(const row of [prior[0],third])check(equal([...row].sort(),[1,2,3]))
  check(prior[0][0]===1&&third[0]===3&&s.首项依据段号===1&&s.拍板人依据段号===null)
  check(s.待本人核对===2&&s.验收===0&&s.导出===0)
}

/** 核验逐题账本的用途和实际请求。四证与本题均计入，中途失联仅记录已有回执，保留未报告的空值。 */
function deliveryLedger(mode,data,second){
  const source=wrapped.includes(mode)?data.结果:data
  if(mode==='qmemory')memoryDesk(source)
  if(mode==='paper-conflict'||mode==='paper-native')paperConflict(mode,source)
  if(mode==='qreceive'){
    // 收件、批准纳入以及原文核验分属不同决定，不得把说明文字计为真实开发成果。
    check(source.任务===3&&source.原版===1&&source.新版===2&&source.已记录===true&&source.只读签收===true)
    check(source.单独确认纳入===true&&source.仅规则原文核验===true&&source.逐项依据===2&&source.已核实停止===0)
    check(source.任务计次===2&&source.其余任务未变===2&&source.开发交付已验===false)
  }
  if(mode==='qhead'){
    check(source.首版提议==='AI 总管'&&source.交付==='小林'&&source.步骤===2&&source.依赖===1)
    check(source.保存后任务===0&&source.问答后任务===0&&source.普通答复===1&&source.重载原稿===true&&
      source.确认版本===1&&source.唯一交付===true&&source.队列尝试===0&&source.操作审批===0)
  }
  if(mode==='qtransfer'){
    // 任职问答单选只能转入已完成定稿，确认计划不启动。区分本次单步覆盖和下一份默认值。
    check(source.场景==='T03'&&source.普通答复===2&&source.转入前任务===0&&source.选入定稿===1)
    check(source.确认任务===1&&source.步骤===2&&source.独立复核===true&&source.原稿回查===true&&source.执行尝试===0)
    check(equal(source.本次引擎,['Codex','Antigravity'])&&equal(source.下份默认,['Codex','Codex']))
  }
  if(mode==='qgate'||mode==='qgate-file'){
    const selected=mode==='qgate-file'
    exactKeys(source,'场景 组别 资料段数 验证时限毫秒 核对时剩余毫秒 自然等待毫秒 实传 原预览自动失效 同库重开 原稿逐字相同 原资格复用 原题外发 受理 重开计量新增 新增主窗 截图')
    check(source.场景==='T08 同一核对自然过期'&&source.组别===(selected?'虚构选区':'纯文字')&&source.资料段数===Number(selected))
    check([source.核对时剩余毫秒,source.自然等待毫秒].every(n=>Number.isSafeInteger(n)&&n>0))
    check(source.验证时限毫秒===120000&&source.核对时剩余毫秒>0&&source.核对时剩余毫秒<=120000&&
      source.自然等待毫秒+100>=source.核对时剩余毫秒&&source.原预览自动失效===true)
    check(source.同库重开===1&&source.原稿逐字相同===true&&source.原资格复用===false&&source.原题外发===0&&
      source.受理===0&&source.重开计量新增===0&&source.新增主窗===0)
  }
  if(mode==='qquota'){
    exactKeys(source,'场景 方式 任务 步骤 名额 独立会话 依赖 初始额度 独立核验次数 并发决定 先占步骤 被阻步骤 已预留 实际启动 已收件 等待额度 重开已用 重开逐字一致 追加额度 追加后新增调用 操作授权 自动补发 额外窗口 实传 截图')
    check(source.场景==='最后一次额度'&&source.方式==='原窗协议并发提交'&&source.任务===1&&source.步骤===2&&
      source.名额===2&&source.独立会话===2&&source.依赖===0&&source.初始额度===1&&source.独立核验次数===8)
    check(source.并发决定===2&&equal([source.先占步骤,source.被阻步骤].sort(),[1,2])&&source.已预留===1&&source.实际启动===1)
    check(source.已收件===1&&source.等待额度===1&&source.重开已用===1&&source.重开逐字一致===1&&source.追加额度===1&&
      source.追加后新增调用===0&&source.操作授权===0&&source.自动补发===0&&source.额外窗口===0)
  }
  if(mode==='org-roots'){
    exactKeys(source,'场景 操作 原生父目录 同仓不同检出 公共身份 项目任职 本地目录 各自索引 任职问答 独立核验次数 重开原答复与引用 跨范围拒绝 拼接任职拒绝 私聊隔离 重开计量新增 额外窗口 截图 实传')
    check(source.场景==='T02 双工作树'&&source.操作==='脚本代点'&&source.原生父目录===2&&source.同仓不同检出===true&&
      source.公共身份===1&&source.项目任职===2&&equal(source.本地目录,['前端','复核'])&&source.各自索引===1)
    // 只允许两份已核实的本次选段。重开也要查无补发和无跨任职权限，不能只点数截图。
    check(source.独立核验次数===8&&source.重开原答复与引用===2&&source.跨范围拒绝===2&&source.拼接任职拒绝===2&&
      source.私聊隔离===2&&source.重开计量新增===0&&source.额外窗口===0)
    check(equal(source.任职问答.map(r=>r.任职),['灯会甲','灯会乙'])&&source.任职问答.every(r=>r.已选规则===1&&r.排除未选&&r.事实命中&&r.跨范围标记===0))
  }
  if(mode==='qrule'){
    check(source.项目规则分钟===10&&source.本次分钟===5&&source.后续分钟===10&&source.后续引用==='本机核对后逐字选用')
    check(source.独立核验次数===8&&source.本题答复===2&&source.项目调度===2&&source.独立已确认计划===2&&source.自动补发===0&&
      source.任职默认==='Codex'&&equal(source.步骤引擎,['Codex','Codex']))
  }
  if(['qchain','qcut','qhold'].includes(mode))dependencyProof(mode,source,second)
  if(mode==='asklost'){
    // 断开时第五项可能只有许可，没有最终传输记录。禁止把它计为一次已知用量的回答。
    exactKeys(source.实传,'验证 普通题 普通题投影字节 普通题许可')
    check(source.实传.验证.length===4&&source.实传.验证.every(r=>r.用途==='verify'&&r.状态===200))
    check(source.实传.普通题===null||source.实传.普通题.用途==='ask')
    // 原核验只检查传输顺序，重开新增领取仍可能被归档。全量重建并核对本机原回合，终态抢先也按原件记录。
    check(equal(source,{操作:'脚本代点',来源:'真实第三方 Codex',主窗新增:0,...stopProof(source,measured)}))
    return
  }
  if(mode==='qone'||mode==='qtwo'){
    // 原工作区重建控制器后只读四个旧答复。仅题数一致还不足以区分一名额串行和两名额分组等待。
    check(source.名额===(mode==='qone'?1:2)&&source.独立核验次数===16&&source.本题答复===4&&
      source.未自动补发===true&&source.重开逐字一致===4&&source.额外窗口===0&&source.相对时间.length===4)
  }
  // 一、二名额分别每组核验后发送，任职按四个独立身份，记忆则复用同批资格。
  const order={qreceive:'VVVVQVVVVQ',qmemory:'VVVVQVVVVQQQVVVVQQ',qtransfer:'VVVVQ'.repeat(2),qhead:'VVVVQ',qgate:'VVVV','qgate-file':'VVVV',
    'paper-native':'VVVVQVVVVQQ','paper-conflict':'VVVVQVVVVQQ',qquota:'VVVVVVVVQ','org-roots':'VVVVQ'.repeat(2),qrule:'VVVVQ'.repeat(2),qchain:'VVVVQ'.repeat(3),
    qcut:source.A1计量缺失?'VVVVVVVVQ':'VVVVQVVVVQ',qhold:source.实传?.length===9?'VVVVVVVVQ':'VVVVVVVVQQ',
    org:'VVVVQ'.repeat(4),memory:'VVVVQQQQ',qone:'VVVVQ'.repeat(4),qtwo:'VVVVVVVVQQ'.repeat(2),
    qread:'VVVVVVVVQQ',paper:'VVVVQVVVVQQ','paper-full':'VVVVQVVVVQQ'}[mode]??'VVVVQ'
  const rows=mode.startsWith('paper')?source.传输:source.实传
  check(Array.isArray(rows)&&rows.length===order.length,'实传账本不完整')
  // 区分验证与正式请求，不能用多余的验证替代实际问题，或将缺失的消费量补作零。
  for(const [i,row] of rows.entries()){
    exactKeys(row,'用途 耗时毫秒 请求字节 响应字节 实报Token 费用')
    check(row.用途===(order[i]==='Q'?'ask':'verify'))
    measured(row)
  }
}

/** 两次受控登录提议与后续本机操作分别核对。模拟表单不能提高原计划的真实验证次数，换任不得转移旧执行许可。 */
function loginProof(data){
  check(data.逐题传输.length===data.外发&&data.计划成果验证===0&&data.调用短信服务===0&&data.额外窗口===0)
  for(const row of data.逐题传输){
    exactKeys(row,'状态 传输次数 请求字节 响应字节 耗时毫秒 实报Token 费用')
    check(row.状态===200&&row.传输次数===1&&row.实报Token!==null)
    measured(row)
  }
  // 先用模拟表单核实二版边界，再由本人入口明确点击改派。两组都不允许附加执行记录。
  check(equal(data.模拟表单,{版本:2,检查:11,已验证:'仅模拟',原命令仍失效:true,新增执行:0,截图:['登录-模拟表单-1280.png']}))
  check(equal(data.改派,{原交付:'小林',现任:'小禾',改派版:3,旧命令:'已失效未领取',旧回执保留:true,私聊排除:true,沿用验证:0,
    新增调用:0,截图:['登录-独立改派-1280.png','登录-原版历史-1280.png']}))
}

/** 按三个固定断点还原允许的观察值。旧探针只见检查器空输入退出，不能算新候选的运行中失联。 */
function interruption(index,second){
  check([0,1,2].includes(index))
  const running=second?['写入','启动']:['写入','启动','空输入退出']
  const evidence=index===1&&second?{输入写完未关闭:true,失联后检查器已退出:true}:{}
  return {宽度:[1440,1280,1024][index],中断时:index===0?'已授权':'已领取',重开:index===0?'已失效':'待核实',
    观察:[['写入','批准未领取'],running,['写入','启动','正常退出']][index],写入:1,命令回执:0,...evidence,
    旧待办失效:true,旧决定被拒:true,原回合待核实:true,重开新增执行:0,取消退出保留原窗:true}
}

/** 比对本批虚构对照、两进程阳性和手选目录。缺少系统级审计时保留未知，不把应用层观察扩大到操作系统。 */
function externalHistory(data,second){
  const probe={主进程阳性:7,服务阳性:7,已选目录枚举阳性:true,已选文件打开阳性:true,
    外部读取尝试:0,外部枚举尝试:0,外部其他访问:0,两进程签收:true}
  check(equal(data.外部历史,{来源:'本批隔离实窗',模拟来源:['Mira','Orca','CLI'],启动已有文件:3,手选前随机记录:3,
    原件一致:6,隔离搜索路径无Orca入口:true,手选后项目:2,本地问答记录:0,实窗读取次数:null,实窗枚举次数:null,
    ...second?{应用层观察:probe}:{}}),'外部历史边界未核实')
}

/** 按 mode 核实单次真实提议与审批终态。第四候选另查同号重交，不能让老报告的不同请求竞争冒充去重。 */
function blockProof(mode,data,fourth){
  exactKeys(data,'操作 来源 '+block)
  check(data.操作==='脚本代点'&&data.来源==='真实第三方 Codex'&&data.范围==='虚构双仓固定表头'&&data.请求===1)
  check(data.额外窗口===0&&data.费用===null&&Number.isSafeInteger(data.进度次数)&&data.进度次数>0&&data.进度次数<=32&&data.开发用量>0)
  measured({...data,实报Token:data.开发用量})
  if(mode==='w20-changes'){
    // 再次提请许可不能抹掉先前两次本人编辑，唯一成功的写入须另有回执。
    check(equal(data.结果,{写入:1,命令:0,失效:2,重提新许可:true,后续编辑保留:2,回执:1,旧待办失效:true,
      原回合待核实:true,下游未启动:1}),'原件漂移与审批回执不符')
    return resultValues(data)
  }
  if(cuts.includes(mode)){
    // 不接受另一时点、旧探针或重开时补做测试所得的结果。
    check(equal(data.结果,interruption(cuts.indexOf(mode),true)),'失联与重开事实不一致')
    return resultValues(data)
  }
  // 拒测必须已写入，拒写则保持原件。两者都不可用撤销结果伪造没有写入的状态。
  const writes=Number(mode==='w20-block-test')
  const refusal={写入:writes,命令:0,拒绝:1,回执:writes,结算:'stopped',旧待办失效:true,重交冲突:true,并发批准请求:2*writes}
  const undo={写入:2,命令:0,回执:2,独立反向许可:true,原操作及时间可查:true,原备注保留:true,并发批准请求:4,原回合待核实:true}
  if(fourth&&writes){
    // 原号重读、异义拒绝与第二次新请求的冲突须同时具备。独立比对附加字段，不增加公共嵌套清单的取值。
    const {同号核验,...base}=data.结果
    check(equal(同号核验,{同号重读:true,同号异义拒绝:true,写入:1,命令:0,允许:1,已领取:1,回执:1}),'同号核对缺证')
    check(equal(base,refusal))
    return resultValues({...data,结果:base})
  }
  check(equal(data.结果,mode==='w20-block-undo'?undo:refusal))
  resultValues(data)
}

/** 按已核实的安装版序号 edition 核对业务回执、模拟和真实计量。旧版原件只能沿用当版字段。 */
function projectValues(mode,data,edition){
  const second=edition>=1
  if(mode.startsWith('w20-block-')||mode==='w20-changes'||cuts.includes(mode))return blockProof(mode,data,edition>=3)
  if(mode==='roots')externalHistory(data,second)
  // 旧检查只对照退出字段名，关窗丢稿或迟到回执触发调度也会被接纳。两份候选原件均使用同一顺序和计数。
  if(mode==='exit')check(equal(data,{
    操作:'脚本代点',来源:'本机模拟队列与主窗真实退出流程',主窗新增:0,外部请求:0,模拟启动:2,未决停止:1,仍在运行:1,排队:1,
    关面板原稿保留:true,标题栏取消:1,系统退出取消:1,未保存类别:['队列草稿','项目草稿'],提示无正文:true,关闭后新增启动:0,
    截图:['暂停未决-1440.png'],重开:{原库重开:true,原尝试待核实:2,模拟迟到回执:2,迟到回执新增启动:0,
      主动调度新增启动:1,最终占用:0,外部请求:0,新增窗口:0,宽度:[1440,1024,1280],
      截图:['重开核对占用-1280.png','旧回执不调度-1280.png','主动调度清单-1280.png']}
  }),'退出前保稿或重开后的调度事实不符')
  if(mode==='w20-recovery')check(equal(data.结果,[0,1,2].map(i=>interruption(i,second))),'三种断点必须按本版探针逐一核实')
  const login=mode.startsWith('w20-login'),pair=mode.startsWith('w20-pair')
  const project=mode.startsWith('w20-'),queue=wrapped.includes(mode)
  const source={'desk-check':'独立工作区入口',exit:'本机模拟队列与主窗真实退出流程','w20-login':'本机 Codex 与已选第三方',
    'w20-pair':'已选第三方','w20-login-offline':'本机合成对照','w20-pair-offline':'本机合成对照',
    'w20-receipt':'本机模拟接收','w20-queue':'本机模拟队列','w20-dependency':'本机模拟队列','w20-schedule':'本机模拟队列'}
  // 队列与工作台都用脚本代点，是否外发须再与实际来源、许可及回执分别对照。
  const expected=source[mode]??(project?'本机合成提议':live.has(mode)?'真实第三方 Codex':'本机业务核对')
  // 第七版实窗必须两次并列核对原规则与本步输入；旧版只有文字回查，不能替代三档原图。
  const paired=edition>=6&&mode==='rules'
  exactKeys(data,'操作 来源 '+(project||queue?'':'主窗新增 ')+fields[mode]+(paired?' 同任职规则对照 截图':''))
  if(paired)check(data.同任职规则对照===2&&data.项目规则分钟===10&&data.本次分钟===5&&data.后续分钟===10&&
    data.独立已确认计划===2&&data.项目调度===0&&data.任职默认==='Codex'&&equal(data.步骤引擎,['Antigravity','Codex']))
  check(data.操作===(login?'脚本代点写入并单独确认新版':'脚本代点')&&data.来源===expected,'实际执行来源不符')
  if(!project&&!queue)check(data.主窗新增===0)
  if(project)check(data.外发===(live.has(mode)?2:0))
  // 已停止的首项没有实报用量。终止本机跟踪并不能反推远端状态、已用 Token 和费用。
  if(login)loginProof(data)
  if(pair&&live.has(mode))check(data.两路.length===2&&data.两路[0].tokens===null&&Number.isSafeInteger(data.两路[1].tokens))
  resultValues(data)
  if(!project&&live.has(mode))deliveryLedger(mode,data,second)
}

/** 核对双仓审批和复核的正式回执。第四候选的原件变化组，除提交后的拒绝还须验证缺补测时的服务阻断。 */
function handoff(mode,data,fourth){
  exactKeys(data,'开发用量 进度次数 响应字节 操作 复核用量 审批 交付 手动补样入口 仅核对一项时阻断提交 重开只展开第二项 首版只读可查')
  const approval=approved()
  // 工作区服务自行结算后才有步骤完成。前三个审批截面与专用组仍必须是零，复核步骤一律尚未启动。
  if(mode==='w20-desk-accept')approval.结果.已完成步骤=1
  check(data.操作==='脚本代点'&&data.手动补样入口===true&&data.仅核对一项时阻断提交===true&&
    data.重开只展开第二项===true&&data.首版只读可查===true&&equal(data.审批,approval))
  check(data.进度次数<=32&&Array.isArray(data.复核用量)&&data.复核用量.length===3&&[...data.复核用量,data.开发用量,data.进度次数,data.响应字节].every(n=>Number.isSafeInteger(n)&&n>0))
  // 双仓原件受改动时会显示旧依据失效，旧审核与原测试证据应同时保留。
  // 从第四候选起只在独立实装组核验首版读回延迟。缺字段、额外计数或与普通漂移对照混用均拒绝。
  const stale=mode==='w20-stale'
  if(stale)check(fourth&&staleViewProof(data.交付.旧版展示)===true)
  const changed=mode==='w20-changed'||stale
  const edition=changed?{阶段:'旧依据失效',已提交:true,已验收:false,旧验收已拒绝:true,原测试和复核保留:true,重新核对无可用决定:true}:
    {阶段:'已验收',先提交后验收:true}
  const stages=changed?['服务变化拒绝验收','变更后保留旧回执']:['首版退回意见','新版待补测','本版补测回执','独立复核回执','提交待验收','本版已验收']
  // 每种结局只采用同次交付卡明列的证据。复核三次传输中仅最后一次是针对二版的独立复核。
  check(equal(data.交付,{宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:!changed,...(changed?{用户修改保留:true}:{}),虚构用例单独新增:true,
    首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{...edition,测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02']},
    // 首版旧核对号与二版有效核对号应分别拒绝。不能借原件漂移后的冲突倒推补测前可用操作。
    ...(stale?{旧版展示:data.交付.旧版展示}:{}),
    ...(changed&&fourth?{补测前阻断:{旧版决定拒绝:true,缺测试提交拒绝:true,缺测试验收拒绝:true,新增决定:0,新增尝试:0}}:{}),
    计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:stages.map(s=>'双仓交付-'+s+'-1280.png')}))
}

/** 断线与停止只核对本次观测量，工作台摘要另于整包构建。模拟进度不可记成成功的外发。 */
function stopped(mode,data){
  if(mode==='offline'){
    check(equal(data,{来源:'本机模拟',实收字节:100,重开待核实:1,占用保留:true}))
    return
  }
  // 工作台单独报告入口摘要，不得借它取代当前静态构建摘要。
  const real=mode==='disconnect'
  exactKeys(data,'build 来源 请求 HTTP状态 请求字节 首块字节 实收字节 确认断开 完整候选 重开待核实 占用保留')
  check(typeof data.build==='string'&&digest.test(data.build)&&data.来源===(real?'真实中转':'本机模拟')&&
    data.请求===Number(real)&&data.HTTP状态===(real?200:null)&&data.确认断开===real&&data.完整候选===0)
  check([data.请求字节,data.首块字节,data.实收字节].every(n=>Number.isSafeInteger(n)&&n>=0)&&data.首块字节>0&&
    (real?data.请求字节>0&&data.实收字节===data.首块字节:data.请求字节===0&&data.实收字节===0)&&data.重开待核实===1&&data.占用保留===true)
}

/** 按各自原生驱动的回执核对第八候选。仅导出过期组额外返回真值，其余组严格依靠异常和实际逐次计量判定。 */
function validateEighth(mode,data){
  let count=0
  const record=row=>{measured(row);count++}
  // 撤销、拒测分支不得携带第二份开发或复核传输。组织到期只做两轮验证，不触发正文投递。
  if(Object.hasOwn(undoShots,mode))undoProof(mode,data,record)
  else if(Object.hasOwn(refusalShots,mode))refusalProof(mode,data,record)
  else if(mode==='org-expire')orgExpiryProof(mode,data,record)
  else if(mode==='export-expire')check(exportExpiryProof(mode,data,record)===true)
  else directChatProof(mode,data,record)
  // 两组主会话第四句各有独立的四次核验和一次答复。实测用量缺失时保留空值，不得少记传输。
  const expected=mode==='org-expire'?8:mode==='export-expire'?11:Object.hasOwn(directChatShots,mode)?20:1
  check(count===expected,'实传笔数不符')
}

/** 对照当前候选及场景固定计数。不得用预检版、另一件同名产品或已有合成回执证明实际第三方调用。 */
export function validate(report,proof){
  exactKeys(report,'时间 场景 实际外发模式 原件 结果')
  const {场景:mode,结果:data,时间:at}=report
  const edition=versions.findIndex(v=>v.product===proof.安装.产品)
  const second=edition>=1,third=edition>=2
  // 首二包都没有第三候选的额外观察点。同名场景也须对照本版合同，例如仅收到断管不算已解析迟到帧。
  check(edition>=0&&(third||!Object.hasOwn(currentShots,mode)),'候选未提供此项能力')
  // 无 Git 走本人的系统选框。旧包没有该角色，不能从专用纸面样本或普通带工具的文档批次补填。
  if(mode==='docdesk-nogit'||mode==='desk-material'||mode==='desk-relocate')check(edition>=5,'缺少第六候选工作区')
  // 三个独立项目的普通工作区不能由预置简报替代。两组到期场景必须在原面板等到自然失效。
  if([...crossModes,'queue-blocked','brief-desk','w20-review-drift','doc-expire','queue-expire'].includes(mode))check(edition>=6,'缺少第七候选的原位核对')
  if(mode==='w20-review-time'||Object.hasOwn(eighthShots,mode)||Object.hasOwn(deskShots,mode))check(edition>=7,'缺少第八候选的原窗证据')
  const added=[...Object.keys(extraShots),...cuts,'w20-late','w20-changes','qtransfer','qreceive','qmemory','paper-conflict','paper-native','w20-desk-accept','ime']
  check(second||!added.includes(mode),'首包无此交付能力')
  check(typeof mode==='string'&&typeof at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{6})?\+00:00$/.test(at)&&Number.isFinite(Date.parse(at)))
  // 每个场景的启动次数和新库数由控制器分支决定，未允许重开的批次只认一次。
  const counts={basic:[5,9],'w20-schedule':[2,2],'w20-recovery':[3,6]}
  const [profiles,starts]=Object.hasOwn(counts,mode)?counts[mode]:[1,reopened.includes(mode)||Object.hasOwn(deskShots,mode)?2:1]
  check(equal(report.原件,{...proof,profiles,starts}),'实装原件或启动次数不符')
  // 不接纳只允许安装前执行的代点预演。负载才允许同一场景同时有空载和实际投递。
  const n=mode==='load'?data.transmission.count:(mode==='ime'||mode.startsWith('native'))?2:undefined
  if(mode==='load')check([0,1,4].includes(n))
  const actual=mode==='load'?n>0:live.has(mode)
  check(report.实际外发模式===actual,'执行阶段不符')
  // 通用场景只复用旧的结果字段契约，不接纳 W19 的产品登记和送存资格。
  if(common.includes(mode))check(resultSchema({mode,n,live:actual}).safeParse(data).success,'通用实窗回执不符')
  else if(Object.hasOwn(eighthShots,mode))validateEighth(mode,data)
  else if(Object.hasOwn(orderShots,mode))check(orderProof(mode,data))
  else if(Object.hasOwn(inboxShots,mode))check(inboxProof(mode,data))
  // 专用目录和预设项目不能替代用户手选与主会话拆单。两种普通入口均需保留第二次启动后的独立事实。
  else if(Object.hasOwn(deskRootsShots,mode))check(deskRootsProof(mode,data)===true)
  else if(Object.hasOwn(deskSplitShots,mode))check(deskSplitProof(mode,data)===true)
  else if(['w20-accept','w20-changed','w20-stale','w20-desk-accept'].includes(mode))handoff(mode,data,edition>=3)
  else if(['offline','disconnect','disconnect-offline'].includes(mode))stopped(mode,data)
  else if(Object.hasOwn(replayShots,mode)){
    // 本版用同一申请重交确认，旧模拟签收必须遭到拒绝。与仅核对 v2 可见的旧演练分开。
    check(edition>=3&&!actual,'重交验证仅限第四候选及以后本机组')
    replayProof(mode,data)
  }
  else if(Object.hasOwn(timeoutShots,mode)){
    // 同一原窗的原生等待先结束，不能归为关窗失效，也不能把十分钟申请期限当成项目仍在等待的证明。
    check(edition>=3,'待批超时仅限第四候选及以后')
    // 第四候选的真实失败必须留作历史对照。修复版只有静置页主动移除原批准按钮才满足归档条件。
    if(edition>=4)check(data.结果?.静置面板==='已失效'&&data.结果.重读前申请==='已失效'&&
      data.结果.原页提示秒===100,'原窗未明确等待时限或未自动撤下旧审批')
    timeoutProof(mode,data,measured)
  }
  else if(Object.hasOwn(pendingShots,mode)){
    // 标题栏退出后必须以新进程打开同一原库。关闭面板、模拟重开和空闲超时不能替代该证据。
    check(edition>=3,'待批重开仅限第四候选及以后')
    pendingProof(mode,data,measured)
  }
  else if(Object.hasOwn(visitShots,mode)){
    // 第四候选修正了重入时误撤新印记的问题。前版、目录预检和合成提议均不具备此项实装证据。
    check(edition>=3,'换任待批证据仅限第四候选及以后')
    visitProof(mode,data,measured)
  }
  else if(Object.hasOwn(thirdShots,mode))thirdProof(mode,data,measured)
  else if(mode==='roots-boundary'){
    // 首两包无内核正控。附加层与普通目录原件须各自完整通过，不能把共享冲突当作零枚举证明。
    check(third)
    projectValues('roots',boundaryProof(mode,data),edition)
  }
  else if(Object.hasOwn(successionShots,mode))successionProof(mode,data,measured)
  else if(Object.hasOwn(planShots,mode))planProof(mode,data,measured)
  else if(Object.hasOwn(blockedShots,mode))blockedProof(mode,data)
  // 本地简报只接受逐轮取权、代表事项与最早期限分开、手调后仍零调用的整份核验。
  else if(Object.hasOwn(briefDeskShots,mode))check(briefDeskProof(mode,data)===true)
  else if(Object.hasOwn(expiryShots,mode))expiryProof(mode,data,measured)
  else if(Object.hasOwn(queueExpiryShots,mode))queueExpiryProof(mode,data,measured)
  else if(Object.hasOwn(materialShots,mode))materialProof(mode,data)
  else if(Object.hasOwn(relocateShots,mode))relocateProof(mode,data)
  else if(Object.hasOwn(docsShots,mode))docsProof(mode,data,measured)
  // 复核原答在交付前遇到原件变化，不能计作已签收或借用提交后变化的证明。两阶段截图仍在本批原目录。
  else if(mode==='w20-review-drift')check(reviewDriftProof(mode,data,measured)===true)
  // 跨项目历史组须本批两个任职同名资料互斥、重载一致且重读未新增投递，不能沿用普通历史批次。
  else if(crossModes.includes(mode))check(crossProof(mode,data,measured)===true)
  else if(mode==='w20-ownership'||mode==='w20-review-time'){
    // 复核在途绑定须与同一份完整交付回执逐项相符。冷启图不能脱离原题号目录或替代任一审批步骤。
    handoff('w20-desk-accept',data.交接,edition>=3)
    if(mode==='w20-review-time')timedOwner(data,measured)
    else ownerProof(mode,data,measured)
  }
  else if(mode==='w20-late'){
    // 旧版仅观测到断管。第三候选必须看见本次服务的打断原因和重开仍然唯一的拒收事件，不能借用旧空值。
    exactKeys(data,'来源 操作 外发 HTTP状态 请求字节 响应字节 耗时毫秒 实报Token 费用 原窗')
    check(data.来源==='已选第三方'&&data.操作==='脚本代点'&&data.外发===1&&data.HTTP状态===200&&data.实报Token!==null)
    measured(data)
    const refusal=third?{服务拒绝原因:'已请求打断',原帧已解析:true,迟到未采纳:1,重开原事件一致:true}:{服务拒绝原因:null}
    check(equal(data.原窗,{已核验后打断:true,原管道首次交接:1,服务关闭:true,完成结算:0,待核实:1,占用:1,启动:1,
      已用:1,审批:0,重开:true,原尝试一致:true,重开新增启动:0,自动补发:0,额外窗口:0,...refusal}))
  }
  else if(Object.hasOwn(extraShots,mode))extraProof(mode,data,measured,third)
  else{
    check(Object.hasOwn(fields,mode),'场景未登记')
    projectValues(mode,data,edition)
  }
  return Buffer.from(safeJson(report))
}

/** 只识别明示截图数组。基本组的外层已汇总嵌套图名，其他组不得重复列图或附带未登记的图。 */
function declarations(data){
  if(data===null||typeof data!=='object')return []
  const names=[]
  for(const [key,value] of Object.entries(data)){
    if(key!=='截图')names.push(...declarations(value))
    else{
      check(Array.isArray(value)&&value.length&&value.every(name=>typeof name==='string'),'截图清单格式不符')
      names.push(...value)
    }
  }
  return names
}

/** 为本次报告确定唯一的原图与目标位置。双仓只读唯一题号目录，保留两档名额的相同图名，禁止静默补图。 */
export function groups(root,report,archived){
  const {场景:mode,结果:data}=report
  if(mode==='basic')return [{folder:'basic',names:data.截图}]
  if(['verify','w20-accept','w20-changed','w20-stale','w20-desk-accept','w20-ownership','w20-review-time','w20-review-drift'].includes(mode)){
    const dirs=archived?['']:readdirSync(root).filter(f=>/^evidence-W17-[0-9a-f]{16}$/.test(f))
    check(dirs.length===1,'双仓交付来源不唯一')
    // 计时同样需要原交付十张图和一次冷启，不能因复核器返回了用量就跳过原窗核对。
    const owned=mode==='w20-ownership'||mode==='w20-review-time'
    const delivery=owned?data.交接:data
    const names=[...delivery.审批.截图,...delivery.交付.截图]
    if(owned){
      check(equal(data.截图,[ownerShots['w20-ownership']+'.png']))
      names.push(...data.截图)
    }
    return [{folder:dirs[0],names}]
  }
  // 先以固定标签和尺寸核对完整名单，之后只使用这里的常量访问磁盘。JSON 不能指定其他路径。
  // 从第七候选开始，规则组同时核对开发与复核。图片选择沿用业务校验的版次，不能让新包退回旧图清单。
  const pair=mode==='rules'&&versions.findIndex(v=>v.product===report.原件.安装.产品)>=6
  const key=mode==='roots-boundary'?'roots':pair?'rules-review':mode
  const names=Object.hasOwn(shots,key)?shots[key].split(' ').map(name=>name+'.png'):[]
  if(mode==='w20-schedule'){
    const runs=data.结果.结果
    check(equal(runs.map(row=>row.名额),[1,2])&&equal(declarations(data),[...names,...names]))
    return runs.map(row=>{
      check(equal(row.截图,names),'名额截图清单不符')
      return {folder:'shots',sub:row.名额+'名额',names}
    })
  }
  check(equal(declarations(data).sort(),[...names].sort()),'截图名称或数量不符')
  return names.length?[{folder:'shots',names}]:[]
}

/** 核对送存目录和归档目录的物理身份，返回已完整解码核验的 PNG 快照。既有库和其他截图不参与。 */
function pictures(root,group,archived){
  const folder=archived?root:join(root,group.folder),parent=directory(folder)
  const child=group.sub?join(folder,group.sub):folder,id=directory(child)
  const files=[]
  for(const name of group.names){
    const match=/^[\u4e00-\u9fffA-Za-z0-9-]+-(1024|1280|1440)\.png$/.exec(name)
    check(match,'截图名称不符')
    // screenshot 内已有 checkImage、原件身份、颜色配置、压缩流、行数与附带块校验。
    const bytes=screenshot(join(child,name),Number(match[1]))
    files.push({name,bytes,sub:group.sub})
  }
  if(archived&&group.sub)check(equal(readdirSync(child).sort(),[...group.names].sort()),'名额目录有额外文件')
  check(directory(child)===id&&directory(folder)===parent,'截图目录发生变化')
  return files
}

/** 单批索引只记固定批名、原件身份、启动次数和摘要。不推算调用数、未知用量或费用，报告中的空值原样保留。 */
function listing(id,report,files){
  const {场景,实际外发模式,原件}=report
  const entries=files.map(({name,bytes,sub})=>({文件:sub?sub+'/'+name:name,字节:bytes.length,摘要:hash(bytes)}))
  return Buffer.from(safeJson({批次:id,场景,实际外发模式,原件,截图数:files.length-1,清单:entries}))
}

/** 两种模式共享校验。保存需同批候选回执与显式白名单，复查只看归档内报告、图与末尾索引。 */
function collect(root,id,proof,archived){
  const identity=directory(root),raw=snapshot(join(root,'result.json'),8*1024*1024)
  const report=parse(raw),bytes=validate(report,proof)
  if(!archived){
    const original=parse(snapshot(join(root,'candidate.json'),65536))
    check(equal(original,report.原件),'同批候选回执不符')
  }else check(raw.equals(bytes),'归档报告发生变化')
  // 每个允许的文件均从受核验快照归档。报告不带图片字段时，不根据目录中的其他图片推测来源。
  const files=groups(root,report,archived).flatMap(group=>pictures(root,group,archived))
  files.push({name:'result.json',bytes})
  const index=listing(id,report,files)
  files.push({name:indexName,bytes:index})
  // 原运行目录可有其他本机文件，归档则必须恰好包含已登记报告、索引及截图。
  if(archived){
    const allowed=new Set(files.map(f=>f.sub??f.name))
    check(equal(readdirSync(root).sort(),[...allowed].sort()),'归档有额外文件')
    check(snapshot(join(root,indexName),65536).equals(index),'核验索引不符')
  }
  check(directory(root)===identity,'批次目录发生变化')
  return {id,files,index}
}

/** 独占创建批次，每件写入前复查目标物理目录。最后写索引并回读，保留任何已有材料和中断现场。 */
function publish({base,proof,guard},{id,files,index}){
  const folder=join(base,id)
  guard()
  mkdirSync(folder)
  const root=directory(folder),subdirs=new Map()
  // 两档名额共用图名，只能在当前已认领的批次根下各自新建子目录。
  for(const {name,bytes,sub} of files){
    guard()
    check(directory(folder)===root,'归档批次被替换')
    const target=sub?join(folder,sub):folder
    if(sub&&!subdirs.has(sub)){
      mkdirSync(target)
      subdirs.set(sub,directory(target))
    }
    // 名额目录不得被换成链接。同名结果或半成品都不能覆盖，也不回滚清除人工材料。
    check(directory(target)===(sub?subdirs.get(sub):root),'归档子目录发生变化')
    writeFileSync(join(target,name),bytes,{flag:'wx'})
  }
  guard()
  check(collect(folder,id,proof,true).index.equals(index)&&directory(folder)===root,'归档回读不符')
}

/** 将底层错误封装为固定原因。只回显已批准的八位批次短名，拒绝将路径或输入正文携带到命令行。 */
function guarded(id,action){
  try{return action()}
  catch(error){
    const reason=error instanceof ArchiveError?error.message:'缺少原件、格式不符或目标已存在'
    throw new ArchiveError((id?id+' ':'')+reason)
  }
}

/** 命令行只认八位短名。测试注入全新根及占位摘要，真实仓库始终核对已登记包。复查不需要原临时目录或已装程序。 */
export function archive(args,root=repo,testPin){
  const [op,...ids]=args
  const command=typeof op==='string'&&/^--(check|save)(?:-r([2345678]))?$/.exec(op)
  check(command&&(command[1]==='check'||ids.length)&&ids.every(id=>typeof id==='string'&&batch.test(id))&&
    new Set(ids).size===ids.length,'请指定合法且不重复的八位批次')
  // 先固定单一版本。这里的选择同时约束来源、安装身份、摘要和输出位置，历次候选均独立读取，仅第八候选可首次归档。
  const save=command[1]==='save',version=versions[Number(command[2]??1)-1]
  // 导入时不得通过传入同一仓库的别名切换登记。真实根及其等价路径始终只认运行器的固定摘要。
  const working=directory(resolve(root))===directory(repo)
  check(!working||version.trial==='w20-r8'||!save,'旧版已经冻结')
  const pin=working?version.pin:testPin
  // 封装前的全零和全一也是 64 位字符串。先拒绝占位值，避免冒用登记或误读其他候选目录。
  check(pin&&[pin.package,pin.manifest].every(value=>typeof value==='string'&&digest.test(value)&&!/^([01])\1{63}$/.test(value)),'候选尚未登记')
  // 移出仓库后原核验器会找不到冻结批次。仅真实只读命令改读独立目录，测试根和新写入都不得借用归档。
  const evidence=working&&!save?historyEvidence:join(root,'docs','evidence')
  const stage=join(evidence,'p4-'+version.trial),parent=directory(stage),base=join(stage,'实装')
  const proof=basis(stage,pin,version)
  if(!save){
    const before=directory(base),names=ids.length?ids:readdirSync(base).sort()
    check(names.length&&names.every(name=>batch.test(name)),'归档目录不完整')
    for(const id of names)guarded(id,()=>collect(join(base,id),id,proof,true))
    check(directory(base)===before&&directory(stage)===parent&&equal(basis(stage,pin,version),proof),'原件复查发生变化')
    return names
  }
  // 全部指定批次先完成验证才写入。只读短名对应目录，不扫描其他运行批次或仓库状态。
  const release=join(root,'release'),origin=directory(release)
  let target=lstatSync(base,{throwIfNoEntry:false})?directory(base):null
  const batches=ids.map(id=>guarded(id,()=>{
    check(!lstatSync(join(base,id),{throwIfNoEntry:false}),'批次已存在')
    return collect(join(release,'bandi-w20-'+id),id,proof,false)
  }))
  check(directory(release)===origin&&directory(stage)===parent&&equal(basis(stage,pin,version),proof),'送存来源发生变化')
  if(!target){mkdirSync(base);target=directory(base)}
  /** 每一件都复查已选父目录，防止首件写入后同名目录被替换。 */
  function guard(){
    check(directory(stage)===parent&&directory(base)===target,'父目录发生变化')
  }
  for(const group of batches)guarded(group.id,()=>publish({base,proof,guard},group))
  return ids
}

if(process.argv[1]&&resolve(process.argv[1])===entry){
  try{console.log('核验完成',guarded('',()=>archive(process.argv.slice(2))).join(' '))}
  catch(error){
    console.error('归档未完成，'+error.message)
    process.exitCode=1
  }
}
