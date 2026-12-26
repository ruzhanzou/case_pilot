# Standalone test case format

Use the same layout for every new case. Write headings and case content in English unless the user explicitly specifies another case language. Localize the labels together, keeping the field order. When a structured schema is required, use its exact keys and types instead of this Markdown layout.

Use exactly `Title`, `Preconditions`, `Step`, `Action`, `Expected Result`, `References` in English. For explicitly requested Simplified Chinese use exactly `标题`, `前置条件`, `步骤`, `操作`, `预期结果`, `引用`. Keep the case ID on its own heading.

### TC-01

**Title** Stop weather playback by voice

**Preconditions** The assistant is reading the weather forecast.

| Step | Action | Expected Result |
| --- | --- | --- |
| 1 | Say “停止” during playback. | Playback stops. The assistant returns to listening mode. |

**References** TP-01 · REQ-1

Use the example only for layout. Number cases within the response unless IDs are supplied. Restart step numbers at 1 for each case. Reference the actual test point and source, using a message or document location when no source ID exists. Map distinct sources to step numbers if needed. Keep open questions outside the case.

- State one objective in the title. Leave the preconditions field empty when no setup is required.
- Let the workflow determine the number of rows. Start each action with a verb and name its target. Keep the exact input, timing and order. Give actions that trigger important state changes, retries or recovery their own steps. Omit redundant wording without skipping required navigation or splitting a simple action.
- Group immediate results of one action in its row. Translate state descriptions, retaining only literal test strings such as “停止” verbatim. Avoid “verify that”, “works as expected” and repeated setup. Leave a cell empty when the result is shared or a separate check has no new action. Never drop a required check to shorten a case.
