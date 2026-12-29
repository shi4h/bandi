import {spawn} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {dirname,isAbsolute,relative,sep} from 'node:path'
import type {DeliveryTest} from '../shared/nativeDelivery'
import {digest} from './checkoutGitScope'
import {nativeStringChecks} from './nativeStringCheck'

const base=['--permission','--no-addons','--disallow-code-generation-from-strings']
const empty={SystemRoot:process.env.SystemRoot,PATH:'',HOMEDRIVE:'',HOMEPATH:'',LOGONSERVER:'',SYSTEMDRIVE:'',
  TEMP:'',TMP:'',USERDOMAIN:'',USERNAME:'',USERPROFILE:'',WINDIR:'',NODE_OPTIONS:'',NODE_V8_COVERAGE:'',NODE_PATH:'',
  ELECTRON_RUN_AS_NODE:'1'}
type Check={args:string[];input:string;description:string;output:string}
type Request={path:string;text:string;question:string;root:string}
export type LocalCheck=Check & {program:string;cwd:string;identity:string;command:string}

/** 只准十进制字面量、原数字参数和四则运算。逐段核对词法与操作数位置，排除属性访问、正则、括号调用和注释。 */
function limitedExpression(body:string,param:string) {
  if(/\/\/|\/\*|\*\/|\+\+|--/.test(body))return false
  const token=/\s+|\d+(?:\.\d+)?|[a-zA-Z_]\w*|[+*/%()-]/y
  let depth=0,operand=true,used=false
  while(token.lastIndex<body.length) {
    const part=token.exec(body)?.[0]
    if(!part)return false
    if(!part.trim())continue
    // 参数或数字之后必须先出现二元运算符，连用的右括号只能逐层消耗已经配对的左括号。
    if(operand) {
      if(part==='('){if(++depth>32)return false}
      else if(part===param){used=true;operand=false}
      else if(/^\d/.test(part)&&Number.isFinite(Number(part)))operand=false
      else if(part!=='-'&&part!=='+')return false
    } else if(part===')') {
      if(--depth<0)return false
    } else if(/^[+*/%-]$/.test(part))operand=true
    else return false
  }
  return !operand&&depth===0&&used
}

/** 只接受用户在需求或明确退回中给出的数值样例，且被测代码须为单个纯算术函数。任何调用、导入和字符串均不得执行。 */
function arithmetic(text:string,question:string):Check|undefined {
  const tuples=question.matchAll(/(?<![\w$.])([a-zA-Z_]\w*)\(\s*(-?\d+(?:\.\d+)?)\s*\)\s*(?:={1,3}|应为|等于|→)\s*(-?\d+(?:\.\d+)?)(?![\w.])/g)
  const cases=[...new Map(Array.from(tuples,match=>[match.slice(1).join(':'),match])).values()]
  if(!cases.length)return
  if(text.length>2048||cases.length>32)throw Error('数值断言超出本次可验证的范围。')
  // 不用一条宽泛的源码正则作执行白名单。只接受单一具名导出、单个参数和由该参数、常数与算术符构成的表达式。
  const form=/^\s*export\s+const\s+([a-zA-Z_]\w*)\s*=\s*(?:([a-zA-Z_]\w*)|\(\s*([a-zA-Z_]\w*)\s*\))\s*=>\s*([\d\w.+*/%() \t\r\n-]+?);?\s*$/.exec(text)
  if(!form)throw Error('数值断言仅支持单个纯算术导出函数。')
  const name=form[1],param=form[2]??form[3],expression=form[4]
  if(!limitedExpression(expression,param))
    throw Error('函数含未获准的调用、注释或运算，本次未执行。')
  // 逐项对照精确函数名和有限数值。断言来自已确认需求，不能让开发者回报自行更换预期。
  const checks=cases.map(([,fn,x,y])=>{
    if(fn!==name||![x,y].every(n=>Number.isFinite(Number(n))&&Math.abs(Number(n))<=Number.MAX_SAFE_INTEGER))
      throw Error('断言与修改后的函数名或数值不符。')
    return 'if ('+fn+'('+JSON.stringify(Number(x))+') !== '+JSON.stringify(Number(y))+') throw Error("CHECK")'
  })
  const output='PASS '+checks.length
  // 只执行核准的单表达式，不加载项目、文件或模块，入口参数、权限与断言全文都展示在同一许可中。
  const input=[text,';',...checks,'process.stdout.write('+JSON.stringify(output)+')'].join('\n')
  return {args:[...base,'--input-type=module','-'],input,description:'纯函数数值断言 '+checks.length+' 项',output}
}

