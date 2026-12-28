import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {marker,start} from './file-terminal.mjs'

/** 从主窗 page 的终端面板 dock 启动虚构前端会话。返回原范围、目录和会话标识，仅供本轮重载与撤权核对。 */
export async function captureSession({page,dock}) {
  await page.evaluate(()=>{
    // 启动前只订阅第一条会话通知，禁止后续事件改写比较基准。输入正文与进程路径均不带出页面。
    const release=window.onManualTerminal(({session:{scopeId,resourceId,sessionId}})=>{
      window.__observed={scopeId,resourceId,sessionId}
      release()
    })
  })
  // 沿用同一个固定回显，确保拿到的是本轮显式打开且已能输入的终端。
  await start({page,dock},'前端','file-begin')
  const target=await page.evaluate(()=>window.__observed)
  assert.ok(target?.sessionId&&target?.resourceId&&target?.scopeId)
  return target
}

/** 主窗 page 重载或跨窗变更后，按原会话 target 只读核对列表与附着。任何旧输出仍可见都视为失败。 */
export async function denied(page,target) {
  const result=await page.evaluate(async target=>{
    // 两个入口都应失效，不能只检查页面已隐藏就认定宿主已停止提供旧回放。
    const list=await window.manualTerminal({kind:'list',scopeId:target.scopeId})
    const old=await window.manualTerminal({kind:'attach',...target})
    return [list.error,old.error,list.sessions===undefined,old.output===undefined]
  },target)
  // 同时验证拒绝原因、无数据返回和界面撤下，绝不调用按键输入桥。
  assert.deepEqual(result,['SCOPE_DENIED','SCOPE_DENIED',true,true])
  assert.equal(await page.locator('.manualScreen').count(),0)
}

/** 在已重进原项目的主窗展开 target。word 指定先前回显，默认核对 W14 按键顺序，仅原会话仍在运行且回显可见才通过。 */
export async function restore({page,click},target,word='file-ordered') {
  await click('文件与终端')
  await button(page,'展开终端').waitFor()
  // 先查唯一的原会话，防止新进程碰巧显示相同文字而误判恢复成功。
  const same=await page.evaluate(async target=>{
    const {sessions}=await window.manualTerminal({kind:'list',scopeId:target.scopeId})
    return sessions?.length===1&&sessions[0].sessionId===target.sessionId&&sessions[0].status==='running'
  },target)
  // 回显只用来比对已有输出，不重发命令或创建终端。
  assert.ok(same)
  await click('展开终端')
  await marker(page,word)
}
