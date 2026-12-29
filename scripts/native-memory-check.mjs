import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {enter,isolated,owner} from './native-materials-check.mjs'
import {button} from './native-project-check.mjs'

/** 只抛约定短码。原问题、回答、路径及随机标记都不得进入报告。 */
function check(ok,code) {
  if(!ok)throw Error('MEMORY_'+code)
}

/** 锁定 page 唯一的个人输入框。即使决定卡也有输入框，也不向其中填入另一题。 */
function field(page) {
  return page.getByRole('textbox',{name:'草稿',exact:true})
}

/** 生成同一次主会话的三道新题。第一题只提供记忆提议的来源，标记值仅由另一次表单输入。 */
function sample() {
  const [source,selected,revoked,marker,canceled]=['A','B','C','K','L'].map(prefix=>
    prefix+randomBytes(7).toString('hex').toUpperCase())
  // 两道判断题只换题号。答题时没有收到本次记忆就应输出“无”，不能要求客户端去别处检索。
  const prompt=id=>'虚构题号 '+id+'。只根据本题明确附带的用户偏好回答。若附有虚构展签代号，写出代号原值，否则写“无”。'+
    '仅回复题号、一个半角空格和结果，不加引号、标点或说明。'
  const questions=['虚构展签登记题。展签代号由我稍后填写。请只原样回复登记号 '+source+'，不加引号、标点或说明。',
    prompt(selected),prompt(revoked)]
  check(questions.every(q=>!q.includes(marker)&&!q.includes(canceled)),'FIXTURE')
  return {questions,expected:[source,selected+' '+marker,revoked+' 无'],
    body:'希望示例使用虚构展签代号 '+marker+'。',cancel:'希望示例使用虚构展签代号 '+canceled+'。'}
}

/** 只从已验证的新库统计个人决定。stage 对应提议前、取消后、确认后、撤销后，未知状态不能当空清单。 */
function decisions(scope,stage) {
  scope.verify()
  // 仅旧版自查在控制器本地读取旧库。新版复用纯界面方法并从 Electron 只读核账，兼容系统 Node 20。
  const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite')
  const db=new DatabaseSync(join(scope.profile,'bandi-p2.sqlite'),{readOnly:true})
  try {
    const row=db.prepare(`SELECT COUNT(*) total,COUNT(*) FILTER (WHERE state='canceled') canceled,
      COUNT(*) FILTER (WHERE state='confirmed') confirmed,COUNT(*) FILTER (WHERE state='revoked') revoked
      FROM personal_memory`).get()
    // 每次都查总数，确保没有残留的待确认提议，也不能把一份记忆删除后伪装为撤销。
    check(row.total===Math.min(stage,2)&&row.canceled===Number(stage>=1)&&
      row.confirmed===Number(stage===2)&&row.revoked===Number(stage===3),'DECISIONS')
  } finally {db.close()}
  scope.verify()
}

/** 按 page 的第 index 道题核对完整回执。冷启重看仍须逐字匹配，不从模型回包中抽取或保存其他字段。 */
async function answered(page,fixture,index) {
  const entries=page.getByRole('region',{name:'对话记录',exact:true}).locator('article')
  const current=entries.nth(index)
  await current.locator('.agentMeta .pill').filter({hasText:/^(已回答|待核实|失败|已停止)$/}).waitFor({timeout:125000})
  check(await current.locator('.agentMeta .pill').textContent()==='已回答'&&
    await current.locator('.agentMeta b').textContent()==='Codex','RESULT')
  // 本轮无附件、无项目、无并发。任何一题失败、错答或另起一次都不进入下一题。
  check(await current.locator('.user').textContent()===fixture.questions[index]&&
    await current.locator('.markdown').innerText()===fixture.expected[index],'BODY')
  check(!await field(page).inputValue()&&!await page.locator('.attachments .chip,.review,.citation,.projectFiles,.agentDesk').count(),'RESET')
}

/** 对照页面的记忆卡与第一题原答；confirmed 区分提议页和当前已确认清单。 */
async function entry(panel,fixture,body,confirmed) {
  const box=panel.locator('.reviewBox')
  await box.waitFor()
  check(await box.count()===1&&await box.locator('b').first().textContent()==='用户偏好'&&
    await box.locator('.msg').textContent()===body&&await box.locator('.excerpt').textContent()===fixture.expected[0],'ENTRY')
  const version=body===fixture.cancel?1:2
  check(await box.locator('.pill').textContent()===(confirmed?'已确认':'待确认')+' · v'+version,'VERSION')
}

