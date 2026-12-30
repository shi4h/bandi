import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {access,lstat,open,mkdir,mkdtemp,opendir,realpath,rename,rm,stat,statfs} from 'node:fs/promises'
import {basename,dirname,extname,join,parse} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import {deskBudget,deskCommand,deskLimits,type DeskAction,type DeskCommand,type DeskReply,type DeskFile,type DeskSpace} from '../shared/personalDesk'
import {redactSecrets} from './redaction'

const exec=promisify(execFile)
type Request=Extract<DeskCommand,{kind:'execute'}>
type Source=DeskFile&{stamp:string}
type Selection={id:string;folder:string;stamp:string;action:DeskAction;files:Source[];limited:boolean;blocked?:string}
type Desktop={pick:(action:DeskAction)=>Promise<string|undefined>;confirm:(folder:string,names:string[])=>Promise<boolean>;
  trash:(path:string)=>Promise<void>;reveal:(path:string)=>void}
const imageTypes=new Map([['.jpg','mjpeg'],['.jpeg','mjpeg'],['.png','png'],['.webp','webp']])
const editorPaths=['/Applications/剪映专业版.app','/Applications/JianyingPro.app','/Applications/CapCut.app']
const toolFolders=['/opt/homebrew/bin','/usr/local/bin','/usr/bin']
const noEncoder='制作视频需要可执行的 FFmpeg 和 FFprobe。当前可预览分镜，也可在命令面板选择分类整理文件或清理临时文件。'
type VideoTools={encoder:string;probe:string}

/** 从 paths（string[]，固定安装位置）返回首个可用路径。命令必须可执行，编辑器必须是应用目录。 */
async function installed(paths:string[]) {
  for(const path of paths) {
    try {
      await access(path,constants.X_OK)
      const info=await stat(path)
      if(path.endsWith('.app')?info.isDirectory():info.isFile())return path
    }catch { /* 继续查找受支持的安装位置。 */ }
  }
}

/** 返回本机可用的编码和核验工具组合（Promise<VideoTools | undefined>）。两者可独立安装，缺一则仅提供分镜。 */
async function videoTools():Promise<VideoTools|undefined> {
  const [encoder,probe]=await Promise.all(['ffmpeg','ffprobe'].map(name=>installed(toolFolders.map(folder=>join(folder,name)))))
  if(encoder&&probe)return {encoder,probe}
}

/** 读取 folder（string，目标文件夹）的用户可用字节。video（boolean）为真时检查临时盘，返回 Promise<DeskSpace>。 */
async function spaceFor(folder:string,video:boolean):Promise<DeskSpace> {
  const info=await statfs(folder)
  const output=info.bavail*info.bsize
  if(!video||(await stat(folder)).dev===(await stat(tmpdir())).dev)return {output}
  const temporary=await statfs(tmpdir())
  return {output,scratch:temporary.bavail*temporary.bsize}
}

/** 检查 path（绝对路径 string）当前身份。directory 为真时检查目录，否则只接受普通单链接文件。返回身份快照。 */
async function identity(path:string,directory=false) {
  const info=await lstat(path,{bigint:true})
  if(directory?!info.isDirectory():!info.isFile()||info.nlink!==1n)throw Error('CHANGED')
  return {size:Number(info.size),stamp:[info.dev,info.ino,...(directory?[]:[info.size,info.mtimeNs,info.ctimeNs])].join(':')}
}

/** 为 name（目录下的文件名 string）返回宿主固定分类名，结果可直接用作新目录末段。 */
function category(name:string) {
  const ext=extname(name).toLowerCase()
  if(imageTypes.has(ext)||/^[.](gif|heic|tiff|bmp)$/.test(ext))return '照片'
  if(/^[.](m4a|mp3|wav|mp4|mov|avi|mkv|webm)$/.test(ext))return '音视频'
  if(/^[.](pdf|docx?|xlsx?|pptx?|csv|md|txt|pages)$/.test(ext))return '文档'
  if(/^[.](zip|7z|tar|gz|rar)$/.test(ext))return '压缩包'
  return '其他'
}

