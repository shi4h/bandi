import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {Bot,OrgAction,Post,Scope} from '../shared/org'
import {orgWorkSchema,impactWork} from './orgWork'
import {leadSchema} from './lead'
import {leadTasksSchema} from './leadTasks'
import {planDeskSchema} from './planDesk'
import {planWorkSchema} from './planWork'
import {queueSchema} from './queueRecords'
import {briefSchema} from './briefRecords'

// 每次重新任职都建立新的标识。历史仍在原范围，但新任职不能靠公共身份找回旧授权。
const schema=`
  CREATE TABLE org_scopes(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1, leadId TEXT, leadRevision INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE org_bots(id TEXT PRIMARY KEY, name TEXT NOT NULL, home TEXT REFERENCES org_scopes);
  CREATE TABLE org_posts(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES org_scopes,
    botId TEXT NOT NULL REFERENCES org_bots, active INTEGER NOT NULL DEFAULT 1,
    skills TEXT NOT NULL, engine TEXT NOT NULL, permission INTEGER NOT NULL DEFAULT 1,
    draft TEXT NOT NULL DEFAULT '', override TEXT NOT NULL DEFAULT '', UNIQUE(scope,id));
  CREATE UNIQUE INDEX current_post ON org_posts(scope,botId) WHERE active=1;
  CREATE TABLE org_rules(id TEXT PRIMARY KEY, scope TEXT NOT NULL, postId TEXT NOT NULL, body TEXT NOT NULL,
    confirmed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, revoked TEXT, FOREIGN KEY(scope,postId) REFERENCES org_posts(scope,id));
  CREATE UNIQUE INDEX current_rule ON org_rules(scope,postId,body) WHERE revoked IS NULL;
  CREATE TABLE org_resources(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES org_scopes,
    alias TEXT NOT NULL, catalog TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, UNIQUE(scope,id));
  CREATE TABLE org_grants(scope TEXT NOT NULL, postId TEXT NOT NULL, resource TEXT NOT NULL,
    PRIMARY KEY(scope,postId,resource), FOREIGN KEY(scope,postId) REFERENCES org_posts(scope,id),
    FOREIGN KEY(scope,resource) REFERENCES org_resources(scope,id));
  CREATE TABLE org_receipts(id TEXT PRIMARY KEY, digest TEXT NOT NULL, target TEXT NOT NULL REFERENCES org_scopes);
`

/** 仅在新建隔离库事务内创建组织。沿用个人空间编号，个人资料聊天仍由原服务独立核权。 */
export function initializeOrg(db:DatabaseSync,personal:string) {
  // 仅在独立试验包新库中初始化分工、回执和版本，已存在的组织库不原地扩展。
  db.exec(schema+orgWorkSchema+leadSchema+leadTasksSchema+planDeskSchema+planWorkSchema+queueSchema+briefSchema)
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'个人空间','personal')").run(personal)
  // 总管默认仅有个人任职。资料 Bot 作为可单独授予团队和项目任职的公共候选。
  const chief=createBot(db,'AI 总管')
  // 同名新建会割裂个人与项目的公共身份。只复用编号和名称，不继承任何个人任职或聊天。
  db.exec("INSERT INTO org_bots(id,name) SELECT id,name FROM bots WHERE id='research' AND enabled=1")
  appoint(db,scopeOf(db,personal),{botId:chief,skills:['项目跟进'],engine:'Codex'},true)
}

/** 仅返回存在的本机范围，缺失编号没有通配含义。 */
export function scopeOf(db:DatabaseSync,id:string) {
  const scope=db.prepare('SELECT * FROM org_scopes WHERE id=?').get(id) as Scope|undefined
  if (!scope) throw Error('SCOPE_DENIED')
  return scope
}