/** JS 仅执行通过词法检查的有限断言，其他脚本只解析语法。文本检查不能作为功能测试回执。 */
function selectCheck({path,text,question}:Request):Check {
  if(/\.[cm]?js$/i.test(path)) {
    // 只有用户明确给出的样例可测试列序、空字段等行为。原件只走标准输入，不导入工程依赖。
    const checks=nativeStringChecks(text,question)
    if(checks){
      const output='PASS '+checks.length
      const input=[text,';',...checks,'process.stdout.write('+JSON.stringify(output)+')'].join('\n')
      return {args:[...base,'--input-type=module','-'],input,description:'纯函数文本断言 '+checks.length+' 项',output}
    }
    const selected=arithmetic(text,question)
    if(selected)return selected
    const format=/\.cjs$/i.test(path)?'commonjs':'module'
    return {args:[...base,'--input-type='+format,'--check','-'],input:text,description:'JavaScript 语法检查，未执行功能用例',output:''}
  }
  // 字符串由宿主固定，项目文本只经标准输入送入检查器。禁止借助项目的包管理器脚本、依赖或任意命令。
  const script="const s=require('node:fs').readFileSync(0,'utf8');if(!s.trim()||/^(?:<{7}|={7}|>{7})/m.test(s))process.exitCode=1;else process.stdout.write('OK')"
  return {args:[...base,'--input-type=commonjs','-e',script],input:text,description:'非空文本与合并冲突标记检查，未执行项目代码',output:'OK'}
}

/** 从当前已核验 Electron 派生唯一检查程序。不得按 PATH、项目脚本、模型命令或页面传入的程序名选工具。 */
export function prepareDeliveryCheck(request:Request):LocalCheck {
  const program=process.execPath,cwd=dirname(program),part=relative(request.root,program)
  if(!process.versions.electron||!isAbsolute(program)||relative(program,realpathSync.native(program))||
    !isAbsolute(part)&&!part.startsWith('..'+sep))throw Error('SOURCE_CHANGED')
  const info=lstatSync(program,{bigint:true})
  if(!info.isFile()||!info.ino||!info.size)throw Error('SOURCE_CHANGED')
  // 交付回执只记录必要命令、工作目录与输入。受限环境禁止继承个人客户端的环境参数。
  const selected=selectCheck(request)
  const command='程序 '+program+'\n参数 '+JSON.stringify(selected.args)+'\n工作目录 '+cwd+
    '\nELECTRON_RUN_AS_NODE=1，系统目录沿用本机，禁用文件、扩展和子进程权限，不使用 shell。'
  const identity=digest([info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.size,JSON.stringify(empty),command,selected.input].join('/'))
  return {...selected,program,cwd,identity,command}
}

/** 独立启动一次已核准的受限命令，拒绝超量输出、信号、缺失退出码和启动失败。输出内容本身不会再被解释为命令。 */
async function execute(check:LocalCheck,signal:AbortSignal) {
  if(signal.aborted)throw Error('SOURCE_CHANGED')
  const child=spawn(check.program,check.args,{cwd:check.cwd,env:empty,windowsHide:true,stdio:'pipe',shell:false,signal,timeout:5000})
  return new Promise<{code:number;passed:boolean}>((resolve,reject)=>{
    let broken=false,spawned=false,answer='',diagnostics=false
    const failed=()=>{broken=true}
    child.once('error',failed)
    // 在宿主收到本次进程回执前不写入资料。子进程不能按路径打开项目，也不能借标准输入执行未经核实的脚本。
    child.once('spawn',()=>{spawned=true;child.stdin.end(check.input)})
    for(const stream of [child.stdout,child.stdin,child.stderr])stream.once('error',failed)
    child.stderr.on('data',()=>{diagnostics=true})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{
      if(answer.length+chunk.length>64)broken=true
      else answer+=chunk
    })
    // 非零退出码是本次未通过的证据。失联、停止和异常输出均不造通过或退款回执。
    child.once('close',(code,reason)=>{
      if(!spawned||reason||code===null||broken||signal.aborted)return reject(Error('OUTCOME_UNKNOWN'))
      resolve({code,passed:code===0&&!diagnostics&&answer===check.output})
    })
  })
}

/** 对照已展示的程序身份、完整参数及校验输入再执行。检查中原件漂移时仅保留真实退出码，不给变更后的文件签收。 */
export async function runDeliveryCheck(request:Request,check:LocalCheck,result:DeliveryTest,signal:AbortSignal) {
  const latest=prepareDeliveryCheck(request)
  if(latest.identity!==check.identity||result.status!=='allowed'||result.input!==latest.input||result.command!==latest.command)
    throw Error('SOURCE_CHANGED')
  const end=await execute(latest,signal)
  result.exitCode=end.code
  if(prepareDeliveryCheck(request).identity!==latest.identity)throw Error('OUTCOME_UNKNOWN')
  result.status=end.passed?'passed':'failed'
  result.output=end.passed?latest.description+'通过。':latest.description+'未通过，请检查本版代码与预期。'
}
