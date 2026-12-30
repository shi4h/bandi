import {isAbsolute,relative} from 'node:path'
import {permittedWorkspaceEdit} from './checkoutFiles'

const dangerousTokens=/\b(?:rm|rmdir|unlink|mv|cp|chmod|chown|sudo|su|doas|kill|pkill|killall|curl|wget|nc|ncat|ssh|scp|sftp|rsync|dd|mkfs|diskutil|launchctl|osascript|open|eval|exec|source|sh|bash|zsh)\b|git\s+(?:commit|push|pull|fetch|reset|clean|checkout|switch|rebase|merge|cherry-pick|revert|stash|branch\s+-[dDmM]|tag|remote|config|add|rm|mv)\b|(?:node|python3?|ruby|perl|php)\s+-[ec]\b/i
const forbiddenChars=/[`\n\r;<>|]|\$\(|\|\||&\s*$/
const safeEnv=/^[A-Z][A-Z0-9_]{0,40}=[A-Za-z0-9_.:/@-]{0,120}$/
const blockedEnv=/^(?:PATH|HOME|SHELL|USER|LD_|DYLD_|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|ALL_PROXY|GIT_)/i

const safeCommandPatterns=[
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test(?::[\w:-]+)?|check(?::[\w:-]+)?|typecheck|lint(?::[\w:-]+)?|build(?::[\w:-]+)?)(?:\s|$)/i,
  /^(?:npx|pnpm\s+exec|yarn)\s+(?:tsc|vitest|jest|playwright|eslint|biome|tsx\s+--test)(?:\s|$)/i,
  /^node\s+(?:--test\b|scripts\/test\.mjs\b)/i,
  /^(?:vitest|jest|tsc|pytest|mvn\s+test|gradle\s+test|\.\/gradlew\s+test|cargo\s+(?:test|check)|go\s+test)(?:\s|$)/i,
  /^git\s+(?:status|diff|log|branch(?:\s+--show-current)?)(?:\s|$)/i
]

/** 拆解 /bin/zsh -lc '...' 或 /bin/bash -lc '...' 外层包装，仅接受单一完整引号包裹。 */
function unwrapShell(raw:string):string {
  const trimmed=raw.trim()
  const match=/^(?:\/bin\/)?(?:z?sh|bash)\s+-[a-z]*c\s+(['"])([\s\S]+)\1$/.exec(trimmed)
  if(!match)return trimmed
  const [,quote,inner]=match
  // 内部若再次出现同款未转义引号，可能存在拼段注入，直接拒绝拆解。
  if(inner.includes(quote))return trimmed
  return inner.trim()
}

/** 校验单条 cd 目录切换子句是否严格留在项目工作区 cwd 之内。 */
function safeCdSegment(segment:string,cwd:string):boolean {
  const match=/^cd\s+(?:(['"])([^'"]+)\1|([^\s'"]+))$/.exec(segment)
  if(!match)return false
  const dir=(match[2]??match[3]??'').trim()
  if(!dir||dir==='~'||dir.startsWith('~/')||dir.split(/[/\\]/).includes('..'))return false
  const rel=isAbsolute(dir)?relative(cwd,dir):dir
  if(!rel||rel==='.')return true
  return !isAbsolute(rel)&&!rel.startsWith('..')&&permittedWorkspaceEdit(cwd,rel)
}

/** 校验单条非 cd 子句是否为白名单内的本地测试/类型检查/构建命令。 */
function safeRunSegment(segment:string):boolean {
  const tokens=segment.split(/\s+/)
  let i=0
  while(i<tokens.length&&safeEnv.test(tokens[i])) {
    if(blockedEnv.test(tokens[i]))return false
    i++
  }
  const body=tokens.slice(i).join(' ').trim()
  if(!body||dangerousTokens.test(body))return false
  return safeCommandPatterns.some(pattern=>pattern.test(body))
}

/** 判断 command（string）及可选 execCwd（string）在工作区 cwd（string）下是否属于可在本任务内「始终允许」的安全本地测试/构建命令。
 * 严格拒绝任何写 Git、删除、网络外发、管道/重定向/子壳注入及工作区外目录。 */
export function isSafeLocalTestCommand(command:string,cwd:string,execCwd?:string):boolean {
  if(!command||command.length>1000)return false
  if(execCwd&&execCwd!==cwd) {
    if(execCwd.split(/[/\\]/).includes('..'))return false
    const rel=isAbsolute(execCwd)?relative(cwd,execCwd):execCwd
    if(isAbsolute(rel)||rel.startsWith('..')||!permittedWorkspaceEdit(cwd,rel))return false
  }
  const unwrapped=unwrapShell(command)
  if(!unwrapped||forbiddenChars.test(unwrapped))return false
  const segments=unwrapped.split(/\s*&&\s*/).map(s=>s.trim()).filter(Boolean)
  if(!segments.length||segments.length>4)return false
  let hasAction=false
  for(const seg of segments) {
    if(seg.startsWith('cd ')) {
      if(!safeCdSegment(seg,cwd))return false
    } else {
      if(!safeRunSegment(seg))return false
      hasAction=true
    }
  }
  return hasAction
}
