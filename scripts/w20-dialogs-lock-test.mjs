import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {documentDialogs} from './w20-dialogs.mjs'

const target={title:'选择 Markdown 导出位置，稍后核对再写入',defaultPath:'文档-v3.md',
  properties:['dontAddToRecent'],filters:[{name:'Markdown',extensions:['md']}]}

/** 只建立一次性的五个空目录并给本次测试传入模拟选框。结束只回收已知空目录，绝不扫描工作区。 */
function sample(t,acceptance='desk'){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-org-'))
  const profile=join(root,'profile'),sample=join(root,'商城研发')
  const created=[root]
  t.after(()=>{for(const folder of created.reverse())rmdirSync(folder)})
  for(const folder of [profile,sample,join(root,'虚构资料'),join(root,'文档导出')]){
    mkdirSync(folder)
    created.push(folder)
  }
  // 模拟的系统选框始终取消，外部调用次数与入口次数可分别观察。
  let calls=0
  const dialog={showOpenDialog:assert.fail,showSaveDialog:async()=>{calls++;return {canceled:true}}}
  const {showSaveDialog:choose}=documentDialogs(dialog,{root,profile,sample,acceptance})
  return {choose,calls:()=>calls}
}

test('文档拒绝观察不解锁，误触在选址前取消，释放后仍由原框处理且跨窗独立',async t=>{
  const a=sample(t),b=sample(t)
  for(const name of ['w20ChoiceCount','w20BlockChoice']){
    const field=Object.getOwnPropertyDescriptor(a.choose,name)
    assert.deepEqual([field.configurable,field.enumerable,field.writable],[false,false,false])
  }
  const release=a.choose.w20BlockChoice()
  assert.throws(()=>a.choose.w20BlockChoice(),/已在核对/)
  assert.equal(a.choose.w20ChoiceCount(),0)
  // 先证实反例只会收紧权限。畸形入参也要统计，不能靠拒绝后检查才发现遗漏。
  for(const intent of [target,null])assert.deepEqual(await a.choose({},intent),{canceled:true})
  assert.deepEqual([a.choose.w20ChoiceCount(),a.calls()],[2,0])
  await b.choose({},target)
  assert.deepEqual([b.choose.w20ChoiceCount(),b.calls()],[1,1])
  release()
  // 旧释放函数若可重复调用，可能在下一次核对期间误开保存框。
  const again=a.choose.w20BlockChoice()
  assert.throws(release,/已结束/)
  await a.choose({},target)
  assert.equal(a.calls(),0)
  again()
  assert.deepEqual(await a.choose({},target),{canceled:true})
  assert.deepEqual([a.choose.w20ChoiceCount(),a.calls()],[4,1])
})

test('个人无 Git 与专用样本不共享选址观察器',t=>{
  for(const role of ['desktext','paper']){
    const {choose}=sample(t,role)
    assert.equal(choose.w20BlockChoice,undefined)
    assert.equal(choose.w20ChoiceCount,undefined)
  }
})
