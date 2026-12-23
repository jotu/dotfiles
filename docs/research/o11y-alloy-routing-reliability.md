# O11y Alloy routing reliability trial

Date: 2026-12-23. **No model candidate passed.** We deployed none. Native observations now support the oracle, and a regression gate blocks these answers from gaining a verified label. This does not fix the model's routing reliability.

This follows the [integrated performance trial](o11y-omlx-splash-m1-integrated-trial.md). Faster inference did not resolve routing errors. [The JSON evidence](o11y-alloy-routing-reliability.json) contains synthetic inputs, raw responses, native observations, and replayed assessments.

## Independent routing evidence

A fresh-context primary-source audit supported the original six expected answers. We then ran the conditions through real Alloy:

- Official Alloy **v1.9.2**, source `30277f7c6a6c8363a6c7715e17431dbabf93ac69`.
- Downloaded archive SHA-256: `338001ea00a716f9515447cf491aded9e0ef8c26392e83fa991da737c7dda8c3`.
- Extracted Darwin ARM64 binary SHA-256: `6c737bbe479bb9898fcae70c6a5aab8f6b35a906c1108dd8e08fc143ef2442f5`.
- Two scenarios, each with **27 combinations** of absent, matching, and other values for two logger keys and a resource stage. The first includes original records A–F. The second changes the marker, stage, destination names, and branch ordering.
- Actual OTLP HTTP input, filters, fan-out, and a loopback JSON collector. Five independent witness filters expose predicate truth without changing the three destination branches.
- **54/54 complete destination sets and 270/270 predicate checks passed.** Both final native processes exited with code 0 after TERM; all recorded listeners closed.

The native result preserves the original answers: A → audit; B → management; C → management + Cloud; D → management; E → audit; F → management + Cloud.

The native runner checks the binary hash before starting, turns off reporting and profiling, and isolates HOME and storage. It verifies the owned process's two intended loopback listeners and absence of other listeners. It owns one native process, joins startup on cancellation, and bounds shutdown escalation. A successful native receipt requires graceful termination. The runner never loads an arbitrary user configuration or downloads a binary.

This finite fixture provides **no general Alloy interpretation or deployment validation**. It assumes strings or absent attributes, no processing errors, and terminal exporters. It does not cover arbitrary functions, transformations, error modes, retries, or actual Cloud delivery. Alloy v1.9.2 names the reference version, not the user's deployment version.

## Controlled model trial

The approved local chain used oMLX **0.8.8** → Splash **1.9.1-m1** → O11y-1 Flash 4-bit with its pinned DFlash2 draft. We retained the previous owner and safeguards: isolated state, offline/token-free child environments, one target, no fallback, one request at a time, explicit **8K context**, **1,024 output tokens**, temperature 0, thinking off, and **2,000 ms command-scope prefill**. The trial read and copied neither saved settings nor credentials.

We wrote the plan and prompts before inference. Seven requests tested:

1. The original prompt and six-record packet, reproducing the earlier routing errors.
2. A compact JSON schema with five explicit predicate booleans and destination arrays.
3. The **same packet** as step 2, adding the documented drop-on-any-true filter rule to the system prompt.
4. Three seven-record batches covering the remaining 21 reference combinations.
5. Seven preselected renamed/reordered records using the unchanged step-3 prompt.

The legacy-to-structured comparison changes both presentation and the packet's explicit assumptions; it cannot isolate formatting's effect. The structured-to-reminder comparison uses identical user input. The plan fixed the reminder candidate for held-out testing before inference, without assuming development success. The model received no held-out answers, and we made no prompt changes after those answers appeared. These related finite cases do not establish broad generalization.

| Request | Acceptance result | Diagnostic |
| --- | --- | --- |
| Original A–F | Legacy calibration: 0/6 correct destination sets | Reproduced the previous errors |
| Structured A–F | Fail: 0/6 sets; 29/30 predicates correct | Predicate truth still became an inverted routing decision |
| Semantics reminder A–F | Inconclusive | JSON fences and unsupported destination spelling; visible routing errors persist |
| Reference held-out batches | Inconclusive as submitted | Exact exporter-reference aliases reveal 0/21 correct sets; 80/105 predicates correct |
| Renamed/reordered held-out batch | Inconclusive as submitted | Exact exporter-reference aliases reveal 0/7 correct sets; 26/35 predicates correct |

