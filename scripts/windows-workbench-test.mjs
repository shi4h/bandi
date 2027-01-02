import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdirSync,mkdtempDisposableSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import * as build from './live-build.mjs'
import {test} from 'node:test'
import * as runtime from './live-runtime.mjs'
import * as acceptance from './windows-workbench-check.mjs'

test('C11 仅提供临时安装根，合成客户端只接受空白登录区的版本查询',t=>{
  const trial=acceptance.workbenchTrial()
  t.after(()=>trial.remove())
  const {env}=trial,root=env.LOCALAPPDATA
  for(const key of ['TEMP','TMP','TMPDIR','APPDATA','USERPROFILE','HOME','ProgramFiles'])assert.equal(env[key],root)
  assert.equal(env.PATH,join(root,'nodejs'))
  assert.deepEqual(Object.keys(env).filter(key=>env[key]!==root).sort(),['PATH','SystemRoot','WINDIR'])
  const entry=join(env.PATH,'node_modules/@google/gemini-cli/bundle/gemini.js')
  const cwd=join(root,'bandi-client-version-test')
  mkdirSync(cwd)
  const probe=arg=>spawnSync(process.execPath,[entry,arg],{cwd,encoding:'utf8',
    env:{SystemRoot:env.SystemRoot,PATH:root,USERPROFILE:cwd,HOME:cwd,TEMP:cwd,CI:'1'}})
  assert.equal(probe('--version').stdout.trim(),'0.0.0-c11')
  assert.equal(probe('--acp').status,1)
  assert.equal(readFileSync(join(root,'probes'),'utf8'),'version\nrejected\n')
})

test('C11 实窗入口拒绝指定库和非 Windows x64 环境',()=>{
  const run=args=>spawnSync(process.execPath,['scripts/windows-workbench-check.mjs',...args],{encoding:'utf8',env:{PATH:''}})
  const custom=run(['--profile','existing'])
  assert.equal(custom.status,1)
  assert.match(custom.stderr,/不接受参数/)
  if(process.platform!=='win32'||process.arch!=='x64') {
    const unsupported=run([])
    assert.equal(unsupported.status,1)
    assert.match(unsupported.stderr,/Windows x64/)
  }
})

test('C11 拒绝能在 PATH 中插入其他安装根的临时路径',()=>{
  assert.throws(()=>acceptance.checkParent('C:\\Temp;Other'),/PROFILE/)
  assert.throws(()=>acceptance.checkParent('//server/share'),/PROFILE/)
})

test('live:workbench 仅显式 --native 选 Windows x64 原生入口，保留双仓手动和验收',()=>{
  const args=['--workbench','--native']
  assert.equal(runtime.windowsWorkbench(args,'win32','x64'),true)
  for(const mode of [[],['--verify'],['--stop'],['--offline']])
    assert.equal(runtime.windowsWorkbench(['--workbench',...mode],'win32','x64'),false)
  assert.throws(()=>runtime.windowsWorkbench(args,'win32','arm64'),/UNSUPPORTED/)
  assert.throws(()=>runtime.windowsWorkbench(args,'darwin','x64'),/UNSUPPORTED/)
  for(const invalid of [[...args,'--verify'],['--native'],['--workbench','--stop','--native']]) {
    const result=spawnSync(process.execPath,['scripts/live-codex.mjs',...invalid],{encoding:'utf8',env:{PATH:''}})
    assert.equal(result.status,1)
    assert.match(result.stderr,/Windows x64/)
  }
})

