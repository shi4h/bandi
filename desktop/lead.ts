import type {DatabaseSync} from 'node:sqlite'
import type {LeadReview,LeadTerm} from '../shared/lead'

type Candidate=Pick<LeadReview,'postId'|'leadRevision'>
type Draft=Candidate&{termId:string;body:string;override:NonNullable<LeadTerm['override']>}

// 任期对话与成员直接联系各有草稿。只在全新隔离库建表，不推断以往项目的任职或授权。
export const leadSchema=`
  CREATE TABLE org_lead_terms(
    scope TEXT NOT NULL REFERENCES org_scopes, leadRevision INTEGER NOT NULL CHECK(leadRevision>0),
    postId TEXT, name TEXT NOT NULL, termId TEXT NOT NULL UNIQUE,
    startedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), endedAt TEXT,
    draft TEXT NOT NULL DEFAULT '', override TEXT NOT NULL DEFAULT '' CHECK(override IN ('','Codex','Antigravity')),
    PRIMARY KEY(scope,leadRevision), FOREIGN KEY(scope,postId) REFERENCES org_posts(scope,id));
  -- 一个项目只有一个进行中的任期或空缺。个人总管独立于项目联系人，不产生此类对话。
  CREATE UNIQUE INDEX current_lead_term ON org_lead_terms(scope) WHERE endedAt IS NULL;
  CREATE TRIGGER record_lead AFTER UPDATE OF leadId,leadRevision ON org_scopes
  WHEN NEW.kind='project' BEGIN
    -- 由首次建项目、换任、撤销现任和补任共同维护。版本与原任期必须吻合，避免重复归档。
    SELECT RAISE(ABORT,'REVISION_CONFLICT')
      WHERE NEW.leadRevision<>OLD.leadRevision+1 OR NEW.leadId IS OLD.leadId OR
        (OLD.leadRevision>0 AND NOT EXISTS(SELECT 1 FROM org_lead_terms WHERE scope=OLD.id
          AND leadRevision=OLD.leadRevision AND postId IS OLD.leadId AND endedAt IS NULL));
    -- 不存在团队继承。任职必须在本项目有效，只有撤销现任后才可产生空缺。
    SELECT RAISE(ABORT,'SCOPE_DENIED') WHERE NEW.leadId IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM org_posts p JOIN org_bots b ON b.id=p.botId WHERE p.scope=NEW.id
      AND p.id=NEW.leadId AND p.active=1 AND (b.home IS NULL OR b.home=p.scope));
    SELECT RAISE(ABORT,'SCOPE_DENIED') WHERE NEW.leadId IS NULL AND EXISTS(
      SELECT 1 FROM org_posts WHERE scope=OLD.id AND id=OLD.leadId AND active=1);
    -- 结束和新建任期随原操作一同提交。只冻结历史署名和对话，不转交私聊、记忆、许可或步骤。
    UPDATE org_lead_terms SET endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE scope=OLD.id AND endedAt IS NULL;
    INSERT INTO org_lead_terms(scope,leadRevision,postId,name,termId)
      SELECT NEW.id,NEW.leadRevision,NEW.leadId,coalesce(b.name,'待指定'),
        -- 生成独立 UUID，不能用同一 Bot 或普通任职编号直接找回之前的负责人草稿。
        lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)
          ||'-'||substr('89ab',abs(random()%4)+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
      FROM org_scopes s LEFT JOIN org_posts p ON p.scope=s.id AND p.id=NEW.leadId
        LEFT JOIN org_bots b ON b.id=p.botId WHERE s.id=NEW.id;
  END;
`

type Row=Omit<LeadTerm,'readable'|'draft'|'override'>&{
  readable:number;draft:string|null;override:NonNullable<LeadTerm['override']>|null
}

