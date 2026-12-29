import {isDeepStrictEqual as same} from 'node:util'
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ruleOrderDigest,ruleOrderProof,ruleStages} from './w20-rule-order.mjs'
import {safeJson} from './win-report.mjs'
import {usage} from './w20-window.mjs'

/** 在已装主进程的本批虚构库做一次只读快照。不得向外返回任职、文本、数据库地址或识别号。 */
export function snapshot({app},{profile,database,project,rule,tasks,answers}){
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const {createHash}=process.getBuiltinModule('node:crypto')
  if(!app.isPackaged||app.getPath('userData')!==profile||
    database!==process.getBuiltinModule('node:path').join(profile,'bandi-p3-review.sqlite'))throw Error('RULE_ORDER_OWNER')
  const db=new DatabaseSync(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('RULE_ORDER_DATABASE')
    // 只认同一位负责人、同一任期下的原规则。撤权再新建同名同文规则也不能冒用首单的身份。
    const principals=db.prepare("SELECT s.id,s.leadId,s.leadRevision,r.id AS ruleId,r.body FROM org_scopes s "+
      "JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId JOIN org_rules r ON r.scope=s.id AND r.postId=p.id "+
      "WHERE s.kind='project' AND s.name=? AND p.active=1 AND p.engine='Codex' AND r.revoked IS NULL").all(project)
    if(principals.length!==1||principals[0].body!==rule)throw Error('RULE_ORDER_DEFAULT')
    const owner=principals[0],count=table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n
    // 新建项目的库必须全程独占。签收时尚未出现第二份草案，不能仅凭第二单的确认时刻倒推拟定顺序。
    const plans=count('plan_versions'),received=count('queue_read_answers')
    if(plans!==tasks.length||received!==answers.length||count('attempts')!==0||
      ['plan_drafts','queue_items','queue_budgets'].some(table=>count(table)!==plans)||
      ['queue_attempts','queue_calls'].some(table=>count(table)!==received))throw Error('RULE_ORDER_COUNTS')
    // 对照已确认草案、步骤原件、一次额度和唯一结算。新方案的草案先于任务编号产生，使用 draftId 关联。
    const rows=db.prepare("SELECT v.taskId,v.confirmedAt,v.review,d.form,i.body,i.source,i.state,i.attemptId,"+
      "a.state AS outcome,a.startedAt,a.endedAt,c.state AS bill,r.text FROM plan_versions v "+
      "JOIN plan_drafts d ON d.scope=v.scope AND d.draftId=v.draftId AND d.status='confirmed' "+
      "JOIN queue_items i ON i.scope=v.scope AND i.taskId=v.taskId "+
      "JOIN queue_budgets b ON b.taskId=i.taskId AND b.scope=i.scope AND b.revision=1 AND b.amount=1 AND b.ceiling=1 "+
      "LEFT JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId "+
      "LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=i.taskId AND c.scope=i.scope AND c.sessionId=i.lane "+
      "LEFT JOIN queue_read_answers r ON r.attemptId=a.id WHERE v.scope=? AND v.version=1 ORDER BY v.rowid").all(owner.id)
    if(rows.length!==plans)throw Error('RULE_ORDER_BINDING')
    rows.forEach((row,i)=>{
      const {question,id}=tasks[i],source=JSON.parse(row.source)
      // 核实草案、首版、排队快照、实际答复面板中的输入毫无差异，默认规则不能在幕后拼入例外题。
      const forms=[JSON.parse(row.form),JSON.parse(row.review).snapshot.form]
      const exact=forms.every(({steps})=>steps.length===1&&steps[0].input===question&&steps[0].postId===owner.leadId&&
        steps[0].override===''&&!steps[0].resourceIds.length)
      if(!exact||row.taskId!==id||source.taskId!==id||source.scope!==owner.id||source.postId!==owner.leadId||
        source.engine!=='Codex'||source.input!==question||row.body!==question||source.paths.length)throw Error('RULE_ORDER_INPUT')
      // 一次只允许下一个待授权项。已完成项必须存在本次真实答案和完整结算，未发送项不能提前领取。
      if(i>=received){
        if(row.state!=='queued'||row.attemptId!==null)throw Error('RULE_ORDER_EARLY')
      }else if(row.state!=='done'||row.outcome!=='done'||row.bill!=='ended'||row.text!==answers[i]||
        !(Date.parse(row.confirmedAt)<=Date.parse(row.startedAt)&&Date.parse(row.startedAt)<=Date.parse(row.endedAt)))
        throw Error('RULE_ORDER_RECEIPT')
    })
    // 两个时刻均由同一 SQLite 实时时钟登记。无法区分先后时不能以窗口动作代替结算事实。
    const before=plans===2&&Date.parse(rows[0].endedAt)<Date.parse(rows[1].confirmedAt)
    return {plans,received,before,owner:createHash('sha256').update(JSON.stringify(owner)).digest('hex')}
  }finally{db.close()}
}

