import {button} from './home-check.mjs'
import {watchMainWindow} from './win-window.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {observePanel} from './win-accept-panel.mjs'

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
  // fill 本身取得焦点。等待回报期间不再调用 focus、fill 或恢复草稿，只有指定合成场景另行发拼写和选词。
  await draft.fill(prefix)
  return draft
}

/** 准备时仅提示本轮唯一验收窗。等待本人输入不再要求额外点击，程序在后台时也不能吞掉组合开始。 */
async function invite(app) {
  await app.evaluate(({BrowserWindow})=>{
    const [win,...others]=BrowserWindow.getAllWindows()
    if(!win||others.length)throw Error('IME_WINDOW')
    // 后台新窗可能被前一个应用遮挡。只在本人输入前请求显示，不长期置顶，不遮住输入法候选。
    if(win.isMinimized())win.restore()
    win.center()
    win.show()
    if(!win.isFocused())win.flashFrame(true)
  })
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
    let feed=document.querySelector('main.chat .feed')
    const cards=[...feed.querySelectorAll('.leadTask[data-task-id]')].map(node=>({
      node,id:node.dataset.taskId,title:node.querySelector('h3').textContent,phase:'等待中'
    }))
    const cancel=new AbortController(),watch={signal:cancel.signal}
    // Windows 输入法可能在拼音音节之间插入分隔符。只接受本题四种等价显示，进入核验后连分隔符也不得变化。
    const allowed=[spelling,"lian'xi",'lian’xi','lian xi'].map(word=>prefix+word)
    let started=0,updates=0,ended=0,received=0,failed=false,armed=false
    let stableAt=0,format=-1,left=-1,right=-1,finalDirty=false
    let width=0,height=0,endTrusted=false,commitTrusted=false
    // 首个失败原因只记录固定枚举，不能带出输入、窗口名称或私有路径。
    const fail=code=>{failed||=typeof code==='string'?code:'FOCUS'}
    const query=selector=>document.querySelector(selector)
    const editor='main.chat textarea[aria-label="草稿"]'
    /** 本人开始组合时才锁定控件。首击前同窗往返会重建输入框，旧实例上保存的监听不能观察新框。 */
    function bind(event) {
      if(started)return fail('RESTART')
      if(!event.isTrusted||event.target!==query(editor))return
      input=event.target
      feed=query('main.chat .feed')
      // Windows 部分输入法先产生第一个字母，随后才开始组合。只允许目标拼写的前缀，放行前仍核实完整预编辑。
      if(!feed||!input.value.startsWith(prefix)||!allowed.some(word=>word.startsWith(input.value)))return
      // 本人可能在首击前最大化。锁定开始组合时的真实客户区，之后任何缩放都中止，双卡须始终同时可见。
      width=innerWidth
      height=innerHeight
      const refused=problem()
      if(refused)return fail(refused)
      // 必须仍是开窗时的两张卡和同一对编号。组合一旦开始便不能改绑或重新订阅来掩盖中断。
      const active=[...feed.querySelectorAll('.leadTask[data-task-id]')]
      if(active.length!==2)return fail('CARD')
      for(const card of cards){
        const node=active.find(row=>row.dataset.taskId===card.id)
        if(!node||node.querySelector('h3')?.textContent!==card.title||
          node.querySelector(':scope > p.small')?.textContent!=='当前步骤　核对列顺序 · 等待中')return fail('CARD')
        card.node=node
      }
      started=1
      // 只追踪此次真实输入控件。任何瞬时离开、换窗、换卡或移到其他收件人均立即失效。
      input.addEventListener('blur',()=>fail('FOCUS'),watch)
      feed.addEventListener('scroll',inspect,watch)
      inspect()
    }
    /** 同时核对个人空间、原会话、资料 Bot 和原引擎。开始组合后更换项目再切回来也不能继续本轮。 */
    function problem() {
      if(innerWidth!==width||innerHeight!==height)return 'SIZE'
      if(!document.hasFocus()||document.activeElement!==input)return 'FOCUS'
      if(!input.isConnected||input.readOnly)return 'EDITOR'
      // 原窗口、原收件人和未发送状态须分别判定。只能输出固定枚举，不能携带选词或输入内容。
      if(query('main.chat h2')?.textContent!=='主会话'||query('nav.workspaceNav button.nav.active')?.textContent!=='主会话')return 'CHAT'
      if(query('main.chat .top .tag')?.textContent!=='个人空间'||query('aside.right .details .row b')?.textContent!=='资料 Bot')return 'BOT'
      if(query('main.chat .compose select[aria-label="本次引擎"]')?.value!=='')return 'ENGINE'
      if(query('main.chat button[aria-label="发送"]')?.disabled!==true||query('main.chat .history,main.chat .review,dialog[open]'))return 'SEND'
    }
    /** 只核对真实标题和步骤是否同时落在主栏视口内。系统候选可见性由外部观察器或本人另行确认。 */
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
      // 旧的点击门槛会漏掉已聚焦后直接输入的人。允许首击前看说明，但普通粘贴、已上屏文本都不得发题。
      if(!started)return
      const refused=problem()
      if(refused)return fail(refused)
      if(!feed.isConnected||feed.querySelectorAll('.leadTask[data-task-id]').length!==2)return fail('TARGET')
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
    // 捕获阶段只接主会话草稿事件。直接输入、粘贴、上屏或脚本派发不能让预编辑核验通过。
    const capture={...watch,capture:true}
    document.addEventListener('compositionstart',bind,capture)
    document.addEventListener('compositionupdate',event=>{
      if(!started)return
      if (event.target!==input||!event.isTrusted||started!==1||ended) fail('UPDATE')
      updates++
      stableAt=performance.now()
    },capture)
    // 选词可能先改变文本或光标再结束合成。仅在两张卡分别完成后允许此转换。
    document.addEventListener('compositionend',event=>{
      if(!started)return
      if(event.target!==input||started!==1)fail('END')
      // 实装实测有两张卡都完成后结束事件仍为非可信的情况。单凭结束事件关窗会丢失尚未同步的末次选词。
      // 原样保留标志，另核对浏览器产生的最终输入、唯一组合、同窗双回报、未发送与最终落库，禁止据此单独放行。
      endTrusted=event.isTrusted
      if(received!==2)fail(!armed?'UNARMED':received?'FIRST':'BEFORE')
      if(++ended!==1)fail('REPEATED')
      queueMicrotask(inspect)
    },capture)
    // 组合事件发生后的任何一次失焦均终止，包括原生监听器绑定前的短暂切换。
    window.addEventListener('blur',()=>{if(started)fail('FOCUS')},watch)
    // 普通文本先到时旧控制器会在本人切换中文前关窗。首个组合前只等本人恢复前缀，禁止代删、代填或启动。
    document.addEventListener('input',event=>{
      // 最终汉字须由可信的组合或插入事件写入。粘贴、脚本修改、替框和仅派发结束事件均不能充当选词。
      if(event.target===input&&started===1&&received===2&&input.value===prefix+choice&&event.isTrusted&&
          ['insertCompositionText','insertText','insertFromComposition'].includes(event.inputType))commitTrusted=true
      inspect()
    },capture)
    document.addEventListener('selectionchange',inspect,watch)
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
      if (stage==='began') return Number(started===1)
      if (stage==='ready') return Number(ready())
      if (stage==='reports') return Number(received===2)
      if (!ended) return 0
      // 末次选词须恰好落在原前缀后。任何额外编辑或光标移位不能用脚本补填修复。
      const expected=prefix+choice
      if (received!==2||input.value!==expected||input.selectionStart!==expected.length||
          input.selectionEnd!==expected.length) return -1
      // 先等到本次脏稿保存，再判定输入来源。即使标志不符也保留这份虚构草稿，不能用关窗打断保存。
      if(!finalDirty||query('main.chat .composeFooter .small')?.textContent!=='草稿已同步')return 0
      return commitTrusted?1:'TRUST'
    }
    inspect()
    return {
      status,
      counts:()=>({预编辑开始:started,预编辑更新:updates,预编辑结束:ended,独立回报:received,
        ...(!synthetic?{结束事件可信:endTrusted,最终输入可信:commitTrusted,宽度:width,高度:height}:{})}),
      dispose:()=>{cancel.abort();observer.disconnect();fail()}
    }
  },{prefix,spelling,choice,synthetic})
}

