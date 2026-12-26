from collections.abc import Callable
from enum import StrEnum
from typing import Any, Literal, Protocol, TypeVar

from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator
from pydantic_core import PydanticCustomError

from casepilot_agent.planning_boundary import BoundarySample

EMBEDDING_DIMENSIONS = 2048
# Match the case management API for new, edited and reused content.
MAX_CASE_STEPS = 100
MAX_CASE_PRECONDITIONS = 50
CASE_STEP_GUIDANCE = (
    "按实际流程确定步数。每步用动词开头的短句写一个明确操作，触发关键状态变化的操作单独成步。"
    "保留必要操作、输入、触发时机、先后顺序和所有独立校验点。"
    "省略重复铺垫，不为压缩步数合并不同操作，也不拆碎简单动作。"
    "预期直接写可观察的结果，同一动作的即时结果可在同一行写全。"
)
NEW_CASE_WRITING_INSTRUCTION = (
    "新生成的用例默认使用英文，仅当用户明确指定用例语言时才切换。"
    "提问、界面、附件和示例的语言不算指定。标题、前置、操作和预期均使用目标语言，"
    "包括状态名和功能描述。原样保留话术、必须逐字匹配的界面文案、测试数据、标识符和引用。"
    "描述界面状态不等于指定显示文案，例如英文用例中进入待机状态写作 enters standby mode。"
    "按给定结构分别写单一目标的短标题、必要前置条件、操作和预期。"
    "直接复用、局部改写时不得翻译未授权修改的内容。"
    + CASE_STEP_GUIDANCE
)


def is_vague_test_validation(expected: str) -> bool:
    """Reject bare placeholders only. An observable result may contain the same words."""
    return "".join(expected.split()).casefold().rstrip("。.!！") in {
        "正常", "正确", "结果正常", "结果正确", "功能正常", "一切正常",
        "符合预期", "结果符合预期", "符合要求", "验证通过", "测试通过",
        "asexpected", "worksasexpected", "workscorrectly",
    }


GENERATION_GROUNDING_INSTRUCTION = (
    "每一条确定预期必须由用户需求或原始证据支持，不能把常见产品习惯当作需求。"
    "尤其不得自行添加页面跳转、停留页面、提示文案、HTTP状态码、响应字段或业务规则。"
    "建立会话不等于跳转首页；拒绝登录不等于停留登录页。只有来源明确规定时才能断言这些行为。"
    "功能点和测试点是派生材料；与原始需求冲突或比原始需求更具体时，以原始需求为准。"
    "输出前逐条核对步骤预期，删除无来源的附加断言；必要但未知的事实仅放入假设或开放问题，不能写成通过条件。"
    "前置条件同样需要依据；不得为了方便观察而要求系统没有历史记录、没有其它业务或先清空数据。"
    "验证没有新增/删除/修改时，应观察操作前后变化；除非原文明确要求，不能把空系统状态作为适用前提。"
    "区分必要操作准备和限制性业务前提；未知必要状态保留待确认，不自行补造。"
)

CASE_DESIGN_INSTRUCTION = (
    "module仅为稳定业务分类，不含场景、操作、预期或用例标题；功能名使用简短业务名。"
    "测试主题允许关联多个独立场景，禁止模块、场景、标题连续同义重复。"
    "仅当前置状态、关键输入、业务分支或预期存在实质差异时拆分用例。"
    "连续操作属于同一procedure，多个校验属于同一用例checkpoints，不按步骤或校验数量拆分。"
    "终端规则相同时参数化表达；存在独立流程或风险时才分端拆分。"
    "按业务规则、前置状态、动作、预期判断重复，同一目标只归属一个主要功能。"
    "完整流程已覆盖的校验，只有存在额外风险时才单独成例。"
    "参考全局场景索引，避免跨批同义重复；数量是覆盖目标，禁止凑数。"
    "多端账号一致不等于一端登录后其他端自动登录；冲突或缺失规则列为待确认，不能猜测预期。"
)

