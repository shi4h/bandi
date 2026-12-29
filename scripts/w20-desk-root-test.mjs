import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {checkDeskRoot} from './w20-desk-root.mjs'

/** 只创建本例空目录。结束按后建先移除清理，不递归删除任何文件，也不读取真实用户根和数据库。 */
function sample(t){
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-desk-test-'))
  const dirs=[base]
  t.after(()=>{for(const dir of dirs.reverse())rmdirSync(dir)})
  /** 在自建父根逐级新建并登记空目录，失败时不接管既有同名位置。 */
  function directory(parent,name){
    const child=join(parent,name)
    mkdirSync(child)
    dirs.push(child)
    return child
  }
  const local=directory(base,'local'),release=directory(base,'release')
  /** 按指定虚构根构造控制器的独立环境副本，修改反例字段不影响其他样本或当前进程。 */
  function input(root){
    return {release,root,env:{LOCALAPPDATA:local,TEMP:root,TMP:root,USERPROFILE:root,HOME:root,APPDATA:root}}
  }
  return {local,release,directory,input}
}

test('同名工作区仅接受本轮用户根与独立无调试复跑根，旧版、错批和残留环境均拒绝',t=>{
  const {local,release,directory,input}=sample(t)
  const name='BandiW20Workspace8',old=directory(local,'BandiW20Workspace7')
  const formal=directory(local,name),batch=directory(release,'bandi-w20-c4b0a_8k')
  const smoke=directory(batch,name)
  for(const root of [formal,smoke]){
    checkDeskRoot(input(root))
    for(const key of ['TEMP','TMP','USERPROFILE','HOME','APPDATA']){
      const args=input(root)
      args.env[key]=old
      assert.throws(()=>checkDeskRoot(args),/DESK_ROOT/)
    }
  }
  // 同名目录不能给旧版或少一层、错一层的发布根签发可用资格。
  const older=[old,directory(batch,'BandiW20Workspace7')]
  for(const number of [4,5,6]){
    for(const parent of [local,batch])older.push(directory(parent,'BandiW20Workspace'+number))
  }
  for(const root of [...older,directory(release,name),
    directory(directory(release,'bandi-w20-short'),name),directory(directory(batch,'nested'),name)])
    assert.throws(()=>checkDeskRoot(input(root)),/DESK_ROOT/)
})
