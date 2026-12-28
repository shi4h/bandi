import type {PlanForm} from '../shared/planRules'

type Input={value:string,local:boolean[]}

/** 以稳定步骤编号查找文字。删除、重排步骤都不能把其他步骤的内容当作当前用户的输入。 */
function fields(form:PlanForm){
  const texts=new Map<string,string>()
  for(const name of ['goal','acceptance','basis','feedback'] as const)texts.set(name,form[name])
  // 任职、目录、历史和选择项一律不进可复制的范围，避免撤权后继续呈现旧资料。
  for(const step of form.steps){
    texts.set(step.key+':title',step.title)
    texts.set(step.key+':input',step.input)
  }
  return texts
}

/** 只标记本次输入替换的区间。直接在原稿中插字时，旧字段的前后文仍来自原任职，不随新增文字保留。 */
function changedText(before:string,value:string,prior?:Input):Input{
  // 按字符而非字节或代理对拆分。重比换成服务新版后不能把旧的本窗标志套到不同文字上。
  const old=Array.from(before),next=Array.from(value)
  const local=prior?.value===before?prior.local:old.map(()=>false)
  // 粘贴或输入法一次在两端加字时，整段旧稿可能位于中间。先识别完整原段，沿用其中逐字的来源。
  const offset=before?value.indexOf(before):-1
  if(offset>=0){
    const start=Array.from(value.slice(0,offset)).length
    return {value,local:next.map((_,i)=>local[i-start]??true)}
  }
  // 普通键入只改变一个连续区间。保留旧两端原有标志，替换部分才属于用户。
  let start=0,end=0
  while(start<old.length&&start<next.length&&old[start]===next[start])start++
  // 避免同字重复时两端重叠。纯删除只移除对应标志，不会把相邻旧字转成本人输入。
  while(end<old.length-start&&end<next.length-start&&old[old.length-end-1]===next[next.length-end-1])end++
  const inserted=Array<boolean>(next.length-start-end).fill(true)
  return {value,local:[...local.slice(0,start),...inserted,...local.slice(old.length-end)]}
}

/** 仅在编辑器存活期间跟踪输入来源。撤权后只允许复制本人这次新增的文字，不保存到新任务或其他任职。 */
export class PlanLocalText {
  private edits=new Map<string,Input>()

  /** 由输入回调传入基线、前一帧和新表单。改回原文、删除步骤或清空的字段不再保留。 */
  change(base:PlanForm,before:PlanForm,after:PlanForm){
    const original=fields(base),prior=fields(before),next=fields(after)
    for(const name of this.edits.keys())if(!next.has(name))this.edits.delete(name)
    // 服务回来的整份表单不能标为手写。未改文字的选人、目录及步骤排序也不会生成可复制文字。
    for(const [name,text] of next){
      const previous=prior.get(name)??''
      if(text===previous)continue
      if(!text||text===original.get(name))this.edits.delete(name)
      else this.edits.set(name,changedText(previous,text,this.edits.get(name)))
    }
  }

  /** 读取仍对应当前字段的本人输入，合并独立填写的补充与原因。原版被替换时不借旧字段重建显示。 */
  remaining(form:PlanForm,body?:string,reason?:string){
    const current=fields(form),kept:string[]=[]
    for(const [name,{value,local}] of this.edits){
      if(current.get(name)!==value)continue
      // 只返回用户能带走的文字，原成员对话及来源字段名都不进入只读复制框。
      kept.push(Array.from(value).filter((_,index)=>local[index]).join(''))
    }
    return [...kept,body,reason].filter(text=>text?.trim()).join('\n\n')
  }

  /** 核对成功后由原编辑器清除已交接的本地输入标志，不把已保存改动重复当作未提交文字。 */
  clear(){this.edits.clear()}
}
