# Alloy routing verification

Use this procedure for routing questions. The specialist has not established reliable Alloy reasoning; structured output and a short semantics reminder did not pass. The coordinator owns verification.

1. **Fix the evidence.** Record the Alloy version, complete fan-out graph, predicate order, terminal destinations, and input attribute types. Distinguish log attributes from resource attributes. Identify absent attributes. An excerpt with unresolved branches cannot establish a complete destination set.
2. **Trace independently.** For each record, compute every relevant predicate, then each branch's drop decision, then its surviving destinations. Include missing attributes, both logger keys, conflicting keys, and other stages. Trace fan-out branches independently; a drop in one branch leaves the others intact.
3. **Check semantics.** In the pinned Alloy v1.9.2 reference, `otelcol.processor.filter` drops a record when **any** listed condition returns true. Keep condition truth separate from the forwarding decision. Missing map keys produce nil; nil differs from a string. Verify the applicable version and error handling rather than extending these string/absent-value assumptions to arbitrary OTTL.
4. **Compare.** Check the specialist's predicate trace and complete destination sets against independent evidence. Accept an explanation after checking both its destinations and supporting predicates. Treat missing records, contradictory prose, unsupported destinations, and truncation as inconclusive. Keep model agreement separate from verification.
5. **Label the scope.** Distinguish source-backed reasoning, a native synthetic fixture run, and observations from the actual deployment. A fixture result verifies that fixture and version; it does not prove delivery, backend ingestion, or deployment correctness. When evidence cannot settle the question, report the unresolved claim instead of presenting it as verified.

## Repository evaluation

The Chezmoi source repository contains `tests/lib/alloy-routing.mjs` and the opt-in `tests/run-alloy-routing-native.mjs`. They cover two fixed synthetic routing scenarios, not arbitrary supplied configurations. The native runner requires a separately approved, checksum-verified Alloy binary; it does not download one. It uses isolated state, loopback synthetic input and output, reporting turned off, and owned-process cleanup. Never substitute a production configuration into this harness.

`verify()` requires a complete model answer matching both this finite oracle and a successful, fixture-bound native receipt supplied by the coordinator. It grants the label `native-synthetic-fixture`, not deployment verification. This gate runs in repository evaluation code, **not the installed runtime**. Its receipt binding checks consistency, not signed attestation.

For the trial, limits, and primary sources, consult `docs/research/o11y-alloy-routing-reliability.md` in the Chezmoi source repository. Run the offline regression task there with `mise run test:alloy-routing`; it starts no Alloy or model server.
