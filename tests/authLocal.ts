import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {checkLocal,executeLocal,prepareLocal,type LocalSpec} from '../desktop/authLocal'
import {directory} from '../desktop/projectIndex'

const name='导出模板.csv',before='姓名,电话,房间',after='姓名,房间,电话'
const body=before+'\n用户备注,保持,原样\n',changed={message:'SOURCE_CHANGED'}

/** 每例只创建本轮商城研发样本，不访问其他业务目录。回收时先撤销方法探针，再复核临时包的物理身份。 */
function fixture(t:TestContext,bytes:string|Buffer=body) {
  const parent=fs.realpathSync.native(tmpdir()),base=fs.mkdtempSync(join(parent,'bandi-auth-local-'))
  const home=join(base,'商城研发'),root=join(home,'前端'),file=join(root,name)
  const origin=directory(base)
  fs.mkdirSync(root,{recursive:true})
  fs.writeFileSync(file,bytes,{flag:'wx'})
  const target={home,root,identity:directory(root).identity}
  t.after(()=>{
    t.mock.restoreAll()
    syncBuiltinESMExports()
    // 临时包只含本例提供的文件，不跟随移走的旧目录或任意业务目录做清理。
    assert.ok(dirname(base)===parent&&directory(base).identity===origin.identity)
    fs.rmSync(base,{recursive:true})
  })
  return {target,base,file}
}

/** 对照读取真实整份字节的摘要，与执行器内部版本算法独立，不能仅凭回执宣告文件正确。 */
function hash(text:string) {
  return createHash('sha256').update(text).digest('hex')
}

test('只交换固定列，正向与反向分别核实整份文件，旧补丁不能重跑',async t=>{
  const {target,file}=fixture(t)
  const probe=t.mock.method(fs,'writeSync')
  syncBuiltinESMExports()
  const spec=prepareLocal(target,'write')
  assert.equal(spec.path,name)
  assert.equal(spec.patch,'@@ -1 +1 @@\n-'+before+'\n+'+after)
  assert.doesNotMatch(JSON.stringify(spec),/用户备注/)
  assert.equal(probe.mock.callCount(),0)
  // 批准前只有预览。执行时只写两个字段的字节，首列、换行和后续备注保持原样。
  const result=await executeLocal(target,spec)
  assert.equal(result.status,'succeeded')
  assert.equal(result.started,true)
  assert.equal(result.stamp,spec.stamp)
  assert.deepEqual([result.before,result.after],[hash(body),hash(body.replace(before,after))])
  assert.notEqual(result.version,spec.version)
  assert.equal(fs.readFileSync(file,'utf8'),body.replace(before,after))
  const args=probe.mock.calls[0].arguments as unknown as [number,Buffer,number,number,number]
  assert.deepEqual([args[1].toString(),args[3],args[4]],['房间,电话',Buffer.byteLength('房间,电话'),Buffer.byteLength('姓名,')])
  // 以落库再取出的普通对象准备反向预览，正向许可不能复用，也不能提前执行撤销。
  assert.equal((await executeLocal(target,spec)).status,'expired')
  const reverse=prepareLocal(target,'undo',JSON.parse(JSON.stringify({spec,result})))
  assert.equal(reverse.patch,'@@ -1 +1 @@\n-'+after+'\n+'+before)
  assert.equal(reverse.version,result.version)
  assert.equal(probe.mock.callCount(),1)
  const restored=await executeLocal(target,reverse)
  assert.equal(restored.status,'succeeded')
  assert.equal(restored.after,result.before)
  assert.notEqual(restored.stamp,result.stamp)
  assert.ok(Date.parse(result.startedAt)<=Date.parse(result.finishedAt))
  assert.ok(Date.parse(result.finishedAt)<=Date.parse(restored.startedAt))
  assert.ok(Date.parse(restored.startedAt)<=Date.parse(restored.finishedAt))
  assert.equal(fs.readFileSync(file,'utf8'),body)
  // 相同内容也已经是另一版本。原正向和反向旧入口均不再写入。
  assert.equal((await executeLocal(target,reverse)).status,'expired')
  assert.equal((await executeLocal(target,spec)).status,'expired')
  assert.equal(probe.mock.callCount(),2)
})

