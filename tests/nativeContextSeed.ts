import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {Records} from '../desktop/records'
import {seedHistory} from './w20ContextSeed'

/** 仅供离线测试进程在主窗已退出的本次全新库填充合成历史。没有程序入口，不发请求、不写模拟成功的调用凭据。 */
export function seedWorkspaceHistory({root,count,identity}:{root:string;count:number;identity:string[]}) {
  const profile=join(root,'profile'),marker=join(profile,'fiction.scope'),file=join(profile,'bandi-workspace.sqlite')
  if(process.platform!=='win32'||dirname(root)!==realpathSync.native(tmpdir())||
    !/^native-check-[A-Za-z0-9]{6}$/.test(basename(root))||![10,100,1000].includes(count))throw Error('SAMPLE_ROOT')
  // 子进程再核对同一物理目录及库身份，不能因跨进程传递路径就丢掉所有权约束。
  for(const [index,path] of [root,profile,marker,file].entries()) {
    const info=lstatSync(path,{bigint:true})
    if(realpathSync.native(path)!==path||(index<2?!info.isDirectory():!info.isFile()||info.nlink!==1n)||
      [info.dev,info.ino,info.birthtimeNs].join(':')!==identity[index])throw Error('SAMPLE_CHANGED')
  }
  if(readFileSync(marker,'utf8')!=='bandi-workspace-isolated-1')throw Error('SAMPLE_ROOT')
  const records=new Records(profile,{nativeWork:true,chatIsolation:true,initialize(){throw Error('NO_NEW_STORE')}})
  try {
    // 必须由普通工作台事先创建，当前服务没有任何真实回合、任务、占用或已选记忆。
    for(const table of ['native_personal_usage','native_run_log','queue_calls','personal_memory','local_tasks','receipts'])
      if(records.db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get())throw Error('SAMPLE_USED')
    seedHistory({records,count})
  } finally {records.db.close()}
}