// 仅在受限 Node 子进程把盘符映射到本例空目录。版本、项目握手、回执均走编译产物。
function windowsHost() {
  const assert=require('node:assert/strict'),fs=require('node:fs'),cp=require('node:child_process')
  const {EventEmitter,once}=require('node:events'),{PassThrough}=require('node:stream')
  const {join,win32,relative}=require('node:path')
  const root=process.cwd(),home='C:/Users/Demo User',local=home+'/AppData/Local',app=home+'/AppData/Roaming'
  const path=value=>win32.normalize(value)
  const system=path('C:/Windows'),npm=path(app+'/npm'),node=path('C:/Program Files/nodejs')
  const bin=path(home+'/.local/bin'),tmp=path('C:/Temp Folder')
  const codex=path(bin+'/codex.exe'),host=path(node+'/node.exe'),script=path(npm+'/node_modules/@google/gemini-cli/bundle/gemini.js')
  const physical=value=>join(root,...value.slice(3).split(win32.sep))
  const virtual=value=>path('C:/'+relative(root,value))
  for(const folder of [path(local),path(system+'/System32'),tmp,bin,node,win32.dirname(script)])
    fs.mkdirSync(physical(folder),{recursive:true})
  for(const file of [codex,host,script,path(bin+'/agy.cmd'),path('C:/Temp Folder/agy.exe')])fs.writeFileSync(physical(file),'fixture')
  Object.assign(process.env,{USERPROFILE:path(home),APPDATA:path(app),LOCALAPPDATA:path(local),SystemRoot:system,
    ProgramFiles:path('C:/Program Files'),PATH:[tmp,npm,node,bin,'//server/share'].join(';')})
  const parents=new Map(JSON.parse(process.argv[3]))
  const disk=name=>typeof name==='string'&&name.startsWith('C:')&&!name.toLowerCase().startsWith(root.toLowerCase())
  const stat=fs.lstatSync,real=fs.realpathSync.native,mkdir=fs.mkdtempSync,remove=fs.rmSync
  fs.lstatSync=(name,opts)=>{
    if(parents.has(name))return {isDirectory:()=>parents.get(name),isSymbolicLink:()=>!parents.get(name)}
    return stat(disk(name)?physical(name):name,opts)
  }
  fs.realpathSync.native=name=>disk(name)?virtual(real(physical(name))):real(name)
  fs.mkdtempSync=name=>disk(name)?virtual(mkdir(physical(name))):mkdir(name)
  fs.rmSync=(name,opts)=>remove(disk(name)?physical(name):name,opts)
  require('node:os').tmpdir=()=>tmp
  const calls=[],gitCalls=[]
  cp.execFile=(file,args,options,done)=>{
    gitCalls.push({file,args,options})
    done(null,{stdout:'## example'})
  }
  const messages=[],inputs=[],answers=[]
  const nested=process.argv[4]==='nested',decisions=[]
  process.kill=()=>assert.fail('不允许按进程组发送信号')
  let active,decision,handshake
  cp.spawn=(file,args,options)=>{
    calls.push({file,args,options})
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),stdin:new PassThrough()})
    if(args[0]==='app-server') {
      child.stdin.on('close',()=>child.emit('close'))
      const send=frame=>child.stdout.write(JSON.stringify(frame)+String.fromCharCode(10))
      child.stdin.on('data',line=>{
        const {id,method,params,result}=JSON.parse(String(line))
        messages.push(method)
        if(method==='initialize')send({id,result:{userAgent:'oncue/0.180.0'}})
        if(method==='config/read')send({id,result:{config:{}}})
        if(method==='thread/start')send({id,result:{modelProvider:'local',cwd:options.cwd,approvalPolicy:params.approvalPolicy,
          thread:{id:'thread',ephemeral:params.ephemeral,modelProvider:handshake==='mismatch'?'other':'local'},
          sandbox:{type:'readOnly',networkAccess:handshake==='missing'?undefined:false}}})
        if(method==='turn/start') {
          inputs.push(params.input[0].text)
          send({id,result:{turn:{id:'turn'}}})
          if(handshake==='lost')return child.stdout.end()
          if(handshake==='valid')return send({method:'item/tool/requestUserInput',id:'ask',params:{threadId:'thread',turnId:'turn',
            questions:[{id:'q',question:'请补充'}]}})
        }
        if(id==='ask') {
          answers.push(result.answers.q.answers[0])
          send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}})
        }
      })
      return child
    }
    if(args.includes('--acp')) {
      active=child
      Object.assign(child,{pid:4321,exitCode:null,signalCode:null})
      child.stdin.on('close',()=>child.emit('close'))
      const send=frame=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+String.fromCharCode(10))
      let prompt
      const directories=['..\\outside','sub\\..\\sub','D:\\Other','\\\\server\\share','sub\\With Space','sub/With Space']
      const approve=()=>send({method:'session/request_permission',id:'check'+decisions.length,params:{sessionId:'session',
        toolCall:{kind:'execute',rawInput:{command:'node check.mjs',cwd:nested?directories[decisions.length]:options.cwd}},
        options:[{name:'允许一次',kind:'allow_once',optionId:'yes'},{name:'拒绝',kind:'reject_once',optionId:'no'}]}})
      child.stdin.on('data',line=>{
        const {id,method,params,result}=JSON.parse(String(line))
        messages.push(method)
        if(method==='initialize')send({id,result:{protocolVersion:1,agentInfo:{name:'gemini-cli',version:'0.66.0'}}})
        if(method==='session/new')send({id,result:{sessionId:'session'}})
        if(method==='session/prompt') {
          prompt=id
          approve()
        }
        if(id==='check'+decisions.length) {
          decision=result.outcome.optionId
          decisions.push(decision)
          if(nested&&decisions.length<directories.length)approve()
        }
        if(method==='session/cancel'&&params.sessionId==='session')send({id:prompt,result:{stopReason:'cancelled'}})
      })
      return child
    }
    if(file===path(system+'/System32/taskkill.exe')) {
      queueMicrotask(()=>child.emit('close',0))
      return child
    }
    const version=file===codex?(active?'invalid':'codex-cli 0.180.0'):args.length===1?'v24.1.0':'0.66.0'
    queueMicrotask(()=>{child.stdout.write(version);child.emit('close',0,null)})
    return child
  }
  const port=process.parentPort=new EventEmitter()
  port.postMessage=message=>{if(message.seq)port.emit('reply',message)}
  const parser=join(root,'typescript.cjs')
  const missing=process.argv[4]==='missing'
  if(missing)fs.unlinkSync(parser)
  require(process.argv[1])
  assert.equal(require.cache[parser],undefined)
  async function request(cmd){
    const reply=once(port,'reply')
    port.emit('message',{data:{seq:1,cmd}})
    return (await reply)[0].value
  }
  const tools=async choice=>(await request({op:'tools',choice})).tools
  async function run(){
    const first=await tools('list')
    assert.deepEqual(first.versions,{Codex:'0.180.0',Gemini:'0.66.0'})
    assert.equal(first.choice,'')
    assert.equal(calls.length,3)
    assert.deepEqual(calls.filter(c=>c.file===host).map(c=>c.args),[['--version'],[script,'--version']])
    for(const {options:{cwd,env,shell,windowsHide}} of calls){
      assert.equal(win32.dirname(cwd),tmp)
      assert.equal(env.USERPROFILE,cwd)
      assert.equal(env.HOME,cwd)
      assert.equal(shell,false)
      assert.equal(windowsHide,true)
      assert.equal(fs.existsSync(physical(cwd)),false)
    }
    assert.equal((await tools('Gemini')).choice,'Gemini')
    assert.equal(require.cache[parser],undefined)
    const cwd=join(root,'Project With Spaces')
    fs.mkdirSync(cwd)
    fs.writeFileSync(join(cwd,'check.mjs'),'console.log(1)')
    const sub=join(cwd,'sub','With Space')
    fs.mkdirSync(sub,{recursive:true})
    fs.writeFileSync(join(sub,'check.mjs'),'console.log(1)')
    // 项目自带的同名模块即使抛错也可能被核验逻辑捕获，单独检查是否执行过。
    const local=join(cwd,'node_modules','typescript')
    fs.mkdirSync(local,{recursive:true})
    fs.writeFileSync(join(local,'index.js'),'process.env.PROJECT_PARSER_LOADED="1"')
    const uuid=require('node:crypto').randomUUID
    const {scopeId,chatId,revision,permission,skillRevision}=(await request({op:'workspace.open',requestId:uuid()})).snapshot
    const view={scopeId,chatId,revision,viewId:uuid()}
    const act=(op,fields={})=>request({...view,op,requestId:uuid(),...fields})
    await act('view.subscribe')
    const agent=async command=>(await act('agent',{command})).agent
    const command={kind:'start',role:'development',engine:'Gemini',permission:'ask',fresh:false,worktree:false,review:false,test:false}
    const alias=join(root,'Redirect'),target=join(alias,'Project')
    let readBelow=false
    const lstat=fs.lstatSync
    fs.lstatSync=(name,opts)=>{
      if(name===alias)return {isDirectory:()=>false,isSymbolicLink:()=>true}
      if(name===target)readBelow=true
      return lstat(name,opts)
    }
    assert.equal((await act('project.add',{paths:[target]})).openChatId,undefined)
    assert.equal(readBelow,false,'父目录联接不能触发下级读取')
    fs.lstatSync=lstat
    const blocked=['[截图附件: '+path('D:/Other/My Image.png')+']','[截图附件: /Users/demo/file.png]',
      '请检查「'+path('D:/Project With Spaces')+'」','查看 //server/share','查看 file:///D:/Demo','请检查 ~/Demo',
      '请检查「//server/share」','请读「/Users/demo/file」','目录：\\Users\\demo','查看 |D:/Demo|','请读\\Users\\demo']
    for(const body of blocked) {
      await act('draft.save',{body,engine:'Gemini'})
      view.revision++
      assert.match((await agent({...command,project:'manager'})).error,/添加项目/)
      assert.match((await act('chat.check',{permission,skillRevision})).reason,/添加项目/)
      assert.equal(calls.length,3)
    }
    const project=(await act('project.add',{paths:[cwd]})).openChatId
    assert.ok(project)
    view.chatId=project
    view.viewId=uuid()
    view.revision=0
    const subscribed=await act('view.subscribe')
    view.revision=subscribed.snapshot.revision
    fs.writeFileSync(join(cwd,'demo.cmd'),'fixture')
    const reveal={kind:'reveal',project,path:'demo.cmd'}
    assert.match((await agent({...reveal,app:'editor'})).error,/资源管理器/)
    assert.equal((await agent({...reveal,app:'finder'})).location,join(cwd,'demo.cmd'))
    const folder=join(cwd,'My Files')
    fs.mkdirSync(folder)
    const dropped=join(folder,'demo note.txt')
    fs.writeFileSync(dropped,'fixture')
    const reference=path=>agent({kind:'referencePath',project,path})
    const relativePath='My Files/demo note.txt'
    assert.equal((await reference(path(dropped.replace(cwd,cwd.toUpperCase()))))?.file,relativePath)
    for(const bad of [cwd+'-other/demo.txt',cwd+'/../outside',cwd+'/.git/config','//server/share','D:/Other',cwd+'/missing'])
      assert.ok((await reference(bad)).error)
    const image={kind:'attachImage',project,mime:'image/png',data:'iVBORw0KGgo='}
    const save=async target=>(await act('agent',{command:image,paths:[target]})).agent
    fs.lstatSync=(name,opts)=>name===folder?{isSymbolicLink:()=>true}:lstat(name,opts)
    assert.ok((await reference(dropped)).error)
    assert.ok((await save(join(folder,'redirect.png'))).error)
    assert.equal(fs.existsSync(join(folder,'redirect.png')),false)
    fs.lstatSync=lstat
    assert.ok((await agent(image)).error)
    assert.ok((await save(join(root,'outside.png'))).error)
    assert.equal(fs.existsSync(join(root,'outside.png')),false)
    assert.ok((await save(join(folder,'wrong.cmd'))).error)
    const targetImage=join(folder,'screen shot.png')
    const shot=(await save(targetImage)).attachment
    assert.equal(shot.path,'My Files/screen shot.png')
    assert.ok((await save(targetImage)).error)
    assert.equal(fs.readFileSync(targetImage,'base64'),image.data)
    await act('draft.save',{body:'检查入口',engine:'Gemini'})
    view.revision++
    const start=await agent({...command,project})
    assert.ok(start.accepted,start.error)
    const job=start.target
    async function until(check,target=job){
      for(let i=0;i<100;i++) {
        const row=(await agent({kind:'list'})).view.jobs.find(item=>item.id===target)
        if(check(row))return row
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.fail(JSON.stringify({messages,decision,calls:calls.map(c=>c.args),jobs:(await agent({kind:'list'})).view.jobs.map(j=>[j.state,j.phase,j.error])}))
    }
    const row=await until(row=>row.approvals.length||(!nested&&decision!==undefined)||decisions.length===6)
    if(nested) {
      assert.deepEqual(decisions,['no','no','no','no'])
      assert.match(row.approvals[0].detail,/sub\\With Space/)
      fs.renameSync(sub,sub+' old')
      fs.mkdirSync(sub)
      fs.writeFileSync(join(sub,'check.mjs'),'console.log(1)')
      const answer=approval=>agent({kind:'answer',job,approval,value:'允许一次'})
      await answer(row.approvals[0].id)
      const next=await until(row=>row.approvals.length&&decisions.length===5)
      assert.equal(decisions[4],'no')
      assert.ok((await answer(next.approvals[0].id)).accepted)
      await until(()=>decisions.length===6)
      assert.equal(decisions[5],'yes')
      assert.ok((await agent({kind:'stop',job})).accepted)
      await until(row=>row.state==='stopped')
      await request({op:'shutdown'})
      console.log('checked')
      return
    }
    assert.equal(process.env.PROJECT_PARSER_LOADED,undefined)
    if(missing) {
      assert.equal(decision,'no')
      assert.equal(row.approvals.length,0)
      assert.ok((await agent({kind:'stop',job})).accepted)
      await until(row=>row.state==='stopped')
      await request({op:'shutdown'})
      console.log('checked')
      return
    }
    assert.ok(require.cache[parser]?.loaded)
    assert.equal(decision,undefined)
    assert.equal(calls[3].file,host)
    assert.deepEqual(calls[3].args,[script,'--acp','--approval-mode','default','--extensions','none','--allowed-mcp-server-names','none'])
    assert.equal(calls[3].options.cwd,cwd)
    assert.equal(calls[3].options.detached,false)
    assert.equal(calls[3].options.shell,false)
    assert.equal(calls[3].options.windowsHide,true)
    assert.equal((await tools('scan')).busy,true)
    // 模拟用户另选相同盘符下不同大小写的子目录；原任务仍在等审批。
    const child=join(root,'PROJECT WITH SPACES','Sub Folder')
    fs.mkdirSync(child,{recursive:true})
    // 宿主文件系统可能折叠大小写，保留选框原拼写，仍核实实际目录。
    const lookup=fs.realpathSync.native
    fs.realpathSync.native=name=>{
      const result=lookup(name)
      return name===child&&result.toLowerCase()===child.toLowerCase()?child:result
    }
    const saved={...view}
    view.revision=(await act('view.subscribe')).snapshot.revision
    view.chatId=(await act('project.add',{paths:[child]})).openChatId
    assert.ok(view.chatId)
    view.viewId=uuid()
    view.revision=0
    await act('view.subscribe')
    await act('draft.save',{body:'检查 src/index.ts 和 https://example.org/demo',engine:'Gemini'})
    view.revision++
    assert.match((await agent({...command,project:view.chatId})).error,/占用/)
    assert.equal(calls.length,4)
    Object.assign(view,saved)
    view.revision=(await act('view.subscribe')).snapshot.revision
    fs.writeFileSync(join(cwd,'check.mjs'),'console.log(2)')
    await agent({kind:'answer',job,approval:row.approvals[0].id,value:'允许一次'})
    await until(()=>decision==='no')
    const gitDir=path('C:/Program Files/Git/cmd'),git=win32.join(gitDir,'git.exe')
    fs.mkdirSync(physical(gitDir),{recursive:true})
    fs.writeFileSync(physical(git),'fixture')
    process.env.PATH=tmp+';'+gitDir
    fs.mkdirSync(join(cwd,'.git'))
    assert.ok((await agent({kind:'stop',job})).accepted)
    await until(row=>row.state==='stopped')
    assert.equal(gitCalls[0].file,git)
    assert.equal(gitCalls[0].options.cwd,cwd)
    assert.equal(gitCalls[0].options.windowsHide,true)
    assert.equal(gitCalls[0].options.env.GIT_ALLOW_PROTOCOL,'')
    assert.equal(gitCalls[0].options.env.GIT_CONFIG_NOSYSTEM,'1')
    assert.ok(gitCalls[0].args.includes('--git-dir='+join(cwd,'.git')))
    assert.ok(gitCalls[0].args.includes('--ignore-submodules=all'))
    process.env.PATH=[tmp,npm,node,bin].join(';')
    assert.equal(messages.filter(m=>m==='session/cancel').length,1)
    assert.equal(calls[4].file,path(system+'/System32/taskkill.exe'))
    assert.deepEqual(calls[4].args,['/PID','4321','/T','/F'])
    assert.equal(active.stdin.destroyed,true)
    assert.equal((await tools('Codex')).choice,'Codex')
    if(process.argv[4]==='recover') {
      handshake='lost'
      view.revision=(await act('view.subscribe')).snapshot.revision
      await act('draft.save',{body:'检查断管',engine:'Codex'})
      view.revision++
      const turn=await agent({...command,project,engine:'Codex',fresh:true,permission:'read'})
      const pending=await until(row=>row.state==='interrupted',turn.target)
      assert.ok(pending.stopReview)
      await request({op:'shutdown'})
      port.removeAllListeners('message')
      delete require.cache[process.argv[1]]
      require(process.argv[1])
      const reopened=await tools('list')
      assert.equal(reopened.busy,true)
      assert.deepEqual(reopened.versions,{Gemini:'0.66.0'},'失联占位允许重开探测，原 Codex 版本已失效')
      view.viewId=uuid()
      view.revision=(await act('view.subscribe')).snapshot.revision
      const held=(await agent({kind:'list'})).view
      assert.equal(held.held,1)
      assert.equal((await tools('Gemini')).choice,'Codex')
      assert.ok((await agent({kind:'trace',job:turn.target})).traces.length)
      await act('draft.save',{body:'暂时不能执行',engine:'Gemini'})
      view.revision++
      assert.ok((await agent({...command,project,worktree:true})).error)
      const confirm={kind:'confirmStopped',project,job:turn.target,attempt:pending.attempt,review:pending.stopReview.digest}
      assert.ok((await agent({...confirm,attempt:uuid()})).error)
      assert.ok((await agent({...confirm,review:'0'.repeat(64)})).error)
      assert.equal((await agent({kind:'list'})).view.held,1)
      assert.ok((await agent(confirm)).accepted)
      assert.ok((await agent({...command,project})).error)
      assert.equal((await tools('Gemini')).choice,'Gemini')
      assert.equal((await agent({kind:'list'})).view.held,0)
      assert.equal(messages.filter(m=>m==='turn/start'||m==='session/prompt').length,2)
      await request({op:'shutdown'})
      console.log('checked')
      return
    }
    const relativeReply='请读 src/demo.ts、src\\demo.ts、文档/说明.md 和 .\\文档\\说明.md'
    for(const mode of ['mismatch','missing','valid']) {
      handshake=mode
      const before=gitCalls.length
      const config=mode==='valid'?'[core]\n repositoryformatversion = 0\n':mode==='missing'?
        '[includeIf "gitdir:**"]\n path = config-extra\n':'[filter "demo"]\n clean = fixture\n'
      fs.writeFileSync(join(cwd,'.git','config'),config)
      fs.writeFileSync(join(cwd,'.gitattributes'),'*.mjs filter=demo')
      view.revision=(await act('view.subscribe')).snapshot.revision
      const body='检查入口 '+mode+' "'+relativePath+'" [截图附件: '+shot.path+']'
      await act('draft.save',{body,engine:'Codex'})
      view.revision++
      const turn=await agent({...command,project,engine:'Codex',fresh:true,permission:'read'})
      assert.ok(turn.accepted,turn.error)
      if(mode==='valid') {
        const row=await until(row=>row.approvals.length,turn.target)
        assert.ok(inputs[0].includes(relativePath)&&inputs[0].includes(shot.path))
        assert.ok(!inputs[0].includes(cwd)&&!inputs[0].includes(path(cwd)))
        const reply={kind:'answer',job:turn.target,approval:row.approvals[0].id}
        for(const value of blocked)
          assert.match((await agent({...reply,value})).error,/添加项目/,value)
        view.revision=(await act('view.subscribe')).snapshot.revision
        for(const body of [path('D:/Secret'),'请读\\Users\\demo']) {
          await act('draft.save',{body,engine:'Codex'})
          view.revision++
          assert.match((await agent({kind:'steer',job:turn.target})).error,/添加项目/,body)
        }
        assert.ok(!messages.includes('turn/steer'))
        assert.deepEqual(answers,[])
        assert.ok((await agent({...reply,value:relativeReply})).accepted)
      }
      await until(row=>row.state!=='running',turn.target)
      if(mode==='valid') {
        assert.deepEqual(answers,[relativeReply])
        assert.ok(gitCalls.length>before)
      } else assert.equal(gitCalls.length,before,'拒绝加载仓库过滤器和外部配置')
      assert.equal(messages.filter(m=>m==='turn/start').length,mode==='valid'?1:0,mode)
    }
    fs.writeFileSync(physical(script),'replacement')
    fs.writeFileSync(physical(codex),'replacement')
    assert.deepEqual((await tools('list')).versions,{})
    assert.equal(await tools('Gemini'),undefined)
    assert.equal((await tools('scan')).choice,'Codex')
    fs.writeFileSync(physical(host),'replacement')
    assert.deepEqual((await tools('list')).versions,{})
    assert.ok((await agent({kind:'list'})).error)
    assert.equal(await tools('Codex'),undefined)
    assert.equal(calls.length,11)
    await request({op:'shutdown'})
    console.log('checked')
  }
  run()
}

