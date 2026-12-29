import {spawn} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {isAbsolute,relative} from 'node:path'
import type {LocalResult,LocalSpec} from './authLocal'

const success='字段顺序正确',failure='字段顺序不符'
// 固定程序从标准输入只读宿主核实的首行，不拼接用户文本，不解析目录里的依赖或可执行脚本。
// 共用唯一的整段输入读取，保留原检查程序的逐字参数及断点验证所依赖的 EOF 语义。
const stdin="require('node:fs').readFileSync(0,'utf8')"
const script="const ok="+stdin+"==='姓名,房间,电话';"+
  "console.log(ok?'字段顺序正确':'字段顺序不符');process.exitCode=ok?0:1"

// 按写前列名生成唯一虚构样例，再按写后列名逐格读回。旧逻辑只测写后首行，无法发现空房时号码落入房间。
// 标准输入仅有两份受控表头，绝不把实际数据行或用户备注作为示例。命令没有任何目录读取权。
export const misplaced='原列序的虚构空房间号样例中，电话错位。'
const matched='字段顺序正确，原列序样例的房间为空，电话仍对应示例号码。'
const sampleScript="const [before,after]=JSON.parse("+stdin+");"+
  "const row={'姓名':'小禾','房间':'','电话':'示例号码'};"+
  "const cells=before.split(',').map(name=>row[name]);"+
  "const valid=after==='姓名,房间,电话'&&after.split(',').every((name,i)=>row[name]===cells[i]);"+
  "console.log(valid?'"+matched+"':'"+misplaced+"');process.exitCode=valid?0:1"

/** 只给已选条件绑定额外检查脚本。签名仍含当前 Electron 的真实位置、身份与固定执行参数，禁用外部程序。 */
export function checker(originalOrder=false) {
  const program=process.execPath
  if (!process.versions.electron||!isAbsolute(program)||relative(program,realpathSync.native(program))) throw Error('SOURCE_CHANGED')
  const info=lstatSync(program,{bigint:true})
  if (!info.isFile()) throw Error('SOURCE_CHANGED')
  // 限制 Node 子进程的文件、扩展和子进程权限。授权只作用于该解释器的本次固定参数。
  const identity=[program,info.dev,info.ino,info.birthtimeNs,info.size,info.ctimeNs,info.mtimeNs,'ELECTRON_RUN_AS_NODE=1'].join('/')
  const args=['--permission','--input-type=commonjs','-e',originalOrder?sampleScript:script]
  const impact=originalOrder?'在本机核对表头和原列序的虚构空房间号样例。命令只接收写前、写后首行，不读取其他行，不迁移数据。':
    '启动一次本地字段顺序检查，只接收已核实的首行，不写文件。'
  return {program,identity,args,impact}
}

/** 宿主独立比较电话和房间的列序，避免把意外退出 1 或任意标准输出当作业务失败。只认两种固定表头。 */
function expectedCheck(line:string,prior?:string) {
  if(prior===undefined)return line==='姓名,房间,电话'?success:failure
  if(!['姓名,电话,房间','姓名,房间,电话'].includes(prior)||line!=='姓名,房间,电话')throw Error('SOURCE_CHANGED')
  const positions=prior.split(',')
  return positions.indexOf('电话')===2&&positions.indexOf('房间')===1?matched:misplaced
}

/** 在开发结算时按已核准差异重新确定可接受回显。退出码、原输出和状态要同时吻合，缺任一项不得报失败或通过。 */
export function sampleOutcome(patch:string,result:LocalResult) {
  const lines=patch.split('\n')
  if(lines.length!==3||lines[0]!=='@@ -1 +1 @@'||!lines[1].startsWith('-')||!lines[2].startsWith('+'))
    throw Error('OUTCOME_UNKNOWN')
  const expected=expectedCheck(lines[2].slice(1),lines[1].slice(1))
  const passed=expected===matched
  if(result.output!==expected||result.exitCode!==(passed?0:1)||result.status!==(passed?'succeeded':'failed'))
    throw Error('OUTCOME_UNKNOWN')
  return passed?'done' as const:'failed' as const
}

/** 以已核准程序身份和表头启动检查器。prior 只来自本次交换前的固定首行，不接受用户提供的样例或命令。 */
export async function runCheck(spec:LocalSpec,line:string,programIdentity:string,result:LocalResult,prior?:string) {
  const {program,args,identity}=checker(prior!==undefined)
  const expected=expectedCheck(line,prior)
  // 程序文件被同名替换时路径与参数不变，启动前须比对申请印记覆盖的原程序身份，不另找可用程序。
  if (identity!==programIdentity||spec.program!==program||JSON.stringify(args)!==JSON.stringify(spec.args))
    throw Error('SOURCE_CHANGED')
  const child=spawn(program,args,{cwd:spec.cwd,windowsHide:true,shell:false,env:{ELECTRON_RUN_AS_NODE:'1'},
    timeout:5000,stdio:['pipe','pipe','pipe']})
  let output='',broken=false
  return new Promise<string>((resolve,reject)=>{
    // 只对已经取得进程号或收到启动回执的尝试计数。标准输入与参数完全分离，文件其余行不进入子进程。
    child.once('spawn',()=>{
      result.started=true
      result.startedAt=new Date().toISOString()
      child.stdin.end(prior===undefined?line:JSON.stringify([prior,line]))
    })
    child.once('error',()=>{
      // 已有进程号时即使丢失启动通知也不能按未执行处理。
      if (child.pid!==undefined&&!result.started) {
        result.started=true
        result.startedAt=new Date().toISOString()
      }
      broken=true
    })
    // 不保存宿主诊断、任意附加输出或异常堆栈。只有固定检查器预期的一行结果可以进入回执。
    for (const stream of [child.stdin,child.stdout,child.stderr]) stream.on('error',()=>{broken=true})
    child.stderr.on('data',()=>{broken=true})
    child.stdout.setEncoding('utf8')
    // 只允许短小的固定回显，超出边界不再收集正文，也不能据截断内容判断成功。
    child.stdout.on('data',chunk=>{
      if (output.length+chunk.length>64) broken=true
      else output+=chunk
    })
    // 直接核对实际退出码与完整输出，不用批准、派发或关闭事件替代测试结果。
    child.once('close',(code,signal)=>{
      if (result.started&&code!==null) result.exitCode=code
      // 标准输入和退出码应互相印证。缺失其中一项时，不能以另一项推断任务已通过。
      const expectedCode=expected===success||expected===matched?0:1
      if (!result.started||broken||signal||code!==expectedCode||output!==expected+'\n')
        return reject(Error('OUTCOME_UNKNOWN'))
      resolve(expected)
    })
  })
}
