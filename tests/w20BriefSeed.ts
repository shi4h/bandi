import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {OrganizationService} from '../desktop/organization'
import {atomic,items} from '../desktop/queueRecords'
import {schedule} from '../desktop/queueSchedule'
import {populate} from './briefSample'

/** 仅为实装简报独立样本建立待验收和外部交接，不把旧演练申请号伪装成实装动作。调度只跑一条本地模拟。 */
export function seed(db:DatabaseSync){
  const ids=atomic(db,()=>populate(db,'accept'))
  assert.ok(schedule(db,ids.store).has(ids.store))
  const rows=items(db,ids.store)
  assert.ok(rows.length===1&&rows[0].state==='running')
  return ids
}

/** 在独立连接通过同一组织业务入口产生对端决定，不开副窗。仅允许指定虚构项目的首任变更或空项目撤任。 */
export function peer(db:DatabaseSync,op:'vacant'|'replace'|'compete'){
  const name={vacant:'乙空项目',replace:'丙独立项目',compete:'虚构商城'}[op]
  const rows=db.prepare("SELECT id FROM org_scopes WHERE name=? AND kind='project'").all(name)
  assert.equal(rows.length,1)
  const scopeId=String(rows[0].id),peer=new OrganizationService(db)
  const first=peer.handle({op:'visit',requestId:randomUUID(),targetId:scopeId}).view!
  assert.ok(first.scope.leadId&&first.scope.leadRevision===1&&!first.resources.length)
  // 工作台发出的预览号必须来自这个操作对端。不能借用主窗预览号或直接改写任职记录。
  const request=(revision:number,intent:object)=>{
    const result=peer.handle({...intent,revision,scopeId,requestId:randomUUID()})
    assert.equal(result.error,undefined)
    return result
  }
  if(op==='vacant'){
    assert.equal(first.work.length,0)
    const target={postId:first.scope.leadId}
    const {reviewId}=request(first.scope.revision,{op:'impact',target})
    const result=request(first.scope.revision,{op:'remove',target,reviewId})
    assert.ok(!result.view?.scope.leadId&&result.view?.scope.leadRevision===2)
    return true
  }
  // 丙新任只通过本项目新建普通任职。争用场景则使用主窗刚创建的备选人，提交前仍是同一份修订。
  const view=op==='compete'?first:request(first.scope.revision,{op:'appoint',botName:'小岚',
    engine:'Codex',skills:['项目跟进']}).view!
  const postId=view.posts.find(p=>p.name===(op==='compete'?'小周':'小岚'))!.id
  const {reviewId}=request(view.scope.revision,{op:'leadReview',postId,leadRevision:1})
  const {scope}=request(view.scope.revision,{op:'leadChange',postId,leadRevision:1,reviewId}).view!
  assert.ok(scope.leadId===postId&&scope.leadRevision===2)
  return true
}