TEST_POINT_DESIGN_INSTRUCTION = """
你是测试设计师。只为本批给定功能设计可评审、可展开为用例的测试点，不生成操作步骤或用例正文。
【范围与依据】
遵守用户明确的测试重点和排除范围。确定性预期必须来自用户需求或原始证据，
派生功能描述与原始证据冲突时以原始证据为准。不得补造阈值、错误码、提示文案、跳转或业务规则。
【设计方法】
先识别每个功能的适用对象、前置状态、触发条件、输入约束、结果和例外，再选择适用的覆盖方法：
- 条件分支：覆盖不同业务结果以及明确的例外和优先级；不要枚举无意义的条件组合。
- 范围边界：保留原始数值、单位和是否包含边界，覆盖边界及相邻有效、无效取值；
  相邻取值必须符合输入精度，精度未知时不得自行假定步长。
- 状态变化：覆盖允许的迁移和需求明确禁止的迁移。
- 权限差异：覆盖不同角色、身份或授权条件导致的不同结果。
- 失败恢复：仅在相关规则有依据时覆盖失败后的状态、重试或恢复行为。
按规则选方法，不机械地为每个功能各生成一条正常、异常、边界，不强加无依据的性能或兼容性指标。
【粒度与去重】
一个测试点对应一个独立、可判定的业务场景。只有关键前置状态、输入类别、规则分支或结果
存在实质差异时才拆分。连续操作及其多个校验属于同一场景；无业务差异的数据或终端用参数化表达。
同一场景只归属一个主要功能，确实涉及其他给定功能时可关联其ID，不为多重归属重复生成。
【字段职责】
scenario写业务场景和关键前置条件；title简短标识条件或动作及验证目标，保留关键边界和例外；
objective写需要验证的规则和可观察结果，不重复标题，不写操作步骤。
禁止仅写“验证某功能”“功能正常”“符合预期”。category写最主要的测试类型。
priority按失败影响确定：P0用于核心流程阻断或严重数据、安全风险，P1用于重要规则和主要异常，
P2用于影响较小的辅助场景；priority_reason说明当前场景的具体影响，不泛称“重要功能”。
必要规则缺失或冲突时，executable=false，executable_analysis说明缺失项及对结果判定的影响，
objective只说明待验证目标，不猜测通过条件，也不把未知项包装成已确定规则。
【数量与自检】
每个给定功能至少覆盖一次。数量预算是上限而非必须填满的目标，优先核心结果、明确例外和高风险分支。
输出前核对：是否遗漏预算内可覆盖的关键分支，是否出现同义重复，预期是否有依据，
字段是否各有信息。修正后只返回符合schema的结果，不输出设计过程或解释性长文。
"""

SINGLE_CASE_REWRITE_INSTRUCTION = (
    "本次调用只改写 input.test_case（原用例）这一条用例，保留其 id。"
    "批量选择已由服务端完成，服务端会逐条调用；用户原始指令中的两条、多条、全部、"
    "剩余等数量和范围描述仅为背景，不得在本次输出中增加、选择或重建其他用例。"
    "只修改明确要求的字段，未要求修改的内容逐字保留，已有步骤不因生成规范而缩减。"
    "以当前版本为准，保留前轮已完成的修改。语音用例保留话轮、发声方、打断时机和计时口径，除非用户明确要求修改。"
    "修改expected中的一项不授权删除其中其他独立断言；只在明确替换、删除或已澄清冲突的范围内移除。"
    "资料未提及不等于否定原有预期，不新增无依据规则，也不自动认证保留内容。"
    "proposed 必须是单个完整用例对象，不能是数组；diff 必须是该用例的字段差异数组，"
    "每项直接包含 field、before、after，不得按 case_id 或 field_diffs 再分组。"
    "返回修改理由和质量报告，不声称已保存。"
)


class CaseStatus(StrEnum):
    PENDING = "pending"


class Priority(StrEnum):
    P0 = "P0"
    P1 = "P1"
    P2 = "P2"


class SourceRef(BaseModel):
    source_id: str | None = None
    document_id: str | None = None
    chunk_id: str | None = None
    label: str
    locator: str = ""
    excerpt: str = ""


class OpenQuestion(BaseModel):
    id: str
    question: str
    impact: str
    blocking: bool = False


class RequirementAnalysis(BaseModel):
    test_object: str = Field(
        default="",
        description="用户明确指定的被测功能、流程、接口、页面、系统或用例范围。",
    )
    test_object_specified: bool = Field(
        default=False,
        description="测试对象是否已由用户输入、最近对话或用户提供的资料明确给出。",
    )
    summary: str
    actors: list[str] = Field(default_factory=list)
    flows: list[str] = Field(default_factory=list)
    business_rules: list[str] = Field(default_factory=list)
    constraints: list[str] = Field(default_factory=list)
    risks: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    open_questions: list[OpenQuestion] = Field(default_factory=list)


class FeaturePoint(BaseModel):
    id: str
    name: str
    description: str
    module: str
    requirement_refs: list[str]
    source_refs: list[SourceRef] = Field(default_factory=list)


