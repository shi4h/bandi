import {nativeTools,nativePolicy} from './nativeMode'
import {Sources} from './sources'
import {initializeChatIsolation,isolationFor,verifyChatIsolation} from './chatIsolation'
import type {LocalProjects} from './localProjects'
import type {AgentManager} from './agentManager'
import type {Candidate} from '../shared/projectIndex'
import {memorySchema} from './memory'
import {feedbackSchema} from './feedback'
import {cardReceiptSchema} from './cardReceipts'
import {reviewSchema} from './review'
import {exportSchema} from './exportLedger'
import {revisionSchema} from './revision'
import {documentSchema} from './document'
import {dispatchSchema} from './dispatchSchema'
import {taskSchema} from './task'
import {historySchema} from './history'
import {checkTools} from './tools'
import {chatTarget,type CliEngine,type DraftChoice,type RoleSettings} from '../shared/local'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {join} from 'node:path'

const personalFile={name:'bandi-p1.sqlite',appId:0x42445031,version:7}
// W13 新建演练库才有原任务期限、影响与交接凭据。旧库缺少依据，只读拒绝，不能推断旧等待段。
const trialFile={name:'bandi-p2.sqlite',appId:0x42445032,version:5}
// 第三阶段按本人决定独立建库。旧模拟成功记录与个人目录聊天均无真实分工凭据，不可成为新队列的执行依据。
const nativeFile={name:'bandi-workspace.sqlite',appId:0x42445731,version:1}
const nativeConnections=new WeakSet<DatabaseSync>()

/** 仅认可服务亲自核过的本机工作区连接，未装配客户端时也必须禁止模拟领取与伪造回执。 */
export function isNativeWorkStore(db:DatabaseSync):boolean {
  return nativeConnections.has(db)
}
// 操作许可与原任务同库提交。使用独立文件和应用号，避免把以往只读的模拟待批编号变成可执行许可。
const approvalFile={name:'bandi-p3-auth.sqlite',appId:0x42445033,version:1}
const approvalConnections=new WeakSet<DatabaseSync>()
// 独立复核需要双仓和第二任职，不能用单目录审批库推断这些授权。仅新演练包同时具备两种能力。
const deliveryFile={name:'bandi-p3-review.sqlite',appId:0x42445233,version:1}
const deliveryConnections=new WeakSet<DatabaseSync>()

/** 仅登记已经通过独立应用号和版本核验的连接，普通任务投影不探测新表或历史库。 */
export function isReviewStore(db:DatabaseSync):boolean {
  return deliveryConnections.has(db)
}

/** 只认本服务已按专用库名称、应用号和版本核准的连接。模拟库和外部只读连接始终不能解析操作许可。 */
export function isApprovalStore(db:DatabaseSync):boolean {
  return approvalConnections.has(db)
}

export type Address = {scopeId:string; chatId:string}
export type Chat = {chatId:string; title:string; revision:number; project?:Candidate}
type Identity = {
  scopeId:string; scope:string; botId:string; bot:string; avatar:string
  permission:number; skill:string; description:string; skillRevision:number; defaultEngine:string
}

// 个人入口和直接联系共享任职，但各自有独立聊天。目录和外部线程均不参与归属判定。
const schema = `
  CREATE TABLE scopes(id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL);
  CREATE UNIQUE INDEX personal ON scopes(kind) WHERE kind='personal';
  CREATE TABLE skills(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, description TEXT NOT NULL);
  CREATE TABLE bots(id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT NOT NULL,
    enabled INTEGER NOT NULL, skill TEXT NOT NULL REFERENCES skills, engine TEXT NOT NULL);
  CREATE TABLE posts(scope TEXT REFERENCES scopes, bot TEXT REFERENCES bots, active INTEGER NOT NULL,
    permission INTEGER NOT NULL, PRIMARY KEY(scope,bot)) WITHOUT ROWID;
  CREATE TABLE chats(scope TEXT, id TEXT, bot TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    engine TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(scope,id), FOREIGN KEY(scope,bot) REFERENCES posts(scope,bot)) WITHOUT ROWID;
  CREATE TABLE sources(scope TEXT, chat TEXT, id TEXT, path TEXT NOT NULL, version TEXT NOT NULL,
    location TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(scope,chat,id), FOREIGN KEY(scope,chat) REFERENCES chats(scope,id)) WITHOUT ROWID;
  CREATE TABLE receipts(id TEXT PRIMARY KEY,digest TEXT NOT NULL,revision INTEGER NOT NULL,
    scope TEXT NOT NULL,chat TEXT NOT NULL,FOREIGN KEY(scope,chat) REFERENCES chats(scope,id));
  CREATE TABLE attempts(id TEXT PRIMARY KEY, scope TEXT NOT NULL, chat TEXT NOT NULL, state TEXT NOT NULL,
    calls INTEGER NOT NULL, FOREIGN KEY(scope,chat) REFERENCES chats(scope,id));
  -- 每次校验任职和准备输入都查询待核实数，历史终态增长时避免反复扫描所有旧尝试。
  CREATE INDEX pending_attempts ON attempts(scope,chat) WHERE state IN ('unknown','running');
`

