import {mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// 组织夹具和 Windows 实窗共享同一组私有目录，不继承用户的搜索路径、客户端或配置。
export const isolatedPaths=Object.freeze(['PATH','TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA'])

/** 在系统临时目录独占创建基础样本，返回空资料目录、包目录、商城和隔离环境。调用者不能指定现成路径。 */
export function orgSample() {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-org-'))
  const profile=join(root,'profile'),folder=join(root,'app'),sample=join(root,'商城研发')
  for(const dir of [profile,folder,sample]) mkdirSync(dir)
  // 三个候选中仅前两项用于演练。保留空仓库标记、依赖和虚构密钥名，便于复核未选资料不会进入索引。
  for(const path of ['前端/.git','前端/node_modules','服务/待识别','小程序']) mkdirSync(join(sample,path),{recursive:true})
  const files=['前端/package.json','服务/go.mod','前端/.env','前端/node_modules/Cargo.toml','小程序/project.config.json']
  for(const path of files) writeFileSync(join(sample,path),'虚构样本',{flag:'wx'})
  // 系统目录供 Windows 启动，其他路径一律指向本轮新根。工具和引擎不能借宿主环境自行发现。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR}
  for(const key of isolatedPaths) env[key]=root
  return {root,profile,folder,sample,env}
}
