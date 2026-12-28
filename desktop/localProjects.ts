import {randomUUID} from 'node:crypto'
import {basename,join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {Candidate} from '../shared/projectIndex'
import type {Address,Chat} from './records'
import {directory,entries,resolveLocal} from './projectIndex'
import {atomic} from './queueRecords'

/** 仅在 Mac 手动入口挂载。项目索引与个人聊天共用事务，原工作台库沿用自己的版本和表结构。 */
export class LocalProjects {
  /** db（DatabaseSync）为已核验的个人库连接，folder（string）为应用数据目录。 */
  constructor(private db:DatabaseSync,folder:string) {
    db.prepare('ATTACH DATABASE ? AS local_projects').run(join(folder,'local-projects-v1.sqlite'))
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.folders(
      scope TEXT NOT NULL,chat TEXT PRIMARY KEY,identity TEXT NOT NULL,path TEXT,UNIQUE(scope,identity));
      CREATE TABLE IF NOT EXISTS local_projects.reads(attempt TEXT PRIMARY KEY,files TEXT NOT NULL)`)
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

  /** 使用系统选框的 path（string）在 scope（string，个人范围）和 bot（string，个人任职）下打开项目。
   * 返回聊天编号 string。重复添加或重新关联同一目录复用原草稿，同路径替换的目录使用新会话。 */
  add(scope:string,bot:string,path:string):string {
    let root:Candidate
    try {
      root=directory(resolveLocal(path))
      entries(root,{folders:1,entries:4096})
    } catch(error) {
      if(error instanceof Error&&error.message==='SOURCE_LIMIT')throw error
      throw Error('SOURCE_CHANGED')
    }
    return atomic(this.db,()=>{
      const prior=this.db.prepare('SELECT chat FROM local_projects.folders WHERE scope=? AND identity=?').get(scope,root.identity)
      const chat=prior?String(prior.chat):randomUUID()
      if(!prior) {
        this.db.prepare('INSERT INTO chats(scope,id,bot,title) VALUES(?,?,?,?)').run(scope,chat,bot,'本地项目 · '+root.name)
        this.db.prepare('INSERT INTO local_projects.folders(scope,chat,identity,path) VALUES(?,?,?,?)').run(scope,chat,root.identity,root.path)
      } else this.db.prepare('UPDATE local_projects.folders SET path=? WHERE chat=?').run(root.path,chat)
      return chat
    })
  }

  /** 解除 address（Address，项目会话）的路径关联。保留目录身份摘要和会话，运行中的问题需先结束。 */
  remove(address:Address) {
    const {scopeId,chatId}=address
    const result=this.db.prepare(`UPDATE local_projects.folders SET path=NULL WHERE scope=? AND chat=? AND path IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM attempts WHERE scope=? AND chat=? AND state='running')`).run(scopeId,chatId,scopeId,chatId)
    if(!result.changes)throw Error('OUTCOME_UNKNOWN')
  }
}
