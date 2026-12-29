import assert from 'node:assert/strict'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'

const name='虚构灯会',question='虚构灯会本场人数是多少？'
const rules=['甲规则：虚构青灯每场 17 人。','乙规则：虚构纸灯每场 29 人。']

/** 本轮唯一项目同步只读修订、任期及原稿，确认没有其他材料或任务。编号留在驱动内存，不进图片或证据。 */
async function address(page){
  const scopeId=await button(page.locator('nav.side'),name).getAttribute('data-scope-id')
  return page.evaluate(async({scopeId,name,rules,question})=>{
    const requestId=crypto.randomUUID()
    // 首任项目从修订一开始，新增两条规则、保存一次。同步必须在当前范围，不能借 open 刷新核对。
    const r=await window.organization({op:'sync',requestId,scopeId,revision:4})
    if(r.requestId!==requestId||r.error||!r.view)throw Error('ORG_EXPIRE_SYNC')
    const {scope,posts,terms,resources,work,cards}=r.view
    if(scope.id!==scopeId||scope.name!==name||scope.kind!=='project'||scope.leadRevision!==1||
      posts.length!==1||terms.length!==1||resources.length||work.length||cards.length)
      throw Error('ORG_EXPIRE_PROJECT')
    // 按原公共身份和任期核对草稿归属，核对同一个人普通成员对话仍为空。
    const [post]=posts,[term]=terms
    if(scope.leadId!==post.id||post.botId!=='research'||post.engine!=='Codex'||post.draft!==''||
      post.resources.length||post.memories.length!==2||!rules.every(body=>post.memories.some(m=>m.body===body)))
      throw Error('ORG_EXPIRE_POST')
    if(term.postId!==post.id||term.scopeId!==scopeId||!term.termId||term.leadRevision!==1||
      term.endedAt!==null||!term.readable||term.draft!==question||term.override!=='')
      throw Error('ORG_EXPIRE_TERM')
    return {scopeId,revision:scope.revision,postId:post.id,termId:term.termId,leadRevision:term.leadRevision}
  },{scopeId,name,rules,question})
}

/** 仅在新空窗创建一位负责人和两条本轮虚构规则。不授权目录，也不以普通成员草稿代替任期草稿。 */
async function create(page){
  assert.equal(await page.locator('nav.side [data-scope-id]').count(),0)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  const dialog=page.getByRole('dialog',{name:'新建项目',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('项目名称').fill(name)
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  assert.ok(await field('公共 Bot').inputValue()==='research'&&await field('默认引擎').inputValue()==='Codex')
  // 不从同名导航猜测，验明新建项目零目录和首任的联系入口。
  await dialog.getByText('已预览 0 个目录',{exact:true}).waitFor()
  await button(dialog,'创建并进入').click()
  const area=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await area.getByRole('heading',{name:'资料 Bot · '+name,exact:true}).waitFor()
  await area.getByText(/项目负责人对话 · 任期 v1 · 可见资料 0 份目录索引/).waitFor()
  const draft=area.getByLabel('消息草稿',{exact:true}),rule=area.getByLabel('规则内容',{exact:true})
  assert.ok(await draft.inputValue()===''&&await rule.inputValue()==='')
  // 两次记忆和本地问题分别由产品确认，只有最后一次草稿已同步才可打开核对。
  for(const body of rules){
    await rule.fill(body)
    await button(area,'确认记忆').click()
    await area.getByText(body,{exact:true}).waitFor()
  }
  await draft.fill(question)
  await button(area,'保存草稿').click()
  await area.getByText('已同步',{exact:true}).waitFor()
  return area
}

/** 打开一次核对弹窗，保存本轮物理节点和原任职。发送按钮只允许读取可见、可用状态。 */
export async function review(page){
  const area=await create(page),key=await address(page)
  await button(area,'核对任职问答').click()
  const modal=page.getByRole('dialog',{name:'任职问答',exact:true})
  await modal.waitFor()
  const original=await modal.elementHandle()
  const confirm=modal.getByRole('checkbox',{name:'我已核对接收方、问题和资料，内容均为虚构',exact:true})
  const action=button(modal,'确认发送本题')
  return {page,area,key,modal,original,confirm,action}
}

/** 每次核验前重新核对同一弹窗，换页、重挂或改稿均不构成原位到期。 */
export async function unchanged({modal,original}){
  assert.ok(await modal.evaluate((node,source)=>node===source&&node.isConnected,original))
  assert.ok(await modal.locator('.msg').textContent()===question)
  const text=await modal.innerText()
  for(const item of [name+' · 资料 Bot · Codex','负责人任期 v1','仅限虚构文字','原生只读','不含历史、目录或文件',
    '原生跨会话记忆关闭','4 道虚构题','不自动续期','可能计费','HTTP 明文'])assert.ok(text.includes(item))
}

/** 仅查询原任期已存在的状态，既不触发新验证也不提供投递参数。核对号只留在本进程用于两次比较。 */
export function status({page,key}){
  return page.evaluate(address=>window.bandi.organizationQuestion({op:'status',address}),key)
}

/** 按轮次只勾选一条规则。第二轮只读取本人确认状态，不能用主动清空、再次勾选或补发掩盖旧决定。 */
export async function verify(panel,index){
  const {modal,confirm,action}=panel,verify=button(modal,'验证本次任职')
  await verify.waitFor()
  await unchanged(panel)
  const boxes=rules.map(name=>modal.getByRole('checkbox',{name,exact:true}))
  assert.ok(await modal.getByRole('checkbox').count()===2&&await action.count()===0)
  // 首轮为全新记录，两条均未选。到期后旧的选段可以保留或已清空，但不能自动新增第二条。
  assert.ok(!await boxes[1].isChecked()&&(index===1||index===0&&!await boxes[0].isChecked()))
  if(index===1&&await boxes[0].isChecked())await boxes[0].uncheck()
  await boxes[index].check()
  assert.ok(await boxes[index].isChecked()&&!await boxes[1-index].isChecked())
  await verify.click()
  await action.waitFor({timeout:165000})
  await confirm.waitFor()
  await unchanged(panel)
  // 两轮核对来自真实服务新签发的票。显示选段及原始投影都须匹配本轮唯一规则。
  const result=await status(panel)
  assert.ok(result.state==='ready'&&typeof result.ticket==='string'&&result.ticket&&
    result.question===question&&same(result.excerpts,[rules[index]])&&Number.isSafeInteger(result.expiresAt)&&
    result.expiresAt>Date.now()&&result.expiresAt-Date.now()<=120000)
  assert.ok(same(await modal.locator('.excerpt').allTextContents(),['片段 1　'+rules[index]]))
  if(index===0){
    assert.ok(!await confirm.isChecked()&&await action.isDisabled())
    await confirm.check()
    assert.ok(await confirm.isChecked()&&await action.isEnabled())
  }
  return {ticket:result.ticket,at:result.expiresAt}
}

/** 第二轮核对完成直接返回，回查同一任职的空记录、未变原文与票已撤销，禁止尝试发送确认。 */
export async function finish(panel){
  const {page,area,key,modal}=panel
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  assert.ok((await status(panel)).state==='idle')
  await button(area,'任职问答记录').click()
  await modal.getByText('暂无问答记录。',{exact:true}).waitFor()
  assert.equal(await modal.locator('.reviewBox').count(),0)
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  assert.ok(same(await address(page),key))
}
