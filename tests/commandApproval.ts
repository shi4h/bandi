import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {linkSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {LocalProjects} from '../desktop/localProjects'
import {projectTurn,type AgentRun} from '../desktop/providers/projectAgent'
import {Records} from '../desktop/records'
import type {AgentCommand} from '../shared/agent'

function workspace(t:TestContext) {
  const parent=realpathSync.native(tmpdir())
  // 沿用 W20 的 Mac 临时目录选择，项目登记会排除 /private 祖先。
  const local=process.platform==='darwin'&&parent.startsWith('/private/')
  const root=mkdtempSync(join(local?process.cwd():parent,'oncue-approval-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'scripts'))
  writeFileSync(join(root,'package.json'),JSON.stringify({scripts:{test:'node scripts/test.mjs'}}))
  writeFileSync(join(root,'scripts/test.mjs'),'// version A')
  return root
}

test('分支查询、脚本、扩参和组合命令不能自动取得许可',async t=>{
  const cwd=workspace(t)
  const commands=['git branch --show-current','npm test','node scripts/test.mjs','pnpm test --filter demo','git branch demo',
    'git diff --output=sample','git status & echo demo',"/bin/zsh -lc 'git status'",'git status && npm test',
    'pnpm run typecheck','npx tsc --noEmit','cd demo && pnpm test','NODE_ENV=test vitest run','git status',
    'echo ok','git commit -m test','git push origin main','npm test && git push','npm test; echo demo',
    'npm test | echo demo','npm test $(echo demo)','node -e "0"','cd .. && npm test','PATH=/tmp/demo npm test']
  const decisions=codex(t,commands.map(command=>({command,cwd})))
  await projectTurn(runAt(cwd,async request=>{
    assert.deepEqual(request.options,['拒绝','允许一次'])
    return '拒绝'
  }))
  assert.deepEqual(decisions,commands.map(()=>'decline'))
})

type Request={command:string;cwd:string;[key:string]:unknown}

/** 用内存管道回送审批决定，申请中的命令只作字符串，绝不交给 shell。 */
function codex(t:TestContext,requests:Request[],batched=false) {
  const decisions:string[]=[]
  const probe=t.mock.method(cp,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.once('close',()=>child.emit('close'))
    const ids={threadId:'thread',turnId:'turn'}
    let batch=''
    function send(frame:object) {
      const line=JSON.stringify(frame)+'\n'
      if(batch)batch+=line
      else child.stdout.write(line)
    }
    function next() {
      const request=requests.shift()
      if(!request) {
        send({method:'turn/completed',params:{...ids,turn:{id:'turn',status:'completed'}}})
        return
      }
      const itemId='cmd-'+decisions.length
      const {itemCommand,expanded,replace,otherTurn,...params}=request
      const item={type:'commandExecution',id:itemId,command:itemCommand??request.command,cwd:request.cwd,
        additionalPermissions:expanded?{files:true}:undefined}
      if(otherTurn)send({method:'turn/started',params:{threadId:ids.threadId,turn:{id:otherTurn}}})
      send({method:'item/started',params:{...ids,item}})
      send({method:'item/commandExecution/requestApproval',id:itemId,params:{...ids,itemId,...params}})
      if(replace)send({method:'item/started',params:{...ids,item:{...item,command:'npm test'}}})
    }
    child.stdin.on('data',line=>{
      const {id,method,params,result}=JSON.parse(line.toString())
      if(method==='initialized')return
      if(!method) {
        decisions.push(result?.decision??'unsupported')
        return next()
      }
      const responses:Record<string,object>={initialize:{userAgent:'oncue/1'},'config/read':{config:{}},
        'thread/start':{thread:{id:'thread'},cwd:params.cwd,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly'}},
        'thread/resume':{thread:{id:'thread'},cwd:params.cwd,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly'}},
        'turn/start':{turn:{id:'turn'}}}
      assert.ok(responses[method],method)
      if(batched&&method==='turn/start') {
        batch=JSON.stringify({id,result:responses[method]})+'\n'
        next()
        const frames=batch
        batch=''
        child.stdout.write(frames)
        return
      }
      send({id,result:responses[method]})
      if(method==='turn/start')setImmediate(next)
    })
    return child
  })
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  return decisions
}

function runAt(cwd:string,ask:AgentRun['ask']):AgentRun {
  return {cwd,ask,client:{engine:'Codex',file:join(cwd,'fixture.exe'),env:{},version:'1',current:()=>true},model:'',
    permission:'ask',prompt:'核对',signal:AbortSignal.timeout(3000),mcp:false,valid:()=>true,
    sessionReady:()=>{},step:()=>{},text:()=>{},diff:()=>{},tokens:()=>{}}
}

for(const batched of [true,false])test('Codex 启动应答和首条命令'+(batched?'合批':'分开')+'发送仍逐次确认',async t=>{
  const cwd=workspace(t),query={cwd,command:'git branch --show-current'}
  const decisions=codex(t,[query,query],batched)
  let asked=0
  await projectTurn(runAt(cwd,async request=>{
    assert.deepEqual(request.options,['拒绝','允许一次'])
    return ++asked===1?'允许一次':'拒绝'
  }))
  assert.deepEqual(decisions,['accept','decline'])
  assert.equal(asked,2)
})

test('Codex 单次同意只对申请时的清单和直接脚本有效，变化后重新申请',async t=>{
  const cwd=workspace(t)
  const decisions=codex(t,Array.from({length:3},()=>({cwd,command:'npm test'})))
  let asked=0
  await projectTurn(runAt(cwd,async(_request,_files,command)=>{
    assert.ok(command?.current())
    if(++asked===1)writeFileSync(join(cwd,'scripts/test.mjs'),'// version B')
    if(asked===2)writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node scripts/test.mjs',posttest:'echo ok'}}))
    return '允许一次'
  }))
  assert.deepEqual(decisions,['decline','decline','accept'])
})

test('项目测试的字面参数逐次展示并绑定，换参或等待时替换入口均拒绝',async t=>{
  const cwd=workspace(t)
  const watch={cwd,command:'npm run test -- --watch'}
  const once={cwd,command:'pnpm test --watch=false'}
  const decisions=codex(t,[watch,watch,once,once,{...watch,itemCommand:once.command}])
  const asked:string[]=[]
  await projectTurn(runAt(cwd,async request=>{
    asked.push(request.detail.split('\n')[0])
    if(asked.length===3)writeFileSync(join(cwd,'scripts/test.mjs'),'// changed')
    return asked.length===2?'拒绝':'允许一次'
  }))
  assert.deepEqual(decisions,['accept','decline','decline','accept','decline'])
  assert.deepEqual(asked,[watch.command,watch.command,once.command,once.command])
})

test('测试脚本仅在未选择报告分支时可确认，仍绑定字面报告依赖并拒绝实际动态加载',async t=>{
  const cwd=workspace(t)
  const source=["const one=process.argv.includes('--report'),two=process.argv.includes('--file-report')",
    'const report=one||two',"if(report){await import('./report.mjs')}"]
  writeFileSync(join(cwd,'scripts/test.mjs'),source.join('\n'))
  writeFileSync(join(cwd,'scripts/report.mjs'),'// A')
  const command='npm run test -- --watch'
  const decisions=codex(t,Array.from({length:5},()=>({cwd,command})))
  let asked=0
  await projectTurn(runAt(cwd,async()=>{
    if(++asked===2)writeFileSync(join(cwd,'scripts/report.mjs'),'// B')
    if(asked===4)writeFileSync(join(cwd,'scripts/test.mjs'),source.join('\n').replace('--report','--watch'))
    return '允许一次'
  }))
  assert.deepEqual(decisions,['accept','decline','accept','decline','decline'])
  assert.equal(asked,4)
})

test('参数被改写、钩子换参或加载目标不明时，不能推断动态分支未执行',async t=>{
  const root=workspace(t)
  const requests=["process.argv.push('--report')",'', ''].map((prefix,index)=>{
    const cwd=join(root,'demo'+index)
    mkdirSync(join(cwd,'scripts'),{recursive:true})
    const target=index===2?'process.env.ENTRY':"'./report.mjs'"
    writeFileSync(join(cwd,'scripts/report.mjs'),'// report')
    writeFileSync(join(cwd,'scripts/test.mjs'),prefix+"\nif(process.argv.includes('--report'))await import("+target+")")
    const test='node scripts/test.mjs'
    writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test,posttest:index===1?test:undefined}}))
    return {cwd,command:'npm run test -- --watch'}
  })
  const decisions=codex(t,requests)
  await projectTurn(runAt(root,async()=> '允许一次'))
  assert.deepEqual(decisions,['decline','decline','decline'])
})

