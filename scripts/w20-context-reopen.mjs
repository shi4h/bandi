import assert from 'node:assert/strict'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const sessions=new WeakMap()

/** 同名替换或根重定向都不能作为同库重开。只比对脚本持有的临时根、数据库与本批计量文件的物理身份。 */
function originals({root,profile,database}) {
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&dirname(root)===realpathSync.native(tmpdir()))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  const meter=join(profile,'meter.jsonl')
  const ids=[root,profile,database,meter].map((path,i)=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(realpathSync.native(path)===path&&info.ino>0n)
    assert.ok(i<2?info.isDirectory():info.isFile()&&info.nlink===1n)
    if(i===3)assert.ok(info.size>0n&&info.size<65536n)
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  })
  return {id:ids.join('|'),ledger:readFileSync(meter)}
}

/** 首窗通过后仅留本次内存中的模拟题及其原答复供逐字复核，拒绝用其他进程、本轮另一组或上轮旧报告顶替。 */
export function remember(ui,mode,items) {
  assert.ok(!sessions.has(ui.app)&&['org','memory'].includes(mode)&&items.length===4)
  sessions.set(ui.app,{...originals(ui),mode,items})
}

/** 必须由原控制器确认退出并认领同一工作区，检查函数仅查看重开证据，不发起验证、不代点发送或关闭应用。 */
export async function recovered({ui,app},mode,inspect) {
  const saved=sessions.get(ui.app)
  sessions.delete(ui.app)
  assert.ok(saved?.mode===mode&&app!==ui.app&&app.process()!==ui.child)
  confirmTrialExit(ui.child)
  /** 同一计量文件在重开前后须逐字相同，零新增只说明本机没有额外的请求计量。 */
  function unchanged(){
    const check=originals(ui)
    assert.ok(check.id===saved.id&&check.ledger.equals(saved.ledger))
  }
  unchanged()
  const page=await app.firstWindow(),watch=watchMainWindow({app,page}),errors=[]
  try {
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(12000)
    assert.ok(await app.evaluate(({app},profile)=>app.isPackaged&&app.getPath('userData')===profile&&
      app.getPath('sessionData')===profile,ui.profile))
    const result=await inspect({page,app,database:ui.database,items:saved.items})
    unchanged()
    assert.equal(errors.length,0)
    return {同库重开:true,计量新增:0,新增窗口:watch.check(),...result}
  }finally{watch.end()}
}