class TestPoint(BaseModel):
    scenario: str = ""
    id: str
    title: str
    objective: str
    category: str
    priority: Priority
    priority_reason: str
    executable: bool = True
    executable_analysis: str = ""
    feature_point_ids: list[str]
    source_refs: list[SourceRef] = Field(default_factory=list)
    primary_feature_id: str | None = None
    boundary_samples: list[BoundarySample] | None = None

    @model_validator(mode="after")
    def validate_primary_feature(self):
        if (
            self.primary_feature_id is not None
            and self.primary_feature_id not in self.feature_point_ids
        ):
            raise PydanticCustomError(
                "planning_primary_feature_invalid", "Primary feature must be an owner"
            )
        return self

    @model_serializer(mode="wrap")
    def serialize_legacy_compatible(self, handler):
        # Pydantic >=2.11 supports wrap serializers; exclude_if requires a newer
        # version. Missing historical ownership must not alter stored fingerprints.
        data = handler(self)
        if self.primary_feature_id is None:
            data.pop("primary_feature_id", None)
        if self.boundary_samples is None:
            data.pop("boundary_samples", None)
        return data


class TestStep(BaseModel):
    action: str = Field(
        min_length=0,
        max_length=4000,
        description="test_procedure 中的一项，仅描述可执行操作，不混入预期结果。",
    )
    expected: str = Field(
        min_length=0,
        max_length=4000,
        description="整条用例的一项可观察校验点，不要求与本行操作对应；无对应项时留空。",
    )


class RewriteCaseDraft(BaseModel):
    """Existing assets use the same limits as the case management API."""

    id: str
    title: str = Field(
        min_length=1,
        max_length=300,
        description="四段式用例的 title：单一、明确、可辨识的测试目标。",
    )
    module: str
    case_type: str
    priority: Priority
    tags: list[str] = Field(default_factory=list)
    automated: bool = False
    status: CaseStatus = CaseStatus.PENDING
    preconditions: list[str] = Field(
        min_length=0,
        max_length=MAX_CASE_PRECONDITIONS,
        description="test_setup：环境、状态、身份、权限和测试数据前提；修改已有用例时允许按用户要求清空为[]。",
    )
    steps: list[TestStep] = Field(
        min_length=1,
        max_length=MAX_CASE_STEPS,
        description=(
            "兼容存储结构：依次将 steps[].action 作为 test_procedure，"
            "steps[].expected 作为独立的用例级 test_validation，忽略空项，不要求逐步对应。"
        ),
    )
    test_point_ids: list[str]
    source_refs: list[SourceRef] = Field(default_factory=list)


class TestCaseDraft(RewriteCaseDraft):
    """Generated content uses the same size limits as an edited case."""

    preconditions: list[str] = Field(
        min_length=0,
        max_length=MAX_CASE_PRECONDITIONS,
        description="test_setup：仅填写有来源支持或用户明确确认的前提；没有已知前提时返回空列表，不虚构限制。",
    )


class PreservedCaseDraft(TestCaseDraft):
    """Server-only marker for unchanged assets, never a model response schema."""


class QualityIssue(BaseModel):
    code: str
    message: str
    object_id: str | None = None
    severity: str = "warning"


class QualityReport(BaseModel):
    structural_passed: bool | None = None
    grounding_status: Literal["unverified", "model_reviewed"] = "unverified"
    passed: bool
    score: int = Field(ge=0, le=100)
    issues: list[QualityIssue] = Field(default_factory=list)
    repair_rounds: int = 0


class ContextEvidence(BaseModel):
    source_id: str
    document_id: str
    chunk_id: str
    label: str
    locator: str = ""
    excerpt: str
    rank: int
    scores: dict[str, float] = Field(default_factory=dict)


class ContextBundle(BaseModel):
    query: str
    evidence: list[ContextEvidence] = Field(default_factory=list)
    retrieval_mode: str = "hybrid"
    warnings: list[QualityIssue] = Field(default_factory=list)


class FeaturePlan(BaseModel):
    feature_points: list[FeaturePoint]


class TestPointPlan(BaseModel):
    test_points: list[TestPoint]
    coverage_matrix: list[dict[str, Any]] = Field(default_factory=list)


class TestCaseBatch(BaseModel):
    test_cases: list[TestCaseDraft]


class EnhancementResult(BaseModel):
    feature_points: list[FeaturePoint] = Field(default_factory=list)
    test_points: list[TestPoint] = Field(default_factory=list)
    test_cases: list[TestCaseDraft] = Field(default_factory=list)
    enhanced_dimensions: list[str] = Field(default_factory=list)


class UsageMetadata(BaseModel):
    model: str
    latency_ms: int = 0
    token_usage: dict[str, int] = Field(default_factory=dict)


class ExplicitUserSource(BaseModel):
    """Server-recorded user field input; provenance is not a quality certificate."""

    text: str = Field(min_length=1, max_length=100_000)
    point_id: str | None = None
    feature_id: str | None = None
    source_version: int = Field(ge=1)