test('包管理器内置动作、配置与工作区选项、动态和组合参数均不能当作项目脚本透传',async t=>{
  const cwd=workspace(t)
  const scripts={test:'node scripts/test.mjs',install:'echo ok',exec:'echo ok',add:'echo ok',dev:'echo ok'}
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts}))
  const commands=['pnpm install','pnpm exec','pnpm add --watch','npm dev','npm run test --watch',
    'pnpm test --filter demo','npm run test -- --workspace demo','npm run test -- --config=demo',
    'npm run test -- --watch && echo ok','pnpm test --watch | echo ok','pnpm test --watch=$FLAG',
    'npm run test -- --import=./entry.mjs','npm run test -- --watch; echo ok','npm run test -- ../outside']
  const decisions=codex(t,commands.map(command=>({command,cwd})))
  await projectTurn(runAt(cwd,async()=> '允许一次'))
  assert.deepEqual(decisions,commands.map(()=> 'decline'))
})

test('pnpm dev 逐层核验同仓 build、start 及其前后置脚本，变更后须重新确认',async t=>{
  const cwd=workspace(t)
  const scripts={dev:'pnpm build && pnpm start',build:'tsc --noEmit && vite build && node scripts/build.mjs',
    start:'electron .',prestart:'node scripts/test.mjs'}
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts,main:'dist/main.cjs'}))
  writeFileSync(join(cwd,'scripts/build.mjs'),"import {build} from 'esbuild'")
  const requests=['pnpm dev','pnpm dev','pnpm dev','pnpm run dev','pnpm dev','electron .','pnpm start']
  const decisions=codex(t,requests.map(command=>({cwd,command})))
  let asked=0
  await projectTurn(runAt(cwd,async request=>{
    assert.deepEqual(request.options,['拒绝','允许一次'])
    if(++asked===2)writeFileSync(join(cwd,'scripts/build.mjs'),'// changed')
    if(asked===3)writeFileSync(join(cwd,'scripts/test.mjs'),'// changed')
    return asked===5?'拒绝':'允许一次'
  }))
  assert.deepEqual(decisions,['accept','decline','decline','accept','decline','decline','decline'])
  assert.equal(asked,5)
})

