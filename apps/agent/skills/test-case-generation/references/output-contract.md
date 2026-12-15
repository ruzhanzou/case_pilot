# Output contract

Complete only the current stage using its supplied JSON Schema.

- Requirement, feature, test point and candidate identities stay traceable. Only emit identity fields included in the current schema; the server assigns the others.
- For `case_batch_v2`, return `test_cases` containing exactly the requested slots. Each entry contains only `slot`, `title`, `preconditions`, and `steps`.
- `title` states one objective and scenario, without execution steps.
- `preconditions` describe the required state, identity and test data. Use an empty array when no source-supported setup is required; never add a placeholder or an unsupported restrictive condition.
- Each case needs executable actions and observable assertions. Keep setup separate from the trigger. In `case_batch_v2`, use 1–4 `steps` rows. Every `action` must have an `expected` on the same row. Combine preparation without an independent outcome with the next action. Additional checkpoints may have an empty action.
- Do not emit `test_setup`, `test_procedure`, or `test_validation` unless the current schema explicitly requests those fields.
- In compact generation the server derives module, priority, test-point links, source identity and provenance from the reviewed plan. Do not fabricate or duplicate them in model output.
- In other stages preserve source identifiers exactly as supplied, within the current schema.
