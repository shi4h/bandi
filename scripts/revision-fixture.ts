import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {realpathSync,existsSync} from 'node:fs'
import {join,basename} from 'node:path'
import {Records} from '../desktop/records'
import {revise} from '../desktop/revision'
import {readDocument} from '../desktop/document'

// 只在本次脚本构建的隔离副本运行，禁止接收任意库路径。所有读取和故障注入均限该副本。
const root=realpathSync(__dirname)
assert.ok(basename(root).startsWith('bandi-send-') && root===realpathSync(process.cwd()))
const directory=join(root,'profile')
assert.ok(existsSync(join(root,'app','task-started'))&&realpathSync(directory)===directory)
const records=new Records(directory)
const {db}=records

/** 只针对已确认的首版虚构样本进行一次指定的本地验证。另一个编辑者也必须走相同的服务事务。 */
function run(mode:string) {
  const {scopeId,chatId}=records.locate()
  const rows=db.prepare('SELECT requestId FROM task_receipts').all()
  assert.equal(rows.length,1)
  const confirmationId=String(rows[0].requestId)
  const address={scopeId,chatId}
  const doc=readDocument(records,address,confirmationId)!
  assert.ok(doc.body.includes('周三再核对准备情况。'))
  if (mode==='fail') {
    // 模拟新版意见写入失败，正文与三条出处都要回滚，原尝试无需再次执行。
    db.exec(`CREATE TRIGGER reject_reply BEFORE INSERT ON feedback_answers WHEN NEW.version=2
      AND NEW.id=2 BEGIN SELECT RAISE(ABORT,'虚构存储失败'); END`)
  } else if (mode==='recover') {
    assert.equal(doc.version,1)
    assert.equal(db.prepare('SELECT count(*) n FROM document_sources').get()?.n,3)
    assert.equal(db.prepare('SELECT count(*) n FROM feedback_answers').get()?.n,0)
    db.exec('DROP TRIGGER reject_reply')
  } else if (mode==='other') {
    // 独立连接只发布一份人工版，保留原任务和首版。当前窗口必须保留尚未保存的文字。
    assert.equal(doc.version,3)
    revise(records,{...address,op:'task.edit',confirmationId,version:3,requestId:randomUUID(),
      viewId:randomUUID(),revision:records.locate().revision,body:doc.body+'\n另一位编辑者已补充复核时间。'})
  } else {
    assert.equal(mode,'check')
    const tables=['local_tasks','task_steps','task_runs','feedback_items','task_increases']
    assert.deepEqual(tables.map(name=>db.prepare('SELECT count(*) n FROM '+name).get()?.n),[1,1,2,2,1])
    // 三版同源，重做产生独立尝试，人工另存沿用第二版证据，既不自动验收也不再扣次数。
    const versions=db.prepare('SELECT * FROM documents ORDER BY version').all()
    assert.deepEqual(versions.map(v=>v.parentVersion),[null,1,2])
    assert.equal(new Set(versions.map(v=>v.taskId)).size,1)
    assert.equal(new Set(versions.map(v=>v.deliveryId)).size,1)
    assert.deepEqual(versions.map(v=>v.author),['research','research','user'])
    assert.notEqual(versions[0].attemptId,versions[1].attemptId)
    assert.equal(versions[1].attemptId,versions[2].attemptId)
  }
}
try {run(process.argv[2])} finally {db.close()}
