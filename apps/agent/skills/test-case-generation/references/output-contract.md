# Output contract

Complete only the current stage using its supplied JSON Schema.

- Requirement, feature, test point and candidate identities stay traceable. Only emit identity fields included in the current schema; the server assigns the others.
- For `case_batch_v2`, return `test_cases` containing exactly the requested slots. Each entry contains only `slot`, `title`, `preconditions`, and `steps`.
- `title` states one objective and scenario, without execution steps.
- `preconditions` describe the required state, identity and test data. Use an empty array when no source-supported setup is required; never add a placeholder or an unsupported restrictive condition.
- Each case needs at least one executable action and one observable checkpoint. Use as many `steps` rows as the workflow requires. Keep distinct actions in order, including transitions and recovery. The lists of actions and checkpoints may have different lengths. Use an empty `expected` for a preparation step without an independent outcome and an empty `action` for an additional checkpoint.
- Do not emit `test_setup`, `test_procedure`, or `test_validation` unless the current schema explicitly requests those fields.
- In compact generation the server derives module, priority, test-point links, source identity and provenance from the reviewed plan. Do not fabricate or duplicate them in model output.
- In other stages preserve source identifiers exactly as supplied, within the current schema.
