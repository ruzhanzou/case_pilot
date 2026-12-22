"""Loopback Responses replay for the synthetic library acceptance journey.

Run .venv/bin/python scripts/qa/codex_library_fixture.py --port 61323 from
the repository root. Stop with Ctrl+C. No credentials are needed.
Use a disposable CODEX_HOME/config.toml for the test API with the following:

    model_provider = "fixture"
    model = "gpt-5.4"
    check_for_update_on_startup = false
    [model_providers.fixture]
    name = "Offline Script"
    base_url = "http://127.0.0.1:61323/v1"
    wire_api = "responses"
    requires_openai_auth = false
    [analytics]
    enabled = false

Use isolated test Postgres and Redis with the ordinary API and workers.
Set CASEPILOT_WORKBENCH_AGENT_ENABLED=true, CASEPILOT_WORKBENCH_AGENT_RUNTIME=
codex_app_server, CASEPILOT_AI_MODE=mock and CASEPILOT_AGENT_PROVIDER=mock.
The formal-case rewrite worker runs separately from this Responses fixture.

Only the Responses transport is scripted. The real app server must query current
records, bind exact versions and stage each batch through CasePilot's own tools.
Use ordinary messages, e.g. "图书馆预约系统生成第1批20条" ... "继续生成第5批20条".
LIB-001 through LIB-100 are scenario labels in titles. For example:

    查询预约候选用例 LIB-001、LIB-003、LIB-012
    将候选 LIB-001、LIB-003、LIB-012 的优先级改为 P0
    将所选候选的标签改为核心回归
    改选候选 LIB-003、LIB-012、LIB-021
    把所选候选的优先级改为 P2
    原位重新生成所选候选，补充刷新页面后结果保持不变的检查
    清空已选用例

Review and adopt the five batches in the workspace. Then use:

    查询正式用例 LIB-001、LIB-003
    选中正式用例 LIB-001
    将所选正式用例的优先级改为 P1

Review the priority diff before accepting or declining the change. Then use:

    改选正式用例 LIB-002
    参考正式用例 LIB-002，新增一条中英文混合书名检索用例
    改选正式用例 LIB-004
    准备删除所选正式用例，先审阅

Cancel the deletion preview to retain 100 formal cases and one new draft.
"""

import argparse
import json
import re
import time
from http.server import ThreadingHTTPServer

from codex_workbench_fixture import Handler, call, message, stream