/** 在用户选择的 folder（规范路径 string）查找 action 的候选文件。只枚举直属普通文件，返回短期快照。 */
async function inspect(folder:string,action:DeskAction):Promise<Selection> {
  if(folder===parse(folder).root||await realpath(folder)!==folder)throw Error('ROOT')
  const {stamp}=await identity(folder,true)
  const files:Source[]=[]
  let limited=false
  for await(const entry of await opendir(folder)) {
    const name=entry.name
    if(!entry.isFile()||/[\p{Cc}\p{Cf}]/u.test(name)||redactSecrets(name)!==name)continue
    if(action==='cleanup') {
      if(!/^(?:\.DS_Store|Thumbs\.db|.+\.(?:tmp|temp|crdownload|part))$/i.test(name))continue
    }else if(name.startsWith('.')||action==='video'&&!imageTypes.has(extname(name).toLowerCase()))continue
    if(files.length>=deskLimits.files){limited=true;break}
    const path=join(folder,name)
    try {
      const info=await identity(path)
      if(action==='cleanup'&&name!=='.DS_Store'&&name!=='Thumbs.db'&&Date.now()-(await lstat(path)).mtimeMs<7*86400000)continue
      files.push({name,category:category(name),...info})
    }catch { /* 扫描过程中消失、不可读或链接的文件不进入可选清单。 */ }
  }
  files.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
  return {id:randomUUID(),folder,stamp,action,files,limited}
}

/** 核对 plan（Selection，用户原选目录）及祖先路径没有被链接替换。目录消失、不可核实或身份变化时抛出 CHANGED。 */
async function checkFolder(plan:Selection) {
  const current=await realpath(plan.folder).catch(()=>undefined)
  if(current!==plan.folder||(await identity(current,true).catch(()=>undefined))?.stamp!==plan.stamp)throw Error('CHANGED')
}

/** 从 plan（Selection，预览令牌）生成唯一输出目录名并检查可写与未占用，返回 Promise<string>。
 * 预览和发布使用同一位置，已有文件、空目录和失效链接均不得覆盖。 */
async function destination(plan:Selection) {
  await checkFolder(plan)
  await access(plan.folder,constants.W_OK)
  const path=join(plan.folder,(plan.action==='video'?'OnCue 影集 ':'OnCue 整理 ')+plan.id.slice(0,8))
  const exists=await lstat(path).catch(error=>{if(error.code!=='ENOENT')throw error})
  if(exists)throw Error('OCCUPIED')
  return path
}

/** 重新核对 plan（目录快照）和 file（清单项）的身份。发生替换、改写或符号链接时停止，返回已核对路径。 */
async function checked(plan:Selection,file:Source) {
  const path=join(plan.folder,file.name)
  await checkFolder(plan)
  if((await identity(path).catch(()=>undefined))?.stamp!==file.stamp)throw Error('CHANGED')
  return path
}

