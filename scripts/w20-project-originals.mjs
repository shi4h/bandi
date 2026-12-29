import assert from 'node:assert/strict'
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,prior} from './auth-proof.mjs'

const template='导出模板.csv',agreement='字段约定.csv',supplement='空房间号用例.csv'
const fields='姓名,房间,电话\n',example=fields+'小禾,,示例号码\n'

/** 记录控制器实际创建的目录或普通单链接文件，拒绝同名换件、祖先重定向及复用旧工作树。仅在内存比较物理标记。 */
export function identity(path,file=false) {
  const stat=lstatSync(path,{bigint:true})
  assert.ok(realpathSync.native(path)===path&&stat.ino>0n&&(file?stat.isFile()&&stat.nlink===1n:stat.isDirectory()))
  return [stat.dev,stat.ino,stat.birthtimeNs]
}

/** 在固定位置核对首绑身份和预期原文。仅读已核准的短样本，失败不在断言中输出原文或文件身份。 */
export function expected(path,text,stamp) {
  // 目录核对后仍可能换件。临时重取身份当作基准会误读替身，须在读取前把打开的句柄与原件对照。
  assert.ok(isDeepStrictEqual(identity(path,true),stamp))
  const fd=openSync(path,'r')
  try {
    const stat=fstatSync(fd,{bigint:true})
    const required=Buffer.from(text)
    assert.ok(stat.isFile()&&stat.nlink===1n&&stat.size===BigInt(required.length))
    assert.ok(isDeepStrictEqual([stat.dev,stat.ino,stat.birthtimeNs],stamp))
    // 初查长度后仍可能被追加。只读预期字节，短读、内容不同和读取中长度或链接变化都拒绝。
    const bytes=Buffer.alloc(required.length)
    assert.ok(readSync(fd,bytes,0,bytes.length,0)===bytes.length&&bytes.equals(required))
    const end=fstatSync(fd,{bigint:true})
    assert.ok(end.size===stat.size&&end.nlink===1n&&end.mtimeNs===stat.mtimeNs)
  } finally {closeSync(fd)}
  assert.ok(isDeepStrictEqual(identity(path,true),stamp))
}

/** 共用双仓及补样文件的物理核对。开发前只允许新工作区，已结算路径额外固定本轮交付库，不在此读取业务数据。 */
function bind(scope,settled) {
  const {root,profile}=scope,home=join(root,'商城研发')
  const front=join(home,'前端'),service=join(home,'服务'),extra=join(front,supplement)
  const source=join(front,template),contract=join(service,agreement)
  const database=join(profile,'bandi-p3-review.sqlite')
  assert.ok(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile'))
  /** 每次只检查首次核定的固定位置。若原件移走且入口路径跟着改，沿用可变路径会让同一文件号在别处冒用许可。 */
  function anchors() {
    assert.ok(scope.root===root&&scope.profile===profile)
    assert.ok(scope.paths?.template===source&&scope.paths.agreement===contract)
    if(settled)assert.ok(scope.projectDelivery===true&&scope.database===database)
    else assert.ok(scope.freshDesk===true)
    // 原独立窗口在首版完成后才取得补样入口。必须在原交付库核权，不能用另一份同名数据库接替。
    return {dirs:[root,profile,home,front,service].map(dir=>identity(dir)),
      template:identity(source,true),agreement:identity(contract,true),database:settled?identity(database,true):null}
  }
  const base=anchors()
  let provided=false,issue
  /** 已结算入口或补样完成后只核对后态。错误的状态参数不能把非空字符串或历史回滚误当成写入证明。 */
  function check(written=settled) {
    assert.ok(typeof written==='boolean'&&(written||!settled&&!provided))
    assert.ok(isDeepStrictEqual(anchors(),base))
    expected(source,written?after:prior,base.template)
    expected(contract,fields,base.agreement)
    if(provided){
      // 补样由首次独占写入的句柄签发身份，不得将外部放入的同名样本当成本次成果。
      expected(extra,example,issue)
    }else assert.ok(!lstatSync(extra,{throwIfNoEntry:false}))
    assert.ok(isDeepStrictEqual(anchors(),base))
  }
  check()
  /** 只响应服务核准的本人补样动作。固定内容独占新建，写出失败保留现场，不覆盖、不删除、不重试。 */
  function provide() {
    assert.ok(!provided)
    check(true)
    const fd=openSync(extra,'wx')
    try {
      const stat=fstatSync(fd,{bigint:true})
      assert.ok(stat.isFile()&&stat.nlink===1n&&stat.size===0n)
      issue=[stat.dev,stat.ino,stat.birthtimeNs]
      // 新文件和两仓仍在最初位置才允许写入，后续复查继续使用此句柄的身份。
      assert.ok(isDeepStrictEqual(identity(extra,true),issue))
      assert.ok(isDeepStrictEqual(anchors(),base))
      writeFileSync(fd,example)
    } finally {closeSync(fd)}
    provided=true
    check(true)
  }
  return {check,provide}
}

/** 首启工作区在开窗前核对模板原文。只认控制器的首启标志，库的开立检查和实际写入许可仍由原入口决定。 */
export function bindOriginals(scope) {
  return bind(scope,false)
}

/** 独立手动交付在首版结算后核对。仅提供后态检查和独占补样，调用方仍须先核准实窗和实际退回决定。 */
export function bindWritten(ui) {
  const originals=bind(ui,true)
  return {check:()=>originals.check(true),provide:originals.provide}
}
