import assert from 'node:assert/strict'
import test,{type TestContext} from 'node:test'
import fs,{mkdir,mkdtemp,readdir,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {PersonalDesk} from '../desktop/personalDesk'
import {AgentManager} from '../desktop/agentManager'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {deskBudget,deskIntent,type DeskAction} from '../shared/personalDesk'
import {executionPolicySnapshot,policyDifferences} from '../shared/policy'
import {agentPolicy,defaultPolicy} from '../shared/agent'

/** 为 t（Node 测试上下文）创建临时目录，返回实际选择与清单服务。回收站和原生选框只记录调用。 */
async function fixture(t:TestContext){
  const folder=await realpath(await mkdtemp(join(tmpdir(),'oncue-personal-')))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const trashed:string[]=[]
  let approved=false
  let shown=''
  const desktop={pick:async()=>folder,confirm:async()=>approved,
    trash:async(path:string)=>{trashed.push(path)},reveal:(path:string)=>{shown=path}}
  const desk=new PersonalDesk(desktop)
  /** 对 action（个人任务类型）打开并校验当前预览，返回确认请求及文件清单。 */
  async function pick(action:DeskAction) {
    const {preview}=await desk.handle({kind:'pick',action})
    assert.ok(preview,'未能取得预览')
    const request={kind:'execute',id:preview.id,indices:[0],layout:'landscape',seconds:2}
    return {request,files:preview.files,preview}
  }
  return {folder,desk,desktop,trashed,pick,approve:()=>{approved=true},shown:()=>shown}
}

test('OnCue 个人请求识别限定为实际操作，开发和咨询仍走原路由',()=>{
  assert.equal(deskIntent('帮我清理一下电脑垃圾'),'cleanup')
  assert.equal(deskIntent('帮我清理电脑'),'cleanup')
  assert.equal(deskIntent('整理下载文件夹'),'organize')
  assert.equal(deskIntent('整理照片和视频文件'),'organize')
  assert.equal(deskIntent('用剪映把照片做成一个有创意的视频'),'video')
  assert.equal(deskIntent('请把照片做成影片'),'video')
  for(const question of ['新增清理电脑垃圾的功能','怎么清理临时文件','不要删除临时文件','新增一个登录功能'])assert.equal(deskIntent(question),undefined)
})

test('OnCue 清理限清单文件，原生取消、重复请求和目录外链接均不生效',async t=>{
  const {folder,desk,pick,approve,trashed}=await fixture(t)
  await writeFile(join(folder,'.DS_Store'),'sample')
  await writeFile(join(folder,'新下载.part'),'sample')
  await symlink(join(folder,'.DS_Store'),join(folder,'Thumbs.db'))
  const {request,files}=await pick('cleanup')
  assert.deepEqual(files.map(item=>item.name),['.DS_Store'])
  assert.ok((await desk.handle({...request,path:'/'})).error)
  assert.ok((await desk.handle(request)).cancelled)
  approve()
  assert.ok((await desk.handle(request)).error)
  const next=await pick('cleanup')
  assert.ok((await desk.handle(next.request)).result)
  assert.ok((await desk.handle(next.request)).error)
  assert.deepEqual(trashed,[join(folder,'.DS_Store')])
})

test('OnCue 变化的文件、越界序号和重复序号不能使用原清单',async t=>{
  const {folder,desk,pick,approve,trashed}=await fixture(t)
  const path=join(folder,'Thumbs.db')
  await writeFile(path,'old')
  const {request}=await pick('cleanup')
  approve()
  await writeFile(path,'new contents')
  assert.ok((await desk.handle(request)).error)
  for(const indices of [[1],[0,0]])assert.ok((await desk.handle({...((await pick('cleanup')).request),indices})).error)
  assert.equal(trashed.length,0)
})

test('OnCue 分类创建独立副本，结果打开仅使用宿主产物',async t=>{
  const {folder,desk,pick,shown}=await fixture(t)
  await writeFile(join(folder,'记录.txt'),'本地样本')
  const {request,preview}=await pick('organize')
  const result=await desk.handle(request)
  assert.ok(result.output,result.error)
  assert.equal(result.output,preview.output)
  assert.equal(await readFile(join(folder,'记录.txt'),'utf8'),'本地样本')
  assert.equal(await readFile(join(result.output,'文档','记录.txt'),'utf8'),'本地样本')
  await desk.handle({kind:'reveal',id:request.id})
  assert.equal(shown(),result.output)
})

test('取消使预览失效，并发重复确认仅受理一次',async t=>{
  const {folder,desk,desktop,pick,trashed,approve}=await fixture(t)
  await writeFile(join(folder,'Thumbs.db'),'sample')
  const {request}=await pick('cleanup')
  assert.ok((await desk.handle({kind:'discard',id:request.id})).cancelled)
  approve()
  assert.match((await desk.handle(request)).error!,/预览已失效/)
  const confirm=t.mock.method(desktop,'confirm')
  const next=await pick('cleanup')
  const [first,second]=await Promise.all([desk.handle(next.request),desk.handle(next.request)])
  assert.ok(first.result)
  assert.match(second.error!,/仍在执行/)
  assert.equal(confirm.mock.callCount(),1)
  assert.deepEqual(trashed,[join(folder,'Thumbs.db')])
})

test('确认期间末项过期时整批停止，回收站部分失败时只回报实际完成数',async t=>{
  const {folder,desk,desktop,pick,trashed}=await fixture(t)
  for(const name of ['.DS_Store','Thumbs.db'])await writeFile(join(folder,name),'old')
  const {request,files}=await pick('cleanup')
  const confirm=t.mock.method(desktop,'confirm',async()=>true)
  confirm.mock.mockImplementationOnce(async()=>{
    await writeFile(join(folder,files[1].name),'changed')
    return true
  })
  assert.match((await desk.handle({...request,indices:[0,1]})).error!,/已变化/)
  assert.deepEqual(trashed,[])
  const next=await pick('cleanup')
  const failed={...next.request,indices:[0,1]}
  t.mock.method(desktop,'trash').mock.mockImplementationOnce(async()=>{throw Error('回收站不可用')},1)
  assert.match((await desk.handle(failed)).error!,/已移入回收站 1 项/)
  assert.match((await desk.handle(failed)).error!,/预览已失效/)
  assert.deepEqual(trashed,[join(folder,files[0].name)])
})

test('预览路径占用、源文件指向目录外部或执行时空间不足均不写入副本',async t=>{
  const {folder,desk,pick}=await fixture(t)
  const outside=await fixture(t)
  const path=join(folder,'样本.txt')
  await writeFile(path,'sample')
  const {request,preview}=await pick('organize')
  assert.ok(preview.output)
  await symlink(outside.folder,preview.output)
  assert.match((await desk.handle(request)).error!,/占用/)
  const changed=await pick('organize')
  await rm(path)
  await writeFile(join(outside.folder,'原件.txt'),'sample')
  await symlink(join(outside.folder,'原件.txt'),path)
  assert.match((await desk.handle(changed.request)).error!,/已变化/)
  assert.deepEqual(await readdir(outside.folder),['原件.txt'])
  await writeFile(join(folder,'另一个样本.txt'),'sample')
  const low=await pick('organize')
  assert.ok(low.preview.space?.output)
  const before=await readdir(folder)
  t.mock.method(fs,'statfs',async()=>({bavail:0,bsize:4096}))
  assert.match((await desk.handle(low.request)).error!,/空间不足/)
  assert.deepEqual(await readdir(folder),before)
})

test('复制最后一项时已暂存的中间项被改写，发布前整批撤销并清理暂存',async t=>{
  const {folder,desk,pick}=await fixture(t)
  const names=['1.txt','2.txt','3.txt']
  for(const name of names)await writeFile(join(folder,name),'old')
  const {request}=await pick('organize')
  const open=fs.open
  t.mock.method(fs,'open',async(...args:Parameters<typeof open>)=>{
    if(args[0]===join(folder,'3.txt'))await writeFile(join(folder,'2.txt'),'changed')
    return open(...args)
  })
  assert.match((await desk.handle({...request,indices:[0,1,2]})).error!,/已变化/)
  assert.deepEqual((await readdir(folder)).sort(),names)
  assert.equal(await readFile(join(folder,'2.txt'),'utf8'),'changed')
})

test('预算按实际选择和分镜时长计算，共盘合计、异盘分别核对',()=>{
  const unit=1024*1024
  const photo={name:'样本.png',size:unit,category:'照片'}
  assert.equal(deskBudget('video',[photo],2,{output:5*unit}).estimated,5*unit)
  assert.match(deskBudget('video',[photo],3,{output:5*unit}).error,/产物目录/)
  assert.equal(deskBudget('video',[photo],2,{output:2*unit,scratch:3*unit}).error,'')
  assert.match(deskBudget('video',[photo],2,{output:2*unit,scratch:2*unit}).error,/临时目录/)
  assert.match(deskBudget('video',Array(37).fill(photo),2).error,/最多选择/)
  assert.equal(deskBudget('organize',[photo],2,{output:unit}).error,'')
  assert.match(deskBudget('organize',[photo,photo],2,{output:unit}).error,/空间不足/)
})

test('缺少核验工具仍可选择照片和查看分镜，直接执行也必须停止',async t=>{
  const {folder,desk,pick}=await fixture(t)
  const access=fs.access
  const permissions=t.mock.method(fs,'access',async(path:Parameters<typeof access>[0],mode?:number)=>{
    if(String(path).endsWith('/ffprobe')||path===folder)throw Error('不可用')
    await access(path,mode)
  })
  await writeFile(join(folder,'照片.png'),'sample')
  const {request,preview,files}=await pick('video')
  assert.equal(files.length,1)
  assert.match(preview.blocked!,/FFprobe.*预览分镜/)
  assert.equal(preview.output,undefined)
  permissions.mock.restore()
  assert.equal((await desk.handle(request)).error,preview.blocked)
  assert.deepEqual(await readdir(folder),['照片.png'])
})

test('个人清单不可跨窗口或绑定项目，实际副本及令牌不能作为项目记忆来源',async t=>{
  const {folder,desk,pick,desktop}=await fixture(t)
  const data=join(folder,'data')
  const projectFolder=join(folder,'project')
  await mkdir(data)
  await mkdir(projectFolder)
  const records=new Records(data)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  records.projects=new LocalProjects(records.db,data)
  const project=records.projects.add(scopeId,botId,projectFolder)
  const manager=new AgentManager(records,()=>{throw Error('个人材料禁止投递')})
  try {
    await writeFile(join(folder,'个人材料.txt'),'本地样本')
    const {request}=await pick('organize')
    assert.ok((await new PersonalDesk(desktop).handle(request)).error)
    assert.ok((await desk.handle({...request,project})).error)
    assert.ok((await desk.handle(request)).output)
    const read={kind:'memory',project,action:{type:'read'}} as const
    const forged={...read,action:{...read.action,job:request.id}}
    assert.match(manager.handle(records.locate(),forged,randomUUID()).error!,/来源回合/)
    assert.deepEqual(manager.handle(records.locate(),read,randomUUID()).memory?.notes,[])
    assert.deepEqual(manager.handle(records.locate(),{kind:'list',project},randomUUID()).view?.jobs,[])
  } finally {
    await manager.close()
    records.db.close()
  }
})

test('OnCue 照片选材按文件名自然顺序，排除非图片和符号链接',async t=>{
  const {folder,pick}=await fixture(t)
  for(const name of ['10.png','2.jpg','3.webp','secret.txt'])await writeFile(join(folder,name),'sample')
  await symlink(join(folder,'2.jpg'),join(folder,'1.jpg'))
  assert.deepEqual((await pick('video')).files.map(item=>item.name),['2.jpg','3.webp','10.png'])
})

test('OnCue 项目角色配置进入排队设置快照，拒绝未知职责和命令',()=>{
  const policy=agentPolicy.parse({...defaultPolicy,roles:{test:{engine:'Gemini',model:'test-1'}}})
  assert.deepEqual(policyDifferences(executionPolicySnapshot(defaultPolicy,{}),executionPolicySnapshot(policy,{})),['角色分工已变化'])
  assert.equal(agentPolicy.safeParse({...policy,roles:{unknown:{engine:'Codex',model:''}}}).success,false)
  assert.equal(agentPolicy.safeParse({...policy,roles:{test:{engine:'Codex',model:'--run cmd'}}}).success,false)
})
