// 默认未开放并发和任务额度。保留每次追加及预留时采用的修订，重启不据进程是否存在推算执行结果。
export const queueMeterSchema=`
  CREATE TABLE queue_capacity(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), capacity INTEGER NOT NULL CHECK(capacity>=0));
  INSERT INTO queue_capacity VALUES(1,0);
  CREATE TABLE queue_budgets(
    scope TEXT NOT NULL, taskId TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    amount INTEGER NOT NULL CHECK(amount>0), ceiling INTEGER NOT NULL CHECK(ceiling>=amount),
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY(scope,taskId,revision));
  -- 一次实际尝试只有一条记录。未核实启动时保留名额和额度，已启动只计一次，终态不删除计数依据。
  CREATE TABLE queue_calls(
    attemptId TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL, taskId TEXT, revision INTEGER NOT NULL,
    sessionId TEXT NOT NULL, paths TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('held','started','notStarted','ended')),
    reservedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    FOREIGN KEY(scope,taskId,revision) REFERENCES queue_budgets(scope,taskId,revision));
  CREATE UNIQUE INDEX queue_active_session ON queue_calls(sessionId) WHERE state IN ('held','started');
  CREATE INDEX queue_task_calls ON queue_calls(scope,taskId,state);
`