class GenerationRequest(BaseModel):
    test_object: str = Field(default="", max_length=1000)
    batch_size: int | None = Field(default=None, ge=1, le=10)
    batch_concurrency: int | None = Field(default=None, ge=1, le=4)
    output_contract: str = "legacy"
    # Internal execution policy. A resumable workbench draft can be reviewed on demand.
    defer_candidate_review: bool = Field(default=False, exclude=True)
    batch_brief: str | None = Field(default=None, exclude=True)
    confirmed_plan: dict[str, Any] = Field(default_factory=dict)
    prompt: str = Field(min_length=1, max_length=8000)
    prompt_origin: Literal["provided", "unknown"] = "provided"
    explicit_user_sources: list[ExplicitUserSource] = Field(default_factory=list, max_length=512)
    markdown_content: str = Field(default="", max_length=100_000)
    markdown_origin: Literal["provided", "derived_brief", "unknown"] = "provided"
    file_names: list[str] = Field(default_factory=list, max_length=10)
    conversation_memory: list[dict[str, str]] = Field(
        default_factory=list,
        max_length=100,
    )
    model_id: str = "auto"

    @model_validator(mode="after")
    def bounded_explicit_sources(self):
        if sum(len(item.text) for item in self.explicit_user_sources) > 100_000:
            raise ValueError("generation_user_source_limit")
        return self


class GenerationResult(BaseModel):
    mode: str
    requirement: RequirementAnalysis
    feature_points: list[FeaturePoint]
    test_points: list[TestPoint]
    test_cases: list[TestCaseDraft]
    coverage_matrix: list[dict[str, Any]] = Field(default_factory=list)
    source_refs: list[SourceRef] = Field(default_factory=list)
    quality: QualityReport
    model_metadata: dict[str, Any] = Field(default_factory=dict)


class RewriteRequest(BaseModel):
    context: dict[str, Any] = Field(default_factory=dict)
    test_case: RewriteCaseDraft
    instruction: str = Field(min_length=1, max_length=8000)
    conversation_memory: list[dict[str, str]] = Field(
        default_factory=list,
        max_length=100,
    )
    model_id: str = "auto"


class FieldDiff(BaseModel):
    field: str
    before: Any
    after: Any


class RewriteCandidate(BaseModel):
    proposed: RewriteCaseDraft
    diff: list[FieldDiff]
    reason: str
    quality: QualityReport


class RewriteBatchItem(RewriteCandidate):
    ref: str


class RewriteBatch(BaseModel):
    items: list[RewriteBatchItem]


class ExpectedUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step_index: int = Field(ge=0)
    expected: str


class StepUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step_index: int = Field(ge=0)
    action: str | None = None
    expected: str | None = None


class StepInsertion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    before_step_index: int = Field(
        ge=0, description="原步骤的0起始索引，插入在它之前；0表示开头，原步骤总数表示末尾。"
    )
    steps: list[TestStep] = Field(min_length=1)


class RewriteFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = None
    module: str | None = None
    priority: Priority | None = None
    case_type: str | None = None
    tags: list[str] | None = None
    preconditions: list[str] | None = None
    steps: list[TestStep] | None = None
    expected_updates: list[ExpectedUpdate] | None = None
    step_updates: list[StepUpdate] | None = None
    append_steps: list[TestStep] | None = None
    insert_steps: list[StepInsertion] | None = None
    source_ref_indexes: list[int] | None = None


class RewritePatchItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str
    changes: RewriteFields = Field(
        description="仅填写实际变化的字段，未修改字段省略或为null；数组字段返回完整新数组。"
    )
    reason: str
    quality: QualityReport


class RewritePatchBatch(BaseModel):
    items: list[RewritePatchItem]


class KnowledgeAnswer(BaseModel):
    answer: str
    citations: list[SourceRef] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)


StructuredResultT = TypeVar("StructuredResultT", bound=BaseModel)


class EmbeddingProvider(Protocol):
    @property
    def name(self) -> str: ...

    @property
    def dimensions(self) -> int: ...

    def embed(self, texts: list[str]) -> list[list[float]]: ...


class AgentProvider(Protocol):
    def generate(self, request: GenerationRequest) -> GenerationResult: ...

    def rewrite(self, request: RewriteRequest) -> RewriteCandidate: ...

    def complete(
        self,
        *,
        stage: str,
        instruction: str,
        payload: dict[str, Any],
        result_type: type[StructuredResultT],
        model_id: str,
    ) -> tuple[StructuredResultT, UsageMetadata]: ...

    def complete_text_stream(
        self,
        *,
        stage: str,
        instruction: str,
        payload: dict[str, Any],
        model_id: str,
        on_delta: Callable[[str], None],
    ) -> tuple[str, UsageMetadata]: ...
