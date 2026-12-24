"""Loopback-only Responses fixture for the synthetic workbench Playwright scenarios.

Point a disposable CODEX_HOME at this server. Only the inference responses are scripted.
The App Server, tool arguments, receipts, document IDs and draft versions are real.
"""

import argparse
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4


def call(name, /, **arguments):
    return {
        "type": "function_call",
        "name": name,
        "arguments": json.dumps(arguments),
        "call_id": "call_" + uuid4().hex,
    }


def message(**fields):
    return {
        "type": "message",
        "role": "assistant",
        "phase": "final_answer",
        "content": [
            {"type": "output_text", "text": json.dumps(fields, ensure_ascii=False)}
        ],
    }


def review(inputs):
    answered = bool(inputs["answers"])
    facts = ["现场发言命中主题时只提醒一次。"]
    if answered:
        facts.append("只有音箱回放时不触发提醒。")
    return message(
        scope="会议中的主题提醒",
        details=[
            {"field": "utterance", "text": "火车换乘", "source": "goal"},
            {"field": "expected", "text": "现场发言仅提醒一次", "source": "goal"},
        ],
        verified_scope="现场主题提醒" if answered else "",
        gaps=[] if answered else [{
            "key": "replay", "priority": "blocking", "description": "外置音箱回放规则",
            "conflict": False,
        }],
        options=[] if answered else ["触发提醒", "不触发提醒"],
        fact_sources=["goal", "answer:1"] if answered else ["goal"],
        constraint_sources=["goal"],
        facts=facts,
        constraints=["已开启主题提醒，已配置主题「火车换乘」。"],
        exclusions=[],
        assumptions=[],
        question="" if answered else "只有外置音箱回放同一句话时，是否也要触发提醒？",
        query="" if answered else "主题提醒 回放规则",
    )


def examples(evidence):
    def case(title, action, expected):
        return {
            "title": title,
            "module": "会议 / 主题提醒",
            "priority": "P1",
            "case_type": "功能",
            "tags": ["主题提醒"],
            "preconditions": [
                "已开启主题提醒并配置主题「火车换乘」",
                "会议中暂无该主题的提醒记录",
            ],
            "steps": [
                {
                    "action": action,
                    "expected": expected,
                    "evidence_ids": ["REQ-1", evidence],
                }
            ],
        }

    return [
        case(
            "现场发言命中主题仅提醒一次",
            "会议中，一位参会者在现场说一次「火车换乘」，无人播放录音。",
            "主题提醒列表新增一条「火车换乘」记录，无重复提醒。",
        ),
        case(
            "外置音箱单独回放不触发主题提醒",
            "所有人保持安静，仅用外置音箱播放一遍同一句「火车换乘」录音。",
            "主题提醒列表没有新增「火车换乘」记录。",
        ),
    ]


def scenario(prompt):
    # The envelope includes earlier turns. Only the latest request can trigger a revision.
    request = re.split(r'"role"\s*:\s*"user"', prompt)[-1]
    if "规划验证" in request:
        return "plan"
    if "将第一个测试点升为 P0" in request:
        return "revise_point"
    if "select_collection" in request and "「" in request:
        return "switch"
    if "不必调用工具" in request:
        return "acknowledge"
    actions = re.findall(r'"requested_action"\s*:\s*"(\w+)"', prompt)
    if actions:
        return actions[-1]
    if "原位重新生成所选草稿" in request:
        return "regenerate"
    if any(text in request for text in (
        "标题中注明版本", "只修改所选草稿的标题", "将所选草稿标题改为短句",
    )):
        return "rewrite"
    if "重放回归人工执行" in request:
        return "task"
    if "重放回归清单" in request:
        return "playlist"
    return "default"


