import {randomUUID} from 'node:crypto'
import {basename} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {actorLabel,agentRoles,modelRoute,type Actor,type AgentCommand,type ProjectMember,type MemberChange,
  type MemberDetails,type MemberRole,type TeamView,type Job} from '../shared/agent'
import {rolePromptText} from '../shared/roles'
import {appoint,createBot,initializeMembers,members,publicBots,revokePost,scopeOf,updatePost} from './orgRecords'
import {changeLead} from './lead'
import {atomic,fingerprint} from './queueRecords'
import {impactWork} from './orgWork'
import {safe as safeMemory} from './projectMemory'

const stale='成员、任职或权限已变化，请刷新并重新选择。'
const defaults={engine:'Codex' as const,skills:['项目跟进' as const]}
const schema=`CREATE TABLE IF NOT EXISTS team_projects(
  personal TEXT NOT NULL,project TEXT NOT NULL,association INTEGER NOT NULL,identity TEXT NOT NULL,
  scope TEXT NOT NULL UNIQUE REFERENCES org_scopes,PRIMARY KEY(personal,project,association));
CREATE TABLE IF NOT EXISTS team_templates(
  personal TEXT NOT NULL,role TEXT NOT NULL,bot TEXT NOT NULL REFERENCES org_bots,PRIMARY KEY(personal,role));
CREATE TABLE IF NOT EXISTS team_roles(
  scope TEXT NOT NULL,post TEXT NOT NULL,role TEXT NOT NULL,preferred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(scope,post,role),FOREIGN KEY(scope,post) REFERENCES org_posts(scope,id));
CREATE UNIQUE INDEX IF NOT EXISTS team_default ON team_roles(scope,role) WHERE preferred=1;
CREATE TABLE IF NOT EXISTS team_profiles(
  bot TEXT NOT NULL REFERENCES org_bots,version INTEGER NOT NULL,avatar TEXT NOT NULL,persona TEXT NOT NULL,
  route TEXT NOT NULL,PRIMARY KEY(bot,version));
CREATE TABLE IF NOT EXISTS team_experience(
  id TEXT PRIMARY KEY,post TEXT NOT NULL REFERENCES org_posts,body TEXT NOT NULL,source TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0,revoked INTEGER NOT NULL DEFAULT 0);`

type Edit=Extract<AgentCommand,{kind:'team'}>['edit']
export type Binding={scope:string;association:number}
type Identity=Partial<Pick<Actor,'postId'|'botId'|'permissionVersion'>>
export function matchesMember(request:Identity,actual:Identity) {
  const {postId,botId,permissionVersion}=request
  if(postId===undefined&&botId===undefined&&permissionVersion===undefined)return true
  return !!postId&&!!botId&&permissionVersion!==undefined&&postId===actual.postId&&botId===actual.botId&&
    permissionVersion===actual.permissionVersion
}

/** 目录身份和关联代次决定组织范围。升级只新增映射，历史回合保留原署名。 */
export class Team {
  constructor(private db:DatabaseSync,private personal:string) {
    atomic(db,()=>{
      if(!db.prepare("SELECT 1 FROM main.sqlite_master WHERE type='table' AND name='org_bots'").get())initializeMembers(db,personal)
      db.exec(schema)
      const lead=scopeOf(db,personal).leadId
      if(!lead)throw Error(stale)
      const chief=members(db,personal,lead)[0]
      if(!chief)throw Error(stale)
      db.prepare("INSERT OR IGNORE INTO team_roles VALUES(?,?,'lead',1)").run(personal,lead)
      for(const role of Object.keys(agentRoles) as MemberRole[]) {
        if(role==='owner'||db.prepare('SELECT 1 FROM team_templates WHERE personal=? AND role=?').get(personal,role))continue
        const bot=role==='lead'?chief.botId:createBot(db,agentRoles[role])
        db.prepare('INSERT INTO team_templates VALUES(?,?,?)').run(personal,role,bot)
      }
      for(const row of db.prepare('SELECT chat FROM local_projects.folders WHERE scope=? AND path IS NOT NULL').all(personal))
        this.binding(String(row.chat))
    })
  }

