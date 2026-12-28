// 两列各自保留 Git 的单字母状态，空串表示该层无变化。未跟踪文件只记在工作区一侧。
export type CheckoutChange={path:string,staged:string,unstaged:string}
export type CheckoutGit={
  state:'ready'|'none'|'unavailable',branch:string,head:string|null,worktree:string,
  stamp:string,changes:CheckoutChange[],reason?:string
}

// 不给窗口原对象库、索引位置或命令执行参数。不可读差异只带原因，不能把二进制转成一段所谓文本。
export type CheckoutPatch={
  path:string,stamp:string,source:string,staged?:string,unstaged?:string,binary?:boolean,reason?:string
}