/** 离线排练在预编辑开始前经总览回到原会话，确保新建的输入控件也能收事件。真人分支不代操作。 */
async function returnToDraft(page,draft) {
  const original=await draft.elementHandle()
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  await button(page,'工作总览').click()
  await page.getByRole('heading',{name:'工作总览',exact:true}).waitFor()
  await button(page,'主会话').click()
  // 需要真实重建和恢复，不能重新填写前缀以通过。随后只在合成排练中设置插入点。
  await page.waitForFunction(()=>document.querySelectorAll('main.chat .leadTask[data-task-id]').length===2)
  if(await original.evaluate(el=>el.isConnected)||await draft.inputValue()!==prefix)throw Error('IME_RETURN')
  await original.dispose()
  await draft.focus()
  await draft.press('End')
}

/** 按固定场景观察同窗双回报。仅显式合成组使用 CDP，系统代输组额外观察面板，二者都不作为本人输入。 */
export async function observeInput(ui,mode) {
  const synthetic=['compose','compose-live'].includes(mode)
  const assisted=['native','native-offline'].includes(mode)
  if(!synthetic&&!assisted&&mode!=='ime')throw Error('IME_MODE')
  const {app,page}=ui,monitor=watchMainWindow(ui)
  let native,trace,cdp,panel,stage='opening'
  /** 失联和正常收尾都卸下监听，不触碰当前输入、窗口和发送状态。重复清理不会重启观察。 */
  async function dispose() {
    if (stage==='closed') return
    stage='closed'
    monitor.end()
    panel?.dispose()
    for (const handle of [trace,native]) {
      await handle?.evaluate(state=>state.dispose()).catch(()=>{})
      await handle?.dispose().catch(()=>{})
    }
    await cdp?.detach().catch(()=>{})
  }
  /** 单窗身份和系统焦点与渲染层分开查。本人输入可长期等待首击，失焦、换窗和断开均不代为恢复。 */
  async function check(name) {
    monitor.check()
    if (name!=='began'&&!await native.evaluate(state=>state.check())) throw Error('IME_FOCUS')
    // 人工首击不设超时。首击后若一直没有识别到受控拼写，须明确结束而不能误把未完成组合当作已准备。
    const timeout=synthetic?15000:name==='began'?0:120000
    const signal=await page.waitForFunction(({trace,name})=>trace.status(name),{trace,name},{polling:60,timeout})
    const valid=await signal.jsonValue()
    await signal.dispose()
    monitor.check()
    if(typeof valid==='string'&&/^[A-Z]+$/.test(valid))throw Error('IME_'+name.toUpperCase()+valid)
    if (valid!==1||name!=='began'&&!await native.evaluate(state=>state.check())) throw Error('IME_INTERRUPTED')
  }
  try {
    const draft=await prepare(ui)
    // 先装好草稿及失焦监听，再通知本人开始。准备阶段获得焦点不代表本人已经开始输入。
    trace=await observeDraft(draft,synthetic)
    if (synthetic) {
      await returnToDraft(page,draft)
      cdp=await page.context().newCDPSession(page)
    }else{
      await invite(app)
      if(assisted)panel=await observePanel(app)
    }
    stage='prepared'
  } catch(error) {
    await dispose()
    if(error.message==='IME_PANEL')throw error
    throw Error('IME_SETUP')
  }
  /** 一次准备只允许启动一轮观察，未锁定预编辑前绝不返回启动信号。本人模式不合成任何拼写。 */
  async function ready() {
    if (stage!=='prepared') throw Error('IME_STATE')
    stage='waiting'
    if (synthetic) await cdp.send('Input.imeSetComposition',{text:spelling,selectionStart:spelling.length,selectionEnd:spelling.length})
    // 原生监听从真实组合开始到最终同步持续生效，窗口身份从准备阶段即被锁定。
    await check('began')
    native=await nativeFocus(app)
    await check('ready')
    await panel?.begin()
    stage='active'
  }
  /** 两份独立完成已渲染后才可选词。系统按键组须确认面板消失并回查落稿，不采集候选或草稿正文。 */
  async function finish() {
    if (stage!=='active') throw Error('IME_STATE')
    stage='receiving'
    await check('reports')
    if (synthetic) await cdp.send('Input.insertText',{text:choice})
    await check('saved')
    const observation=panel?{Windows按键代输:true,系统候选:await panel.finish()}:{}
    const counts=await trace.evaluate(state=>state.counts())
    // 仅核对本题规定的虚构前缀与选词，不读取或保存本人实际键序、候选内容或无关消息。
    if(!synthetic)await persistedDraft(ui,prefix+choice)
    stage='finished'
    return {...counts,...observation,...(synthetic?{}:{persisted:true}),Chromium合成:synthetic,本人输入模式:mode==='ime',
      同一原窗:true,原生焦点:true,原收件对象:true,
      预编辑保持:true,光标保持:true,双卡同屏:true,已同步:true,未发送:true}
  }
  /** 原生预检可能持续数秒，若本人已经失焦或选词，须在最后一份外发许可离开本机前终止。 */
  async function assertComposing(){
    if(stage!=='active')throw Error('IME_STATE')
    await check('ready')
    await panel?.inspect()
  }
  return {ready,assertComposing,reported:panel?.report,finish,dispose}
}