async function checkWindowsHost(t,parserMode) {
  const area=mkdtempDisposableSync(join(realpathSync.native(process.cwd()),'OnCue Windows '))
  t.after(()=>area.remove())
  const root=area.path,profile=join(root,'OnCue-Workbench-v1')
  mkdirSync(profile)
  await build.windowsWorkbenchBundle(root,profile)
  const parser=readFileSync(createRequire(import.meta.url).resolve('typescript'))
  assert.ok(parser.equals(readFileSync(join(root,'typescript.cjs'))))
  // 仅传入临时目录物理祖先的元数据。受限子进程本身只可访问本例目录。
  const parents=[]
  for(let dir=dirname(root);dir!==dirname(dir);dir=dirname(dir))parents.push([dir,lstatSync(dir).isDirectory()])
  const result=spawnSync(process.execPath,['--permission','--allow-fs-read='+root,'--allow-fs-write='+root,
    '-e','('+windowsHost.toString()+')()',join(root,'service.cjs'),profile,JSON.stringify(parents),parserMode],
    {cwd:root,env:{HOME:root,PATH:root,TMPDIR:root},encoding:'utf8',timeout:10000})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout.trim(),'checked')
}

test('工作台核验受信安装和带空格的脚本，审批时重检改动，按原会话停止并回收本次进程',
  t=>checkWindowsHost(t,'bundled'))
