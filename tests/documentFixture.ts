import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'
import {confirmTask,type Simulation} from '../desktop/dispatch'
import {beginHistory,finishHistory} from '../desktop/history'
import {Records} from '../desktop/records'
import {preview,resolveSelection} from '../desktop/sources'
import {simulateStep} from '../desktop/step'
import {prepareTask} from '../desktop/task'

const {samples}=require('../scripts/samples.mjs') as {samples:(root:string)=>string[]}
export const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
export const facts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。']
export const pending='待核实：两个日期不一致，最终日期尚未确定。'
export const report=[...facts.map((text,i)=>text+' ['+(i+1)+']'),pending].join('\n')

/** 每例在全新临时库准备三条带真实位置的虚构资料。仅登记模拟问答，随后走实际确认与本地模拟领取。 */
export function setup(t:TestContext,options:{multiline?:boolean;indices?:number[];allowance?:number}={}) {
  // macOS 的系统临时目录常经 /var 链接进入；创建样本前固定真实父目录，沿用原件的严格校验。
  const root=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'bandi-document-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,chats,botId,skill,permission,skillRevision}=records.locate()
  const address={scopeId,chatId},other={scopeId,chatId:chats[1].chatId}
  // 资料写入只针对本次临时目录。多行测试仍使用第三段，不能拆成另外两条引用。
  const originals=samples(root).slice(0,3)
  if (options.multiline) fs.appendFileSync(originals[0],'\n下一行仍属周一原文。')
  const sources=originals.map((path,index)=>{
    const {id,version}=preview(path)
    return resolveSelection({path,id,version,location:locations[index]})
  })
  const owner={...address,attemptId:randomUUID(),requestId:randomUUID()}
  const {db}=records
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,{...address,revision:0,botId,skill,permission,skillRevision,engine:'Codex',
    question:'日期是否一致？',sources},{profileRef:'模拟',clientVersion:'模拟',model:'模拟',policyRevision:'1'})
  db.exec('COMMIT')
  // 故意区分问答总结和交付正文，首版只能来自独立任务的终态。
  assert.ok(finishHistory(records,owner,1,{...owner,output:[
    {state:'completed',type:'message',text:'问答原文不进入首版',citations:[1,2,3]}]}))
  const indices=options.indices??[0,1,2]
  const paths=indices.map(i=>originals[i])
  const draft=prepareTask(records,address,{attemptId:owner.attemptId,revision:0,engine:'Codex',
    goal:'整理本周工作进展',criteria:'说明日期分歧和准备进展',owner:botId,indices})
  // 目标为本地专用模拟器，未授予真实引擎或写入任何用户文件的权限。
  const target:Simulation={scopeId,engine:'Codex',purpose:'task-simulation',
    profileRef:'本地任务',model:'模拟',policyRevision:'1'}
  const input={requestId:randomUUID(),attemptId:owner.attemptId,revision:draft.revision,allowance:options.allowance??1}
  const accepted=confirmTask(records,address,input,target,paths)
  const confirmationId=input.requestId
  const claim={confirmationId,claimId:randomUUID(),paths,target}
  return {root,records,address,other,paths,confirmationId,claim,accepted,input,draft}
}

/** 仅返回已领取尝试的实际标识和指定候选正文，不在模拟器中生成成果版本。 */
export function finish(data:ReturnType<typeof setup>,result=report) {
  return simulateStep(data.records,data.address,data.claim,async ({attemptId,sessionId,turnId})=>({
    attemptId,sessionId,turnId,state:'submitted',result
  }))
}
