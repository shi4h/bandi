import {constants,copyFileSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {cpus,release,totalmem,version} from 'node:os'
import {join,resolve} from 'node:path'

const reportName='便携包预检.json'
const widths=[1440,1280,1024]

/** 从本轮普通包与文件包的测量提取非身份信息。系统只记硬件型号与版本，不记主机、账户、路径或进程号。 */
export function summarize({preview,file,personal,terminal}) {
  const chips=cpus()
  return {
    记录时间:new Date().toISOString(),范围:'WIN-01 本机 Windows 目录包预检，未验收安装包',
    系统:{名称:version(),版本:release(),架构:process.arch,处理器:chips[0].model,逻辑核数:chips.length,
      内存GiB:Math.round(totalmem()/1024**3*10)/10},
    // 两份构建开关不同，独立标注，不能把普通预览与手动终端当成同一包的功能。
    构建:{普通包:preview.versions,文件包:file.versions,摘要范围:'主进程、预载、服务和页面文件的相对名称与内容'},
    条件:['独立新库和虚构目录，隔离搜索路径，无真实客户端或外部请求',
      '启动含自动化附着。空闲预热一秒后取三次 Electron 进程指标，工作集可能共享',
      '输入由 Chromium 合成协议驱动，保存等待含应用防抖。终端用固定的 cmd 内置命令'],
    未验证:['安装、升级和卸载','Windows 输入法候选窗','双任务回报时继续输入','单执行与四执行资源和延迟'],
    普通包:personal,独立文件包:terminal
  }
}

/** 拒绝目录、身份、认证信息及终端原始回执。失败只报类别，防止将敏感原文再次打印到测试日志。 */
export function safeJson(report) {
  const text=JSON.stringify(report,null,2)
  if(/[a-z]:[\\/]|\\\\\\\\|file:|https?:|bandi-(?:org|win)-|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(text)||
    /authorization|bearer\s|api[_-]?key|access[_-]?token|sessionId|(?:user|process)Id|"pid"|FILE>|样本标记-/i.test(text))
    throw Error('预检记录含有不可归档的信息')
  return text+'\n'
}

/** 只接收调用方固定清单内的本轮截图，核对物理文件、格式和内容区尺寸，拒绝裁切或链接。 */
export function checkImage(path,width) {
  const info=lstatSync(path)
  if(!info.isFile()||info.nlink!==1||info.size>1500000)throw Error('截图来源或大小异常')
  // Playwright 按 CSS 像素截取，逐档核实 PNG 头，不能把不同窗口的图片互换。
  const png=readFileSync(path)
  if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||png.readUInt32BE(16)!==width||png.readUInt32BE(20)!==900)
    throw Error('截图格式或尺寸异常')
}

/** 根据实际场景决定唯一允许归档的图片，并核对内容区尺寸。拒绝目录穿越、链接与非截图文件。 */
function images(report,output) {
  const names=[]
  for(const width of widths) {
    const regular=report.普通包.三档.find(row=>row.宽度===width)
    const terminal=report.独立文件包.三档.find(row=>row.宽度===width)
    if(!regular||!terminal)throw Error('三档记录不完整')
    // 每档分别核对截图，1024 还需独立抽屉图。禁止直接枚举整个结果目录后复制。
    const expected=['普通包-中文草稿-'+width+'.png','无工具-便携包终端-'+width+'.png']
    if(width===1024)expected.push('普通包-详情抽屉-1024.png')
    const actual=[...regular.截图,...terminal.截图]
    if(expected.length!==actual.length||expected.some(name=>!actual.includes(name)))throw Error('截图清单不匹配')
    // 仅访问已知图片名，不跟随指向其他目录的文件链接。
    for(const name of expected) {
      checkImage(join(output,name),width)
      names.push(name)
    }
  }
  return names
}

/** 日常运行只写本轮临时结果。只有显式要求才新建固定归档目录，保留原验收材料，避免带入包体或资料库。 */
export function record(report,output,publish) {
  const text=safeJson(report)
  const files=images(report,output)
  writeFileSync(join(output,reportName),text,{flag:'wx'})
  if(publish) {
    // 只有本次首次归档能成功创建目录，重复运行默认验证不会触碰已有证据。
    const target=resolve('docs/evidence/p4-win-local')
    mkdirSync(target)
    for(const name of [...files,reportName])copyFileSync(join(output,name),join(target,name),constants.COPYFILE_EXCL)
  }
  return files.length
}
