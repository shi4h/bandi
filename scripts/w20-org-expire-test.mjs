import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {testArea} from './win-test-area.mjs'
import {orgExpire,orgExpiryRuntime} from './w20-org-expire.mjs'
import {orgExpiryProof,orgExpiryShots,orgExpiryObservation} from './w20-org-expire-proof.mjs'
import {verify} from './w20-org-expire-panel.mjs'

const mode='org-expire'
const images=['T08-任职首轮勾选-1440.png','T08-任职原页到期-1280.png','T08-任职换规则重验-1024.png']

/** 仅在内存构造两批不同的计量。成功组没有本人发送或第三轮验证，合成组不可进入实传汇总。 */
function sample(local=false){
  const rows=Array.from({length:8},(_,i)=>({用途:'verify',耗时毫秒:i,请求字节:68+i,
    响应字节:123+i,实报Token:local||i%2===0?null:i,费用:null}))
  return {操作:'脚本代点',来源:local?'原生客户端环回合成答复':'真实第三方 Codex',结果:{
    项目:1,同一任职:true,同一面板:true,规则:2,先后选段:['甲','乙'],原文一致:true,首轮默认未勾选:true,
    到期前可点:true,初始剩余毫秒:112000,实际等待毫秒:114100,原位到期:true,旧发送可点:false,
    服务端已失效:true,新核对号:true,换规则后仍勾选:false,换规则后发送可点:false,验证:8,发送点击:0,
    本题:0,本任职记录:0,重看计量新增:0,额外窗口:0,[local?'环回':'实传']:rows,截图:[...images]}}
}

/** 任一项错误时禁止部分回写，避免坏掉的尾笔让前一批四证被错误确认为通过。 */
function reject(data,role=mode){
  let seen=0
  assert.throws(()=>orgExpiryProof(role,data,()=>{seen++}),/^Error: ORG_EXPIRE_[A-Z_]+$/)
  assert.equal(seen,0)
}

test('两批完整实传才逐项入账，原稿、图片档位和计量不能由外层替换',()=>{
  assert.deepEqual(orgExpiryShots,{[mode]:images.map(n=>n.slice(0,-4)).join(' ')})
  const data=sample(),seen=[]
  assert.equal(orgExpiryObservation(mode,data,'installed'),'')
  orgExpiryProof(mode,data,row=>seen.push(row))
  assert.deepEqual(seen,data.结果.实传)
  reject(data,'queue-expire')
  for(const edit of [{来源:'原生客户端环回合成答复'},{操作:'本人点击'},{原题:'模拟标记'}])reject({...data,...edit})
  for(const key of Object.keys(data.结果)){
    const next=sample()
    delete next.结果[key]
    reject(next)
  }
})

test('保留旧版丢失提示、沿用勾选与按钮仍可点的真实观察，禁止作为通过材料',()=>{
  const cases=[
    [{原位到期:false,换规则后仍勾选:true,换规则后发送可点:true},'CARRIED'],
    [{换规则后发送可点:true},'CARRIED'],[{换规则后仍勾选:true},'CARRIED'],
    [{旧发送可点:true},'STALE_ENABLED'],[{原位到期:false},'NO_NOTICE']]
  for(const [edit,name] of cases)for(const local of [false,true]){
    const data=sample(local)
    Object.assign(data.结果,edit)
    assert.equal(orgExpiryObservation(mode,data,local?'stage':'installed'),'ORG_EXPIRE_'+name)
    reject(data)
  }
})

test('过期计时、原任期、原面板、规则顺序、服务撤销和全程零发送逐项独立核对',()=>{
  for(const edit of [{初始剩余毫秒:0},{初始剩余毫秒:120001},{实际等待毫秒:113499},{实际等待毫秒:142001},
    {同一任职:false},{同一面板:false},{先后选段:['甲','甲']},{原文一致:false},{首轮默认未勾选:false},
    {新核对号:false},{服务端已失效:false},{到期前可点:false},{原位到期:1},{旧发送可点:0},{换规则后仍勾选:'否'},
    {发送点击:1},{本任职记录:1},{本题:1},{重看计量新增:1},{额外窗口:1},{验证:4},{截图:images.toReversed()}]){
    const data=sample()
    Object.assign(data.结果,edit)
    reject(data)
  }
})

test('额外、缺笔、非四证和归档夹带身份均拒收，未知费用和用量不能猜',()=>{
  for(const change of [{用途:'ask'},{耗时毫秒:-1},{费用:0},{实报Token:0},{实报Token:0.5},{请求字节:0},
    {响应字节:4194305},{请求字节:65537},{账号:'占位'},{原题:'占位'}]){
    const data=sample()
    Object.assign(data.结果.实传[7],change)
    reject(data)
  }
  const data=sample(),rows=data.结果.实传
  for(const 实传 of [rows.slice(0,-1),[...rows,rows[0]],Array(8)])reject({...data,结果:{...data.结果,实传}})
})

test('纯环回只收空用量，不能把一份失败或预演当成安装后实测',()=>{
  const data=sample(true)
  assert.equal(orgExpiryObservation(mode,data,'stage'),'')
  reject(data)
  assert.throws(()=>orgExpiryObservation(mode,sample(),'stage'),/ORG_EXPIRE_PROOF/)
  data.结果.环回[0].实报Token=1
  assert.throws(()=>orgExpiryObservation(mode,data,'stage'),/ORG_EXPIRE_METER/)
})