test('仅清单内的 vite 开发入口可审批，配置变化、嵌套循环和空壳构建均拒绝',async t=>{
  const cwd=workspace(t)
  const scripts={dev:'vite',loop:'npm run loop',build:'echo ok',start:'electron .'}
  const manifest=join(cwd,'package.json')
  writeFileSync(manifest,JSON.stringify({scripts}))
  const commands=['vite','npm run loop','pnpm dev','pnpm dev','pnpm dev','pnpm dev']
  const decisions=codex(t,commands.map(command=>({command,cwd})))
  let asked=0
  await projectTurn(runAt(cwd,async()=>{
    if(++asked===2)writeFileSync(join(cwd,'vite.config.ts'),'// new config')
    if(asked===3)writeFileSync(manifest,JSON.stringify({main:'dist/main.cjs',scripts:{...scripts,dev:'pnpm build && pnpm start'}}))
    return '允许一次'
  }))
  assert.deepEqual(decisions,['decline','decline','accept','decline','decline','decline'])
  assert.equal(asked,3)
})

test('同仓形构建的内建模块和包静态导入可逐次批准，锁文件变化使旧确认失效',async t=>{
  const cwd=workspace(t)
  const scripts={build:'tsc --noEmit && vite build && node scripts/build.mjs'}
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts,devDependencies:{esbuild:'1',vite:'1'}}))
  writeFileSync(join(cwd,'pnpm-lock.yaml'),'lockfileVersion: 9\n')
  writeFileSync(join(cwd,'tsconfig.json'),'{}')
  writeFileSync(join(cwd,'vite.config.mts'),"import { defineConfig } from 'vite'\nexport default defineConfig({base:'./'})")
  writeFileSync(join(cwd,'scripts/build.mjs'),[
    "import { join } from 'node:path'", "import { build } from 'esbuild'",
    "await build({entryPoints:[join('src','demo.ts')],write:false})"
  ].join('\n'))
  const decisions=codex(t,Array.from({length:3},()=>({cwd,command:'pnpm build'})))
  let asked=0
  let detail=''
  await projectTurn(runAt(cwd,async request=>{
    detail=request.detail
    if(++asked===2)writeFileSync(join(cwd,'pnpm-lock.yaml'),'lockfileVersion: 9\n# revised\n')
    return '允许一次'
  }))
  assert.deepEqual(decisions,['accept','decline','accept'])
  assert.equal(asked,3)
  assert.match(detail,/^pnpm build\n.*静态依赖.*锁文件.*运行时/)
})

test('构建串末段脚本在审批期间被替换，旧同意拒绝，新申请可确认',async t=>{
  const cwd=workspace(t),entry=join(cwd,'scripts/build.mjs')
  const build='tsc --noEmit && vite build && node scripts/build.mjs'
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{build}}))
  writeFileSync(entry,'// 合成入口 A')
  const command="/bin/zsh -lc 'pnpm run build'"
  const decisions=codex(t,[{cwd,command},{cwd,command}])
  let asked=0
  await projectTurn(runAt(cwd,async()=>{
    if(++asked===1) {
      writeFileSync(entry+'.new','// 合成入口 B')
      renameSync(entry+'.new',entry)
    }
    return '允许一次'
  }))
  assert.deepEqual(decisions,['decline','accept'])
  assert.equal(asked,2)
})

test('构建的前后置入口和执行配置均参加答复时的版本复验',async t=>{
  const cwd=workspace(t)
  const scripts={prebuild:'node scripts/pre.mjs',build:'tsc --noEmit && vite build && node scripts/build.mjs',
    postbuild:'node scripts/post.mjs'}
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts}))
  for(const name of ['pre','build','post'])writeFileSync(join(cwd,'scripts',name+'.mjs'),'// initial')
  const changes=['scripts/pre.mjs','scripts/post.mjs','vite.config.mts','tsconfig.json']
  const decisions=codex(t,Array.from({length:5},()=>({cwd,command:'npm run build'})))
  let asked=0
  await projectTurn(runAt(cwd,async()=>{
    const file=changes[asked++]
    if(file)writeFileSync(join(cwd,file),file==='tsconfig.json'?'{}':'// changed')
    return '允许一次'
  }))
  assert.equal(asked,5)
  assert.deepEqual(decisions,['decline','decline','decline','decline','accept'])
})

