---
name: observability-review
description: Review one observability question with an experimental local specialist and independent verification.
disable-model-invocation: true
---

# Observability review

You own the investigation; the specialist supplies an unverified second opinion. Use it for bounded Alloy, PromQL, alert, or telemetry questions, including an optional lens on a code review. Findings enter your context; use a local coordinator too when evidence must stay local.

1. **Frame.** Inspect available evidence yourself. Settle the question, intended behavior, and relevant version. Ask the user for blocking decisions or unavailable evidence; recommend an answer when possible.
2. **Check setup.** Confirm the user-scoped `observability-specialist` has `localOnly: true`, an explicit managed oMLX model, and no tools. Inspect the installed subagent dispatcher: it must import and call `prepareLocalAgent` from `./local-only.ts`, with `LOCAL_ONLY_PROTOCOL = 1`. Require the `observability_server` tool. Missing, unavailable, or uncertain support blocks the review; report the blocker. Setup, downloads, settings changes, remote access, and hosted fallback require separate approval.
3. **Slice.** Choose one role and signal for Alloy, or one expression or hypothesis for other tasks. Build a redacted packet of at most 4,096 UTF-8 bytes: question, version, assumptions, intended behavior, and numbered evidence. Include every branch and destination needed to answer it. Prefer configuration rendered with the real values layering; label template excerpts and unresolved conditions explicitly. If a complete packet cannot fit, narrow the question while keeping its dependencies. Use synthetic or user-redacted inputs, avoiding secret files.
4. **Start and delegate.** Call `observability_server` with `action: "ensure"` before each slice. It reuses an existing exact-model server or asks the user before starting one with resource checks. Keep a review-owned server warm across slices; stop on declined consent, uncertain readiness, or unavailable confirmation. Report the actual startup error; a probe or memory error does not establish that the user missed confirmation. Use Pi's `subagent` tool once with `agent: "observability-specialist"`, `agentScope: "user"`, and the packet as `task`. Keep requests sequential. Supply all evidence in the packet: the isolated child cannot inspect the repository or inherit its guidance. Pass relevant constraints explicitly.
5. **Verify.** Check each consequential claim against the supplied source and an independent check: version-matched documentation, existing tests, or an appropriate validator. For Alloy routing, follow [routing verification](references/alloy-routing-verification.md): compare both predicate truth and complete destination sets, and distinguish synthetic checks from deployment evidence. `alloy validate` checks configuration, not end-to-end delivery. Treat truncation, contradictions, unsupported claims, and unavailable checks as inconclusive; report the gap rather than repeating requests until an answer looks right.
6. **Close.** Report verified findings with evidence, unresolved claims, checks performed, and the next useful slice. When you answer the question or identify a blocker, call `observability_server` with `action: "stop"`; it preserves pre-existing servers and stops any review-owned server. Final settlement, cancellation, session changes, and coordinator disconnect also trigger owned cleanup. A later review needs a fresh manual invocation and approval for a new start. Request approval before expanding scope or implementing changes.

## Test before relying on it

For incorrect specialist answers, follow [minimal diagnosis](references/model-diagnosis.md) before expanding evaluation cases, response formats, or verification code.

The model did not pass a six-record Alloy routing check; structured traces and a filter-semantics reminder did not pass, including on held-out records. Smaller prompts and thinking have not established reliability. Keep results experimental and independently verified. When evaluating routing accuracy, read [the synthetic evaluation](references/audit-routing-evaluation.md); send its marked packet, keeping expected answers with the coordinator. A pass supports that case, not general correctness.
