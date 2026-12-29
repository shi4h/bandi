import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {reviewCommand} from '../shared/review'
import {fingerprint} from './queueRecords'
import {exportExample,exportHeader} from './reviewChecks'
import {editions,type Evidence,type ReviewBinding,type ReviewDecision} from './reviewRecords'

type Columns=NonNullable<Evidence['columns']>
type Event=Record<string,unknown>

/** 仅保留重建本人命令所需的两项标识。封存的旧核对号只用于查证，不恢复任何操作权限。 */
export function decisionProof({requestId,stamp}:ReviewDecision) {
  return {requestId,stamp}
}

/** 从刚取证的二版差异和服务约定逐列比较。首版回执不参与判断，空值用例在此仅核实归属，不执行测试。 */
export function compareColumns(source:ReviewBinding,row:Evidence,prepared:Columns['prepared']):Columns {
  const snapshot=row.snapshot
  if(source.origin!=='project'||source.kind!=='export'||row.version!==2||snapshot?.version!==2||
    row.stamp!==fingerprint([source.target,source.source,row.id,2,snapshot.stamp]))throw Error('OUTCOME_UNKNOWN')
  // 两份输入都来自授权快照。仅使用差异新增的首行，不能解析用户备注或把旧首行当成本版观察。
  const [client,server]=snapshot.repos
  const [template,example]=client.files,[contract]=server.files
  if(client.name!=='前端'||server.name!=='服务'||client.id===server.id||template.kind!=='change'||
    contract.kind!=='reference'||example.kind!=='add'||example.content!==exportExample)throw Error('OUTCOME_UNKNOWN')
  // 两仓即使犯了相同的顺序错误，也不能以相互一致为由通过。只接受本批虚构样本的字段范围。
  const additions=template.content.split('\n').filter(line=>line.startsWith('+'))
  const front=additions[0]?.slice(1),agreement=contract.content
  if(additions.length!==1||agreement!==exportHeader||!isDeepStrictEqual(front.split(','),agreement.split(',')))
    throw Error('OUTCOME_UNKNOWN')
  return {front,agreement,frontVersion:template.version,serviceVersion:contract.version,stamp:row.stamp,prepared}
}

/** 只确认第一个意见。先核对的结果是本版个人决定，不能当作测试、复核或提交；再次请求仍按原号去重。 */
export function confirmColumns(row:Evidence,cmd:ReviewDecision):Evidence {
  if(!row.columns||row.stage!=='testing'||row.resolved['01']||cmd.op!=='resolve'||cmd.item!=='01')
    throw Error('REVISION_CONFLICT')
  return {...row,columns:{...row.columns,confirmed:decisionProof(cmd)},resolved:{'01':new Date().toISOString()}}
}

/** 逐条验证原请求及其前后内容。只查最终已核对标识会漏掉换号、改项、重排或挪用其他版本决定的情况。 */
function verifyEvent(event:Event|undefined,command:ReviewDecision,prior:Evidence,result:Evidence) {
  const parsed=reviewCommand.safeParse(command)
  if(!event||!parsed.success||event.op!==command.op||event.item!==(command.op==='resolve'?command.item:null)||
    event.requestId!==command.requestId||event.digest!==fingerprint(parsed.data)||
    event.prior!==fingerprint(prior)||event.result!==fingerprint(result))throw Error('OUTCOME_UNKNOWN')
}

/** 由两仓取证和本人决定还原补测前的准确状态。准备、确认各自绑定所见版本，不允许用第二条或复核后的决定补齐。 */
function beforeTest(source:ReviewBinding,row:Evidence,first:Evidence,events:Event[]) {
  const {id,version,stamp,createdAt,snapshot}=row,{prepared,confirmed}=row.columns!
  const columns=compareColumns(source,row,prepared),target=source.target
  const initial:Evidence={id,version,stage:'testing',stamp,createdAt,snapshot,resolved:{},columns}
  verifyEvent(events[0],{...prepared,target,op:'prepare',provideExample:true,compareColumns:true},first,initial)
  // 本版尚未核对时不假定意图。已确认则须能准确复原原时间和第二份独立请求。
  if(!confirmed)return initial
  const at=row.resolved['01']
  if(!at||!Number.isFinite(Date.parse(at)))throw Error('OUTCOME_UNKNOWN')
  const checked:Evidence={...initial,columns:{...columns,confirmed},resolved:{'01':at}}
  verifyEvent(events[1],{...confirmed,target,op:'resolve',item:'01'},initial,checked)
  return checked
}

/** 恢复真正交接前的版本。旧链在复核后才核对，分段链在交接时仅有 01，不能前移 02 或提交决定。 */
export function readyEdition(row:Evidence):Evidence {
  const {session,attemptId,submittedAt,decidedAt,reason,...base}=row
  return {...base,stage:'ready',resolved:row.columns?{'01':row.resolved['01']}:{}}
}

/** 核对二版专用前置事件。测试前仅认准备和可选首项，之后要求同版明确补测且实际完成，交接以后的决定由原复核链独立校验。 */
export function verifyColumns(db:DatabaseSync,source:ReviewBinding,row:Evidence) {
  if(source.origin!=='project'||row.version!==2)return
  const events=db.prepare('SELECT * FROM review_events WHERE edition=? ORDER BY rowid').all(row.id)
  if(!row.columns) {
    // 旧模式仍须复核后才可核对。丢失列依据不能使已经核对过的二版回落为旧流程并再次测试。
    if(row.stage==='testing'&&(Object.keys(row.resolved).length||events.length!==1||events[0].op!=='prepare'||
      events[0].result!==fingerprint(row))||events[1]?.op==='resolve')throw Error('OUTCOME_UNKNOWN')
    return
  }
  // 另由原服务核实首版决定与审批。此处只取退回版作为二版准备的前一状态，不采信其测试结果。
  const first=editions(db,source)[0]
  if(first?.stage!=='returned'||first.version!==1)throw Error('OUTCOME_UNKNOWN')
  const checked=beforeTest(source,row,first,events)
  if(row.stage==='testing') {
    if(events.length!==(row.columns.confirmed?2:1)||!isDeepStrictEqual(row,checked))throw Error('OUTCOME_UNKNOWN')
    return
  }
  // 只有经过原测试入口的开发回合能填入第三条事件。直接附上首版命令或拿一条观察冒充两项都拒绝。
  const {tested,confirmed}=row.columns,test=row.test
  if(!tested||!confirmed||row.approval||!row.testAttempt||test?.source!=='memory'||test.checks.length!==2||
    test.checks[0].name!=='columns'||test.checks[1].name!=='empty'||test.checks.some(item=>!item.passed))
    throw Error('OUTCOME_UNKNOWN')
  const ready=readyEdition(row)
  // 待交接不能预存稍后的核对、收件或提交记录，确保真正的交接只接续此次补测。
  if(row.stage==='ready'&&(events.length!==3||!isDeepStrictEqual(row,ready)))throw Error('OUTCOME_UNKNOWN')
  verifyEvent(events[2],{...tested,target:source.target,op:'test'},checked,ready)
}