/** 从 plan（目录快照）复制 file（单个源文件）到 dest（新路径 string），独占创建并验证长度，禁止覆盖原件。 */
async function stage(plan:Selection,file:Source,dest:string) {
  const path=await checked(plan,file)
  const input=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  try {
    const info=await input.stat({bigint:true})
    if([info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')!==file.stamp)throw Error('CHANGED')
    if(await realpath(dirname(dest))!==dirname(dest))throw Error('CHANGED')
    const output=await open(dest,'wx',0o600)
    try {
      await output.writeFile(input.createReadStream({autoClose:false}))
      if((await output.stat()).size!==file.size)throw Error('CHANGED')
      await checked(plan,file)
    }finally {await output.close()}
  }finally {await input.close()}
}

/** 将 plan（Selection）中勾选的 files（Source[]）按 request（Request，画幅和时长）合成到 dest（string）。
 * tools（VideoTools）只用于本地解码与核验。合并前用实际片段大小复查容量，完成后删除本次临时材料。 */
async function movie(plan:Selection,files:Source[],request:Request,dest:string,tools:VideoTools) {
  const work=await mkdtemp(join(await realpath(tmpdir()),'oncue-shots-'))
  const [width,height]=request.layout==='portrait'?[720,1280]:[1280,720]
  const options={cwd:work,timeout:120000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin'}}
  try {
    const frames=request.seconds*24
    const clips=[]
    let bytes=0
    for(const [index,file] of files.entries()) {
      const ext=extname(file.name).toLowerCase()
      const shot='photo'+index+ext
      await stage(plan,file,join(work,shot))
      const zoom=index%2?'1.08-0.08*on/'+frames:'1+0.08*on/'+frames
      const filter=[`scale=${width}:${height}:force_original_aspect_ratio=increase`,`crop=${width}:${height}`,
        `zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${frames}:s=${width}x${height}:fps=24`,
        'fade=in:0:8',`fade=out:${frames-8}:8`,'setsar=1'].join(',')
      const clip='clip'+index+'.mp4'
      await exec(tools.encoder,['-nostdin','-v','error','-protocol_whitelist','file','-f','image2','-pattern_type','none',
        '-c:v',imageTypes.get(ext)!,'-i',shot,'-vf',filter,'-frames:v',String(frames),'-an','-c:v','libx264',
        '-pix_fmt','yuv420p','-preset','veryfast','-map_metadata','-1',clip],options)
      bytes+=(await identity(join(work,clip))).size
      clips.push('file '+clip)
    }
    const list=await open(join(work,'list.txt'),'wx')
    try {await list.writeFile(clips.join('\n')+'\n')}finally {await list.close()}
    await checkFolder(plan)
    if(await realpath(dirname(dest))!==dirname(dest))throw Error('CHANGED')
    if(bytes>(await spaceFor(plan.folder,false)).output)throw Error('SPACE')
    await exec(tools.encoder,['-nostdin','-v','error','-protocol_whitelist','file','-f','concat','-safe','1','-i','list.txt','-c','copy','-movflags','+faststart',dest],options)
    const probe=await exec(tools.probe,['-v','error','-select_streams','v:0','-show_entries','stream=width,height,nb_frames','-of','json',dest],options)
    const video=JSON.parse(probe.stdout).streams[0]
    if(video?.width!==width||video.height!==height||Number(video.nb_frames)!==frames*files.length)throw Error('RENDER')
  }finally {await rm(work,{recursive:true,force:true})}
}

/** 每个可信窗口独享一份短期预览。desktop（系统选框、原生确认及回收站能力）由主进程注入，渲染层只传令牌和序号。 */
export class PersonalDesk {
  private plan?:Selection
  private busy=false
  private output?:{id:string;path:string;video:boolean;stamp:string}
  constructor(private desktop:Desktop){}

  /** 处理 raw（unknown，窗口输入）并返回 Promise<DeskReply>。所有写操作串行，执行后令牌失效，取消和重试不能复用旧文件快照。 */
  async handle(raw:unknown):Promise<DeskReply> {
    const parsed=deskCommand.safeParse(raw)
    if(!parsed.success||this.busy)return {error:'操作无效或上一项仍在执行。'}
    const cmd=parsed.data
    this.busy=true
    try {
      if(cmd.kind==='pick') {
        this.plan=undefined
        const folder=await this.desktop.pick(cmd.action)
        if(!folder)return {cancelled:true}
        const plan=await inspect(folder,cmd.action)
        const video=cmd.action==='video'
        const editor=video?await installed(editorPaths):undefined
        // 缺少工具时只提供分镜，读取照片无需目标目录可写。安装后须重新预览产物路径与预算。
        if(video&&!await videoTools())plan.blocked=noEncoder
        const dest=cmd.action==='cleanup'||plan.blocked?undefined:await destination(plan)
        const output=dest&&redactSecrets(video?join(dest,'影集.mp4'):dest)
        const space=dest?await spaceFor(plan.folder,video):undefined
        this.plan=plan
        return {preview:{id:plan.id,folder:redactSecrets(folder),action:plan.action,limited:plan.limited,output,space,blocked:plan.blocked,
          files:plan.files.map(({name,size,category})=>({name,size,category})),editor:editor&&basename(editor,'.app')}}
      }
      if(cmd.kind==='reveal'||cmd.kind==='edit') {
        const result=this.output
        if(!result||result.id!==cmd.id||await realpath(result.path)!==result.path||
          (await identity(result.path,!result.video)).stamp!==result.stamp)throw Error('CHANGED')
        if(cmd.kind==='reveal')this.desktop.reveal(result.path)
        else {
          const editor=result.video&&await installed(editorPaths)
          if(!editor)return {error:'未找到剪映，可在 Finder 中查看成片。'}
          await exec('/usr/bin/open',['-a',editor,result.path],{timeout:15000})
        }
        return {}
      }
      const plan=this.plan
      if(!plan||cmd.id!==plan.id)return {error:'预览已失效，请重新选择目录。'}
      this.plan=undefined
      if(cmd.kind==='discard')return {cancelled:true}
      if(plan.blocked)return {error:plan.blocked}
      const files=cmd.indices.map(i=>plan.files[i])
      if(new Set(files).size!==files.length||files.some(file=>!file))return {error:'请重新核对所选文件。'}
      for(const file of files)await checked(plan,file)
      if(plan.action==='cleanup')return await this.cleanup(plan,files)
      return await this.create(plan,files,cmd)
    }catch(error){
      const code=error instanceof Error?error.message:''
      if(code==='OCCUPIED')return {error:'预览中的产物路径已被占用，请重新选择目录。'}
      if(code==='SPACE'||(error as NodeJS.ErrnoException)?.code==='ENOSPC')return {error:'可用空间不足，请减少选择或释放空间后重新预览。'}
      if(code==='CHANGED'||code==='ROOT')return {error:'目录或文件已变化，或范围无效。请重新选择并核对。'}
      return {error:'操作未完成，请核对文件格式、目录权限、可用空间和本机应用。'}
    }finally {this.busy=false}
  }

  /** 用户核实 plan（Selection，目录快照）下的 files（Source[]）后逐个移入回收站，返回 Promise<DeskReply>。
   * 原生确认可能长时间停留，开始前再检查全部勾选项，尽量避免材料过期导致部分移动。 */
  private async cleanup(plan:Selection,files:Source[]):Promise<DeskReply> {
    if(!await this.desktop.confirm(plan.folder,files.map(file=>file.name)))return {cancelled:true}
    for(const file of files)await checked(plan,file)
    let count=0
    for(const file of files){
      try {await this.desktop.trash(await checked(plan,file));count++}
      catch {return {error:`已移入回收站 ${count} 项，其余未完成。请核对目录后重新扫描。`}}
    }
    return {result:`已将 ${count} 个文件移入回收站，可从回收站恢复。`}
  }

  /** 依据 plan（Selection，预览）、files（Source[]，勾选项）和 cmd（Request，确认选项）生成副本或视频，返回 Promise<DeskReply>。
   * 执行前从宿主重新取得磁盘和工具能力，发布前再核对整批材料和预览目标，失败只清理本次私有临时目录。 */
  private async create(plan:Selection,files:Source[],cmd:Request):Promise<DeskReply> {
    const video=plan.action==='video'
    const dest=await destination(plan)
    const budget=deskBudget(plan.action,files,cmd.seconds,await spaceFor(plan.folder,video))
    if(budget.error)return {error:budget.error}
    const tools=video?await videoTools():undefined
    if(video&&!tools)return {error:noEncoder}
    const work=await mkdtemp(join(plan.folder,'.oncue-'))
    const marker=await identity(work,true)
    try {
      if(tools)await movie(plan,files,cmd,join(work,'影集.mp4'),tools)
      else {
        for(const kind of new Set(files.map(file=>file.category)))await mkdir(join(work,kind))
        for(const file of files)await stage(plan,file,join(work,file.category,file.name))
      }
      for(const file of files)await checked(plan,file)
      if((await identity(work,true)).stamp!==marker.stamp)throw Error('CHANGED')
      const path=video?join(dest,'影集.mp4'):dest
      const stamp=video?(await identity(join(work,'影集.mp4'))).stamp:marker.stamp
      await destination(plan)
      await rename(work,dest)
      this.output={path,id:plan.id,video,stamp}
      return {output:redactSecrets(path),video,result:video?`已用 ${files.length} 张照片生成 ${files.length*cmd.seconds} 秒的无声影集，画幅与帧数已核验。`:
        `已按类型整理 ${files.length} 个文件，副本大小已核对，原件保留在原位置。`}
    }catch(error){
      if((await identity(work,true).catch(()=>undefined))?.stamp===marker.stamp)await rm(work,{recursive:true,force:true})
      throw error
    }
  }
}
