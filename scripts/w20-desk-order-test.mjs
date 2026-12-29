import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {deskOrder,orderFacts,resumeEvent} from './w20-desk-order.mjs'
import {deskInbox,inboxFacts} from './w20-desk-inbox.mjs'
import {groups,validate} from './w20-archive.mjs'
import {deskResult,fixture,image} from './w20-archive-fixtures.mjs'

/** 离线构造两次独立受理与暂停、恢复的投影，未连接任何应用或数据库。 */
function queue(phase){
  const items=['虚构灯会几点开始？','虚构灯会几点结束？'].map((body,i)=>{
    const input={scope:'个人',taskId:null,step:null,postId:'总管',permission:1,input:body,questionReceipt:'本题'+i,
      engine:'Codex',paths:[]}
    return {id:String(i),scope:'个人',lane:'普通问题',taskId:null,step:null,body,source:JSON.stringify(input),
      armed:0,attemptId:null,state:i===0&&phase>0?'withdrawn':i===1&&phase===1?'paused':'queued'}
  })
  const records=[[0,'已排队'],[1,'已排队'],[0,'已撤回'],[1,'已暂停'],[1,'用户确认恢复']]
  const receipts=['名额','本题0','本题1','撤回','恢复'].slice(0,3+Math.min(2,phase))
    .map((requestId,index)=>({requestId,restored:index===3?'0':null,notice:index===4?'已恢复原问题。尚未验证或发送，请重新核对。':'其他本机决定'}))
  return {items,receipts,capacity:1,events:records.slice(0,[2,4,5,5][phase]).map(([id,label])=>({itemId:String(id),label}))}
}

test('同一普通会话只允许撤回第一题并明确恢复第二题，冷启不追加事件',()=>{
  const original=orderFacts(queue(0),0)
  for(const phase of [1,2,3])assert.deepEqual(orderFacts(queue(phase),phase,original),original)
  // 终态相同也要拦截二次恢复、失去暂停证据、错题和已预留，不能只看最后一张图。
  for(const mutate of [x=>x.events.splice(3,1),x=>x.events.push(x.events.at(-1)),x=>x.items.reverse(),
    x=>x.items[1].armed=1,x=>x.items[1].attemptId='已领取',x=>x.items[0].state='queued',
    x=>x.capacity=0,x=>x.receipts.pop(),x=>x.receipts[3].restored='1',x=>x.receipts[2].requestId='本题0',
    x=>x.receipts[4].notice='',x=>x.receipts[3].notice=x.receipts[4].notice,
    x=>x.items[1].lane='另一个会话',x=>x.items[0].body='替换原题',x=>x.items[1].taskId='任务',
    x=>x.items[1].source=x.items[1].source.replace('本题1','本题0'),
    x=>x.items[1].source=x.items[1].source.replace('Codex','Antigravity')]){
    const facts=queue(3)
    mutate(facts)
    assert.throws(()=>orderFacts(facts,3,original))
  }
})

test('恢复后页脚提示可被刷新清空，仍须由最新一条原事件同时确认普通问答、等待核对和序号',()=>{
  const rows=['用户确认恢复','已暂停','已撤回','已排队','已排队'].map((label,index)=>({
    title:'个人空间 · 普通问答 · '+label,detail:index?'其他说明':'保留原配置，等待本人核对普通问题。',
    sequence:'第 '+(5-index)+' 条 · 虚构时间'}))
  resumeEvent(rows)
  // 不得用只有标题的记录、错误顺序、重复事件或其他项目的同名决定代替本轮证据。
  for(const mutate of [a=>a[0].title='其他项目 · 普通问答 · 用户确认恢复',a=>a[0].detail='已恢复',
    a=>a[1].title=a[0].title,a=>a[0].sequence='第 6 条 · 虚构时间',a=>a.reverse(),a=>a.pop()]){
    const copy=structuredClone(rows)
    mutate(copy)
    assert.throws(()=>resumeEvent(copy))
  }
})

