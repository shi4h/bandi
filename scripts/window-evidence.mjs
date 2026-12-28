import assert from 'node:assert/strict'
import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative,resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {fileDigest} from './win-msi-files.mjs'
import {checkImage,safeJson} from './win-report.mjs'

// 只接受仓内登记的报告名。复测不能通过命令行或回执中的字段指定归档路径。
const folders=new Map([
  ['核验结果','p3-file'],['窗口与撤权','p3-file'],['三组决定','p3-auth'],['失效与重开','p3-auth'],
  ['版本与交付','p3-review'],['变化与重开','p3-review'],['双引擎预检','p3-dual'],['退出与恢复','p4-recovery']
])

/** 按实际样本核对本轮每个文件和尺寸。漏图、重复取图或未登记文件都不能借助上轮截图过关。 */
function inspect(output,rows) {
  const files=new Set()
  for(const {宽度:width,截图:names} of rows){
    assert.ok([1024,1280,1440].includes(width)&&Array.isArray(names))
    // 一个界面状态只对应一张本档截图。尺寸由文件头验证，文件名只用来核对当前档和排除路径。
    for(const name of names){
      assert.match(name,/^[\p{Script=Han}-]+-(?:1440|1280|1024)\.png$/u)
      assert.ok(!files.has(name)&&name.endsWith('-'+width+'.png'))
      checkImage(join(output,name),width)
      files.add(name)
    }
  }
  // 旧断言会在发现额外文件时打印陌生文件名。保持完全相同的集合要求，失败仅报告类别，禁止归档与释放。
  if(!isDeepStrictEqual(new Set(readdirSync(output)),files))throw Error('截图目录与核验清单不符')
  return [...files]
}

/** 只有显式归档才写仓库。整批检查重名后独占创建，报告最后落盘，防止半批截图被误认作完整记录。 */
function archive({output,dest,files,name,json}) {
  const parent=resolve('docs/evidence')
  if(relative(parent,realpathSync.native(parent)))throw Error('证据父目录被重定向')
  if(!lstatSync(dest,{throwIfNoEntry:false}))mkdirSync(dest)
  if(!lstatSync(dest).isDirectory()||relative(dest,realpathSync.native(dest)))throw Error('证据目录被重定向')
  // 以往实窗脚本会覆盖当天之前的原图。即使报告名未冲突，也要逐个检查共用目录里的图片。
  for(const file of [...files,name+'.json'])
    if(lstatSync(join(dest,file),{throwIfNoEntry:false}))throw Error('已有同名实测证据，已停止归档')
  for(const file of files)copyFileSync(join(output,file),join(dest,file),constants.COPYFILE_EXCL)
  writeFileSync(join(dest,name+'.json'),json,{flag:'wx'})
}

/** 各类实窗只接收自己的新建截图目录。保留原物理身份，避免同名目录换过后误归档或删除他人的文件。 */
function temporaryOutput() {
  const output=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-proof-'))
  const info=lstatSync(output,{bigint:true})

  /** 按设备与文件号核实仍是当前新建的目录。临时位置已被替换时既不能发布，也不能清理。 */
  function owned(){
    const now=lstatSync(output,{bigint:true})
    if(!now.isDirectory()||now.dev!==info.dev||now.ino!==info.ino||now.birthtimeNs!==info.birthtimeNs||
      relative(output,realpathSync.native(output)))
      throw Error('本轮截图位置变化')
  }

  /** 只释放上层已核实的文件清单，目标永远是本次创建的目录，不接收归档路径。 */
  function discard(files){
    owned()
    for(const file of files)unlinkSync(join(output,file))
    rmdirSync(output)
  }
  return {output,owned,discard}
}

/** 为实窗安装包准备独立截图区。首次核对原件后可对照指定的发布副本，释放仅限原临时区。 */
export function trialShots() {
  const {output,owned,discard}=temporaryOutput()
  let accepted

  /** 先沿用各档尺寸和目录清单检查，再逐件复用验包器的文件身份与字节核对，返回按文件名索引的摘要。 */
  function snapshot(folder,rows) {
    const files=inspect(folder,rows)
    return new Map(files.map(file=>[file,fileDigest(join(folder,file))]))
  }

  /** names 是实窗驱动给出的文件名，按原宽度和完整集合核对，返回独立的逐图摘要。target 仅供只读对照。 */
  function verify(names,target) {
    owned()
    if(!Array.isArray(names)||!names.length)throw Error('实窗截图清单缺失')
    // 发布方必须先核原件，且只能再向独立目录取证。否则会把临时区本身认作已发布副本，随后误删。
    if(target!==undefined) {
      if(!accepted)throw Error('需要在复制前首次核验原图')
      if(!relative(output,target)||!lstatSync(target).isDirectory()||relative(target,realpathSync.native(target)))
        throw Error('截图目标应为独立的普通目录')
    }
    const rows=names.map(name=>({宽度:Number(/-(\d+)\.png$/.exec(name)?.[1]),截图:[name]}))
    // 旧检查只比尺寸，等长替换或两处同步更新都能沿用旧图名。基准只在首次完整检查后写入，复检失败也不更新。
    const current=snapshot(output,rows)
    if(!accepted)accepted=current
    if(!isDeepStrictEqual(current,accepted))throw Error('原截图内容已变化')
    // 目标与首次原件比较，不信任复制后的临时文件。副本只参与只读比对，不能传给清理逻辑。
    if(target!==undefined&&!isDeepStrictEqual(snapshot(target,rows),accepted))throw Error('目标截图内容与首次核验不符')
    // 仅复制文件名和原始字节摘要供离线复核。后续调用者不能通过修改报告来改变基准。
    return Object.fromEntries([...accepted].map(([name,info])=>[name,info.sha256]))
  }

  /** 首次比对前不得释放。核对仍是同一批原图后才逐件移除，任何异常都保留现场。 */
  function release(names) {
    if(!accepted)throw Error('实窗截图未经首次核验')
    verify(names)
    discard(accepted.keys())
  }
  return {output,verify,release}
}

/** 为指定实窗报告分配一次性输出目录。默认只核验，本次全部通过且显式指定 --report 时才追加证据。 */
export function windowEvidence(name,publish=process.argv.includes('--report')) {
  if(!folders.has(name)||typeof publish!=='boolean')throw Error('未知实窗报告')
  const dest=resolve('docs/evidence',folders.get(name))
  const {output,owned,discard}=temporaryOutput()

  /** 用完整业务报告和对应各档样本完成核验。仅无截图的窗口撤权试验允许空清单。 */
  function finish(report,rows){
    owned()
    const files=inspect(output,rows)
    assert.equal(files.length===0,name==='窗口与撤权')
    const json=safeJson(report)
    // 复用安装包报告的脱敏规则，另排除历史演练路径和可定位副窗的文字。
    assert.doesNotMatch(json,/Users|虚构副窗独立编辑/i)
    if(publish)archive({output,dest,files,name,json})
    // 只逐件释放本轮验证过的图像。遇到额外文件保留现场，不递归处理其他临时目录。
    discard(files)
    return files.length
  }

  return {output,finish}
}