// 隔离试验使用独立文件和标记，只有创建新库时允许在同一事务建立组织表。
type Extension={initialize:(db:DatabaseSync,scope:string)=>void,approval?:true,delivery?:true,chatIsolation?:true,nativeWork?:true}

/** 构造与初始化共用本地服务选定的试验类别。旧入口仍查原文件，页面不能自行传入库名或路径。 */
function storage(extension?:Extension) {
  // 同一连接只有一个用途。新产品不能用演练审批或旧复核库初始化，也不能降级到无隔离标志的会话。
  if(extension?.nativeWork){
    if(extension.approval||extension.delivery||!extension.chatIsolation)throw Error('DATABASE_CONFLICT')
    return nativeFile
  }
  if (extension?.delivery) return deliveryFile
  if (extension?.approval) return approvalFile
  return extension?trialFile:personalFile
}

/** 只初始化全新库。历史骨架打开即改写 pending，故不复用其构造函数或猜测旧库版本。 */
function initialize(db:DatabaseSync,extension?:Extension) {
  const scope = randomUUID()
  db.exec('BEGIN')
  db.exec(schema)
  // 新库绑定最近查看位置，仅保存本产品的范围和聊天编号，恢复时另验当前任职。
  db.exec(historySchema)
  // 仅全新库建立提议记录。引用指向已完成回答，草案和长期记忆互不授予操作权限。
  db.exec(taskSchema)
  // 调度和问答各用独立尝试，任务等待核实不会锁住原聊天或占用问答回合。
  db.exec(dispatchSchema)
  // 草案和记忆决定也占用全局请求号，防止同号跨操作改变意图。
  db.exec(cardReceiptSchema)
  // 首版与引用依赖已领取的任务尝试。仅在全新库创建，旧文件不补表。
  db.exec(documentSchema)
  // 仅新库启用按文档版本绑定的退回、核对和同一步骤重做，不对旧版推断历史决定。
  db.exec(feedbackSchema)
  db.exec(revisionSchema)
  // 验收决定与每次文件写入分别留证，只在新库启用，旧版本没有授权记录可供推断。
  db.exec(reviewSchema)
  db.exec(exportSchema)
  db.exec(memorySchema)
  db.exec(`CREATE TABLE last_view(scope TEXT PRIMARY KEY,chat TEXT NOT NULL,
    FOREIGN KEY(scope,chat) REFERENCES chats(scope,id))`)
  db.prepare("INSERT INTO scopes VALUES(?,'personal','个人空间')").run(scope)
  // 任职只属于本库的个人范围，失败整体回滚，重启也不能复活已停用的任职。
  db.exec(`INSERT INTO skills VALUES('organize',1,'整理文本和表格，保留出处并列出冲突');
           INSERT INTO bots VALUES('research','资料 Bot','资',1,'organize','Codex')`)
  db.prepare("INSERT INTO posts VALUES(?,'research',1,1)").run(scope)
  // 两个入口都不预填消息，不建立执行会话。
  for (const title of ['主会话','资料 Bot']) {
    db.prepare("INSERT INTO chats(scope,id,bot,title) VALUES(?,?,'research',?)").run(scope,randomUUID(),title)
  }
  // 只有本轮明确启用对话约束的独立新库才创建策略，此处仍在建库事务，不能暴露未绑策略的主会话。
  if(extension?.chatIsolation)initializeChatIsolation(db)
  extension?.initialize(db,scope)
  const {appId,version}=storage(extension)
  db.exec(`PRAGMA application_id=${appId}; PRAGMA user_version=${version}; COMMIT`)
}

