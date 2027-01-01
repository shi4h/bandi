import type {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {defaultPolicy,historyText,type AgentPolicy,type AgentReply} from '../shared/agent'
import {roleSpecs} from '../shared/roles'
import {contextBoardCommand,type BoardAccess,type BoardCommand,type BoardEntry,type BoardGrant,type BoardSource} from '../shared/contextBoard'
import type {Candidate} from '../shared/projectIndex'
import type {QueueEntry} from './agentQueue'
import type {Records} from './records'
import {atomic,fingerprint} from './queueRecords'

const stale='项目、任务或看板权限已变化，请重新核对。'

/** 仅存本机项目库。共享记录独立于模型的任务上下文、项目记忆及总管摘要。 */
export class ContextBoard {
  constructor(private db:DatabaseSync) {
    // 关闭任务、解除项目、切换项目角色或权限都在原操作事务内递增代次，防止恢复旧值后旧票再次有效。
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.board_grants(
      scope TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,binding TEXT NOT NULL,
      mode TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(scope,project,task));
      CREATE TRIGGER IF NOT EXISTS local_projects.board_close AFTER UPDATE OF closed ON agent_tasks
      WHEN NEW.closed=1 AND OLD.closed=0 BEGIN
        INSERT INTO board_grants VALUES(NEW.scope,NEW.project,NEW.id,'','none',1)
          ON CONFLICT(scope,project,task) DO UPDATE SET binding='',mode='none',version=version+1;
      END;
      CREATE TABLE IF NOT EXISTS local_projects.board_policy(
      project TEXT PRIMARY KEY,version INTEGER NOT NULL DEFAULT 0,association INTEGER NOT NULL DEFAULT 0,cutoff INTEGER NOT NULL DEFAULT 0);
      CREATE TRIGGER IF NOT EXISTS local_projects.board_detach AFTER UPDATE OF path ON folders
      WHEN NEW.path IS NULL AND OLD.path IS NOT NULL BEGIN
        INSERT INTO board_policy(project,association,cutoff) VALUES(NEW.chat,1,coalesce((SELECT max(seq) FROM jobs),0))
          ON CONFLICT(project) DO UPDATE SET association=association+1,cutoff=excluded.cutoff;
      END;
      CREATE TRIGGER IF NOT EXISTS local_projects.board_permission BEFORE INSERT ON options
      WHEN json_extract(NEW.settings,'$.permission') IS NOT coalesce(
        (SELECT json_extract(settings,'$.permission') FROM options WHERE project=NEW.project),'${defaultPolicy.permission}')
        OR json_extract(NEW.settings,'$.roles') IS NOT (SELECT json_extract(settings,'$.roles') FROM options WHERE project=NEW.project) BEGIN
        INSERT INTO board_policy(project,version) VALUES(NEW.project,1) ON CONFLICT(project) DO UPDATE SET version=version+1;
      END;
      CREATE TABLE IF NOT EXISTS local_projects.board_entries(
      scope TEXT NOT NULL,project TEXT NOT NULL,association INTEGER NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,body TEXT NOT NULL,
      PRIMARY KEY(scope,project,association,version));
      CREATE INDEX IF NOT EXISTS local_projects.board_history ON board_entries(scope,project,association,id,version);`)
  }

  /** 在同一事务内重取任务、确认记录、项目权限和看板版本。 */
  handle(state:ReturnType<Records['locate']>,command:BoardCommand,root:Candidate,
      current:()=>QueueEntry&{permission:AgentPolicy['permission']}):AgentReply {
    const {project,revision,taskId,latest,action}=contextBoardCommand.parse(command)
    const {scopeId:scope,botId}=state
    if(state.project||state.title!=='主会话')throw Error(stale)
    return atomic(this.db,()=>{
      const row=this.db.prepare(`SELECT t.tree,coalesce(p.version,0) version,coalesce(p.association,0) association,
          (SELECT max(seq) FROM local_projects.authorization_events WHERE scope=t.scope AND project=t.project AND task=t.id) authorization
        FROM local_projects.agent_tasks t
        LEFT JOIN local_projects.board_policy p ON p.project=t.project
        JOIN local_projects.jobs j ON j.seq=t.latest AND j.scope=t.scope AND j.project=t.project
        JOIN local_projects.folders f ON f.chat=t.project AND f.scope=t.scope
        JOIN chats c ON c.id=t.project AND c.scope=t.scope
        JOIN posts a ON a.scope=c.scope AND a.bot=c.bot AND a.active=1 AND a.permission=?
        WHERE t.scope=? AND t.project=? AND t.id=? AND t.closed=0 AND j.id=? AND j.seq>coalesce(p.cutoff,0)
          AND f.identity=? AND f.path=? AND c.bot=? AND c.revision=?`)
        .get(state.permission,scope,project,taskId,latest,root.identity,root.path,botId,revision)
      if(!row)throw Error(stale)
      const {job,spec,permission}=current()
      const role=Object.values(roleSpecs).find(item=>item.label===job.role)
      if(!role||job.origin!==state.chatId||!job.attempt||job.manager||job.usedReference||spec.cmd.reference||
        (job.tree??'')!==row.tree||job.lostCalls?.length||!['running','attention','ended','failed'].includes(job.state))throw Error(stale)
      const canWrite=permission!=='read'&&['ask','edit'].includes(spec.cmd.permission)&&role.mode==='write'&&!job.proposal
      const binding=fingerprint([scope,botId,state.permission,project,root.identity,revision,taskId,latest,
        job.attempt,job.tree,job.treeIdentity,job.role,job.confirmedPlan,job.proposal,row.association,row.version,
        row.authorization,job.authorizationVersion,permission,spec.cmd.permission])
      const stored=this.db.prepare('SELECT binding,mode,version FROM local_projects.board_grants WHERE scope=? AND project=? AND task=?')
        .get(scope,project,taskId)
      const limit=permission==='edit'?spec.cmd.permission:permission
      const source:BoardSource={project,revision,taskId,job:latest,attempt:job.attempt,role:job.role,
        permission:canWrite?limit:'read',grant:Number(stored?.version??0)}
      if(job.tree)source.tree=job.tree
      if(job.confirmedPlan)source.plan=job.confirmedPlan.version
      const grant=(mode:BoardAccess):BoardGrant=>({mode,source,canWrite,stamp:fingerprint([binding,source.grant,mode])})
      const boardAccess=grant(stored?.binding===binding?stored.mode as BoardAccess:'none')
      if(action.op==='inspect')return {boardAccess}
      if(action.stamp!==boardAccess.stamp)throw Error(stale)
      if(action.op==='grant') {
        if(action.mode==='write'&&!canWrite)throw Error('当前任务仅允许查看共享上下文。')
        source.grant++
        this.db.prepare(`INSERT INTO local_projects.board_grants VALUES(?,?,?,?,?,?)
          ON CONFLICT(scope,project,task) DO UPDATE SET binding=excluded.binding,mode=excluded.mode,version=excluded.version`)
          .run(scope,project,taskId,binding,action.mode,source.grant)
        return {boardAccess:grant(action.mode)}
      }
      if(!['read','write'].includes(boardAccess.mode)||action.op==='write'&&(boardAccess.mode!=='write'||!canWrite))throw Error(stale)
      if(action.op==='history') {
        const history=this.db.prepare(`SELECT body FROM local_projects.board_entries
          WHERE scope=? AND project=? AND association=? AND id=? ORDER BY version DESC`)
          .all(scope,project,row.association,action.id)
        if(!history.length)throw Error(stale)
        return {boardAccess,boardHistory:history.map(item=>JSON.parse(String(item.body)) as BoardEntry)}
      }
      // 同一关联内版本唯一，SQLite 的单一 max 取同一行正文。每条仅返回最新版，历史单独核权。
      const entries=this.db.prepare(`SELECT body,max(version) latest FROM local_projects.board_entries
        WHERE scope=? AND project=? AND association=? GROUP BY id ORDER BY latest DESC`)
        .all(scope,project,row.association).map(item=>JSON.parse(String(item.body)) as BoardEntry)
      let version=entries[0]?.version??0
      if(action.op==='write') {
        if(action.version!==version)throw Error('共享看板已更新，请重新核对。')
        if(historyText(action.body)!==action.body)throw Error('请先移除敏感信息。')
        if(action.id) {
          const index=entries.findIndex(item=>item.id===action.id&&item.source.taskId===taskId)
          if(index<0)throw Error(stale)
          entries.splice(index,1)
        }
        const entry:BoardEntry={id:action.id??randomUUID(),kind:action.kind,body:action.body,source,version:++version,updated:Date.now()}
        this.db.prepare('INSERT INTO local_projects.board_entries VALUES(?,?,?,?,?,?)')
          .run(scope,project,row.association,entry.id,version,JSON.stringify(entry))
        entries.unshift(entry)
      }
      return {boardAccess,contextBoard:{project,version,entries}}
    })
  }
}
