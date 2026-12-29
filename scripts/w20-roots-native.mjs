import {lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,sep} from 'node:path'

/** 只核对本批已许可的目录身份，拒绝联接、符号链接和祖先重定向。不打开目录内容，不记录路径。 */
function physical(path){
  const stat=lstatSync(path,{bigint:true})
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.ino<=0n||realpathSync.native(path)!==path)
    throw Error('无法核实本轮目录')
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

/** 在系统选择结果上先做纯文本边界判断。禁止先规范化再接受越界折返、网络设备路径或 NTFS 特殊名称。 */
function inside(sample,path){
  if(path===sample)return []
  if(typeof path!=='string'||!path.startsWith(sample+sep))return
  const components=path.slice(sample.length+1).split(sep)
  for(const part of components){
    // 点号开头的元数据与生成目录不能变成手选父目录，防止绕过通常的索引排除逻辑。
    if(!part||part.startsWith('.')||/[. ]$|[<>:"/\\|?*\u0000-\u001f]/u.test(part))return
    if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))return
    if(/^(?:node_modules|bower_components|vendor|venv|__pycache__|site-packages|target|dist|build|out|coverage|bin|obj)$/i.test(part))return
    if(/(^|[._ -])(private|secrets?|credentials?|tokens?|keys?|passwords?|id_rsa|id_ed25519|certs?|env|pem|pfx|p12|jks|keystore)($|[._ -])|密钥|凭据/i.test(part))return
  }
  return components
}

/** 消费本轮许可后固定三个原根。返回只读核验函数供原生选框打开前和返回后分别调用，任何异常均按取消处理。 */
export function nativeParents({root,profile,sample}){
  const allowed=[root,profile,sample]
  let initial
  try{
    // 已消费的子进程票据把临时目录收至本轮根，仅按父进程的直属子级判断会误拒真实选框。与 consume 同样只认这两层。
    const temporary=realpathSync.native(tmpdir())
    if(!/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))||(root!==temporary&&dirname(root)!==temporary)||
      profile!==join(root,'profile')||sample!==join(root,'商城研发'))throw Error('目录用途不符')
    initial=allowed.map(physical)
  }catch{throw Error('无法绑定本轮选择范围')}
  /** 从已核验的父根逐层检查，遇链接立即停止。允许新建普通子目录，不把同名重建的父根视为原许可。 */
  return path=>{
    try{
      const parts=inside(sample,path)
      if(!parts||allowed.some((dir,i)=>physical(dir)!==initial[i]))return false
      let current=sample
      for(const part of parts){
        current=join(current,part)
        physical(current)
      }
      // 服务仍须在发放候选、预览和确认时分别绑定并复核原件。检查结果本身不产生读取或关联授权。
      return current===path&&allowed.every((dir,i)=>physical(dir)===initial[i])
    }catch{return false}
  }
}
