import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import type {PlanEntry,PlanModel} from '../shared/plan'
import type {PlanContext,PlanForm} from '../shared/planRules'
import {PlanEditor} from '../src/PlanEditor'
import {projectRules,type RuleSource} from '../src/PlanRuleReview'
import {PlanSpace} from '../src/PlanSpace'

/** 只用虚构的同名成员和已核对的首版，故意让交付人和执行人分开，防止按名称或交付职责挑规则。 */
function preview():PlanModel{
  const scope={id:'甲',kind:'project' as const,name:'演练',revision:3,leadRevision:2,leadId:'交付'}
  const posts:PlanContext['posts']=['交付','执行'].map(id=>({id,botId:'成员'+id,name:'同名',permission:4,
    skills:['资料整理'],engine:'Codex',resources:[]}))
  // 每条输入来自本次步骤，规则不属于表单或核对快照。
  const form:PlanForm={goal:'虚构材料整理',acceptance:'检查编号',basis:'',feedback:'',deliveryId:'交付',
    proposer:{role:'user',postId:'',leadRevision:0},deliverySkill:'资料整理',
    steps:[{key:'first',title:'清点',input:'本次按五分钟清点',postId:'执行',skill:'资料整理',override:'',
      resourceIds:[],dependsOn:[],requiresDelivery:false,independent:false}]}
  // 服务快照与可编辑表单为不同副本。测试必须能独立模拟表单晚改和旧权限版本。
  const snapshot={form:structuredClone(form),posts:posts.map(({id,name,permission,engine})=>({id,name,permission,engine})),
    resources:[],delivery:'同名',proposer:'本人'}
  return {sessionId:'本窗',entry:'project',context:{scope,posts,resources:[],chiefBotId:''},form,draftId:'新稿',
    revision:1,taskId:'',baseVersion:0,body:'',readOnly:false,history:{versions:[],events:[]},recorded:false,
    reviewId:'本轮核对',review:{snapshot,order:['first'],affected:['first'],changes:[],handover:[]}}
}

/** 独立生成已核权的项目视图，以真实投影方法按任职取值。两个任职的规则和测试编号互不相同。 */
function current(){
  const {scope,posts}=preview().context
  return {scope,posts:posts.map(post=>({...post,memories:[{id:'虚构规则编号'+post.id,
    body:post.id==='执行'?'任职默认十分钟':'交付专有规则'}]}))}
}

/** 在内存静态渲染原分工弹框，不挂载窗口或连接宿主。测试若意外尝试提交，必须报错。 */
function render(model:PlanModel,ruleSource?:RuleSource,options:{busy?:boolean,revoked?:boolean}={}){
  const props={model,ruleSource,busy:false,...options,close:()=>{},send:async()=>{throw Error('禁止自动提交')}}
  return renderToStaticMarkup(createElement(PlanEditor,props))
}

test('当前分工预览并排展示本步输入与执行任职已确认规则',()=>{
  const model=preview(),view=current(),before=structuredClone({model,view})
  const html=render(model,projectRules(view.scope,view.posts))
  assert.ok(html.includes('本次按五分钟清点'))
  assert.ok(html.includes('任职默认十分钟'),'PLAN_RULE_PREVIEW_MISSING')
  assert.match(html,/步骤 1 规则对照.*planText.*本步输入.*执行任职已确认规则/)
  assert.match(html,/本次只按步骤输入.*逐条判断.*调整方案/)
  // 规则只供本人对照，不能把内部编号、交付人规则或新增的决议控件送到页面。
  assert.doesNotMatch(html,/虚构规则编号|交付专有规则|type="checkbox"/)
  assert.deepEqual(html.match(/<button.*?<\/button>/g),render(model).match(/<button.*?<\/button>/g))
  assert.deepEqual({model,view},before)
})

test('逐步只读同任职规则，多条原文安全展示，不凭相同或不同文本宣告冲突',()=>{
  const model=preview(),view=current(),first=model.form.steps[0]
  view.posts[1].memories.push({id:'虚构规则编号二',body:'<b>逐字对照</b>'})
  model.form.steps.push({...first,key:'second',input:'交付专有规则',postId:'交付'})
  model.review!.snapshot.form=structuredClone(model.form)
  // 分栏顺序与步骤号对应，第二步本人主动输入相同文字，不能把这当作规则被自动写入。
  const html=render(model,projectRules(view.scope,view.posts))
  const [one,two]=html.split('步骤 2 规则对照')
  assert.match(one,/1．任职默认十分钟.*2．&lt;b&gt;逐字对照&lt;\/b&gt;/)
  assert.doesNotMatch(one,/交付专有规则|<b>逐字对照/)
  assert.match(two,/交付专有规则.*1．交付专有规则/)
  assert.doesNotMatch(two,/任职默认十分钟/)
  assert.doesNotMatch(html,/已发现冲突|没有冲突|自动合并/)
})

