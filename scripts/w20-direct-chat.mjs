import assert from 'node:assert/strict'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {verify,send} from './w20-delivery-read.mjs'
import {prepareSequence,prepareQueue,readSequenceAnswer} from './w20-sequence.mjs'
import {verifyPersonal,personalReview,receipt} from './w20-head-plan.mjs'
import {newBatch,withinDesk,checkMeter,shot} from './w20-direct-chat-scope.mjs'
import {records} from './w20-direct-chat-ledger.mjs'
import {directChatProof} from './w20-direct-chat-proof.mjs'
import {resize} from './win-window.mjs'

/** 队列只允许原三项任务，第四句不在此受理。按原任务卡定位，检查没有普通问题、额外步骤或模拟调度。 */
async function onlyTasks({panel,cards}){
  assert.equal(await panel.locator('[data-queue-task]').count(),3)
  assert.equal(await panel.locator('[data-queue-item]').count(),3)
  assert.equal(await panel.locator('.queueSignals,[data-queue-task=""]').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.ok(await panel.getByLabel('普通问题',{exact:true}).inputValue()==='')
  for(const {id,regular,card} of cards)
    assert.ok(id&&!regular&&await card.locator('[data-queue-item]').count()===1)
}

/** 以本组第一个任务位置决定一或两项。每项独立验证与确认，单独保留真实等待名额的画面。 */
async function execute(work,board,offset){
  const {capacity,answers,tasks}=work,{cards,panel}=board
  const group=cards.slice(offset,offset+capacity)
  for(const item of group){
    work.check()
    await verify(board,item)
  }
  checkMeter(work,offset*5+group.length*4)
  // 原始双名额中的最后一对是清单加队列问答。这里仅剩清单一项，不能伪造第二个占用来满足旧时序。
  for(const item of group){
    work.check()
    await send(board,item)
  }
  await panel.getByText('并发名额　'+group.length+' / '+capacity,{exact:true}).waitFor()
  if(!offset){
    await cards[capacity].card.getByText('等待名额',{exact:true}).waitFor()
    await shot(work,0)
  }
  for(const item of group){
    const value=await readSequenceAnswer(board,item)
    assert.ok(!value.includes(tasks[3].tag))
    answers.push(value)
  }
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  checkMeter(work,answers.length*5)
}

/** 三句从主会话分别拆分、独立确认。检查首版已保存但未启动，结束后原任务的起止和计量都须归属清楚。 */
async function tasksFirst(work){
  const {ui,capacity}=work,{page}=ui
  await resize(ui,1440)
  const items=await prepareSequence(page)
  assert.ok(items.length===4&&!items[3].id&&items[3].regular&&new Set(items.map(item=>item.tag)).size===4)
  work.tasks=items
  const board=await prepareQueue(page,items.slice(0,3),capacity)
  await onlyTasks(board)
  checkMeter(work,0)
  assert.ok(same(await records(work),[]))
  for(let offset=0;offset<3;offset+=capacity)await execute(work,board,offset)
  work.phases=await records(work)
  await button(board.panel,'关闭执行队列').click()
  await board.panel.waitFor({state:'hidden'})
}

/** 主聊天只认第四题，排除前三题的标记和业务用词。在途不判成功；重开后仍在原主会话逐字核实。 */
async function personalAnswer(work){
  const {tasks,ui}=work,{tag,question}=tasks[3]
  const answer=await receipt({ui,question,tag})
  if(tasks.slice(0,3).some(item=>answer.includes(item.tag))||/错误提示|翻页|订单|帽子|小谭/.test(answer))
    throw Error('DIRECT_CHAT_MIXED')
  return answer
}

/** 从同窗个人草稿重新验证四证。核对页明确零附件、零记忆和正确接收方后只点一次，不以队列接口发问。 */
async function askPersonal(work){
  const {ui,tasks,phases}=work,{page}=ui,{question}=tasks[3]
  await resize(ui,1280)
  await verifyPersonal(ui,question,()=>{
    work.check()
    checkMeter(work,15)
  })
  checkMeter(work,19)
  const excluded=[...tasks.slice(0,3).map(item=>item.tag),'A 商城','B 订单','列清单','AI 总管']
  const confirm=await personalReview(ui,question,excluded)
  await shot(work,1)
  assert.ok(same(await records(work),phases))
  checkMeter(work,19)
  // 这里只记录本机观察到的受理和答复，不把首次出现时间当成个人问答的引擎启动时间。
  const start=performance.now()
  await confirm.click()
  await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
  const 主聊受理提示毫秒=Math.round(performance.now()-start)
  work.personal=await personalAnswer(work)
  work.times={主聊受理提示毫秒,主聊答复显示毫秒:Math.round(performance.now()-start)}
  checkMeter(work)
  assert.ok(same(await records(work),phases))
}

/** 回答后含糊追加只能让本人选择三份原任务。关闭后清空本轮余稿，验证没有第四项或自动分配。 */
async function ambiguous(work){
  const {ui:{field,page},tasks,phases}=work
  await field('草稿').fill('给刚才那个补测试')
  await button(page,'追加要求').click()
  const choose=field('选择原任务')
  assert.ok(await choose.inputValue()===''&&await button(page,'选择影响步骤').isDisabled())
  const values=await choose.locator('option').evaluateAll(nodes=>nodes.map(node=>node.value))
  assert.ok(values.length===4&&values[0]===''&&tasks.slice(0,3).every(item=>values.includes(item.id)))
  await button(page,'关闭追加要求').click()
  await field('草稿').fill('')
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  checkMeter(work)
  assert.ok(same(await records(work),phases))
}

/** 由另一次启动接回同库，先复读个人记录，再读三张原卡。全程不点击验证或发送，不能借查询补发。 */
async function reopen(work){
  const {ui,tasks,answers,personal,phases,capacity}=work,{page}=ui
  checkMeter(work)
  await resize(ui,1024)
  await button(page,'主会话').click()
  assert.ok(await personalAnswer(work)===personal)
  await shot(work,2)
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  const cards=tasks.slice(0,3).map(item=>({...item,card:panel.locator('[data-queue-task="'+item.id+'"]')}))
  const board={panel,cards,details:panel.locator('.queueDetails')}
  await onlyTasks(board)
  for(const [i,item] of cards.entries())assert.ok(await readSequenceAnswer(board,item)===answers[i])
  await shot(work,3)
  assert.ok(same(await records(work),phases))
  checkMeter(work)
}

/** 每档独立普通工作区一库两启。结果只记录三项队列时序和第四句的个人聊天实答，主聊不套用队列名额。 */
export async function directChat({mode,launch,stage,output,runtime}){
  const work=newBatch({mode,stage,output,runtime})
  await withinDesk(work,launch,async work=>{
    await tasksFirst(work)
    await askPersonal(work)
    await ambiguous(work)
  })
  await withinDesk(work,launch,reopen)
  const {capacity,phases,times,files,meter}=work
  const 结果={场景:'组合一',名额:capacity,入口:'主会话个人问答',任务数:3,普通问题:1,普通问题新增任务:0,
    独立核验次数:16,本题答复:4,任务核验前启动:0,队列尝试:3,个人尝试:1,普通问题队列记录:0,首组等待名额:true,
    均无前序:true,首组重叠:capacity===2,三项归零后主聊:true,本题资料:0,本题记忆:0,...times,主聊服务启动毫秒:null,
    含糊追问待指定:true,重开逐字一致:4,未自动补发:true,额外窗口:0,顺序:['登录','翻页','个人清单','主会话个人问答'],
    相对时间:phases,截图:files,实传:meter.rows}
  const data={操作:'脚本代点',来源:'真实第三方 Codex',结果}
  directChatProof(mode,data,()=>{})
  return data
}
