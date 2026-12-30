import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {access,lstat,open,mkdir,mkdtemp,opendir,realpath,rename,rm} from 'node:fs/promises'
import {basename,extname,join,parse} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import {deskCommand,type DeskAction,type DeskCommand,type DeskReply,type DeskFile} from '../shared/personalDesk'
import {redactSecrets} from './redaction'

const exec=promisify(execFile)
type Request=Extract<DeskCommand,{kind:'execute'}>
type Source=DeskFile&{stamp:string}
type Selection={id:string;folder:string;stamp:string;action:DeskAction;files:Source[];limited:boolean}
type Desktop={pick:(action:DeskAction)=>Promise<string|undefined>;confirm:(folder:string,names:string[])=>Promise<boolean>;
  trash:(path:string)=>Promise<void>;reveal:(path:string)=>void}
const imageTypes=new Map([['.jpg','mjpeg'],['.jpeg','mjpeg'],['.png','png'],['.webp','webp']])
const editorPaths=['/Applications/剪映专业版.app','/Applications/JianyingPro.app','/Applications/CapCut.app']
const maxFrames=36

/** 从 paths（固定安装路径的字符串数组）返回首个可用路径。工具位置与执行参数都由宿主选择。 */
async function installed(paths:string[]) {
  for(const path of paths) {
    try {await access(path,constants.X_OK);return path}catch { /* 继续查找受支持的安装位置。 */ }
  }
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
    if(files.length>=500){limited=true;break}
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

/** 重新核对 plan（目录快照）和 file（清单项）的身份。发生替换、改写或符号链接时停止，返回已核对路径。 */
async function checked(plan:Selection,file:Source) {
  const path=join(plan.folder,file.name)
  if(await realpath(plan.folder)!==plan.folder||(await identity(plan.folder,true)).stamp!==plan.stamp||
    (await identity(path)).stamp!==file.stamp)throw Error('CHANGED')
  return path
}

/** 从 plan（目录快照）复制 file（单个源文件）到 dest（新路径 string），独占创建并验证长度，禁止覆盖原件。 */
async function stage(plan:Selection,file:Source,dest:string) {
  const path=await checked(plan,file)
  const input=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  try {
    const info=await input.stat({bigint:true})
    if([info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')!==file.stamp)throw Error('CHANGED')
    const output=await open(dest,'wx',0o600)
    try {
      await output.writeFile(input.createReadStream({autoClose:false}))
      if((await output.stat()).size!==file.size)throw Error('CHANGED')
      await checked(plan,file)
    }finally {await output.close()}
  }finally {await input.close()}
}

/** 将 files（用户勾选的照片数组）按 request（确认的方向和时长）合成到新文件 dest。只允许本地图片解码，核验视频尺寸及时长。 */
async function movie(plan:Selection,files:Source[],request:Request,dest:string) {
  const folder=await installed(['/opt/homebrew/bin/ffmpeg','/usr/local/bin/ffmpeg','/usr/bin/ffmpeg'])
  if(!folder)throw Error('NO_ENCODER')
  const work=await mkdtemp(join(tmpdir(),'oncue-shots-'))
  const [width,height]=request.layout==='portrait'?[720,1280]:[1280,720]
  const options={cwd:work,timeout:120000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin'}}
  try {
    const frames=request.seconds*24
    const clips=[]
    for(const [index,file] of files.entries()) {
      const ext=extname(file.name).toLowerCase()
      const shot='photo'+index+ext
      await stage(plan,file,join(work,shot))
      const zoom=index%2?'1.08-0.08*on/'+frames:'1+0.08*on/'+frames
      const filter=[`scale=${width}:${height}:force_original_aspect_ratio=increase`,`crop=${width}:${height}`,
        `zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${frames}:s=${width}x${height}:fps=24`,
        'fade=in:0:8',`fade=out:${frames-8}:8`,'setsar=1'].join(',')
      const clip='clip'+index+'.mp4'
      await exec(folder,['-nostdin','-v','error','-protocol_whitelist','file','-f','image2','-pattern_type','none',
        '-c:v',imageTypes.get(ext)!,'-i',shot,'-vf',filter,'-frames:v',String(frames),'-an','-c:v','libx264',
        '-pix_fmt','yuv420p','-preset','veryfast','-map_metadata','-1',clip],options)
      clips.push('file '+clip)
    }
    const list=await open(join(work,'list.txt'),'wx')
    try {await list.writeFile(clips.join('\n')+'\n')}finally {await list.close()}
    await exec(folder,['-nostdin','-v','error','-protocol_whitelist','file','-f','concat','-safe','1','-i','list.txt','-c','copy','-movflags','+faststart',dest],options)
    const probe=await exec(folder.replace(/ffmpeg$/,'ffprobe'),['-v','error','-select_streams','v:0','-show_entries','stream=width,height,nb_frames','-of','json',dest],options)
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

  /** 处理 raw（未知窗口输入）并返回可见结果。所有写操作串行，执行后令牌失效，取消和重试不会复用旧文件快照。 */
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
        this.plan=plan
        const editor=cmd.action==='video'?await installed(editorPaths):undefined
        return {preview:{id:plan.id,folder:redactSecrets(folder),action:plan.action,limited:plan.limited,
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
      const files=cmd.indices.map(i=>plan.files[i])
      if(new Set(files).size!==files.length||files.some(file=>!file))return {error:'请重新核对所选文件。'}
      if(plan.action==='video'&&files.length>maxFrames)return {error:'一次最多选择 36 张照片。'}
      for(const file of files)await checked(plan,file)
      if(plan.action==='cleanup')return await this.cleanup(plan,files)
      return await this.create(plan,files,cmd)
    }catch(error){
      const code=error instanceof Error?error.message:''
      if(code==='NO_ENCODER')return {error:'制作视频需要本机的 FFmpeg 与 FFprobe。请检查安装。'}
      if(code==='CHANGED'||code==='ROOT')return {error:'目录或文件已变化，或范围无效。请重新选择并核对。'}
      return {error:'操作未完成，请核对文件格式、目录权限、可用空间和本机应用。'}
    }finally {this.busy=false}
  }

  /** 用户核实 plan（目录快照）下的 files（具体文件）后逐个移入回收站。中断返回本次实际完成数。 */
  private async cleanup(plan:Selection,files:Source[]):Promise<DeskReply> {
    if(!await this.desktop.confirm(plan.folder,files.map(file=>file.name)))return {cancelled:true}
    let count=0
    for(const file of files){
      try {await this.desktop.trash(await checked(plan,file));count++}
      catch {return {error:`已移入回收站 ${count} 项，其余未完成。请核对目录后重新扫描。`}}
    }
    return {result:`已将 ${count} 个文件移入回收站，可从回收站恢复。`}
  }

  /** 依据 plan（快照）、files（选择）和 cmd（确认选项）生成独立副本或视频。成功核验后发布，失败只清理本次私有临时目录。 */
  private async create(plan:Selection,files:Source[],cmd:Request):Promise<DeskReply> {
    const video=plan.action==='video'
    const work=await mkdtemp(join(plan.folder,'.oncue-'))
    const marker=await identity(work,true)
    const dest=join(plan.folder,(video?'OnCue 影集 ':'OnCue 整理 ')+randomUUID().slice(0,8))
    try {
      if(video)await movie(plan,files,cmd,join(work,'影集.mp4'))
      else {
        for(const kind of new Set(files.map(file=>file.category)))await mkdir(join(work,kind))
        for(const file of files)await stage(plan,file,join(work,file.category,file.name))
      }
      if((await identity(work,true)).stamp!==marker.stamp)throw Error('CHANGED')
      await checked(plan,files[0])
      const path=video?join(dest,'影集.mp4'):dest
      const stamp=video?(await identity(join(work,'影集.mp4'))).stamp:marker.stamp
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