test('后一步已换版或失权时撤下整稿对照，单纯无规则仍可按步骤看其他有效规则',()=>{
  const model=preview(),view=current()
  model.form.steps.push({...model.form.steps[0],key:'second',input:'后一步',postId:'交付'})
  model.review!.snapshot.form=structuredClone(model.form)
  view.posts[0].memories=[]
  // 第一条与第二条任职均有效，只是第二条没有任何已确认规则。
  const show=()=>render(model,projectRules(view.scope,view.posts))
  assert.match(show(),/步骤 1 规则对照.*输入　后一步/)
  assert.doesNotMatch(show(),/步骤 2 规则对照/)
  view.posts[0].permission++
  assert.equal(show(),render(model))
  // 覆盖第二步核对晚到和可编辑稿多出一步。规则读取器不能提前接触任何一步。
  const denied:RuleSource={scope:view.scope,read:()=>{throw Error('核对不完整')}}
  model.form.steps[1].input='已晚改'
  assert.equal(render(model,denied),render(model))
  model.form.steps[1].input='后一步'
  model.form.steps.push({...model.form.steps[0],key:'third'})
  assert.equal(render(model,denied),render(model))
})

test('撤销、删除任职或更换成员及授权版本后重绘，不复用原规则也不借同名交付人的规则',()=>{
  const model=preview(),view=current()
  const show=()=>render(model,projectRules(view.scope,view.posts))
  assert.match(show(),/任职默认十分钟/)
  const original=view.posts[1]
  // 保持原核对和项目编号不变，单独证明规则撤销和任职失效各自生效。
  for(const patch of [{memories:[]},{id:'新任职'},{botId:'其他成员'},{permission:5}]){
    view.posts[1]={...original,...patch}
    assert.equal(show(),render(model))
  }
  view.posts.pop()
  assert.equal(show(),render(model))
})

test('项目、任期或核对状态变化不读取规则，个人和团队不产生规则投影',()=>{
  const model=preview(),view=current()
  const denied:RuleSource={scope:view.scope,read:()=>{throw Error('不应读取任职规则')}}
  // 只要项目或任期已换，成员和交付负责人碰巧相同也不能沿用原授权。
  for(const patch of [{id:'乙'},{revision:4},{leadRevision:3},{leadId:'执行'}]){
    const source={...denied,scope:{...view.scope,...patch}}
    assert.equal(render(model,source),render(model))
  }
  for(const kind of ['personal','team'] as const)assert.equal(projectRules({...view.scope,kind},view.posts),undefined)
  // 模拟核对已经失效或本窗晚改，逐个隔离条件。抛错读取器可发现只把元素隐藏却仍取规则的回归。
  for(const patch of [{reviewId:undefined},{revision:0},{warning:'已过期'},{error:'待核实'},{readOnly:true}]){
    const next={...model,...patch}
    assert.equal(render(next,denied),render(next))
  }
  for(const option of [{busy:true},{revoked:true}])assert.doesNotThrow(()=>render(model,denied,option))
  // 用户刚调整输入时保留其文字，禁止把旧核对借给尚未核准的新文字。
  const changed=structuredClone(model)
  changed.form.steps[0].input='未重新核对'
  assert.equal(render(changed,denied),render(changed))
  // 现任和快照的权限版本必须相同，不能只因为来源是当前成员就给旧快照附规则。
  const lost=structuredClone(model)
  lost.review!.snapshot.posts[1].permission--
  assert.equal(render(lost,denied),render(lost))
})

test('已有新版、历史和现行变更分开，只有新的核对才能看到规则',()=>{
  const model=preview(),view=current()
  const denied:RuleSource={scope:view.scope,read:()=>{throw Error('不应读取任职规则')}}
  const old={version:1,draftId:'旧稿',review:structuredClone(model.review!),confirmedAt:'',requestId:'原请求'}
  model.history.versions.push(old)
  assert.equal(render(model,denied),render(model))
  // 当前变更对照与原版详情分开。浏览历史时即使旧模型仍含核对号也不可附上后来的规则。
  const next={...model,baseVersion:1,taskId:'原任务',reviewId:'新核对'}
  assert.match(render(next,projectRules(view.scope,view.posts)),/任职默认十分钟.*确认变更/)
  assert.doesNotThrow(()=>render({...next,readOnly:true},denied))
})

test('按本次项目及详情入口展示，主会话、切换中和错项目不读取规则',()=>{
  const model=preview(),view=current()
  // 复用原分工入口，首帧只接受由服务核准的本范围决定。无挂载、无自动刷新或客户端进程。
  function page(entry:PlanEntry,scopeId:string,disabled=false){
    return renderToStaticMarkup(createElement(PlanSpace,{entry,scopeId,disabled,changed:()=>{},children:null,
      ruleSource:projectRules(view.scope,view.posts),jump:{target:{page:'plan',draftId:model.draftId},plan:model}}))
  }
  assert.match(page('project','甲'),/任职默认十分钟/)
  assert.match(page('detail','甲'),/任职默认十分钟/)
  for(const html of [page('hub','甲'),page('project','乙'),page('project','甲',true)]){
    assert.match(html,/本次按五分钟清点/)
    assert.doesNotMatch(html,/任职默认十分钟|规则对照/)
  }
})