def response_item(items):
    # Native thread resume includes earlier calls and receipts. Only count
    # tool interactions following the current user request.
    start = max(index for index, item in enumerate(items) if item.get("role") == "user")
    items = items[start:]
    prompt = items[0]["content"]
    if isinstance(prompt, list):
        prompt = prompt[-1]["text"]
    if prompt.startswith("You are performing a CONTEXT CHECKPOINT COMPACTION"):
        return message(summary="工作台已处理前序请求，下轮请重新核对当前集合、候选版本和引用。")
    if "Context builder" in prompt:
        return review(json.loads(prompt.split("Input data:")[-1]))

    action = scenario(prompt)
    count = sum(i["type"] == "function_call" for i in items)
    outputs = [i["output"] for i in items if i["type"] == "function_call_output"]

    def decoded(output):
        return json.loads(output[0]["text"] if isinstance(output, list) else output)

    data = decoded(outputs[-1]) if outputs else {}
    effect = "read" if action in {"search", "coverage", "plan"} else "prepare"
    final = message(
        kind="action", effect=effect, message="已完成本轮请求", receipt_ids=[]
    )
    if data.get("error_code"):
        return final
    if action == "acknowledge":
        return message(kind="answer", effect="none", message="已收到", receipt_ids=[])

    # Keep intermediate steps on screen long enough for the live timeline assertions.
    if action == "plan":
        time.sleep(0.65)
        if count == 0:
            return call("outline_work", plan=["search", "review"])
        if count == 1:
            return call("load_workbench_skill", skill_id="inspect_reuse")
        if count == 2:
            return call("query_assets", scope="current_collection")
        return final
    if action == "default":
        time.sleep(1.2)

    reference = action == "reference"
    step = {
        "action": "播放背景音乐" if reference else "重放录音",
        "expected": "不出现提醒",
        "evidence_ids": ["REQ-1"],
    }
    draft = {
        "title": "静音播放" if reference else "录音回放",
        "module": "提醒",
        "priority": "P1",
        "case_type": "功能",
        "tags": [],
        "preconditions": [],
        "steps": [step],
    }
    if action == "switch":
        target = re.findall(r"「([^」]+)」", prompt)[-1]
        if count == 0:
            return call("query_collections", search=target)
        if count == 1:
            return call("get_workspace_context")
        if count == 2:
            collection, = decoded(outputs[0])["collections"]
            return call(
                "select_collection", collection_id=collection["id"],
                base_version=data["selection_version"], selection_policy="clear",
            )
        if count == 3 and "调用 stage_case_drafts" in prompt:
            draft["title"] = "外置音箱重放不触发主题提醒"
            step["action"] = "仅通过外置音箱重放录音"
            return call("stage_case_drafts", cases=[draft], review_notes=[])
        return final
    if count == 0:
        if action == "revise_point":
            return call("read_test_points", limit=1)
        if action in {"regenerate", "rewrite"}:
            return call("query_candidates", scope="selection")
        if action == "reference_excel":
            return call("read_attachment_evidence")
        if action in {"fill_gaps", "generate"}:
            options = {"gap_ids": ["G2"]} if action == "fill_gaps" else {}
            return call("stage_case_drafts", cases=[draft], review_notes=[], **options)
        if action == "task":
            return call("query_playlists")
        return call("query_assets", scope="current_collection")
    if count != 1:
        return final
    if action == "revise_point":
        return call(
            "update_test_points",
            base_version=data["version"],
            edits=[{
                "id": data["points"][0]["id"], "risk": "P0",
                "expected": "重放结束后 30 秒内不出现提醒",
            }],
        )
    if action == "reference_excel":
        cases = examples(data["excerpts"][0]["evidence_id"])
        return call("stage_case_drafts", cases=cases, review_notes=[])
    if action == "coverage":
        return call(
            "analyze_coverage",
            points=[
                {
                    "point": "现场发言",
                    "status": "covered",
                    "reason": "已验证提醒",
                    "refs": [data["cases"][0]["ref"]],
                },
                {
                    "point": "录音播放",
                    "status": "missing",
                    "reason": "回放不应提醒",
                    "refs": [],
                },
            ],
        )
    if action == "playlist":
        row = data["cases"][0]
        return call(
            "prepare_playlist",
            name="重放回归清单",
            cases=[
                {
                    "case_id": row["ref"].removeprefix("asset:"),
                    "revision_id": row["version"],
                }
            ],
        )
    if action == "task":
        return call(
            "prepare_execute_task",
            description="重放回归人工执行",
            playlist_id=data["playlists"][0]["id"],
        )
    if action in {"regenerate", "rewrite"}:
        rows = data.get("cases", [])
        if len(rows) != 1 or rows[0].get("snapshot_truncated"):
            return message(
                kind="clarify", effect="read", message="请指定一条完整的候选用例", receipt_ids=[]
            )
        row = rows[0]
        version = int(row["version"])
        edit = {
            "ref": row["ref"],
            "version": version,
            "title": f"第{version + 1}版回放",
        }
        if action == "regenerate":
            edit["steps"] = [{**step, "action": "连续播放两次"}]
        return call("revise_case_drafts", mode=action, edits=[edit])
    if action in {"reference", "default"}:
        return call(
            "stage_case_drafts", cases=[draft], review_notes=[], reference=reference
        )
    return final


def stream(item):
    item.update(id="item_" + uuid4().hex, status="completed")
    rid = "resp_" + uuid4().hex
    events = [
        {
            "type": "response.created",
            "response": {"id": rid, "status": "in_progress", "output": []},
        },
        {"type": "response.output_item.done", "output_index": 0, "item": item},
        {
            "type": "response.completed",
            "response": {
                "id": rid,
                "status": "completed",
                "output": [item],
                "usage": {
                    "input_tokens": 100,
                    "output_tokens": 10,
                    "total_tokens": 110,
                },
            },
        },
    ]
    return b"".join(
        b"data: " + json.dumps(event).encode() + b"\n\n" for event in events
    )


class Handler(BaseHTTPRequestHandler):
    def respond(self, content_type, body):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.respond("application/json", b'{"models":[]}')

    def do_POST(self):
        if self.path.split("?")[0] != "/v1/responses":
            return self.send_error(404)
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        self.respond("text/event-stream", stream(response_item(request["input"])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=55949)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.serve_forever()
