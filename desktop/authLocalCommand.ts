import {spawn} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {isAbsolute,relative} from 'node:path'
import type {LocalResult,LocalSpec} from './authLocal'

const success='字段顺序正确',failure='字段顺序不符'
// 固定程序从标准输入只读宿主核实的首行，不拼接用户文本，不解析目录里的依赖或可执行脚本。
const script="const ok=require('node:fs').readFileSync(0,'utf8')==='姓名,房间,电话';"+
  "console.log(ok?'字段顺序正确':'字段顺序不符');process.exitCode=ok?0:1"

/** 仅识别当前 Electron 映像，绑定其真实位置、文件身份和执行配置。无工具时不尝试通过搜索路径寻找替代品。 */
export function checker() {
  const program=process.execPath
  if (!process.versions.electron||!isAbsolute(program)||relative(program,realpathSync.native(program))) throw Error('SOURCE_CHANGED')
  const info=lstatSync(program,{bigint:true})
  if (!info.isFile()) throw Error('SOURCE_CHANGED')
  // 限制 Node 子进程的文件、扩展和子进程权限。授权只作用于该解释器的本次固定参数。
  const identity=[program,info.dev,info.ino,info.birthtimeNs,info.size,info.ctimeNs,info.mtimeNs,'ELECTRON_RUN_AS_NODE=1'].join('/')
  const args=['--permission','--input-type=commonjs','-e',script]
  const impact='启动一次本地字段顺序检查，只接收已核实的首行，不写文件。'
  return {program,identity,args,impact}
}

/** 以已核准程序身份和固定首行启动检查器。仅返回核实的回显，意外结果交给人工核实，不附带宿主信息。 */
export async function runCheck(spec:LocalSpec,line:string,programIdentity:string,result:LocalResult) {
  const {program,args,identity}=checker()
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
      child.stdin.end(line)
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
      const expected=line==='姓名,房间,电话'?success:failure
      if (!result.started||broken||signal||code!==(expected===success?0:1)||output!==expected+'\n')
        return reject(Error('OUTCOME_UNKNOWN'))
      resolve(expected)
    })
  })
}
