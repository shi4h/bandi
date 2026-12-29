import {lstatSync,mkdirSync,realpathSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {nativeParents} from './w20-roots-native.mjs'
import {samples} from './samples.mjs'
import {deskRole} from './w20-roles.mjs'

const files=['周一例会.md','周三评审.md','本周任务清单.xlsx']
const filters=[{name:'文本和表格',extensions:['md','txt','xlsx']}]
const multiple=['openFile','multiSelections','dontAddToRecent']
const pick={title:'选择本地资料（最多 8 份）',filters,properties:multiple}
const review={title:'重选本次任务引用的全部原件',filters,properties:multiple}
const single={title:'选择当时引用的原件，仅核对该版本和位置',filters,properties:['openFile','dontAddToRecent']}
const parent={title:'选择虚构项目父目录',properties:['openDirectory','dontAddToRecent']}

/** 只在本批新建工作区放入可见的虚构样例，用户可在独立资料目录另建自己的虚构材料。旧库不能借此补种文件。 */
export function newDocuments(root) {
  const folder=join(root,'虚构资料')
  mkdirSync(folder)
  mkdirSync(join(root,'文档导出'))
  samples(folder)
}

/** 选择前后固定目录物理身份，拒绝重定向、同名换目录及多硬链文件，避免手动终端把访问引向本次范围之外。 */
function physical(path,file=false) {
  const info=lstatSync(path,{bigint:true})
  if(info.isSymbolicLink()||info.ino<=0n||realpathSync.native(path)!==path||
    (file?!info.isFile()||info.nlink!==1n:!info.isDirectory()))throw Error('样本位置不可核实')
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 本轮的个人资料和导出目录都只有一层。先挡住系统设备、目录折返及其他根，再检查系统返回的文件。 */
function documentPath(folder,path,save) {
  if(typeof path!=='string'||dirname(path)!==folder||join(folder,basename(path))!==path)return false
  const name=basename(path)
  if(!/^[^ .<>:"/\\|?*\u0000-\u001f][^<>:"/\\|?*\u0000-\u001f]*\.(?:txt|md|xlsx)$/iu.test(name)||
      /^(?:CON|PRN|NUL|AUX|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(name))return false
  // 只允许 Markdown 写到独立导出区，覆盖确认仍交给原回执服务。新建目标没有可供对照的文件身份。
  if(save&&!/\.md$/i.test(name))return false
  if(save&&!lstatSync(path,{throwIfNoEntry:false}))return true
  return !!physical(path,true)
}

/** 给当前进程的选址入口 place 绑定只读次数及临时拒绝能力。不能指定目标、放行选址或影响别的工作区。 */
function observeChoice(place) {
  let attempts=0,blocked=false
  /** 旧版反例试图替换已锁住的系统选框，启动即中止。只在入口计数，误触也累计且拒绝，保留四个选框锁。 */
  function block(){
    if(blocked)throw Error('已在核对选址')
    blocked=true
    let active=true
    // 只许建立拒绝的这次核对释放它。迟到的旧回调不能撤销新一轮保护，异常中止时随进程一起失效。
    return ()=>{
      if(!active||!blocked)throw Error('核对已结束')
      active=blocked=false
    }
  }
  // 两个方法只供本机主进程核实。不可改写，不通过 preload 暴露，既不记录文件名也不观察保存结果。
  Object.defineProperties(place,{
    w20ChoiceCount:{value:()=>attempts},
    w20BlockChoice:{value:block}
  })
  return ()=>{attempts++;return !blocked}
}

/** 只接管 W20 的个人工作区与受控实测。手动路径使用原生选框，自动化路径仅返回三份已知原件，不能越权代选。 */
export function documentDialogs(dialog,scope) {
  // 未装 Git 的个人工作区也必须让本人在系统选框中选择原件，禁止回退到固定三份资料的演练分支。
  const manual=deskRole(scope.acceptance)
  const canSelect=manual?nativeParents(scope):undefined
  const input=join(scope.root,'虚构资料'),output=join(scope.root,'文档导出')
  const dirs=[scope.root,scope.profile,input,output]
  const anchors=dirs.map(dir=>physical(dir))
  const current=()=>dirs.every((dir,i)=>physical(dir)===anchors[i])
  const open=dialog.showOpenDialog.bind(dialog),save=dialog.showSaveDialog.bind(dialog)
  // 只读次数随当前窗口生命周期归零。专用样本与无 Git 工作区沿用各自已有的选址策略。
  const allowedChoice=scope.acceptance==='desk'?observeChoice(place):undefined
  let next=0

  /** 系统选择只投影经过验证的一组路径。用户取消、选择过多或任何一件不符时整体取消，绝不补选其他资料。 */
  async function choose(owner,options) {
    const refuse={canceled:true,filePaths:[]}
    try{
      if(!current())return refuse
      if(isDeepStrictEqual(options,parent)&&canSelect?.(scope.sample)){
        const result=await open(owner,{...options,defaultPath:scope.sample})
        if(result.canceled||result.filePaths.length!==1||!canSelect(result.filePaths[0])||!current())return refuse
        return {canceled:false,filePaths:result.filePaths}
      }
      // 直接相等比对固定用途与属性，禁止借额外字段指定另一份资料。脚本单件回看按首次显示顺序取原件。
      const one=isDeepStrictEqual(options,single)
      if(!one&&!isDeepStrictEqual(options,pick)&&!isDeepStrictEqual(options,review))return refuse
      const result=manual?await open(owner,{...options,defaultPath:input}):
        {canceled:false,filePaths:(one?[files[next++%files.length]]:files).map(name=>join(input,name))}
      const paths=result.filePaths
      if(result.canceled||!current()||!paths.length||paths.length>(one?1:8)||new Set(paths).size!==paths.length)return refuse
      if(!paths.every(path=>documentPath(input,path,false)))return refuse
      return {canceled:false,filePaths:paths}
    }catch{return refuse}
  }

  /** 导出始终需要原任务本人审批。这里只选择目标，不写文件、不确认覆盖、不泄露选择过的其他位置。 */
  async function place(owner,options) {
    const refuse={canceled:true}
    try{
      // 第三版尚未验收及回看旧版时，若主进程误触选址，必须在查看目标和访问系统前直接拒绝。
      if(allowedChoice&&!allowedChoice())return refuse
      const name=options?.defaultPath
      if(typeof name!=='string'||!/^文档-v[1-9]\d*\.md$/.test(name)||!current())return refuse
      const allowed={title:'选择 Markdown 导出位置，稍后核对再写入',defaultPath:name,
        properties:['dontAddToRecent'],filters:[{name:'Markdown',extensions:['md']}]}
      if(!isDeepStrictEqual(options,allowed))return refuse
      // 环回和实装自动化均固定写本批虚构导出文件，手选仅在工作区的同一导出目录有效。
      const path=join(output,name)
      const result=manual?await save(owner,{...allowed,defaultPath:path}):{canceled:false,filePath:path}
      if(result.canceled||!current()||!documentPath(output,result.filePath,true))return refuse
      return {canceled:false,filePath:result.filePath}
    }catch{return refuse}
  }
  return {showOpenDialog:choose,showSaveDialog:place}
}