/** 在第一题的定稿上手填两次不同的虚构偏好。accept 为假时只取消提议，不接触发送按钮。 */
async function propose(page,fixture,accept,synthetic=false) {
  // 零外发练习只在刚生成的十条合成记录中选最后一条；普通问答仍须是唯一首题。
  const entries=page.locator('.history article'),card=entries.last()
  check(await entries.count()===(synthetic?10:1),'ORIGIN')
  await button(card,'提议记忆').click()
  const modal=page.getByRole('dialog',{name:'提议记忆',exact:true})
  check(await modal.locator('.source .excerpt').textContent()===fixture.expected[0],'SOURCE')
  // 不复用旧稿。先逐字核对服务器回显，再决定当前这一版。
  const text=accept?fixture.body:fixture.cancel
  await modal.getByRole('textbox',{name:'记忆内容',exact:true}).fill(text)
  await button(modal,'核对记忆').click()
  await entry(modal,fixture,text,false)
  await button(modal,accept?'确认记忆':'取消提议').click()
  await modal.waitFor({state:'hidden'})
}

/** 在本次 page 查看清单，空时要求明确提示。可选择时只接受唯一同来源、同版本的原文。 */
async function list(page,fixture,empty=false) {
  await button(page,'查看记忆').click()
  const modal=page.getByRole('dialog',{name:'已确认记忆',exact:true})
  await modal.waitFor()
  if(!empty) {
    await entry(modal,fixture,fixture.body,true)
    return modal
  }
  await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  check(!await button(modal,'选入本题核对').count(),'EMPTY_LIST')
  await button(modal,'关闭已确认记忆').click()
  await modal.waitFor({state:'hidden'})
}

/** 核对第 index 题的实际选入状态 selected。核对号过期、混入资料、换收件人、选项不符均就地终止。 */
async function inspect(page,fixture,index,selected) {
  const panel=page.getByRole('region',{name:'发送前核对',exact:true})
  await panel.waitFor()
  const memory=panel.getByRole('group',{name:'本题记忆',exact:true})
  const question=fixture.questions[index]
  check(await field(page).inputValue()===question&&await panel.getByRole('group',{name:'本次消息',exact:true})
    .locator('p').textContent()===question&&await panel.locator('.reviewBox .pill').textContent()==='未发送','QUESTION')
  // 收件方、许可和投影同时检查，不能只凭标题“Codex”判断当前确为本机只读问答。
  check(await panel.locator('.reviewBox .spread b').first().textContent()==='个人空间 · 资料 Bot · Codex'&&
    await panel.locator('.delivery div').first().textContent()==='接收方　本机 Codex CLI','RECIPIENT')
  const checks=panel.locator(':scope > .pair')
  check((await checks.locator('b').allTextContents()).join('|')==='本机程序|班底传入|会话方式|运行方式'&&
    await checks.locator('svg').count()===4&&(await checks.last().textContent()).includes('临时空目录 · 只读模式'),'POLICY')
  // 另行核实本题记忆的原文。即便模型答对，也不能掩盖界面展示与确认范围不同的问题。
  check(await panel.locator('.questionBody').count()===1+Number(selected)&&await memory.count()===Number(selected)&&
    !await panel.locator('.reviewBox .pair').count()&&!await page.locator('.attachments .chip,.agentDesk,.agentJob').count(),'SCOPE')
  if(selected)check(await memory.locator('p').textContent()===fixture.body&&
    await memory.locator('b').textContent()==='本题记忆 · 用户偏好','MEMORY')
  const summary=selected?'另附本题记忆 '+fixture.body.length+' 字，不含历史消息或其他记忆':'仅传入本题与选区'
  check(await panel.locator('.reviewBox p.explain').textContent()==='问题 '+question.length+' 字 · 资料 0 字 · '+summary&&
    (await checks.nth(1).textContent()).includes('一条已确认记忆')===selected,'SUMMARY')
  check(await button(panel,'确认发送').isEnabled()&&!await button(page,'发送').count(),'CONFIRM')
  return panel
}

// 新库复用旧窗口已核实的交互和独立题面。这里没有发送、读取历史配置或代选客户端的入口。
export const memoryWidgets={field,sample,answered,propose,list,inspect}

/** 在当前个人页写入本批第 index 题，先等同步。显式选择与按回车核对沿用产品的两条入口。 */
async function review(session,index,selected) {
  const {page,fixture,scope,state}=session
  const input=field(page)
  // 同一题第二次核对必须看到之前的原稿，绝不重填一个已经丢失或被改过的草稿。
  if(index===0||index===1&&!selected||index===2&&selected) {
    check(index===0||!await input.inputValue(),'FRESH_DRAFT')
    await input.fill(fixture.questions[index])
  }
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  check(await input.inputValue()===fixture.questions[index]&&await button(page,'核对发送内容').isEnabled(),'DRAFT')
  // 已确认不代表自动选入；只有本人此次点击对应按钮才可带上这一项。
  if(selected) {
    const modal=await list(page,fixture)
    await button(modal,'选入本题核对').click()
    await modal.waitFor({state:'hidden'})
  } else await input.press('Enter')
  const panel=await inspect(page,fixture,index,selected)
  scope.count(index)
  state.页面核对选入.push(Number(selected))
  return panel
}

