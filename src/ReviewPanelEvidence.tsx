import type {ReviewEdition,ReviewFile,ReviewRun,ReviewStatus} from '../shared/review'

export const stages:Record<ReviewStatus,string>={
  unknown:'待核实',blocked:'暂时受阻',
  testing:'待测试',ready:'待独立复核',reviewed:'已复核',submitted:'待验收',returned:'已退回',accepted:'已验收',stale:'变化待复测'
}
const kinds={reference:'对照依据',change:'本次修改',add:'本次新增'}

/** 回执按本机时区呈现，原始时间留给用户核对。缺失或异常时不把打开页面的时刻当作事实。 */
export function ReviewTime({at}:{at:string}) {
  const time=new Date(at)
  if (!Number.isFinite(time.valueOf())) return <>时间待核实</>
  return <time title={at} dateTime={at}>{time.toLocaleString('zh-CN',{hour12:false})}</time>
}

/** 文件相对路径可能相同，需同时保留仓库、检出和基线。原文只展示该版明确收录的片段。 */
function FileBasis({file}:{file:ReviewFile}) {
  return <details className="deliveryFile">
    <summary>{file.repo} / {file.path}　<span className="mute">{kinds[file.kind]} · 基线 {file.base.slice(0,10)} · 检出 {file.checkout.slice(0,8)}</span></summary>
    <pre>{file.content}</pre>
    <p className="small">原件版本　{file.version}</p>
  </details>
}

/** 复核前展示交接边界，事后仍供对照。实际看到的内容由独立回执给出，不将预览清单写成已交接。 */
function Inputs({edition}:{edition:ReviewEdition}) {
  const {inputs,excluded,files,session}=edition
  return <section className="deliverySection" aria-label="复核范围">
    <div className="deliveryPair">
      <div><b>{session?'本版复核输入':'复核输入预览'}</b>
        {inputs.map((text,index)=><p key={index}>{text}</p>)}</div>
      <div><b>明确排除</b>{excluded.map((text,index)=><p key={index}>{text}</p>)}</div>
    </div>
    {files.length>0&&<div className="deliveryFiles"><b>差异与基线</b>
      {files.map(file=><FileBasis file={file} key={JSON.stringify([file.checkout,file.path])}/>)}</div>}
  </section>
}

/** 按实收用例逐一列出观测值。缺整份测试或没有用例时不得用零失败推断通过。 */
function Checks({run}:{run?:ReviewRun}) {
  if (!run) return <p className="warm">未执行，尚无本版测试回执。</p>
  const passed=run.checks.filter(check=>check.passed).length
  return <div className="deliveryChecks">
    <p>{run.source==='memory'?'本机内存样例':'已批准的本机命令'} · {run.checks.length?passed+' / '+run.checks.length+' 项通过':'无用例结果'}</p>
    {run.checks.map((check,index)=><div className="deliveryCheck" key={index}>
      <span className={check.passed?'deliveryGood':'warm'}>{check.passed?'通过':'未通过'}</span>
      <span>{check.title}　<span className="mute">{check.observed}</span></span>
    </div>)}
    <details><summary>测试尝试 {run.attemptId.slice(0,8)} · 查看时间</summary>
      <p className="small">开始 <ReviewTime at={run.startedAt}/>　结束 <ReviewTime at={run.finishedAt}/></p>
    </details>
  </div>
}

/** 旧版结果与新版模拟并排，旧版一直只读。只比较明确记录的时长，不能把项目默认值填作本版实测。 */
function Tests({edition,prior}:{edition:ReviewEdition,prior?:ReviewEdition}) {
  if (!prior) return <section className="deliverySection"><b>测试证据{edition.minutes&&' · 模拟 '+edition.minutes+' 分钟'}</b>
    <Checks run={edition.test}/></section>
  return <section className="deliverySection deliveryPair" aria-label="模拟登录新旧对照">
    <div><b>v{prior.version} · {prior.minutes} 分钟</b><p className="warm">旧证据不适用于本版</p><Checks run={prior.test}/></div>
    <div><b>v{edition.version} · {edition.minutes} 分钟</b><p>仅本任务的模拟登录</p><Checks run={edition.test}/></div>
  </section>
}

/** 复核结论仅代表这份输入。保留本次会话、输入与回执的关联，和用户之后的验收分开。 */
function Receipt({session}:{session:NonNullable<ReviewEdition['session']>}) {
  return <section className="deliverySection">
    <div className="spread"><b>{session.engine?'Antigravity 独立复核':'模拟独立复核'} · {session.passed?'通过':'未通过'}</b>
      <small>回执 {session.receiptId.slice(0,8)} · <ReviewTime at={session.at}/></small></div>
    <p>{session.conclusion}</p>
    <details><summary>查看实际复核内容</summary>
      {session.seen.map((text,index)=><p key={index}>{text}</p>)}
      <p className="small">独立会话 {session.sessionId.slice(0,8)} · 输入版本 {session.inputStamp}</p>
    </details>
  </section>
}

/** 每一版独立列出取证和用户决定时间。重取时保留原编号，旧决定不能套用到相同版号的新依据。 */
export function Evidence({edition,prior}:{edition:ReviewEdition,prior?:ReviewEdition}) {
  const {session,submittedAt,decidedAt,reason,stage}=edition
  return <>
    {prior&&<Tests edition={edition} prior={prior}/>}
    <Inputs edition={edition}/>
    {!prior&&<Tests edition={edition}/>}
    {session&&<Receipt session={session}/>}
    <section className="deliverySection small">
      <p>取证 {edition.id.slice(0,8)} · <ReviewTime at={edition.createdAt}/> · 依据版本 {edition.stamp.slice(0,10)}</p>
      {submittedAt&&<p>提交验收　<ReviewTime at={submittedAt}/></p>}
      {decidedAt&&<p>{stage==='accepted'?'验收时间':stage==='returned'?'退回时间':'原决定时间'}　<ReviewTime at={decidedAt}/></p>}
      {reason&&<p className="excerpt">决定说明　{reason}</p>}
    </section>
  </>
}
