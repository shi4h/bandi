import type {DatabaseSync} from 'node:sqlite'
import type {Address} from './records'

export type ChatIsolation='personal'|'system'

/** 仅在全新工作区的建库事务中初始化。原来强隔离只存在于单元测试参数中，切换视图就没有可追溯的要求。
 * 将系统隔离要求绑到新聊天的范围和编号，不能靠改标题、换引擎或继承另一聊天的实测资格解除。 */
export function initializeChatIsolation(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('DATABASE_CONFLICT')
  // 此时只有本次初始化的两个个人入口。已有库不补行，缺失策略也不能按个人可信模式继续。
  db.exec(`CREATE TABLE chat_isolation(scope TEXT,chat TEXT,mode TEXT NOT NULL CHECK(mode IN ('personal','system')),
    PRIMARY KEY(scope,chat),FOREIGN KEY(scope,chat) REFERENCES chats(scope,id)) WITHOUT ROWID;
    INSERT INTO chat_isolation SELECT scope,id,'personal' FROM chats;
    -- 同号冲突替换可能不经过删除触发器。先拒绝重复登记，避免重开时把原系统隔离要求换成个人模式。
    CREATE TRIGGER chat_isolation_once BEFORE INSERT ON chat_isolation
      WHEN EXISTS(SELECT 1 FROM chat_isolation WHERE scope=NEW.scope AND chat=NEW.chat)
      BEGIN SELECT RAISE(ABORT,'SCOPE_DENIED'); END;
    CREATE TRIGGER chat_isolation_fixed BEFORE UPDATE ON chat_isolation
      BEGIN SELECT RAISE(ABORT,'SCOPE_DENIED'); END;
    CREATE TRIGGER chat_isolation_bound BEFORE DELETE ON chat_isolation
      BEGIN SELECT RAISE(ABORT,'SCOPE_DENIED'); END;`)
  // 本候选没有系统级证据。即使只调用入账端绕过界面和核对，也不能写入受限或无策略对话的执行尝试。
  db.exec(`CREATE TRIGGER chat_attempt_guard BEFORE INSERT ON attempts
    WHEN NOT EXISTS(SELECT 1 FROM chat_isolation WHERE scope=NEW.scope AND chat=NEW.chat AND mode='personal')
    BEGIN SELECT RAISE(ABORT,'CAPABILITY_UNVERIFIED'); END;
    -- 尝试创建后只允许更新本次状态或次数，不得换到另一聊天领取或归还。
    CREATE TRIGGER chat_attempt_owner BEFORE UPDATE OF scope,chat ON attempts
      WHEN NOT (NEW.scope IS OLD.scope AND NEW.chat IS OLD.chat)
      BEGIN SELECT RAISE(ABORT,'SCOPE_DENIED'); END;`)
}

/** 重开使用只读连接先核对本批策略及约束。若表、触发器或聊天约束不完整，拒绝启动，不在旧文件补策略。 */
export function verifyChatIsolation(db:DatabaseSync) {
  const guards=db.prepare(`SELECT count(*) n FROM sqlite_schema WHERE type='trigger'
    AND ((tbl_name='chat_isolation' AND name IN ('chat_isolation_once','chat_isolation_fixed','chat_isolation_bound'))
    OR (tbl_name='attempts' AND name IN ('chat_attempt_guard','chat_attempt_owner')))`).get()
  if(guards?.n!==5)throw Error('DATABASE_CONFLICT')
  // 一行缺失就失去“哪些对话绝不可发”的依据，不能默认从其他聊天复制同一组权限。
  const missing=db.prepare(`SELECT 1 FROM chats c LEFT JOIN chat_isolation i ON i.scope=c.scope AND i.chat=c.id
    WHERE i.mode IS NULL OR i.mode NOT IN ('personal','system') LIMIT 1`).get()
  if(missing)throw Error('DATABASE_CONFLICT')
}

/** 查回当前范围的不可变对话要求。没有结果也必须阻断，标题、页面状态和有无附件均不能替代。 */
export function isolationFor(db:DatabaseSync,{scopeId,chatId}:Address):ChatIsolation {
  const policy=db.prepare('SELECT mode FROM chat_isolation WHERE scope=? AND chat=?').get(scopeId,chatId)
  if(policy?.mode!=='personal'&&policy?.mode!=='system')throw Error('SCOPE_DENIED')
  return policy.mode
}