# Each module supplies one precondition and ten independently checkable scenarios.
# Scenario columns are title, user action and expected observation.
MODULES = [
    (
        "图书检索",
        "馆藏中有《小王子》的中英文版，中文版有可借副本。",
        """
按完整书名查找图书|输入“小王子”并提交检索|结果显示《小王子》并标注馆藏分馆
按作者查找作品|在作者栏输入“圣埃克苏佩里”|作者匹配的结果中包含《小王子》
按 ISBN 精确检索|扫描中文版封底的 ISBN|列表仅显示同一 ISBN 的中文版记录
按关键词查找图书|输入“王子”并搜索|结果中《小王子》的匹配文字高亮
筛选有可借副本的图书|搜索“小王子”并勾选仅可借|仅展示可借数量大于零的条目
按语种筛选英文版|在书名结果中将语种设为英语|英文版保留，中文版从当前结果移除
空白检索词处理|输入三个空格后提交|检索框提示填写关键词，不产生新搜索记录
无匹配书名的空结果|搜索馆藏中不存在的书名“星河样书零号”|结果显示零条并提供清空条件入口
清除检索筛选条件|同时设置分馆和语种后点击全部重置|两项筛选均恢复为不限
最近检索记录去重|连续两次搜索“小王子”后查看历史|历史中仅保留一条“小王子”记录
""",
    ),
    (
        "馆藏详情",
        "《小王子》在中心馆和东馆各有一册，中心馆副本可借。",
        """
查看书目基本信息|打开《小王子》详情|页面列出书名、作者、出版社和 ISBN
核对分馆库存合计|展开所有分馆库存|总馆藏显示两册，各分馆分别显示一册
查看可借副本位置|打开中心馆副本的位置说明|展示对应楼层、书架号和索书号
切换分馆过滤副本|在详情中只选择东馆|库存表仅展示东馆副本
核对外借副本状态|将东馆副本借出后重新进入详情|东馆副本标记为已借出并显示应还日期
库存变更后刷新详情|由另一读者借走中心馆副本后刷新|中心馆的可借数量从一降为零
查看不同版本|点开同一书目的其他版本|列表同时显示版本年份及对应出版社
封面缺失时查看书目|移除测试书目的封面后打开详情|出现默认封面且书名、作者仍可读取
复制索书号|点击中心馆副本的复制按钮并粘贴到文本框|粘贴文本与详情中的索书号相同
从详情返回检索列表|在检索第二页打开书目后返回|恢复第二页和原有检索条件
""",
    ),
    (
        "提交预约",
        "已登录的读者持有效借阅证，可在中心馆预约《小王子》。",
        """
预约可借图书|选择中心馆取书并确认预约|生成唯一预约单，状态为待备书
核对预约确认信息|选择书目和取书馆后打开确认页|确认页显示所选书名、取书馆和读者证尾号
未选择取书馆时提交|清空取书馆后点击确认预约|取书馆字段显示必填提示，预约单数量不变
重复预约同一书目|已有有效预约时再次提交相同书目|系统展示已有预约编号且不生成第二单
双击预约提交按钮|在确认页连续点击两次提交|我的预约仅新增一条订单
达到预约数量上限|将有效预约数量增加至个人上限后再预约|页面提示已达上限并保留原有预约数量
借阅证已过期|将读者证标为过期后提交预约|页面提示续证，系统不创建预约
取消确认页提交|在预约确认页点击返回|回到书目详情，预约列表保持原样
预约最后一个副本|两名读者同时预约仅剩的一册图书|仅一人获得有效预约，另一人看到库存变化提示
网络中断后重试预约|在提交成功但回包丢失后重试原请求|页面返回原预约编号，不重复占用库存
""",
    ),
    (
        "候补排队",
        "目标书目所有副本已借出，读者具有有效的候补资格。",
        """
加入候补队列|点击加入候补并确认取书馆|候补列表新增书目并展示当前排位
重复加入候补|对已候补的书目再次点击加入|提示已在队列中，原有排位保持不变
按申请顺序排队|两位读者先后提交同一分馆的候补|先提交的读者排在后提交者之前
前一位读者退出|让队首退出后刷新第二位读者的页面|第二位读者的排位变为第一
退出候补队列|在我的候补中点击退出并确认|该书目从有效候补列表移除
再次加入已退出队列|退出后重新加入已有其他读者的队列|新申请排在当前队尾
归还副本后分配给队首|归还一册目标图书|队首获得待取书记录，其余读者排位依次前移
队首资格失效|将队首读者证设为过期后归还一册书|副本分配给下一位具有资格的读者
查看分馆独立排位|在东馆添加候补并查看中心馆队列|中心馆原有队列顺序保持不变
候补人数达到上限|在队列已满时提交申请|提示候补已满，队列人数不再增加
""",
    ),
    (
        "取书安排",
        "读者有一条已备书的预约，取书截止时间为周五闭馆时。",
        """
查看取书凭证|打开待取书订单并点击取书码|页面展示该订单的取书码及有效期
自助机核销取书码|在自助机扫描有效取书码|订单变为已取书，借阅列表新增对应图书
核销已使用的取书码|再次扫描已核销凭证|自助机提示已使用，借阅记录不重复增加
核销过期凭证|将时间推进至截止时间后扫码|自助机提示凭证过期且不办理借阅
跨馆核销限制|在其他分馆的自助机扫描取书码|页面提示前往订单指定取书馆
查看取书柜编号|选择取书柜领取后打开订单详情|页面显示分馆、柜组和格口编号
凭证与读者不匹配|切换至另一读者账号尝试核销原凭证|页面提示读者信息不匹配，原预约仍有效
变更允许的取书时段|选择另一可用时段并保存|订单详情显示新的取书时段
已满时段不可预约|选择名额已满的时段|该时段置灰且确认按钮不可用
闭馆日取书提醒|打开取书日期选择器并选择闭馆日|闭馆日期不可选，页面展示下个开放日
""",
    ),
    (
        "取消预约",
        "读者已登录，名下有一条可取消的有效预约。",
        """
取消待备书预约|在待备书订单中确认取消|订单状态变为已取消
放弃取消操作|在取消确认弹窗点击保留预约|弹窗关闭，原订单仍处于有效状态
取消后释放库存|取消已占用一册库存的预约|对应分馆可借库存增加一册
取消后恢复预约名额|取消一条占用个人额度的预约|可用预约名额增加一个
取消后通知候补读者|取消已有其他读者排队的预约|下一位读者收到可取书通知
重复取消同一预约|对已经取消的订单再次发起取消|库存与预约名额均不再次增加
取消过期预约|打开已经过期的预约详情|订单显示已过期且不提供取消按钮
取消已取书预约|完成取书后重新打开订单|订单显示已取书且不再提供取消入口
记录取消原因|选择行程变更并提交取消操作|历史订单显示取消原因和取消时间
取消后重新预约|取消订单后再次预约仍有库存的书目|生成新预约编号并保留旧订单的取消记录
""",
    ),
    (
        "消息提醒",
        "读者已订阅站内预约提醒，通知列表中没有本次预约的旧消息。",
        """
预约成功后发送通知|确认一条新的预约|通知列表新增一条预约成功消息
备书完成后发送通知|将预约从待备书变为待取书|新增通知包含取书地点和截止时间
到期前一天提醒|将系统时间推进至取书截止前一天|通知列表新增一条即将到期消息
取消预约后停止提醒|取消预约并推进至原定提醒时间|列表没有该订单的取书提醒
关闭可选提醒|关闭到期提醒后触发到期前任务|系统不生成该类可选通知
重新开启提醒|重新订阅到期提醒并进入提醒时间窗|读者收到一次到期提醒
阅读通知后更新未读数|点开一条未读预约消息|该消息标记为已读，角标减少一条
通知跳转订单详情|点击取书通知中的查看预约|打开与通知编号相同的预约详情
重复事件的通知去重|重复投递同一备书完成事件|通知中心仅新增一条取书消息
旧通知关联订单已失效|点击已过期订单的取书通知|页面展示过期状态且取书码不可使用
""",
    ),
    (
        "个人预约",
        "读者名下同时存在待备书、待取书和已取消的预约订单。",
        """
查看全部有效预约|进入我的预约并选择进行中|仅列出待备书和待取书订单
按待取书状态筛选|将状态切换为待取书|结果仅包含可领取的预约
按分馆筛选预约|选择中心馆作为筛选条件|所有结果的取书馆均为中心馆
按书名搜索预约|在预约列表输入完整书名|只展示书名匹配的预约
按预约时间倒序排列|切换为最新预约优先|时间较新的记录位于列表顶部
按截止时间排序|选择最早到期优先|截止时间最早的待取书记录排在首位
预约列表翻页|在超过一页的订单列表点击下一页|页码增加一，首条记录与上一页不同
查看历史预约|切换到历史记录页签|已取消的订单出现且保留原始编号
空状态引导|用没有预约的读者账号打开列表|出现暂无预约提示和查找图书入口
跨端同步预约状态|在另一设备取消预约后刷新列表|当前设备上对应记录变为已取消
""",
    ),
    (
        "借阅资格",
        "系统已设置借阅证有效期、可预约数量与读者类型规则。",
        """
普通读者资格核对|使用有效普通读者证进入预约确认页|页面显示普通读者对应的剩余额度
教师读者额度|使用教师账号查看预约资格|展示教师读者类型对应的可预约数量
挂失证件限制|挂失借阅证后进入预约页|显示挂失提示，提交按钮不可用
解除挂失后恢复资格|解除挂失并重新登录|可再次进入预约确认页
欠费超过限制|将欠费设为超过限制后提交预约|提示先缴清费用，预约未创建
缴费后恢复预约|完成欠费缴纳后重新检查资格|欠费限制提示消失并允许预约
未归还逾期图书|将借阅中的图书设为逾期再预约|页面提示归还逾期图书后再预约
归还逾期图书|归还逾期副本并重新查看资格|逾期限制解除，剩余额度可用
访客账号预约限制|以访客身份点击预约|页面提示绑定借阅证后再操作
切换读者账号|退出当前登录后换用另一账号|资格信息展示当前账号而非原账号的额度
""",
    ),
    (
        "馆员管理",
        "馆员已登录中心馆工作台，存在待处理的预约单。",
        """
按预约编号查单|在管理台输入完整预约编号|列表仅展示该编号对应的预约
按取书日期筛选|选择今天作为取书日期|列表仅包含今天应取书的订单
处理待备书订单|扫描订单对应副本并点击完成备书|订单转为待取书且出现备书完成时间
拣书时发现副本损坏|将目标副本标记为损坏并记录原因|损坏副本退出可预约库存
更换备书副本|为预约单改绑另一个同书目可用副本|订单关联新条码，原副本解除占用
处理超时未取书订单|执行一次过期预约清理任务|到期未取的订单转为已过期
批量打印取书清单|选择两条待取书订单后打印预览|预览仅包含选中两条记录的预约编号
导出分馆当日预约|按中心馆及当日日期筛选后导出|导出表格仅包含当前筛选范围的记录
查看订单操作日志|完成一次备书和一次取消后查看日志|两条操作按时间记录并标注操作人员
限制跨馆处理|在中心馆管理台打开东馆专属订单|页面显示只读信息且无法修改订单状态
""",
    ),
]


