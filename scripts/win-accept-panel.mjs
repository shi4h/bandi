import {spawn} from 'node:child_process'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

/** 只观察本机实测到的输入法面板，句柄取自本次唯一验收窗。子进程只获得系统目录和本轮临时根，不能接收客户端配置。 */
export async function observePanel(app) {
  const {hwnd,pid}=await app.evaluate(({BrowserWindow})=>{
    const [win,...others]=BrowserWindow.getAllWindows()
    if(!win||others.length)throw Error('IME_WINDOW')
    return {hwnd:win.getNativeWindowHandle().readUInt32LE(0),pid:process.pid}
  })
  if(!hwnd||!pid)throw Error('IME_WINDOW')
  const {SystemRoot,TEMP}=process.env,system=join(SystemRoot,'System32')
  const file=fileURLToPath(new URL('./win-accept-panel.ps1',import.meta.url))
  // 明确指定系统工具与仓内脚本，不执行用户配置文件。管道只读单个真假值，原生诊断不传递给上级。
  const processHandle=spawn(join(system,'WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-File',file,String(hwnd),String(pid)],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],cwd:TEMP,env:{SystemRoot,WINDIR:SystemRoot,PATH:system,
        TEMP,TMP:TEMP,USERPROFILE:TEMP,HOME:TEMP,LOCALAPPDATA:TEMP,APPDATA:TEMP}
    })
  let lost=false,ended=false,timer
  const failed=()=>{lost=true}
  processHandle.on('error',failed)
  processHandle.stdin.on('error',failed)
  processHandle.stdout.on('error',failed)
  const lines=createInterface({input:processHandle.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  /** 只问一次固定阶段并在有限时间内拿回应答。任何采样缺失均使本轮失效，不能用下一点成功覆盖。 */
  async function sample(phase) {
    if(lost||ended)throw Error('IME_PANEL')
    processHandle.stdin.write(phase+'\n')
    let due
    try {
      const timeout=new Promise(resolve=>{due=setTimeout(()=>resolve({done:true}),10000)})
      const {done,value}=await Promise.race([lines.next(),timeout])
      if(done||value!=='1'||lost)throw Error('IME_PANEL')
    }catch{
      lost=true
      throw Error('IME_PANEL')
    }finally{clearTimeout(due)}
  }
  /** 正常关闭和中途失效都只回收本批观察端，不关闭输入法或其他程序。 */
  function dispose(){
    if(ended)return
    ended=true
    clearTimeout(timer)
    processHandle.stdin.end()
    if(processHandle.exitCode===null)processHandle.kill()
  }
  try{await sample('before')}catch(error){dispose();throw error}
  let tail=Promise.resolve(),total=0,last=0,maxGap=0,marking=false
  const marks=[]
  /** 定期与回报定点共用一条串行管道。记录完成时刻之间的最大间隔，避免把采样误称为帧帧可见。 */
  function inspect(){
    tail=tail.then(async()=>{
      await sample('during')
      const at=performance.now()
      if(total)maxGap=Math.max(maxGap,at-last)
      last=at
      return ++total
    })
    return tail
  }
  /** 首次预编辑稳定后才开始，第二次上屏即停止。每次应答后才预约下一点，避免观察积压妨碍选字。 */
  function schedule(){
    if(!lost&&!ended&&!marking&&marks.length<2)timer=setTimeout(()=>inspect().then(schedule,failed),16)
  }
  /** 两张独立工作卡分别上屏后采一次，锁定原面板。第二张完成起可以安全选词，不要求选词后仍有候选。 */
  async function report(){
    if(!total||marks.length>=2)throw Error('IME_PANEL')
    // 若定时取样已在管道内，等待其返回时也不能另开定时器，否则第二次上屏后会误查已关闭的候选。
    marking=true
    clearTimeout(timer)
    marks.push(await inspect())
    marking=false
    if(marks.length===1)schedule()
  }
  /** 选字同步后反查面板已消失，只交付固定状态及计数，不保存句柄、按键或候选文字。 */
  async function finish(){
    if(marks.length!==2||marks[1]!==total)throw Error('IME_PANEL')
    await sample('after')
    return {输入法:'WeType',初始隐藏:true,原面板可见:true,简体中文前台:true,选词后隐藏:true,
      可见采样:total,上屏采样序号:marks,最大采样间隔毫秒:Math.ceil(maxGap)}
  }
  /** 稳定预编辑后必须先见面板才允许开始轮询，失败时不向窗口注入输入。 */
  async function begin(){
    await inspect()
    schedule()
  }
  return {begin,inspect,report,finish,dispose}
}
