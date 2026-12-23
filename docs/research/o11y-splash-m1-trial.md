# Grafana O11y-1 Flash with Splash M1

Measured on **23 December 2026**, after approval to install the community runtime, download its draft, and run a local trial.

## Result

**The existing Grafana model runs with Splash M1 on this M1 Pro and generates faster than the installed native oMLX setup. Accuracy still needs independent verification.** Warm PromQL finished in 8.53 seconds instead of 18.28 seconds. The six-record Alloy response finished in 27.48 seconds instead of 78.28 seconds, but both engines returned the same incorrect destination summary: **0/6 correct**.

This tested standalone Splash, not the external-engine integration in oMLX or the managed specialist lifecycle. Saved specialist settings and startup stayed native. Both trial servers stopped; neither endpoint still listens.

## Pinned components

| Component | Version or revision |
| --- | --- |
| Machine | Apple M1 Pro, 16 GPU cores, 32 GiB unified memory, macOS 27.3.1 |
| Native engine | Installed oMLX **0.8.8**, unchanged by this trial |
| Splash engine | Community **1.9.1-m1**, source commit `4d7c15be9d0fbc944912f175c8495c55a001997d` |
| Existing model | `manojm321/o11y-1-flash-4bit-mlx` at `28a2e2a8da91ef9740e23aec9a69aa82a66ed8df` |
| New draft | `incoai/Qwen3.8-27B-DFlash2` at `015e795645c74b1a0eeef3b570031fb62e769bc5` |

The setup check on the previous day reported oMLX 0.8.6rc2. The actual native run used **0.8.8**, according to its recorded executable path and a later version check. This trial did not upgrade oMLX.

The target preserves Grafana's Qwen3.8-27B fine-tune rather than substituting base Qwen. Splash accepted its local architecture and affine 4-bit/group-64 weights. Its DFlash2 draft differs from the optional O11y MTP checkpoint. Sources: [target card](https://huggingface.co/manojm321/o11y-1-flash-4bit-mlx/blob/28a2e2a8da91ef9740e23aec9a69aa82a66ed8df/README.md), [draft](https://huggingface.co/incoai/Qwen3.8-27B-DFlash2/tree/015e795645c74b1a0eeef3b570031fb62e769bc5), [M1 release](https://github.com/paperniuk/splash/releases/tag/1.9.1-m1).

Installation verified the release archive's published SHA-256, `9d12028bcb455cd5c3fda364be2c904c10576499db23e9bd368026b5da3b1289`. It did not run the upstream installer or clear quarantine attributes. The pinned runtime lives under `~/Library/Application Support/Splash-M1/1.9.1-m1`, with a new launcher at `~/.local/bin/splash-m1`. No existing launcher changed.

The draft occupies 3,848,817,896 bytes on disk; SHA-256: `67fc76d68dc5a9415511a4f394ef744d67510cd20e93b37cc2cc7d28e4bab65c`. It lives under `~/.omlx-o11y/drafts/Qwen3.8-27B-DFlash2-015e795645c74b1a0eeef3b570031fb62e769bc5`. All three existing target shards matched the managed installer's hashes. The trial neither downloaded them again nor edited them.

## Method

- Separate, sequential servers used `127.0.0.1:18081` (Splash) and `127.0.0.1:18080` (native). No requests to Grafana, credentials, hosted inference, built-in benchmark uploads, or tools.
- Both launchers used an allowlisted environment and an isolated `HOME`; inference stayed offline. Native used a separate base directory with a link to the existing model, not the saved work configuration. Neither engine ran remote model code.
- Both engines received the same [specialist instruction body](../../dot_pi/agent/agents/observability-specialist.md) and [synthetic routing packet](../../dot_pi/agent/skills/observability-review/references/audit-routing-evaluation.md). Expected destinations stayed outside the model's context.
- Temperature 0, thinking off, one concurrent request, 4,096-token context. PromQL allowed 256 output tokens; Alloy allowed 1,024. The instruction requested at most 200 words.
- Splash used `--model local/o11y-1-flash-4bit-mlx`, the local target and pinned local draft, `--language-only`, `--offline`, `--no-webui`, `--max-memory 22G`, `--max-cache-disk 0`, and bounded prefill at 2,000 ms per command. Neural Engine prefill stayed off. Target KV used the INT8 default.
- Native oMLX used the existing `balanced` memory guard, no cache, and its normal VLM path on text requests. This compares two complete engine configurations, not the isolated effect of speculative decoding.
- Every request reported zero cached prompt tokens. Splash requests used distinct `cache_salt` values to avoid prefix reuse; native caching stayed off.