/** 公共目录只含身份，不下发其他项目的专属 Bot、权限或任何默认配置。 */
export function publicBots(db:DatabaseSync) {
  return db.prepare('SELECT id,name FROM org_bots WHERE home IS NULL ORDER BY rowid').all() as Bot[]
}

/** 专属身份的归属由新建项目决定，绝不接收窗口自报的所属项目。 */
export function createBot(db:DatabaseSync,name:string,home:string|null=null) {
  const id=randomUUID()
  db.prepare('INSERT INTO org_bots VALUES(?,?,?)').run(id,name,home)
  return id
}

type Appointment=Pick<Post,'skills'|'engine'>&{botName?:string,botId?:string}

/** 只允许复用公共身份或在本项目新建专属身份，首次创建还需原子登记项目联系人。 */
export function appoint(db:DatabaseSync,scope:Scope,input:Appointment,lead=false) {
  const {botId,botName,skills,engine}=input
  if (!!botId===!!botName || new Set(skills).size!==skills.length) throw Error('INVALID_REQUEST')
  if (botName && scope.kind!=='project') throw Error('SCOPE_DENIED')
  // 团队任职不是项目资格。即使知道其他项目的专属编号也不能直接任命。
  if (botId && !publicBots(db).some(bot=>bot.id===botId)) throw Error('SCOPE_DENIED')
  const bot=botId??createBot(db,botName!,scope.id)
  if (db.prepare('SELECT 1 FROM org_posts WHERE scope=? AND botId=? AND active=1').get(scope.id,bot))
    throw Error('REVISION_CONFLICT')
  // 不复制其他任职的记忆和目录。新任职只能显式获授当前项目的有效资源。
  const id=randomUUID()
  db.prepare('INSERT INTO org_posts(id,scope,botId,skills,engine) VALUES(?,?,?,?,?)')
    .run(id,scope.id,bot,JSON.stringify(skills),engine)
  if (lead) db.prepare('UPDATE org_scopes SET leadId=?,leadRevision=1 WHERE id=?').run(id,scope.id)
  return id
}

/** 检查精确任职，避免用同一 Bot 的其他范围、重任后的新编号替代旧入口。 */
export function checkPost(db:DatabaseSync,scope:string,id:string) {
  if (!db.prepare('SELECT 1 FROM org_posts WHERE scope=? AND id=? AND active=1').get(scope,id))
    throw Error('SCOPE_DENIED')
}

/** 只按当前任职取可用目录，资源撤权后即使有残留关联也不得返回。 */
function grants(db:DatabaseSync,scope:string,post:string) {
  return db.prepare(`SELECT g.resource FROM org_grants g JOIN org_resources r ON r.scope=g.scope AND r.id=g.resource
    WHERE g.scope=? AND g.postId=? AND r.active=1`).all(scope,post).map(row=>String(row.resource))
}

/** 管理页显示本范围在任成员。核对输入时直接限制查询到目标任职，避免读入其他成员的私有草稿。 */
export function members(db:DatabaseSync,scope:string,postId?:string):Post[] {
  const rows=db.prepare(`SELECT p.id,p.botId,b.name,b.home IS NOT NULL AS exclusive,p.skills,p.engine,
    p.permission,p.draft,p.override FROM org_posts p JOIN org_bots b ON p.botId=b.id
    WHERE p.scope=? AND p.active=1 AND (b.home IS NULL OR b.home=p.scope)
      AND (? IS NULL OR p.id=?) ORDER BY p.rowid`).all(scope,postId??null,postId??null)
  // 规则来源为用户在本任职下逐条确认的文本，不读取个人历史、其他成员或已撤销条目。
  const rules=db.prepare('SELECT id,body FROM org_rules WHERE scope=? AND postId=? AND revoked IS NULL ORDER BY rowid')
  return rows.map(row=>({...row,exclusive:!!row.exclusive,skills:JSON.parse(String(row.skills)),
    resources:grants(db,scope,String(row.id)),memories:rules.all(scope,row.id)}) as Post)
}