def case(number, module, precondition, title, action, expected):
    return {
        "title": f"LIB-{number:03d} {title}",
        "module": module,
        "priority": "P1",
        "case_type": "功能",
        "tags": [module],
        "preconditions": [precondition],
        "test_point": f"{title}时，{expected}。",
        "steps": [{"action": action, "expected": expected, "evidence_ids": ["REQ-1"]}],
    }


def catalog():
    cases = []
    for module, precondition, scenarios in MODULES:
        rows = scenarios.strip().splitlines()
        assert len(rows) == 10
        for row in rows:
            cases.append(case(len(cases) + 1, module, precondition, *row.split("|")))
    assert len(cases) == 100
    return cases


CASES = catalog()
MARKER = re.compile(r"LIB-\d{3}")


def answer(text, effect="prepare", *, clarify=False):
    return message(
        kind="clarify" if clarify else "action",
        effect="none" if clarify else effect,
        message=text,
        receipt_ids=[],
    )


def output(item):
    raw = item["output"]
    return json.loads(raw[0]["text"] if isinstance(raw, list) else raw)


def response_item(items):
    prompt = [item["content"] for item in items if item.get("role") == "user"][-1]
    if isinstance(prompt, list):
        prompt = prompt[-1]["text"]
    envelope = json.loads(prompt.split("the latest user turn is the request):\n")[-1])
    request = envelope[-1]["content"]
    context = next(
        json.loads(item["content"])
        for item in reversed(envelope)
        if item["role"] == "developer"
    )
    version = context["selection_version"]
    count = context.get("selected_count", 0)
    history = [output(item) for item in items if item["type"] == "function_call_output"]
    if history and (problem := history[-1].get("error_code")):
        return answer(f"操作未完成，请核对本轮范围与版本（{problem}）。", clarify=True)

    batch = re.search(r"第\s*([1-5一二三四五])\s*批", request)
    if batch and "生成" in request:
        number = (
            "一二三四五".index(batch[1]) + 1
            if not batch[1].isdigit()
            else int(batch[1])
        )
        if not history:
            return call("load_workbench_skill", skill_id="generate_cases")
        if len(history) == 1:
            if history[0].get("skill_id") != "generate_cases" or not history[0].get(
                "_receipt"
            ):
                return answer("未取得生成指引，请重试本批。", clarify=True)
            if number == 1:
                # Keep the real skill receipt visible during the first recorded turn.
                time.sleep(0.8)
            start = 20 * (number - 1)
            return call(
                "stage_case_drafts", cases=CASES[start : start + 20], review_notes=[]
            )
        return answer(f"第 {number} 批草稿已生成，请审阅。")
    if "清空" in request and "选" in request:
        if not history:
            return call(
                "select_assets", base_version=version, sources=[], action="clear"
            )
        return answer("已清空工作区选择。")

    ids = list(dict.fromkeys(MARKER.findall(request)))
    if not ids:
        ids = [row["title"][:7] for row in CASES if row["title"][8:] in request]
    formal = "正式" in request
    query = "query_assets" if formal else "query_candidates"
    if len(ids) > 10:
        return answer("本场景每次最多点名十条用例。", clarify=True)
    if len(history) < len(ids):
        return call(query, scope="current_collection", search=ids[len(history)])
    if not ids and not history:
        if not count and "查询" not in request:
            return answer("请指定用例标题或编号。", clarify=True)
        return call(query, scope="selection" if count else "current_collection")
    reads = history[: len(ids) or 1]
    rows = [row for result in reads for row in result.get("cases", [])]
    if "查询" in request or "查找" in request:
        return answer(f"已查询到 {len(rows)} 条用例。", "read")
    if not rows or any(row.get("snapshot_truncated") for row in rows):
        return answer("没有读到完整的目标用例，请核对编号。", clarify=True)
    if ids:
        if len(rows) != len(ids) or any(
            not row["snapshot"]["title"].startswith(key + " ")
            for row, key in zip(rows, ids, strict=True)
        ):
            return answer("用例编号不唯一，未修改任何记录。", clarify=True)
    elif len(rows) != count:
        return answer("所选范围与实际读取到的用例不一致。", clarify=True)
    sources = [{"ref": row["ref"], "version": row["version"]} for row in rows]
    if ids and len(history) == len(ids):
        return call("select_assets", base_version=version, sources=sources)
    if ids and ("改选" in request or "选中" in request):
        return answer(f"已在工作区选中 {len(rows)} 条用例。")
    if len(history) > len(reads) + int(bool(ids)):
        return answer("本次变更已准备好，请在工作区审阅。")

    if "参考" in request:
        extra = case(
            101,
            "图书检索",
            "馆藏中有带中英文对照书名的版本。",
            "使用中英文混合书名检索",
            "在检索框输入“小王子 Little Prince”并提交",
            "结果显示对应的中英文对照版书目，书名与语种同时可见",
        )
        return call("stage_case_drafts", cases=[extra], review_notes=[], reference=True)
    if formal or "删除" in request:
        delete = "删除" in request
        base = history[-1]["selection"]["version"] if ids else version
        return call(
            "prepare_delete" if delete else "prepare_rewrite",
            base_version=base,
            sources=sources,
            plan={
                "steps": ["准备审阅"],
                "plan_actions": ["CASE_DELETE" if delete else "CASE_MODIFY"],
            },
        )

    regenerate = "重新生成" in request
    edits = []
    for row in rows:
        edit = {"ref": row["ref"], "version": int(row["version"])}
        if regenerate:
            steps = [
                {"action": step["action"], "expected": step["expected"]}
                for step in row["snapshot"]["steps"]
            ]
            steps.append(
                {
                    "action": "刷新当前页面并重新查看结果",
                    "expected": "刷新后结果保持不变：" + steps[0]["expected"],
                    "evidence_ids": ["REQ-1"],
                }
            )
            edit["steps"] = steps
        elif "标签" in request and "核心回归" in request:
            edit["tags"] = ["核心回归"]
        elif priority := re.search(r"P[012]", request):
            edit["priority"] = priority[0]
        else:
            return answer("请明确需要改写的字段。", clarify=True)
        edits.append(edit)
    return call(
        "revise_case_drafts",
        mode="regenerate" if regenerate else "rewrite",
        edits=edits,
    )


class LibraryHandler(Handler):
    def do_POST(self):
        if self.path.split("?")[0] != "/v1/responses":
            return self.send_error(404)
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        self.respond("text/event-stream", stream(response_item(request["input"])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=61323)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), LibraryHandler) as server:
        server.serve_forever()
