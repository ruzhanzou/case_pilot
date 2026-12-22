"""Paged inventory shared by unbound conversations and scoped API clients."""

import re
from typing import Literal
from unicodedata import normalize
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Text, cast, func, or_, select

from casepilot_api.models import (
    CaseCollection,
    CollectionCaseMembership,
    ExecutionRecord,
    ExecutionRun,
    ExecutionRunAssignee,
    Playlist,
    PlaylistCaseMembership,
    TestCase,
    TestCaseRevision,
)
from casepilot_api.workbench_selection import authorize

CatalogKind = Literal["cases", "collections", "playlists", "tasks"]
LABELS = {
    "cases": "正式用例",
    "collections": "用例集",
    "playlists": "Playlist",
    "tasks": "执行任务",
}


class CatalogQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: CatalogKind
    search: str = Field(default="", max_length=200)
    offset: int = Field(default=0, ge=0, le=2_147_483_647)
    limit: int = Field(default=5, ge=1, le=25)


def catalog_available(conversation, payload=None) -> bool:
    """Inventory never broadens a bound, selected or explicitly scoped request."""
    if conversation is None or getattr(conversation, "collection_id", None) is not None:
        return False
    context = getattr(conversation, "context", None) or {}
    if (
        context.get("workbench_selection") is not None
        or context.get("selected_targets")
        or context.get("selected_case_id")
    ):
        return False
    return payload is None or not (
        payload.workbench_action
        or payload.target_scope != "inferred"
        or payload.scope != "current"
        or payload.targets
        or payload.target_case_ids
        or payload.target_candidate_snapshots
        or payload.source_collection_ids
        or payload.source_operation_id
        or payload.reuse_destination
    )


# Only short, unambiguous lookups take this path. Contextual references, named
# collection work, attachments and composite requests keep their normal routing.
_OBJECT = re.compile(
    r"(?P<collections>(?:测试)?用例集(?:合)?|集合|(?<![a-z])(?:case\s+)?collections?(?![a-z]))"
    r"|(?P<playlists>执行清单|播放列表|(?<![a-z])play\s*lists?(?![a-z]))"
    r"|(?P<tasks>(?:执行|测试)?任务|(?<![a-z])(?:execut(?:e|ion)\s+)?(?:tasks?|runs?)(?![a-z]))"
    r"|(?P<cases>(?:测试)?用例(?:资产|库)?|(?<![a-z])(?:test\s*)?cases?(?:\s+assets?)?(?![a-z-]))",
    re.I,
)
_READ = re.compile(
    r"查询到?|查找|查一?下|查到|找一下|找出|搜索|搜一下|检索|看看|查看|^查|^搜|看一下|看下|显示|展示|列出|列一下|"
    r"有哪些|有没有|有?多少(?:个|条)?|有几(?:个|条)|统计|所有|全部|列表|清单|有什么|"
    r"(?<![a-z])(?:list|find|search|query|show|display|count|all|how many|what are)(?![a-z])",
    re.I,
)
_OTHER = re.compile(
    r"创建|新建|生成|添加|增加|新增|写入|修改|改为|改成|更新|重写|改写|删除|移除|(?<!已)取消|运行|启动|"
    r"评审|检查|分析|补充|补齐|复用|导出|导入|打开|切换|选中|所选|候选|草稿|知识库|如何|怎么|"
    r"执行(?!任务|清单)|发起|分派|调整|打标签|关联|移动|复制|设为|标记|上一个|之前的|刚才|这些|上述|"
    r"为什么|什么是|是什么|能否|是否支持|不要|排除|参考|选用|拼装|组建|组成|当前集合|本集合|(?<!空间)(?:中|里)的.*用例|"
    r"(?:开始|跑一下)\s*(?:这个|指定|所有|该)?\s*playlist|"
    r"\b(?:create|add|generate|write|update|edit|change|modify|delete|remove|start|"
    r"run (?:the|all)|tag|assign|"
    r"review|analyze|export|import|select|selected|drafts?|current collection|how to|what is)\b",
    re.I,
)


