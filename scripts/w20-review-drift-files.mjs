import {closeSync,fstatSync,lstatSync,openSync,readSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {after,prior} from './auth-proof.mjs'
import {expected,identity} from './w20-project-originals.mjs'

const initial='姓名,房间,电话\n',modified='姓名,电话,房间\n',example=initial+'小禾,,示例号码\n'

/** 固定错误只反映本批文件边界，不能把实际路径、系统错误或原件内容带入外层报告。 */
function requireFile(condition){
  if(!condition)throw Error('REVIEW_DRIFT_FILE')
}

/** 从首启原件签发本批独占核对。只能在原控制器创建的虚构目录核对一个后端约定，不接受任意文件名和替换内容。 */
export function driftFiles(ui){
  const {root,profile,paths,database}=ui
  requireFile(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&
    profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  const home=join(root,'商城研发'),service=join(home,'服务'),front=join(home,'前端')
  const source=join(front,'导出模板.csv'),contract=join(service,'字段约定.csv'),extra=join(front,'空房间号用例.csv')
  // 目录、初始文件和库均须保存原物理身份。补样尚未提供，不能把原先存在的样本认成本轮新增。
  const dirs=[tmpdir(),root,profile,home,front,service],files=[database,source,contract]
  function anchors(){
    requireFile(paths.template===source&&paths.agreement===contract&&ui.database===database&&ui.profile===profile&&ui.root===root)
    return [...dirs.map(path=>identity(path)),...files.map(path=>identity(path,true))]
  }
  const base=anchors(),original=base.at(-1)
  expected(source,prior,base.at(-2))
  expected(contract,initial,original)
  requireFile(!lstatSync(extra,{throwIfNoEntry:false})&&same(anchors(),base))
  let issue,spent=false,changed=false

  /** 补样由正常控制器在首次核验前独占写入。只有首次观察正文时认领，候选完成和冷启只能对照同一份。 */
  function verify(){
    requireFile(issue&&same(anchors(),base))
    expected(source,after,base.at(-2))
    expected(contract,changed?modified:initial,original)
    expected(extra,example,issue)
    requireFile(same(anchors(),base))
  }

  /** 仅当候选已收齐且原服务尚未首次收件，核清原句柄和字节后用一次定位写等长交换两列，失败保留现场。 */
  function edit(){
    requireFile(!spent&&issue)
    spent=true
    verify()
    const fd=openSync(contract,'r+')
    try{
      const before=fstatSync(fd,{bigint:true}),bytes=Buffer.from(initial),next=Buffer.from(modified)
      requireFile(before.isFile()&&before.nlink===1n&&same([before.dev,before.ino,before.birthtimeNs],original))
      requireFile(before.size===BigInt(bytes.length)&&bytes.length===next.length)
      // 不允许通过重建同名文件、切换父目录或增设硬链接换掉原收件；短写不补写，不截断也不自动还原。
      const old=Buffer.alloc(bytes.length)
      requireFile(readSync(fd,old,0,old.length,0)===old.length&&old.equals(bytes)&&same(anchors(),base))
      const current=fstatSync(fd,{bigint:true})
      requireFile(current.nlink===1n&&current.size===before.size&&current.mtimeNs===before.mtimeNs)
      requireFile(writeSync(fd,next,0,next.length,0)===next.length)
      changed=true
    }finally{closeSync(fd)}
    verify()
  }
  return {
    /** 在正式复核首帧仅核对补样与两仓原件，不改动文件，不代发授权。 */
    active(){
      requireFile(!issue&&!spent&&same(anchors(),base))
      issue=identity(extra,true)
      verify()
    },
    edit,
    /** 修改后和冷启时核实用户另存依旧存在，拒绝用旧内容还原或替换新样本。 */
    check(){
      requireFile(spent&&changed)
      verify()
    }
  }
}