for (const text of ['\uFEFF'+before+'\r\n原先新增, 备注 ,保留\r\n',before+'\r记录,原样,保留',before]) {
  test('首行修改保留换行、字节序标记和用户行，输入字节数 '+Buffer.byteLength(text),async t=>{
    const {target,file}=fixture(t,text)
    const spec=prepareLocal(target,'write')
    const result=await executeLocal(target,spec)
    assert.equal(result.status,'succeeded')
    assert.deepEqual(fs.readFileSync(file),Buffer.from(text.replace(before,after)))
    const undo=prepareLocal(target,'undo',{spec,result})
    assert.equal((await executeLocal(target,undo)).status,'succeeded')
    assert.deepEqual(fs.readFileSync(file),Buffer.from(text))
  })
}

test('其他行在批准前、已写后或反向待批期间发生变化都阻止旧动作',async t=>{
  const {target,file}=fixture(t)
  const initial=prepareLocal(target,'write')
  fs.appendFileSync(file,'批准前,补充,记录\n')
  assert.throws(()=>checkLocal(target,initial),changed)
  const expired=await executeLocal(target,initial)
  assert.deepEqual([expired.status,expired.started],['expired',false])
  // 新申请可基于用户刚编辑的文件发起。缺失、未知、串用或损坏的原结果均无权申请自动反向。
  const spec=prepareLocal(target,'write')
  const result=await executeLocal(target,spec)
  assert.equal(result.status,'succeeded')
  assert.throws(()=>prepareLocal(target,'undo'),changed)
  assert.throws(()=>prepareLocal(target,'undo',{spec:initial,result}),changed)
  assert.throws(()=>prepareLocal(target,'undo',{spec,result:{...result,status:'unknown'}}),changed)
  assert.throws(()=>prepareLocal(target,'undo',{spec,result:{...result,after:spec.before}}),changed)
  assert.throws(()=>prepareLocal(target,'undo',{spec,result:{...result,startedAt:'无有效起点'}}),changed)
  const reverse=prepareLocal(target,'undo',{spec,result})
  // 同一处首行仍然可以反向替换，但新增的用户行使整份原有凭据作废。
  fs.appendFileSync(file,'批准后,另存,记录\n')
  const user=fs.readFileSync(file)
  assert.throws(()=>prepareLocal(target,'undo',{spec,result}),changed)
  assert.equal((await executeLocal(target,reverse)).status,'expired')
  assert.deepEqual(fs.readFileSync(file),user)
})

test('目录、文件和链接同名替换均拒绝，不能通过手填另一根或其他文件扩大作用范围',async t=>{
  const {target,base,file}=fixture(t)
  const spec=prepareLocal(target,'write'),copy=join(base,'另一份.csv')
  fs.renameSync(file,copy)
  fs.linkSync(copy,file)
  assert.throws(()=>checkLocal(target,spec),changed)
  fs.unlinkSync(file)
  fs.writeFileSync(file,body)
  assert.equal((await executeLocal(target,spec)).status,'expired')
  // 目录链接指向本例另一份虚构材料。原对象就算内容相同也不能通过新入口重新命中。
  const next=prepareLocal(target,'write'),moved=join(base,'移开')
  fs.renameSync(target.root,moved)
  fs.symlinkSync(moved,target.root,'junction')
  try {assert.equal((await executeLocal(target,next)).status,'expired')}
  finally {fs.unlinkSync(target.root)}
  fs.mkdirSync(target.root)
  fs.writeFileSync(file,body)
  assert.throws(()=>prepareLocal(target,'write'),changed)
  assert.throws(()=>prepareLocal({...target,root:moved,identity:directory(moved).identity},'write'),changed)
  assert.equal(fs.readFileSync(join(moved,name),'utf8'),body)
  assert.equal(fs.readFileSync(file,'utf8'),body)
})

