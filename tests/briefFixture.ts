import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import type {TestContext} from 'node:test'
import {InboxService} from '../desktop/inboxService'
import {OrganizationService} from '../desktop/organization'
import {initializeOrg} from '../desktop/orgRecords'
import {Records} from '../desktop/records'
import {seedBrief} from './briefSample'

/** 每例建立全新临时库。只回收已核对过真实路径的本次文件，任何额外文件均不递归处理。 */
export function freshRecords(t:TestContext) {
  const parent=realpathSync(tmpdir()),dir=mkdtempSync(join(parent,'bandi-brief-'))
  const records=new Records(dir,{initialize:initializeOrg})
  t.after(()=>{
    if (records.db.isOpen) records.db.close()
    const file=join(dir,'bandi-p2.sqlite')
    assert.equal(dirname(dir),parent)
    // 复验文件和父目录的实际位置，拒绝试验过程中被替换的链接。
    assert.equal(realpathSync(dir),dir)
    assert.equal(realpathSync(file),file)
    unlinkSync(file)
    rmdirSync(dir)
  })
  return records
}

/** 与桌面试验包共用建库、模拟任务和主窗授权方式。各组单独初始化，不能复用前一轮已经撤销的印记。 */
export function briefFixture(t:TestContext) {
  const records=freshRecords(t),{db}=records
  const ids=seedBrief(db)
  const service=new OrganizationService(db,false,true,new InboxService(records))
  return {records,db,ids,service}
}
