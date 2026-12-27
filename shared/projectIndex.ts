// 只有本地服务可产生候选。实际路径和目录身份用于复核，不能凭显示名称还原访问权限。
export type Candidate={name:string;path:string;identity:string}

// 路径和来源均相对所选检出位置。仓库类型只是 .git 标记的判读，不代表已验证 Git 配置。
export type IndexedModule={
  name:string
  path:string
  stack:string[]
  repository:'Git'|'Git 工作树'|'未知'
  sources:string[]
  version:string
  updatedAt:string
}

// 排除项只计类别和数量，不把密钥文件名、链接目标或依赖清单带入档案。
export type DirectoryIndex={
  candidate:Candidate
  modules:IndexedModule[]
  excluded:string[]
  version:string
  updatedAt:string
}
