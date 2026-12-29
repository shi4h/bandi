import {randomUUID} from 'node:crypto'
import {relative,isAbsolute,resolve,sep} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {OrgAction,Resource,Scope} from '../shared/org'
import type {Candidate,DirectoryIndex} from '../shared/projectIndex'
import {directory,directorySelection,resolveLocal,sameDirectory,scanDirectory} from './projectIndex'
import {impactWork} from './orgWork'

type Bound={id:string,alias:string,index:DirectoryIndex}
type Selection=Extract<OrgAction,{op:'project'|'bind'}>['selection']
type Choice={candidate:Candidate,overlap:boolean,index?:DirectoryIndex}

/** 原生多选只登记用户实际选中的目录，不为列出候选而枚举父目录。重名不同位置允许，同一物理位置只准选一次。 */
function directChoices(paths:string[]) {
  if(paths.length>24)throw Error('SOURCE_LIMIT')
  const candidates:Candidate[]=[]
  for(const path of paths) {
    // 操作系统选择框只应产生规范的真实位置。禁止设备名、重定向或相对段经路径规整后伪装成合法目标。
    if(!path||path.length>4096||resolve(path)!==path)throw Error('SOURCE_CHANGED')
    if(candidates.some(row=>relative(row.path,path)===''))throw Error('INVALID_REQUEST')
    // 文件系统拒绝访问或目标已移走均视为本次选择过期，不将系统路径和错误细节暴露给页面。
    try{candidates.push(directory(resolveLocal(path)))}
    catch{throw Error('SOURCE_CHANGED')}
  }
  return candidates
}

/** 组织管理读取本范围有效绑定。构造单个任职的输入时，在读取索引之前先按实际授权过滤。 */
export function bindings(db:DatabaseSync,scope:string,postId?:string):Bound[] {
  // 撤任保留原授权记录供历史核对，过去单查 grants 会把这份记录当成有效许可。按当前项目、任职和身份重新核权。
  return db.prepare(`SELECT id,alias,catalog FROM org_resources r WHERE scope=? AND active=1
    AND (? IS NULL OR EXISTS (SELECT 1 FROM org_grants g
      JOIN org_posts p ON p.scope=g.scope AND p.id=g.postId AND p.active=1
      JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=p.scope)
      WHERE g.scope=r.scope AND g.postId=? AND g.resource=r.id))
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

  /** 选择器返回空列表即取消。direct 逐个登记，普通模式仅展开父目录一层。重叠只对本项目和本批候选计算。 */
  pick(scope:Scope,paths:string[],existing:Bound[],direct=false) {
    this.choices.clear()
    this.parent=undefined
    this.owner=scope.id
    this.revision=scope.revision
    if(!paths.length)return []
    if (!direct&&paths.length>1) throw Error('INVALID_REQUEST')
    // 用户选择根目录时不读取同级；子目录模式需额外保留父目录身份，直至本轮提交或取消。
    const group=direct?undefined:directorySelection(paths[0])
    const candidates=group?.candidates??directChoices(paths)
    this.parent=group?.root
    return candidates.map(candidate=>{
      const {path,name}=candidate
      const overlap=existing.some(({index})=>contains(index.candidate.path,path)||contains(path,index.candidate.path))||
        direct&&candidates.some(item=>item!==candidate&&(contains(item.path,path)||contains(path,item.path)))
      const id=randomUUID()
      this.choices.set(id,{candidate,overlap})
      return {id,path,name,overlap}
    })
  }

  /** 选框根被同名重建后，不能沿用旧预览。多选时取消勾选的项不再访问，也不妨碍其余合法目录。 */
  private verifyRoots(scope:Scope,ids:string[]){
    // 先逐个核对范围及修订，再接触磁盘，避免通过跨项目临时编号探测其他目录状态。
    const selected=ids.map(id=>this.get(scope,id).candidate)
    // 父目录模式只需核验父级，直接选择则只查当前所选原件，不因其他目录移除阻碍整批确认。
    const roots=this.parent?[this.parent]:selected
    try {
      if(roots.every(root=>resolveLocal(root.path)===root.path&&sameDirectory(root)))return
    } catch { /* 身份不明时整批作废，不能沿用其他项的成功结果。 */ }
    this.choices.clear()
    this.parent=undefined
    throw Error('SOURCE_CHANGED')
  }

  /** 预览只展开明确勾选项，失败不保留部分可提交的索引。 */
  preview(scope:Scope,ids:string[]) {
    for (const choice of this.choices.values()) choice.index=undefined
    // 取消勾选发送空清单，仅清除旧预览。无需目录仍可访问，也不据此产生新令牌。
    if(ids.length)this.verifyRoots(scope,ids)
    const rows=ids.map(id=>{
      const choice=this.get(scope,id)
      return {id,alias:choice.candidate.name,index:scanDirectory(choice.candidate),overlap:choice.overlap}
    })
    if(rows.length)this.verifyRoots(scope,ids)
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
    const ids=selection.map(item=>item.id)
    if(selection.length)this.verifyRoots(scope,ids)
    const verified=selection.map(({id,alias})=>{
      const {index,candidate}=this.get(scope,id)
      if (!index || scanDirectory(candidate,index).version!==index.version) throw Error('SOURCE_CHANGED')
      // 允许名称相同的不同检出，完全相同位置不能在同一项目重复绑定。
      if (existing.some(row=>relative(row.index.candidate.path,candidate.path)==='')) throw Error('REVISION_CONFLICT')
      return {id:randomUUID(),alias,index}
    })
    if(verified.length)this.verifyRoots(scope,ids)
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
      if (index.version===row.index.version)return describe(row,true,overlap)
      // 原件仍在但内容有变。个人可核对实时文件，Bot 必须等用户单独刷新后再核实新分工。
      changed.push({...row,index})
      return {...describe(row,false,overlap),needsRefresh:true as const}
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
