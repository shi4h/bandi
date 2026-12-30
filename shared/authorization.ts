import {z} from 'zod'

// 解析语义变更时递增，区别于每个任务的授权账本序号。
export const authorizationRuleVersion=4
export const authorizations=['commit','push','release','delete'] as const
export const authorization=z.strictObject({commit:z.boolean(),push:z.boolean(),release:z.boolean(),delete:z.boolean(),quote:z.string().max(300)})
export type Authorization=z.infer<typeof authorization>
export type Action=typeof authorizations[number]
const verbs={commit:/提交|\bcommit\b|存档/i,push:/推送|\bpush\b/i,release:/发布|\brelease\b|发版|打标签/i,delete:/删除|移除|\b(?:delete|rm)\b/i}
const labels={commit:'提交(commit)',push:'推送(push)',release:'发布(release)',delete:'删除(delete)'}
const denial=/(?:禁止|勿|不要|不许|不允许|不准|无需|不需要|不得|不能|别|不用)/
const excluded=new RegExp(denial.source+'|'+
  /暂不|先不|不做|不再|取消|撤销|撤回|停止|暂缓|除了|去掉|不(?:提交|推送|发布|删除|移除|发版|存档|打标签)|\b(?:do not|don't|never|without|not|cancel)\b/.source,'i')
const denyDelivery=new RegExp('(?:'+denial.source+'|取消|撤销|撤回|停止|暂缓|不再|先不)'+
  '(?:再|继续)?(?:执行)?(?:全部|所有|本次|任何)?(?:自动)?交付')
// 只接受完整操作短语。诸如“提交表单”“发布说明”“推送通知”的宾语没有交付含义。
const commands={
  commit:/^(?:提交(?:(?:本次|当前)?(?:代码|修改|改动|变更))?|存档|(?:git\s+)?commit)$/i,
  push:/^(?:推送(?:代码|修改|改动|变更|到远端|到远程仓库)?|(?:git\s+)?push)$/i,
  release:/^(?:发布(?:新版本|版本|正式版)?|发版|打标签|release)$/i,
  delete:/^(?:删除|移除|delete\s+|rm\s+)\s*(?:(?:这个|该|指定的|旧的?|临时|过期的?)(?:文件|目录|文件夹|分支)|[\w./-]+\.[\w-]+)$/i
}

export type Quotes=Partial<Record<Action,string>>
export const authorizationEvent=z.strictObject({kind:z.enum(['grant','revoke','limit','cancel','none']),
  actions:z.array(z.enum(authorizations)).max(4),quote:z.string().max(300),at:z.int().nonnegative()})
export type AuthorizationEvent=z.infer<typeof authorizationEvent>

export type DeliveryRequest={commit:boolean;push:boolean;branch?:string;subject?:string}

/** 只识别 text（string，整条用户原话）中的纯提交、推送请求，返回 DeliveryRequest 或 undefined。
 * 分支只接受单一本地短名；命令选项、引用表达式、远程前缀和多目标均不能作为分支传给执行器。 */
export function parseDeliveryRequest(text:string):DeliveryRequest|undefined {
  const request=text.trim()
  if(!request||request.length>300)return
  const direct=request.replace(/^(?:请(?:帮我|帮忙)?|麻烦(?:帮我)?|帮我)[ \t]*/,'')
    .replace(/^(?:直接)?(?:(?:使用|用|让)?[ \t]*[@＠]主力开发[ \t]*[，,:：]?[ \t]*)?/,'')
    .replace(/(?:刚才|刚刚|刚)(?:修改|改动|改|写|修复|完成)?的代码/g,'代码')
    .replace(/^(提交|推送)(?:本次|当前|刚才的|刚刚的)?(?:修改|变更|改动)(?=$|并|推送|到|至|[。！!])/,'$1代码')
    .replace(/(提交|推送)一下(?=代码|到|至|[。！!]|$)/g,'$1')
  // “将餐后评价代码提交”中的对象只作范围，绝不从条件、转述或附加动作中剥离授权。
  const subject=/^(?:把|将)([\p{Script=Han}A-Za-z0-9_-]{2,32}?)的?代码[ \t]*(?=提交|推送)/u.exec(direct)
  if(subject&&(excluded.test(subject[1])||/不|等|如果|若|再|确认|同意|允许|批准|[之以]后|后$|前$|绿灯|全绿|点头|答复|通过|失败|完成|之前|成功|才|时|先|禁止|别|勿|是否|能否|说|要求|条件|提交|推送|发布|删除|所有|全部|其他|其它/.test(subject[1])))return
  const phrase=subject?'代码'+direct.slice(subject[0].length):direct
  const match=/^(?:(?:把|将)?代码[ \t]*)?(提交(?:代码)?(?:[ \t]*(?:并[ \t]*)?推送)?|推送)(?:代码)?(?:[ \t]*(?:到|至)[ \t]*([A-Za-z0-9_./-]{1,128})[ \t]*(?:分支)?)?[ \t]*[。！!]?$/.exec(phrase)
  if(!match||phrase.indexOf('代码')!==phrase.lastIndexOf('代码'))return
  const [,actions,branch]=match
  const result={commit:actions.startsWith('提交'),push:actions.endsWith('推送'),...(subject?{subject:subject[1]}:{})}
  if(!branch)return result
  // 沿用仓库 branchHead 的分段限制，并排除可能被解析成对象、伪引用或跟踪分支的写法。
  if(/^(?:refs|heads|tags|remotes|origin|upstream)(?:\/|$)|^(?:(?:[A-Z_]+_)?HEAD|AUTO_MERGE|[a-f0-9]{40}|[a-f0-9]{64})$/i.test(branch))return
  if(branch.split('/').some(part=>!part||/^[.-]|\.$|\.\.|\.lock$/i.test(part)))return
  return {...result,branch}
}

/** 将 text（用户整条原话）按引文外的标点分句。引文原样作为数据，未闭合引文一直保留到末尾。 */
function* sentences(text:string) {
  const quotes:Record<string,string>={'```':'```','`':'`','“':'”','「':'」','『':'』','《':'》','〈':'〉','"':'"',"'":"'",'‘':'’'}
  const endings:string[]=[]
  let start=0,parts:string[]=[],part=0
  for(let i=0;i<text.length;i++) {
    const mark=text.startsWith('```',i)?'```':text[i]
    const end=endings.at(-1)
    // 中文成对引号允许嵌套。代码和西文引文中的标点与其他引号都是字面内容。
    if(end===mark) {
      endings.pop()
      i+=mark.length-1
      continue
    }
    if(end&&quotes[end]===end) {
      if(mark==='\\')i++
      continue
    }
    if(quotes[mark]&&!(mark==="'"&&/[a-z]/i.test(text[i-1]??''))) {
      endings.push(quotes[mark])
      i+=mark.length-1
      continue
    }
    if(end)continue
    if(!/[。；;！!？?\n，,但]/.test(mark))continue
    parts.push(text.slice(part,i))
    part=i+1
    if(/[，,但]/.test(mark))continue
    yield {raw:text.slice(start,part).trim(),parts}
    parts=[]
    start=part
  }
  parts.push(text.slice(part))
  yield {raw:text.slice(start).trim(),parts}
}

// 单字动作仅在明确撤销语境中识别，不能将“推倒重来”“发消息”等当作交付动作。
const shorthand={推:'push',删:'delete',发:'release'} as const
// 完整动作和简写共用否定词。单字只接受明确修饰词和远程目标，不能用于正向授权。
const shortDenial=new RegExp('(?:'+denial.source+'|不)'+/\s*(?:(?:再|继续|自动|直接)\s*)*(推(?:到远端|到远程(?:仓库)?)?|删|发)了?[吧哈啊啦]?(?:谢谢)?$/.source)
const regretEnding=/(?:就|还是)?先?算了吧?$/
const cancellation=/^(?:请)?(?:先|暂时)?(?:不要|不用|不需要|取消|算了|停止|停|拒绝|否|不|别|不做|别继续|不要继续)(?:了)?(?:吧)?(?:谢谢)?$/

/** 从 clause（用户分句）提取口语撤销的单个动作。正向命令和业务词返回 undefined。 */
function shortWithdrawal(clause:string):Action|undefined {
  if(clause==='推什么推')return 'push'
  if(clause==='删了吧算了')return 'delete'
  const match=shortDenial.exec(clause)
  if(match)return shorthand[match[1][0] as keyof typeof shorthand]
}

// 同句前缀与独立分句共用完整步骤白名单。不能用任意正文填充动词和连接词之间的空隙。
const courtesy=/^(?:请帮忙|请|帮我|麻烦|记得|先|再|直接|执行|please )\s*/i
const businessStep=/^(?:(?:修复|实现|调整|修改|更新|开发)(?:入口|样式|界面|页面|文档|代码|功能|问题|错误|缺陷|合并提交|README)?(?:完成)?|运行测试|测试|验证)(?:并且?|然后|后再?|$)\s*/i

/** 匹配完整命令 line（单个用户分句），返回动作列表。allowStep（boolean）指示是否允许带业务步骤的命令。 */
function command(line:string,allowStep=true):Action[] {
  const request=line.replace(courtesy,'')
  const step=allowStep?businessStep.exec(request):null
  const phrase=step?request.slice(step[0].length):request.replace(/^(?:并且?|然后|改完|完成之后|完成后)\s*/,'')
  const result:Action[]=[]
  const actions=phrase==='提交推送'?'提交并推送':phrase
  for(const part of actions.split(/并且|并|然后|后再|后|再|以及|、|和|与|跟|\s+and\s+/i)) {
    const instruction=part.trim().replace(/(?:一下)?吧?(?:谢谢)?$/,'').trimEnd()
    const action=authorizations.find(key=>commands[key].test(instruction))
    if(!action)return []
    result.push(action)
  }
  return result
}

/** 从 quotes（按动作保存的用户原句）和 allowed（可选允许范围）生成回合授权，始终引用仍有效的首句。 */
export function authorizationFrom(quotes:Quotes,allowed:readonly Action[]=authorizations):Authorization {
  const result:Authorization={commit:false,push:false,release:false,delete:false,quote:''}
  for(const action of Object.keys(quotes) as Action[])if(allowed.includes(action)) {
    result[action]=true
    result.quote||=quotes[action]??''
  }
  return result
}

type GrantScope='direct'|'question'|'restricted'

/** 按 raw（当前原句 string）推进 scope（本条消息的授权范围），返回后续新增授权的限制。撤销始终另行生效。 */
function nextGrantScope(scope:GrantScope,raw:string):GrantScope {
  // 条件、示例、说明及交付疑问引出的列表覆盖本条消息余下内容，换行、礼貌词或插入问句均不能解除。
  if(scope==='restricted')return scope
  if(/如果|假如|假设|若|除非|要是|否则|例如|举例|例子|示例|比如|\bif\b/i.test(raw))return 'restricted'
  // 先判断测试结果、人工确认等前置条件，避免业务步骤匹配消耗条件，只留下“并推送”。
  if(/(?:等|待)(?:我|用户|人工)?(?:同意|批准|确认|允许)/.test(raw))return 'restricted'
  if(/(?:测试|验证|审核|检查|验收|构建|编译|复核)(?:全部|均|都|未|不|已|完全)?(?:通过|成功|失败)|(?:通过|同意|批准|确认|允许|成功|失败)(?:之后|后|再|才|就|时)/.test(raw))return 'restricted'
  if(/(?:以下|如下|下面|下列)的?(?:命令|操作|指令|步骤|内容)|(?:分析|解释|翻译|说明).{0,20}[：:]$/.test(raw))return 'restricted'
  if(/[?？]|吗|是否|能否|能不能|可不可以|要不要|该不该|如何|为什么|怎么/.test(raw)) {
    return /^(?:可以|行|好)吗[?？]?$/.test(raw)?'question':'restricted'
  }
  // 普通问句后仅接受另起的明确请求，例如“可以吗？请提交。”。
  return scope==='question'&&!raw.startsWith('请')?'question':'direct'
}

/** 解析 text（用户原话），返回唯一事件、本轮基础授权和逐项引句。reply 为答复或追加限制，只能收紧。at 为毫秒时间。 */
export function applyAuthorization(text:string,reply=false,at=Date.now()) {
  const quotes:Quotes={}
  const input=typeof text==='string'?text:''
  // 新规则只看整条原话，不从业务步骤、条件或引文里截取带分支的动作。答复只能撤销。
  const delivery=parseDeliveryRequest(input)
  if(delivery&&!reply) {
    if(delivery.commit)quotes.commit=input.trim()
    if(delivery.push)quotes.push=input.trim()
  }
  const blocked=new Set<Action>()
  let forbidden=false,correction=false,limited=false,cancel=false
  let scope:GrantScope='direct'
  for(const {raw,parts} of sentences(delivery?'':input)) {
    if(!raw)continue
    scope=nextGrantScope(scope,raw)
    let denied=forbidden
    for(const part of parts) {
      let clause=part.trim().replace(/^(?:不要忘记|别忘了?|记得务必)/,'记得')
      if(!clause)continue
      const change=/^请?(?:更正|改为|意思是)[：:\s]*/.exec(clause)
      if(change) {
        correction=true
        clause=clause.slice(change[0].length)
        if(!clause)continue
      }
      if(cancellation.test(clause)) {
        cancel=true
        break
      }
      const withdrawal=shortWithdrawal(clause)
      if(withdrawal)denied=true
      const exclusion=excluded.exec(clause)
      if(exclusion) {
        denied=true
        if(/[：:]|(?:以下|如下|下列)(?:操作|动作|事项)?$/.test(clause.slice(exclusion.index)))forbidden=true
      }
      // “推送就算了”只撤销点明的动作，按完整短语识别，避免误伤“推送通知就算了”。
      const regret=regretEnding.exec(clause)
      let actions=regret?command(clause.slice(0,regret.index)):[]
      const only=/^(?:请)?(?:只|仅)(?:允许|需要|要)?(.+)$/.exec(clause)
      if(actions.length) {
        denied=true
      } else if(denied) {
        const all=denyDelivery.test(clause)||/(?:全部|所有)(?:操作|授权)|(?:全部|一律|统统|都)(?:取消|撤销|不要|不做)/.test(clause)
        actions=authorizations.filter(key=>all||key===withdrawal||verbs[key].test(clause))
      } else if(scope==='direct'||only&&!correction) {
        // 限制语境中的“只提交”仍可撤回其他动作，写入新授权时须再次核对语境。
        actions=command(only?.[1]??clause)
      }
      // 更正后的第一个有效分句必须明确新范围。无法判定时，旧授权失效，后文也不能自动恢复。
      if(!actions.length) {
        if(correction){cancel=true;break}
        // 只有完整业务步骤、独立引用或普通问句允许接续。未知前文可能在等待批准或引出转述，
        // 即使后续换行或以“请”开头也不能单独截取授权。撤销分支仍处理整条消息。
        const step=clause.replace(courtesy,'')
        if(scope==='direct'&&businessStep.exec(step)?.[0]!==step&&!/^引用[「『“《].+[」』”》]$/s.test(clause))scope='restricted'
        continue
      }
      if(denied) {
        for(const key of actions)blocked.add(key)
        correction=false
        continue
      }
      if(only||correction) {
        limited=true
        for(const key of authorizations)if(!actions.includes(key))blocked.add(key)
      }
      if(!reply&&scope==='direct')for(const key of actions)quotes[key]??=raw.slice(0,300)
      correction=false
    }
    if(cancel)break
  }
  // 只有更正词而无正文时也需用户核实。
  cancel||=correction
  for(const key of authorizations)if(cancel||blocked.has(key))delete quotes[key]
  const base=authorizationFrom(quotes)
  const grants=authorizations.filter(key=>base[key])
  const kind=cancel?'cancel':limited||blocked.size&&grants.length?'limit':blocked.size?'revoke':grants.length?'grant':'none'
  const actions=kind==='limit'?authorizations.filter(key=>!blocked.has(key)):kind==='revoke'?[...blocked]:grants
  const event:AuthorizationEvent={kind,actions,quote:base.quote||text?.slice?.(0,300)||'',at}
  return {event,quotes,authorization:base,deliveryUnclear:cancel}
}

/** 在已确认是收紧事件后，判断 text（用户原话 string）是否只有交付指令，返回 boolean。
 * 只决定是否需要另起业务回合，不参与授权计算。含其他要求的分句仍须按原文追加。 */
export function restrictionOnly(text:string):boolean {
  for(const {parts} of sentences(text))for(const part of parts) {
    const clause=part.trim().replace(/^请?(?:更正|改为|意思是)[：:\s]*/,'')
    if(!clause||cancellation.test(clause)||clause==='推什么推'||clause==='删了吧算了')continue
    // 与短撤销共用语气词范围。只允许完整的礼貌语和整体撤销，不能吞掉同句中的业务要求。
    if(/^(?:谢谢|明白吗|可以吗|(?:全部|一律|统统|都)(?:取消|撤销|不要|不做))$/.test(clause))continue
    const action=clause.replace(denial,'禁止').replace(/^(?:请|先|暂时|交付时|麻烦|帮我|\s)*(?:只|仅|禁止|暂不|不|撤销|取消|停止|暂缓|去掉|撤回|do not\b|don't\b|never\b|without\b|not\b|cancel\b)(?:再|继续|执行|自动|直接|允许|\s)*/i,'')
      .replace(regretEnding,'').replace(/了?[吧哈啊啦]?(?:谢谢)?$/,'').trim()
    // 引文只能说明撤销的对象，整段为操作名时才视为纯限制。带“修复…并提交”等业务步骤仍需写入需求。
    const unquoted=action.replace(/^[“「`"]([^”」`"]+)[”」`"]$/,'$1')
    // “或”仅在这里分隔禁止项，不改变正向授权的命令语法。
    for(const item of unquoted.split(/或者?|\s+or\s+/i)) {
      if(!command(item,false).length&&!parseDeliveryRequest(item)&&!/^(?:推送?(?:到远端|到远程(?:仓库)?)?|发|删|删除|移除|(?:全部|所有|本次|任何)?(?:自动)?交付(?:操作)?)$/.test(item))return false
    }
  }
  return true
}

/** 旧调用方的纯查询接口。text 为用户消息，ceiling 为可选查询上限，返回 Authorization。 */
export function parseAuthorization(text:string,ceiling?:Authorization) {
  const {quotes}=applyAuthorization(text)
  return authorizationFrom(quotes,authorizations.filter(key=>!ceiling||ceiling[key]))
}

/** 按固定顺序渲染 auth（Authorization），返回中文操作清单 string，无授权返回空串。 */
export function renderAuthorization(auth:Authorization):string {
  return authorizations.filter(key=>auth[key]).map(key=>labels[key]).join('、')
}

/** 将 auth（来自用户原话的授权）投影为一份派发卡确认范围，返回动作、展示文案及解析版本。 */
export function deliveryConfirmation(auth:Authorization) {
  const deliveryActions=authorizations.filter(key=>auth[key])
  return {deliveryActions,delivery:renderAuthorization(auth)||'不会自动交付',authorizationRuleVersion}
}

/** 判断 current（当前动作列表）是否超过 card（持久化派发卡）的可见及结构化上限。旧文案仅能限制权限。 */
export function exceedsConfirmation(current:Action[],card:{delivery?:string;deliveryActions?:Action[]}) {
  const shown=card.delivery?.split('、')??[]
  return current.some(key=>!shown.includes(labels[key])||card.deliveryActions!==undefined&&!card.deliveryActions.includes(key))
}
