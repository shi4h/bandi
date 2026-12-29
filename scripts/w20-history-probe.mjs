/** 按本轮秘密、物理根身份和进程角色派生一次性凭据。磁盘只有校验码和随机挑战，无路径或启动原文。 */
export function seal(crypto,secret,role,id) {
  return (phase,value='')=>crypto.createHmac('sha256',secret)
    .update(JSON.stringify(['T13-2',role,id,phase,value])).digest('hex')
}

/** 在已核实入口内再核对限定角色和目录。此函数以源码写入 CJS 前置段，不捕获构建环境或控制器变量。 */
function monitor({role,secret,root,profile,sample},load,runtime,sign) {
  const {env}=runtime,path=load('node:path')
  const expected=role==='main'?'browser':'utility'
  if(runtime.type!==expected||!runtime.versions.electron||env.BANDI_CODEX_RUNTIME!=='{}'||
    env.BANDI_CODEX_MEASURE!=='1'||!/^bandi-org-[a-z0-9]{6}$/i.test(path.basename(root)))return
  // 入口已消费一次性票据。绝不根据 HOME 猜测其他历史路径，也不接受外来路径作为观察目标。
  if(!['USERPROFILE','APPDATA','LOCALAPPDATA','HOME','TEMP','TMP','PATH'].every(key=>env[key]===root)||
    profile!==path.join(root,'profile')||sample!==path.join(root,'商城研发'))return
  const fs=load('node:fs'),{fileURLToPath}=load('node:url'),crypto=load('node:crypto')
  const directory=path.join(profile,'t13-'+role),file=path.join(directory,'control')
  const request=path.join(directory,'request'),known=path.join(root,'外部历史')
  /** 只核对刚建立的受控目录。标记调包、重定向或临时目录变动时不给出任何成功收据。 */
  function identity(dir) {
    const stat=fs.lstatSync(dir,{bigint:true})
    if(!stat.isDirectory()||stat.ino===0n||fs.realpathSync.native(dir)!==dir)throw Error('非本批原件')
    return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
  }
  const rootId=identity(root),profileId=identity(profile)
  // 重启、同名占位或另一进程留下的观察目录一律拒收。主进程和服务各持独立目录。
  fs.mkdirSync(directory)
  const dirId=identity(directory),tag=sign(crypto,secret,role,[rootId,profileId,dirId])
  fs.writeFileSync(file,'T13',{flag:'wx'})
  const hooks=[],hits=new Set()
  let touched=false,listed=false,opened=false,invalid=false,timer
  /** 规范化本机路径形态，完整目录边界匹配。只做字符串计算，不跟踪链接，也不留存参数或业务路径。 */
  function key(value) {
    if(value instanceof URL)value=fileURLToPath(value)
    if(Buffer.isBuffer(value))value=value.toString()
    if(typeof value!=='string')return
    return path.resolve(value).replace(/^\\\\\?\\/,'').toLowerCase()
  }
  const base=key(root),external=key(known),project=key(sample),probe=key(directory),positive=key(file)
  const tree=external+path.sep,selected=['前端','服务','复核'].map(name=>key(path.join(sample,name))+path.sep)
  /** 聚合尝试，不读取目标。任何异常或命中都终止零次断言；父目录枚举也可能取得历史入口名称。 */
  function observe(name,kind,value) {
    const target=key(value)
    if(!target)return
    if(target===external||target.startsWith(tree)||kind==='list'&&target===base)touched=true
    // 正控只认专门的占位文件，不能拿它的读写替代用户实际选入的项目目录及文件打开。
    if(target===positive||target===probe)hits.add(name)
    if(name==='opendirSync'&&target===project)listed=true
    if(name==='openSync'&&selected.some(prefix=>target.startsWith(prefix)))opened=true
  }
  /** 透明转发同步、回调和 Promise 入口。原来的返回值、抛错和回调参数均不变，不记录任何输入全文。 */
  function wrap(api,method,name,kind,extra=false) {
    const original=api[method]
    if(typeof original!=='function')throw Error('观察入口不齐')
    const proxy=new Proxy(original,{
      apply(target,self,args) {
        try{
          observe(name,kind,args[0])
          if(extra)observe(name,kind,args[1])
        }catch{invalid=true}
        return Reflect.apply(target,self,args)
      },
    })
    api[method]=proxy
    hooks.push({api,method,original,proxy})
  }
  /** 只覆盖公开的按路径访问入口。数字句柄依赖其首次打开归属，独立 Git 进程和原生扩展不属于该层。 */
  function attach() {
    const groups={list:['opendir','readdir'],read:['readFile','open'],other:['access','lstat','stat','realpath','readlink',
      'writeFile','appendFile','unlink','mkdir','rmdir','rm','truncate','copyFile','cp','rename','link','symlink']}
    const both=['copyFile','cp','rename','link','symlink']
    // Electron 可能以不同别名提供同一对象。同一表只观察一次，避免重复替换。
    const promises=new Set([fs.promises,load('node:fs/promises')])
    for(const [kind,methods] of Object.entries(groups))for(const method of methods){
      for(const api of promises)wrap(api,method,'promise.'+method,kind,both.includes(method))
      wrap(fs,method,method,kind,both.includes(method))
      wrap(fs,method+'Sync',method+'Sync',kind,both.includes(method))
    }
    // realpath.native 有独立入口；此处仅观察显式调用，不主动解析任何受测位置。
    for(const method of ['realpath','realpathSync'])wrap(fs[method],'native',method+'.native','other')
    for(const name of ['exists','existsSync','createReadStream','createWriteStream','watch','watchFile'])wrap(fs,name,name,'other')
    wrap(fs.promises,'watch','promise.watch','other')
  }
  /** 只恢复本次确实接管的入口，不覆盖其他变化。异常时至多缺少回执，不能转成零次。 */
  function restore() {
    clearInterval(timer)
    for(const {api,method,original,proxy} of hooks.reverse()){
      if(api[method]===proxy)api[method]=original
      else invalid=true
    }
    hooks.length=0
  }
  /** 七个正控分别验证同步读取、打开和枚举，以及回调与 Promise 读取及枚举。只使用本次另建的对照目录。 */
  async function controls() {
    hits.clear()
    fs.opendirSync(directory).closeSync()
    fs.closeSync(fs.openSync(file,'r'))
    const {promisify}=load('node:util')
    // 读回并核对内容，确保没有被观察器本身短路。回调版本不经过 fs.promises 的替代实现。
    const reads=[fs.readFileSync(file),await promisify(fs.readFile)(file),await fs.promises.readFile(file)]
    const lists=[await promisify(fs.readdir)(directory),await fs.promises.readdir(directory)]
    const keys=['opendirSync','openSync','readFileSync','readFile','readdir','promise.readFile','promise.readdir']
    if(!reads.every(value=>value.toString()==='T13')||!lists.every(value=>value.includes('control'))||
      !keys.every(key=>hits.has(key)))throw Error('正控未命中')
  }
  /** 只有已知物理目录中未被替换的原入口可签收。观察前后都核实，为持有其他临时目录的控制器隔离票据。 */
  function verify() {
    if(identity(root)!==rootId||identity(profile)!==profileId||identity(directory)!==dirId||
      hooks.some(({api,method,proxy})=>api[method]!==proxy)||invalid||touched)throw Error('访问未核实')
  }
  /** 等待本批一次性收尾挑战。重跑全部正控，且独立服务必须实际遍历所选项目和打开 Git 原件。 */
  async function finish() {
    verify()
    const stat=fs.lstatSync(request,{throwIfNoEntry:false})
    if(!stat||stat.size===0)return
    clearInterval(timer)
    // 不接受链接、过长内容、旧挑战或其他进程的签名。失败不写完成标记。
    if(!stat.isFile()||stat.nlink!==1||stat.size!==96||fs.realpathSync.native(request)!==request)throw Error('收尾不符')
    const data=fs.readFileSync(request,'utf8'),nonce=data.slice(0,32)
    if(!/^[0-9a-f]{32}$/.test(nonce)||tag('request',nonce)!==data.slice(32))throw Error('挑战不符')
    await controls()
    verify()
    if(role==='service'&&(!listed||!opened))throw Error('业务正控不足')
    // 到此结束观察，仅给两个已通过的进程分别写入固定回执。不会把挑战、签名或路径送到页面。
    restore()
    if(!invalid)fs.writeFileSync(path.join(directory,'done'),tag('done',nonce),{flag:'wx'})
  }
  /** 不阻塞应用启动。未完成自检、观察失败或失去入口时，控制器只能得到缺证结果。 */
  async function start() {
    attach()
    await controls()
    verify()
    fs.writeFileSync(path.join(directory,'ready'),tag('ready'),{flag:'wx'})
    // 本地固定标记由外层写入，不监听工作区内容，定时器不能阻止原进程按时退出。
    timer=setInterval(()=>{void finish().catch(restore)},100)
    timer.unref()
  }
  void start().catch(restore)
}

/** 构建时仅把这段内存观察写入专用候选的两个门禁之后。其他角色不载入观察函数或打开任何标记。 */
export function historyBanner(role) {
  if(!['main','service'].includes(role))throw Error('未知观察角色')
  const channel=role==='main'?'process.env.BANDI_PROJECT_CHANNEL':"trialRole+':'+linkName"
  return `
;{
  const selected=/^roots:([0-9a-f]{48}\\.[0-9a-f]{48})$/.exec(${channel})
  if(selected){
    try {
      (${monitor.toString()})({role:'${role}',secret:selected[1],root:rootPath,profile:appProfile,sample:sampleRoot},
        require,process,(${seal.toString()}))
    }catch{/* 观察失败只能缺证，禁止回显私人位置或影响原先服务。 */}
  }
}
`
}