test('清单内动态路径、嵌套调度、越界或缺失入口不能用不完整的版本审批',async t=>{
  const cwd=workspace(t)
  const scripts={dynamic:'vite build && node "$ENTRY"',nested:'npm run dynamic',
    missing:'tsc --noEmit && node scripts/missing.mjs',outside:'node ../outside.js',
    unknown:'vite build && custom-runner',hook:'node scripts/test.mjs',prehook:'sh scripts/setup.sh'}
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts}))
  const commands=['npm run dynamic','pnpm nested','npm run missing','yarn outside','bun run unknown','npm run hook',
    'npm run absent','npm run hook --workspace demo','node --import ./setup.mjs scripts/test.mjs',
    'npm run missing && node scripts/test.mjs','cd scripts && npm test']
  const decisions=codex(t,commands.map(command=>({cwd,command})))
  let asked=0
  await projectTurn(runAt(cwd,async()=>{asked++;return '允许一次'}))
  assert.deepEqual(decisions,commands.map(()=>'decline'))
  assert.equal(asked,0)
})

test('脚本路径、解释器或执行目录不能确定时拒绝，普通查询仍能单次同意',async t=>{
  const cwd=workspace(t)
  const commands=['./scripts/test.mjs','sh scripts/demo.sh','python3 scripts/demo.py',
    '$RUNNER scripts/test.mjs','./tool','git status && ./tool','pwd','git status','echo ok']
  const decisions=codex(t,commands.map(command=>({cwd,command})))
  const asked:string[]=[]
  await projectTurn(runAt(cwd,async request=>{
    asked.push(request.detail)
    return '允许一次'
  }))
  assert.deepEqual(decisions,[...Array(6).fill('decline'),'accept','accept','accept'])
  assert.equal(asked.length,3)
})

test('本地静态导入和转出逐层绑定，等待期间换件失效，循环引用可重新确认',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'scripts/test.mjs'),"import './next.mjs'\nimport { value } from './index.mjs'")
  writeFileSync(join(cwd,'scripts/next.mjs'),"import './test.mjs'")
  writeFileSync(join(cwd,'scripts/index.mjs'),"export { value } from '../value.mjs'")
  writeFileSync(join(cwd,'value.mjs'),'export const value=1')
  const decisions=codex(t,Array.from({length:4},()=>({cwd,command:'npm test'})))
  let asked=0
  await projectTurn(runAt(cwd,async()=>{
    if(++asked===2)writeFileSync(join(cwd,'value.mjs'),'export const value=2')
    if(asked===3)writeFileSync(join(cwd,'scripts/next.mjs'),'// changed')
    return '允许一次'
  }))
  assert.deepEqual(decisions,['accept','decline','decline','accept'])
  assert.equal(asked,4)
})

test('缺失、越界、动态依赖和别名加载器拒绝，明确的内建导入保留',async t=>{
  const cwd=workspace(t)
  const entries=["import './missing.mjs'","import '../../outside.mjs'","import '../node_modules/demo.mjs'",
    "import './dynamic.mjs'", "import {createRequire as load} from 'node:module'; load(import.meta.url)('./next.mjs')",
    "import * as fs from 'node:fs'; console.log('ready')"]
  writeFileSync(join(cwd,'scripts/dynamic.mjs'),'await import(process.env.ENTRY)')
  const requests=entries.map((source,i)=>{
    const path='scripts/entry'+i+'.mjs'
    writeFileSync(join(cwd,path),source)
    return {cwd,command:'node '+path}
  })
  const decisions=codex(t,requests)
  await projectTurn(runAt(cwd,async()=> '允许一次'))
  assert.deepEqual(decisions,['decline','decline','decline','decline','decline','accept'])
})

test('静态副作用导入逐次确认，动态加载和间接求值拒绝',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'scripts/next.mjs'),'// 合成依赖')
  writeFileSync(join(cwd,'scripts/test.mjs'),"import './next.mjs'")
  writeFileSync(join(cwd,'scripts/loader.mjs'),'await import(process.env.ENTRY)')
  writeFileSync(join(cwd,'scripts/loader.cjs'),"require('./next.mjs')")
  writeFileSync(join(cwd,'scripts/indirect.cjs'),"globalThis['pro'+'cess'].getBuiltinModule('fs').readFileSync('next.mjs')")
  writeFileSync(join(cwd,'scripts/report.mjs'),"console.log('test complete')")
  const commands=['npm test','node scripts/loader.mjs','node scripts/loader.cjs','node scripts/indirect.cjs','node scripts/report.mjs']
  const decisions=codex(t,commands.map(command=>({cwd,command})))
  await projectTurn(runAt(cwd,async()=> '允许一次'))
  assert.deepEqual(decisions,['accept','decline','decline','decline','accept'])
})

test('查询参数引入外部程序、文件输出或写分支时不能沿用普通查询的核验范围',async t=>{
  const cwd=workspace(t)
  const commands=['rg --pre ./helper demo','git diff --output=sample','git branch demo',
    'git log --ext-diff','git branch --show-current','git status -sb','rg demo src']
  const decisions=codex(t,commands.map(command=>({cwd,command})))
  await projectTurn(runAt(cwd,async()=> '允许一次'))
  assert.deepEqual(decisions,['decline','decline','decline','decline','accept','accept','accept'])
})