“Inconclusive” does not measure a zero-percent semantic score. The structured protocol blocks unknown destinations or prose rather than guessing an interpretation. For the held-out diagnostics, we mapped exact exporter references to their declared labels. After removing that presentation mismatch, routing still fails. Diagnostic normalization permits neither case folding nor arbitrary destination guesses, and never grants a verified label.

All responses ended with `stop`, used 214–577 output tokens, and returned no thinking text. Truncation does **not** explain this trial. We did not test more output, thinking, another runtime, or a different model here. Prefix-cache reuse occurred; this trial provides no performance comparison.

## Acceptance gate and regression coverage

`tests/lib/alloy-routing.mjs` separates predicate evaluation, destination scoring, and a native-receipt gate. Successful fixture verification requires:

- A complete, single JSON answer containing the requested records, five boolean predicates each, and known destinations.
- Correct supporting predicates **and** complete destination sets.
- An independently supplied successful native receipt for the pinned binary and exact fixture fingerprint, including matching input attributes and observations.
- Confirmed native exit with code 0 and closed listeners, using boolean flags rather than truthy strings.

Duplicate keys, including escaped-equivalent keys, missing or duplicated records, extra claims, unknown destinations, and truncated output cannot pass. A model-provided `verified` field cannot certify itself. Receipt hashes bind local inputs and observations; they provide no signed attestation against a malicious receipt author.

The label means `native-synthetic-fixture`, never deployment verification. This code supplies a **repository evaluation gate, not an installed runtime gate**. Every captured model answer keeps its unverified status. Positive unit fixtures exercise the passing contract without claiming a native run.

The initial native check preceded inference. After adding receipt binding and shutdown regressions, we repeated the native check and replayed saved model responses through the final scorer and gate. The evidence includes the final native receipt; it does not claim that the later gate ran inside the original inference coordinator. Coordinator exit success confirms resource cleanup, not model quality.

## Resource safety and disposition

Model admission required **20.15 GiB** available; the initial sample had **20.35 GiB**. We kept that threshold unchanged. The sampler recorded at least **4.10 GiB available RAM** and **26% pressure-free**, with **0 MiB swap growth**, starting from **736.06 MiB** retained swap. Owned frontend and backend processes exited; no recorded groups, listeners, or signal warnings persisted. Offline settings provide no OS network sandbox; sampled guards enforce no memory quotas.

No live configuration, model weights, OS limits, or company services changed. Candidate prompts stay in the evidence; the specialist prompt stays unchanged. The source review skill now distinguishes predicate truth from routing decisions and native fixture evidence from deployment evidence. Applying that documentation still needs a scoped preview and approval.

**Next decision:** keep treating the specialist as an unverified second opinion. For dependable routing answers, use version- and configuration-matched native tests as the authority, with the model explaining evidence rather than deciding delivery. A general installed verifier or a new model/thinking experiment needs a separate slice; this trial provides neither.

## Reproduction

Offline unit, receipt, captured-response, and synthetic-process cleanup tests run without Alloy or model inference:

```sh
mise run test:alloy-routing
```

The separately approved native check runs on request. It requires the reviewed Darwin ARM64 binary and writes task-local scratch evidence, without installing or downloading anything:

```sh
node tests/run-alloy-routing-native.mjs <reviewed-alloy-v1.9.2-binary>
```

Commits exclude inference drivers, downloaded binaries, isolated homes, and large scratch artifacts. The JSON evidence records the two inference driver hashes and exact prompt/response hashes for replay.

## Primary sources

- [Alloy v1.9.2 release and checksum assets](https://github.com/grafana/alloy/releases/tag/v1.9.2).
- [Pinned Alloy filter reference](https://github.com/grafana/alloy/blob/30277f7c6a6c8363a6c7715e17431dbabf93ac69/docs/sources/reference/components/otelcol/otelcol.processor.filter.md): any matching statement drops the telemetry.
- [Pinned Alloy dependencies](https://github.com/grafana/alloy/blob/30277f7c6a6c8363a6c7715e17431dbabf93ac69/go.mod): OTTL/filterprocessor v0.125.0.
- [Pinned OTTL map access](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/8c7038b37fc4432e7a036b3eb53fac6fed79d15a/pkg/ottl/contexts/internal/ctxutil/map.go): absent keys return nil.
- [Pinned OTTL comparisons](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/8c7038b37fc4432e7a036b3eb53fac6fed79d15a/pkg/ottl/compare.go): nil/string inequality and type-specific comparisons.

Source inspection supports the oracle; actual native observations provide the independent runtime check. Neither establishes the behavior of an unexamined deployment.
