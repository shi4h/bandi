import {watchMainWindow} from './win-window.mjs'

const prefix='虚构草稿，'
const spelling='lianxi'
const choice='联系'

/** 只在空白个人主会话准备一次。按两份任务标题和进度的实际位置调整消息区，输入期间不再滚动或移焦。 */
async function prepare({page,field}) {
  const draft=field('草稿')
  await draft.waitFor()
  await page.waitForFunction(()=>document.querySelectorAll('main.chat .leadTask[data-task-id]').length===2)
  const ready=await draft.evaluate(input=>{
    // 先核对两个任务均未执行，避免把回到旧库后的完成状态当作本轮回报。
    const feed=document.querySelector('main.chat .feed')
    const cards=[...feed.querySelectorAll('.leadTask[data-task-id]')]
    if (innerWidth!==1280||innerHeight!==900||input.value!==''||input.readOnly||
        document.querySelector('main.chat h2')?.textContent!=='主会话'||cards.length!==2) return false
    // 初次填前缀也要确认原收件对象，避免等到监听开始才发现填写到了其他收件人。
    if (document.querySelector('main.chat .top .tag')?.textContent!=='个人空间'||
        document.querySelector('aside.right .details .row b')?.textContent!=='资料 Bot'||
        document.querySelector('main.chat .history,main.chat .review,dialog[open]')) return false
    // 同一任务名不能代替原任务号。两张卡的前后位置可能随工作推进变化，不按列表顺序认领。
    const titles=cards.map(card=>card.querySelector('h3')?.textContent)
    if (!['01','02'].every(tag=>titles.includes('只读核对表头 '+tag))||
        new Set(cards.map(card=>card.dataset.taskId).filter(Boolean)).size!==2||
        cards.some(card=>card.querySelector(':scope > p.small')?.textContent!=='当前步骤　核对列顺序 · 等待中')) return false
    // 主栏上方还有分工入口，直接滚到底部可能裁掉第一张标题。只对齐两行标题和对应状态的中心。
    const box=feed.getBoundingClientRect()
    const top=cards[0].querySelector('h3').getBoundingClientRect().top
    const bottom=cards[1].querySelector(':scope > p.small').getBoundingClientRect().bottom
    feed.scrollTop+=Math.round((top+bottom-box.top-box.bottom)/2)
    return true
  })
  if (!ready) throw Error('IME_TARGET')
  // fill 本身取得焦点。等待回报期间不再调用 focus、fill 或恢复草稿，只有离线排练另行合成拼写和选词。
  await draft.fill(prefix)
  return draft
}

/** 绑定原生主窗口并持续监听失焦。仅查询最终焦点会漏掉临时切窗和窗口被替换，故失效后永不恢复。 */
async function nativeFocus(app) {
  return app.evaluateHandle(({BrowserWindow,app})=>{
    const [owner,...others]=BrowserWindow.getAllWindows()
    let valid=!!owner&&!others.length&&owner.isFocused()
    const lost=()=>{valid=false}
    owner?.on('blur',lost)
    app.on('browser-window-created',lost)
    // 始终用原对象重查系统焦点。结束时只拆本观察器的监听，不改变应用窗口或焦点。
    return {
      check:()=>valid&&!owner.isDestroyed()&&owner.isFocused()&&BrowserWindow.getFocusedWindow()===owner,
      dispose:()=>{
        if (owner&&!owner.isDestroyed()) owner.off('blur',lost)
        app.off('browser-window-created',lost)
      }
    }
  })
}

