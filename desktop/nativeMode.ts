// 三个入口分别编译，窗口、服务与预加载只能按同一份构建选择能力，环境变量或页面请求都不能开启。
declare const __WORKBENCH__:boolean|'questions'
declare const __CLI_SETTINGS__:boolean
declare const __NATIVE_WINDOWS_CLI__:boolean
declare const __W20_CANDIDATE__:boolean

// 旧版实装和验收仍用各自独立的准入流程。单独的 Mac 设置标记不能令 Windows 旧入口放行本机操作。
const dedicated=typeof __WORKBENCH__==='string'&&__WORKBENCH__==='questions'&&
  typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__&&
  !(typeof __W20_CANDIDATE__==='boolean'&&__W20_CANDIDATE__)
export const nativeWindows=dedicated&&process.platform==='win32'&&
  typeof __NATIVE_WINDOWS_CLI__==='boolean'&&__NATIVE_WINDOWS_CLI__
export const nativeTools=dedicated&&(process.platform==='darwin'||nativeWindows)

// 本机问答的选择只证明客户端身份，不作为历史中转四证或其他系统的授权依据。
export const nativePolicy=nativeWindows?'win-cli-1':'mac-cli-1'