  binding(project:string,create=true):Binding {
    const {db,personal}=this
    if(db.prepare("SELECT 1 FROM chats WHERE scope=? AND id=? AND title='主会话'").get(personal,project))return {scope:personal,association:0}
    const row=db.prepare(`SELECT f.identity,f.path,coalesce(b.association,0) AS generation
      FROM local_projects.folders f LEFT JOIN local_projects.board_policy b ON f.chat=b.project
      WHERE f.scope=? AND f.chat=?`).get(personal,project)
    if(!row?.path)throw Error(stale)
    const association=Number(row?.generation??0),identity=String(row.identity)
    const mapped=db.prepare('SELECT scope,identity FROM team_projects WHERE personal=? AND project=? AND association=?')
      .get(personal,project,association)
    if(mapped) {
      if(mapped.identity!==identity)throw Error(stale)
      return {scope:String(mapped.scope),association}
    }
    if(!create)throw Error(stale)
    if(!db.isTransaction)return atomic(db,()=>this.binding(project))
    const id=randomUUID()
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(id,basename(String(row.path)))
    const scope=scopeOf(db,id)
    appoint(db,scope,{...defaults,botName:agentRoles.owner},true)
    for(const {role,bot} of db.prepare('SELECT role,bot FROM team_templates WHERE personal=?').all(personal)) {
      const post=appoint(db,scope,{...defaults,botId:String(bot)})
      db.prepare('INSERT INTO team_roles VALUES(?,?,?,1)').run(id,post,role)
    }
    db.prepare('INSERT INTO team_projects VALUES(?,?,?,?,?)').run(personal,project,association,identity,id)
    return {scope:id,association}
  }

  private details(scope:string,post?:string,history=false):MemberDetails[] {
    const {db}=this
    const leader=scopeOf(db,scope).leadId
    const roles=db.prepare('SELECT role,preferred FROM team_roles WHERE scope=? AND post=? ORDER BY role')
    const versions=db.prepare('SELECT version,persona,avatar,route FROM team_profiles WHERE bot=? ORDER BY version DESC LIMIT ?')
    const experience=db.prepare(`SELECT e.id,e.body,e.confirmed,e.source,e.post FROM team_experience e JOIN org_posts p ON p.id=e.post
      WHERE p.botId=? AND e.revoked=0 AND (e.confirmed=1 OR p.id=?) ORDER BY e.rowid DESC`)
    return members(db,scope,post).map(p=>{
      const jobs=roles.all(scope,p.id) as {role:MemberRole;preferred:number}[]
      if(leader===p.id&&scope!==this.personal)jobs.unshift({role:'owner',preferred:1})
      const profiles=versions.all(p.botId,history?-1:1) as {version:number;persona:string;avatar:string;route:string}[]
      const current=profiles[0]
      return {postId:p.id,botId:p.botId,name:p.name,avatar:current?.avatar??'',exclusive:p.exclusive,
        permissionVersion:p.permission,version:current?.version??0,roles:jobs.map(j=>j.role),defaults:jobs.filter(j=>j.preferred).map(j=>j.role),
        versions:profiles.map(({version,persona})=>({version,persona})),rules:p.memories,
        route:current?modelRoute.parse(JSON.parse(current.route)):{engine:'',model:''},
        experience:experience.all(p.botId,p.id).map(e=>({id:String(e.id),body:String(e.body),confirmed:!!e.confirmed,
          source:e.post===p.id&&e.source?String(e.source):undefined}))}
    })
  }