/** 只生成虚构的绝对路径字符串。不会读取、遍历或运行任何配置和客户端。 */
function runtime(local=false){
  const keys=['home','python','node','cli','repo','binary']
  const input=Object.fromEntries(keys.map(key=>[key,'X:\\虚构\\'+key]))
  if(local)input.home='X:\\虚构\\bandi-w20-loop-test_001'
  return {...input,scratch:'X:\\虚构\\bandi-questions-test_002'}
}

test('两阶段运行时严格分开，缺失、漂移或占位均不能启动',()=>{
  for(const stage of ['stage','installed']){
    const local=stage==='stage',input=runtime(local)
    assert.ok(orgExpiryRuntime(stage,JSON.stringify(input)))
    for(const edit of [{home:'X:\\虚构\\bandi-drift-test_003'},{home:'offline'},{cli:'offline'},{额外:1},
      {home:runtime(!local).home},{scratch:'X:\\虚构\\bandi-w20-t05-test_003'}])
      assert.ok(!orgExpiryRuntime(stage,JSON.stringify({...input,...edit})))
    assert.ok(!orgExpiryRuntime(stage,'非法数据'))
  }
})

test('主控只能启动独占新批，拒绝已有证明、旧工作区及改过的运行时',async t=>{
  const {root}=testArea(t,'win-report'),previous=process.env
  try{
    for(const stage of ['stage','installed']){
      const batch=join(root,'bandi-w20-'+(stage==='stage'?'test_001':'test_002')),output=join(batch,'shots')
      mkdirSync(output,{recursive:true})
      const value=JSON.stringify(runtime(stage==='stage'))
      process.env={TMPDIR:batch,TEMP:batch,TMP:batch,BANDI_WIN_ACCEPTANCE:stage,BANDI_W20_CANDIDATE:'1',BANDI_CODEX_RUNTIME:value}
      // 绝不打开客户端。通过入口参数后立刻抛错，验证本地调用完全受主控运行时约束。
      let calls=0
      const launch=spec=>{calls++;assert.deepEqual(spec,{mode:'desk',runtime:value});throw Error('禁止实窗')}
      const run=change=>orgExpire({mode,stage,launch,output,runtime:value,...change})
      await assert.rejects(run({mode:'doc-expire'}),/ORG_EXPIRE_MODE/)
      await assert.rejects(run({runtime:'{}'}),/ORG_EXPIRE_RUNTIME/)
      await assert.rejects(run({}),/禁止实窗/)
      const existing=stage==='stage'?'org-expire-proof.json':'workspace-w20.json'
      writeFileSync(join(batch,existing),'占位',{flag:'wx'})
      await assert.rejects(run({}),/ORG_EXPIRE_USED/)
      assert.equal(calls,1)
    }
  }finally{process.env=previous}
})

/** 仅给两轮验票提供最小内存弹窗。任何误点发送、主动撤销第二轮勾选、或额外发起验证的尝试立即失败。 */
function dialog(index,carried){
  const question='虚构灯会本场人数是多少？',rules=['甲规则：虚构青灯每场 17 人。','乙规则：虚构纸灯每场 29 人。']
  const text='虚构灯会 · 资料 Bot · Codex 负责人任期 v1 仅限虚构文字 原生只读 不含历史、目录或文件 原生跨会话记忆关闭 4 道虚构题 不自动续期 可能计费 HTTP 明文'
  let checked=carried,ready=false
  const selected=[index===1,false]
  const waitFor=()=>assert.ok(ready)
  const action={waitFor,count:()=>0,isDisabled:()=>!checked,isEnabled:()=>checked,click:()=>assert.fail('禁止点击发送')}
  const confirm={waitFor,isChecked:()=>checked,check:()=>{assert.equal(index,0);checked=true}}
  const trigger={waitFor:()=>{},click:()=>{assert.ok(!ready);ready=true}}
  // 第一轮选择甲。第二轮保留甲的场景要先撤下甲、再明选乙，决不更改本人确认。
  const modal={evaluate:()=>true,innerText:()=>text,
    locator:()=>({textContent:()=>question,allTextContents:()=>['片段 1　'+rules[index]]}),
    getByRole:(type,options)=>{
      if(!options)return {count:()=>2}
      if(type==='button'&&options.name==='验证本次任职')return trigger
      const i=rules.indexOf(options.name)
      assert.notEqual(i,-1)
      return {isChecked:()=>selected[i],check:()=>{selected[i]=true},uncheck:()=>{selected[i]=false}}
    }}
  const page={evaluate:()=>{
    assert.ok(ready)
    return {state:'ready',ticket:'虚构核对',question,excerpts:rules.filter((_,i)=>selected[i]),expiresAt:Date.now()+10000}
  }}
  return {modal,action,confirm,page}
}

test('按真实驱动走首轮勾选、次轮换乙，旧版勾选和新版未勾选都只读观察',async()=>{
  for(const [index,carried] of [[0,false],[1,true],[1,false]]){
    const panel=dialog(index,carried)
    await verify(panel,index)
    assert.equal(panel.confirm.isChecked(),index===0||carried)
  }
})