test('工作台缺少随包解析器时拒绝脚本，不加载项目同名模块',t=>checkWindowsHost(t,'missing'))
test('断管重开仍可探测和凭证核停，已失效的默认客户端不能派发',t=>checkWindowsHost(t,'recover'))
test('嵌套命令目录按原段判界并复验身份，反斜杠和正斜杠逐次审批',t=>checkWindowsHost(t,'nested'))

test('原生工作台仅转交安装目录，拒绝不匹配的 Electron 和远程、相对或重定向目录名',()=>{
  const root='D:\\Temporary Files\\OnCue',local='C:\\Users\\Demo User\\AppData\\Local'
  const env=runtime.windowsEnvironment(root,{LOCALAPPDATA:local,PATH:'C:\\Program Files\\nodejs',
    NODE_OPTIONS:'x',BANDI_CODEX_RUNTIME:'x',OPENAI_API_KEY:'x',HTTP_PROXY:'x'})
  assert.deepEqual(env,{TEMP:root,TMP:root,TMPDIR:root,LOCALAPPDATA:local,PATH:'C:\\Program Files\\nodejs'})
  for(const path of ['\\\\server\\share','\\\\?\\C:\\Local','C:local','C:\\folder\\..\\Local','C:\\Local:stream'])
    assert.throws(()=>runtime.windowsEnvironment(root,{LOCALAPPDATA:path}),/PROFILE/)
  const version=JSON.parse(readFileSync('package.json','utf8')).devDependencies.electron
  assert.doesNotThrow(()=>runtime.checkElectron('win32 x64 '+version+'\r\n','win32'))
  for(const value of ['win32 arm64 '+version,'win32 x64 0.1.0','darwin x64 '+version])
    assert.throws(()=>runtime.checkElectron(value,'win32'),/ELECTRON/)
})

