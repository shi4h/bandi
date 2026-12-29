type TextCase={name:string;args:string[];expected:string}
const prefix='文本断言：'
const invalid='文本断言请逐行填写，例如 文本断言：row("甲","乙")="甲,乙"。'

/** 断言须来自本人确认的独立一行。参数和预期都按 JSON 字符串读取，原文中的表达式不能成为可执行代码。 */
function parseCase(line:string):TextCase{
  const match=/^([A-Za-z_]\w{0,62})\s*\((.*)\)\s*={1,3}\s*(.+)$/.exec(line)
  if(!match||line.length>1000)throw Error(invalid)
  try{
    const args:unknown[]=JSON.parse('['+match[2]+']'),expected=JSON.parse(match[3])
    const allowed=(s:unknown)=>typeof s==='string'&&s.length<=512&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)
    // 用户的空参数表示空字段，不能通过过滤空字符串把后续列移位。
    if(!args.length||args.length>5||!args.every(allowed)||!allowed(expected))throw Error(invalid)
    return {name:match[1],args:args as string[],expected}
  }catch{throw Error(invalid)}
}

/** 只准具名箭头函数将形参排成数组，用固定分隔符拼接。拒绝额外属性、调用、字面量、导入和任何前后语句。 */
function verifySource(text:string) {
  const source=/^\s*export\s+const\s+([A-Za-z_]\w{0,62})\s*=\s*\(([^()]*)\)\s*=>\s*\[([^\]]*)\]\s*\.join\(\s*(["'])([,|:; _-]?)\4\s*\)\s*;?\s*$/
  const parsed=text.length<=2048&&source.exec(text)
  if(!parsed)throw Error('本次文本断言只支持单个导出函数，由原始字段直接拼接文本。')
  const [,name,params,fields]=parsed
  const args=params.split(',').map(value=>value.trim())
  const values=fields.split(',').map(value=>value.trim())
  // 两处均按单个标识符白名单核对，不能让对象、默认参数、下标访问或字符串转义进入标准输入。
  if(args.length>5||values.length>32||new Set(args).size!==args.length||
    !args.every(value=>/^[A-Za-z_]\w{0,62}$/.test(value))||!values.every(value=>args.includes(value))||
    ['process','Error'].includes(name))throw Error('本次仅支持一至五个文本参数，字段必须直接来自这些参数。')
  return {name,count:args.length}
}

/** 有显式文本断言时，生成受限检查器的逐项核对语句。声明了样例却无法核实就拒绝，禁止降为一次语法成功。 */
export function nativeStringChecks(text:string,question:string){
  const rows=question.split(/\r?\n/).map(value=>value.trim()).filter(value=>/^文本断言[:：]/.test(value))
  if(!rows.length)return
  if(rows.length>32)throw Error('本次最多核对 32 项文本断言。')
  const target=verifySource(text)
  // JSON 解码后重新编码，防止输入文字结束字符串或拼接指令。声明的函数名称须和原件一致。
  return rows.map(line=>{
    const item=parseCase(line.slice(prefix.length).trim())
    if(item.name!==target.name||item.args.length!==target.count)throw Error('断言的函数名或参数个数与改后文件不符。')
    const args=item.args.map(arg=>JSON.stringify(arg)).join(',')
    return 'if ('+target.name+'('+args+') !== '+JSON.stringify(item.expected)+') throw Error("CHECK")'
  })
}