def catalog_request(content: str) -> list[CatalogQuery]:
    """Recognize inventory questions without guessing a write or expanding a selection."""
    text = normalize("NFKC", content).strip()
    if len(text) > 240 or _OTHER.search(text) or re.search(r"[;\n]", text):
        return []
    quoted = re.findall(r'["“「]([^"”」]+)["”」]', text)
    if len(quoted) == 1:
        text = text.replace(quoted[0], "", 1)
    identifier = re.fullmatch(
        r"(?:请|帮我)?(?:查询|搜索|查找|查看)?\s*((?:CP|CASE|AUTH)-[a-z0-9-]{1,100})[。?]?",
        text,
        re.I,
    )
    if identifier:
        return [CatalogQuery(kind="cases", search=identifier[1])]
    kinds = list(dict.fromkeys(match.lastgroup for match in _OBJECT.finditer(text)))
    if not kinds:
        if re.fullmatch(
            r"(?:(?:查询|查看|列出)?(?:当前)?(?:空间|全部|所有)资产|(?:查询|查看|列出)资产|"
            r"(?:show|list|find|search) (?:all )?(?:workspace )?assets)[。?]?",
            text,
            re.I,
        ):
            return [CatalogQuery(kind=kind) for kind in LABELS]
        return []
    elif not _READ.search(text) and not _OBJECT.fullmatch(text):
        return []
    remainder = _READ.sub(" ", _OBJECT.sub(" ", text))
    if kinds == ["tasks"]:
        remainder = re.sub(r"分配给我(?:的)?|我的|assigned to me", " 我的 ", remainder, flags=re.I)
    remainder = re.sub(
        r"请帮我|帮我|给我|我想|请|一下|(?:当前|整个|本)?(?:工作)?空间(?:中|里|内|下)?|目前|现在|还有|以及|现有|已有|"
        r"匹配|包含|关键词|关键字|名称为|标题为|相关|优先级(?:为|是)?|最近的?|正式|总共|一共|"
        r"(?<![a-z])(?:the|me|in|this|current|my workspace|workspace|space|for|with|"
        r"named|matching|and|"
        r"available|existing|recent|priority|of)(?![a-z])",
        " ",
        remainder,
        flags=re.I,
    )
    terms = re.split(r'[\s,、。?!:，/"“”「」]+', remainder.strip(". "))
    terms = [
        word.removeprefix("的").removesuffix("的") if word != "我的" else word
        for word in terms
        if word not in {"与", "和", "及", "等", "里", "内", "中", "吗", "呢", "有"}
    ]
    if len(quoted) == 1:
        terms.append(quoted[0])
    search = " ".join(filter(None, terms))
    # "show cases in playlist X" is a relationship query, not two independent
    # searches. Keep these and references to prior results with the assistant.
    if len(kinds) > 1 and (search or re.search(r"(?:集|集合|任务|playlist)的", text, re.I)):
        return []
    if len(search) > 200 or len(search.split()) > 12:
        return []
    return [CatalogQuery(kind=kind, search=search) for kind in kinds]


def _matches(term, *columns):
    return or_(*(col.icontains(term, autoescape=True) for col in columns))


def _case_rows(space_id, terms, collection_id=None):
    rev = TestCaseRevision
    member = CollectionCaseMembership
    # A shared case has one row, with a deterministic, live parent for its deep link.
    parents = (
        select(
            member.test_case_id,
            CaseCollection.id.label("collection_id"),
            CaseCollection.name.label("collection_name"),
        )
        .join(CaseCollection, CaseCollection.id == member.collection_id)
        .where(CaseCollection.space_id == space_id, CaseCollection.deleted_at.is_(None))
    )
    if collection_id is not None:
        parents = parents.where(member.collection_id == collection_id)
    parent = (
        parents.distinct(member.test_case_id)
        .order_by(member.test_case_id, member.created_at.desc(), member.id)
        .subquery()
    )
    query = (
        select(
            TestCase.id,
            TestCase.case_key,
            rev.title,
            rev.priority,
            rev.revision_number,
            func.left(rev.module, 120).label("module"),
            parent.c.collection_id,
            parent.c.collection_name,
        )
        .join(rev, rev.id == TestCase.current_revision_id)
        .join(parent, parent.c.test_case_id == TestCase.id)
        .where(
            TestCase.space_id == space_id,
            TestCase.deleted_at.is_(None),
            rev.test_case_id == TestCase.id,
        )
    )
    for term in terms:
        if re.fullmatch("p[0-3]", term, re.I):
            query = query.where(rev.priority == term.upper())
        else:
            named = parents.with_only_columns(member.test_case_id).where(
                _matches(term, CaseCollection.name, cast(CaseCollection.custom_fields, Text))
            )
            query = query.where(
                or_(
                    _matches(
                        term,
                        TestCase.case_key,
                        cast(TestCase.id, Text),
                        rev.management_search_text,
                        rev.description,
                        cast(TestCase.import_fields, Text),
                    ),
                    TestCase.id.in_(named),
                )
            )
    return query.order_by(rev.created_at.desc(), TestCase.id)