test('Windows 开发包复用同一服务与引擎设置，空白库首次进入和重开均无中转或自动选择',async t=>{
  const area=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'OnCue Test '))
  t.after(()=>area.remove())
  await emptyWorkbench(area.path)
})

test('C11 仅正常退出、重复探测、主动选择且无调用记录才通过',async t=>{
  const trial=acceptance.workbenchTrial()
  t.after(()=>trial.remove())
  const root=trial.env.LOCALAPPDATA,profile=join(root,'OnCue-Workbench-v1')
  const exit={status:0,signal:null}
  assert.throws(()=>trial.check(exit))
  assert.equal(lstatSync(profile,{throwIfNoEntry:false}),undefined)
  for(const result of [{status:1,signal:null},{status:null,signal:'SIGTERM'},{...exit,error:Error()}])
    assert.throws(()=>trial.check(result),/EXIT/)
  await emptyWorkbench(root)
  const probes=join(root,'probes'),settings=join(profile,'personal-engine.json')
  writeFileSync(probes,'version\nversion\n')
  assert.throws(()=>trial.check(exit))
  writeFileSync(join(profile,'fiction.scope'),'oncue-workbench-1')
  assert.throws(()=>trial.check(exit),/CHOICE/)
  writeFileSync(settings,JSON.stringify({choice:'relay'}))
  assert.throws(()=>trial.check(exit),/CHOICE/)
  writeFileSync(settings,JSON.stringify({choice:'Gemini'}))
  for(const log of ['version\n','version\nversion\nrejected\n']) {
    writeFileSync(probes,log)
    assert.throws(()=>trial.check(exit),/PROBE/)
  }
  writeFileSync(probes,'version\nversion\n')
  assert.equal(trial.check(exit),2)
  const db=new DatabaseSync(join(profile,'local-projects-v1.sqlite'))
  try {db.exec("INSERT INTO sessions(project,slot,session) VALUES('demo','test','sample')")}
  finally {db.close()}
  assert.throws(()=>trial.check(exit),/ACTIVITY/)
})