/** 对本入口同名文件先只读核对库标识与版本。版本不符不补表、不迁移或清理。 */
function checkVersion(path:string,appId:number,version:number,chatIsolation:boolean) {
  const probe=new DatabaseSync(path,{readOnly:true})
  try {
    if (probe.prepare('PRAGMA application_id').get()?.application_id!==appId ||
        probe.prepare('PRAGMA user_version').get()?.user_version!==version) throw Error('DATABASE_CONFLICT')
    // 第三候选须有建库时签入的逐对话要求，缺证时在可写连接创建前关停。
    if(chatIsolation)verifyChatIsolation(probe)
  } catch {
    // 版本不明和非本产品文件均须保留原件，不重建同名库。
    throw Error('DATABASE_CONFLICT')
  } finally {probe.close()}
}

/** 个人、组织与操作试验分别核验文件及版本，不向已有库补表或转移原有业务记录。 */
export class Records {
  readonly db:DatabaseSync
  readonly chatIsolation:boolean
  readonly nativeWork:boolean
  // 原生问答仅覆盖当前客户端的默认引擎。组织成员、分工和项目权限各自独立。
  personalDefault?:CliEngine
  personalRoles?:RoleSettings
  projects?:LocalProjects
  agents?:AgentManager
  readonly sources:Sources

  /** directory 由本地服务提供。仅宿主可选工作区种类，版本或隔离约束不符时不补表、不打开旧库。 */
  constructor(directory:string,extension?:Extension) {
    const {name,appId,version}=storage(extension)
    const path = join(directory,name)
    const exists = existsSync(path)
    this.chatIsolation=extension?.chatIsolation===true
    this.nativeWork=extension?.nativeWork===true
    if (exists) checkVersion(path,appId,version,this.chatIsolation)
    this.db = new DatabaseSync(path)
    this.sources=new Sources(this.db)
    try {
      // 短暂的只读盘点曾与原生回报提交相撞，SQLite 默认立即拒写会让已经受理的回合断线。
      // 本机新库仅等待短读事务退出。超时仍中止并保留未决，不重做回调、操作或投递。
      if(this.nativeWork)this.db.exec('PRAGMA busy_timeout=120')
      // 新建和重启严格分离，启动过程中不更新任何已有尝试。
      if (!exists) initialize(this.db,extension)
      if (this.db.prepare('PRAGMA application_id').get()?.application_id !== appId ||
          this.db.prepare('PRAGMA user_version').get()?.user_version !== version) throw Error('DATABASE_CONFLICT')
      // 逐卡查库标识会在旧简报的受限读取中引入额外查询。只复用建连时已核实的结论，不对旧库探表。
      if (extension?.approval||extension?.delivery) approvalConnections.add(this.db)
      if (extension?.delivery) deliveryConnections.add(this.db)
      if (this.nativeWork) nativeConnections.add(this.db)
    } catch (error) {
      // 关闭连接同时回滚未完成初始化，禁止自动重建。
      this.db.close()
      throw error
    }
  }

  /** 入口只解析当前有效的个人任职。不能从其他范围推导缺失的权限。 */
  identity():Identity {
    const row = this.db.prepare(`SELECT s.id scopeId,s.name scope,b.id botId,b.name bot,b.avatar,p.permission,
        k.id skill,k.description,k.revision skillRevision,b.engine defaultEngine
      FROM scopes s JOIN posts p ON s.id=p.scope JOIN bots b ON p.bot=b.id JOIN skills k ON b.skill=k.id
      WHERE s.kind='personal' AND b.id='research' AND p.active=1 AND b.enabled=1`).get()
    if (!row) throw Error('SCOPE_DENIED')
    const identity=row as Identity
    if(this.personalDefault)identity.defaultEngine=this.personalDefault
    return identity
  }