PromQL input:

```text
Write one PromQL expression for the per-second rate over 5 minutes of http_requests_total, grouped by service. Briefly explain the expression.
```

The reminder case prefixed the routing packet with:

```text
A filter drops a record if ANY listed condition matches. Evaluate fan-out branches independently.
```

## Measurements

Client times measure wall-clock seconds from sending a request. Each engine supplies its own decoding rate; their token accounting differs slightly. Outputs can differ across engines, even with greedy decoding.

| Request | Native first content | Splash first content | Native total | Splash total | Native tok/s | Splash tok/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PromQL, first after readiness | 13.90 | 2.48 | 28.29 | 8.49 | 9.79 | 23.78 |
| Same PromQL, warm model | 4.01 | 2.44 | 18.28 | 8.53 | 10.02 | 23.48 |
| Six-record Alloy packet | 13.15 | 9.57 | 78.28 | 27.48 | 9.99 | 32.16 |
| Alloy with semantics reminder | 14.32 | 9.78 | 114.89 | 37.52 | 10.18 | 36.88 |

Splash emitted 144 tokens for each PromQL response, 577 for Alloy, and 1,024 for the reminder. Native emitted 143 tokens for each PromQL response, 651 for Alloy, and 1,024 for the reminder. Different output lengths contribute to the elapsed-time differences. One run per request does not establish distributions or general throughput guarantees.

Server readiness took **75.26 seconds for Splash** and **53.76 seconds for native** in this sequence. Native then loaded the model during the first request. The table excludes time before readiness, so it does not show a faster cold launch. Splash's first start included calibration; the trial did not measure repeated starts.

### Correctness

- Both PromQL runs on both engines returned `sum by (service) (rate(http_requests_total[5m]))`.
- Both Alloy responses without the reminder began with the same incorrect summary: A management/Cloud; B Cloud; C audit; D Cloud; E management/Cloud; F audit. All six sets fail the fixture's expected destinations. These responses completed with `finish_reason=stop`.
- Both reminded responses contradicted their initial summaries while attempting corrections and ended with `finish_reason=length`. Classify them as **inconclusive**, not passes, even where individual later explanations match expectations.
- The trial covered no Grafana tool calling, production telemetry, incident investigation, vision, or long-context quality. Faster output does not establish specialist reliability.

[Structured results and complete synthetic responses](o11y-splash-m1-trial.json) preserve the measurements for inspection.

## Memory and cleanup

An earlier preflight refused to load at 13.17 GiB available. After the user quit Firefox and Outlook, Splash started with **21.37 GiB** available; native later started with **21.53 GiB**. Pre-existing swap occupied **840.12 MiB**, not zero.

The test required checkpoint size plus 4 GiB available before native startup. Splash added a planning allowance of one third of the BF16 draft's file size, yielding **20.15 GiB** required; this heuristic does not predict peak RSS. A one-second watchdog would stop for less than 2 GiB available, more than 256 MiB new swap, below 10% pressure-free, missing metrics, or a ten-minute lifetime. Sampled limits provide no OS quotas.

| Sampled metric | Native | Splash |
| --- | ---: | ---: |
| Lowest available RAM | 4.74 GiB | 3.77 GiB |
| Lowest pressure-free percentage | 30% | 23% |
| Largest swap growth | 0 MiB | 0 MiB |

No stop threshold fired. Both owned servers exited; the final listener check found neither endpoint. The trial changed no OS/Metal memory limits. The runtime and draft stay installed; managed specialist configuration stays unchanged.

## Next decision

Splash offers a credible **opt-in speed improvement** for this model on this Mac. The managed lifecycle allows native inference and blocks an external engine. A follow-up should preserve consent, offline local inference, draft-aware memory preflight, one-model/concurrency limits, and ownership-aware shutdown while testing the actual oMLX-to-Splash integration. Keep the known routing error visible.
