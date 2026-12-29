import {lstatSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,isAbsolute,join,resolve} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {identity} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'

/** 只验控制器传入的七个路径字段，不访问所指位置。此前仅判非空或单一环回名，会把离线、漂移及缺件误当实传。 */
function eligible(runtime){
  if(!runtime||runtime!==process.env.BANDI_CODEX_RUNTIME||offlineRuntime(runtime))return false
  try{
    const input=JSON.parse(runtime),keys=['home','python','cli','node','repo','binary','scratch']
    if(Object.keys(input).length!==keys.length||!keys.every(k=>typeof input[k]==='string'&&isAbsolute(input[k])))return false
    // 均由 win_accept 的普通问答分支签发。文档选框目录及队列项目目录是独立工作区资料，不作为临时区。
    return /^bandi-questions-[a-z0-9_]{8}$/.test(basename(input.scratch))&&
      !/^bandi-(?:w20-loop|drift)-[a-z0-9_]{8}$/i.test(basename(resolve(input.home)))
  }catch{return false}
}

/** 为指定实装场景固定新批次和空截图目录，返回重复检查物理原件的函数。错误只报所属驱动短码，不回显本机路径。 */
export function expiryGuard(expected,{mode,stage,runtime,output}){
  const prefix=expected==='queue-expire'?'QUEUE_EXPIRE_':expected==='doc-expire'?'DOC_EXPIRE_':
    expected==='export-expire'?'EXPORT_EXPIRE_':''
  if(!prefix||expected!==mode||process.env.BANDI_W20_CANDIDATE!=='1'||stage!=='installed'||
    process.env.BANDI_WIN_ACCEPTANCE!==stage)throw Error(prefix+'MODE')
  if(!eligible(runtime))throw Error(prefix+'RUNTIME')
  // 父根只允许刚创建的本轮候选批次。原件检查不读取旧工作区、回执或个人配置。
  const root=tmpdir()
  if(!/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))||output!==join(root,'shots'))throw Error(prefix+'ROOT')
  const ids=()=>[identity(root),identity(output)]
  let initial,used
  try{
    initial=ids()
    // 旧批发生失败时也可能只留下其中一份证明。不能先产生新计量，再发现无法独占写入。
    const names=['workspace-w20.json','.w20-created','queue-expire-proof.json','doc-expire-proof.json','export-expire-proof.json','org-expire-proof.json']
    used=names.some(name=>lstatSync(join(root,name),{throwIfNoEntry:false}))||readdirSync(output).length
  }catch{throw Error(prefix+'ROOT')}
  if(used)throw Error(prefix+'USED')
  // 窗口启动期间工作区会自然产生标志和截图，此后只核对同一根与截图目录，不再要求它们为空。
  return ()=>{
    try{if(tmpdir()===root&&same(ids(),initial))return}
    catch{/* 目录已不可核实，统一返回脱敏短码。 */}
    throw Error(prefix+'IDENTITY')
  }
}
