import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the CasePilot authentication shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>CasePilot — AI Test Case Workspace<\/title>/i);
  assert.match(html, /class="auth-loading"/);
  assert.match(html, /Connecting to your local workspace/);
  assert.match(html, /lang="en"/);
});

test("keeps the persisted case management and execution baseline", async () => {
  const [
    managementApp,
    caseLibrary,
    caseMindMap,
    mapControls,
    caseWorkbench,
    caseChanges,
    caseEditor,
    caseImport,
    excelParser,
    executionNotes,
    sampleCases,
    sampleAudioCases,
    executionWorkspace,
    playlistPicker,
    newConversation,
    conversationExamples,
    conversationHistory,
    apiClient,
    routeHelpers,
    routePage,
    i18n,
    css,
  ] =
    await Promise.all([
    readFile(new URL("../components/case-management-app.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-library.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-mind-map.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/mind-map-controls.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-workbench.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-collection-changes.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-editor-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/case-import-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/test-case-excel.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/execution-notes.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/sample-cases.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/sample-audio-cases.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/execution-workspace.tsx", import.meta.url), "utf8"),
    Promise.all(["playlist-picker", "playlist-case-editor", "playlist-case-browser"].map(component =>
      readFile(new URL(`../components/${component}.tsx`, import.meta.url), "utf8"),
    )).then(files => files.join("\n")),
    readFile(new URL("../components/new-conversation.tsx", import.meta.url), "utf8"),
    readFile(new URL("../content/conversation-examples.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/conversation-history-drawer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/casepilot-api.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/casepilot-route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/(workspace)/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/i18n.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(i18n, /useSyncExternalStore/);
  assert.match(i18n, /casepilot\.locale\.v1/);
  assert.match(i18n, /document\.documentElement\.lang = locale/);
  assert.match(i18n, /function LanguageSwitcher/);

  assert.doesNotMatch(
    managementApp,
    /默认用例集|sampleLoginCases|sampleAudioCases/,
  );
  assert.match(managementApp, /<CaseLibrary/);
  assert.match(managementApp, /<CaseWorkbench/);
  assert.match(managementApp, /<NewConversation/);
  assert.match(managementApp, /workbenchMode === "create"/);
  assert.match(managementApp, /setWorkbenchMode\("workspace"\)/);
  assert.match(managementApp, /landingWorkspaceEntry\(refreshedConversation, turn\)/);
  assert.match(newConversation, /onOpenWorkspace/);
  assert.match(caseWorkbench, /data-workspace-closed/);
  assert.match(managementApp, /createConversation\(\{/);
  assert.match(managementApp, /spaceId: space\.id/);
  assert.match(managementApp, /router\.push\(nextPath/);
  assert.match(managementApp, /getConversation\(routeConversationId\)/);
  assert.match(routeHelpers, /\/workbench\/conversations\//);
  assert.match(routeHelpers, /\/cases\//);
  assert.match(routeHelpers, /\/executions/);
  assert.match(routePage, /parseCasePilotRoute/);
  assert.match(newConversation, /conversation\.confirmCollection/);
  assert.match(newConversation, /confirmConversationOperationCollection/);
  assert.match(caseWorkbench, /本对话仅维护此集合/);
  assert.match(caseWorkbench, /新建对话并打开该集合/);
  assert.match(managementApp, /<ExecutionWorkspace/);
  assert.match(managementApp, /page\.workbench/);
  assert.match(caseLibrary, /<CaseMindMap/);
  assert.match(caseLibrary, /onStartExecution/);
  assert.match(caseLibrary, /onOpenWorkbench/);
  assert.match(caseLibrary, /进入\/继续工作区/);
  assert.doesNotMatch(caseLibrary, /AI 编辑/);
  assert.match(caseLibrary, /case-library__main--list/);
  assert.match(caseLibrary, /case-library__body--list/);
  assert.match(caseLibrary, /CASES_PER_PAGE = 20/);
  assert.match(caseLibrary, /用例列表分页/);
  assert.doesNotMatch(caseLibrary, /<th>用例状态<\/th>/);
  assert.match(caseLibrary, /startExecution\("filtered"\)/);
  assert.match(caseLibrary, /onStartExecution\(\{/);
  assert.match(caseLibrary, /创建 Playlist 执行/);
  assert.match(caseMindMap, /在\$\{data.title\}下新增用例/);
  assert.match(caseMindMap, /zoomOnScroll=\{false\}/);
  assert.match(caseMindMap, /panOnScroll/);
  assert.match(caseMindMap, /<MindMapControls/);
  assert.match(caseMindMap, /<FullscreenControl/);
  assert.match(mapControls, /折叠所有用例/);
  assert.match(mapControls, /隐藏用例叶子节点/);
  assert.match(mapControls, /进入脑图全屏/);
  assert.match(caseMindMap, /requestFullscreen/);
  assert.match(caseMindMap, /toggleModuleLeaves/);
  assert.match(caseMindMap, /moduleX\(path.length\)/);
  assert.doesNotMatch(caseMindMap, /eyebrow: `title/);
  assert.match(caseMindMap, /case-map-priority/);
  assert.match(caseMindMap, /onPreviewCase/);
  assert.match(caseMindMap, /label: pick\("Preconditions", "前置条件"\)/);
  assert.match(caseMindMap, /label: pick\("Steps", "操作步骤"\)/);
  assert.match(caseMindMap, /label: pick\("Expected results", "预期结果"\)/);
  assert.match(caseMindMap, /已绑定自动化/);
  assert.match(caseMindMap, /onNodeDoubleClick/);
  assert.match(caseMindMap, /直接编辑/);
  assert.match(caseMindMap, /直接输入 · Enter 保存 · Esc 取消/);
  assert.match(caseMindMap, /case-map-node__quick-add/);
  assert.doesNotMatch(caseMindMap, /scrollHeight/);
  assert.match(caseMindMap, /is-ai-target/);
  assert.match(caseMindMap, /AI 改写中/);
  assert.match(caseWorkbench, /rewriteTargets/);
  assert.match(caseWorkbench, /message\.metadata\.hidden_progress/);
  const submitMessage = caseWorkbench.slice(caseWorkbench.indexOf("  const submitMessage ="), caseWorkbench.indexOf("  const confirmModification ="));
  assert.ok(submitMessage.length > 0);
  assert.doesNotMatch(
    submitMessage,
    /intentOverride:\s*[\s\S]{0,160}?CASE_MODIFY/,
    "selected cases provide context without forcing every message into the rewrite workflow",
  );
  assert.doesNotMatch(caseMindMap, /title="完整编辑"/);
  assert.match(caseEditor, /document\.fullscreenElement/);
  assert.match(caseEditor, /case-mind-map\.is-fullscreen/);
  assert.match(caseWorkbench, /CasePilot/);
  assert.match(caseWorkbench, /结构化测试说明/);
  assert.match(caseWorkbench, /确认规划并生成用例/);
  assert.match(caseWorkbench, /正在启动生成/);
  assert.match(caseWorkbench, /confirmPendingIntent/);
  assert.match(caseWorkbench, /conversation-intent-confirmation/);
  assert.match(managementApp, /新建对话/);
  assert.match(caseWorkbench, /继续修改测试说明、维护当前用例/);
  assert.match(caseWorkbench, /downloadTestBrief/);
  const panels = await readFile(new URL("../features/workbench/use-workbench-panels.ts", import.meta.url), "utf8");
  assert.match(caseWorkbench, /useWorkbenchPanels\(\{ workspace, refreshNavigation, setError \}\)/);
  assert.match(panels, /chat_width/);
  assert.match(panels, /inspector_width/);
  assert.match(caseWorkbench, /useStickToBottom/);
  assert.match(caseWorkbench, /messagesScrollRef/);
  assert.match(panels, /setPointerCapture/);
  assert.match(panels, /requestAnimationFrame\(renderPreview\)/);
  assert.match(panels, /separator\.style\.transform/);
  assert.match(caseWorkbench, /showOperationPlan/);
  assert.match(caseWorkbench, /operationStatusLabels/);
  const operationLabels = await readFile(new URL("../lib/operation-status.ts", import.meta.url), "utf8");
  assert.match(operationLabels, /awaiting_confirmation: "等待确认"/);
  assert.match(panels, /pointercancel/);
  assert.doesNotMatch(caseWorkbench, /切换集合/);
  assert.match(caseWorkbench, /saveTestBrief\(workspace.id, content, selectedBrief.version\)/);
  assert.doesNotMatch(caseWorkbench, /briefDirty/);
  assert.match(caseWorkbench, /结束任务/);
  assert.match(caseWorkbench, /脑图和用例列表保持空白/);
  assert.match(caseWorkbench, /纳入正式集合/);
  assert.match(caseWorkbench, /用例脑图/);
  assert.match(caseWorkbench, /用例列表/);
  assert.doesNotMatch(caseWorkbench, /principle-target-context|修改目标|singleRewriteTarget/);
  assert.match(caseWorkbench, /AI 改写状态/);
  assert.match(caseWorkbench, /正在处理/);
  assert.match(caseWorkbench, /改写完成，等待审阅/);
  assert.match(caseWorkbench, /修改已应用/);
  assert.match(caseWorkbench, /用编号、标题说明要修改的用例和内容/);
  assert.match(caseWorkbench, /aria-label=\{pick\("Conversation message", "对话消息"\)\}/);
  assert.match(caseWorkbench, /type="submit"\s+className="chat-send"[^>]*"发送"/);
  assert.match(caseWorkbench, /sendConversationMessage/);
  assert.match(caseWorkbench, /watchGeneration/);
  assert.match(caseWorkbench, /return \(\) => window.clearInterval\(timer\)/);
  assert.match(apiClient, /resolveApiBaseUrl/);
  assert.match(apiClient, /127\.0\.0\.1/);
  const review = await readFile(new URL("../features/workbench/use-candidate-review.ts", import.meta.url), "utf8");
  assert.match(caseWorkbench, /useCandidateReview\(/);
  assert.match(review, /commitWorkspaceCandidates/);
  assert.match(review, /updateWorkspaceCandidate/);
  assert.match(caseWorkbench, /updateWorkspaceState/);
  assert.match(caseWorkbench, /result\.context\.model_id/);
  assert.match(caseWorkbench, /model_id: nextModelId/);
  assert.doesNotMatch(caseWorkbench, /当前对话或候选用例尚未保存/);
  assert.doesNotMatch(caseWorkbench, /> 新对话</);
  assert.match(caseWorkbench, /CASE_GENERATE/);
  assert.match(caseWorkbench, /CASE_MODIFY/);
  assert.match(caseWorkbench, /CASE_DELETE/);
  assert.match(caseWorkbench, /CASE_QUERY/);
  assert.match(caseWorkbench, /KNOWLEDGE_QA/);
  assert.match(caseWorkbench, /SMALL_TALK/);
  assert.match(caseChanges, /修改审阅/);
  assert.match(caseChanges, /确认删除已选用例/)
  assert.match(caseChanges, /删除这条正式用例/);
  assert.match(newConversation, /conversation\.hero/);
  assert.match(newConversation, /<ConversationTools/);
  assert.match(newConversation, /<ContextPrepare/);
  assert.doesNotMatch(newConversation, /conversation\.autoIntent/);
  assert.match(newConversation, /conversation\.processing/);
  assert.match(newConversation, /awaiting_intent/);
  assert.match(managementApp, /confirmLandingConversationIntent/);
  assert.match(
    newConversation,
    /conversation\.routing/,
  );
  assert.match(newConversation, /accept=\{attachmentAccept\}/);
  assert.match(caseWorkbench, /selectedTargets/);
  assert.match(caseMindMap, /onSelectTarget/);
  assert.match(apiClient, /conversation-operations/);
  assert.match(conversationExamples, /生成登录用例/);
  assert.match(conversationExamples, /梳理测试范围/);
  assert.match(conversationExamples, /查空间资产/);
  assert.match(newConversation, /conversation\.history/);
  assert.match(conversationHistory, /listConversationHistory/);
  assert.match(conversationHistory, /role="dialog"/);
  assert.match(conversationHistory, /event\.key === "Escape"/);
  assert.match(conversationHistory, /搜索对话或用例集合/);
  assert.match(apiClient, /\/api\/v1\/conversations/);
  assert.match(apiClient, /\/api\/v1\/conversations\/history/);
  assert.match(apiClient, /test-briefs\/\$\{version\}\/download/);
  assert.match(apiClient, /case-change-sets/);
  assert.match(apiClient, /test-briefs\/confirm/);
  assert.match(apiClient, /workspace-candidates/);
  assert.match(apiClient, /generation-jobs\/\$\{jobId\}\/cancel/);
  assert.match(css, /\.principle-workbench/);
  assert.match(css, /\.principle-brief/);
  assert.match(css, /\.principle-stop/);
  assert.match(css, /\.new-conversation/);
  assert.match(css, /\.management-new-conversation/);
  assert.match(css, /\.principle-rewrite-status/);
  assert.doesNotMatch(css, /\.principle-targets|\.principle-target-context/);
  assert.match(css, /text-overflow: ellipsis/);
  assert.match(css, /field-sizing: content/);
  assert.match(css, /principle-rewrite-track/);
  assert.match(css, /\.principle-brief-document/);
  assert.match(caseWorkbench, /listGenerationModels/);
  assert.doesNotMatch(caseWorkbench, /Test Design Pro/);
  assert.match(caseEditor, /当前用例修改尚未保存/);
  assert.match(caseEditor, /beforeunload/);
  assert.match(sampleCases, /case_key: "AUTH-001"/);
  assert.match(sampleCases, /case_key: "AUTH-012"/);
  assert.match(sampleAudioCases, /case_key: "AUDIO-001"/);
  assert.match(sampleAudioCases, /case_key: "AUDIO-018"/);
  assert.match(executionWorkspace, /createPlaylistExecutionRun/);
  assert.match(executionWorkspace, /PlaylistPicker/);
  assert.match(playlistPicker, /已选择的用例/);
  assert.match(playlistPicker, /搜索用例集合、名称、编号、模块或标签/);
  assert.match(playlistPicker, /按一级用例集合、二级用例展示/);
  assert.match(playlistPicker, /完整加入/);
  assert.match(playlistPicker, /aria-expanded/);
  assert.match(playlistPicker, /已自动去重/);
  assert.match(playlistPicker, /复用.*Playlist/);
  assert.match(executionWorkspace, /completed_step_ids/);
  assert.match(executionWorkspace, /任务描述/);
  assert.match(executionWorkspace, /请填写本次执行任务的目标或范围/);
  assert.match(executionWorkspace, /descriptionRef\.current\?\.focus/);
  assert.doesNotMatch(executionWorkspace, /软件版本|构建号|测试环境/);
  assert.match(executionWorkspace, /新建执行任务/);
  assert.match(executionWorkspace, /Playlist 执行范围/);
  assert.match(executionWorkspace, /管理 Playlist/);
  assert.match(caseLibrary, /创建 Playlist 执行/);
  assert.match(caseLibrary, /从 Excel 导入用例/);
  assert.match(caseImport, /Test_Case_Name \/ 用例标题 \/ 用例名称 \{pick\("required", "必填"\)\}/);
  assert.match(caseImport, /Test Procedure \/ 操作步骤 \/ 测试步骤 \{pick\("required", "必填"\)\}/);
  assert.match(caseImport, /Test Validation \/ 预期结果 \{pick\("required", "必填"\)\}/);
  assert.match(excelParser, /parseTestCaseExcel/);
  assert.match(excelParser, /Test Setup/);
  assert.match(excelParser, /Level/);
  assert.match(executionWorkspace, /任务历史/);
  assert.match(executionWorkspace, /执行人/);
  assert.match(executionWorkspace, /空间成员/);
  assert.match(executionWorkspace, /reassignExecutionRecord/);
  assert.match(executionWorkspace, /listSpaceMembers/);
  assert.match(executionWorkspace, /每 5 秒自动同步多人执行进度/);
  assert.match(executionWorkspace, /closeExecutionRun/);
  assert.match(executionWorkspace, /readOnly/);
  assert.doesNotMatch(executionWorkspace, /标记通过前，请先逐项完成所有执行步骤/);
  assert.match(executionWorkspace, /可选记录，不影响执行结果/);
  assert.match(executionWorkspace, /aria-pressed/);
  assert.doesNotMatch(executionWorkspace, /option\.value === "passed"/);
  assert.match(executionNotes, /记录已保存/);
  assert.doesNotMatch(executionWorkspace, /内容状态/);
  assert.match(apiClient, /listSpaceExecutionRuns/);
  assert.match(apiClient, /base_updated_at/);
  assert.match(apiClient, /test-cases\/batch/);
  assert.match(apiClient, /\/execution-records\/\$\{recordId\}/);
  assert.match(apiClient, /\/execution-records\/\$\{recordId\}\/assignee/);
  assert.match(apiClient, /\/spaces\/\$\{spaceId\}\/members/);
  assert.doesNotMatch(apiClient, /CaseStatusApi|status-events/);
  assert.doesNotMatch(apiClient, /startMockGeneration|watchMockGeneration/);
  assert.match(apiClient, /\/api\/v1\/generation-jobs/);
  assert.match(apiClient, /requirement\.analyzed/);
  assert.match(css, /\.management-app/);
  assert.match(css, /\.case-library/);
  assert.match(css, /\.execution-workspace/);
});
