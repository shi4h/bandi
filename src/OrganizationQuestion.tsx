import {useEffect,useMemo,useRef,useState} from 'react'
import type {OrganizationQuestionAddress as Address,OrganizationQuestionBridge as Bridge,
  OrganizationQuestionCommand as Command,OrganizationQuestionResult as Result} from '../shared/organizationQuestion'
import type {Post,Scope} from '../shared/org'
import type {LeadTerm} from '../shared/lead'
import {DecisionPanel} from './DecisionPanel'
import {AnswerPlan} from './PlanSpace'
import {permitOpen,usePermitDeadline} from './usePermitDeadline'

// 只在已由预加载注册本机任务端的工作区显示原生说明，旧版验收入口保留原提示。
function usesClient(){return typeof window!=='undefined'&&!!window.bandi?.nativeRun}

type Props={post:Post;scope:Scope;term?:LeadTerm;request:Bridge;busy:boolean}
type Session={post:Post;scope:Scope;address:Address;request:Bridge;result:Result;close:()=>void}

/** 仅在本次任职明确选择的片段旁显示对应编号，选中和引用均不写回原来的记忆。 */
function Sources({values,citations}:{values:string[];citations?:number[]}) {
  return <><h3>{citations?'答复引用':'本次资料'} · {citations?.length??values.length}</h3>
    {values.map((body,i)=>!citations||citations.includes(i+1)?
      <p className="excerpt" key={i}>片段 {i+1}　{body}</p>:null)}</>
}

type Ready=Extract<Result,{state:'ready'}>
type ReviewState=Result|{state:'expired'}

/** 只在同一有效核对单的原问题、原顺序和原引用都未变化时保留勾选。轮询返回的新对象不能仅按真值继承。 */
export function sameQuestionPermit(confirmed:Ready|undefined,current:ReviewState,now=Date.now()) {
  return !!confirmed&&current.state==='ready'&&permitOpen(current.expiresAt,now)&&
    confirmed.recipient===current.recipient&&confirmed.ticket===current.ticket&&confirmed.expiresAt===current.expiresAt&&confirmed.question===current.question&&
    confirmed.excerpts.length===current.excerpts.length&&confirmed.excerpts.every((text,i)=>text===current.excerpts[i])
}

