import {DatabaseSync} from 'node:sqlite'
import type {Agent,Message,Session} from '../shared/api'

export class Store {
  db:DatabaseSync
  /** 只维护本应用会话与外部线程的映射，启动时不自动重放未完成的任务。 */
  constructor(path:string){
    this.db=new DatabaseSync(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS sessions(
      id TEXT PRIMARY KEY,root TEXT NOT NULL,title TEXT NOT NULL,agent TEXT NOT NULL,
      updated INTEGER NOT NULL,external TEXT);
      CREATE TABLE IF NOT EXISTS turns(
        key INTEGER PRIMARY KEY,id TEXT NOT NULL,prompt TEXT NOT NULL,answer TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',pending INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX IF NOT EXISTS by_session ON turns(id,key);
      CREATE TABLE IF NOT EXISTS prefs(root TEXT NOT NULL);
      UPDATE turns SET pending=0,error='上次运行中断，未自动重发' WHERE pending=1;`)
  }
  /** 工作区仅从用户主动选择的目录恢复，失效路径在服务层处理。 */
  last(){return this.db.prepare('SELECT root FROM prefs').get()?.root as string|undefined}
  /** 新选择替换上一次选择，其他工作区会话仍按目录保留。 */
  remember(root:string){this.db.prepare('INSERT OR REPLACE INTO prefs(rowid,root) VALUES(1,?)').run(root)}
  /** 运行状态以当前存活任务为准，防止重启后显示虚假的进行中状态。 */
  sessions(root:string,running:Map<string,unknown>):Session[]{
    const rows=this.db.prepare('SELECT id,title,agent,updated FROM sessions WHERE root=? ORDER BY updated DESC').all(root)
    return rows.map(row=>({...row,running:running.has(String(row.id))} as Session))
  }
  /** 已有会话不能切换目录或协议，防止把恢复标识发给其他客户端。 */
  begin(root:string,id:string,agent:Agent,prompt:string){
    const row=this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id)
    if(row&&(row.root!==root||row.agent!==agent))throw Error('会话所属目录或智能体不匹配')
    const now=Date.now()
    this.db.exec('BEGIN')
    try{
      this.db.prepare('INSERT INTO sessions(id,root,title,agent,updated) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated')
        .run(id,root,prompt.replace(/\s+/g,' ').slice(0,60),agent,now)
      const key=this.db.prepare('INSERT INTO turns(id,prompt) VALUES(?,?)').run(id,prompt).lastInsertRowid
      this.db.exec('COMMIT')
      return {key,external:row?.external as string|undefined}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  /** 只持久化外部线程标识，不读取或复制 CLI 账号凭证。 */
  bind(id:string,thread:string){this.db.prepare('UPDATE sessions SET external=? WHERE id=?').run(thread,id)}
  /** 按回合主键保存答复快照，防止并行会话或旧进程写入下一条记录。 */
  update(key:number|bigint,text:string,error:string,done:boolean){
    this.db.prepare('UPDATE turns SET answer=?,error=?,pending=? WHERE key=?').run(text,error,done?0:1,key)
  }
  /** 目录和会话双重过滤，仅返回当前工作区记录。 */
  history(root:string,id:string):Message[]{
    const rows=this.db.prepare('SELECT prompt,answer,error FROM turns JOIN sessions USING(id) WHERE id=? AND root=? ORDER BY key').all(id,root)
    const result:Message[]=[]
    for(const row of rows){
      result.push({role:'user',text:String(row.prompt)})
      if(row.answer)result.push({role:'assistant',text:String(row.answer)})
      if(row.error)result.push({role:'error',text:String(row.error)})
    }
    return result
  }
}
