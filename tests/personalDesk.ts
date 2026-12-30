import assert from 'node:assert/strict'
import test,{type TestContext} from 'node:test'
import {mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {PersonalDesk} from '../desktop/personalDesk'
import {deskIntent,type DeskAction} from '../shared/personalDesk'
import {executionPolicySnapshot,policyDifferences} from '../shared/policy'
import {agentPolicy,defaultPolicy} from '../shared/agent'

/** 为 t（Node 测试上下文）创建临时目录，返回实际选择与清单服务。回收站和原生选框只记录调用。 */
async function fixture(t:TestContext){
  const folder=await realpath(await mkdtemp(join(tmpdir(),'oncue-personal-')))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const trashed:string[]=[]
  let approved=false
  let shown=''
  const desk=new PersonalDesk({pick:async()=>folder,confirm:async()=>approved,
    trash:async path=>{trashed.push(path)},reveal:path=>{shown=path}})
  /** 对 action（个人任务类型）打开并校验当前预览，返回确认请求及文件清单。 */
  async function pick(action:DeskAction) {
    const {preview}=await desk.handle({kind:'pick',action})
    assert.ok(preview)
    const request={kind:'execute',id:preview.id,indices:[0],layout:'landscape',seconds:2}
    return {request,files:preview.files}
  }
  return {folder,desk,trashed,pick,approve:()=>{approved=true},shown:()=>shown}
}

test('OnCue 个人请求识别限定为实际操作，开发和咨询仍走原路由',()=>{
  assert.equal(deskIntent('帮我清理一下电脑垃圾'),'cleanup')
  assert.equal(deskIntent('整理下载文件夹'),'organize')
  assert.equal(deskIntent('用剪映把照片做成一个有创意的视频'),'video')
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
  const {request}=await pick('organize')
  const result=await desk.handle(request)
  assert.ok(result.output,result.error)
  assert.equal(await readFile(join(folder,'记录.txt'),'utf8'),'本地样本')
  assert.equal(await readFile(join(result.output,'文档','记录.txt'),'utf8'),'本地样本')
  await desk.handle({kind:'reveal',id:request.id})
  assert.equal(shown(),result.output)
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