/** 按 address 只核对本任职的确定输入，分别处理选材、验证、个人确认和本地停止。任何核对变化都要重新勾选。 */
function Review({post,scope,address,request,result,close}:Session) {
  const [current,setCurrent]=useState<ReviewState>(result)
  const [selected,choose]=useState<string[]>([])
  const [confirmed,confirm]=useState<Ready>()
  const [again,repeat]=useState(false)
  const [waiting,wait]=useState(false)
  const lock=useRef(false),active=useRef(true)
  const {state}=current
  const deadline=current.state==='ready'?current.expiresAt??0:undefined
  const checked=sameQuestionPermit(confirmed,current)
  // 第七候选切换资料后会把上次的勾选带给新票。到期立即撤下原页，保留问题和可重新编辑的选择。
  const currentPermit=usePermitDeadline(waiting?undefined:deadline,at=>{
    if(lock.current||!Object.is(at,deadline))return
    expire()
  })

  /** 仅复查原资格，释放已过期的宿主。检查不触发验证，期间迟到的页面响应无权恢复旧勾选。 */
  function expire() {
    confirm(undefined)
    setCurrent({state:'expired'})
    void request({op:'status',address}).catch(()=>undefined)
  }

  // 后台只查询原尝试。若本地服务断开，停止查询并保留待核实状态，绝不把旧决定再提交一次。
  useEffect(()=>{
    active.current=true
    return ()=>{active.current=false}
  },[])
  useEffect(()=>{
    if (!['checking','ready','busy'].includes(state)||waiting) return
    let stopped=false
    const timer=window.setTimeout(async()=>{
      try {
        const next=await request({op:'status',address})
        if(stopped||lock.current)return
        // 服务过期回包可能先于界面定时器。此时也给出确切原因，不把原内容的确认留给下一次有效申请。
        if(state==='ready'&&!permitOpen(deadline)){
          confirm(undefined)
          setCurrent({state:'expired'})
          return
        }
        confirm(previous=>sameQuestionPermit(previous,next)?previous:undefined)
        setCurrent(next)
      } catch {
        if(stopped||lock.current)return
        confirm(undefined)
        setCurrent({state:state==='busy'?'unknown':'blocked'})
      }
    },state==='ready'?1000:500)
    return ()=>{stopped=true;window.clearTimeout(timer)}
  },[address,current,deadline,request,state,waiting])

  /** 仅用户点击触发验证或确认。使用同步锁阻止双击、慢回包和失效轮询覆盖本次决定。 */
  async function submit(command:Command) {
    if (lock.current) return
    // 点击可能早于到期计时器。核对号、问题、选段和时限均须仍与本人刚核对的页面相同。
    if(command.op==='send'){
      if(!currentPermit())return expire()
      if(current.state!=='ready'||command.ticket!==current.ticket||!sameQuestionPermit(confirmed,current))return
    }
    confirm(undefined)
    lock.current=true
    wait(true)
    try {
      const next=await request(command)
      if (active.current) setCurrent(next)
    } catch {
      if (active.current) setCurrent({state:command.op==='send'?'unknown':'blocked'})
    } finally {
      lock.current=false
      if (active.current) wait(false)
    }
  }
  /** 验证中或尚待确认时主动退出即作废核对。答复期间关闭只中断本地跟踪，不宣称已停止中转。 */
  async function leave() {
    if (waiting||lock.current) return
    // 用户关闭历史时撤下本页选择。真正选入时由分工服务原子消费，不走这条取消路径。
    if (['checking','ready','busy'].includes(state)||current.state==='history'&&current.choices)
      await submit({op:'cancel',address})
    close()
  }

  const choosing=state==='idle'||state==='blocked'||state==='expired'
  return <DecisionPanel title="任职问答" busy={waiting} close={()=>void leave()}>
    <div className="choices">
      <b>{scope.name} · {post.name} · {post.override||post.engine}</b>
      <p className="small">任职 v{post.permission} · {address.termId?'负责人任期 v'+address.leadRevision:'成员对话'} · {post.skills.join('、')}</p>
      {usesClient()?<p className="explain">使用这个任职指定的本机客户端和默认模型。班底只传本题和勾选的规则，不带入其他对话、目录和文件。客户端仍可加载自身配置，本轮不授权工具操作。</p>:<p className="explain">本机已选第三方中转。仅限虚构文字，原生只读，无写入、命令和外部操作。
        不含历史、目录或文件，原生跨会话记忆关闭。未验证系统级目录与网络隔离。</p>}
      <div className="line"/>
      {current.state==='history'?<>
        <h3>本任职的问答记录</h3>
        {!current.items.length&&<p>暂无问答记录。</p>}
        {current.items.map((item,i)=><section className="reviewBox" key={i}>
          <p className="msg">{item.question}</p>
          {item.state==='unknown'?<p className="warm">待核实，未再次发送。</p>:<>
            <p className="msg" aria-label="原答复">{item.text}</p>
            <Sources values={item.excerpts} citations={item.citations}/>
            {/* 选择号与本页记录逐一对应。翻页期间旧号不可点击，超长答复不做截断或自动拆单。 */}
            {!waiting&&current.choices?.[i]&&<AnswerPlan address={address} ticket={current.choices[i]} close={close}/>}
            {current.choices&&item.text.length>8000&&<p className="small">答复超过步骤输入上限 8000 字，不能整条转入。</p>}
          </>}
        </section>)}
        {current.before&&<button className="link" disabled={waiting}
          onClick={()=>void submit({op:'history',address,before:current.before})}>查看更早记录</button>}
      </>:<><h3>已保存的问题</h3>
        <p className="msg">{current.state==='ready'?current.question:post.draft}</p></>}
      {choosing&&<fieldset disabled={waiting}><legend>仅本次引用的任职规则 · {selected.length}</legend>
        {!post.memories.length&&<p className="small">没有可选规则。</p>}
        {post.memories.map(({id,body})=><label key={id}>
          <input type="checkbox" checked={selected.includes(id)} disabled={!selected.includes(id)&&selected.length>=12}
            onChange={event=>choose(event.target.checked?[...selected,id]:selected.filter(item=>item!==id))}/> {body}
        </label>)}
      </fieldset>}
      {current.state==='ready'&&<>
        <Sources values={current.excerpts}/>
        <p className="small">{current.recipient??'身份与目标、资料范围、记忆隔离、问答权限均已核实。'} 有效至 {new Date(current.expiresAt).toLocaleTimeString()}。</p>
        <label><input type="checkbox" checked={checked} disabled={waiting||!permitOpen(deadline)}
          onChange={event=>confirm(event.target.checked&&currentPermit()?current:undefined)}/> 我已核对接收方、问题和资料，内容均为虚构</label>
      </>}
      {current.state==='completed'&&<>
        <h3>本次答复</h3><p className="msg" aria-label="本次答复">{current.text}</p>
        <Sources values={current.excerpts} citations={current.citations}/>
      </>}
      {state==='checking'&&<p role="status">正在验证当前任职，尚未发送问题。</p>}
      {state==='busy'&&<p role="status">已受理，等待回执。关闭后停止本机跟踪，原请求仍可能继续处理。</p>}
      {state==='unknown'&&<p className="warm">原请求待核实。已保留草稿，不会自动补发。</p>}
      {state==='expired'&&<p role="status" className="warm">本次核对已到期，草稿仍在。请重新选择资料并验证，再确认本次内容。</p>}
      {state==='blocked'&&<p className="warm">{usesClient()?'请在设置中检查所选客户端，再检查任职和勾选的规则。已保留草稿。':'未通过验证，请检查原任职、配置或本次资料，草稿仍在。'}</p>}
      {state==='unavailable'&&<p className="warm">当前入口不可用，仅保留本地草稿。</p>}
      {(choosing||state==='ready')&&<p className="warm">{usesClient()?'核对不发送问题。确认后客户端会按本机登录访问模型，可能计费并保留记录。':'验证向第三方发送 4 道虚构题，不自动续期。验证和问答可能计费，HTTP 明文可能泄露密钥和内容。'}</p>}
      <p className="small">答复与当时引用保存在本机，仅限原任职查看。再次提问须重新选择资料和验证，不会自动带入历史。</p>
    </div>
    <div className="row">
      <button className="btn" disabled={waiting} onClick={()=>void leave()}>{state==='busy'?'停止跟踪':'返回对话'}</button>
      {state==='completed'&&<button className="btn" disabled={waiting} onClick={()=>{
        // 再问不是沿用旧投递。清空引用和确认，再从原任职明确选择。
        choose([]);confirm(undefined);repeat(true);setCurrent({state:'idle'})
      }}>重新核对本题</button>}
      {choosing&&<button className="btn" disabled={waiting}
        onClick={()=>void submit({op:'verify',address,selected,...(again?{again:true as const}:{})})}>{usesClient()?'预览本次发送':'验证本次任职'}</button>}
      {current.state==='ready'&&<button className="btn primary" disabled={waiting||!checked}
        onClick={()=>void submit({op:'send',address,ticket:current.ticket,fictional:true})}>确认发送本题</button>}
    </div>
  </DecisionPanel>
}