/** 在原控件内判定输入法、收件对象和工作卡。只保存允许的拼写序号和光标位置，不收集按键、候选或正文。 */
async function observeDraft(draft,synthetic) {
  return draft.evaluateHandle((input,{prefix,spelling,choice,synthetic})=>{
    const feed=document.querySelector('main.chat .feed')
    const cards=[...feed.querySelectorAll('.leadTask[data-task-id]')].map(node=>({
      node,id:node.dataset.taskId,title:node.querySelector('h3').textContent,phase:'等待中'
    }))
    const cancel=new AbortController(),watch={signal:cancel.signal}
    // 微软拼音可能在拼音音节之间插入分隔符。只接受本题四种等价显示，进入核验后连分隔符也不得变化。
    const allowed=[spelling,"lian'xi",'lian’xi','lian xi'].map(word=>prefix+word)
    let started=0,updates=0,ended=0,received=0,failed=false,armed=false
    let stableAt=0,format=-1,left=-1,right=-1,finalDirty=false
    // 首个失败原因只记录固定枚举，不能带出输入、窗口名称或私有路径。
    const fail=code=>{failed||=typeof code==='string'?code:'FOCUS'}
    const query=selector=>document.querySelector(selector)
    /** 同时核对个人空间、原会话、资料 Bot 和原引擎。更换项目后切回来也不能继续本轮。 */
    function target() {
      return innerWidth===1280&&innerHeight===900&&document.hasFocus()&&document.activeElement===input&&
        input.isConnected&&!input.readOnly&&query('main.chat h2')?.textContent==='主会话'&&
        query('nav.workspaceNav button.nav.active')?.textContent==='主会话'&&
        query('main.chat .top .tag')?.textContent==='个人空间'&&query('aside.right .details .row b')?.textContent==='资料 Bot'&&
        query('main.chat .compose select[aria-label="本次引擎"]')?.value===''&&
        query('main.chat button[aria-label="发送"]')?.disabled===true&&!query('main.chat .history,main.chat .review,dialog[open]')
    }
    /** 只核对真实标题和步骤是否同时落在主栏视口内。系统输入法悬浮层和候选可见性仍由本人确认。 */
    function visible(row) {
      if (!row) return false
      const box=feed.getBoundingClientRect(),rect=row.getBoundingClientRect()
      return rect.height>0&&rect.width>0&&rect.top>=box.top-1&&rect.bottom<=box.bottom+1&&
        rect.left>=box.left-1&&rect.right<=box.right+1
    }
    /** 开始回报前锁定已稳定的预编辑。只接受一次连续合成，不能把先选词再重输解释为原输入仍在。 */
    function composing() {
      return started===1&&updates>0&&ended===0&&format>=0&&input.value===allowed[format]&&
        input.selectionStart===left&&input.selectionEnd===right
    }
    /** 每次实际卡片变化都复核同一任务。不能按队列通知次数计数，预留与启动也会各发一次通知。 */
    function inspect() {
      if (!target()||feed.querySelectorAll('.leadTask[data-task-id]').length!==2) return fail('TARGET')
      if (armed&&received<2&&!composing()) return fail('SPELLING')
      let added=0
      for (const card of cards) {
        const {node,id,title,phase}=card
        const head=node.querySelector('h3'),line=node.querySelector(':scope > p.small')
        // 状态更新必须保留原卡、原编号和可见标题。换同名任务、额外窗口或旧卡消失均终止本轮。
        if (!feed.contains(node)||node.dataset.taskId!==id||head?.textContent!==title||!visible(head)||!visible(line))
          return fail('CARD')
        const next=/^当前步骤　核对列顺序 · (等待中|执行中|已完成)$/.exec(line.textContent)?.[1]
        if (next===phase) continue
        // 只允许原步骤从等待进入执行，再各自完成。两个状态被合并显示时无法核实中间态，不能判通过。
        if (!armed||!composing()) return fail('EARLY')
        if (phase==='执行中'&&next==='已完成') added++
        else if (phase!=='等待中'||next!=='执行中') return fail('PHASE')
        card.phase=next
      }
      if (added>1) return fail('MERGED')
      received+=added
      // 预编辑也会自动保存。必须看见最终汉字自己的脏稿再等同步，防止把上一次拼音的保存提示误作选词回执。
      if (received===2&&input.value===prefix+choice&&query('main.chat .composeFooter .small')?.textContent==='尚未保存')
        finalDirty=true
    }
    // 不监听键盘或读取事件正文。真实组合开始与更新是必要条件，普通文本粘贴和页面派发的事件不能放行。
    input.addEventListener('compositionstart',event=>{
      if (!event.isTrusted||++started!==1||input.value!==prefix) fail('BEGIN')
    },watch)
    input.addEventListener('compositionupdate',event=>{
      if (!event.isTrusted||started!==1||ended) fail('UPDATE')
      updates++
      stableAt=performance.now()
    },watch)
    // 选词可能先改变文本或光标再结束合成。仅在两张卡分别完成后允许此转换。
    input.addEventListener('compositionend',event=>{
      // Chromium 通过 Input.insertText 代选词时会产生不受信任的结束事件。只限显式合成对照，本人选词仍需可信事件。
      if (!event.isTrusted&&!synthetic)fail('TRUST')
      if(received!==2)fail(!armed?'UNARMED':received?'FIRST':'BEFORE')
      if(++ended!==1)fail('REPEATED')
      queueMicrotask(inspect)
    },watch)
    input.addEventListener('blur',fail,watch)
    window.addEventListener('blur',fail,watch)
    // 监听输入及选择变化，防止临时覆盖或移光标后又复原逃过最终快照。
    input.addEventListener('input',inspect,watch)
    document.addEventListener('selectionchange',inspect,watch)
    feed.addEventListener('scroll',inspect,watch)
    const observer=new MutationObserver(inspect)
    observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true})
    /** 只在真实更新后至少稳定一小段时间才允许启动两路。首击前不主动改写或提交任何内容。 */
    function ready() {
      if (armed) return true
      const match=allowed.indexOf(input.value)
      if (!started||!updates||ended||match<0||input.selectionStart<prefix.length) return false
      if (format!==match||left!==input.selectionStart||right!==input.selectionEnd) {
        format=match
        left=input.selectionStart
        right=input.selectionEnd
        stableAt=performance.now()
      }
      armed=performance.now()-stableAt>=350&&composing()
      return armed
    }
    /** 完成时同时核对最后一份已同步状态和未发送草稿。仅返回数字、布尔量及内部等待标记。 */
    function status(stage) {
      inspect()
      if (failed) return failed
      if (stage==='ready') return Number(ready())
      if (stage==='reports') return Number(received===2)
      if (!ended) return 0
      // 末次选词须恰好落在原前缀后。任何额外编辑或光标移位不能用脚本补填修复。
      const expected=prefix+choice
      if (received!==2||input.value!==expected||input.selectionStart!==expected.length||
          input.selectionEnd!==expected.length) return -1
      return Number(finalDirty&&query('main.chat .composeFooter .small')?.textContent==='草稿已同步')
    }
    inspect()
    return {
      status,
      counts:()=>({预编辑开始:started,预编辑更新:updates,预编辑结束:ended,独立回报:received}),
      dispose:()=>{cancel.abort();observer.disconnect();fail()}
    }
  },{prefix,spelling,choice,synthetic})
}

