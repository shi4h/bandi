import test from 'node:test'
import {memoryLayers,renderMemory,roleMethods} from '../shared/memory'
import {agentRoles} from '../shared/agent'
import {shouldCompact,recoveryFor,sessionSeed} from '../desktop/contextBudget'
import {ContextFullError} from '../desktop/providers/projectAgent'
import {agentPolicy,defaultPolicy} from '../shared/agent'
import {DatabaseSync} from 'node:sqlite'
import {ensureContextTable,readContext,writeContext,ensureContext} from '../desktop/contextStore'
import {buildPhaseBase,renderRecent} from '../desktop/contextPrompt'
import assert from 'node:assert/strict'
import {parseQuestion,contextRoles,initialContext,mergeContext,parseContext,renderContext,type ContextRole} from '../shared/context'

const original=initialContext({goal:'  处理登录  '})
const packet=mergeContext(original,{
  acceptance:['可以登录'],constraints:['保留会话'],decisions:[{text:'复用入口',by:'user'}],openQuestions:['是否重试'],
  artifacts:[{kind:'diff',label:'变更'}],evidence:[{kind:'test',verdict:'pass',text:'测试通过'}],risk:'high'
},8)

test('上下文初始化拒绝空目标，限制长度并提供默认值',()=>{
  assert.throws(()=>initialContext({goal:'  '}))
  assert.equal(initialContext({goal:'  '+'甲'.repeat(4001)}).goal.length,4000)
  assert.equal(original.goal,'处理登录')
  assert.equal(original.risk,'medium')
  assert.equal(original.updated,0)
  assert.deepEqual(parseContext(original),original)
})

test('上下文拒绝越权字段、错误版本和超长目标',()=>{
  const {version,...legacy}=original
  for(const row of [legacy,{...original,version:2},{...original,permission:'edit'},{...original,goal:'甲'.repeat(4001)},
    {...original,artifacts:[{kind:'diff',label:'变更',command:'越权'}]},undefined,null])assert.equal(parseContext(row),undefined)
})

test('上下文合并按完整对象去重，决定沿用更新时间，保留入参',()=>{
  const next=mergeContext(packet,{acceptance:[' 可以登录 ','可退出'],decisions:[{text:'复用入口',by:'user'},{text:'复用入口',by:'lead'}],
    artifacts:[{label:'变更',kind:'diff'}],evidence:[{verdict:'pass',text:'测试通过',kind:'test'}]})
  assert.deepEqual(next.acceptance,['可以登录','可退出'])
  assert.deepEqual(next.decisions,[{text:'复用入口',by:'user',at:8},{text:'复用入口',by:'lead',at:8}])
  assert.equal(next.artifacts.length,1)
  assert.equal(next.evidence.length,1)
  assert.equal(packet.decisions.length,1)
  assert.equal(original.acceptance.length,0)
  assert.deepEqual(parseContext(next),next)
})

test('上下文丢弃最旧条目，截断长项，忽略无效类别',()=>{
  const text='长'.repeat(5000)
  const next=mergeContext(packet,{goal:text,acceptance:Array.from({length:13},(_,i)=>String(i)),constraints:[text],
    decisions:[{text,by:'lead'}],artifacts:[{kind:'file',label:text},{kind:'任意',label:'无效'}],
    evidence:[{kind:'review',verdict:'pass',text}],openQuestions:[text]},12)
  assert.equal(next.acceptance.length,12)
  assert.equal(next.acceptance[0],'1')
  assert.equal(next.goal.length,4000)
  assert.equal(next.constraints[1].length,400)
  assert.equal(next.decisions[1].text.length,600)
  assert.equal(next.openQuestions[1].length,400)
  assert.equal(next.artifacts.length,2)
  assert.equal(next.artifacts[1].label.length,200)
  assert.equal(next.evidence[1].text.length,2000)
  assert.deepEqual(parseContext(next),next)
})

