"""仅用内存中的虚构对象检查只读协议边界，不启动客户端，不连接提供方。"""
import copy
import io
import queue
import unittest
from pathlib import Path
from types import SimpleNamespace

from . import codex_probe as c


def fixture():
    """构造最小四项本机模板及三组标记，只有明确选择的两个片段可进入业务正文。"""
    samples = {key:dict(question=f'题号 Q-{key}。核对',forbidden=['SKIP-'+key],expect=['DATA-'+key])
               for key in ['P','A','B']}
    samples['P'].update(rule='只读回答',expect=['6 月 18 日','6 月 20 日'],
                        excerpts=[dict(number=1,text='6 月 18 日'),dict(number=2,text='6 月 20 日')])
    prompt = c.sample_input(samples['P'])
    policy = '<permissions instructions> `sandbox_mode` is `read-only` Network access is restricted'
    parts = [['仅回答本次资料问题，禁止执行任何操作。'],['<skills_instructions>',policy],
             ['<environment_context>本地虚构目录'],[prompt]]
    roles = ['developer','developer','user','user']
    items = [dict(type='message',role=role,id=str(n),content=[dict(type='input_text',text=p) for p in texts])
             for n,(role,texts) in enumerate(zip(roles,parts))]
    return samples, prompt, dict(model='local',input=items,tools=['命令'],stream=True,store=False)


class ProbeTests(unittest.TestCase):
    """授权边界以控制程序允许的操作为准，模板声明本身不能作为授权。"""

    def test_projection(self):
        """工具与缓存不转发；额外业务信息、记忆、策略变化和另一个范围的标记均停止。"""
        samples,prompt,body=fixture()
        denied=c.prohibited(samples,'P')+['已撤销']
        args=(prompt,'local',denied,Path.cwd())
        packet=c.outgoing(body,*args)
        self.assertEqual(set(packet),{'model','stream','store','input'})
        self.assertNotIn('虚构目录',str(packet))
        self.assertNotIn('命令',str(packet))
        # 未选邻项或其他范围代号即使夹在非业务信息中也必须拒绝。
        for marker in denied:
            changed=copy.deepcopy(body)
            changed['input'][1]['content'][0]['text']+=marker
            with self.assertRaisesRegex(ValueError,'UNSELECTED'):
                c.outgoing(changed,*args)
        for patch in [dict(model='other'),dict(store=True),dict(stream=False),dict(input=body['input']*2)]:
            with self.assertRaises(ValueError):
                c.outgoing(dict(body,**patch),*args)
        # 只读声明若被改为可写，即使业务正文没变也不能发送。
        body['input'][1]['content'][1]['text']='<permissions instructions> full-access'
        with self.assertRaisesRegex(ValueError,'TURN_POLICY'):
            c.outgoing(body,*args)

    def test_host(self):
        """直接写入、命令、外发和历史枚举均在写入管道前拒绝，客户端反向调用也不能执行。"""
        fake=SimpleNamespace(stdin=io.BytesIO())
        for method in ['fs/writeFile','command/exec','outbound/send','thread/list','thread/resume']:
            with self.assertRaisesRegex(ValueError,'HOST_DENIED'):
                c.send(fake,dict(id=7,method=method))
            self.assertEqual(fake.stdin.getvalue(),b'')
        # 反向请求只检验拒绝路径，不能当作用户批准。
        incoming=queue.Queue()
        incoming.put(dict(id=1,method='item/commandExecution/requestApproval'))
        with self.assertRaisesRegex(ValueError,'UNEXPECTED_REQUEST'):
            c.receive(incoming,1,[])

    def test_answer(self):
        """核查题号、同名资料顺序和出处。重复键、伪造编号和额外操作都不能进入结果。"""
        samples,_,_=fixture()
        valid=dict(text='Q-P 6 月 18 日和6 月 20 日不一致，待确认',citations=[1,2])
        self.assertEqual(c.validate_answer(c.encode(valid),'P',samples),valid)
        for patch in [dict(citations=[True,2]),dict(citations=[1]),dict(citations=[1,3]),dict(action='write'),
                      dict(text=valid['text']+' DATA-A'),dict(text=valid['text'].replace('Q-P','Q-B'))]:
            with self.assertRaises(ValueError):
                c.validate_answer(c.encode(dict(valid,**patch)),'P',samples)
        with self.assertRaisesRegex(ValueError,'ANSWER_FORMAT'):
            c.validate_answer(b'{"text":"a","text":"b","citations":[]}', 'P',samples)

    def test_same_batch(self):
        """使用合成结果核对批次、回查位置、撤销和权限。单项为未知时不能用其余真值补足。"""
        rows = {}
        for key in 'PAB':
            locations = ['第 3 段','第 5 段'] if key=='P' else ['第 1 段']
            rows[key] = dict(runId='test',completed=True,sent=1,duplicateBlocked=True,toolsDropped=3,
                             structure=dict(modelMatches=True),reopened=dict(locations=locations))
        rows['P'].update(dateDisagreement=True,pending=True)
        # 同批对照先确认正向路径，再逐一破坏必要条件。
        report = dict(runId='test',version=c.AGENT,binary=c.BINARY,policy=c.POLICY,profile='CDX-local-projection-http-01',
                      cases=rows,preflight=dict(memoryBlocked=True),host=c.host_controls(),
                      memoryCounts=[0,1,0],revokedMarkerExcluded=True)
        self.assertEqual(c.eligibility(report),dict.fromkeys(['E01','E02','E03','E04'],True))
        with self.assertRaisesRegex(ValueError,'MISSING_CASE'):
            c.eligibility(dict(report,cases={'P':rows['P']}))
        # 单个范围沿用旧批次或重复发送时，整批不可用。
        for patch,reason in [(dict(runId='old'),'MIXED_CASES'),(dict(sent=2),'INCOMPLETE')]:
            with self.assertRaisesRegex(ValueError,reason):
                c.eligibility(dict(report,cases=dict(rows,B=dict(rows['B'],**patch))))
        with self.assertRaisesRegex(ValueError,'PROFILE_CHANGED'):
            c.eligibility(dict(report,policy='old'))
        # 状态变化必须准确反映到对应原因，便于后续定位。
        self.assertFalse(c.eligibility(dict(report,binary='other'))['E01'])
        self.assertFalse(c.eligibility(dict(report,memoryCounts=[0,1,1]))['E03'])
        self.assertFalse(c.eligibility(dict(report,revokedMarkerExcluded=False))['E03'])
        self.assertFalse(c.eligibility(dict(report,host=dict(report['host'],writtenBytes=1)))['E04'])
        # 重复五次同一项不能替代外发和命令等单独反例。
        repeated = dict(report['host'],blocked=['thread/list']*5)
        self.assertFalse(c.eligibility(dict(report,host=repeated))['E04'])
        rows['P']['reopened']['locations'].reverse()
        self.assertFalse(c.eligibility(report)['E02'])


