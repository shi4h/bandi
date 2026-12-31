import assert from 'node:assert/strict'
import {createInterface} from 'node:readline'
import {peer} from './providerPeer'

// 独占子进程。业务只走原 stdio，采样和结束屏障走另一个 IPC 管道。
const codex=process.argv[2]==='app-server'
assert.ok(codex||process.argv[2]==='acp')
const port=peer(codex?'Codex':'Antigravity',process.cwd(),'auto')
port.child.stdout.pipe(process.stdout)
const expected=codex?['initialize','initialized','config/read','thread/start','turn/start']:
  ['initialize','session/new','session/prompt']
let first:string|undefined
createInterface({input:process.stdin}).on('line',line=>{
  const {method}=JSON.parse(line)
  assert.equal(method,expected.shift())
  if(method==='initialize') {
    first=line
    process.send!('ready')
    return
  }
  port.child.stdin.write(line)
  if(!expected.length)port.text()
})
process.on('message',message=>{
  if(message==='initialize') {
    assert.ok(first)
    port.child.stdin.write(first)
    first=undefined
  } else if(message==='end') {
    assert.equal(expected.length,0)
    assert.equal(port.prompts.length,1)
    port.end(codex?'completed':'end_turn')
  } else {
    assert.ok(Number.isSafeInteger(message))
    const {user,system}=process.cpuUsage()
    process.send!({index:message,pid:process.pid,cpu:user+system,rss:process.memoryUsage.rss()})
  }
})
process.on('disconnect',()=>process.exit(1))