  /** 查询给定范围和聊天的本地快照，只返回当前 Bot 的状态计数，未知结果禁止自动重发。 */
  locate(address?:Address) {
    const identity = this.identity()
    if (address && identity.scopeId !== address.scopeId) throw Error('SCOPE_DENIED')
    // 只有挂载独立本机项目目录的工作台才需要分开列项目聊天。普通聊天不能因为同名前缀被隐藏或回落。
    // 工作台与本机管理器共用目录事实，防止已移除的聊天又作为普通会话出现。旧库没有这两种绑定。
    const separate=!!this.projects&&(nativeTools||!!this.agents)
    const chats:Chat[] = this.db.prepare(`SELECT id chatId,title,revision FROM chats WHERE scope=? AND bot=?
      AND (?=0 OR title NOT LIKE '本地项目 · %') ORDER BY title='主会话' DESC,id`).all(identity.scopeId,identity.botId,Number(separate))
      .map(row=>({chatId:String(row.chatId),title:String(row.title),revision:Number(row.revision)}))
    if(separate&&this.projects)chats.push(...this.projects.list(identity.scopeId,identity.botId))
    // 显式指定的聊天失效时不能悄悄回落到主会话。
    const chat = address ? chats.find(c=>c.chatId===address.chatId) : chats[0]
    if (!chat) throw Error('SCOPE_DENIED')
    // 旧版停止与断管都记为 unknown，无法追认哪次主动停止。保留原结果和调用次数，
    // 仅已领取的单次本机 CLI 问答允许另发新题。运行中、来源不明和中转仍按原规则占用。
    const counts = this.db.prepare(`SELECT count(*) pending FROM attempts a
      WHERE a.scope=? AND a.chat=? AND a.state IN ('unknown','running')
      AND NOT EXISTS (SELECT 1 FROM chat_history h WHERE ?=1 AND a.state='unknown' AND a.calls=1
        AND h.attemptId=a.id AND h.scope=a.scope AND h.chat=a.chat
        AND h.policyRevision=? AND h.profileRef='cli-'||h.engine)`).get(identity.scopeId,chat.chatId,Number(separate||!!this.personalDefault),nativePolicy)
    // 只返回当前聊天正文，左栏列表不携带其他草稿内容。
    const draft=this.db.prepare('SELECT body,engine FROM chats WHERE scope=? AND id=?')
      .get(identity.scopeId,chat.chatId) as {body:string;engine:DraftChoice}
    // 旧主会话可能留下已隐藏的手选引擎或用途。资料选区使用当前默认客户端，保留原稿和旧历史。
    const automatic=this.agents&&this.personalDefault&&!chat.project&&chat.title==='主会话'
    const target=chatTarget(automatic?'':draft.engine,identity.defaultEngine,chat.project||chat.title==='主会话'?this.personalRoles:undefined)
    // 仅在新建时绑定过策略的库中查当前聊天，不把其他入口或其他聊天的选择带入本题。
    const policy=this.chatIsolation?{isolation:isolationFor(this.db,{scopeId:identity.scopeId,chatId:chat.chatId})}:{}
    return {...identity,draft,target,chats,...chat,...policy,pending:Number(counts?.pending)}
  }

  /** 最近入口只能从已获授权的个人范围恢复。失效的聊天不再读取正文或资料。 */
  resumeView() {
    const {scopeId,botId}=this.identity()
    const last=this.db.prepare(`SELECT chat FROM last_view v JOIN chats c ON v.scope=c.scope AND v.chat=c.id
      WHERE v.scope=? AND c.bot=?`).get(scopeId,botId)
    // 当前项目已移除，或在解除关联和新订阅之间退出时，恢复主会话。
    const available=last&&(!this.projects||(!nativeTools&&!this.agents)||this.locate().chats.some(chat=>chat.chatId===last.chat))
    return this.snapshot(available?{scopeId,chatId:String(last.chat)}:undefined)
  }

  /** 仅有效订阅更新最近位置。重复订阅不写库，编辑草稿不会改变当前入口。 */
  rememberView(address:Address) {
    const {scopeId,chatId}=this.locate(address)
    this.db.prepare(`INSERT INTO last_view(scope,chat) VALUES(?,?)
      ON CONFLICT(scope) DO UPDATE SET chat=excluded.chat WHERE last_view.chat<>excluded.chat`).run(scopeId,chatId)
  }

  /** 打开、重新定位及核对时重验文件。单纯保存文字不应反复解压、读取已选资料。 */
  snapshot(address?:Address,verify=true) {
    const state=this.locate(address)
    return {...state,references:this.sources.list(state,verify),tools:checkTools()}
  }
}
