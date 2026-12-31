import {createHash} from 'node:crypto'
import {TaskDesk,type TaskHarness} from './taskDesk'
import {isDeepStrictEqual} from 'node:util'
import {applyCard} from './cardReceipts'
import {listMemories} from './memory'
import {Delivery} from './delivery'
import {historySource} from './history'
import {Questions,type Provider} from './question'
import {preview} from './sources'
import {projectCatalog} from './projectContext'
import {actions,type Answer,type Action} from '../shared/local'
import type {Records} from './records'

// 路径仅交给可信主进程处理，不属于窗口桥接的公开响应。
export type HostAnswer=Answer&{location?:string}

/** 三项必须同时匹配，来源相同的子框架也不继承主窗口权限。 */
export function trusted(owner:unknown,event:{sender:unknown;senderFrame:unknown},main:unknown,url:string) {
  const frame=event.senderFrame as {url?:string}|null
  return !!owner && owner===event.sender && !!frame && frame===main && frame.url===url
}

/** 同步操作和异步确认共用固定错误表，原件路径、执行器异常和数据库明细不进入页面。 */
function failure(action:Action,error:unknown):Answer {
  const code=error instanceof Error?error.message:''
  const allowed=['INVALID_REQUEST','SCOPE_DENIED','REVISION_CONFLICT','REQUEST_CONFLICT',
    'SOURCE_CHANGED','SOURCE_LIMIT','CAPABILITY_UNVERIFIED','BUDGET_EXHAUSTED','OUTCOME_UNKNOWN','EXPORT_FAILED']
  return {requestId:action.requestId,error:allowed.includes(code)?code:'UNAVAILABLE'}
}

/** 单窗口只绑定一个视图。重连用最新完整快照补齐，旧视图的解绑不能误伤新聊天。 */
export class Channel {
  private closed=false
  private bound?:string
  private delivery:Delivery
  private questions:Questions
  private tasks:TaskDesk

  /** 执行器归服务持有，切换视图不影响在途请求。未注入经过验证的提供方时仅可核对。 */
  constructor(private records:Records,provider?:Provider,harness?:TaskHarness) {
    this.tasks=new TaskDesk(records,harness)
    this.delivery=new Delivery(records)
    this.questions=new Questions(records,this.delivery,provider)
  }

  /** 服务关闭后拒绝迟到的模型回包；单纯的窗口解绑不能调用此方法。 */
  close() {
    this.closed=true
    this.questions.reset()
    this.tasks.reset()
    this.delivery.close()
    this.bound=undefined
  }

  /** 异步等待自动路由、任务确认或重做。raw 为窗口意图，paths 为宿主选框路径，返回 Promise<HostAnswer>。 */
  async receive(raw:unknown,paths:string[]=[]):Promise<HostAnswer> {
    if(raw&&typeof raw==='object'&&'op' in raw&&raw.op==='agent') {
      const parsed=actions.safeParse(raw)
      if(!parsed.success||parsed.data.op!=='agent')return {requestId:'',error:'INVALID_REQUEST'}
      const action=parsed.data,command=action.command
      const asyncAgent=command.kind==='audit'||command.kind==='gitInspect'||command.kind==='gitCommit'||command.kind==='gitPush'
      if(!asyncAgent&&(command.kind!=='start'||!command.infer&&!command.unfocused))return this.handle(action,paths)
      const {requestId,viewId,scopeId,chatId}=action
      const key=JSON.stringify([viewId,scopeId,chatId])
      if(this.closed||paths.length||key!==this.bound||!this.records.agents)return {requestId,error:'SCOPE_DENIED'}
      try {
        const state=this.records.locate(action)
        if(asyncAgent) {
          const agent=command.kind==='audit'
            ?await this.records.agents.audit(state,command)
            :command.kind==='gitInspect'
              ?await this.records.agents.gitInspect(state,command)
              :await this.records.agents.gitCommit(state,command)
          if(this.closed||key!==this.bound)return {requestId,error:'SCOPE_DENIED'}
          return {requestId,viewId,agent}
        }
        if(state.revision!==action.revision)throw Error('草稿已变化，请重新发送。')
        const versions=new Map<string,number>()
        const route=this.records.agents.route(state,command,versions)
        // 确定的追加与撤销在本次事件循环内受理，避免等待 Promise 时原任务抢先进入交付。
        const selected=route instanceof Promise?await route:route
        // 模型等待期间可能切换聊天或修改草稿，沿用同步入口重新核验绑定和版本。
        if(this.closed||key!==this.bound)return {requestId,error:'SCOPE_DENIED'}
        return this.dispatch({...action,command:selected},paths,versions)
      } catch(error) {
        return {requestId,viewId,agent:{error:error instanceof Error&&/^[一-龥]/.test(error.message)?error.message:'请核对任务归属。'}}
      }
    }
    if (!raw || typeof raw!=='object' || !('op' in raw) || (raw.op!=='task.confirm' && raw.op!=='task.redo')) return this.handle(raw,paths)
    const parsed=actions.safeParse(raw)
    if (!parsed.success || (parsed.data.op!=='task.confirm' && parsed.data.op!=='task.redo')) return {requestId:'',error:'INVALID_REQUEST'}
    const action=parsed.data
    const {requestId,viewId,scopeId,chatId}=action
    // 核验与同步操作相同的绑定及聊天修订。确认不能从消息里附带原件路径。
    const key=JSON.stringify([viewId,scopeId,chatId])
    if (this.closed || this.bound!==key || (action.op==='task.confirm' && paths.length)) return {requestId,error:'SCOPE_DENIED'}
    try {
      // 只有重做直接要求当前聊天修订。首次确认由任务服务核对，已有确认回执不能因后续聊天输入而丢失。
      if (action.op==='task.redo' && this.records.locate(action).revision!==action.revision) throw Error('REVISION_CONFLICT')
      const status=action.op==='task.confirm'?await this.tasks.confirm(action):await this.tasks.redo(action,paths)
      if (this.closed || this.bound!==key) return {requestId,error:'SCOPE_DENIED'}
      return {requestId,viewId,status}
    } catch (error) {return failure(action,error)}
  }

