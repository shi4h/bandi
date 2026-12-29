import {randomUUID} from 'node:crypto'

export type CheckName='columns'|'empty'|'login'|'wrong'|'before'|'expiry'|'after'|'resend'
// 既有交付会话按原枚举逐项核对。登录表单的独立观察不进入旧版投影或复核协议。
type FormName=CheckName|'fields'|'blankName'|'blankPhone'
export type ReviewCheck<Name extends FormName=CheckName>={name:Name,passed:boolean,observed:string}
export type ReviewTest<Name extends FormName=CheckName>={
  attemptId:string,startedAt:string,finishedAt:string,source:'approved'|'memory',checks:ReviewCheck<Name>[]
}
export type LoginFormTest=ReviewTest<FormName>

// 仅允许固定虚构用例。其他行可能是用户编辑或未授权输入，既不解析也不随测试回执返回。
export const exportExample='姓名,房间,电话\n小禾,,示例号码\n'
export const exportHeader='姓名,房间,电话'
const oldHeader='姓名,电话,房间'

/** 为 run 实际执行的这一组观察记录时间和独立尝试号。保留本次检查类型，拒绝或异常时不给通过凭据。 */
function measure<Name extends FormName>(run:()=>ReviewCheck<Name>[]):ReviewTest<Name>{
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

type LoginFactory=()=>ReturnType<typeof login>

/** 每个测试点用 create 生成新对象，防止前一轮签发影响下一轮。预期来自既定时间点，实际观察由本次对象返回。 */
function probe(create:LoginFactory,name:Exclude<CheckName,'columns'|'empty'|'resend'>,at:number,expected:boolean):ReviewCheck{
  const model=create()
  const code=model.issue(0)
  const accepted=model.accepts(name==='wrong'?code+1:code,at)
  const observed=(name==='wrong'?'错误输入':'第 '+at+' 秒')+(accepted?'可登录':'被拒绝')
  return {name,observed,passed:accepted===expected}
}

/** 用同一组受控秒数核验 create 给出的本版规则。表单检查须实际经过字段校验，不能拼接一次独立的时钟结果。 */
function clockChecks(minutes:5|10,create:LoginFactory):ReviewCheck[]{
  const deadline=minutes===5?300:600
  const checks=[probe(create,'login',0,true),probe(create,'wrong',1,false),
    probe(create,'before',deadline-1,true),probe(create,'expiry',deadline,false),probe(create,'after',deadline+1,false)]
  // 在原期限内重发，排除旧码因自然到期被拒的假象。新码也必须实际可用。
  const model=create()
  const old=model.issue(0),fresh=model.issue(60)
  const rejected=!model.accepts(old,61),accepted=model.accepts(fresh,61)
  checks.push({name:'resend',passed:rejected&&accepted,
    observed:(rejected?'重发后旧码失效':'重发后旧码仍有效')+(accepted?'，新码可登录':'，新码被拒绝')})
  return checks
}

/** 旧交付仍用独立的登录规则和六项观察。minutes 只改变本轮期限，没有全局配置或短信服务。 */
export function runLoginChecks(minutes:5|10):ReviewTest{
  if(minutes!==5&&minutes!==10)throw Error('INVALID_REQUEST')
  return measure(()=>clockChecks(minutes,()=>login(minutes)))
}

type FormInput={header:string,minutes:5}
type Blank='姓名'|'电话'|'房间'

/** 仅由本版首行生成三个输入位置。blank 指定本轮留空项；值全部虚构，缺少姓名或电话时不能签发或登录。 */
function loginForm(input:FormInput,blank?:Blank) {
  const sample=new Map([['姓名','小禾'],['房间','甲室'],['电话','示例号码']])
  if(blank)sample.set(blank,'')
  const fields=input.header.split(',').map(name=>({name,value:sample.get(name)??''}))
  // 按实际位置构造提交数据，空房间保留对应槽位。必填字段按列名读取，绝不把房间当成电话。
  const values=new Map(fields.map(field=>[field.name,field.value]))
  const valid=!!values.get('姓名')?.trim()&&!!values.get('电话')?.trim()
  const auth=login(input.minutes)
  return {fields,issue:(second:number)=>valid?auth.issue(second):0,
    accepts:(code:number,second:number)=>valid&&auth.accepts(code,second)}
}

/** 在同一签发时点分别填写虚构完整表单及三种留空输入，返回实际校验和列映射结果，不把输入值写入回执。 */
function fieldChecks(input:FormInput):ReviewCheck<FormName>[] {
  const filled=loginForm(input)
  const columns=filled.fields.map(field=>field.name).join(',')==='姓名,房间,电话'
  const accepted=filled.accepts(filled.issue(0),0)&&filled.fields.map(field=>field.value).join(',')==='小禾,甲室,示例号码'
  // 负例明确拒绝签发且不能使用首轮编号。若正例也失败，完整表单检查会同时阻断通过。
  const name=loginForm(input,'姓名'),phone=loginForm(input,'电话')
  const blankName=name.issue(0)===0&&!name.accepts(1,0)
  const blankPhone=phone.issue(0)===0&&!phone.accepts(1,0)
  const room=loginForm(input,'房间')
  const empty=room.accepts(room.issue(0),0)&&room.fields.map(field=>field.value).join(',')==='小禾,,示例号码'
  // 仅输出固定观察，避免把模拟数据误作真实账号、短信或登录凭据。
  return [
    {name:'columns',passed:columns,observed:columns?'表单依次为姓名、房间、电话':'表单字段顺序不符'},
    {name:'fields',passed:accepted,observed:accepted?'三个字段有效，可模拟登录':'完整表单校验失败'},
    {name:'blankName',passed:blankName,observed:blankName?'空姓名被拒绝':'未拦截空姓名'},
    {name:'blankPhone',passed:blankPhone,observed:blankPhone?'空电话被拒绝':'未拦截空电话'},
    {name:'empty',passed:empty,observed:empty?'房间留空可登录，电话仍在第三列':'房间留空校验失败或列错位'}
  ]
}

/** 调用方先核准本版写入，只传首行及本轮五分钟规则。拒绝备注、旧表头和额外字段；全程只做内存检查。 */
export function runLoginFormChecks(input:FormInput):LoginFormTest {
  if(!input||typeof input!=='object'||Object.keys(input).length!==2)throw Error('INVALID_REQUEST')
  const {header,minutes}=input
  if(!Object.hasOwn(input,'header')||!Object.hasOwn(input,'minutes')||header!==exportHeader||minutes!==5)
    throw Error('INVALID_REQUEST')
  // 取一次已核实的快照，每个边界和重发场景独立构建同版表单，不能复用上一版的签发状态。
  const current={header,minutes}
  return measure(()=>[...fieldChecks(current),...clockChecks(minutes,()=>loginForm(current))])
}
