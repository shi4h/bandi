"""本人启动 W20 的固定入口。独占本机资料根，运行环境和第三方凭据不持久化到启动参数或工作区登记。"""
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import threading
from tempfile import TemporaryDirectory

from . import project_trial as trial
from . import workbench_live as bench
from .codex_probe import encode, listen, require

WORKSPACE = 'BandiW20Workspace8'


def _parent():
    """仅创建或重用当前用户的第八候选工作区父目录。目录重定向或被同名文件占用时停止，不访问旧登记。"""
    base = Path(os.environ['LOCALAPPDATA'])
    require(base.is_absolute() and base.resolve(strict=True) == base and base.is_dir(), 'DESK_ROOT')
    # 同版号候选共用启动器。无 Git 首启也只能落在本批父根，不能从其他候选登记推断或迁移数据。
    parent = base / WORKSPACE
    parent.mkdir(exist_ok=True)
    require(not parent.is_symlink() and not parent.is_junction() and parent.is_dir()
            and parent.resolve(strict=True) == parent, 'DESK_ROOT')
    return parent


def _environment(parent, scratch):
    """为控制器准备必要的程序定位信息。安装检查仍由当前用户登记判定，工作台和命令行工具只见新工作区。"""
    env = trial._environment(parent)
    for name in ('LOCALAPPDATA', 'ProgramFiles'):
        env[name] = os.environ[name]
    env['BANDI_REGISTRATION_HOME'] = os.environ['USERPROFILE']
    try:
        # 仅原生宿主在本人点击验证后按需读取已选配置。缺客户端时仍可离线保存，不切到其他账号。
        runtime = dict(bench._runtime(), scratch=str(scratch))
    except (ValueError, TypeError, OSError):
        runtime = {}
        print('当前无法核实 Codex 客户端，仍可保存本地工作。', flush=True)
    env['BANDI_CODEX_RUNTIME'] = encode(runtime).decode()
    return env


def _operate(child):
    """只服务本轮匿名管道。沿用原手动项目协议，等用户选择双仓、确认投递、批准写测和单独交接，不读取界面或代点。"""
    incoming = queue.Queue()
    reader = threading.Thread(target=listen, args=(child, incoming), daemon=True)
    reader.start()

    def exchange(request):
        """按序交换一帧，启动与审批可等本人，回报时限沿用工作台。短写、断管、错帧都不能重投。"""
        frame = encode(request) + b'\n'
        require(child.stdin.write(frame) == len(frame), 'WINDOW_INPUT')
        child.stdin.flush()
        reply = incoming.get(timeout=12 if 'progress' in request else None)
        require(type(reply) is dict and 'failed' not in reply, 'PROJECT_UNKNOWN')
        return reply

    try:
        # 仅收到当前主窗的明确 begin 才由原宿主核验已选配置和原生只读回合。复核也须先有单独的二版决定。
        bench._run('manual', exchange, None, None, installed=True)
        return True
    except Exception:
        print('双仓交付未核实，请保留原记录。其他本地工作可继续，切勿补发。', flush=True)
        return False
    finally:
        try:
            child.stdin.close()
        except OSError:
            pass


def _launch(binary, script, env):
    """缺少原生环境只开本地工作区。普通窗口启用单次手动交付，断管不强杀应用，等待本人正常退出后才回收本次临时根。"""
    if env['BANDI_CODEX_RUNTIME'] == '{}':
        return subprocess.run([binary, script], cwd=trial.ROOT, env=env,
                              stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
    env['BANDI_W20_OPERATOR'] = '1'
    with subprocess.Popen([binary, script], cwd=trial.ROOT, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
        complete = _operate(child)
        return child.wait() if complete else 1


def main():
    """只运行仓内固定启动器。首启与重开走相同身份检查，关闭后的不确定状态不导致自动重新打开或投递。"""
    require(os.name == 'nt' and len(sys.argv) == 1, 'DESK_PLATFORM')
    binary = Path(shutil.which('node.exe')).resolve(strict=True)
    require(binary.is_file() and trial.ROOT not in binary.parents, 'DESK_NODE')
    script = trial.ROOT / 'scripts' / 'w20-desk.mjs'
    require(script.is_file() and script.resolve() == script and script.stat().st_nlink == 1, 'DESK_LAUNCHER')
    print('W20 本机工作区仅限虚构资料。草稿和本轮记录可重开，未获确认不发送。', flush=True)
    print('第三方 Codex 使用 HTTP 明文，核验和投递可能计费。请在每次发送前检查收件方与资料。', flush=True)
    with TemporaryDirectory(prefix='bandi-questions-') as folder:
        scratch = Path(folder).resolve(strict=True)
        require(trial.ROOT not in scratch.parents and not any(scratch.iterdir()), 'DESK_SCRATCH')
        return _launch(binary, script, _environment(_parent(), scratch))


if __name__ == '__main__':
    try:
        code = main()
    except (Exception, KeyboardInterrupt):
        code = 1
    if code:
        print('启动或退出未核实。请确认安装的是本轮 W20 候选，勿删除原工作区或重复提交。')
    raise SystemExit(code)
