"""班底实例路由到已核实的本机 Codex。只使用新建的虚构题、独立临时目录和环回合成答复。"""
import argparse
import json
from pathlib import Path
from secrets import token_hex
from time import monotonic, time

from . import codex_probe as c
from .codex_followup import open_window


def exercise(binary):
    """先按 P1 原策略校验二进制、三组投影和记忆反例，再由受理后的唯一回调启动新线程。"""
    model = 'gpt-5.4'
    samples = c.fixtures()
    preflight = c.preflight(binary, model, samples)
    controls = c.host_controls()
    # 预检与窗口题分离，未选项目和预置摘要均不应进入窗口的实际请求。
    fresh = c.fixtures()
    prompt = c.sample_input(fresh['P'])
    blocked = c.prohibited(fresh, 'P')
    checks = dict(E01=True, E02=all(preflight[key]['local'] for key in 'PAB'),
                  E03=preflight['memoryBlocked'], E04=controls['reverseRequestBlocked']
                  and controls['writtenBytes'] == 0 and tuple(controls['blocked']) == c.BLOCKED_METHODS)
    c.require(all(checks.values()), 'PREFLIGHT')
    # 只把本次窗口专用的临时状态传给演练包，不生成普通服务可加载的授权文件。
    context = dict(expected=json.loads(prompt), runId=token_hex(12), profile='仅本机环回', policy=c.POLICY,
                   version=c.AGENT, model=model, verifiedAt=int(time()*1000), checks=checks,
                   interrupt=False, decisions=False, capture=False)
    answer = dict(text='【本机合成】两条计划的日期需要确认。', citations=[1, 2])
    text = c.encode(answer).decode()

    def inspect(body, root, marker):
        """只允许确切的两条业务消息。第三方投递入口不存在，模拟流通过真实 app-server 解析。"""
        packet = c.outgoing(body, prompt, model, blocked + [marker], root)
        c.require(len(packet['input']) == 2 and c.tool_count(body) == 5, 'PROFILE')
        return c.reply_stream(text, model, None)

    def confirmed():
        """实窗已经对照同题同选区，只有本次原生终态与合成响应完全一致才交回受理服务。"""
        received = c.probe(binary, model, prompt, inspect)
        c.require(received == text, 'FINAL_MISMATCH')
        return c.decode_object(received)

    return open_window(context, confirmed)


def empty_acp(binary):
    """仅核实本机 Antigravity 的程序、原生身份状态和独立空会话。没有发题、重试或授予项目资格的入口。"""
    from .project_guest import AUTHENTICATION_REQUIRED, launch, verify_binary

    verify_binary(binary)
    with launch(binary, lambda: verify_binary(binary), monotonic()+40) as (guest, peer):
        guest.audit()
        c.require(peer is not AUTHENTICATION_REQUIRED and not peer.sent, 'SESSION')
    # 只有独立作业与原管道均正常收尾，才能声称完成握手。
    return dict(version='1.6.4', session=True, prompts=0)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='本机 Codex 虚构问答环回或 Antigravity 空会话，不向外部模型发题')
    parser.add_argument('binary', type=Path)
    parser.add_argument('--agy', action='store_true', help='在独立环境核对本机 Antigravity 登录状态和空会话')
    options = parser.parse_args()
    if options.agy:
        print('真实客户端、空会话核验', empty_acp(options.binary))
    else:
        print('真实客户端、本机合成答复', exercise(options.binary))