test('拒绝非固定表头、超限、二进制及无法确认编码的样本',t=>{
  const {target,file}=fixture(t)
  for (const invalid of [before+',其他列\n',before+'末尾文本',before+'\n\0',Buffer.from([255,254]),Buffer.alloc(1048577)]) {
    fs.writeFileSync(file,invalid)
    assert.throws(()=>prepareLocal(target,'write'),changed)
    assert.throws(()=>prepareLocal(target,'command'),changed)
  }
})

test('固定 Electron 检查器仅按当前首行返回真实退出码，未继承环境或修改文件',async t=>{
  const {target,file}=fixture(t)
  const probe=t.mock.method(childProcess,'spawn')
  syncBuiltinESMExports()
  const testBefore=prepareLocal(target,'command')
  assert.equal(testBefore.program,process.execPath)
  assert.equal(probe.mock.callCount(),0)
  // 首次检查真实失败，不能把进程退出或成功授权等同于测试通过。
  const failure=await executeLocal(target,testBefore)
  assert.deepEqual([failure.status,failure.exitCode,failure.output,failure.started],['failed',1,'字段顺序不符',true])
  assert.equal(failure.version,testBefore.version)
  assert.equal(fs.readFileSync(file,'utf8'),body)
  const written=await executeLocal(target,prepareLocal(target,'write'))
  assert.equal((await executeLocal(target,testBefore)).started,false)
  // 以修改后的确切版本独立申请检查，旧请求回放未触发第二次启动。
  assert.equal(probe.mock.callCount(),1)
  const testAfter=prepareLocal(target,'command')
  const passed=await executeLocal(target,testAfter)
  assert.deepEqual([passed.status,passed.exitCode,passed.output,passed.started],['succeeded',0,'字段顺序正确',true])
  assert.equal(passed.version,written.version)
  assert.equal(passed.before,written.after)
  assert.equal(passed.after,written.after)
  assert.equal(probe.mock.callCount(),2)
  // 对照真正的进程入参。命令参数里没有用户原文、路径参数、动态脚本或备用程序。
  const [program,args,options]=probe.mock.calls[1].arguments as unknown as [string,string[],childProcess.SpawnOptions]
  assert.equal(program,process.execPath)
  assert.deepEqual(args,testAfter.args)
  assert.equal(options.shell,false)
  assert.equal(options.cwd,target.root)
  assert.deepEqual(options.env,{ELECTRON_RUN_AS_NODE:'1'})
  assert.doesNotMatch(JSON.stringify([args,passed]),/用户备注|保持,原样/)
})

test('篡改命令、目录、参数、版本或补丁时，执行层绝不调用程序或写系统接口',async t=>{
  const {target,file}=fixture(t)
  const command=prepareLocal(target,'command'),write=prepareLocal(target,'write')
  const spawn=t.mock.method(childProcess,'spawn'),put=t.mock.method(fs,'writeSync')
  syncBuiltinESMExports()
  const commands:LocalSpec[]=[{...command,program:'其他程序'},{...command,cwd:target.home},
    {...command,args:[...command.args,'额外参数']},{...command,impact:'其他影响'},{...command,path:'另一个.csv'}]
  const writes=[{...write,patch:write.patch+' '},{...write,stamp:command.stamp},{...write,version:''},{...write,path:'../'+name}]
  for (const invalid of [...commands,...writes]) {
    assert.throws(()=>checkLocal(target,invalid),changed)
    const result=await executeLocal(target,invalid)
    assert.deepEqual([result.status,result.started],['expired',false])
  }
  assert.equal(spawn.mock.callCount(),0)
  assert.equal(put.mock.callCount(),0)
  assert.equal(fs.readFileSync(file,'utf8'),body)
})