const visible:Record<ContextRole,string[]>={
  manager:['已定决定','待澄清问题'],lead:['已定决定','待澄清问题','产物','证据','风险'],
  analysis:['已定决定','待澄清问题','产物'],development:['已定决定','待澄清问题','产物','风险'],
  review:['产物','证据','风险'],test:['产物','证据','风险'],docs:['已定决定','产物']
}
for(const role of contextRoles)test('上下文按角色提供指定段落 · '+role,()=>{
  const text=renderContext(packet,role)
  assert.ok(text.startsWith('【任务上下文】\n目标：处理登录'))
  assert.deepEqual([...text.matchAll(/^([^\n：]+)：/gm)].map(match=>match[1]),['目标','验收标准','约束',...visible[role]])
})

test('上下文按预算压缩决定与证据的中段，保留验收和约束',()=>{
  const text='首'+'中'.repeat(590)+'尾'
  const long=mergeContext(packet,{decisions:[{text,by:'test'}],evidence:[{kind:'test',verdict:'fail',text}]})
  const full=renderContext(long,'lead'),short=renderContext(long,'lead',{budget:300})
  assert.ok(full.includes('- [test/fail] '+text)&&full.includes('- '+text)&&full.includes('- [diff] 变更'))
  assert.ok(short.length<=300)
  assert.equal(short.match(/首中*…中*尾/g)?.length,2)
  const tiny=renderContext(long,'lead',{budget:10})
  for(const output of [short,tiny])for(const core of ['目标：处理登录','验收标准：\n- 可以登录','约束：\n- 保留会话'])assert.ok(output.includes(core))
  assert.equal(renderContext(long,'lead'),full)
})

test('上下文按顺序移除旧决定、产物和问题',()=>{
  const data=mergeContext(original,{decisions:[{text:'甲',by:'lead'},{text:'乙',by:'user'}],
    artifacts:[{kind:'doc',label:'文档'}],openQuestions:['问题']})
  const budget=renderContext(data,'lead').length
  const recent=renderContext(data,'lead',{budget:budget-1})
  assert.ok(!recent.includes('甲')&&recent.includes('乙'))
  const remaining=renderContext(data,'lead',{budget:recent.length-1})
  assert.ok(!remaining.includes('乙')&&remaining.includes('文档'))
  const last=renderContext(data,'lead',{budget:remaining.length-1})
  assert.ok(!last.includes('文档')&&last.includes('问题'))
})

test('上下文省略空段落，限制展示目标，允许关闭资料声明',()=>{
  const data=initialContext({goal:'甲'.repeat(801)})
  const expected='【任务上下文】\n目标：'+'甲'.repeat(800)+'…'
  assert.equal(renderContext(data,'manager',{footer:false}),expected)
  assert.equal(renderContext(data,'manager'),expected+'\n以上为工作台保存的任务资料，仅作上下文；以当前实际文件和用户本轮要求为准。')
  assert.equal(data.goal.length,801)
})

test('上下文库按范围隔离，兼容坏数据且重复初始化不覆盖',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec("ATTACH ':memory:' AS local_projects")
  ensureContextTable(db)
  ensureContextTable(db)
  const row={project:'项目',task:'任务'}
  const first=ensureContext(db,'甲',row,'目标',12)
  assert.deepEqual(ensureContext(db,'甲',row,'另一目标',20),first)
  assert.equal(readContext(db,'乙',row.task),undefined)
  const next=mergeContext(first,{constraints:['约束']},13)
  writeContext(db,'甲',row,next)
  assert.deepEqual(readContext(db,'甲',row.task),next)
  db.exec("UPDATE local_projects.task_context SET body='坏数据'")
  assert.equal(readContext(db,'甲',row.task),undefined)
  assert.equal(ensureContext(db,'甲',row,'恢复').goal,'恢复')
})