/** 仅投影本项目的历史署名。默认返回现任草稿，查旧稿时必须指定任期且原任职仍有效。 */
function terms(db:DatabaseSync,scopeId:string,termId:string|null):LeadTerm[]{
  const rows=db.prepare(`
    WITH visible AS (
      SELECT t.*,b.id IS NOT NULL AS readable,
        (:term IS NOT NULL OR (t.endedAt IS NULL AND t.leadRevision=s.leadRevision AND t.postId=s.leadId)) AS chosen
      FROM org_lead_terms t JOIN org_scopes s ON s.id=t.scope AND s.kind='project'
      -- 重新加入的同一身份不能找回已失权任期的对话。
      LEFT JOIN org_posts p ON p.scope=t.scope AND p.id=t.postId AND p.active=1
      LEFT JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=p.scope)
      WHERE t.scope=:scope AND (:term IS NULL OR t.termId=:term))
    SELECT scope AS scopeId,termId,postId,name,leadRevision,startedAt,endedAt,readable,
      CASE WHEN chosen AND readable THEN draft END AS draft,
      CASE WHEN chosen AND readable THEN override END AS override
    FROM visible ORDER BY leadRevision DESC`).all({scope:scopeId,term:termId}) as Row[]
  // 历史列表不带正文或单次覆盖。明确选中且有权的原对话才允许显示空草稿或原文。
  return rows.map(({readable,draft,override,...row})=>({...row,readable:!!readable,
    ...(draft!==null&&override!==null?{draft,override}:{})}))
}

/** 按任期版本倒序返回项目概况，空缺只保留提示，不能误选最近一位前任。 */
export function leadTerms(db:DatabaseSync,scopeId:string){
  return terms(db,scopeId,null)
}

/** 按项目和原任期逐次核权，空缺、撤任或跨项目时不退回同名对话。 */
export function readTerm(db:DatabaseSync,scopeId:string,termId:string):LeadTerm{
  if(!termId)throw Error('SCOPE_DENIED')
  const [term]=terms(db,scopeId,termId)
  if(!term?.readable||term.draft===undefined)throw Error('SCOPE_DENIED')
  return term
}

/** 外层已锁定本次范围修订，写入仅限仍在任的原对话，拒绝把前任旧稿带到下一任。 */
export function saveLeadDraft(db:DatabaseSync,scopeId:string,draft:Draft){
  if(!db.isTransaction||draft.body.length>8000)throw Error('INVALID_REQUEST')
  const {termId,leadRevision,postId,body,override}=draft
  const term=readTerm(db,scopeId,termId)
  if(term.postId!==postId)throw Error('SCOPE_DENIED')
  // 同一任职重任时也不能写回第一任，权限复核和当前任期缺一不可。
  const saved=db.prepare(`UPDATE org_lead_terms SET draft=?,override=? WHERE scope=? AND termId=?
    AND postId=? AND leadRevision=? AND endedAt IS NULL`).run(body,override,scopeId,termId,postId,leadRevision)
  if(!saved.changes)throw Error('REVISION_CONFLICT')
}

/** 用同一次查询核对现任、候选资格及其权限版本。引擎在线状态不影响项目任职。 */
export function reviewLead(db:DatabaseSync,scopeId:string,candidate:Candidate):LeadReview{
  const row=db.prepare(`SELECT s.id AS scopeId,s.leadRevision,s.leadId AS previousPostId,
    CASE WHEN s.leadId IS NOT NULL THEN t.name END AS previous,
    p.id AS postId,b.name AS candidate,p.permission
    FROM org_scopes s JOIN org_lead_terms t ON t.scope=s.id AND t.leadRevision=s.leadRevision
    JOIN org_posts p ON p.scope=s.id AND p.active=1 AND p.id=?
    JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=s.id)
    WHERE s.kind='project' AND s.id=? AND t.endedAt IS NULL AND t.postId IS s.leadId`)
    .get(candidate.postId,scopeId) as LeadReview|undefined
  // 旧窗口即便选择了刚被任命的同一人，也必须先刷新，不能当作又一次换任。
  if(!row)throw Error('SCOPE_DENIED')
  if(row.leadRevision!==candidate.leadRevision)throw Error('REVISION_CONFLICT')
  if(row.previousPostId===candidate.postId)throw Error('INVALID_REQUEST')
  return {...row}
}

/** 在外层决定事务内复核候选，仅变更项目入口。任期归档与版本更新通过同一语句原子生效。 */
export function changeLead(db:DatabaseSync,scopeId:string,candidate:Candidate){
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  const {postId,leadRevision}=reviewLead(db,scopeId,candidate)
  // 不写成员、任务和授权表，后续撤权另行预览并确认。
  const changed=db.prepare(`UPDATE org_scopes SET leadId=?,leadRevision=leadRevision+1
    WHERE id=? AND kind='project' AND leadRevision=?`).run(postId,scopeId,leadRevision)
  if(!changed.changes)throw Error('REVISION_CONFLICT')
}