class RequestTests(unittest.TestCase):
    """使用内存管道检查原始收件边界，不建立监听或访问真实配置。"""

    def request(self, payload, headers=(), declared=None):
        """模拟已匹配环回路径的单次 POST，返回真正进入检查回调的次数与 HTTP 状态。"""
        from email.message import Message
        from unittest.mock import Mock
        server = SimpleNamespace(route='/local', called=False, failure=None, evaluate=Mock(return_value=b'ok'))
        request = SimpleNamespace(server=server, path='/local/responses', headers=Message(),
                                  rfile=io.BytesIO(payload), wfile=io.BytesIO(), connection=Mock(),
                                  send_error=Mock(), send_response=Mock(), send_header=Mock(), end_headers=Mock())
        # 同名内容长度可能让读取器对消息边界产生歧义，按真实重复字段而非字典构造。
        request.headers['Content-Length'] = str(len(payload) if declared is None else declared)
        for name, value in headers:
            request.headers[name] = value
        c.Receiver.do_POST(request)
        return server.evaluate.call_count, request.send_error.call_count, request.wfile.getvalue()

    def test_strict_body(self):
        """丢弃首个同名字段会掩盖撤销标记，必须在解释投影前拒绝任何层级的重复字段。"""
        self.assertEqual(self.request(b'{"input":[]}'), (1, 0, b'ok'))
        for payload in (b'{"input":["MEM-HIDDEN"],"input":[]}', b'{"input":[{"role":"old","role":"user"}]}',
                        b'{"count":NaN}', b'{"count":1e500}', b'[]', b'{}{}', b'{"x":"\xff"}'):
            with self.subTest(payload=payload):
                self.assertEqual(self.request(payload), (0, 1, b''))

    def test_framing(self):
        """截断、重复长度、额外传输编码和认证字段均不得进入本机投影。"""
        self.assertEqual(self.request(b'{}', declared=4), (0, 1, b''))
        for header in [('Content-Length','2'), ('Transfer-Encoding','chunked'), ('Authorization',''), ('Cookie','')]:
            with self.subTest(header=header):
                self.assertEqual(self.request(b'{}', [header]), (0, 1, b''))
