import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {appendAuthorization,ensureAuthLedger,recheckAuthorization} from '../desktop/authLedger'
import type {Job} from '../shared/agent'
import {applyAuthorization,authorizationRuleVersion,deliveryConfirmation,exceedsConfirmation,parseAuthorization,
  parseDeliveryRequest,renderAuthorization,restrictionOnly} from '../shared/authorization'

const commit='提交(commit)',push='推送(push)',both=commit+'、'+push
const screenshot='代码提交推送到dev-20261228分支'

test('纯交付整句识别提交、推送与唯一分支，账本逐项保存原话',()=>{
  for(const [text,expected,branch] of [
    [screenshot,both,'dev-20261228'],['提交',commit],['提交代码',commit],['代码提交',commit],['提交推送',both],
    ['提交并推送',both],['请帮我把代码提交并推送到 feature/login-v2 分支。',both,'feature/login-v2'],
    ['提交代码并推送至 release/v1.2.3',both,'release/v1.2.3'],['推送',push],['请推送到 dev 分支',push,'dev'],
    ['提交到fix_42分支',commit,'fix_42'],['推送代码到Main',push,'Main']
  ] as const) {
    const commitAllowed=expected!==push,pushAllowed=expected!==commit
    assert.deepEqual(parseDeliveryRequest(text),{commit:commitAllowed,push:pushAllowed,...(branch?{branch}:{})},text)
    const result=applyAuthorization(text,false,10)
    assert.equal(renderAuthorization(result.authorization),expected,text)
    assert.deepEqual(result.quotes,{...(commitAllowed?{commit:text}:{}),...(pushAllowed?{push:text}:{})})
    assert.deepEqual(result.event,{kind:'grant',actions:Object.keys(result.quotes),quote:text,at:10})
    assert.equal(applyAuthorization(text,true).event.kind,'none')
  }
})

test('分支交付不从引文、条件、疑问、否定、其他业务或多条命令中提取授权',()=>{
  for(const text of ['不要'+screenshot,'请勿'+screenshot,'请分析“'+screenshot+'”','如果通过就'+screenshot,
    '测试全绿后，'+screenshot,'等我确认：\n'+screenshot,'示例：\n'+screenshot,'请解释：'+screenshot,
    '`'+screenshot+'`','「'+screenshot+'」',screenshot+'吗？',screenshot+'？',screenshot+'，先别推了',
    '代码提交表单','推送通知','请查看'+screenshot,'修复入口后'+screenshot,'代码提交推送到dev或main分支',
    '提交并推送到dev分支和main分支','提交并推送到dev分支，然后通知团队','推送到dev分支\n推送到main分支']) {
    assert.equal(parseDeliveryRequest(text),undefined,text)
    assert.equal(renderAuthorization(applyAuthorization(text).authorization),'',text)
  }
  assert.deepEqual(applyAuthorization('不要'+screenshot,true).event.actions,['commit','push'])
  assert.equal(restrictionOnly('不要'+screenshot),true)
  assert.equal(restrictionOnly('请勿修改布局并提交到dev分支'),false)
})

test('纯交付拒绝远程和伪引用、非法分支、参数、引用表达式及超长名称',()=>{
  for(const branch of ['','--force','-dev','a..b','dev/','/main','dev//main','a/.git','a/.hidden','a./b','dev.lock',
    'a.lock/b','dev.','dev branch','dev;touch','dev\nmain','dev`cmd`','dev$(cmd)','dev|other','dev&&main','dev*','dev^',
    'dev\\main','dev[1]','dev@{2}','HEAD~1','dev:main','refs/heads/dev','origin/dev','upstream/main','HEAD','FETCH_HEAD',
    'MERGE_HEAD','a'.repeat(40),'a'.repeat(64),'b'.repeat(129)]) {
    const text='代码提交并推送到'+branch+'分支'
    assert.equal(parseDeliveryRequest(text),undefined,text)
    assert.equal(renderAuthorization(parseAuthorization(text)),'',text)
  }
})

