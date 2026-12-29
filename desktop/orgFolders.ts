import {randomUUID} from 'node:crypto'
import {relative,isAbsolute,sep} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {OrgAction,Resource,Scope} from '../shared/org'
import type {Candidate,DirectoryIndex} from '../shared/projectIndex'
import {directorySelection,sameDirectory,scanDirectory} from './projectIndex'
import {impactWork} from './orgWork'

type Bound={id:string,alias:string,index:DirectoryIndex}
type Selection=Extract<OrgAction,{op:'project'|'bind'}>['selection']
type Choice={candidate:Candidate,overlap:boolean,index?:DirectoryIndex}

/** 组织管理读取本范围有效绑定。构造单个任职的输入时，在读取索引之前先按实际授权过滤。 */
export function bindings(db:DatabaseSync,scope:string,postId?:string):Bound[] {
  return db.prepare(`SELECT id,alias,catalog FROM org_resources r WHERE scope=? AND active=1
    AND (? IS NULL OR EXISTS (SELECT 1 FROM org_grants g WHERE g.scope=r.scope AND g.postId=? AND g.resource=r.id))
    ORDER BY rowid`).all(scope,postId??null,postId??null)
    .map(row=>({id:String(row.id),alias:String(row.alias),index:JSON.parse(String(row.catalog))}))
}

/** 按真实检出位置判断包含关系，避免用目录前缀误判同名或相邻项目。 */
function contains(root:string,target:string) {
  const path=relative(root,target)
  return !isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep)
}

/** 档案只返回预览所需信息。来源失效时保留绑定位置供用户处理，移除所有旧模块。 */
function describe(row:Bound,available:boolean,overlap:boolean):Resource {
  const {id,alias,index}=row
  return {id,name:alias,path:index.candidate.path,overlap,available,
    modules:available?index.modules:[],excluded:available?index.excluded:[],updatedAt:index.updatedAt}
}

/** 目录选择只在本服务的本次范围和修订内有效。预览前不展开候选，取消或切换后不能确认旧编号。 */
export class FolderChoice {
  private choices=new Map<string,Choice>()
  private parent?:Candidate
  private owner=''
  private revision=0

  /** 选择器返回空列表即取消，同时清除上次选择。重叠只对当前项目计算，不透露其他范围。 */
  pick(scope:Scope,paths:string[],existing:Bound[]) {
    this.choices.clear()
    this.parent=undefined
    this.owner=scope.id
    this.revision=scope.revision
    if (paths.length>1) throw Error('INVALID_REQUEST')
    // 仅原生选择的父目录可列出候选，不接受窗口提供的路径。
    if(!paths.length)return []
    const {root,candidates}=directorySelection(paths[0])
    this.parent=root
    return candidates.map(candidate=>{
      const {path,name}=candidate
      const overlap=existing.some(({index})=>contains(index.candidate.path,path)||contains(path,index.candidate.path))
      const id=randomUUID()
      this.choices.set(id,{candidate,overlap})
      return {id,path,name,overlap}
    })
  }

  /** 父目录同名重建后，即使原子目录已移回原路径也不能沿用旧预览。失效即撤销本批编号，须本人重新选择。 */
  private verifyParent(){
    // 从未选择、已取消及被撤销的编号都没有授权，保持原拒绝语义，不对外披露原目录状态。
    if(!this.parent)throw Error('SCOPE_DENIED')
    if(sameDirectory(this.parent))return
    this.choices.clear()
    this.parent=undefined
    throw Error('SOURCE_CHANGED')
  }

  /** 预览只展开明确勾选项，失败不保留部分可提交的索引。 */
  preview(scope:Scope,ids:string[]) {
    for (const choice of this.choices.values()) choice.index=undefined
    // 取消勾选发送空清单，仅清除旧预览。无需目录仍可访问，也不据此产生新令牌。
    if(ids.length)this.verifyParent()
    const rows=ids.map(id=>{
      const choice=this.get(scope,id)
      return {id,alias:choice.candidate.name,index:scanDirectory(choice.candidate),overlap:choice.overlap}
    })
    if(rows.length)this.verifyParent()
    for (const row of rows) this.get(scope,row.id).index=row.index
    return rows.map(row=>describe(row,true,row.overlap))
  }

