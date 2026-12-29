import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {directory,parse,snapshot} from './win-accept-archive.mjs'
import {historyIndex,indexedRow,selection} from './w20-evidence-map.mjs'
import {readyPin} from './w20-evidence-map-pin.mjs'

const entry=fileURLToPath(import.meta.url)
const states=['未测','受阻','失败','通过']
/** 需求、场景用两位编号，组合沿用文档中的单个数字，三种键不得彼此代用。 */
const ids=(kind,n)=>Array.from({length:n},(_,i)=>kind?kind+String(i+1).padStart(2,'0'):String(i+1))
const requirements=ids('R',13),tasks=ids('T',15),combinations=ids('',6)
const marks=['安装包','业务构建','清单']
const short=/^[a-z0-9_]{8}$/
class TraceError extends Error {}

/** 只报告既定编号、行号和固定原因，不把 Markdown 原文、本机路径或底层异常带到终端。 */
function need(ok,place,reason){
  if(!ok)throw new TraceError(place+' '+reason)
}

/** 只采集表格候选行，跳过围栏中的说明示例；章节次序、历史叙述和其他表格的格式不参与验收。 */
function rows(text,doc){
  const list=[]
  let fence=''
  for(const [i,source] of text.split(/\r?\n/).entries()){
    const line=source.trim(),marker=/^(?:`{3,}|~{3,})/.exec(line)?.[0]
    if(fence){
      if(marker&&marker[0]===fence[0]&&marker.length>=fence.length)fence=''
      continue
    }
    if(marker){fence=marker;continue}
    if(!line.startsWith('|'))continue
    // 正文中的转义竖线不增加列。保留原行号供出错时定位，绝不把文字当成路径。
    const cells=line.slice(1).replace(/\|$/,'').split(/(?<!\\)\|/).map(value=>value.trim())
    list.push({line:i+1,place:doc+' 第'+(i+1)+'行',cells})
  }
  return list
}

/** 编号是追踪键。按对应表的表头或编号识别目标行，拒绝漏行、重号、未知编号和错位列，不要求顺序相同。 */
function table(list,{keys,columns,label,match,heading}){
  const out=new Map()
  let last=-1
  for(const row of list){
    const {cells,place,line}=row,id=cells[0]
    if(heading?.(cells)){last=line;continue}
    const inTable=line===last+1
    if(inTable&&cells.every(cell=>/^:?-{3,}:?$/.test(cell))){last=line;continue}
    if(!match(id)&&!inTable)continue
    last=line
    need(keys.includes(id),place,label+'编号越界或无效')
    need(!out.has(id),place,label+id+' 重复')
    need(cells.length===columns&&cells.every(Boolean),place,label+id+' 有空白单元格或列数不符')
    out.set(id,row)
  }
  for(const id of keys)need(out.has(id),label+id,'缺少对应行')
  return out
}

/** 按已登记的名称取三个摘要。产品安装包和清单必须命中固定候选，业务构建再逐批对照索引。 */
function registration(list,pin){
  const found=new Map()
  for(const {cells,place} of list){
    const label=/^\[(安装包|业务构建|清单)\]\(/.exec(cells[0])?.[1]
    if(!label)continue
    const filename=['静态核验.json','构建输入.json','manifest.json'][marks.indexOf(label)]
    need(!found.has(label)&&cells[0]==='['+label+'](evidence/p4-w20-r8-msi-checked/'+filename+')',place,'候选登记重复或版本不符')
    const value=/^`([0-9a-f]{64})`$/.exec(cells[1])?.[1]
    need(value,place,'候选摘要格式不符')
    found.set(label,value)
  }
  need(found.size===3&&found.get('安装包')===pin.package&&found.get('清单')===pin.manifest,'候选登记','三摘要缺失或不属于第八候选')
  return found.get('业务构建')
}

/** 以 02 的验收列生成唯一的反向对应关系。允许重排序，不能用另一行重复的编号填补缺失关联。 */
function relations(source,req,cases){
  const reverse=new Map(tasks.map(id=>[id,[]]))
  let count=0
  for(const [id,{cells,place}] of source){
    const links=cells[3].split('、'),actual=req.get(id)
    need(links.every(key=>reverse.has(key))&&new Set(links).size===links.length,place,'需求验收编号错误或重复')
    need(actual.cells[1]===cells[1],actual.place,id+' 功能名称与 02 不一致')
    need(sameLinks(actual.cells[2],links),actual.place,id+' 对应场景与 02 不一致')
    for(const key of links)reverse.get(key).push(id)
    count+=links.length
  }
  // 反向核对每条 T，不能仅因 R 表列全就忽略排除了一项需求的场景。
  for(const [id,{cells,place}] of cases)
    need(sameLinks(cells[1],reverse.get(id)),place,id+' 反向需求与 02 不一致')
  return count
}

/** 按分隔符解析编号，保留原始项数。转集合前先检查重复，避免重复一条挤掉另一条。 */
function sameLinks(cell,expected){
  const keys=cell.split('、')
  return keys.length===expected.length&&new Set(keys).size===keys.length&&keys.every(key=>expected.includes(key))
}

/** 只认表内规范原件链接。旁证链接不追读，历史说明不在此处检查；路径变体、链接改名或跨版均须显式修正。 */
function references(row){
  const {cells,place}=row,links=[]
  // 原文中的代码示例和隐藏注释不是可点击的证据。不能从被转义的链接或图片说明中提取短号认领实装。
  const body=cells.join(' ').replace(/<!--.*?-->|(`+).*?\1/g,' ')
  // 短号和目标逐字对应，固定根与文件名不从 Markdown 复制到文件系统。
  const rest=body.replace(/(?<![!\\])\[([a-z0-9_]{8})\]\(evidence\/p4-w20-r8\/实装\/([a-z0-9_]{8})\/result\.json\)/g,
    (_,id,target)=>{
      need(id===target,place,'实装短号与目标不一致')
      links.push(id)
      return ''
    })
  need(!/\[[a-z0-9_]{8}\]\(|result\.json|[/\\]实装[/\\]/i.test(rest),place,'实装结果链接不是规范原件')
  // 同版冷启或局部图可以作为旁证。即使未使用 result.json，也不能把其他候选的索引列在本批场景中。
  need(!/p4-w20(?!-r8(?:\/|-msi-checked\/))(?:-r\d+)?(?:-msi-checked)?\//i.test(rest),place,'存在跨候选证据')
  return links
}

/** 每类只计算文中已有四态。缺少实测条件或用户决定的受阻条目无需虚构实装结果，有原件也不得自动改判。 */
function countStates(table,statusColumn,refs){
  const counts=Object.fromEntries(states.map(key=>[key,0]))
  for(const row of table.values()){
    const {cells,place}=row,status=cells[statusColumn]
    need(states.includes(status),place,'状态须为未测、受阻、失败或通过')
    counts[status]++
    const linked=references(row)
    // R 表由其 T 关联追踪，场景及组合自身的通过才须列同版原件。
    if(status==='通过'&&!requirements.includes(cells[0]))need(linked.length>0,place,'通过项缺少同版实装结果')
    for(const id of linked)refs.push({id,place})
  }
  return counts
}

/** 仅由有效短号加载本批索引和原报告，沿用目录核验器检查字节、原件与第八候选。一次读取可供多行引用。 */
function evidence({refs,lookup,pin,build}){
  const unique=new Set()
  for(const {id,place} of refs){
    if(unique.has(id))continue
    let item
    try{
      const {index,bytes}=lookup(id)
      need(index.原件.来源==='当前用户实装'&&index.原件.原件复核===true&&index.原件.安装.当前用户===true,place,'实装来源不符')
      item=indexedRow(id,index,bytes,{edition:8,pin})
    }catch{
      throw new TraceError(place+' '+id+' 本批索引或原件不符')
    }
    need(item.build===build,place,id+' 业务构建与文中登记不符')
    unique.add(id)
  }
  return unique.size
}

/** 接受两份文档文本、固定候选摘要和受限读者，仅返回行数、引用数与文中状态分布，绝不生成业务通过结论。 */
export function traceR8({source,chapter,pin,lookup}){
  const baseline=rows(source,'02'),list=rows(chapter,'65')
  const build=registration(list,pin)
  const r={keys:requirements,match:id=>/^R\d+$/.test(id)}
  const matrix=table(baseline,{...r,columns:4,label:'02 需求'})
  const req=table(list,{...r,columns:5,label:'65 需求'})
  const cases=table(list,{keys:tasks,columns:5,label:'65 场景',match:id=>/^T\d+$/.test(id)})
  // 其他章节也可能有纯数字表，因此仅以“组合”表头定位连续六行。
  const pairs=table(list,{keys:combinations,columns:4,label:'65 组合',match:()=>false,heading:cells=>cells[0]==='组合'})
  const edges=relations(matrix,req,cases),refs=[]
  const total={需求:countStates(req,3,refs),场景:countStates(cases,3,refs),组合:countStates(pairs,2,refs)}
  // 只拦截将尚有缺口的需求写成通过，不自行推断未测、受阻与失败三者的优先级。
  for(const [id,{cells,place}] of req)if(cells[3]==='通过'){
    for(const key of cells[2].split('、'))need(cases.get(key).cells[3]==='通过',place,id+' 不可掩盖 '+key+' 的未通过状态')
  }
  const batches=evidence({refs,lookup,pin,build})
  return {需求场景关联:edges,原件引用:refs.length,独立批次:batches,文中状态:total}
}

/** 按 args 中的固定只读选项核对仓内文档及独立归档。读取位置来自版本登记，文档和索引不能指定磁盘位置。 */
export function checkTrace(args){
  need(args.length===1&&args[0]==='--check-r8','参数','仅接受 --check-r8')
  need(readyPin(8),'登记','第八候选摘要未登记')
  const {base,pin}=selection(args)
  const docs=join(dirname(dirname(entry)),'docs')
  const decode=filename=>new TextDecoder('utf-8',{fatal:true}).decode(snapshot(join(docs,filename),2*1024*1024))
  // 使用现有原件检查的目录身份，绝不从报告或脚本入参接受根路径。
  const anchor=directory(docs)
  const source=decode('02-产品需求.md'),chapter=decode('65-P4-W20第八候选同版验收.md')
  /** 只读表内白名单短号及其同批索引。前后校验索引与目录，遇到跨批替换不拼接两个时点的结果。 */
  function lookup(id){
    need(short.test(id),'编号','实装批次无效')
    const folder=join(base,id),stamp=directory(folder)
    const raw=snapshot(join(folder,'核验索引.json'),65536)
    const bytes=snapshot(join(folder,'result.json'),8*1024*1024)
    need(stamp===directory(folder)&&raw.equals(snapshot(join(folder,'核验索引.json'),65536)),'原件','本次检查期间证据目录发生变化')
    return {index:parse(raw),bytes}
  }
  // 只去掉本项目约定的索引前缀，旧路径直接跳转会失效。版本、短号、文件名及原件摘要仍交给同一套核验。
  need(!chapter.includes('](evidence/p4-w20'),'文档','历史原件链接尚未切换到归档索引')
  const original=chapter.replaceAll(']('+historyIndex+'evidence/p4-w20','](evidence/p4-w20')
  const result=traceR8({source,chapter:original,pin,lookup})
  need(directory(docs)===anchor&&source===decode('02-产品需求.md')&&chapter===decode('65-P4-W20第八候选同版验收.md'),
    '文档','核对期间表格发生变化')
  return result
}

if(process.argv[1]&&resolve(process.argv[1])===entry){
  try{console.log('仅核对需求关系、文中状态及同版原件引用',JSON.stringify(checkTrace(process.argv.slice(2))))}
  catch(error){
    console.error(error instanceof TraceError?error.message:'未能只读核对第八候选文档和归档。')
    process.exitCode=1
  }
}
