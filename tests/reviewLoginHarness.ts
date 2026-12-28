import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import type {TestContext} from 'node:test'
import {AuthService} from '../desktop/authService'
import {InboxService} from '../desktop/inboxService'
import {OrganizationService} from '../desktop/organization'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import {binding,initializeReview} from '../desktop/reviewRecords'
import type {InboxGroup} from '../shared/inbox'
import {seedReview} from './reviewFixture'

/** 仅在全新复核包建两个独立任务。本组只实际执行登录内存样本，导出任务停在首步待批，不运行 Git 或命令。 */
export function loginSample(t:TestContext){
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-review-inbox-'))
  const home=join(root,'虚构样本'),identity=directory(root).identity
  const records=new Records(root,{initialize:initializeReview,delivery:true})
  const {db}=records
  let service:AuthService|undefined
  t.after(()=>{
    service?.close()
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  // 已选两个目录只属于本例，固定文件不会进入总览。专用服务建立独立的导出申请。
  mkdirSync(home)
  for(const name of ['前端','服务','小程序'])mkdirSync(join(home,name))
  writeFileSync(join(home,'前端','导出模板.csv'),'姓名,电话,房间\n用户备注,保持,原样\n',{flag:'wx'})
  writeFileSync(join(home,'服务','字段约定.csv'),'姓名,房间,电话\n',{flag:'wx'})
  const first=seedReview(db,home),scopeId=first.scopeId
  service=new AuthService({db,home,owner:()=>scopeId,notify:()=>{}})
  service.seed(first)
  // 通过正式绑定取得登录分工和复核步骤。保留同项目的另一份审批，防止将全项目队列一起隐藏。
  const row=db.prepare("SELECT taskId,planVersion FROM review_tasks WHERE scope=? AND kind='login'").get(scopeId)!
  const target={scopeId,taskId:String(row.taskId),version:Number(row.planVersion)}
  const source=binding(db,target)
  const inbox=new InboxService(records)
  const org=new OrganizationService(db,false,true,inbox)
  /** 返回单一组别的原总览结果，页签筛选不能代替整体待办数。 */
  const list=(group:InboxGroup='pending')=>inbox.handle({kind:'list',filter:{group}}).view!
  /** 按复核步骤编号筛选原工作，不从可重复标题推断归属。 */
  const single=(group:InboxGroup)=>{
    const matches=list(group).items.filter(item=>item.anchor?.id===source.reviewer)
    assert.equal(matches.length,1)
    return matches[0]
  }
  return {db,home,first,scopeId,target,source,inbox,org,list,single}
}