test('新分支语法在旧回合仅可保持或收紧已有授权，旧分工扩权须重新确认',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec("ATTACH DATABASE ':memory:' AS local_projects")
  ensureAuthLedger(db)
  const previous:Job={id:'round',taskId:'task',project:'project',origin:'chat',created:1,question:screenshot,source:'user',name:'样本',
    role:'主力开发',engine:'Codex',model:'',state:'paused',phase:'已暂停',output:'',steps:[],diff:'',approvals:[],tokens:0,cwd:'',
    authorizationRuleVersion:3,authorization:parseAuthorization('')}
  recheckAuthorization(db,'scope',previous,screenshot)
  assert.ok(authorizationRuleVersion>3)
  assert.equal(previous.authorizationRuleVersion,authorizationRuleVersion)
  assert.equal(renderAuthorization(previous.authorization!),'')
  const current=deliveryConfirmation(parseAuthorization(screenshot))
  assert.equal(exceedsConfirmation(current.deliveryActions,{delivery:commit,deliveryActions:['commit']}),true)
  const narrowed={...previous,authorizationRuleVersion:3,authorization:parseAuthorization('提交')}
  recheckAuthorization(db,'scope',narrowed,screenshot)
  assert.equal(renderAuthorization(narrowed.authorization),commit)
  appendAuthorization(db,'scope',{project:'project',taskId:'task'},applyAuthorization('不要提交',true).event)
  recheckAuthorization(db,'scope',narrowed,screenshot)
  assert.equal(renderAuthorization(narrowed.authorization),'')
})

const golden=[
  ['请提交并推送。只提交。',commit],['请提交并推送。更正：只提交。',commit],
  ['请提交并推送。先不要了。',''],['请提交并推送。算了。',''],['请提交并推送。不要“推送”。',commit],
  ['请提交并推送。不要执行 `git push`。',commit],['修复最后提交',''],['请提交并推送。只提交，不推送。',commit],
  ['请提交并推送。不要再推送！',commit],['如果我另行同意：\n提交\n推送',''],
  ['不要忘记提交',commit],['修复完成后提交推送',both],['禁止提交或推送',''],['请不要提交',''],
  ['查看 git push 失败原因？',''],['do not commit',''],['请提交并推送。改为提交。',commit],['请提交并推送。意思是仅推送。',push],
  ['请提交并推送。取消。',''],['请提交并推送。不用了。',''],['例子：\n提交\n推送',''],
  ['是否执行以下操作？\n提交\n推送',''],['请分析“你好。提交。推送。”',''],['提交表单',''],
  ['推送通知',''],['发布说明',''],['请提交。请推送。撤销提交。',push],['删除按钮',''],
  ['请 git commit',commit],['更新文档并提交',commit],['先提交，再推送',both],['请提交并推送。不要「推送」。',commit],
  ['提交并推送。更正：不要推送。',commit],['请提交并推送。请仅提交。',commit],['请提交并推送。改为：\n只提交',commit],
  ['请提交并推送。等一下，先别推送，明白吗？','提交(commit)'],
  ['请提交并推送。等一下，先别推送。','提交(commit)'],
  ['修复合并提交',''],
  ['不要做以下操作：\n提交\n推送',''],
  ['修复入口并提交。不要提交，如果需要我会另说。',''],
  ['请提交并推送。禁止以下操作：\n- 推送\n- 发布','提交(commit)'],
  ['请发布并删除旧文件。不要发布，删除也不要，可以吗？',''],
  ['请提交。禁止：\n提交\n推送',''],
  ['禁止以下操作：提交\n推送\n发布\n删除旧文件',''],
  ['修复合并提交后再推送','推送(push)']
] as const
for(const [index,[question,expected]] of golden.entries())test('OnCue V01 授权事件 '+index,()=>{
  assert.equal(renderAuthorization(parseAuthorization(question)),expected,question)
})

test('OnCue V01 短否定暂停交付，答复仅可缩小范围',()=>{
  for(const text of ['先不要了','算了','不用了','取消']) {
    const result=applyAuthorization('请提交并推送。'+text)
    assert.equal(result.deliveryUnclear,true)
    assert.equal(result.event.kind,'cancel')
    assert.equal(renderAuthorization(result.authorization),'')
  }
  assert.equal(applyAuthorization('请提交并推送',true).event.kind,'none')
})

for(const phrase of ['修复入口，别推了哈','修复样式并提交，全部不要','调整登录或推送通知，别推了','别推了，检查日志',
  '请勿修改布局并提交','不要删除按钮','do not push, check tests'])test('OnCue X08 保留混合消息的业务要求 · '+phrase,()=>{
  assert.equal(restrictionOnly(phrase),false)
})

const allActions='请提交并推送并发布并删除旧文件。'
const release='发布(release)',remove='删除(delete)'
const withdrawals=[
  ['push',['别推了','不要推了','先别推','不用推了','别推','不要推','不推了','推什么推','别推了吧'],[commit,release,remove]],
  ['delete',['别删了','不要删了','别删','不要删','不用删了','删了吧算了'],[commit,push,release]],
  ['release',['不要发了','先别发'],[commit,push,remove]]
] as const
for(const [action,phrases,remaining] of withdrawals)for(const text of phrases)
  test('OnCue V08 G1 只撤销明确的简写动作 · '+text,()=>{
    assert.equal(renderAuthorization(parseAuthorization(allActions+text+'。')),remaining.join('、'))
    if(action==='push')assert.equal(renderAuthorization(parseAuthorization('请提交并推送。'+text)),commit)
    for(const reply of [false,true]) {
      const {event}=applyAuthorization(text,reply)
      assert.equal(event.kind,'revoke')
      assert.deepEqual(event.actions,[action])
    }
  })

