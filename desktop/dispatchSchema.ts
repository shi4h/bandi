// 仅全新测试库建立本地任务记录。P1 一项任务对应一版方案、一个步骤和一个待办。
// 回执可多对一，来源版本唯一，避免不同窗口用不同请求号重复确认。
export const dispatchSchema=`
  CREATE TABLE local_tasks(
    id TEXT PRIMARY KEY,scope TEXT NOT NULL,chat TEXT NOT NULL,sourceAttempt TEXT NOT NULL,
    revision INTEGER NOT NULL,permission INTEGER NOT NULL,target TEXT NOT NULL,
    allowance INTEGER NOT NULL CHECK(allowance>=0),budgetRevision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(scope,chat,sourceAttempt,revision),
    FOREIGN KEY(sourceAttempt,scope,chat) REFERENCES attempts(id,scope,chat));
  -- 原核对号只用来匹配重送，不能恢复原件路径或再次授权。独立调度测试无窗口，两项同时为空。
  CREATE TABLE task_receipts(requestId TEXT PRIMARY KEY,task TEXT NOT NULL REFERENCES local_tasks,
    intent TEXT NOT NULL,reviewId TEXT UNIQUE,chatRevision INTEGER,
    CHECK((reviewId IS NULL)=(chatRevision IS NULL)));
  CREATE INDEX receipts_by_task ON task_receipts(task);
  CREATE TABLE task_plans(id TEXT PRIMARY KEY,task TEXT NOT NULL UNIQUE REFERENCES local_tasks,
    payload TEXT NOT NULL,digest TEXT NOT NULL,sources TEXT NOT NULL,skillRevision INTEGER NOT NULL);
  CREATE TABLE task_steps(id TEXT PRIMARY KEY,plan TEXT NOT NULL UNIQUE REFERENCES task_plans);
  CREATE TABLE task_queue(id TEXT PRIMARY KEY,step TEXT NOT NULL UNIQUE REFERENCES task_steps,
    state TEXT NOT NULL CHECK(state IN ('ready','unknown','failed','submitted')));
  CREATE TABLE task_runs(
    id TEXT PRIMARY KEY,claimId TEXT NOT NULL UNIQUE,queue TEXT NOT NULL REFERENCES task_queue,sessionId TEXT NOT NULL UNIQUE,
    turnId TEXT NOT NULL UNIQUE,state TEXT NOT NULL CHECK(state IN ('unknown','not_started','failed','submitted')),
    result TEXT,created INTEGER NOT NULL);
  CREATE INDEX task_usage ON task_runs(queue,state);
  CREATE TABLE task_increases(requestId TEXT PRIMARY KEY,task TEXT NOT NULL REFERENCES local_tasks,
    revision INTEGER NOT NULL,extra INTEGER NOT NULL CHECK(extra>0),documentVersion INTEGER,UNIQUE(task,revision));
  -- 不同受理表原本各自去重，同一编号可能先确认再追加额度。统一登记意图，随业务事务一起回滚。
  CREATE TABLE accepted_requests(id TEXT PRIMARY KEY);
  CREATE TRIGGER record_chat_request BEFORE INSERT ON receipts BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.id);
    INSERT INTO accepted_requests VALUES(NEW.id);
  END;
  CREATE TRIGGER record_confirmation BEFORE INSERT ON task_receipts BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
  CREATE TRIGGER record_increase BEFORE INSERT ON task_increases BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
`
