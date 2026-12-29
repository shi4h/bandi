import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

/** 仅在简报验收角色包装原处理器，按项目和请求类别记数，保留本轮重放所需的短期引用，不保留响应正文。 */
function traceBrief(handle){
  const trace=globalThis.briefProbe={events:[],delay:false,release:null}
  return async (event,action)=>{
    const reply=await handle(event,action)
    const {op,command,targetId}=action
    const scope=command?.scopeId??command?.proof?.scopeId??targetId
    const card=reply.brief?.card
    // 复用简报演练的白名单字段观测。卡片内混入虚构任职标记时终止，不将内容放进异常或证据。
    const log={op,kind:command?.kind,scope}
    if(card){
      if(JSON.stringify(card).includes('样本标记-'))throw Error('简报越过授权边界')
      log.keys=Object.keys(card).sort()
      log.item=Object.keys(card.item??{}).sort()
      trace.proof={scopeId:card.scopeId,stamp:card.stamp,viewId:card.viewId}
    }
    trace.events.push(log)
    // 仅允许暂缓一个指定的成功应答。实际读数与鉴权均已完成，释放后原样返回，不伪造业务结果。
    if(!reply.error&&trace.delay&&trace.delay.scope===scope&&trace.delay.kind===(op==='visit'?op:command?.kind)){
      trace.delay=false
      trace.held=command?.proof??action.proof??trace.proof
      await new Promise(resolve=>{trace.release=resolve})
      trace.release=null
    }
    return reply
  }
}

/** 只在主进程测试控制器已临时设置计数表时计一次。调用方传校验后的意图，不读原始消息、查看凭证或回包。 */
export function countDeskRead(counts,action){
  if(action.op!=='brief'||action.command.kind!=='read')return
  const id=action.command.scopeId
  counts.set(id,(counts.get(id)??0)+1)
}

/** 对原服务请求之前的唯一位置插入同步数字统计。普通桌面无计数表，不包装入口、不创建对象、不改变调用或返回。 */
function instrumentDesk(source){
  const request="const reply=await ask({op:'organization',organization:parsed.data,requestId,paths})"
  assert.equal(source.split(request).length,2)
  // 只有主进程可安装该临时表，渲染进程不增加任何桥。未选项目若被误查，也保留该次调用供本批检测。
  const gate='if (__W20_COUNT_BRIEF__===true && globalThis.__T15_READS__ instanceof Map)'
  const count=gate+' {('+countDeskRead.toString()+')(globalThis.__T15_READS__,parsed.data)}'
  return source.replace(request,count+'\n  '+request)
}

/** 由构建端显式选择 countDesk 才加入普通实窗的只读计数。延迟观察仍只属于原简报角色。 */
export function briefProbe({countDesk=false}={}){
  return {
    name:'w20-brief-probe',
    /** 仅转换打包内存中的主入口，绝不向仓库源码或运行时目录回写临时版本。 */
    setup(build){
      build.onLoad({filter:/[\\/]desktop[\\/]main\.ts$/},({path})=>{
        const source=readFileSync(path,'utf8')
        const target="ipcMain.handle('organization',organization)"
        assert.equal(source.split(target).length,2)
        const observed="ipcMain.handle('organization',__W20_BRIEF__===true?("+traceBrief.toString()+")(organization):organization)"
        // 保持旧构建调用完全相同。普通入口和原专用角色分别受独立的构建条件限制。
        return {loader:'ts',contents:(countDesk?instrumentDesk(source):source).replace(target,observed)}
      })
    }
  }
}