async function emptyWorkbench(root) {
  const profile=join(root,'OnCue-Workbench-v1')
  mkdirSync(profile)
  await build.windowsWorkbenchBundle(root,profile)
  const service=join(root,'service.cjs')
  assert.ok(!/BANDI_CODEX_RUNTIME|codex_selected|CDX-local-projection-http-01/.test(readFileSync(service,'utf8')))
  const port=`
    const {EventEmitter,once}=require('node:events')
    const port=process.parentPort=new EventEmitter()
    port.postMessage=message=>port.emit('reply',message)
    require(process.argv[1])
    async function request(cmd){
      const reply=once(port,'reply')
      port.emit('message',{data:{seq:1,cmd}})
      return (await reply)[0].value
    }
    async function run(){
      const results=[]
      for(const choice of ['list','relay','scan'])results.push(await request({op:'tools',choice}))
      await request({op:'shutdown'})
      console.log(JSON.stringify(results))
    }
    run()
  `
  for(let i=0;i<2;i++) {
    const result=spawnSync(process.execPath,['--permission','--allow-fs-read='+root,'--allow-fs-write='+root,
      '-e',port,service,profile],{cwd:root,env:{HOME:root,PATH:root,TMPDIR:root},encoding:'utf8',timeout:10000})
    assert.equal(result.status,0,result.stderr)
    const [initial,relay,scan]=JSON.parse(result.stdout)
    assert.equal(initial.tools.relayAvailable,false)
    assert.equal(initial.tools.choice,'')
    assert.deepEqual(initial.tools.versions,{})
    assert.equal(relay.error,'OFFLINE')
    assert.deepEqual(scan.tools,initial.tools)
  }
}