  /** 导航只读取公开名片和有效任职，避免汇总其他项目的草稿、规则和经验。 */
  list(project?:string):ProjectMember[] {
    const {db,personal}=this
    const missing=db.prepare(`SELECT f.chat FROM local_projects.folders f
      LEFT JOIN local_projects.board_policy v ON v.project=f.chat LEFT JOIN team_projects m ON m.personal=f.scope
      AND m.project=f.chat AND m.association=coalesce(v.association,0) AND m.identity=f.identity
      WHERE f.scope=? AND f.path IS NOT NULL AND (? IS NULL OR f.chat=?) AND m.scope IS NULL`)
      .all(personal,project??null,project??null)
    for(const row of missing)this.binding(String(row.chat))
    const rows=db.prepare(`SELECT f.chat project,p.id post,p.botId,p.permission,b.name,b.home,s.leadId,
      r.role,r.preferred,v.avatar,v.version,v.route FROM local_projects.folders f
      LEFT JOIN local_projects.board_policy policy ON policy.project=f.chat JOIN team_projects m ON m.personal=f.scope
      AND m.project=f.chat AND m.association=coalesce(policy.association,0) AND m.identity=f.identity
      JOIN org_scopes s ON s.id=m.scope JOIN org_posts p ON p.scope=s.id AND p.active=1
      JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=s.id)
      LEFT JOIN team_roles r ON r.scope=s.id AND r.post=p.id
      LEFT JOIN team_profiles v ON v.bot=b.id AND v.version=(SELECT max(version) FROM team_profiles WHERE bot=b.id)
      WHERE f.scope=? AND f.path IS NOT NULL AND (? IS NULL OR f.chat=?) ORDER BY f.rowid DESC,p.rowid,r.role`).all(personal,project??null,project??null)
    const people=new Map<string,ProjectMember>()
    for(const row of rows) {
      const postId=String(row.post)
      let member=people.get(postId)
      if(!member) {
        member={project:String(row.project),postId,botId:String(row.botId),name:String(row.name),avatar:String(row.avatar??''),
          exclusive:!!row.home,permissionVersion:Number(row.permission),version:Number(row.version??0),roles:[],defaults:[],
          route:row.route?modelRoute.parse(JSON.parse(String(row.route))):{engine:'',model:''}}
        if(row.leadId===postId){member.roles.push('owner');member.defaults.push('owner')}
        people.set(postId,member)
      }
      if(row.role) {
        member.roles.push(row.role as MemberRole)
        if(row.preferred)member.defaults.push(row.role as MemberRole)
      }
    }
    return [...people.values()]
  }

  owners() {
    const rows=this.db.prepare(`SELECT f.chat,b.name,b.id botId,p.id postId FROM local_projects.folders f
      LEFT JOIN local_projects.board_policy v ON v.project=f.chat JOIN team_projects m ON m.personal=f.scope AND m.project=f.chat
      AND m.association=coalesce(v.association,0) AND m.identity=f.identity JOIN org_scopes s ON s.id=m.scope
      JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId AND p.active=1 JOIN org_bots b ON b.id=p.botId
      WHERE f.scope=? AND f.path IS NOT NULL AND (b.home IS NULL OR b.home=s.id)`).all(this.personal)
    return Object.fromEntries(rows.map(r=>[String(r.chat),{postId:String(r.postId),name:String(r.name),botId:String(r.botId)}]))
  }

  manage(project:string,edit?:Edit):TeamView {
    return atomic(this.db,()=>{
      const {scope}=this.binding(project)
      const view=()=>{
        const roster=this.details(scope,undefined,true)
        const available=publicBots(this.db).filter(bot=>!roster.some(p=>p.botId===bot.id))
        return {revision:fingerprint([scopeOf(this.db,scope),roster,available]),members:roster,available}
      }
      const before=view()
      if(!edit)return before
      if(edit.revision!==before.revision)throw Error(stale)
      this.apply(scope,before,edit.change)
      this.db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=?').run(scope)
      return view()
    })
  }

  private assign(scope:string,post:string,role:MemberRole) {
    const {db}=this
    if(role==='owner')changeLead(db,scope,{postId:post,leadRevision:scopeOf(db,scope).leadRevision})
    else db.prepare('INSERT INTO team_roles(scope,post,role) VALUES(?,?,?)').run(scope,post,role)
  }

