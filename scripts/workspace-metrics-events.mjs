import assert from 'node:assert/strict'
import {lstatSync,realpathSync} from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'

const text='虚构表头核对'

/** 在主会话原空稿逐字输入，按 W19 首字含合成预编辑、逐字读取、首击至同步提示三段计时。不发送或触碰系统候选。 */
export async function typeDraft(page,clock) {
  const draft=page.locator('textarea[aria-label="草稿"]')
  await draft.waitFor()
  assert.ok(await draft.isEditable()&&await draft.inputValue()==='')
  await draft.focus()
  const session=await page.context().newCDPSession(page)
  try{
    const keys=[],start=clock(),tick=performance.now()
    let read=tick
    await session.send('Input.imeSetComposition',{text:'xu',selectionStart:2,selectionEnd:2})
    for(const [index,letter] of [...text].entries()){
      // 每一字都从当前受控草稿读取。合并输入无法识别中途丢字或重绘带来的重复。
      await session.send('Input.insertText',{text:letter})
      assert.ok(await draft.inputValue()===text.slice(0,index+1))
      const now=performance.now()
      keys.push(now-read)
      read=now
    }
    const dirty=await page.getByText('尚未保存',{exact:true}).isVisible()
    await page.getByText('草稿已同步',{exact:true}).waitFor({timeout:6000})
    const savedMs=performance.now()-tick,end=clock()
    // 真正落账在后续同库只读事务复核。不能把等待数据库读取的时间加进界面读回与保存时长。
    const focused=await draft.evaluate(node=>node===document.activeElement&&document.hasFocus())
    return {合成输入:true,首击时点:start,同步时点:end,逐字毫秒:keys,六字读回毫秒:read-tick,首击至同步毫秒:savedMs,
      先见未保存:dirty,焦点保留:focused,原文保留:await draft.inputValue()===text}
  }finally{await session.detach()}
}

/** 同一原任务采集“确认并加入队列”实际点击与主会话状态刷新。只观察契约属性，不读取其他任务或原答。 */
export async function observeCards(page,tasks,epoch) {
  const handle=await page.evaluateHandle(({tasks,epoch})=>{
    const values=tasks.map(()=>({clicks:0,clicked:null,active:null,rendered:null,visible:null,problem:null}))
    const now=()=>Date.now()-epoch
    // 打开着的弹窗会遮住任务卡。另记 DOM 就绪与原卡在视区确实可见，防止把后台刷新当作用户已看到。
    function read() {
      const modal=document.querySelector('dialog[open]:modal')
      for(const node of document.querySelectorAll('.taskList .jobLink[data-task-id][data-task-status]')){
        const row=values[tasks.indexOf(node.dataset.taskId)]
        if(!row||!node.getClientRects().length)continue
        const status=node.dataset.taskStatus
        if(status==='执行中')row.active??=now()
        if(['待核实','等待处理','已停止','已失败'].includes(status))row.problem??=now()
        if(status!=='待核对回报')continue
        // 仅在本人看得到的状态文字与任务属性一致时取数，不用“已验收”等后续阶段代填完成状态。
        const title=node.querySelector(':scope > b')
        if(!title?.innerText?.endsWith(' · '+status))continue
        row.rendered??=now()
        const box=title.getBoundingClientRect()
        if(!modal&&box.width&&box.height&&title.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)))
          row.visible??=now()
      }
    }
    let frame
    /** 合并同一帧的结构变化。观察器只读页面，不调业务接口、不滚动、不修改焦点或滚动位置。 */
    function schedule() {
      if(frame===undefined)frame=requestAnimationFrame(()=>{frame=undefined;read()})
    }
    /** 只计入获得实际点击的单一预览。按选中行回溯 taskId，不能按四项点击顺序配对。 */
    function click(event) {
      const button=event.target.closest?.('button')
      if(!event.isTrusted||button?.textContent!=='确认并加入队列'||button.disabled)return
      const selected=button.closest('dialog')?.querySelectorAll('[data-queue-item][data-selected=true]')
      if(selected?.length!==1)return
      const key=selected[0].closest('[data-queue-task]')?.dataset.queueTask
      const row=values[tasks.indexOf(key)]
      if(row){row.clicks++;row.clicked??=now()}
    }
    const changes=new MutationObserver(schedule)
    changes.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-task-status','open']})
    document.addEventListener('click',click,true)
    document.addEventListener('scroll',schedule,true)
    schedule()
    // 销毁同一批次观察器，避免长时间运行时轮次相互累计。
    return ()=>{
      changes.disconnect()
      document.removeEventListener('click',click,true)
      document.removeEventListener('scroll',schedule,true)
      if(frame!==undefined)cancelAnimationFrame(frame)
      read()
      return values
    }
  },{tasks,epoch})
  return async()=>{
    try{return await handle.evaluate(finish=>finish())}
    finally{await handle.dispose()}
  }
}

