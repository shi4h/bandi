import type {CliEngine} from './local'

export const scheduleKinds={repair:'故障修复',delivery:'交付预检',development:'需求开发',docs:'文档整理',test:'专项测试'}
export const adviceMinimum=3
export const adviceWindow=100
export type ScheduleAdvice={
  kind:keyof typeof scheduleKinds
  role:'development'|'docs'|'test'
  engine:CliEngine
  model:string
  passed:number
  failed:number
  check?:'test'|'review'
  reason:string
}
