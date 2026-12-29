import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {inspectEighthCandidate as inspectCandidate} from './win-accept-state.mjs'
import {checkDeskRoot} from './w20-desk-root.mjs'
import {w20Package} from './w20-candidate.mjs'
import {workspace} from './w20-workspace.mjs'
import {localGitTool} from './file-tools.mjs'
import {channel} from './project-channel.mjs'
import {openProject} from './w20-desk-project.mjs'

/** 仅在当次全新工作区轮询业务库提交。已退出的子进程仍可完成最后一次登记，不据超时终止用户正在使用的客户端。 */
async function register(child,scope) {
  const limit=performance.now()+45000
  while(!scope.registerDesk()){
    // 写入首批 SQLite 页时文件非空却可能还没写 BDR3，继续等待原事务，不能以文件出现替代初始化成功。
    if(child.exitCode!==null||child.signalCode!==null||performance.now()>=limit)throw Error('DESK_UNINITIALIZED')
    await delay(100)
  }
}

/** 仅在父控制器主动接入当前工作区、指定手动用途并握手后才监听。本次进程无任何复用旧库项目通道的路径。 */
async function prepare(scope,enabled) {
  if(!enabled)return
  const control=channel(process.stdin,process.stdout)
  try {
    assert.deepEqual(await control.read(2048,12000),{scenario:'workbench',mode:'manual'})
    // 无 Git 时只做个人工作，必须回完原握手。直接跳过会让启动器一直等待，不能把本次空闲当作项目许可。
    if(!scope.freshDesk||!scope.git){
      control.write({unused:true})
      control.close()
      return
    }
    // 先于开窗绑定原始双仓。父程序提前结束只能关闭本次项目入口，不能按名称停止用户的其他窗口。
    const pipe=await openProject(scope)
    const close=()=>{pipe.close();control.close()}
    process.stdin.once('end',close)
    process.stdout.once('error',close)
    return {pipe,control,close}
  }catch(error){control.close();throw error}
}

/** 未发起项目时允许本人直接退出。业务已开始后的任何异常都只通知控制器中止，不退出用户主窗，也不再申请一次。 */
async function handle(session,build) {
  if(!session)return
  const {pipe,control,close}=session
  try{control.write(await pipe.run(control,build))}
  catch{if(!process.stdout.destroyed)control.write({failed:'workbench'})}
  finally{close()}
}

/** 无调试启动只接受第八候选及其独立根。启动前与退出后核验安装和登记，不代点、迁移或发题。 */
async function launch() {
  if(process.argv.length!==2||process.platform!=='win32')throw Error('PLATFORM')
  // 同版号产品可能并存。即使单独调用此脚本，也应在读取工作区索引前挡住上一版的临时目录。
  checkDeskRoot({root:tmpdir(),env:process.env,release:fileURLToPath(new URL('../release',import.meta.url))})
  const before=inspectCandidate(),{report,executablePath}=before
  assert.deepEqual({package:report.校验.msiSha256,manifest:report.清单摘要},w20Package)
  const scope=workspace(process.env.BANDI_CODEX_RUNTIME)
  const enabled=process.env.BANDI_W20_OPERATOR==='1'&&process.env.BANDI_CODEX_RUNTIME!=='{}'
  delete process.env.BANDI_CODEX_RUNTIME
  delete process.env.BANDI_W20_OPERATOR
  // 安装身份与工作区原件缺一不可。用户可见的应用窗口不继承启动器的运行配置、全局搜索路径或调试端口。
  let child,session
  try {
    // 启动器只认可本进程实际检出的工具和对应票据。两次检查间工具变化时拒开，绝不改签已有许可。
    const tool=localGitTool()
    assert.equal(scope.git,!!tool)
    assert.equal(scope.env.BANDI_WORKBENCH_GIT,tool)
    assert.equal(scope.acceptance,scope.git?'desk':'desktext')
    session=await prepare(scope,enabled)
    assert.deepEqual(inspectCandidate(),before)
    const env={...scope.env,...scope.authorize()}
    child=spawn(executablePath,['--user-data-dir='+scope.profile],{env,cwd:scope.root,stdio:'ignore'})
    const exited=once(child,'exit')
    // 同时监听首次运行与提前退出，安装程序缺失或拒绝启动时，不能永久锁住尚未使用的工作区。
    await Promise.race([once(child,'spawn'),exited])
    if(scope.freshDesk)await register(child,scope)
    // 业务连接不使桌面进程提前退出。只有用户关窗、安装复核和专用通道收尾均完成时才交还启动器。
    const [[code,signal]]=await Promise.all([exited,handle(session,report.构建.sha256)])
    if(code!==0||signal)throw Error('DESK_CLOSED')
    // 原工作区只在退出后复核消费及物理身份，绝不查原库内容。首启在登记后也保留独占标记。
    if(!scope.freshDesk)scope.capture()
    assert.deepEqual(inspectCandidate(),before)
  } catch(error) {
    // 只有未启动或明确退出且未建库时才交还独占空目录。超时但仍在运行不得强杀、代建或提前释放。
    if(!child?.pid||child.exitCode!==null||child.signalCode!==null)scope.releaseUnstarted?.()
    throw error
  } finally {session?.close()}
}

try{await launch()}
catch{
  // 文件系统异常可能带绝对路径。登记有误或用户已开另一窗时只提示核对，不重试、删除或新建替代库。
  console.error('无法核实 W20 安装或工作区。请先检查是否已打开班底，保留原目录和记录。')
  process.exitCode=1
}
