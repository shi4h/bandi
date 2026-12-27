import fs from 'node:fs'
import {win32} from 'node:path'
import {identity,inspect,lookup,parentOf,stamp,timeLeft,type ExportTarget} from './exportTarget'

export type SavedOriginal={
  source:ExportTarget;folder:string;path:string;parent:string;attempted:boolean;held?:ExportTarget
}

/** 备份目录只由本次服务生成的核对号命名。终止后仅提示相对位置，不能据此授权再次读取或覆盖。 */
export function recoveryFolder(exportId:string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(exportId)) throw Error('INVALID_REQUEST')
  return '.bandi-'+exportId
}

/** 每次访问保留区前确认父链。只清理本次新建且确实为空的目录，不遍历或递归处理相邻文件。 */
function checkFolder(saved:SavedOriginal) {
  if (parentOf(saved.source.path)!==saved.source.parent || parentOf(saved.path)!==saved.parent) throw Error()
}

/** 覆盖前先确认同卷支持独占链接。若文件系统或权限不支持，则在原件仍在原位时停止。 */
export function prepareOriginal(source:ExportTarget,exportId:string,stage:{path:string;identity?:string}) {
  const folder=win32.join(win32.dirname(source.path),recoveryFolder(exportId))
  const path=win32.join(folder,'原件.md')
  if (parentOf(source.path)!==source.parent) throw Error('SOURCE_CHANGED')
  fs.mkdirSync(folder,{mode:0o700})
  // 在独占目录中只试用自己的暂存文件。不得以旧文件名试写或覆盖已有目录。
  const saved:SavedOriginal={source,path,folder,parent:parentOf(path),attempted:false}
  try {
    checkFolder(saved)
    const probe=win32.join(folder,'卷检查.tmp')
    fs.linkSync(stage.path,probe)
    if (identity(fs.lstatSync(probe,{bigint:true}))!==stage.identity) throw Error()
    fs.unlinkSync(probe)
    return saved
  } catch {
    // 探针失败前未移动原件，移除空目录即可。身份无法核实时不删除陌生文件。
    closeFolder(saved)
    throw Error('EXPORT_FAILED')
  }
}

/** 直接替换会在末次核对与改名之间覆盖别人的新文件。先保留当下实际占位的原件，再核对是否仍获批准。 */
export function parkOriginal(saved:SavedOriginal,deadline:number) {
  const {source,path,parent}=saved
  checkFolder(saved)
  if (lookup(path)) throw Error('SOURCE_CHANGED')
  timeLeft(deadline)
  // 从此处开始，中断时应去本次核对号对应的目录查找原件，绝不据此自动补写。
  saved.attempted=true
  fs.renameSync(source.path,path)
  try {
    const held=inspect(path,{parent,identity:source.identity},true,deadline)
    // 改名会改变部分文件系统元数据。文件号、长度、最后写入时间及内容摘要仍须匹配原预览。
    if (!held.exists || held.modified!==source.modified || held.size!==source.size || held.digest!==source.digest)
      throw Error('SOURCE_CHANGED')
    saved.held=held
  } catch (error) {
    if (error instanceof Error && error.message==='EXPORT_FAILED') throw error
    throw Error('SOURCE_CHANGED')
  }
}

/** 发布或清理前复查保留区。外部进程可能仍持有旧文件的写句柄，不能删掉其后续修改。 */
export function checkOriginal(saved:SavedOriginal) {
  checkFolder(saved)
  if (!saved.held || stamp(fs.lstatSync(saved.path,{bigint:true}))!==saved.held.stamp)
    throw Error('SOURCE_CHANGED')
}

/** 发布前出错只在原路径仍为空时恢复原件。新文件已占位则保留两份，报告待核实，避免第二次覆盖。 */
export function restoreOriginal(saved:SavedOriginal) {
  if (!saved.attempted) return
  try {
    checkFolder(saved)
    const held=lookup(saved.path)
    if (!held && !saved.held && lookup(saved.source.path)) return
    if (!held || !held.isFile() || held.isSymbolicLink() || held.nlink!==1n) throw Error()
    // 即使刚移走的是同名替身也应原样放回，不对其做正文改写或尝试覆盖后来者。
    fs.linkSync(saved.path,saved.source.path)
    checkFolder(saved)
    const id=identity(held)
    if (identity(fs.lstatSync(saved.source.path,{bigint:true}))!==id ||
        identity(fs.lstatSync(saved.path,{bigint:true}))!==id) throw Error()
    fs.unlinkSync(saved.path)
  } catch {throw Error('OUTCOME_UNKNOWN')}
}

/** 只有新件已在目标位置完成读回，且保留的原件仍与用户批准的版本一致时，才结束替换。 */
export function releaseOriginal(saved:SavedOriginal) {
  checkOriginal(saved)
  fs.unlinkSync(saved.path)
}

/** 空目录清理不改变业务结果，也不让保留的原件或并发新增的其他文件被递归清除。 */
export function closeFolder(saved:SavedOriginal) {
  try {
    checkFolder(saved)
    fs.rmdirSync(saved.folder)
  } catch { /* 残留目录或原件留给用户核实。 */ }
}