  /** 从本地窗口接收白名单意图，失败只回传已知错误，不返回数据库细节。 */
  handle(raw:unknown,paths:string[]=[]):HostAnswer {
    // 关闭后再订阅会使已停用的执行器无法接收新受理，必须在任何读写之前拒绝。
    if (this.closed) return {requestId:'',error:'OFFLINE'}
    const parsed=actions.safeParse(raw)
    if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
    const action=parsed.data
    try {
      return this.dispatch(action,paths)
    } catch (error) {
      return failure(action,error)
    }
  }

  /** 视图序号仅在所属聊天内比较。落后时返回完整快照，超前时拒绝。 */
  private dispatch(action:Action,paths:string[],versions?:ReadonlyMap<string,number>):HostAnswer {
    const {requestId}=action
    if (action.op==='workspace.open') {
      this.questions.reset()
      this.tasks.reset()
      this.records.sources.clear()
      this.bound=undefined
      return {requestId,snapshot:this.records.resumeView()}
    }
    const {viewId,scopeId,chatId,revision}=action
    const key=JSON.stringify([viewId,scopeId,chatId])
    // 先核对归属和修订。已失效的视图不能触发磁盘上的资料重读。
    const current=this.records.locate(action)
    if (revision>current.revision) throw Error('REVISION_CONFLICT')
    // 相同订阅只替换标识，永远不启动任务或追加监听器。
    if (action.op==='view.detach') {
      if (key===this.bound) {this.questions.reset();this.tasks.reset();this.bound=undefined;this.records.sources.clear()}
      return {requestId,viewId}
    }
    const sources=this.records.sources
    if (action.op==='view.subscribe') {
      if (key!==this.bound) sources.clear()
      this.questions.reset()
      this.tasks.reset()
      const history=this.delivery.page(action)
      this.records.rememberView(action)
      this.bound=key
      // 重连只按原请求标识查询本聊天回执，未命中不自动重做旧操作。
      const found=action.lookup?this.records.db.prepare(
        // 旧任职残留的问答回执不能向新任职证明已受理，普通草稿仍按原范围和聊天恢复。
        `SELECT r.revision FROM receipts r LEFT JOIN chat_history h ON h.requestId=r.id
         WHERE r.id=? AND r.scope=? AND r.chat=? AND (h.requestId IS NULL OR
           (h.scope=r.scope AND h.chat=r.chat AND h.bot=? AND h.permission=? AND h.skill=? AND h.skillRevision=?))`)
        .get(action.lookup,scopeId,chatId,current.botId,current.permission,current.skill,current.skillRevision):undefined
      const answer:Answer={requestId,viewId,history,snapshot:this.records.snapshot(action),accepted:found?Number(found.revision):undefined}
      if(current.project) {
        // 目录离线仍可查看历史和移除关联。只在订阅时列文件名，历史轮询和草稿保存都不扫盘。
        try {answer.projectPaths=projectCatalog(current.project).paths}
        catch {answer.reason='项目目录不可读或已被替换，请检查文件夹并重新添加。'}
      }
      return answer
    }
    // 旧页面即使仍有资源标识也不能回查或改动当前草稿。
    if (key!==this.bound) throw Error('SCOPE_DENIED')
    if(action.op==='agent') {
      const agents=this.records.agents
      if(!agents||paths.length&&(action.command.kind!=='attachImage'||paths.length!==1))throw Error('INVALID_REQUEST')
      const consumes=action.command.kind==='start'||action.command.kind==='steer'
      if(consumes&&revision!==current.revision)throw Error('REVISION_CONFLICT')
      const agent=agents.handle(current,action.command,requestId,versions,paths[0])
      if(consumes&&agent.accepted) {
        this.questions.reset()
        return {requestId,viewId,agent,snapshot:this.records.snapshot(action,false)}
      }
      return {requestId,viewId,agent}
    }
    if(action.op==='project.add'||action.op==='project.remove') {
      const projects=this.records.projects
      if(!projects||current.revision!==revision)throw Error('INVALID_REQUEST')
      let openChatId=chatId
      if(action.op==='project.add') {
        if(paths.length!==1)throw Error('INVALID_REQUEST')
        openChatId=projects.add(scopeId,current.botId,paths[0])
      } else {
        if(!current.chats.some(chat=>chat.project&&chat.chatId===action.projectId))throw Error('SCOPE_DENIED')
        if(this.records.agents?.busy(action.projectId))throw Error('OUTCOME_UNKNOWN')
        projects.remove({scopeId,chatId:action.projectId})
        this.records.agents?.clearFileGrants(action.projectId)
        if(chatId===action.projectId)openChatId=current.chats[0].chatId
      }
      this.questions.reset()
      return {requestId,viewId,openChatId}
    }
    // 重送已受理的意图可查回原回执，即使当前已有新稿件也不能再次清稿。
    if (action.op==='chat.send') return this.questions.send(action)
    if (action.op==='source.replace'||action.op==='draft.save') {
      // 主会话和本地项目可使用个人分工，资料联系人和中转不能保存这种草稿目标。
      if (action.op==='draft.save'&&(action.engine==='development'||action.engine==='review')&&
          (!this.records.personalRoles||(!current.project&&current.title!=='主会话'))) throw Error('INVALID_REQUEST')
      const answer=this.change(action,current.revision)
      if (answer.accepted!==current.revision) this.questions.reset()
      return answer
    }
    // 已受理的卡片在原范围只读重查。首次提交在写事务中复查聊天修订，不能沿用锁外读到的旧值。
    if (action.op==='task.prepare'||action.op==='task.cancel'||action.op==='memory.propose'||
        action.op==='memory.confirm'||action.op==='memory.cancel'||action.op==='memory.revoke') {
      if (paths.length) throw Error('INVALID_REQUEST')
      const {task,memory,replayed}=applyCard(this.records,action)
      // 旧请求回查不能作废用户刚刚为另一项操作重选的原件。配置读取也不能占用受理事务。
      if (!replayed&&(action.op==='task.prepare'||action.op==='task.cancel')) this.tasks.reset()
      if (task) {
        const status=this.tasks.status(action,task.attemptId)
        if (!isDeepStrictEqual(task,status.draft)) throw Error('REVISION_CONFLICT')
        return {requestId,viewId,task,status}
      }
      // 撤销返回重新核权后的当前列表，不缓存用户记忆正文或复活旧版本。
      if (action.op==='memory.revoke') return {requestId,viewId,memories:listMemories(this.records,action,current.botId)}
      return memory?{requestId,viewId,memory}:{requestId,viewId}
    }
    if (revision!==current.revision) throw Error('REVISION_CONFLICT')
    // 当前视图、聊天、修订与任职已核对，草案与记忆还需各自复验回答及提议版本。
    switch (action.op) {
      case 'task.status':
        this.tasks.reset()
        return {requestId,viewId,status:this.tasks.status(action,action.attemptId)}
      // 同步入口不能绕过受理与回执核验。每次重选替换上次授权。
      case 'task.redo':
      case 'task.confirm': throw Error('INVALID_REQUEST')
      case 'task.review': return {requestId,viewId,status:this.tasks.review(action,paths)}
      case 'task.publish': return {requestId,viewId,status:this.tasks.publish(action,action.confirmationId)}
      case 'task.version':
      case 'task.edit':
      case 'task.return':
      case 'task.decide':
      case 'task.allow':
      case 'task.store':
        return {requestId,viewId,status:this.tasks.revise(action)}
      // 决定验收不产生文件写权限。仅主进程可给独立的目标预览附带原生路径。
      case 'task.accept':
        if (paths.length) throw Error('INVALID_REQUEST')
        return {requestId,viewId,status:this.tasks.accept(action)}
      case 'task.exportReveal':
        if (paths.length) throw Error('INVALID_REQUEST')
        return {requestId,viewId,location:this.tasks.reveal(action)}
      case 'task.exportPrepare':
      case 'task.exportConfirm':
      case 'task.exportCancel':
        return this.tasks.exportDocument(action,paths)
      case 'task.source': return {requestId,viewId,source:this.tasks.source(action,paths)}
      case 'memory.list': return {requestId,viewId,memories:listMemories(this.records,action,action.botId)}
    }
    // 仅查询本机授权记录，不能通过游标或尝试标识切换到另一聊天。
    // 查询进行中的历史只刷新当前聊天，不因轮询重新解析选区文件。
    if (action.op==='chat.history') return {requestId,viewId,history:this.delivery.page(action,action.before),
      snapshot:this.records.snapshot(action,false)}
    // 停止只操作当前视图拥有的尝试，返回原历史。已完成或重复停止不会改写终态。
    if (action.op==='chat.stopTracking') {
      this.delivery.stop(action,action.attemptId)
      return {requestId,viewId,history:this.delivery.page(action),snapshot:this.records.snapshot(action,false)}
    }
    if (action.op==='chat.source') return this.citation(action,paths)
    // 发送核对只解析一次选区，避免先生成文件快照、再用另一版正文计算输入。
    if (action.op==='chat.check') return this.questions.review(action)
    const snapshot=this.records.snapshot(action)
    if (action.op==='source.cancel') {
      sources.clear()
      return {requestId,viewId,snapshot}
    }
    if (action.op==='source.pick') {
      if(action.project&&(!this.records.personalDefault||current.project||current.title!=='主会话'))throw Error('INVALID_REQUEST')
      return {requestId,viewId,snapshot,previews:sources.pick(paths,action.project)}
    }
    const row=sources.lookup(action,action.id)
    return {requestId,viewId,snapshot,previews:[preview(row.path,row.id,row.version)]}
  }