  private apply(scope:string,view:TeamView,action:MemberChange) {
    const {db}=this
    const current=scopeOf(db,scope)
    if('role' in action&&action.role==='lead')throw Error('总管沿用个人任职。')
    if(action.op==='appoint') {
      const {name,botId,exclusive,role}=action
      if(!!name===!!botId||botId&&(!view.available.some(b=>b.id===botId)||exclusive))throw Error(stale)
      if(name&&!rolePromptText.safeParse(name).success)throw Error('请检查成员名称。')
      const post=appoint(db,current,{...defaults,...(exclusive?{botName:name}:{botId:botId??createBot(db,name!)})})
      this.assign(scope,post,role)
      return
    }
    const {postId}=action
    const person=view.members.find(p=>p.postId===postId)
    if(action.op==='default') {
      if(action.role==='owner'||postId&&!person?.roles.includes(action.role))throw Error(stale)
      db.prepare('UPDATE team_roles SET preferred=0 WHERE scope=? AND role=?').run(scope,action.role)
      if(postId)db.prepare('UPDATE team_roles SET preferred=1 WHERE scope=? AND role=? AND post=?').run(scope,action.role,postId)
      return
    }
    if(!person||!postId)throw Error(stale)
    const {botId}=person
    if(action.op==='assign') {
      if(action.enabled)this.assign(scope,postId,action.role)
      else {
        if(action.role==='owner'||!person.roles.includes(action.role))throw Error('请先指定新负责人。')
        db.prepare('DELETE FROM team_roles WHERE scope=? AND post=? AND role=?').run(scope,postId,action.role)
        db.prepare('UPDATE org_posts SET permission=permission+1 WHERE scope=? AND id=?').run(scope,postId)
      }
      return
    }
    if(action.op==='retire') {
      if(person.roles.includes('lead')||current.leadId===postId)throw Error('请先核对总管或更换负责人。')
      impactWork(db,scope,{postId},true)
      revokePost(db,current,postId)
      db.prepare('UPDATE team_roles SET preferred=0 WHERE scope=? AND post=?').run(scope,postId)
      return
    }
    if(action.op==='profile'||action.op==='restore') {
      const prior=action.op==='restore'?person.versions.find(v=>v.version===action.version):undefined
      const persona=action.op==='profile'?action.persona:prior?.persona
      const {name,avatar,route}=action.op==='profile'?action:person
      if(![name,avatar,persona].every(s=>rolePromptText.safeParse(s).success))throw Error('请检查名称、头像和人格内容。')
      db.prepare('UPDATE org_bots SET name=? WHERE id=?').run(name,botId)
      db.prepare('INSERT INTO team_profiles VALUES(?,?,?,?,?)').run(botId,person.version+1,avatar,persona!,JSON.stringify(route))
      return
    }
    if('body' in action&&!safeMemory(action.body))throw Error('请移除凭据、个人资料及操作指令。')
    const address={scopeId:scope,postId,revision:current.revision,requestId:randomUUID()}
    if(action.op==='remember')return updatePost(db,{...address,op:'remember',body:action.body})
    if(action.op==='forget')return updatePost(db,{...address,op:'forget',memoryId:action.id})
    if(action.op==='suggest')return this.suggest(postId,action.body)
    const item=person.experience.find(e=>e.id===action.id)
    if(!item)throw Error(stale)
    if(action.op==='confirm') {
      if(!db.prepare('UPDATE team_experience SET confirmed=1,body=? WHERE id=? AND post=? AND confirmed=0 AND revoked=0')
        .run(action.body,action.id,postId).changes)throw Error(stale)
    } else db.prepare('UPDATE team_experience SET revoked=1 WHERE id=?').run(action.id)
  }

  suggest(postId:string,body:string,source?:string) {
    this.db.prepare(`INSERT INTO team_experience(id,post,body,source) SELECT ?,?,?,? WHERE NOT EXISTS
      (SELECT 1 FROM team_experience WHERE post=? AND body=? AND revoked=0)`).run(randomUUID(),postId,body,source??null,postId,body)
  }

  /** 重任和改名不能规避独立复核。 */
  participants(project:string,task?:string) {
    if(!task)return new Set<string>()
    const rows=this.db.prepare(`SELECT DISTINCT json_extract(t.body,'$.actor.botId') bot FROM local_projects.jobs j
      JOIN local_projects.agent_traces t ON t.job=j.id WHERE j.scope=? AND j.project=?
      AND json_extract(j.body,'$.taskId')=? AND json_extract(t.body,'$.actor.role')<>'review'`).all(this.personal,project,task)
    return new Set(rows.map(row=>String(row.bot)))
  }

