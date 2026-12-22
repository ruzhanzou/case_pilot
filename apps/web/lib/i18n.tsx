"use client";

import { Languages } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type Locale = "en" | "zh-CN";

const DEFAULT_LOCALE: Locale = "en";
const STORAGE_KEY = "casepilot.locale.v1";
const localeListeners = new Set<() => void>();
let inMemoryLocale: Locale = DEFAULT_LOCALE;

function readLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    inMemoryLocale = saved === "zh-CN" || saved === "en" ? saved : DEFAULT_LOCALE;
    return inMemoryLocale;
  } catch {
    return inMemoryLocale;
  }
}

function subscribeToLocale(listener: () => void) {
  localeListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    localeListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

const zhCN = {
  "language.label": "显示语言",
  "case.defaultType": "功能",
  "case.manualSource": "人工创建",
  "language.english": "English",
  "language.chinese": "中文",
  "auth.loading": "正在连接本地工作区…",
  "auth.eyebrow": "测试用例管理工作区",
  "auth.title.line1": "从测试需求",
  "auth.title.line2": "到可执行的用例",
  "auth.description": "描述需求，让 AI 起草测试用例。审阅后把选中的用例存入集合，和团队一起执行并记录结果。",
  "auth.step.login": "描述需求",
  "auth.step.manage": "审阅用例",
  "auth.step.execute": "执行并留痕",
  "auth.welcome": "欢迎回来",
  "auth.createAccount": "创建本地账号",
  "auth.loginHint": "登录后继续用例管理与执行",
  "auth.registerHint": "注册后会自动创建你的质量空间",
  "auth.displayName": "显示名称",
  "auth.email": "邮箱",
  "auth.password": "密码",
  "auth.passwordHint": "至少 10 个字符",
  "auth.loginSubmit": "登录并进入工作台",
  "auth.registerSubmit": "创建账号并进入",
  "auth.createPrompt": "第一次使用？创建本地账号",
  "auth.loginPrompt": "已有账号？返回登录",
  "auth.demo": "进入示例空间",
  "auth.demoHint": "示例空间由多人共享，请勿上传真实项目资料。",
  "auth.error.demo": "示例空间暂不可用，请使用自己的账号登录。",
  "auth.error.invalid": "邮箱或密码不正确",
  "auth.error.exists": "该邮箱已注册，请直接登录",
  "auth.error.offline": "暂时无法连接服务，请稍后再试或联系管理员。",
  "nav.main": "主导航",
  "nav.knowledge": "知识库",
  "nav.workbench": "AI 工作台",
  "nav.cases": "用例管理",
  "nav.execute": "执行用例",
  "nav.logout": "退出登录",
  "page.newConversation": "AI 新对话",
  "page.workbench": "AI 用例工作台",
  "page.knowledge": "空间知识库",
  "page.library": "用例资产管理",
  "page.execution": "QA 用例执行",
  "common.localSpace": "本地质量空间",
  "common.owner": "所有者",
  "common.member": "成员",
  "common.close": "关闭提示",
  "common.loadingWorkspace": "正在准备工作区…",
  "common.unsaved": "当前页面有尚未保存的修改，离开将丢失这些内容。是否继续？",
  "conversation.placeholder": "描述你的测试需求，或直接向 CasePilot 提问",
  "conversation.write": "写给 CasePilot",
  "conversation.addKnowledge": "添加知识资料",
  "conversation.uploadHint": "上传文档、Excel、图片或视频",
  "conversation.processing": "正在识别并处理…",
  "conversation.autoIntent": "自动识别意图",
  "conversation.model": "生成模型",
  "conversation.sending": "正在处理",
  "conversation.send": "发送",
  "conversation.knowledgeEnabled": "本次已开启知识库搜索",
  "conversation.knowledgeOff": "知识库可用，本次未开启",
  "conversation.knowledgeUnavailable": "知识库搜索暂不可用",
  "conversation.knowledgeChecking": "正在检查知识库搜索",
  "conversation.history": "历史对话",
  "conversation.confirmCollection": "选择用例集合",
  "conversation.collectionLocked": "本次对话只操作这个集合。要切换集合，请新建对话。",
  "conversation.chooseCollection": "选择已有集合",
  "conversation.newCollection": "或输入新集合名称",
  "conversation.enterWorkbench": "确认并进入工作台",
  "conversation.thinking": "正在思考…",
  "conversation.intentUnknown": "我还不能确定你的意图，请选择本次希望我执行的操作：",
  "conversation.crossCollection": "当前对话不会执行这条跨集合指令。",
  "conversation.openCollection": "新建对话并打开该集合",
  "conversation.cancel": "取消本次操作",
  "conversation.preparing": "正在识别意图并准备响应…",
  "conversation.hero": "今天想测试什么？",
  "conversation.heroHint": "描述需求生成测试用例，或直接查询当前空间的资产和执行任务。",
  "conversation.routing": "生成用例时先选集合、确认测试范围，再审阅候选用例。查询无需选择集合。",
  "conversation.examples": "你可以这样开始",
  "example.generate.title": "生成登录用例",
  "example.generate.description": "覆盖正常流程、频控、过期和弱网场景",
  "example.generate.prompt": "为手机号验证码登录生成测试用例，覆盖正常流程、频控、验证码过期和弱网场景。",
  "example.scope.title": "梳理测试范围",
  "example.scope.description": "先问答，不创建用例集合",
  "example.scope.prompt": "一个完整的支付退款功能通常需要覆盖哪些测试维度？",
  "example.search.title": "查空间资产",
  "example.search.description": "查询用例、集合、Playlist 和执行任务",
  "example.search.prompt": "查询所有用例资产、用例集、Playlist 和执行任务",
  "intent.generate": "生成用例",
  "intent.modify": "修改用例",
  "intent.delete": "删除用例",
  "intent.query": "查询用例",
  "intent.review": "评审用例",
  "intent.dedup": "检查冗余",
  "intent.coverage": "分析覆盖缺口",
  "intent.knowledge": "知识问答",
  "intent.chat": "日常对话",
  "intent.clarify": "补充说明",
  "model.auto": "自动选择模型",
} as const;

export type TranslationKey = keyof typeof zhCN;

const en: Record<TranslationKey, string> = {
  "language.label": "Display language",
  "case.defaultType": "Functional",
  "case.manualSource": "Manual",
  "language.english": "English",
  "language.chinese": "中文",
  "auth.loading": "Connecting to your local workspace…",
  "auth.eyebrow": "TEST CASE MANAGEMENT WORKSPACE",
  "auth.title.line1": "Turn requirements",
  "auth.title.line2": "into test cases",
  "auth.description": "Describe a requirement and let AI draft test cases. Review the drafts, save the ones you choose, and track results with your team.",
  "auth.step.login": "Describe a feature",
  "auth.step.manage": "Review cases",
  "auth.step.execute": "Run and track",
  "auth.welcome": "Welcome back",
  "auth.createAccount": "Create a local account",
  "auth.loginHint": "Sign in to continue managing and running cases",
  "auth.registerHint": "We’ll create your own workspace when you register.",
  "auth.displayName": "Display name",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.passwordHint": "At least 10 characters",
  "auth.loginSubmit": "Sign in to workspace",
  "auth.registerSubmit": "Create account and continue",
  "auth.createPrompt": "New to CasePilot? Create a local account",
  "auth.loginPrompt": "Already have an account? Sign in",
  "auth.demo": "Open demo workspace",
  "auth.demoHint": "This workspace is shared. Keep real project data private.",
  "auth.error.demo": "The demo is unavailable. Sign in with your own account.",
  "auth.error.invalid": "Incorrect email or password",
  "auth.error.exists": "This email is already registered. Please sign in.",
  "auth.error.offline": "Cannot reach the service. Try again later or contact your administrator.",
  "nav.main": "Main navigation",
  "nav.knowledge": "Knowledge",
  "nav.workbench": "AI Workspace",
  "nav.cases": "Test Cases",
  "nav.execute": "Executions",
  "nav.logout": "Sign out",
  "page.newConversation": "New AI conversation",
  "page.workbench": "AI Test Workspace",
  "page.knowledge": "Space Knowledge",
  "page.library": "Test Case Management",
  "page.execution": "QA Execution",
  "common.localSpace": "Local quality space",
  "common.owner": "Owner",
  "common.member": "Member",
  "common.close": "Close message",
  "common.loadingWorkspace": "Preparing your workspace…",
  "common.unsaved": "This page has unsaved changes. Leaving will discard them. Continue?",
  "conversation.placeholder": "Describe what you want to test, or ask CasePilot a question",
  "conversation.write": "Message CasePilot",
  "conversation.addKnowledge": "Add knowledge files",
  "conversation.uploadHint": "Upload documents, Excel, images or videos",
  "conversation.processing": "Understanding and processing…",
  "conversation.autoIntent": "Automatic intent detection",
  "conversation.model": "Generation model",
  "conversation.sending": "Processing",
  "conversation.send": "Send",
  "conversation.knowledgeEnabled": "Knowledge search is on for this request",
  "conversation.knowledgeOff": "Knowledge search available, currently off",
  "conversation.knowledgeUnavailable": "Knowledge search unavailable",
  "conversation.knowledgeChecking": "Checking knowledge search…",
  "conversation.history": "Conversation history",
  "conversation.confirmCollection": "Choose a case collection",
  "conversation.collectionLocked": "This conversation works with one collection. Start a new conversation to switch.",
  "conversation.chooseCollection": "Choose an existing collection",
  "conversation.newCollection": "Or enter a new collection name",
  "conversation.enterWorkbench": "Confirm and open workspace",
  "conversation.thinking": "Thinking…",
  "conversation.intentUnknown": "I’m not certain what you want yet. Choose an action:",
  "conversation.crossCollection": "This cross-collection request cannot run in the current conversation.",
  "conversation.openCollection": "Start a conversation with that collection",
  "conversation.cancel": "Cancel operation",
  "conversation.preparing": "Understanding your request and preparing a response…",
  "conversation.hero": "What would you like to test?",
  "conversation.heroHint": "Describe a feature to draft test cases, or search your workspace for assets and runs.",
  "conversation.routing": "Choose a collection, confirm the test scope, then review drafts. Search works without a collection.",
  "conversation.examples": "Try one of these",
  "example.generate.title": "Generate login test cases",
  "example.generate.description": "Cover success, rate limits, expiry, and poor networks",
  "example.generate.prompt": "Generate test cases for phone verification-code login, covering the happy path, rate limits, code expiry, and poor networks.",
  "example.scope.title": "Outline the test scope",
  "example.scope.description": "Explore the scope before creating a collection",
  "example.scope.prompt": "What test dimensions should a complete payment refund feature cover?",
  "example.search.title": "Search workspace",
  "example.search.description": "Find cases, collections, playlists and execution tasks",
  "example.search.prompt": "List all test cases, collections, playlists and execution tasks",
  "intent.generate": "Generate cases",
  "intent.modify": "Modify cases",
  "intent.delete": "Delete cases",
  "intent.query": "Query cases",
  "intent.review": "Review cases",
  "intent.dedup": "Find duplicates",
  "intent.coverage": "Analyze coverage",
  "intent.knowledge": "Knowledge Q&A",
  "intent.chat": "General chat",
  "intent.clarify": "Clarify request",
  "model.auto": "Auto-select model",
};

type I18nContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TranslationKey) => string;
  pick: (english: string, chinese: string) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore<Locale>(
    subscribeToLocale,
    readLocale,
    () => DEFAULT_LOCALE,
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((nextLocale: Locale) => {
    inMemoryLocale = nextLocale;
    try {
      window.localStorage.setItem(STORAGE_KEY, nextLocale);
    } catch {
      // The active session still changes language if storage is unavailable.
    }
    localeListeners.forEach((listener) => listener());
  }, []);
  const t = useCallback(
    (key: TranslationKey) => (locale === "zh-CN" ? zhCN[key] : en[key]),
    [locale],
  );
  const pick = useCallback(
    (english: string, chinese: string) =>
      locale === "zh-CN" ? chinese : english,
    [locale],
  );
  const value = useMemo(
    () => ({ locale, setLocale, t, pick }),
    [locale, setLocale, t, pick],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}

export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const nextLocale = locale === "en" ? "zh-CN" : "en";
  return (
    <button
      type="button"
      className={`language-switcher${compact ? " language-switcher--compact" : ""}`}
      onClick={() => setLocale(nextLocale)}
      aria-label={`${t("language.label")}: ${locale === "en" ? t("language.english") : t("language.chinese")}`}
      title={t("language.label")}
    >
      <Languages size={compact ? 17 : 16} />
      <span>{nextLocale === "zh-CN" ? "中文" : "EN"}</span>
    </button>
  );
}