test('同回合同目录重复查询也要逐次审批，旧答复不能确认下一条命令',async t=>{
  const root=workspace(t),cwd=join(root,'scripts'),child=join(cwd,'demo')
  mkdirSync(child)
  const records=new Records(root)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  records.projects=new LocalProjects(records.db,root)
  const project=records.projects.add(scopeId,botId,cwd)
  const requests:Request[]=[]
  const decisions=codex(t,requests)
  const manager=new AgentManager(records,engine=>({engine,file:join(cwd,'fixture.exe'),env:{},version:'1',current:()=>true}),async run=>{
    if(run.prompt.includes('ONCUE_ROLE='))return run.text('ONCUE_ROLE=development')
    if(run.prompt.includes('本轮职责：主力开发'))return projectTurn(run)
    run.text('[PASS] 核对完成')
  },new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
  t.after(async()=>{await manager.close();records.db.close()})
  const send=(command:AgentCommand)=>manager.handle(records.locate(),command,randomUUID())
  const view=()=>send({kind:'list'}).view!
  const query={command:'git branch --show-current',cwd}
  function start() {
    records.db.prepare('UPDATE chats SET body=? WHERE id=?').run('修改入口',records.locate().chatId)
    const result=send({kind:'start',project,role:'development',engine:'',permission:'ask',fresh:false,worktree:false,review:false,test:false})
    assert.ok(result.accepted,result.error)
    return result.target!
  }
  async function answer(job:string,value:string) {
    const pending=()=>view().jobs.find(row=>row.id===job)?.approvals[0]
    await t.waitFor(()=>assert.ok(pending()||!manager.running))
    const approval=pending()
    assert.ok(approval,'应重新确认，实际结果 '+view().jobs.find(row=>row.id===job)?.phase)
    assert.deepEqual(approval.options,['拒绝','允许一次'])
    assert.equal(approval.command,true)
    assert.ok(send({kind:'answer',job,approval:approval.id,value:'本轮始终允许此查询'}).error)
    assert.ok(send({kind:'answer',job,approval:approval.id,value}).accepted)
    return approval
  }
  requests.push(query,query,{...query,cwd:child})
  const job=start()
  const first=await answer(job,'允许一次')
  await t.waitFor(()=>assert.ok(view().jobs[0]?.approvals.length||!manager.running))
  assert.deepEqual(decisions,['accept'])
  assert.ok(send({kind:'answer',job,approval:first.id,value:'允许一次'}).error)
  await answer(job,'拒绝')
  await answer(job,'允许一次')
  await t.waitFor(()=>assert.equal(manager.running,0))
  requests.push(query)
  const next=start()
  await answer(next,'拒绝')
  await t.waitFor(()=>assert.equal(manager.running,0))
  assert.equal(view().jobs.find(row=>row.id===next)?.taskId,job)
  assert.deepEqual(decisions,['accept','decline','accept','decline'])
  requests.push({cwd,command:'node test.mjs'})
  const last=start()
  const pending=()=>view().jobs.find(row=>row.id===last)?.approvals[0]
  await t.waitFor(()=>assert.ok(pending()))
  assert.deepEqual(pending()!.options,['拒绝','允许一次'])
  writeFileSync(join(cwd,'test.mjs'),'// version B')
  const result=send({kind:'answer',job:last,approval:pending()!.id,value:'允许一次'})
  assert.match(result.error??'',/命令申请已变化/)
  await t.waitFor(()=>assert.equal(manager.running,0))
  assert.equal(decisions.at(-1),'decline')
})

test('Codex 原始工具与审批范围须相符，缺原文、换命令、扩权均不能取得复用许可',async t=>{
  const cwd=workspace(t),query={cwd,command:'git branch --show-current'}
  const decisions=codex(t,[query,{...query,extraScope:true},{...query,additionalPermissions:{}},
    {...query,networkApprovalContext:{host:'example.invalid'}},{...query,grantRoot:cwd},
    {...query,command:'',itemCommand:query.command},{...query,itemCommand:'npm test'},
    {...query,cwd:''},{...query,cwd:join(cwd,'..')},{...query,turnId:''}])
  let asked=0
  await projectTurn(runAt(cwd,async request=>{
    assert.deepEqual(request.options,['拒绝','允许一次'])
    asked++
    return '允许一次'
  }))
  assert.equal(asked,4)
  assert.deepEqual(decisions,['accept','accept','accept','accept',...Array(6).fill('decline')])
})

test('Codex 工具带扩权不能复用，等待时工具或目录更换使同意失效，只读直接拒绝',async t=>{
  const cwd=workspace(t),folder=join(cwd,'scripts')
  const query={cwd:folder,command:'git branch --show-current'}
  const requests=[{...query,expanded:true},{...query,replace:true},query]
  const decisions=codex(t,requests)
  let asked=0
  const run=runAt(cwd,async request=>{
    assert.deepEqual(request.options,['拒绝','允许一次'])
    if(++asked===3) {
      renameSync(folder,join(cwd,'old'))
      mkdirSync(folder)
    }
    return '允许一次'
  })
  await projectTurn(run)
  requests.push(query)
  await projectTurn({...run,permission:'read'})
  assert.equal(asked,3)
  assert.deepEqual(decisions,['accept','decline','decline','decline'])
})

test('Codex 后到的开始通知不能把命令审批切换到未核准回合',async t=>{
  const cwd=workspace(t)
  const decisions=codex(t,[{cwd,command:'git branch --show-current',otherTurn:'other',turnId:'other'}])
  let asked=false
  const run=runAt(cwd,async()=>{asked=true;return '允许一次'})
  await projectTurn(run)
  assert.equal(asked,false)
  assert.deepEqual(decisions,['decline'])
})

const onceOptions=[{kind:'allow_once',optionId:'once',name:'允许一次'},{kind:'reject_once',optionId:'deny',name:'拒绝'}]

/** 仅回放 ACP 申请，记录客户端收到的决定，不启动工具。 */
function acp(t:TestContext,engine:'Gemini'|'Antigravity',request:(index:number)=>{toolCall:object;options:typeof onceOptions;updates?:object[]}) {
  const version=engine==='Antigravity'?'1.6.7':'1'
  const decisions:string[]=[]
  const probe=t.mock.method(cp,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.once('close',()=>child.emit('close'))
    const sessionId='session'
    function send(frame:object) {child.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n')}
    child.stdin.on('data',line=>{
      const {method,id,result}=JSON.parse(line.toString())
      if(method==='initialize')return send({id,result:{protocolVersion:1,agentInfo:{version,name:engine==='Gemini'?'gemini-cli':'Antigravity ACP Server'}}})
      if(method==='session/new')return send({id,result:{sessionId,modes:{currentModeId:'plan'}}})
      if(method==='session/prompt') {
        const {toolCall,options,updates=[]}=request(decisions.length)
        send({id:'request',method:'session/request_permission',params:{sessionId,toolCall,options}})
        child.stdin.once('data',()=>{
          for(const update of updates)send({method:'session/update',params:{sessionId,update}})
          send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'收到'}}}})
          send({id,result:{stopReason:'end_turn'}})
        })
        return
      }
      assert.equal(id,'request')
      decisions.push(result.outcome.optionId??result.outcome.outcome)
    })
    return child
  })
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  async function approve(run:AgentRun) {
    run.client.engine=engine
    if(engine==='Gemini') {
      run.client.file=join(run.cwd,'node.exe')
      run.client.prefix=[join(run.cwd,'gemini.js')]
    }
    run.client.version=version
    await projectTurn(run)
  }
  return {decisions,approve}
}