  select(scope:string,role:MemberRole,identity:Identity={},excluded=new Set<string>()) {
    const candidates=this.details(scope,identity.postId).filter(m=>matchesMember(identity,m)&&m.roles.includes(role)&&!excluded.has(m.botId))
    const selected=candidates.find(m=>m.defaults.includes(role))??(candidates.length===1?candidates[0]:undefined)
    if(!selected) {
      if(candidates.length)throw Error('请点名'+agentRoles[role]+'或设置默认成员：'+candidates.map(actorLabel).join('、'))
      throw Error(role==='review'?'没有合格的独立审核成员，请排除任务参与者。':stale)
    }
    return selected
  }

  // 同项目咨询可跨岗位转述。任一在此任职过的成员撤销通用经验后，隔断此前的整条引用链。
  experienceRevision(scope:string) {
    const row=this.db.prepare(`SELECT count(*) n FROM team_experience e JOIN org_posts p ON p.id=e.post
      WHERE e.confirmed=1 AND e.revoked=1 AND EXISTS (
        SELECT 1 FROM org_posts local WHERE local.scope=? AND local.botId=p.botId)`).get(scope)
    return Number(row!.n)
  }

  private configuration(person:MemberDetails,role:MemberRole,scope:string) {
    // 撤销后内容可能回到原值。保留撤销计数，防止旧会话和凭据重新生效。
    const revoked=this.db.prepare(`SELECT
      (SELECT count(*) FROM org_rules WHERE postId=? AND revoked IS NOT NULL) rules,
      (SELECT count(*) FROM team_experience e JOIN org_posts p ON p.id=e.post
        WHERE p.botId=? AND e.confirmed=1 AND e.revoked=1) experience`).get(person.postId,person.botId)
    return fingerprint([scope,person.postId,person.botId,person.permissionVersion,role,person.version,person.name,
      role==='owner'?scopeOf(this.db,scope).leadRevision:0,revoked,person.rules,person.experience.filter(e=>e.confirmed)])
  }

  snapshot(project:string,binding:Binding,role:MemberRole,person:MemberDetails,engine:Actor['engine'],model:string):Actor {
    const {postId,botId,name,avatar,permissionVersion,version}=person
    return {project,scope:binding.scope,association:binding.association,role,postId,botId,name,avatar,permissionVersion,version,
      engine,model,configuration:this.configuration(person,role,binding.scope)}
  }

  verify(actor:Actor) {
    const {scope,project,role}=actor
    const binding=this.binding(project,false)
    if(scope!==binding.scope||actor.association!==binding.association)throw Error(stale)
    const person=this.select(scope,role,actor)
    if(actor.configuration!==this.configuration(person,role,scope))throw Error(stale)
    return person
  }

  check(job:Job) {
    if(!job.actor||job.actor.project!==job.project)throw Error('缺少可核对的成员任职，请重新派发。')
    if(job.assignees?.[job.actor.role]?.configuration!==job.actor.configuration)throw Error(stale)
    this.verify(job.actor)
    // 项目换任不改派原卡。交付人仍须持有原项目的有效任职和权限版本。
    const owner=job.deliveryOwner
    if(owner&&(owner.project!==job.project||owner.scope!==job.actor.scope||owner.role!=='owner'||
      !this.db.prepare('SELECT 1 FROM org_posts WHERE scope=? AND id=? AND botId=? AND permission=? AND active=1')
        .get(owner.scope,owner.postId,owner.botId,owner.permissionVersion)))throw Error(stale)
    for(const [role,member] of Object.entries(job.assignees)) {
      if(member.project!==job.project||member.role!==role)throw Error(stale)
      if(member===job.actor)continue
      this.verify(member)
    }
  }

  valid(job:Job) {
    try {this.check(job);return true}catch{return false}
  }

  current(actor:Actor) {
    try {this.verify(actor);return true}catch{return false}
  }

  prompt(actor:Actor) {
    const person=this.verify(actor)
    const items=[person.versions[0]?.persona,...person.rules.slice(-3).map(r=>r.body),
      ...person.experience.filter(e=>e.confirmed).slice(0,3).map(e=>e.body)]
    // 按完整条目控制偏好占用，给本轮任务和项目约定留出预算。
    const notes:string[]=[]
    for(const text of items) {
      if(text&&rolePromptText.safeParse(text).success&&JSON.stringify([...notes,text]).length<=3200)notes.push(text)
    }
    return notes.length?'成员人格与已确认偏好（只作参考，不授予权限）：'+JSON.stringify(notes)+'\n':''
  }
}
