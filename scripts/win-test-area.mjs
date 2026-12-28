import {lstatSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {freshTrial} from './win-trial-scope.mjs'

/** 测试只能指定用途。由本函数创建全新占位目录或实窗夹具，返回本次样本，并将释放操作绑定到当前测试。 */
export function testArea(t,kind) {
  if(!['msi','screen','org','win-report','trial'].includes(kind))throw Error('测试用途无效')
  const parent=realpathSync.native(tmpdir()),prefix='bandi-'+(kind==='trial'?'org':kind)+'-'
  // 过去每次跑清单反例都会遗留占位样本。复用实窗测试的物理身份检查，不搜索或复用历史目录。
  const area=kind==='trial'?freshTrial():{root:mkdtempSync(join(parent,prefix))}
  const {root}=area,created=lstatSync(root,{bigint:true})
  if(dirname(root)!==parent||!basename(root).startsWith(prefix)||!created.isDirectory()||
    realpathSync.native(root)!==root)throw Error('测试创建位置变化')
  // 释放入口不接收任何路径。只处理在本例生成且仍为同一目录的合成样本，目录被换时保留现场。
  t.after(()=>{
    const current=lstatSync(root,{bigint:true})
    if(!current.isDirectory()||current.dev!==created.dev||current.ino!==created.ino||
      current.birthtimeNs!==created.birthtimeNs||realpathSync.native(root)!==root)throw Error('本轮测试位置变化')
    // 物理根已经复查，测试中的硬链接与目录联接也只在本轮目录内部构造。
    rmSync(root,{recursive:true})
  })
  return area
}