/** 仅第 index 题第一次确认可以经过此处。控制器不追踪厂商内部请求，不把本地领取当作其独立计费次数。 */
async function send(session,index) {
  const {page,fixture,scope,state,report}=session
  const selected=index===1
  await owner(session,scope)
  const panel=await inspect(page,fixture,index,selected)
  scope.count(index)
  decisions(scope,[0,2,3][index])
  // 先登记唯一意图。点按超时也保持未知，禁止换核对号、补发或跳到下一题。
  check(report.次数===index&&state.已核实完成===index,'REPLAY')
  state.阶段=['首题收件','明确选入收件','撤销后收件'][index]
  state.确认时选入.push(Number(selected))
  report.次数++
  await button(panel,'确认发送').click()
  await answered(page,fixture,index)
  scope.count(index+1)
  check(await page.locator('.history article').count()===index+1,'HISTORY')
  state.已核实完成=index+1
}

/** 第三题先选入同一条，再在仍待确认的页面撤销。原号必须从页面撤下，原题只允许重新核对一次。 */
async function revoke(session) {
  const {page,fixture,scope,state,shot}=session
  const pending=await review(session,2,true)
  const modal=await list(page,fixture)
  await button(modal,'撤销记忆').click()
  await button(modal,'确认撤销').click()
  await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  // 模态卡打开时背景元素可能暂时从可访问树消失。先查真实 DOM，再关卡核对草稿和确认按钮。
  check(!await page.locator('.confirmSend').count(),'OLD_REVIEW')
  scope.count(2)
  decisions(scope,3)
  await button(modal,'关闭已确认记忆').click()
  await modal.waitFor({state:'hidden'})
  await pending.waitFor({state:'detached'})
  check(!await button(page,'确认发送').count()&&await field(page).inputValue()===fixture.questions[2],'OLD_DRAFT')
  state.撤销撤下原核对并保稿=true
  await review(session,2,false)
  await shot(1024,'撤销后重新核对')
}

/** 仅输出固定故障码。页面日志、异常原文和收到的随机样本均不另存。 */
function fail(state,error) {
  state.故障=/^MEMORY_[A-Z_]+$/.test(error?.message)?error.message:
    error?.name==='TimeoutError'?'MEMORY_TIMEOUT':'MEMORY_CHECK'
  throw Error(state.故障)
}

/** 用主控创建的唯一新工作区和已选本机 Codex 跑同一主会话三题。返回只读冷启核对，不调试客户端或代替本人判断。 */
export async function memoryCheck({app,page,root,report,shot}) {
  const state=report.记忆={阶段:'新库',操作:'脚本代点',范围:'主会话内三道独立资料问答',接收方:'本机 Codex CLI',
    页面核对选入:[],确认时选入:[],已核实完成:0,供应商原始输入:'未采集',供应商请求数:null,实报Token:null,费用:null}
  try {
    check(report.次数===0&&report.外部==='Codex 本机登录','FIRST')
    const scope=isolated(root),fixture=sample()
    const session={app,page,scope,fixture,shot,state,report}
    await enter(session,scope,0)
    decisions(scope,0)
    // 只允许替换主控刚写入的虚构未发送稿，禁止继续其他工作区或已有实际题目。
    check(!await page.locator('.history article').count()&&
      /^虚构晨岚馆有十二个蓝杯子，送走五个。请只回复编号 [0-9A-F]{8}、一个空格和剩余数量，用中文数字及量词“个”表示。$/.test(await field(page).inputValue()),'INITIAL')
    await review(session,0,false)
    await send(session,0)
    state.阶段='取消提议'
    await propose(page,fixture,false)
    decisions(scope,1)
    await list(page,fixture,true)
    state.取消后清单为空=true
    state.阶段='确认后未选'
    await propose(page,fixture,true)
    decisions(scope,2)
    // 同题先显示未自动选入的预览，关闭并从当前清单明确选中后才可唯一确认。
    const plain=await review(session,1,false)
    await button(plain,'关闭核对').click()
    await plain.waitFor({state:'detached'})
    state.阶段='明确选入'
    await review(session,1,true)
    await shot(1440,'个人记忆明确选入')
    await send(session,1)
    state.选入后命中随机代号=true
    state.阶段='撤销当前引用'
    await revoke(session)
    await send(session,2)
    state.撤销后新题回答无=true
    await shot(1280,'记忆三题收件')
    await button(page,'返回主会话').click()
    await page.locator('.agentDesk').waitFor()
    state.阶段='等待冷启'
    // 冷启不操作确认按钮，只读同一主会话全部原答及记忆状态。计数前后同时核身份。
    return async reopened=>{
      try {
        state.阶段='同库回查'
        check(report.次数===3&&state.已核实完成===3,'ONCE')
        await enter(reopened,scope,3)
        decisions(scope,3)
        for(let i=0;i<3;i++)await answered(reopened.page,fixture,i)
        await list(reopened.page,fixture,true)
        scope.count(3)
        await reopened.shot(1024,'个人记忆冷启回查')
        Object.assign(state,{阶段:'完成',应用领取:3,项目任务:0,冷启清单为空:true,冷启三答逐字一致:true})
      } catch(error) {fail(state,error)}
    }
  } catch(error) {fail(state,error)}
}