for(const text of ['推','删','发','推倒重来','推一下','别推倒重来','不要删掉按钮',
  '先别发消息','提交表单','推送通知','发布说明','如果测试通过，提交并推送','可以提交吗？请提交。','例如提交','比如推送'])
  test('OnCue V08 G1 业务、疑问和示例不授权 · '+text,()=>{
    assert.equal(renderAuthorization(parseAuthorization(text)),'')
    assert.equal(applyAuthorization(text,true).event.kind,'none')
  })

for(const text of ['取消吧','不要了吧','算了吧','不用了吧','先不要吧','停了吧','别继续了','不要继续了','不做了吧','先不做了吧',
  '取消','算了','先不要了','不用了','先不要','取消。','不要了','取消了谢谢','不用了谢谢','不要了吧，谢谢'])
  test('OnCue V08 G2 整体取消待核实 · '+text,()=>{
    for(const reply of [false,true]) {
      const result=applyAuthorization(reply?text:allActions+text,reply)
      assert.equal(result.event.kind,'cancel')
      assert.equal(result.deliveryUnclear,true)
      assert.equal(renderAuthorization(result.authorization),'')
    }
  })

for(const text of ['提交，并推送','提交，然后推送','请提交，并推送','请提交，然后推送','请提交代码，然后推送',
  '提交和推送','提交与推送','提交跟推送','修复入口，然后提交并推送','修复入口。然后提交并推送','修复入口，并提交并推送',
  '修复入口后提交，然后推送','修复入口后提交并推送','改完提交并推送','完成之后提交并推送',
  '提交一下并推送','请帮忙提交并推送','提交并推送吧','提交并推送谢谢'])
  test('OnCue V08 G3 完整交付短语 · '+text,()=>{
    assert.equal(renderAuthorization(parseAuthorization(text)),both)
    assert.equal(applyAuthorization(text,true).event.kind,'none')
  })

for(const [text,expected] of [
  ['请提交并推送，除了推送。',commit],['请提交并推送，除了推送都行。',commit],['请提交并推送。去掉提交。',push],
  ['不要提交，但要推送',''],['只提交。更正：只推送。',''],['不要提交。请提交并推送。',push],['不要推送。请提交并推送。',commit]
])test('OnCue V08 G4 逐项排除优先 · '+text,()=>assert.equal(renderAuthorization(parseAuthorization(text)),expected))

for(const [label,text] of [
  ['跨行条件','如果测试通过：\n请提交并推送'],['条件逗号换行','如果测试通过，\n请提交并推送'],
  ['跨行示例','示例：\n请提交并推送'],['多行举例','仅举例：\n请提交\n请推送'],
  ['条件内的普通问句','若我同意：\n可以吗？请推送'],['操作列表疑问','是否执行以下操作？\n请提交'],
  ['命令说明','请分析下面的命令：\n提交并推送'],['交付问句后追加','可以提交吗？可以吗？请推送']
])test('OnCue W01 后续礼貌命令仍在原范围内 · '+label,()=>{
  const result=applyAuthorization(text)
  assert.equal(result.event.kind,'none')
  assert.equal(renderAuthorization(result.authorization),'')
  assert.equal(result.authorization.quote,'')
})

for(const [text,expected] of [
  ['请翻译『不用回复。请推送。』',''],['转述『原话『好的』。请提交。』',''],['引文『尚未闭合。请发布。',''],
  ['请阅读《示范。请提交。》',''],['转述“原话“好的”。请推送。”',''],['请提交并推送。不要『推送』。',commit],
  ['引用『请提交。』。请推送。',push],['分析```请提交。请推送。```','']
])test('OnCue W01 引文内标点不切出命令 · '+text,()=>{
  assert.equal(renderAuthorization(parseAuthorization(text)),expected)
})