  /** 选择只可在对应范围和原修订下使用，不能用跨项目的临时编号替换路径。 */
  private get(scope:Scope,id:string) {
    const choice=this.choices.get(id)
    if (!choice||this.owner!==scope.id||this.revision!==scope.revision) throw Error('SCOPE_DENIED')
    return choice
  }

  /** 确认前在事务外重验真实目录，防止确认旧清单、重复勾选或绕过预览。 */
  verify(scope:Scope,selection:Selection,existing:Bound[]):Bound[] {
    if (new Set(selection.map(item=>item.id)).size!==selection.length) throw Error('INVALID_REQUEST')
    if (existing.length+selection.length>24) throw Error('SOURCE_LIMIT')
    // 零目录项目没有原生选择。含目录时须在重扫前后分别验证原父目录，不能把异地原件当成重新授权。
    if(selection.length)this.verifyParent()
    const verified=selection.map(({id,alias})=>{
      const {index,candidate}=this.get(scope,id)
      if (!index || scanDirectory(candidate,index).version!==index.version) throw Error('SOURCE_CHANGED')
      // 允许名称相同的不同检出，完全相同位置不能在同一项目重复绑定。
      if (existing.some(row=>relative(row.index.candidate.path,candidate.path)==='')) throw Error('REVISION_CONFLICT')
      return {id:randomUUID(),alias,index}
    })
    if(verified.length)this.verifyParent()
    return verified
  }
}

/** 新资源不自动授予任何任职。既有档案仅在版本变化时更新，未变模块保留原时间和来源。 */
export function saveBindings(db:DatabaseSync,scope:string,rows:Bound[]) {
  const put=db.prepare(`INSERT INTO org_resources(id,scope,alias,catalog) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET catalog=excluded.catalog WHERE scope=excluded.scope AND active=1`)
  for (const row of rows) put.run(row.id,scope,row.alias,JSON.stringify(row.index))
}

/** 先在写事务外检查指定档案。目录失效、替换、超量均禁止继续使用旧内容。 */
export function inspect(rows:Bound[]) {
  const changed:Bound[]=[], unavailable:string[]=[]
  const resources=rows.map(row=>{
    const path=row.index.candidate.path
    const overlap=rows.some(({id,index})=>id!==row.id&&(contains(path,index.candidate.path)||contains(index.candidate.path,path)))
    try {
      const index=scanDirectory(row.index.candidate,row.index)
      if (index.version!==row.index.version) changed.push({...row,index})
      return describe(row,index.version===row.index.version,overlap)
    } catch {
      // 不按名称重新定位，不返回旧模块。用户可解绑再选择正确检出位置。
      unavailable.push(row.id)
      return describe(row,false,overlap)
    }
  })
  return {resources,changed,unavailable}
}

/** 物理失效须使该目录的等待项停下。解绑时还要撤销授权，但绝不操作源文件。 */
export function disableResource(db:DatabaseSync,scope:string,resourceId:string,unbind:boolean) {
  impactWork(db,scope,{resourceId},true)
  if (!unbind) return
  db.prepare('UPDATE org_resources SET active=0 WHERE scope=? AND id=?').run(scope,resourceId)
  // 原任职的授权版本随之改变，先前的输入快照不得重用。
  db.prepare(`UPDATE org_posts SET permission=permission+1 WHERE scope=? AND active=1 AND id IN
    (SELECT postId FROM org_grants WHERE scope=? AND resource=?)`).run(scope,scope,resourceId)
  db.prepare('DELETE FROM org_grants WHERE scope=? AND resource=?').run(scope,resourceId)
}