  /** 先由记录确认引用，再核对原始文件版本与位置。仅返回一个历史片段，不能把它附到新草稿。 */
  private citation(action:Extract<Action,{op:'chat.source'}>,paths:string[]):Answer {
    const {requestId,viewId,attemptId,index}=action
    const source=historySource(this.records.db,action,attemptId,index)
    if (!paths.length) return {requestId,viewId,previews:[]}
    if (paths.length!==1 || !source.version) throw Error('SCOPE_DENIED')
    const file=preview(paths[0],source.id,source.version)
    // 只认可原版本的确切出处。即便同名或内容相似，也不能显示其他段落。
    const parts=file.parts.filter(part=>part.location===source.location&&!part.uncertain)
    if (file.error || file.name!==source.name || parts.length!==1)
      return {requestId,viewId,previews:[{...source,parts:[],error:file.error??'无法核实原始出处'}]}
    return {requestId,viewId,previews:[{...file,parts}]}
  }

  /** 提交预期修订并保存受理凭据。同一请求可查回原修订，异内容不得重放。 */
  private change(action:Extract<Action,{op:'source.replace'|'draft.save'}>,current:number):Answer {
    const {db,sources}=this.records
    const {requestId,scopeId,chatId,viewId,revision}=action
    const digest=createHash('sha256').update(JSON.stringify({...action,viewId:undefined})).digest('hex')
    const receipt=db.prepare('SELECT * FROM receipts WHERE id=?').get(requestId)
    // 回执不重复应用旧清单，始终另外返回最新有权查看的快照。
    if (receipt) {
      if (receipt.digest!==digest) throw Error('REQUEST_CONFLICT')
      return {requestId,viewId,accepted:Number(receipt.revision),snapshot:this.records.snapshot(action)}
    }
    if (current!==revision) throw Error('REVISION_CONFLICT')
    const rows=action.op==='source.replace'?sources.prepare(action,action.items):undefined
    // 文件操作已结束，事务内仅更新所属聊天、引用和受理结果。
    db.exec('BEGIN')
    try {
      const update=db.prepare('UPDATE chats SET revision=revision+1 WHERE scope=? AND id=? AND revision=?')
      if (!update.run(scopeId,chatId,revision).changes) throw Error('REVISION_CONFLICT')
      // 覆盖值只写当前草稿。与来源共享修订号，旧窗口无法回滚最新清单。
      if (action.op==='draft.save') {
        db.prepare('UPDATE chats SET body=?,engine=? WHERE scope=? AND id=?')
          .run(action.body,action.engine,scopeId,chatId)
      } else if (rows) sources.replace(action,rows)
      db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(requestId,digest,revision+1,scopeId,chatId)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    return {requestId,viewId,accepted:revision+1,snapshot:this.records.snapshot(action,action.op!=='draft.save')}
  }
}