type Change=Extract<OrgAction,{op:'configure'|'draft'|'remember'|'forget'}>

/** 保存任职配置、独立草稿或用户显式决定。单次覆盖只随草稿保存，不能写回成员默认值。 */
export function updatePost(db:DatabaseSync,a:Change) {
  const {scopeId,postId}=a
  checkPost(db,scopeId,postId)
  if (a.op==='configure') return configure(db,a)
  if (a.op==='draft') return db.prepare('UPDATE org_posts SET draft=?,override=? WHERE scope=? AND id=?')
    .run(a.body,a.override,scopeId,postId)
  // 同一任职确认相同文字只生效一次，撤销针对单个版本，历史不转移至后续任职。
  if (a.op==='remember') return db.prepare(`INSERT INTO org_rules(id,scope,postId,body) VALUES(?,?,?,?)
    ON CONFLICT(scope,postId,body) WHERE revoked IS NULL DO NOTHING`).run(randomUUID(),scopeId,postId,a.body)
  if (!db.prepare('UPDATE org_rules SET revoked=CURRENT_TIMESTAMP WHERE scope=? AND postId=? AND id=? AND revoked IS NULL')
    .run(scopeId,postId,a.memoryId).changes) throw Error('SCOPE_DENIED')
}

/** 仅在用户确认的任职事务中登记所勾选的目录。目录号须仍属于本项目，不能按别名或同一 Bot 的其他授权代入。 */
export function grantResources(db:DatabaseSync,scopeId:string,postId:string,resources:string[]) {
  if(!resources.length)return
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  checkPost(db,scopeId,postId)
  // 任职新增与后续配置沿用相同的范围条件。任何一项失效即交给事务回滚，避免部分授权。
  const add=db.prepare('INSERT INTO org_grants SELECT scope,?,id FROM org_resources WHERE scope=? AND id=? AND active=1')
  for(const id of resources)if(!add.run(postId,scopeId,id).changes)throw Error('SCOPE_DENIED')
}

/** 显式调整本范围目录授权，缩减时仅冻结依赖该成员和该目录的步骤，不覆盖已派发的引擎。 */
function configure(db:DatabaseSync,a:Extract<OrgAction,{op:'configure'}>) {
  const {skills,engine,resources,scopeId,postId}=a
  if (new Set(skills).size!==skills.length) throw Error('INVALID_REQUEST')
  const current=grants(db,scopeId,postId)
  for (const resourceId of current.filter(id=>!resources.includes(id))) {
    // 权限回收和步骤暂停必须共同落库，不能留出使用旧许可的窗口。
    impactWork(db,scopeId,{postId,resourceId},true)
    db.prepare('DELETE FROM org_grants WHERE scope=? AND postId=? AND resource=?').run(scopeId,postId,resourceId)
  }
  // 目录既要在本范围可用，又要由用户选中，不能靠同名或同路径推导。
  grantResources(db,scopeId,postId,resources.filter(id=>!current.includes(id)))
  db.prepare('UPDATE org_posts SET skills=?,engine=?,permission=permission+1 WHERE scope=? AND id=?')
    .run(JSON.stringify(skills),engine,scopeId,postId)
}

/** 停用精确任职并保留历史。失去现任只形成空缺，不把项目或任务交给其他成员。 */
export function revokePost(db:DatabaseSync,scope:Scope,postId:string) {
  checkPost(db,scope.id,postId)
  if (scope.kind==='personal') throw Error('SCOPE_DENIED')
  db.prepare('UPDATE org_posts SET active=0,permission=permission+1 WHERE scope=? AND id=?').run(scope.id,postId)
  // 只有撤销现任才使项目入口版本失效，普通成员变化不改变角色版本。
  if (scope.leadId===postId) db.prepare('UPDATE org_scopes SET leadId=NULL,leadRevision=leadRevision+1 WHERE id=?').run(scope.id)
}
