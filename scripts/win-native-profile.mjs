import {installedProfile} from './live-runtime.mjs'

// 主进程已由独立入口锁定资料目录。服务只接受主进程通过参数传入的同一已标记目录，用户区失效必须阻止重开。
const selected=process.type==='browser'?require('electron').app.getPath('userData'):process.argv[2]
export const __ORG_PROFILE__=installedProfile(selected)
