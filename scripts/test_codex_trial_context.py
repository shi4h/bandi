"""仅用虚构七项报文测试本地校验，不启动客户端，不读取配置和文件。"""
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from . import codex_context as context
from . import codex_probe as c
from .test_codex_context import message


ROOT = Path('独立虚构目录')
MODEL = '虚构样本模型'
NESTED = 'x-codex-turn-metadata'


def trial_body():
    """在既有四项虚构消息上创建七项外层与两层元数据，动态身份每份独立生成。"""
    body = message(ROOT, '本次问题')
    meta = body['client_metadata']
    details = c.decode_object(meta[NESTED])
    details.update(model=MODEL, reasoning_effort='low', node_repl_auto_review_required=True)
    meta[NESTED] = c.encode(details).decode()
    # 顶层必须移除工具，并使用与旧环回不同的并行和推理策略。
    del body['tools']
    body.update(model=MODEL, parallel_tool_calls=False, reasoning=dict(effort='low', context='all_turns'),
                text=dict(verbosity='low'))
    # 只补足虚构位置，不复制真实工具定义或客户端模板。
    first, second, third, last = body['input']
    extra = dict(type='additional_tools', tools=['工具甲','工具乙','工具丙'])
    body['input'] = [extra, first, second, dict(id='模拟甲'), dict(id='模拟乙'), third, last]
    return body


class TrialContextTests(unittest.TestCase):
    """单独验七项结构和元数据，前六项模板的真实摘要另以负例验证不可绕过。"""

    @patch.object(c, 'context_items')
    def test_bound_identity(self, template):
        """验证前六项校验必经且使用原临时目录，返回仅有规定的三项标识。"""
        body = trial_body()
        meta = body['client_metadata']
        result = context.trial_context(body, ROOT, MODEL)
        self.assertEqual(result, (meta['thread_id'], meta['turn_id'], meta['x-codex-installation-id']))
        template.assert_called_once_with(body['input'], ROOT)

    def test_template_mismatch(self):
        """同数虚构工具即使通过外层校验，也必须被既有七项模板摘要拒绝。"""
        with self.assertRaisesRegex(ValueError, 'CONTEXT_CHANGED'):
            context.trial_context(trial_body(), ROOT, MODEL)

    def test_bind_seven_items(self):
        """七项请求在投递前也必须核实原生启动回执，错误身份不能等到任务完成时才发现。"""
        body = trial_body()
        meta = body['client_metadata']
        thread, turn = meta['thread_id'], meta['turn_id']
        c.bind_local_request(body, thread, turn)
        # 先模拟启动回执属于其他客户端，再逐一破坏请求内的会话、根回合等字段。
        for ids in ((turn, thread), (str(uuid4()), turn), (thread, str(uuid4()))):
            with self.assertRaisesRegex(ValueError, 'TURN_SCOPE'):
                c.bind_local_request(body, *ids)
        for key in ('thread_id', 'session_id', 'turn_id', 'root_turn_id'):
            changed = dict(body, client_metadata=dict(meta, **{key:str(uuid4())}))
            with self.assertRaisesRegex(ValueError, 'TURN_SCOPE'):
                c.bind_local_request(changed, thread, turn)

    @patch.object(c, 'context_items')
    def test_settings(self, _template):
        """只接受固定模型、推理、流和工具设置。布尔伪值、缺失、空工具及额外续接均拒绝。"""
        body = trial_body()
        for key in body:
            with self.assertRaises(ValueError):
                context.trial_context({k:v for k,v in body.items() if k != key}, ROOT, MODEL)
        # 特别覆盖将旧四项配置搬到七项外层，以及将额外字段藏在嵌套对象中。
        for change in (dict(model='其他模型'), dict(stream=1), dict(store=0), dict(tool_choice='none'),
                       dict(parallel_tool_calls=0), dict(parallel_tool_calls=True), dict(tools=[]),
                       dict(previous_response_id='其他'), dict(reasoning=dict(summary='auto')),
                       dict(include=[]), dict(text=dict(verbosity='low', note='夹带'))):
            with self.assertRaises(ValueError):
                context.trial_context(dict(body, **change), ROOT, MODEL)

    @patch.object(c, 'context_items')
    def test_tool_location(self, _template):
        """模板检查被替换为内存替身时，也必须先判定消息数量、第一项类型及工具声明位置。"""
        body = trial_body()
        items = body['input']
        for changed in (items[1:], items + items[-1:], message(ROOT, '旧问题')['input'],
                        [dict(items[0], type='message')]+items[1:], [dict(items[0], tools=['甲'])]+items[1:]):
            with self.assertRaises(ValueError):
                context.trial_context(dict(body, input=changed), ROOT, MODEL)
        # 工具总数不变，但单个工具挪到正文之外的另一项同样违规。
        items[1]['tools'] = [items[0]['tools'].pop()]
        self.assertEqual(c.tool_count(body), 3)
        with self.assertRaises(ValueError):
            context.trial_context(body, ROOT, MODEL)

    @patch.object(c, 'context_items')
    def test_user_message(self, _template):
        """末项只允许一个用户文本块，拒绝伪角色、附件、混合内容和无效标识。"""
        body = trial_body()
        last = body['input'][-1]
        part = last['content'][0]
        for change in (dict(id=None), dict(role='assistant'), dict(type='tool'), dict(other='额外'),
                       dict(content=[]), dict(content=[part, part]), dict(content=[dict(part, text=1)]),
                       dict(content=[dict(part, reference='私人')]), dict(content=[dict(part, type='output_text')])):
            body['input'][-1] = dict(last, **change)
            with self.assertRaises(ValueError):
                context.trial_context(body, ROOT, MODEL)

    @patch.object(c, 'context_items')
    def test_metadata(self, _template):
        """两层元数据、缓存归属和客户端策略均须精确对应，不能只核对外层模型。"""
        body = trial_body()
        meta = body['client_metadata']
        other = str(uuid4())
        with self.assertRaises(ValueError):
            context.trial_context(dict(body, prompt_cache_key=other), ROOT, MODEL)
        # 会话必须与线程相同，身份缺失或额外字段不能被视为本次授权。
        for change in (dict(session_id=other), dict(thread_id=''), dict(turn_id=other), dict(previous=other)):
            with self.assertRaises(ValueError):
                context.trial_context(dict(body, client_metadata=dict(meta, **change)), ROOT, MODEL)
        raw = meta[NESTED]
        details = c.decode_object(raw)
        # 包括合法 UUID 被复用、嵌套字段重复和将数值伪装成开关。
        for change in (dict(context_window_id=meta['thread_id']), dict(installation_id=other),
                       dict(node_repl_auto_review_required=1), dict(node_repl_auto_review_required=False),
                       dict(model='其他模型'), dict(reasoning_effort='high'), dict(sandbox_mode='full-access'),
                       dict(history_initialization='resume'), dict(note='夹带'), None):
            meta[NESTED] = c.encode(dict(details, **change)).decode() if change else '{"model":"额外",'+raw[1:]
            with self.assertRaises(ValueError):
                context.trial_context(body, ROOT, MODEL)

    def test_profiles_do_not_mix(self):
        """四项和七项元数据不得互相替代，保留既有四项模式的独立检查。"""
        with self.assertRaisesRegex(ValueError, 'TURN_POLICY'):
            context._metadata(trial_body())
        with self.assertRaisesRegex(ValueError, 'TURN_POLICY'):
            context._metadata(message(ROOT, '本地问题'), trial=True)