def _group_rows(space_id, kind, terms):
    if kind == "collections":
        group, member = CaseCollection, CollectionCaseMembership
        owner = member.collection_id
        columns = [group.name, group.description, cast(group.custom_fields, Text)]
        order = group.created_at
    else:
        group, member = Playlist, PlaylistCaseMembership
        owner = member.playlist_id
        columns = [group.name]
        order = group.updated_at
    count = (
        select(func.count())
        .select_from(member)
        .join(TestCase, TestCase.id == member.test_case_id)
        .where(
            owner == group.id,
            TestCase.space_id == space_id,
            TestCase.deleted_at.is_(None),
            TestCase.current_revision_id.is_not(None),
        )
        .correlate(group)
        .scalar_subquery()
    )
    return (
        select(group.id, group.name.label("title"), count.label("case_count"))
        .where(
            group.space_id == space_id,
            group.deleted_at.is_(None),
            *(_matches(term, *columns, cast(group.id, Text)) for term in terms),
        )
        .order_by(order.desc(), group.id)
    )


def _task_rows(space_id, account_id, terms):
    run = ExecutionRun
    query = select(
        run.id,
        run.status,
        run.source_name,
        func.left(run.description, 200).label("title"),
    ).where(run.space_id == space_id)
    statuses = {
        "进行中": "active",
        "未完成": "active",
        "已完成": "completed",
        "已取消": "aborted",
        "已终止": "aborted",
    }
    for term in terms:
        value = statuses.get(term, term.lower())
        if value in {"active", "completed", "aborted"}:
            query = query.where(run.status == value)
        elif value in {"我的", "分配给我", "my"}:
            query = query.where(
                run.id.in_(
                    select(ExecutionRunAssignee.run_id).where(
                        ExecutionRunAssignee.account_id == account_id
                    )
                )
            )
        else:
            query = query.where(
                _matches(term, run.description, run.source_name, cast(run.id, Text))
            )
    return query.order_by(run.created_at.desc(), run.id)


def read_catalog(db, account, conversation, query: CatalogQuery) -> dict:
    authorize(db, account, conversation)
    if not catalog_available(conversation):
        raise HTTPException(409, "workbench_scope_changed")
    return authorized_catalog(
        db, space_id=conversation.space_id, account_id=account.id, query=query
    )


def authorized_catalog(
    db, *, space_id: UUID, account_id: UUID, query: CatalogQuery, collection_id: UUID | None = None
) -> dict:
    """Caller passes the verified space and account, never a client-selected space."""
    terms = query.search.strip().split()
    if "\x00" in query.search:
        raise HTTPException(422, "invalid_search")
    if len(terms) > 12:
        raise HTTPException(422, "too_many_search_terms")
    if query.kind == "cases":
        statement = _case_rows(space_id, terms, collection_id)
    elif query.kind == "tasks":
        statement = _task_rows(space_id, account_id, terms)
    else:
        statement = _group_rows(space_id, query.kind, terms)
    total = db.scalar(select(func.count()).select_from(statement.order_by(None).subquery()))
    page = statement.offset(query.offset).limit(query.limit)
    rows = [dict(row) for row in db.execute(page).mappings()]
    if query.kind == "tasks" and rows:
        record = ExecutionRecord
        counts = {row["id"]: {} for row in rows}
        for run_id, status, count in db.execute(
            select(record.run_id, record.status, func.count())
            .where(record.run_id.in_(counts))
            .group_by(record.run_id, record.status)
        ):
            counts[run_id][status.value] = count
        for row in rows:
            row["counts"] = counts[row["id"]]
            row["case_count"] = sum(row["counts"].values())
    for row in rows:
        row["id"] = str(row["id"])
        if "collection_id" in row:
            row["collection_id"] = str(row["collection_id"])
    return {
        **query.model_dump(),
        "items": rows,
        "total": total,
        "has_more": query.offset + len(rows) < total,
    }