test('总览只撤列表第二项的任职，保留三份未确认原草案，防止把取消或改派判为跳过撤权',()=>{
  const plans=['丙','甲','乙'].map(id=>({draftId:id,scope:'项目'+id,owner:'交付'+id,title:'样例'+id}))
  const posts=plans.map(p=>({name:p.scope,owner:p.owner,id:p.scope,post:p.owner,active:1}))
  const drafts=plans.map(p=>({draftId:p.draftId,scope:p.scope,taskId:'',status:'open',revision:1,
    form:JSON.stringify({deliveryId:p.owner,goal:p.title,steps:[{postId:p.owner,input:p.title,resourceIds:[]}]})}))
  const original=inboxFacts({posts:posts.reverse(),drafts},plans,false)
  const later=structuredClone(original)
  later.posts[1].active=0
  assert.deepEqual(inboxFacts(later,plans,true,original),later)
  // 额外成员、误撤、历史消失或单独篡改未展示的正文均必须拒绝。
  for(const mutate of [x=>x.posts.push(x.posts[0]),x=>x.posts[0].active=0,x=>x.posts[1].active=1,
    x=>x.drafts.splice(1,1),x=>x.drafts[1].status='cancelled',x=>x.drafts[1].revision++,
    x=>x.drafts[1].form=x.drafts[0].form,x=>x.drafts[1].taskId='已派发']){
    const facts=structuredClone(later)
    mutate(facts)
    assert.throws(()=>inboxFacts(facts,plans,true,original))
  }
})

test('非实装阶段或错配驱动在启动前拒绝，两组均不接预置工作区',async()=>{
  let launched=0
  const launch=()=>{launched++}
  for(const run of [deskOrder,deskInbox])for(const mode of ['desk-order','desk-inbox','desk-check'])
    await assert.rejects(run({mode,stage:'stage',launch}))
  assert.equal(launched,0)
})

/** 从报告中拆出安装证明，启动次数仍由归档白名单确定，防止用自行填写的次数替代冷启事实。 */
function verify(report){
  const {profiles,starts,...proof}=report.原件
  return JSON.parse(validate(report,proof))
}

for(const mode of ['desk-order','desk-inbox'])test(mode+' 仅收第八候选普通工作区同库两启，三图独占只读重核',t=>{
  const {result,run,prepare}=fixture(t,'r8')
  const report={...result,场景:mode,实际外发模式:false,结果:deskResult(mode)}
  assert.deepEqual(verify(report),report)
  const names=report.结果.结果.截图
  assert.deepEqual(groups('',report,true),[{folder:'shots',names}])
  // 缺图、实传、错误的原库次数以及额外用量字段均不是成功证据。
  for(const mutate of [x=>x.实际外发模式=true,x=>x.原件.starts=1,x=>x.原件.profiles=2,
    x=>x.原件.安装.产品='Bandi W20 Candidate 7',x=>x.结果.主窗新增=1,x=>x.结果.结果.验证=1,
    x=>x.结果.结果.截图.pop(),x=>x.结果.结果.外发=1,x=>x.结果.结果.实传=[],
    x=>x.结果.结果.原库重开=false,x=>x.结果.结果.尝试=1,x=>x.结果.结果.预留=1,
    x=>x.结果.结果[mode==='desk-order'?'原回执':'原窗已读复查']--,
    x=>x.结果.结果[mode==='desk-order'?'撤回预览影响':'原窗重复提醒']++,
    x=>x.结果.结果[mode==='desk-order'?'后题状态':'主动下一项'].reverse()]){
    const copy=structuredClone(report)
    mutate(copy)
    assert.throws(()=>verify(copy))
  }
  // 独立临时根使用合成空白图，不读取历史证据或启动实装应用。
  const output=join(prepare('test_001',report),'shots')
  mkdirSync(output)
  for(const [i,width] of [1440,1280,1024].entries())writeFileSync(join(output,names[i]),image(width),{flag:'wx'})
  assert.deepEqual(run(['--save-r8','test_001']),['test_001'])
  assert.throws(()=>run(['--save-r8','test_001']),/已存在/)
  assert.deepEqual(run(['--check-r8']),['test_001'])
})
