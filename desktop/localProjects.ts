import {randomUUID} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {basename,join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {Candidate} from '../shared/projectIndex'
import type {Address,Chat} from './records'
import {directory,entries,resolveLocal} from './projectIndex'
import {atomic} from './queueRecords'

/** 仅在原生工作台挂载。项目索引与个人聊天共用事务，原工作台库沿用自己的版本和表结构。 */
export class LocalProjects {
  /** db（DatabaseSync）为个人库，folder（string）为应用数据目录，home（string）为宿主核实的用户目录。 */
  constructor(private db:DatabaseSync,private folder:string,private home?:string) {
    db.prepare('ATTACH DATABASE ? AS local_projects').run(join(folder,'local-projects-v1.sqlite'))
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.folders(
      scope TEXT NOT NULL,chat TEXT PRIMARY KEY,identity TEXT NOT NULL,path TEXT,UNIQUE(scope,identity));
      CREATE TABLE IF NOT EXISTS local_projects.reads(attempt TEXT PRIMARY KEY,files TEXT NOT NULL)`)
  }

  /** 为总管提供独立的本机目录，返回经核实的 Candidate。首次对话时创建，拒绝使用链接。 */
  managerRoot():Candidate {
    const path=join(this.folder,'OnCue')
    mkdirSync(path,{recursive:true,mode:0o700})
    return directory(path)
  }

  /** 只列出 scope（string，个人范围）下 bot（string，任职编号）仍有目录关联的聊天，返回 Chat[]。 */
  list(scope:string,bot:string):Chat[] {
    const rows=this.db.prepare(`SELECT c.id,c.revision,f.path,f.identity FROM local_projects.folders f
      JOIN chats c ON c.scope=f.scope AND c.id=f.chat WHERE c.scope=? AND c.bot=? AND f.path IS NOT NULL
      ORDER BY f.rowid DESC`).all(scope,bot)
    return rows.map(row=>{
      const path=String(row.path),name=basename(path)
      return {chatId:String(row.id),revision:Number(row.revision),title:name,project:{name,path,identity:String(row.identity)}}
    })
  }

  /** 校验 path（string，原生选框或已保存草稿中的目录），返回目录身份、聊天编号和事务内登记回调。
   * scope、bot 分别为个人范围和任职编号（string）。校验阶段只读，任务受理失败时不添加项目。 */
  prepare(scope:string,bot:string,path:string) {
    let root:Candidate
    try {
      if(path.startsWith('~/')&&this.home)path=this.home+path.slice(1)
      // Windows 原生选框只提供本机目录。禁止借 UNC、设备、父级段或替代数据流改变已选范围。
      if(process.platform==='win32'&&(!/^[a-z]:\\[^:]+$/i.test(path)||path.split(/[\\/]/).some(p=>p==='.'||p==='..')))throw Error()
      if(path.length>4096||/[\x00-\x1f\x7f]/.test(path)||path.split('/').some(part=>part==='..'||part==='.'))throw Error()
      root=directory(resolveLocal(path))
      entries(root,{folders:1,entries:4096})
    } catch(error) {
      if(error instanceof Error&&error.message==='SOURCE_LIMIT')throw error
      throw Error('SOURCE_CHANGED')
    }
    const prior=this.db.prepare('SELECT chat FROM local_projects.folders WHERE scope=? AND identity=?').get(scope,root.identity)
    const chat=prior?String(prior.chat):randomUUID()
    return {root,chat,attach:()=>{
      if(directory(root.path).identity!==root.identity)throw Error('SOURCE_CHANGED')
      if(!prior) {
        this.db.prepare('INSERT INTO chats(scope,id,bot,title) VALUES(?,?,?,?)').run(scope,chat,bot,'本地项目 · '+root.name)
        this.db.prepare('INSERT INTO local_projects.folders(scope,chat,identity,path) VALUES(?,?,?,?)').run(scope,chat,root.identity,root.path)
      } else this.db.prepare('UPDATE local_projects.folders SET path=? WHERE chat=?').run(root.path,chat)
      return chat
    }}
  }

  /** 用选框路径 path（string）关联 scope（个人范围）与 bot（个人任职），返回项目聊天编号 string。 */
  add(scope:string,bot:string,path:string):string {
    return atomic(this.db,this.prepare(scope,bot,path).attach)
  }

  /** 解除 address 所指项目的路径关联，保留目录身份、会话和草稿。回答尚未结束或修订失效则拒绝整项。 */
  remove(address:Address) {
    const {scopeId,chatId}=address
    atomic(this.db,()=>{
      const result=this.db.prepare(`UPDATE local_projects.folders SET path=NULL WHERE scope=? AND chat=? AND path IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM attempts WHERE scope=? AND chat=? AND state='running')`).run(scopeId,chatId,scopeId,chatId)
      if(!result.changes)throw Error('OUTCOME_UNKNOWN')
      // Windows 重新关联同一目录会复用聊天号。解除与撤销旧文件查看修订须同时提交，避免旧终端凭同一位置重获授权。
      if(process.platform==='win32'&&!this.db.prepare('UPDATE chats SET revision=revision+1 WHERE scope=? AND id=?')
        .run(scopeId,chatId).changes)throw Error('SCOPE_DENIED')
    })
  }
}
