# Generate case candidates

Use this capability when the user wants new case candidates. It can be composed with inspect_reuse for gaps, but no query/reuse sequence is mandatory. Exact counts and source provenance are constraints, not suggestions.

Use only the exposed workflow. With prepare_generation, reuse the current brief and its exact human review boundary. If no approved current brief exists, prepare_generation computes the brief. A real user confirmation schedules the durable generation worker. Never manufacture approval or regenerate a running job.

With stage_case_drafts, provide a single batch of concrete candidates. With generate_case_drafts, pass a short goal and let its design and review stages produce that batch. Respect Context when enabled. Use the bound goal, corrections and original evidence. Do not require a separate brief in these workflows.

Give each case one scenario, established preconditions, reproducible actions and observable checks. Let the workflow determine the steps. Write concise actions in order, separating key state changes and preserving all required checks. Cite issued evidence for each assertion where the schema supports it. Record unresolved outcomes separately. A follow-up to edit existing drafts belongs to rewrite_cases.

Only the requested scope and count may be generated. Retain source/selection versions, unknowns, quality warnings and incomplete candidates. Candidate generation is not formal adoption. Only a later explicit user action may adopt exact reviewed candidates. Do not claim completion from loading this skill or from an old run's receipt.