for(const engine of ['Gemini','Antigravity'] as const)test(engine+' 只返回唯一单次选项，入口变动、歧义和只读均不放行',async t=>{
  const cwd=workspace(t)
  const {decisions,approve}=acp(t,engine,index=>{
    const options=[...onceOptions,{kind:'allow_always',optionId:index===2?'once':'always',name:'总是允许'}]
    const rawInput=index===4?{cwd}:{command:'npm test',cwd}
    return {options,toolCall:{toolCallId:'op',kind:'execute',title:'测试',rawInput}}
  })
  let asks=0
  for(const permission of ['ask','ask','ask','read','ask'] as const) {
    const run=runAt(cwd,async(prompt,_files,check)=>{
      assert.match(prompt.detail,/^npm test\n.*静态依赖.*锁文件.*运行时/)
      assert.ok(check?.current())
      if(++asks===1)writeFileSync(join(cwd,'scripts/test.mjs'),'// version B')
      return '允许一次'
    })
    run.permission=permission
    await approve(run)
  }
  assert.deepEqual(decisions,['deny','once','cancelled','deny','deny'])
  assert.equal(asks,2)
})

const agyInput={CommandLine:'node check.mjs',WaitMsBeforeAsync:500,toolSummary:'检查脚本'}
const agyTool={toolCallId:'op',kind:'execute',title:'测试',args:agyInput,rawInput:agyInput}

const failure="Command exited with code 1.\n\nThere were sandbox errors that may or may not be related to the failure.\n\n"+
    "Command output:\nError: EPERM: operation not permitted, open 'count.txt'\r\n    at Object.writeFileSync (node:fs:3049:35)\r\n"
const output=(text:string)=>[{type:'content',content:{type:'text',text}}]

test('C09 Antigravity 文件许可只适用于申请时的目录和文件，缺失项、替换与链接逐次复验',async t=>{
  const cwd=workspace(t),folder=join(cwd,'scripts'),target=join(folder,'marker.txt')
  const {decisions,approve}=acp(t,'Antigravity',()=>({options:onceOptions,
    toolCall:{toolCallId:'op',rawInput:{Path:target,Content:'ONE'}}}))
  const titles:string[]=[]
  async function attempt(change?:()=>void) {
    await approve(runAt(cwd,async request=>{
      titles.push(request.title)
      assert.deepEqual(request.options,['拒绝','允许一次'])
      change?.()
      return '允许一次'
    }))
  }
  await attempt()
  await attempt(()=>writeFileSync(target,'same'))
  await attempt()
  const original=join(cwd,'original.txt')
  await attempt(()=>{renameSync(target,original);writeFileSync(target,'same')})
  await attempt(()=>{rmSync(target);symlinkSync(original,target)})
  await attempt()
  rmSync(target)
  await attempt(()=>linkSync(original,target))
  rmSync(target)
  await attempt(()=>{renameSync(folder,join(cwd,'old'));mkdirSync(folder)})
  await attempt(()=>{rmSync(folder,{recursive:true});symlinkSync(join(cwd,'old'),folder,'dir')})
  assert.deepEqual(decisions,['once','deny','once','deny','deny','deny','deny','deny','deny'])
  assert.equal(titles.length,8)
  assert.ok(titles.every(title=>title.includes('文件工具')))
})