/** 按任职和任期绑定当前主窗。只读探测可用性，不支持的角色隐藏入口，切换或卸载不继承核对。 */
export function OrganizationQuestion({post,scope,term,request,busy}:Props) {
  const [result,setResult]=useState<Result>()
  const [open,show]=useState(false)
  const [history,load]=useState(false)
  const address=useMemo<Address>(()=>({scopeId:scope.id,postId:post.id,revision:scope.revision,
    ...(term?{termId:term.termId,leadRevision:term.leadRevision}:{})}),
    [scope.id,scope.revision,post.id,term?.termId,term?.leadRevision])
  useEffect(()=>{
    if (open) return
    let stopped=false
    void request({op:'status',address}).then(next=>{if (!stopped) setResult(next)},()=>{if (!stopped) setResult(undefined)})
    return ()=>{stopped=true}
  },[address,open,request])
  /** 本人点击才读原任职的历史，不根据标题或旧页面补查。缺证不显示另一范围的回包。 */
  async function browse() {
    load(true)
    try {
      setResult(await request({op:'history',address}))
      show(true)
    } catch {setResult({state:'unavailable'})}
    finally {load(false)}
  }
  if (!result||result.state==='unavailable') return null
  return <div className="decisions row">
    <button className="link" disabled={busy||history} onClick={()=>void browse()}>任职问答记录</button>
    {post.draft.trim()&&(usesClient()||(post.override||post.engine)==='Codex')&&<>
      <button className="btn" disabled={busy||history} onClick={()=>show(true)}>核对任职问答</button>
      <span className="small">{usesClient()?'指定 '+(post.override||post.engine)+' · 发送前核对本机可用性':'本机已选第三方 Codex'} · 仅限虚构文字</span>
    </>}
    {open&&<Review post={post} scope={scope} address={address} result={result} request={request} close={()=>show(false)}/>}
  </div>
}
