import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {OrganizationService,resolveInput} from '../desktop/organization'
import {stepSources} from '../desktop/queueSource'
import {plans,windowFor} from './authFixture'

/** 在本轮空目录建立同仓两个真实工作树，避开全局配置、远端和模板。两份同名目录只有本地虚构标记不同。 */
function worktrees(root:string) {
  const git=process.env.BANDI_TEST_GIT
  assert.ok(git&&isAbsolute(git))
  const parents=['甲','乙'].map(name=>join(root,name))
  const empty=join(root,'空模板'),[main,second]=parents.map(dir=>join(dir,'站点'))
  for (const dir of [...parents,empty,main]) mkdirSync(dir)
  const {SystemRoot,WINDIR}=process.env
  const env={SystemRoot,WINDIR,PATH:'',HOME:root,USERPROFILE:root,XDG_CONFIG_HOME:root,GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:join(root,'空配置'),GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',
    GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:root,LC_ALL:'C'}
  /** 命令仅在本轮主目录中同步执行，超时中止。禁止继承外部钩子、输入设备或终端确认。 */
  const run=(args:string[])=>execFileSync(git,['-c','user.name=sample','-c','user.email=demo@example.invalid',
    '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:main,windowsHide:true,
    timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  run(['init','--template='+empty])
  writeFileSync(join(main,'灯会清单.md'),'仅项目甲可见的虚构标记',{flag:'wx'})
  run(['add','--','灯会清单.md'])
  run(['commit','-m','虚构样本'])
  // 用本地 Git 确认两目录共享同一提交但物理检出不同。组织索引器只能检查各自元数据。
  run(['worktree','add','--detach',second,'HEAD'])
  assert.equal(run(['rev-parse','HEAD']),run(['-C',second,'rev-parse','HEAD']))
  writeFileSync(join(second,'灯会清单.md'),'仅项目乙可见的虚构标记')
  return parents
}

/** 同一公共 Bot 逐个在两个项目和两个团队任职。仅预览已授的档案和记忆，不能作为模型收到内容的证据。 */
export function organization(db:DatabaseSync,root:string) {
  const parents=worktrees(root),service=new OrganizationService(db)
  let view=service.handle({op:'open',requestId:randomUUID()}).view!
  const personal=view.scope.id
  const contexts:{scopeId:string;postId:string;revision:number;name:string;resource?:string}[]=[]
  /** 每次按最新范围形成独立请求，防止上一范围的会话号或修订隐式生效。 */
  function intent(op:string,data:object={}) {
    return {op,requestId:randomUUID(),scopeId:view.scope.id,revision:view.scope.revision,...data}
  }
  /** 仅在原请求成功时更新当前视图，筛选和任职均走真实组织入口。 */
  function run(op:string,data:object={},paths:string[]=[]) {
    const action=intent(op,data)
    const next=service.handle(action,paths)
    assert.equal(next.requestId,action.requestId)
    assert.equal(next.error,undefined)
    if (next.view) view=next.view
    return next
  }
  let exclusive='',memoryId=''
  for (const [index,name] of ['项目甲','项目乙','团队甲','团队乙'].entries()) {
    const config={botId:'research',engine:index%2?'Antigravity':'Codex',skills:['项目跟进']}
    if (index<2) {
      // 同名的两个工作树逐一由选框授予。路径不得直接出现在网页发起的确认中。
      const choices=run('pick',{},[parents[index]]).candidates!
      assert.deepEqual(choices.map(row=>row.name),['站点'])
      const rows=run('preview',{ids:choices.map(row=>row.id)}).preview!
      run('project',{name,...config,selection:rows.map(({id,name})=>({id,alias:name}))})
      const resource=view.resources[0]
      assert.equal(resource.modules[0].repository,index?'Git 工作树':'Git')
      run('configure',{postId:view.posts[0].id,engine:config.engine,skills:config.skills,resources:[resource.id]})
    } else {
      run('team',{name})
      run('appoint',config)
    }
    const postId=view.posts[0].id
    if (!index) {
      run('appoint',{botName:'仅甲复核者',engine:'Codex',skills:['代码复核']})
      exclusive=view.posts[1].botId
    } else {
      // 乙和两个团队不能任命甲的专属成员，也不能撤销甲的记忆或借用其目录。
      assert.ok(!view.bots.some(bot=>bot.id===exclusive))
      assert.equal(service.handle(intent('appoint',{...config,botId:exclusive})).error,'SCOPE_DENIED')
      assert.equal(service.handle(intent('forget',{postId,memoryId})).error,'SCOPE_DENIED')
      const foreign={postId,engine:config.engine,skills:config.skills,resources:[contexts[0].resource]}
      assert.ok(service.handle(intent('configure',foreign)).error)
    }
    run('draft',{postId,body:'虚构草稿仅属'+name,override:''})
    run('remember',{postId,body:'虚构记忆仅属'+name})
    if (!index) memoryId=view.posts[0].memories[0].id
    contexts.push({scopeId:view.scope.id,postId,revision:view.scope.revision,name,resource:view.resources[0]?.id})
    run('select',{targetId:personal})
  }
  assert.notEqual(contexts[0].resource,contexts[1].resource)
  for (const [i,{scopeId,postId,revision,name,resource}] of contexts.entries()) {
    const key={scopeId,postId,revision}
    const input=resolveInput(db,key)
    assert.equal(input.botId,'research')
    assert.equal(input.draft,'虚构草稿仅属'+name)
    assert.equal(input.engine,i%2?'Antigravity':'Codex')
    // 对照原授予的精确来源，不凭文件名、昵称或“无明显泄露”通过。
    assert.deepEqual(input.memories.map(row=>row.body),['虚构记忆仅属'+name])
    assert.deepEqual(input.sources.map(row=>row.id),resource?[resource]:[])
    for (const other of contexts) if (other.postId!==postId)
      assert.throws(()=>resolveInput(db,{...key,postId:other.postId}),/SCOPE_DENIED/)
  }
  const {scopeId,postId,revision}=contexts[0]
  run('select',{targetId:scopeId})
  run('forget',{postId,memoryId})
  assert.throws(()=>resolveInput(db,{scopeId,postId,revision}),/REVISION_CONFLICT/)
  assert.deepEqual(resolveInput(db,{scopeId,postId,revision:view.scope.revision}).memories,[])
  return {scopeId,reviewer:view.posts[1].id}
}

/** 在上面同一项目做两次新分工，不从个人草案推导组织权限。仅首个分工的复核步覆盖，后续仍取任职默认。 */
export function override(db:DatabaseSync,{scopeId,reviewer}:ReturnType<typeof organization>) {
  const send=windowFor(db,scopeId)
  const {submit,edit}=plans(send,scopeId)
  for (const override of ['Antigravity',''] as const) {
    const initial=submit({kind:'new',scopeId,entry:'project',body:'本地复核虚构灯会资料'}).model!
    const {form}=initial,step=form.steps[0]
    form.acceptance='保留灯会站点代号与核销码有效期，列明限制。'
    form.steps=[{...step,key:'start',title:'整理灯会资料',input:'只整理指定资料。',resourceIds:[]},
      {...step,key:'check',title:'独立复核',postId:reviewer,override,independent:true,
        skill:'代码复核',dependsOn:['start'],input:'复核原站点和期限，不调用外部服务。',resourceIds:[]}]
    // 对照已确认版本解析到的启动来源。不给任何一步分配启动许可，不用实际调用验证配置变化。
    const checked=edit(initial,{kind:'review',form}).model!
    const {taskId}=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
    assert.ok(taskId)
    assert.deepEqual(stepSources(db,scopeId,taskId).map(row=>row.engine),['Codex',override||'Codex'])
  }
}