test('C09 Antigravity 同号获准命令的拒写内容与终态分包，乱序可识别，异号和未结束不混用',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const frame={sessionUpdate:'tool_call_update',toolCallId:'op'}
  const evidence={...frame,content:output(failure)},done={...frame,status:'completed'}
  const packets=[[evidence,done],[done,evidence],[evidence,{...done,toolCallId:'other'}],[evidence]]
  const {approve}=acp(t,'Antigravity',index=>({options:onceOptions,toolCall:agyTool,updates:packets[index]}))
  const states:string[]=[]
  for(const batch of packets) {
    const run=runAt(cwd,async()=> '允许一次')
    const steps:Parameters<AgentRun['step']>[0][]=[]
    run.step=step=>steps.push(step)
    await approve(run)
    assert.equal(steps.length,batch.length)
    assert.ok(!steps[0].commandWriteDenied)
    const last=steps.at(-1)!
    states.push(last.commandWriteDenied?last.state:'unmarked')
  }
  assert.deepEqual(states,['failed','failed','unmarked','unmarked'])
})

test('C09 Antigravity 1.6.7 仅同号获准命令的沙箱拒写回执标记写入失败，文件工具独立确认',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const file={toolCallId:'op',rawInput:{Path:join(cwd,'marker.txt'),Content:'ONE'}}
  const cases=[
    {content:output(failure)},
    {content:output(failure.replace('writeFileSync','readFileSync'))},
    {content:output(failure.replace('code 1','code 0'))},
    {content:output(failure.replace('sandbox errors','errors'))},
    {content:output(failure),toolCallId:'other'},
    {content:output(failure),deny:true},
    {content:[{type:'diff',path:'marker.txt',newText:failure}],file:true},
    {content:output(failure),file:true}
  ]
  const {decisions,approve}=acp(t,'Antigravity',index=>{
    const {content,file:isFile,toolCallId='op'}=cases[index]
    return {options:onceOptions,toolCall:isFile?file:agyTool,
      updates:[{sessionUpdate:'tool_call_update',toolCallId,status:'completed',content}]}
  })
  const titles:string[]=[],denied:boolean[]=[]
  for(const item of cases) {
    const run=runAt(cwd,async(approval,_,command)=>{
      titles.push(approval.title)
      assert.equal(!!command,!item.file)
      assert.deepEqual(approval.options,['拒绝','允许一次'])
      return item.deny?'拒绝':'允许一次'
    })
    run.step=step=>denied.push(!!step.commandWriteDenied)
    await approve(run)
  }
  assert.deepEqual(decisions,['once','once','once','once','once','deny','once','once'])
  assert.deepEqual(denied,[true,false,false,false,false,false,false,false])
  assert.match(titles[0],/命令.*沙箱/)
  assert.match(titles[6],/文件工具.*写入/)
})

for(const engine of ['Antigravity','Gemini'] as const)test(engine+' 混合命令字段不能绕过双份 CommandLine 核对',async t=>{
  const cwd=workspace(t),standard={command:'node check.mjs'},mixed={...standard,...agyInput}
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const requests=[
    {args:agyInput,rawInput:standard}, {args:{},rawInput:mixed},
    {CommandLine:standard.command,args:{},rawInput:standard},
    {args:mixed,rawInput:mixed}, {args:undefined,rawInput:standard}
  ]
  const {decisions,approve}=acp(t,engine,index=>({options:onceOptions,toolCall:{...agyTool,...requests[index]}}))
  const asked:number[]=[]
  for(const [index] of requests.entries()) {
    await approve(runAt(cwd,async(_prompt,_files,check)=>{
      assert.ok(check?.current())
      asked.push(index)
      return '允许一次'
    }))
  }
  assert.deepEqual(asked,engine==='Antigravity'?[3,4]:[4])
  assert.deepEqual(decisions,['deny','deny','deny',engine==='Antigravity'?'once':'deny','once'])
})

test('Antigravity 1.6.7 两处 CommandLine 一致时逐次审批，等待期间脚本变化使原许可失效',async t=>{
  const cwd=workspace(t),script=join(cwd,'check.mjs')
  writeFileSync(script,'// version A')
  const {decisions,approve}=acp(t,'Antigravity',()=>({options:onceOptions,toolCall:agyTool}))
  let asks=0
  for(const permission of ['ask','ask','ask','read'] as const) {
    const run=runAt(cwd,async(prompt,_files,check)=>{
      assert.match(prompt.detail,/^node check\.mjs\n.*静态依赖.*锁文件.*运行时/)
      assert.deepEqual(prompt.options,['拒绝','允许一次'])
      assert.ok(check?.current())
      if(++asks===1)writeFileSync(script,'// version B')
      return asks===3?'拒绝':'允许一次'
    })
    run.permission=permission
    await approve(run)
  }
  assert.equal(asks,3)
  assert.deepEqual(decisions,['deny','once','deny','deny'])
})

