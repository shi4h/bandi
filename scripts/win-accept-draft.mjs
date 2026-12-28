import assert from 'node:assert/strict'
import {join} from 'node:path'

/** 仅读取本轮交付库的固定计数。以原稿核实一次同步，并检查个人问答未新增尝试，不能把队列用量算作草稿发送。 */
export async function persistedDraft({app,profile,database},draft) {
  assert.equal(database,join(profile,'bandi-p3-review.sqlite'))
  const counts=await app.evaluate(({app},{profile,database,draft})=>{
    const fs=process.getBuiltinModule('node:fs')
    if(app.getPath('userData')!==profile||fs.realpathSync.native(database)!==database||
      fs.lstatSync(database).nlink!==1)throw Error('DRAFT_SCOPE')
    // 仅读取同一快照的存在性和数量。不得启动业务仓库构造器，它可能将正在执行的工作标记为待核实。
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('DRAFT_SCOPE')
      return db.prepare('SELECT (SELECT count(*) FROM chats WHERE title=? AND body=?) draft,'+
        '(SELECT count(*) FROM attempts) attempts,(SELECT count(*) FROM chat_history) messages,'+
        '(SELECT count(*) FROM queue_attempts) runs,(SELECT count(*) FROM queue_calls) calls').get('主会话',draft)
    }finally{db.close()}
  },{profile,database,draft})
  // 只有原主会话匹配这份原稿且没有个人问答才返回计数。其他场景还会另查同批项目的用量。
  assert.ok(counts.draft===1&&counts.attempts===0&&counts.messages===0)
  return counts
}
