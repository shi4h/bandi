import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {appendFileSync,statSync} from 'node:fs'
import {delimiter,join} from 'node:path'
import {z} from 'zod'

// 只接受当前宿主的短期观察，旧报告、本机合成题和项目策略没有通用导入入口。
const passed=z.literal(true)
const binding=z.strictObject({
  runId:z.string().regex(/^[0-9a-f]{24}$/),verifiedAt:z.int().positive(),
  checks:z.strictObject({E01:passed,E02:passed,E03:passed,E04:passed}),
  version:z.literal('0.180.0'),policy:z.literal('P1-CDX-LOCAL-01'),profile:z.literal('CDX-local-projection-http-01')
})
const counter=z.int().nonnegative()
const frame=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('guard'),id:z.string().regex(/^[0-9a-f]{32}$/)}),
  z.strictObject({op:z.literal('delta'),text:z.string().min(1).max(64000)}),
  z.strictObject({op:z.literal('meter'),status:counter.nullable(),elapsedMs:counter,requestBytes:counter,
    responseBytes:counter,tokens:counter.nullable()}),
  z.strictObject({op:z.literal('ready'),binding}),
  z.strictObject({op:z.literal('answer'),answer:z.strictObject({text:z.string().min(1),citations:z.array(z.int().positive())})})
])
export type Binding=z.infer<typeof binding>
export type Meter=Extract<z.infer<typeof frame>,{op:'meter'}>
export type Pipe={signature?:string;current:()=>boolean;write:(message:object)=>void;next:()=>Promise<unknown>;close:()=>void}
type Run={pipe:Pipe;allowed:()=>boolean;observe:(value:Meter)=>void;append?:(text:string)=>void}

/** 仅在已领取的普通题接收连续正文。验证题没有增量回调，额外内容不能混入下一题。 */
async function readMeter(run:Run) {
  let length=0
  for (let i=0;i<=128;i++) {
    const event=frame.parse(await run.pipe.next())
    if (event.op==='meter') return event
    // 控制服务写入次数及总长度，终态与前缀的一致性仍由原历史模块复核。
    if (i===128||!run.append||event.op!=='delta'||(length+=event.text.length)>64000)
      throw Error('OUTCOME_UNKNOWN')
    run.append(event.text)
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 只对当前阶段允许的次数答复一次性挑战。预检四题与受理后一题分开计数，缺计量或多挑战均停用。 */
export async function exchange(run:Run,packet?:object) {
  const {pipe,allowed,observe}=run
  const approved=new Set<string>()
  pipe.write(packet?{op:'ask',packet}:{op:'verify'})
  for (let i=0;i<(packet?1:4);i++) {
    const challenge=frame.parse(await pipe.next())
    // 启动原生线程期间可能换任或撤权。只在即将写出本题时为本轮守卫回信。
    if (challenge.op!=='guard'||approved.has(challenge.id)||!allowed()) throw Error('OUTCOME_UNKNOWN')
    approved.add(challenge.id)
    pipe.write({op:'allow',id:challenge.id})
    const meter=await readMeter(run)
    // 只计量受控传输，不能凭 HTTP 成功替代真实完成、模型与引用核实。
    observe(meter)
    if (meter.status!==200||!meter.requestBytes||!meter.responseBytes) throw Error('OUTCOME_UNKNOWN')
  }
  const result=frame.parse(await pipe.next())
  if (packet?result.op==='answer':result.op==='ready') return result
  throw Error('OUTCOME_UNKNOWN')
}

/** 只查文件身份，凭据和模型始终留在 Python 宿主内。原地改写或同名换文件都要求重新验证。 */
function stamp(path:string) {
  const {dev,ino,size,mtimeNs,ctimeNs}=statSync(path,{bigint:true})
  return [dev,ino,size,mtimeNs,ctimeNs].join('/')
}

/** 只启动随启动器指定的本地宿主。桌面服务不读配置正文，问答通过此子进程私有管道传递。 */
export function openPipe(disconnected:()=>void):Pipe {
  const {python,home,node,cli,repo,binary,scratch}=JSON.parse(process.env.BANDI_CODEX_RUNTIME!)
  const config=join(home,'.codex','config.toml')
  const identity=()=>stamp(config)+'|'+stamp(binary)
  const initial=identity()
  // 不让客户端继承个人环境变量。Python 仅按绝对位置读取已选目标，原生子进程另建独立 HOME。
  const {SystemRoot,WINDIR}=process.env
  // 同窗虚构仓库的祖先含 AGENTS.md，若在此启动个人线程会被指令检查拒绝。仅问答子进程改用独立空根。
  const TEMP=scratch??process.env.TEMP,TMP=scratch??process.env.TMP
  const child=spawn(python,['-B','-X','utf8','-m','scripts.codex_host'],{cwd:repo,windowsHide:true,
    env:{SystemRoot,WINDIR,TEMP,TMP,USERPROFILE:home,PATH:[node,cli].join(delimiter),PYTHONNOUSERSITE:'1',
      // 只有 Python 宿主需要定位所选配置，客户端由宿主另建独立目录和最小环境。
      ...(process.platform==='darwin'?{HOME:home,TMPDIR:TEMP}:{})},
    stdio:['pipe','pipe','ignore']})
  const input=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  let closed=false
  /** 关闭写端使等待本人决定的守卫立即失效。让宿主正常收尾，避免留下原生临时目录。 */
  function close() {
    if (closed) return
    closed=true
    child.stdin.destroy()
    disconnected()
  }
  child.once('error',close)
  child.once('exit',close)
  child.stdin.once('error',close)
  child.stdout.once('error',close)
  // 仅将本机文件身份做单向摘要。文档跨批重验要拒绝配置或客户端替换，不读取密钥、路径原文或模型名。
  const signature=createHash('sha256').update(initial).digest('hex')
  return {close,signature,current:()=>!closed&&identity()===initial,
    /** 单行 JSON 不将正文作为进程参数，断管不尝试恢复连接。 */
    write(message) {
      if (closed) throw Error('OUTCOME_UNKNOWN')
      child.stdin.write(JSON.stringify(message)+'\n')
    },
    /** 只接收完整控制帧，过长、损坏或 EOF 均终止本轮。 */
    async next() {
      const line=await input.next()
      if (line.done||closed||line.value.length>512000) throw Error('OUTCOME_UNKNOWN')
      const value=JSON.parse(line.value)
      // 完整流拒绝时 HTTP 仍可能是 200。验收只留受信拒绝码，不将原始异常或响应送进页面和文件。
      if (value?.op==='blocked'&&process.env.BANDI_CODEX_MEASURE==='1') {
        const codes=['INVALID_REASONING','RELAY_RESPONSE','RELAY_TIMEOUT','INVALID_STREAM','ANSWER_FORMAT',
          'SEQUENCE_GAP','TRUNCATED','RESPONSE_MODEL','RESPONSE_REUSE','ANSWER_TEXT','ANSWER_FACTS','ANSWER_SCOPE',
          'DATE_CONFLICT','NO_CONFLICT',
          'FIELD_ORDER','RELAY_TEXT','CITATIONS','CONFIG','EXPIRED','PROFILE','UNSELECTED','REVOKED','RELAY_TRANSPORT','INSTRUCTIONS']
        const reason=codes.includes(value.reason)?value.reason:'UNVERIFIED'
        appendFileSync(join(process.argv[2],'blocked.log'),reason+'\n')
      }
      return value
    }}
}