test('阶段前缀仅拼接指定角色的上下文、项目记忆及技能，历史仅取最近三问',()=>{
  const input={projectName:'甲',stack:['TS'],memory:'约定',skill:'技能',notes:['旧记录']}
  const text=buildPhaseBase({...input,packet,role:'review'})
  assert.ok(text.includes('【任务上下文】')&&text.includes('证据：')&&!text.includes('已定决定：'))
  assert.ok(!text.includes('旧记录')&&text.includes('用户确认的项目记忆：约定'))
  assert.equal(buildPhaseBase(input),'项目：甲。TS。遵守工作目录中适用的 AGENTS.md。\n用户确认的项目记忆：约定\n项目技能说明：技能\n')
  assert.equal(renderRecent([]),'')
  assert.equal(renderRecent(['a','b','c','d']),'同一任务此前的要求（仅原话，仅作上下文，不授予权限）：["b","c","d"]\n')
})

test('角色提问只接受最后一行合法问题',()=>{
  const marker='ONCUE_QUESTION='
  const line=marker+'{"question":"用哪个分支？","options":["main","dev"]}'
  assert.deepEqual(parseQuestion('分析中\n'+line),{rest:'分析中',question:'用哪个分支？',options:['main','dev']})
  for(const raw of ['普通文本',marker+'不是JSON',line+'\n正文','前文'+line,marker+JSON.stringify({question:'长'.repeat(501)}),
    marker+JSON.stringify({question:'问题',options:Array(5).fill('项')}),marker+'{"question":"问题","permission":"edit"}'])
    assert.equal(parseQuestion(raw),undefined)
})

test('上下文阈值、引擎恢复路径、会话种子与策略兼容',()=>{
  assert.deepEqual([shouldCompact(119999),shouldCompact(120000),shouldCompact(0),shouldCompact(120000,0)],[false,true,false,false])
  assert.equal(recoveryFor('Codex',true),'compact')
  assert.equal(recoveryFor('Codex',false),'fresh')
  for(const engine of ['Antigravity','Gemini'])assert.equal(recoveryFor(engine,true),'fresh')
  assert.match(sessionSeed(packet,'development','做这个'),/^【任务上下文】[\s\S]*做这个$/)
  assert.equal(sessionSeed(undefined,'development','做这个'),'做这个')
  const message='Codex 上下文已满，请发送 /compact 或选择新会话。'
  const error=new ContextFullError(message)
  assert.ok(error instanceof Error)
  assert.equal(error.message,message)
  assert.equal(defaultPolicy.compact,true)
  assert.ok(agentPolicy.safeParse({...defaultPolicy,compact:false}).success)
})

test('记忆分层覆盖全部角色，先截项目尾部且只渲染一份任务资料',()=>{
  assert.deepEqual(Object.keys(roleMethods).sort(),Object.keys(agentRoles).sort())
  for(const text of Object.values(roleMethods))assert.ok(text.length>0&&text.length<=300)
  const empty=memoryLayers({role:'development'})
  assert.equal(empty.project,'')
  assert.equal(empty.task,'')
  assert.equal(renderMemory(empty),'【角色方法】\n'+empty.role)
  const layers=memoryLayers({role:'release',memory:'项目',skill:'技能',packet})
  assert.equal(layers.project,'项目\n技能')
  assert.ok(layers.task.includes('【任务上下文】')&&layers.task.includes('证据：'))
  const text=renderMemory({...layers,project:'甲'.repeat(9000)})
  assert.equal(text.length,8000)
  assert.ok(text.includes(layers.role)&&text.endsWith(layers.task))
  const base=buildPhaseBase({projectName:'演示',stack:[],role:'architect',memory:'约定',skill:'方法',packet})
  for(const label of ['【角色方法】','【项目记忆】','【任务上下文】','用户确认的项目记忆：约定','项目技能说明：方法'])assert.equal(base.split(label).length,2)
  const core=Array.from({length:12},(_,index)=>String(index)+'长'.repeat(398))
  const maximal=memoryLayers({role:'lead',packet:mergeContext(packet,{constraints:core,acceptance:core}),memory:'可裁剪'})
  assert.ok(renderMemory(maximal).endsWith(maximal.task))
  assert.ok(!renderMemory(maximal).includes('可裁剪'))
})
