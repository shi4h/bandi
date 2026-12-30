import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {resolveCheckoutItem} from '../desktop/checkoutFiles'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentRun} from '../desktop/providers/projectAgent'
import type {AgentCommand,AgentStart} from '../shared/agent'
import {parseDiffFiles} from '../src/DiffViewer'

const tinyPng=Buffer.from([
  0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,
  0x00,0x00,0x00,0x0d,0x49,0x48,0x44,0x52,
  0x00,0x00,0x00,0x01,0x00,0x00,0x00,0x01,
  0x08,0x06,0x00,0x00,0x00,0x1f,0x15,0xc4,0x89
])

function setup(t:TestContext,reply?:(run:AgentRun)=>Promise<void>) {
  const dir=mkdtempSync(join(tmpdir(),'quick-ux-'))
  const records=new Records(dir)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir)
  const projectPath=join(dir,'demo')
  mkdirSync(join(projectPath,'src'),{recursive:true})
  writeFileSync(join(projectPath,'src','app.ts'),'export const ok=true\n')
  writeFileSync(join(projectPath,'.env'),'SECRET=123\n')
  const outsideFile=join(dir,'outside.txt')
  writeFileSync(outsideFile,'secret outside')
  symlinkSync(outsideFile,join(projectPath,'escape.txt'))
  const project=projects.add(scopeId,botId,projectPath)
  const manager=records.agents=new AgentManager(records,engine=>({engine,file:'',version:'',env:{},current:()=>true}),async run=>{
    if(reply)return reply(run)
    if(run.prompt.includes('拟定需求方案')) {
      run.text(JSON.stringify({goal:'调整按钮',logic:'更新文案',scope:'src/app.ts',acceptance:'构建通过'}))
      return
    }
    run.text('[PASS] 完成')
  })
  const channel=new Channel(records)
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  assert.equal(channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()}).error,undefined)
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  function send(command:AgentCommand) {
    const response=channel.handle({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  async function waitIdle() {
    for(let i=0;i<80;i++) {
      const state=send({kind:'list',project}).view!
      if(!state.busy.length)return state
      await new Promise(resolve=>setTimeout(resolve,15))
    }
    throw Error('timeout')
  }
  async function startDraft(text:string,extra:Partial<AgentStart>={}) {
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(text,view.chatId)
    return send({kind:'start',project,role:'auto',engine:'',permission:'edit',fresh:false,worktree:false,review:false,test:false,plan:true,...extra})
  }
  return {dir,project,projectPath,records,view,send,waitIdle,startDraft}
}

test('Diff 解析器按文件拆分 unified diff 并统计增删行数，非标准内容优雅回退',()=>{
  const sample=[
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    ' const a=1',
    '-const b=2',
    '+const b=3',
    '+const c=4',
    'diff --git a/src/b.ts b/src/b.ts',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new'
  ].join('\n')
  const files=parseDiffFiles(sample)
  assert.equal(files.length,2)
  assert.equal(files[0].path,'src/a.ts')
  assert.equal(files[0].added,2)
  assert.equal(files[0].removed,1)
  assert.equal(files[1].path,'src/b.ts')
  assert.equal(files[1].added,1)
  assert.equal(files[1].removed,1)
  assert.deepEqual(parseDiffFiles('变更0'),[])
})

test('reveal 路径校验仅放行检出目录内普通文件，严格拦截越界、软链与敏感文件',t=>{
  const {project,projectPath,send}=setup(t)
  const okRoot=send({kind:'reveal',project,app:'finder'})
  assert.equal(okRoot.accepted,true)
  assert.equal(okRoot.location,projectPath)

  const okFile=send({kind:'reveal',project,path:'src/app.ts',app:'editor'})
  assert.equal(okFile.accepted,true)
  assert.equal(okFile.location,join(projectPath,'src','app.ts'))

  assert.throws(()=>resolveCheckoutItem(projectPath,'../outside.txt'),/SCOPE_DENIED/)
  assert.throws(()=>resolveCheckoutItem(projectPath,'escape.txt'),/SCOPE_DENIED/)
  assert.throws(()=>resolveCheckoutItem(projectPath,'.env'),/SCOPE_DENIED/)
  assert.ok(send({kind:'reveal',project,path:'../outside.txt',app:'editor'}).error)
  assert.ok(send({kind:'reveal',project,path:'escape.txt',app:'editor'}).error)
  assert.ok(send({kind:'reveal',project,path:'.env',app:'editor'}).error)
})

test('attachImage 校验图片魔数与大小并写入隔离附件目录，拒绝伪造格式',t=>{
  const {send}=setup(t)
  const ok=send({kind:'attachImage',mime:'image/png',data:tinyPng.toString('base64')})
  assert.equal(ok.accepted,true)
  assert.ok(ok.attachment?.path&&existsSync(ok.attachment.path))
  assert.deepEqual(readFileSync(ok.attachment.path),tinyPng)

  const forged=send({kind:'attachImage',mime:'image/png',data:Buffer.from('not a png at all').toString('base64')})
  assert.equal(forged.accepted,undefined)
  assert.match(forged.error??'',/不支持的图片格式/)
})

test('快捷交付 deliver 不覆盖现有草稿，校验任务版本与分支后进入受控预检',async t=>{
  const {project,records,view,send,waitIdle,startDraft}=setup(t)
  const started=await startDraft('快速改一下按钮文案',{plan:undefined})
  assert.equal(started.accepted,true)
  const afterRun=await waitIdle()
  const task=afterRun.tasks![0]
  assert.ok(task)

  // 写入正在编辑的新草稿，验证 deliver 绝不覆盖它。
  records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run('正在写的另一条草稿',view.chatId)

  const badBranch=send({kind:'deliver',project,taskId:task.id,latest:task.latest,push:false,branch:'refs/heads/bad'})
  assert.match(badBranch.error??'',/分支名格式无效/)

  const stale=send({kind:'deliver',project,taskId:task.id,latest:randomUUID(),push:false})
  assert.match(stale.error??'',/任务已有新进展/)

  const ok=send({kind:'deliver',project,taskId:task.id,latest:task.latest,push:true,branch:'dev'})
  assert.equal(ok.accepted,true)
  await waitIdle()
  assert.equal(records.locate().draft.body,'正在写的另一条草稿')
  const latestJob=send({kind:'list',project,taskId:task.id}).view!.jobs.at(-1)!
  assert.equal(latestJob.confirmedPlan?.delivery?.commit,true)
  assert.equal(latestJob.confirmedPlan?.delivery?.push,true)
  assert.equal(latestJob.confirmedPlan?.delivery?.branch,'dev')
})