/** 采样与提交碰在一起时，SQLite 的临时回滚日志可能正被删除。只在可确认的静止间隙打开读连接，
 * 遇到链接、稳定存在的异常文件或持续占用时停止采样。等待仅涉及本地观测，不重做许可或投递。 */
async function stableRead(scope) {
  for(let n=0;n<24;n++){
    scope.verify()
    const journal=lstatSync(scope.file+'-journal',{throwIfNoEntry:false})
    if(journal){
      // 即使暂时读不到物理位置也不能越过校验。普通日志消失后重新从原库身份检查开始。
      assert.ok(journal.isFile()&&journal.nlink<=1)
      await pause(18)
      continue
    }
    for(const suffix of ['-wal','-shm']){
      const part=scope.file+suffix,info=lstatSync(part,{throwIfNoEntry:false})
      if(info)assert.ok(info.isFile()&&info.nlink===1&&realpathSync.native(part)===part)
    }
    return
  }
  throw Error('SAMPLE_BUSY')
}

/** 只读同一全新物理库。主会话六字、队列、计量和原生证据在一份快照中核验，计时不引入写锁或服务初始化。 */
export async function queueSnapshot(app,scope,tasks,epoch) {
  const {profile,file}=scope
  await stableRead(scope)
  const result=await app.evaluate(({app},{profile,file,tasks,epoch,text})=>{
    if(app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('PROFILE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file,{readOnly:true,timeout:150})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445731||
          db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WORKSPACE')
      // 计数同时覆盖整个独占库以及本题原任务，防止其他任务漏算或一次授权出现第二次尝试。
      const totals=db.prepare(`SELECT
        (SELECT capacity FROM queue_capacity WHERE singleton=1) capacity,
        (SELECT count(*) FROM queue_items) items,(SELECT count(*) FROM queue_attempts) attempts,
        (SELECT count(*) FROM queue_calls) calls,(SELECT count(*) FROM native_run_log) logs,
        (SELECT count(*) FROM queue_calls WHERE state IN ('held','started')) occupied,
        (SELECT count(*) FROM queue_events WHERE label LIKE '模拟%') simulated,
        (SELECT count(*) FROM attempts) personal,(SELECT count(*) FROM chat_history) history,
        (SELECT count(*) FROM native_personal_usage) personalUsage,
        (SELECT count(*) FROM chats c JOIN scopes s ON c.scope=s.id WHERE s.kind='personal'
          AND c.title='主会话' AND c.body=?) draft`).get(text)
      const lane=db.prepare(`SELECT q.state item,a.state attempt,c.state meter,l.state result,
         (SELECT count(*) FROM queue_events WHERE itemId=q.id AND label='已确认执行') confirmed,
         (SELECT min(at) FROM queue_events WHERE itemId=q.id AND label='已确认执行') consent,
         (SELECT count(*) FROM queue_events WHERE itemId=q.id AND attemptId=a.id AND label='已预留') held,
         (SELECT count(*) FROM queue_events WHERE itemId=q.id AND attemptId=a.id AND label='本机客户端已启动') starts,
         (SELECT count(*) FROM queue_events WHERE itemId=q.id AND attemptId=a.id AND label='本机回合已结束') ends,
         c.reservedAt reserved,a.startedAt started,a.endedAt settled,l.submitted_at submitted,l.started_at accepted,
         l.first_at first,l.ended_at ended,l.tokens,proof.finishedAt sealed,json_array_length(l.actions) actions
         FROM queue_items q LEFT JOIN queue_attempts a ON a.itemId=q.id AND a.id=q.attemptId
         LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.sessionId=q.lane AND c.scope=q.scope AND c.taskId=q.taskId
         LEFT JOIN native_run_log l ON l.item_id=q.id AND l.attempt_id=a.id AND l.task_id=q.taskId
           AND l.scope_id=q.scope AND l.step=q.step AND l.version=json_extract(q.source,'$.version')
         LEFT JOIN native_queue_claims proof ON proof.attemptId=a.id AND proof.result IS NOT NULL
         WHERE q.taskId=? AND q.step IS NOT NULL AND json_extract(q.source,'$.follow') IS NULL`)
      // 只回传固定计数和相对时刻。未观察到时间戳保留 null，不依据其他阶段倒推。
      const rows=tasks.map(key=>{
        const found=lane.all(key)
        if(found.length!==1)throw Error('WORKSPACE_TASK')
        const row=found[0]
        for(const name of ['consent','reserved','started','settled','submitted','accepted','first','ended','sealed']){
          const value=row[name]
          if(value!==null&&new Date(value).toISOString()!==value)throw Error('WORKSPACE_TIME')
          row[name]=value===null?null:Date.parse(value)-epoch
        }
        return row
      })
      return {totals,rows}
    }finally{db.close()}
  },{profile,file,tasks,epoch,text})
  scope.verify()
  return result
}