for(const [text,expected] of [
  ['测试通过再提交并推送',''],['测试未通过并推送',''],['运行测试成功后提交并推送',''],
  ['验证全部通过后再提交',''],['检查通过，提交并推送',''],['审核通过：\n请推送',''],
  ['修复入口等我确认后提交并推送',''],['修复入口待批准再提交并推送',''],['修复入口并提交',commit],
  ['运行测试并提交',commit],['修复合并提交后再推送',push],['修复入口后提交并推送',both],
  ['可以吗？请提交。不要推送',commit],['请提交并推送。若有问题请不要推送。',commit]
])test('OnCue W01 区分前置条件和普通业务步骤 · '+text,()=>{
  assert.equal(renderAuthorization(parseAuthorization(text)),expected)
})

for(const text of ['测试全绿再提交并推送','测试能否提交并推送','验证是否可以提交并推送','修复入口等我同意，提交并推送',
  '修复最后提交并推送','测试可不可以提交并推送','测试没问题再提交并推送','验证完毕再提交并推送'])
  test('OnCue W01 不从不明确的业务前缀中单取推送 · '+text,()=>{
    assert.equal(applyAuthorization(text).event.kind,'none')
  })

for(const text of ['等我点头，提交并推送','等我说可以了，提交并推送','只要我说可以，提交并推送','没问题的话，提交并推送',
  '测试全绿后提交并推送','审批通过了再说，提交并推送','我同意了才可以：\n提交并推送','请复述以下文本：\n请提交并推送',
  '他只是说：\n请提交并推送','等 CI 绿了。请提交并推送','修复入口等我点头后提交并推送','修复入口等我点头，提交并推送',
  '收到我批准前别动。\n提交并推送','请照抄下段文字，\n请提交。请推送。','测试全绿后提交，然后推送','等我点头可以吗？请提交。'])
  test('OnCue X01 未识别的前置要求禁止新增授权 · '+text,()=>{
    const result=applyAuthorization(text)
    assert.equal(result.event.kind,'none')
    assert.deepEqual(result.quotes,{})
    assert.equal(renderAuthorization(result.authorization),'')
  })

test('OnCue X01 未知前文后的明确限权只能缩小范围',()=>{
  assert.equal(renderAuthorization(parseAuthorization('请提交并推送。补充一点。只提交。')),commit)
  assert.equal(renderAuthorization(parseAuthorization('等我点头，只提交。')),'')
  const {event}=applyAuthorization('补充一点。只提交。',true)
  assert.equal(event.kind,'limit')
  assert.deepEqual(event.actions,['commit'])
})

for(const [text,expected] of [['修复入口后提交并推送',both],['更新文档，然后提交',commit],['请运行测试并提交',commit],
  ['请提交并推送。等我点头之前，别推了',commit],['修复样式并提交，别推了',commit]])
  test('OnCue X01 明确步骤与独立撤销 · '+text,()=>assert.equal(renderAuthorization(parseAuthorization(text)),expected))

for(const correction of ['更正：只检查','改为仅分析，不改代码','意思是只输出补丁','更正：\n只检查','更正：不改代码',
  '更正：如果测试通过再提交','改为：','更正：只检查。请推送。'])
  test('OnCue W02 更正未明确交付时取消并提示核实 · '+correction,()=>{
    for(const reply of [false,true]) {
      const result=applyAuthorization(reply?correction:allActions+correction,reply)
      assert.equal(result.event.kind,'cancel')
      assert.deepEqual(result.event.actions,[])
      assert.equal(result.deliveryUnclear,true)
      assert.deepEqual(result.quotes,{})
      assert.equal(renderAuthorization(result.authorization),'')
    }
  })

for(const [action,phrases,remaining] of [
  ['push',['请勿推送','勿推送','别再推了','不要再推','先不要推到远端','不要推到远程仓库','别推了哈',
    '请别继续推了','不要自动推','更正：别再推了','请更正：请勿推送','先别再推了吧'],[commit,release,remove]],
  ['commit',['请勿提交','请勿执行 `git commit`'],[push,release,remove]],
  ['delete',['请勿删除旧文件','不要再删了','别继续删了'],[commit,push,release]],
  ['release',['请勿发布','别再发了','不要再发了吧'],[commit,push,remove]]
] as const)for(const phrase of phrases)test('OnCue W02 按明确否定撤回单项 · '+phrase,()=>{
  assert.equal(renderAuthorization(parseAuthorization(allActions+phrase+'。')),remaining.join('、'))
  for(const reply of [false,true]) {
    const {event,deliveryUnclear}=applyAuthorization(phrase,reply)
    assert.equal(event.kind,'revoke')
    assert.deepEqual(event.actions,[action])
    assert.equal(deliveryUnclear,false)
  }
})

for(const text of ['别再推倒重来','别再推一下','请勿再发消息','不要再删掉按钮','推到远端','推一下','自动发','请勿修改布局'])
  test('OnCue W02 业务词与单字简写保持隔离 · '+text,()=>{
    assert.equal(applyAuthorization(text).event.kind,'none')
    assert.equal(applyAuthorization(text,true).event.kind,'none')
  })