test('实际字节已写但同步回执丢失时保留待核实，不重发或自动撤销',async t=>{
  const {target,file}=fixture(t)
  const spec=prepareLocal(target,'write')
  const put=t.mock.method(fs,'writeSync')
  t.mock.method(fs,'fsyncSync',()=>{throw Error('模拟失去回执')})
  syncBuiltinESMExports()
  const result=await executeLocal(target,spec)
  assert.deepEqual([result.status,result.started,result.after],['unknown',true,''])
  assert.equal(put.mock.callCount(),1)
  assert.equal(fs.readFileSync(file,'utf8'),body.replace(before,after))
  assert.throws(()=>prepareLocal(target,'undo',{spec,result}),changed)
  assert.equal((await executeLocal(target,spec)).started,false)
  assert.equal(put.mock.callCount(),1)
})

test('子程序启动后目标另有编辑，不能把输入旧版的真实退出码用作新版的通过证据',async t=>{
  const {target,file}=fixture(t,body.replace(before,after))
  const spec=prepareLocal(target,'command')
  const pending=executeLocal(target,spec)
  fs.appendFileSync(file,'运行时,补充,记录\n')
  const result=await pending
  assert.deepEqual([result.status,result.exitCode,result.started,result.version],['unknown',0,true,''])
  assert.match(result.output,/字段顺序正确.*待核实/)
  assert.match(fs.readFileSync(file,'utf8'),/运行时,补充,记录/)
})

test('执行前最后一次核对发现程序身份变化，不使用同名程序继续检查',async t=>{
  const {target}=fixture(t)
  const spec=prepareLocal(target,'command'),stat=fs.lstatSync
  const spawn=t.mock.method(childProcess,'spawn')
  let inspected=0
  // 仅在内存更改第二次查询返回的元数据，不改装或替换 Electron 本体。
  t.mock.method(fs,'lstatSync',(path:fs.PathLike,options?:fs.StatSyncOptions)=>{
    const info=stat(path,options)
    if (path===process.execPath&&info&&'ctimeNs' in info&&++inspected===2) info.ctimeNs+=1n
    return info
  })
  syncBuiltinESMExports()
  const result=await executeLocal(target,spec)
  assert.deepEqual([result.status,result.started,inspected,spawn.mock.callCount()],['expired',false,2,0])
})

test('取得写句柄后用户新增一行，已审批文件不能写入',async t=>{
  const {target,file}=fixture(t)
  const spec=prepareLocal(target,'write'),open=fs.openSync
  const extra='同时编辑,保持,原样\n'
  // 在本次成功打开可写句柄后插入编辑，验证执行层不能只依赖上层预检时的原件。
  t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
    const fd=open(...args)
    if (args[1]==='r+') fs.appendFileSync(file,extra)
    return fd
  })
  syncBuiltinESMExports()
  const result=await executeLocal(target,spec)
  assert.deepEqual([result.status,result.started],['expired',false])
  assert.equal(fs.readFileSync(file,'utf8'),body+extra)
})

test('底层只写出部分字节时保留不明，不能补写、回滚或发起反向授权',async t=>{
  const {target,file}=fixture(t)
  const spec=prepareLocal(target,'write'),write=fs.writeSync
  // 只向这份全新样本写入首个字段，留下可见的实际中间态证明没有自动修正。
  const probe=t.mock.method(fs,'writeSync',(fd:number,buffer:Buffer,offset:number,_length:number,position:number)=>
    write(fd,buffer,offset,Buffer.byteLength('房间'),position))
  syncBuiltinESMExports()
  const result=await executeLocal(target,spec)
  assert.deepEqual([result.status,result.started,probe.mock.callCount()],['unknown',true,1])
  assert.equal(fs.readFileSync(file,'utf8'),body.replace(before,'姓名,房间,房间'))
  assert.throws(()=>prepareLocal(target,'undo',{spec,result}),changed)
})
