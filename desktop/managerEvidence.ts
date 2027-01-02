import type {AssignmentEvidence,Job} from '../shared/agent'
import {planCriteria} from '../shared/planCriteria'
import type {WorkbenchEdition} from '../shared/workbenchDelivery'
import {display} from './redaction'

/** 总管卡只展示同任务最新回合的方案与封版凭据。原件和最终决定仍在交付版本入口核实。 */
export function managerEvidence(job:Job,permission:AssignmentEvidence['permission'],edition?:WorkbenchEdition):AssignmentEvidence|undefined {
  const plan=job.confirmedPlan??job.proposal
  if(!plan?.body||!job.taskId||job.usedReference)return
  const evidence:AssignmentEvidence={taskId:job.taskId,latest:job.id,version:plan.version,goal:plan.body.goal,
    scope:plan.body.scope,criteria:planCriteria(plan),status:job.proposal?.status??'confirmed',permission:job.proposal?.permission??permission}
  if(job.followUps?.length)evidence.followUp=job.followUps.at(-1)
  if(edition&&job.confirmedPlan&&edition.taskId===job.taskId&&edition.job===job.id&&edition.attempt===job.attempt) {
    if(JSON.stringify(edition.plan)!==JSON.stringify(job.confirmedPlan)||
      JSON.stringify(edition.criteria)!==JSON.stringify(evidence.criteria))throw Error('本版方案与封存记录不符。')
    evidence.edition={version:edition.version,stage:edition.stage,reason:edition.reason,files:edition.files.length,
      execution:edition.execution?.trace,test:edition.test?.trace,review:edition.review?.trace,
      command:edition.command&&display(edition.command,200),
      unresolved:edition.stage==='stale'?undefined:edition.issues.filter(row=>!row.resolution).length+(edition.returned?.length??0)}
  }
  return evidence
}