for(const [text,action,expected] of [
  ['推送就算了吧','push',[commit,release,remove]],['推送还是算了','push',[commit,release,remove]],
  ['推送算了','push',[commit,release,remove]],['提交就算了吧','commit',[push,release,remove]],
  ['发布就算了','release',[commit,push,remove]],['删除旧文件就算了吧','delete',[commit,push,release]],
  ['更正：推送就算了吧','push',[commit,release,remove]]
] as const)test('OnCue W02 指明动作后反悔 · '+text,()=>{
  assert.equal(renderAuthorization(parseAuthorization(allActions+text)),expected.join('、'))
  const {event}=applyAuthorization(text,true)
  assert.equal(event.kind,'revoke')
  assert.deepEqual(event.actions,[action])
})

for(const text of ['推送通知就算了吧','发布说明还是算了','提交表单就算了','推一下算了','推倒重来算了'])
  test('OnCue W02 业务动作反悔不改变交付范围 · '+text,()=>{
    assert.equal(applyAuthorization(text,true).event.kind,'none')
    assert.equal(renderAuthorization(parseAuthorization('请提交并推送。'+text)),both)
  })

for(const [action,phrases,remaining] of [
  ['push',['不允许推送','不允许推','不准推送','不准再推了','先别再自动推了','不要再直接推了','别推到远程了','先别推到远程仓库了',
    '推送先算了','推送还是先算了吧','请不要再自动推到远端了'],[commit,release,remove]],
  ['commit',['不允许提交','提交先算了吧'],[push,release,remove]],
  ['delete',['不允许删除旧文件','别再自动删了','删除旧文件先算了'],[commit,push,release]],
  ['release',['不允许发布','别再自动发了','发布先算了吧'],[commit,push,remove]]
] as const)for(const phrase of phrases)test('OnCue X02 复合撤销只收紧点明的动作 · '+phrase,()=>{
  assert.equal(renderAuthorization(parseAuthorization(allActions+phrase)),remaining.join('、'))
  for(const reply of [false,true]) {
    const {event}=applyAuthorization(phrase,reply)
    assert.equal(event.kind,'revoke')
    assert.deepEqual(event.actions,[action])
  }
})

for(const phrase of ['别再自动推倒重来','不允许再发消息','请不要再自动删掉按钮','推送通知先算了','推到远程','自动推了'])
  test('OnCue X02 简写与业务动词边界 · '+phrase,()=>{
    assert.equal(applyAuthorization(phrase,true).event.kind,'none')
    assert.equal(applyAuthorization(phrase).event.kind,'none')
  })

for(const phrase of ['不允许自动交付','不准再自动交付','全部不要','都不要'])test('OnCue X02 整体禁止 · '+phrase,()=>{
  assert.deepEqual(applyAuthorization(phrase,true).event.actions,['commit','push','release','delete'])
  assert.equal(renderAuthorization(parseAuthorization(allActions+phrase)),'')
})

for(const text of ['请勿交付','请勿自动交付','请勿执行任何交付操作','别再自动交付','不要再交付','请勿再自动交付'])
  test('OnCue W02 明确禁止全部交付 · '+text,()=>{
    assert.equal(renderAuthorization(parseAuthorization(allActions+text)),'')
    const result=applyAuthorization(text,true)
    assert.equal(result.event.kind,'revoke')
    assert.deepEqual(result.event.actions,['commit','push','release','delete'])
  })

test('点名主力开发只授权整句明确交付，补充消息和条件句不能新增授权',()=>{
  const direct='直接使用@主力开发 将餐后评价代码提交推送到dev-20261228分支'
  assert.deepEqual(parseDeliveryRequest(direct),{commit:true,push:true,branch:'dev-20261228',subject:'餐后评价'})
  assert.equal(applyAuthorization(direct,true).event.kind,'none')
  for(const text of ['只分析，不要'+direct,'测试通过后'+direct,'@主力开发 将登录代码提交到dev分支吗？','@主力开发 将等我同意的代码提交','他说“'+direct+'”']) {
    assert.equal(parseDeliveryRequest(text),undefined,text)
    assert.equal(applyAuthorization(text).authorization.push,false,text)
    assert.equal(applyAuthorization(text).authorization.commit,false,text)
  }
  for(const text of ['提交刚才修改的代码','请提交一下代码','直接提交代码','帮我把刚刚修改的代码提交'])
    assert.deepEqual(parseDeliveryRequest(text),{commit:true,push:false},text)
})