/** 观察同窗双回报。ready 仅报告能否启动，finish 只等选词与同步。唯有显式合成演练创建 CDP 会话。 */
export async function observeInput(ui,synthetic) {
  if (typeof synthetic!=='boolean') throw Error('IME_MODE')
  const {app,page}=ui,monitor=watchMainWindow(ui)
  let native,trace,cdp,stage='opening'
  /** 失联和正常收尾都卸下监听，不触碰当前输入、窗口和发送状态。重复清理不会重启观察。 */
  async function dispose() {
    if (stage==='closed') return
    stage='closed'
    monitor.end()
    for (const handle of [trace,native]) {
      await handle?.evaluate(state=>state.dispose()).catch(()=>{})
      await handle?.dispose().catch(()=>{})
    }
    await cdp?.detach().catch(()=>{})
  }
  /** 单窗身份和系统焦点与渲染层分开查。本人输入可长期等待首击，失焦、换窗和断开均不代为恢复。 */
  async function check(name) {
    monitor.check()
    if (!await native.evaluate(state=>state.check())) throw Error('IME_FOCUS')
    // 手动首击没有时限，选词后的保存若失联仍需明确结束核对，不能无限等候或补发。
    const timeout=synthetic?15000:name==='ready'?0:120000
    const signal=await page.waitForFunction(({trace,name})=>trace.status(name),{trace,name},{polling:60,timeout})
    const valid=await signal.jsonValue()
    await signal.dispose()
    monitor.check()
    if(typeof valid==='string'&&/^[A-Z]+$/.test(valid))throw Error('IME_'+name.toUpperCase()+valid)
    if (valid!==1||!await native.evaluate(state=>state.check())) throw Error('IME_INTERRUPTED')
  }
  try {
    const draft=await prepare(ui)
    native=await nativeFocus(app)
    trace=await observeDraft(draft,synthetic)
    if (synthetic) cdp=await page.context().newCDPSession(page)
    stage='prepared'
  } catch {
    await dispose()
    throw Error('IME_SETUP')
  }
  /** 一次准备只允许启动一轮观察，未锁定预编辑前绝不返回启动信号。本人模式不合成任何拼写。 */
  async function ready() {
    if (stage!=='prepared') throw Error('IME_STATE')
    stage='waiting'
    if (synthetic) await cdp.send('Input.imeSetComposition',{text:spelling,selectionStart:spelling.length,selectionEnd:spelling.length})
    await check('ready')
    stage='active'
  }
  /** 两份独立完成已渲染后才可选词。结果明确区分 Chromium 排练与本人模式，不采集候选面板或草稿正文。 */
  async function finish() {
    if (stage!=='active') throw Error('IME_STATE')
    stage='receiving'
    await check('reports')
    if (synthetic) await cdp.send('Input.insertText',{text:choice})
    await check('saved')
    // 不将操作者本人模式单独宣称为系统候选面板证据，仍需本人确认实际候选过程。
    const counts=await trace.evaluate(state=>state.counts())
    stage='finished'
    return {...counts,Chromium合成:synthetic,本人输入模式:!synthetic,同一原窗:true,原生焦点:true,原收件对象:true,
      预编辑保持:true,光标保持:true,双卡同屏:true,已同步:true,未发送:true}
  }
  return {ready,finish,dispose}
}
