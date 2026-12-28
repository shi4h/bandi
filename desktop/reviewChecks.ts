import {randomUUID} from 'node:crypto'

export type CheckName='columns'|'empty'|'login'|'wrong'|'before'|'expiry'|'after'|'resend'
export type ReviewCheck={name:CheckName,passed:boolean,observed:string}
export type ReviewTest={
  attemptId:string,startedAt:string,finishedAt:string,source:'approved'|'memory',checks:ReviewCheck[]
}

// 仅允许固定虚构用例。其他行可能是用户编辑或未授权输入，既不解析也不随测试回执返回。
export const exportExample='姓名,房间,电话\n小禾,,示例号码\n'
export const exportHeader='姓名,房间,电话'
const oldHeader='姓名,电话,房间'

/** 为每次实际执行单独记录时间和尝试号。未调用、校验被拒或运行异常都不会生成“通过”凭据。 */
function measure(run:()=>ReviewCheck[]):ReviewTest{
  const attemptId=randomUUID(),startedAt=new Date().toISOString()
  const checks=run()
  const finishedAt=new Date().toISOString()
  return {attemptId,startedAt,finishedAt,source:'memory',checks}
}

/** 用约定中的样本行按列名生成本次模板的输出，核对空列和电话位置，避免把空值过滤后向左挤。 */
function emptyRoom(header:string,caseText:string):ReviewCheck{
  const [labels,expected]=caseText.split('\n')
  const values=expected.split(',')
  const record=new Map(labels.split(',').map((name,index)=>[name,values[index]]))
  // 真实导出程序不在本次模拟范围。用候选表头实际排列三个字段，再对照用户给出的预期行。
  const cells=header.split(',').map(name=>record.get(name))
  const passed=cells.length===3&&cells[1]===''&&cells[2]==='示例号码'&&cells.join(',')===expected
  return {name:'empty',passed,observed:passed?'房间列保留空值，电话仍在第三列':'空房间号对应的电话列错位'}
}

/** 按本轮明确的首行校验列顺序。提供完整固定用例时才执行第二项，仅有表头时不得补出空值检查结果。 */
export function runExportChecks(header:string,caseText?:string):ReviewTest{
  if(header!==exportHeader&&header!==oldHeader)throw Error('INVALID_REQUEST')
  if(caseText!==undefined&&caseText!==exportExample)throw Error('INVALID_REQUEST')
  return measure(()=>{
    // 旧表头作为本机反例保留真实失败结果，不能用手工提供的结论覆盖比较。
    const passed=header===exportHeader
    const checks:ReviewCheck[]=[{name:'columns',passed,observed:passed?'字段顺序正确':'字段顺序不符'}]
    if(caseText!==undefined)checks.push(emptyRoom(header,caseText))
    return checks
  })
}

/** 每个样本创建独立模拟登录对象，时间单位为虚构的经过秒数。仅比较本次签发轮次，不生成、保存或发送真实验证码。 */
function login(minutes:5|10){
  let generation=0,until=0
  /** 重发会替换原轮次和期限，即使旧码尚在原有效期内也不能沿用。 */
  function issue(second:number){
    until=second+minutes*60
    return ++generation
  }
  /** 有效范围包含签发时刻，不含到期时刻。未签发、错码或倒退到本轮签发前均拒绝。 */
  function accepts(given:number,second:number){
    return generation>0&&given===generation&&second>=until-minutes*60&&second<until
  }
  return {issue,accepts}
}

/** 每个时间样本均重新签发，防止前一项登录的结果影响下一项。预期来自既定测试点，实际取本轮模型返回。 */
function probe(minutes:5|10,name:Exclude<CheckName,'columns'|'empty'|'resend'>,at:number,expected:boolean):ReviewCheck{
  const model=login(minutes)
  const code=model.issue(0)
  const accepted=model.accepts(name==='wrong'?code+1:code,at)
  const observed=(name==='wrong'?'错误输入':'第 '+at+' 秒')+(accepted?'可登录':'被拒绝')
  return {name,observed,passed:accepted===expected}
}

/** 使用受控时钟分别演练项目默认十分钟或本任务五分钟。选择只作用于这一轮，没有全局配置或短信服务。 */
export function runLoginChecks(minutes:5|10):ReviewTest{
  if(minutes!==5&&minutes!==10)throw Error('INVALID_REQUEST')
  return measure(()=>{
    const deadline=minutes===5?300:600
    const checks=[probe(minutes,'login',0,true),probe(minutes,'wrong',1,false),
      probe(minutes,'before',deadline-1,true),probe(minutes,'expiry',deadline,false),probe(minutes,'after',deadline+1,false)]
    // 在原期限内重发，排除旧码因自然到期被拒的假象。新码也必须实际可用。
    const model=login(minutes)
    const old=model.issue(0),fresh=model.issue(60)
    const rejected=!model.accepts(old,61),accepted=model.accepts(fresh,61)
    checks.push({name:'resend',passed:rejected&&accepted,
      observed:(rejected?'重发后旧码失效':'重发后旧码仍有效')+(accepted?'，新码可登录':'，新码被拒绝')})
    return checks
  })
}
