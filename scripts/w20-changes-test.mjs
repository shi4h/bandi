import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {after,prior} from './auth-proof.mjs'
import {changes} from './w20-changes.mjs'
import {bindEdits} from './w20-delivery-approval.mjs'
import {identity} from './w20-project-originals.mjs'

const edit='后续,使用者,编辑\n',contract='姓名,房间,电话\n'

/** 每个反例只在本例独占根创建短文字。数据库位置只是用于核对文件身份的占位文本，不启动服务或访问已有库。 */
function fixture(t){
  const parent=fs.realpathSync.native(tmpdir())
  const root=fs.mkdtempSync(join(parent,'bandi-org-')),original=identity(root)
  t.after(()=>{
    assert.ok(parent===dirname(root))
    assert.deepEqual(identity(root),original)
    fs.rmSync(root,{recursive:true})
  })
  const profile=join(root,'profile'),home=join(root,'商城研发'),front=join(home,'前端'),service=join(home,'服务')
  for(const path of [profile,home,front,service])fs.mkdirSync(path)
  const template=join(front,'导出模板.csv'),agreement=join(service,'字段约定.csv'),database=join(profile,'bandi-p3-review.sqlite')
  // 每个目的地必须未占用。只返回本轮位置，不接受外部路径参数。
  for(const [path,text] of [[template,prior],[agreement,contract],[database,'本例仅核对物理文件身份']])
    fs.writeFileSync(path,text,{flag:'wx'})
  const ui={root,profile,database,paths:{template,agreement},projectDelivery:true}
  return {root,template,agreement,database,front,ui}
}

test('两次固定行只能分别出现在原写前、原写后，保留原备注及服务约定',t=>{
  const {template,agreement,ui}=fixture(t),start=identity(template,true)
  const amend=bindEdits(ui)
  amend()
  assert.equal(fs.readFileSync(template,'utf8'),prior+edit)
  assert.throws(amend)
  // 只在本例模拟已完成表头替换；本地测试不生成操作或授权回执。
  fs.writeFileSync(template,after+edit)
  amend()
  assert.throws(amend)
  assert.deepEqual(identity(template,true),start)
  assert.equal(fs.readFileSync(template,'utf8'),after+edit+edit)
  assert.equal(fs.readFileSync(agreement,'utf8'),contract)
})

for(const file of ['template','agreement','database']){
  test(file+' 绑后同名换件或新添硬链接拒绝写入',t=>{
    for(const link of [false,true]){
      const data=fixture(t),path=data[file],other=join(data.root,'本例副本'),amend=bindEdits(data.ui)
      if(link)fs.linkSync(path,other)
      else{
        fs.renameSync(path,other)
        fs.copyFileSync(other,path,fs.constants.COPYFILE_EXCL)
      }
      assert.throws(amend)
      assert.equal(fs.readFileSync(data.template,'utf8'),prior)
    }
  })
}

test('目录被替换、内容同长变化、入口改指向均拒绝，不影响实际保留的原件',t=>{
  const data=fixture(t),amend=bindEdits(data.ui)
  const other=join(data.root,'原前端')
  fs.renameSync(data.front,other)
  fs.mkdirSync(data.front)
  fs.renameSync(join(other,'导出模板.csv'),data.template)
  assert.throws(amend)
  // 仅保留同名或同一文件号都不足以证明原件没有变化。
  const changed=fixture(t),write=bindEdits(changed.ui)
  fs.writeFileSync(changed.agreement,contract.replace('姓名','别名'))
  assert.throws(write)
  const swapped=fixture(t),apply=bindEdits(swapped.ui)
  swapped.ui.paths.template=swapped.agreement
  assert.throws(apply)
  for(const row of [data,changed,swapped])assert.equal(fs.readFileSync(row.template,'utf8'),prior)
})

for(const kind of ['缺失','替换','多链接']){
  test('在写前核验通过、打开句柄时原件'+kind+'，不得新建原位置或改变替身',t=>{
    const {root,template,ui}=fixture(t),amend=bindEdits(ui),other=join(root,'编辑前')
    const open=fs.openSync
    let triggered=0
    // 仅在本测试进程拦截首次以 r+ 打开本例模板。普通读、其他路径及实际打开均调用原有文件接口。
    fs.openSync=(path,flags,...options)=>{
      if(path===template&&flags==='r+'){
        triggered++
        if(kind==='多链接')fs.linkSync(template,other)
        else{
          fs.renameSync(template,other)
          if(kind==='替换')fs.writeFileSync(template,prior,{flag:'wx'})
        }
      }
      return open(path,flags,...options)
    }
    syncBuiltinESMExports()
    try{assert.throws(amend)}
    finally{
      fs.openSync=open
      syncBuiltinESMExports()
    }
    // 同名普通文件即使字节完全相同，也不能因检查通过而接替原件。
    assert.equal(triggered,1)
    assert.equal(fs.readFileSync(other,'utf8'),prior)
    if(kind==='缺失')assert.ok(!fs.existsSync(template))
    else assert.equal(fs.readFileSync(template,'utf8'),prior)
  })
}

test('合成模式或未提供运行时不能开启实传驱动',async t=>{
  const listen=t.mock.fn(()=>{throw Error('不应开启管道')})
  for(const mode of ['w20-drift','w20-block-undo','w20-changes'])
    await assert.rejects(changes({mode,listen}),assert.AssertionError)
  assert.equal(listen.mock.callCount(),0)
})
