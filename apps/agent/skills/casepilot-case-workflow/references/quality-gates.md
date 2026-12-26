# Quality gates

- For new cases, check English by default or the user's explicit case language. Preserve quoted inputs, literal outputs, identifiers and source wording. Keep existing content intact when reusing cases.
- Check field order and replay the flow from its stated preconditions. Keep each action concise. Check for missing transitions, inputs, timing and independent assertions. Remove repeated setup and filler without combining distinct operations or padding the flow.
- Cover the confirmed core flow plus material boundary, failure, recovery, permission, state, and concurrency risks supported by the request.
- Keep each case independently executable and each expected result observable.
- Require executable operations and observable assertions, with source-supported setup only when needed.
  An empty setup array is valid when no original source requires a prerequisite.
  Action and assertion counts need not match. Follow the current pairing rules without filler.
- Keep operations and assertions separate: procedure says what the tester does;
  validation says what observable state, response, data, event, or side effect
  proves the outcome.
- Avoid duplicate cases and vague actions such as “verify normally”.
- Never claim unsupported numeric thresholds, platform behavior, or acceptance rules as facts.
- A failed quality gate returns issues for repair; it does not publish formal assets.
