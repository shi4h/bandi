import {mentionsProject,newTaskBody,turnChoice} from './agent'

type Scope={name:string,kind:string}
type Action='split'|'append'|'chat'
const addition=/(?:给|把|帮)?(?:刚才|那个|上次|之前|上一个|这项|原来|原任务|原方案).{0,16}(?:补|改|换|追加|再|加|调整|继续)|^(?:追补|改派|追加(?:要求|需求|任务)|补充(?:要求|需求)|重新分工)/
const work=/(?:修复|修改|实现|新增|接入|补齐|完善|重构|开发|整理|检查|编写|交付|分工|给.{1,15}补|做一份|列一份|安排|汇总|生成|更新|制作|改为|写一份|补测试|跑测试)/
const question=/[?？][\s。]*$|(?:吗|呢|么|如何|怎么样|有什么区别|是什么|有什么不同)[。]?$|^(?:请问|解释一下|什么是|怎么|为什么|如何|是否|能否|你知道)/u

/** 只提取明确点名的范围，重名全部保留，长名称优先；不使用最近项目、私人聊天或磁盘路径推断归属。 */
export function namedScopes<T extends Scope>(text:string,scopes:T[]):T[]{
  const names=[...new Set(scopes.map(row=>row.name).filter(Boolean))].sort((a,b)=>b.length-a.length)
  // 短项目名与代码参数同名时，源码里的 a 或 n 曾被误判成另一项目。只在明显的代码段内屏蔽单字母。
  const code=/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|(?:export\s+)?(?:const|let|var|function)\s+[^;；。\n]+/g
  let rest=names.some(name=>/^[a-z]$/i.test(name))?text.replace(code,s=>s.replace(/\b[a-z]\b/ig,'_')):text
  const found=new Set<string>()
  for(const name of names){
    if(!mentionsProject(rest,name))continue
    found.add(name)
    // 同名不去重为唯一范围；先遮蔽长名称，避免将一个项目错误拆成交叠的两个项目。
    const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
    rest=rest.replace(new RegExp(escaped,'ig'),' ')
  }
  return scopes.filter(s=>found.has(s.name))
}

/** 只在本机决定下一张核对页。聊天和疑问不自动生成任务，指代不清的补充必须先点选原任务。 */
export function workIntent(body:string,scopes:Scope[]):Action {
  const text=body.trim()
  if(!text)return 'chat'
  const names=namedScopes(text,scopes)
  if(newTaskBody(text,names[0]?.name)!==undefined)return 'split'
  // 比较两个项目仍可能是普通问答。混合任务末尾有问号时，不能把前面已交办的内容整段发给总管。
  if(question.test(text)){
    const mixed=/[；;。\r\n，,]/.test(text)&&taskParts(text,scopes).slice(0,-1)
      .some(part=>!question.test(part)&&(work.test(part)||addition.test(part)||/^个人(?:清单|任务)/.test(part)))
    return mixed?'split':'chat'
  }
  if(addition.test(text))return 'append'
  if(new Set(names.map(row=>row.name)).size>1)return 'split'
  const choice=turnChoice(text,names[0]?.name)
  if(choice&&('error' in choice||choice.review||choice.test||['development','review','test','docs'].includes(choice.role)))return 'split'
  // 明确的项目交办、个人清单及待办动词只打开草案。没有明确意图的普通问题仍可交给总管回答。
  if(names.length||/^(?:个人清单|个人任务|个人空间|交代任务|给我安排|拆成|帮我(?:安排|做一份|整理|写一份|实现|修复))/.test(text))return 'split'
  if(work.test(text)&&(/^(?:帮我|请|麻烦|为我|给我|把|将)/.test(text)||/任务|交付|分工|修复|实现/.test(text)))return 'split'
  return 'chat'
}

/** 项目名或动词误命中时可明确改为普通提问。补充、跨项目、点名分工或显式新任务不能通过这一选择绕过核对。 */
export function canAskInstead(body:string,scopes:Scope[]){
  const text=body.trim(),matches=namedScopes(text,scopes)
  if(!text||matches.length>1||addition.test(text)||newTaskBody(text,matches[0]?.name)!==undefined)return false
  return !turnChoice(text,matches[0]?.name)&&!turnChoice(text)&&taskParts(text,scopes).length===1
}

/** 按有意义的边界分句。引号、代码块、括号、数字断言与同项目多角色说明必须保留，不按每个逗号拆任务。 */
export function taskParts(body:string,scopes:Scope[]){
  const parts:string[]=[]
  const pairs:Record<string,string>={'“':'”','「':'」','"':'"','`':'`','(' :')','（':'）','[':']','{':'}'}
  const stack:string[]=[]
  let start=0
  for(let i=0;i<body.length;i++){
    const char=body[i]
    if(stack.length&&stack.at(-1)===char){stack.pop();continue}
    if(stack.length&&['”','」','"','`'].includes(stack.at(-1)!))continue
    if(pairs[char]){stack.push(pairs[char]);continue}
    if(stack.length||!/[，,、；;。\r\n]/.test(char))continue
    const part=body.slice(start,i).trim()
    const tail=body.slice(i+1).trimStart()
    const next=tail.split(/[，,、；;。\r\n]/,1)[0].trim()
    // 后半句点名新范围才切开限制条件；“项目甲，Codex 开发，Antigravity 复核”属于同一份分工。
    const named=namedScopes(next,scopes)
    const same=named.length&&namedScopes(part,scopes).some(row=>named.some(s=>s.name===row.name))
    const separate=named.length&&!same||/^(?:个人(?:清单|空间|任务)|新任务|请问|普通问答|另外|再给)/.test(next)||
      question.test(next)||addition.test(next)||/^(?:[0-9]+[、.)）]|[-*]\s+)/.test(tail)
    const hard=/[；;。\r\n]/.test(char)
    const related=/^(?:然后|再由|接着|并且|由|让|请|@|＠)*\s*(?:Codex|Antigravity|验收|测试|复核|要求|验证|注意|限制|条件|完成后|不得|禁止|不要)/i.test(next)
    // 保留源码语句中的分号。跨范围仍未分清时由目标检查整体拒绝，不能把两段正文混投。
    if(!separate&&(!hard||related||char===';'&&/=>|export |function |const |return /.test(part)))continue
    if(part)parts.push(part)
    start=i+1
  }
  const last=body.slice(start).trim()
  if(last)parts.push(last)
  return parts
}