test('Antigravity 1.6.7 仅标题、命令冲突、非字符串或无效目录均不询问',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const legacy={command:'npm test',cwd}
  const requests=[
    {title:'node check.mjs',args:undefined,rawInput:undefined},
    {args:undefined}, {rawInput:undefined},
    {args:{CommandLine:'npm test'}}, {args:{CommandLine:['node check.mjs']}},
    {rawInput:{...agyInput,command:'npm test'}}, {args:{...agyInput,command:null}},
    {rawInput:{...agyInput,CommandLine:12,command:'npm test'}},
    {args:{command:'node check.mjs'},rawInput:legacy},
    {args:{...agyInput,cwd:'..'}}, {args:{...agyInput,directory:'missing'}},
    {args:{...agyInput,cwd:null}}, {rawInput:{...agyInput,directory:false}},
    {args:{...agyInput,directory:'scripts'},rawInput:{...agyInput,cwd}},
    {args:{},rawInput:{...legacy,directory:'scripts'}},
    {args:{...agyInput,cwd:'scripts'},rawInput:{...agyInput,cwd}},
    {args:{...agyInput,directory:['scripts']},rawInput:{...agyInput,cwd}},
    {args:{...agyInput,Cwd:'..'}}, {rawInput:{...agyInput,WorkingDirectory:'..'}},
    {args:{...agyInput,cwd:'missing'},rawInput:{...agyInput,directory:'missing'}},
    {args:{...agyInput,cwd:''}}, {rawInput:{...agyInput,cwd:null}},
    {args:{...agyInput,directory:'check.mjs'}},
    {args:{...agyInput,directory:join(cwd,'..')}},
    {command:'npm test'}, {cwd:'..'},
    {kind:'other',args:{CommandLine:42}},
    {kind:'execute',args:{CommandLine:'node missing.mjs'},rawInput:{CommandLine:'node missing.mjs'}}
  ]
  const {decisions,approve}=acp(t,'Antigravity',index=>({options:onceOptions,toolCall:{...agyTool,...requests[index]}}))
  const asked:number[]=[]
  for(const [index] of requests.entries()) {
    await approve(runAt(cwd,async()=>{asked.push(index);return '允许一次'}))
  }
  assert.deepEqual(asked,[])
  assert.deepEqual(decisions,requests.map(()=>'deny'))
})

test('Antigravity 1.6.7 歧义许可、无单次许可和仅标题不触发审批',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const [allow,reject]=onceOptions
  const requests=[
    {toolCall:agyTool,options:[allow,reject,{...allow,optionId:'second'}]},
    {toolCall:agyTool,options:[allow,reject,{...reject,optionId:'second'}]},
    {toolCall:agyTool,options:[allow,reject,{...allow,kind:'allow_always'}]},
    {toolCall:agyTool,options:[{...allow,kind:'allow_always'},reject]},
    {toolCall:{toolCallId:'op',title:'node check.mjs'},options:onceOptions},
    {toolCall:{toolCallId:'op',kind:'other',title:'node check.mjs',locations:[]},options:onceOptions}
  ]
  const {decisions,approve}=acp(t,'Antigravity',index=>requests[index])
  let asks=0
  for(let i=0;i<requests.length;i++) {
    await approve(runAt(cwd,async()=>{asks++;return '允许一次'}))
  }
  assert.equal(asks,0)
  assert.deepEqual(decisions,['cancelled','cancelled','cancelled','deny','deny','deny'])
})

test('ACP 仅 Antigravity 识别双份 CommandLine，普通工具保留单次审批',async t=>{
  const cwd=workspace(t)
  writeFileSync(join(cwd,'check.mjs'),'// local')
  const requests=[agyTool,{toolCallId:'op',kind:'edit',title:'修改',rawInput:{path:'check.mjs'}}]
  const {decisions,approve}=acp(t,'Gemini',index=>({toolCall:requests[index],options:onceOptions}))
  let asks=0
  for(let i=0;i<requests.length;i++) {
    await approve(runAt(cwd,async(_prompt,_files,check)=>{
      assert.equal(check,undefined)
      asks++
      return '允许一次'
    }))
  }
  assert.equal(asks,1)
  assert.deepEqual(decisions,['deny','once'])
})

test('Antigravity 1.6.7 多处相同目录只核对该目录的入口，普通工具保留单次审批',async t=>{
  const cwd=workspace(t),directory=join(cwd,'scripts')
  writeFileSync(join(directory,'check.mjs'),'// local')
  const requests=[{...agyTool,args:{...agyInput,directory},rawInput:{...agyInput,cwd:directory,command:'node check.mjs'}},
    {toolCallId:'op',kind:'other',title:'查看',rawInput:{path:'check.mjs'}}]
  const {decisions,approve}=acp(t,'Antigravity',index=>({toolCall:requests[index],options:onceOptions}))
  const checks:boolean[]=[]
  for(let i=0;i<requests.length;i++) {
    await approve(runAt(cwd,async(_prompt,_files,check)=>{
      checks.push(!!check?.current())
      return '允许一次'
    }))
  }
  assert.deepEqual(checks,[true,false])
  assert.deepEqual(decisions,['once','once'])
})