/** 快照必须按原顺序出现。只比较固定计数和任期摘要，避免将同名重建或并排预拟算成后续执行。 */
export function checkOrder(prior,current){
  const {plans,received,before,owner,rows}=current
  const expected=[[1,0],[1,1],[2,1],[2,2],[2,2]][prior.length]
  if(!same(expected,[plans,received])||before!==(plans===2)||!Array.isArray(rows)||
    rows.length!==received*5||typeof owner!=='string'||!/^[0-9a-f]{64}$/.test(owner))throw Error('RULE_ORDER_PHASE')
  // 核验首单实传与原件逐笔一致。第二笔可追加，禁止在后续阶段更改此前的未知用量。
  const previous=prior.at(-1)
  if(previous&&(previous.owner!==owner||!same(previous.rows,rows.slice(0,previous.rows.length))))
    throw Error('RULE_ORDER_CHANGED')
}

/** 为本批独占一份旁证。调用方仅可在每次一份额度已核、且当前实收可逐字复查时推进，绝不代发或重验。 */
export function orderWatch({ui,output,check,project,rule}){
  const {profile,database,app}=ui,trace=[],meter=join(profile,'meter.jsonl')
  const root=tmpdir(),path=join(root,'rule-order-proof.json')
  if(output!==join(root,'shots')||realpathSync.native(root)!==root||lstatSync(path,{throwIfNoEntry:false})||
    lstatSync(meter,{throwIfNoEntry:false}))throw Error('RULE_ORDER_EXISTS')
  let raw=Buffer.alloc(0)
  return {
    /** 只读前后均复核本批库身份。原计量必须逐字保留，不得为重载或回查额外请求。 */
    async sample(tasks,answers){
      check()
      const facts=await app.evaluate(snapshot,{profile,database,project,rule,tasks,answers})
      check()
      const rows=answers.length?usage(profile,ruleStages.slice(0,answers.length*5)):[]
      if(!rows.length&&lstatSync(meter,{throwIfNoEntry:false}))throw Error('RULE_ORDER_METER')
      const current=rows.length?readFileSync(meter):Buffer.alloc(0)
      // 用途相符也不足以证明原件未变。新增一组之外的节点只允许原文件逐字相同。
      if(!current.subarray(0,raw.length).equals(raw)||(trace.at(-1)?.rows.length===rows.length&&!current.equals(raw)))
        throw Error('RULE_ORDER_METER')
      checkOrder(trace,{...facts,rows})
      trace.push({...facts,rows})
      raw=current
      return rows
    },
    /** 五次检查齐全后将顺序绑定原报告。仅在本次进程重载视图，不把回查计作重新启动或真人操作。 */
    finish(result){
      if(trace.length!==5||!same(trace[4].rows,result.实传))throw Error('RULE_ORDER_MISSING')
      const 操作='脚本代点',来源='真实第三方 Codex',实传累计=trace.map(item=>item.rows.length)
      // 新签发与相同候选的主档绑定，禁止按历史版本落证。
      const edition=8
      const data={候选:edition,场景:'qrule',操作,来源,计量摘要:ruleOrderDigest(result.实传),
        已确认计划:trace.map(item=>item.plans),已签收答复:trace.map(item=>item.received),实传累计,
        首单签收后再拟定:trace[1].plans===1&&trace[1].received===1,首单结算早于第二单确认:trace[2].before,
        同一任职规则分钟:result.项目规则分钟,显式逐字选用:1,本次例外分钟:result.本次分钟,后续分钟:result.后续分钟,
        确认前规则对照:2,输入答复逐字回查:trace[4].received,同窗重载:1,重载新增计量:实传累计[4]-实传累计[3],重载残留草稿:0}
      // 外层另核主窗数和归档身份。此处只允许相同窗口，重复产证时由 wx 拒绝。
      if(app.windows().length!==1)throw Error('RULE_ORDER_WINDOW')
      ruleOrderProof('qrule',data,{操作,来源,主窗新增:0,...result},edition)
      check()
      writeFileSync(path,safeJson(data),{flag:'wx'})
    }
  }
}
