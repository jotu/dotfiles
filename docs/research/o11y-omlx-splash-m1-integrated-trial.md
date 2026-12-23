# Grafana O11y-1 Flash through oMLX and Splash M1

Measured on **23 December 2026**, with approval for local synthetic inference on the M1 Pro / 32 GiB laptop. This follows the [standalone trial](o11y-splash-m1-trial.md) and [integration research](omlx-splash-profile-integration.md).

## Result and decision

**The complete Pi → oMLX → Splash M1 → local DFlash2 path works.** The final isolated Pi 1.10.0 process returned the expected PromQL rate expression through oMLX 0.8.8 and Splash 1.9.1-m1. It used no tools or thinking blocks. The final run sampled **zero swap growth**, at least **4.18 GiB available RAM**, and confirmed shutdown of both owned process groups and listeners.

Keep bounded prefill at **2,000 ms, command scope**. A 1,000 ms bound made no meaningful speed difference in these samples. Keep the existing policy without claiming best performance or UI responsiveness. Use an explicit **8,192-token backend context**, matching the existing work Pi catalog, rather than allowing a larger automatic context.

**Routing accuracy: 0/6.** The reminded response contradicted its summary and hit the output cap. Faster inference does not make the specialist reliable.

These task-local trials did not deploy configuration. Managed manual/review startup stays native and blocks external engines. Home keeps its official 1.9.1 source pin; no home inference or tuning ran.

## Components and isolation

- Apple M1 Pro, 16 GPU cores, 32 GiB unified memory, macOS 27.3.1.
- Installed oMLX **0.8.8**, unchanged; community Splash **1.9.1-m1**, source `4d7c15be9d0fbc944912f175c8495c55a001997d`.
- Existing Grafana target `manojm321/o11y-1-flash-4bit-mlx`, revision `28a2e2a8da91ef9740e23aec9a69aa82a66ed8df`.
- Existing local draft `incoai/Qwen3.8-27B-DFlash2`, revision `015e795645c74b1a0eeef3b570031fb62e769bc5`. No weights changed or downloaded again.
- The verified runtime under `~/Library/Application Support/Splash-M1/1.9.1-m1` served these trials. This did not install or activate the new installer-managed runtime location.
- Each run generated a fresh private HOME, oMLX base, settings, and discovery directory with one symlink to the selected target. The trial read and copied neither saved settings nor credentials. The draft stayed outside discovery.
- The allowlisted environment prevented Hub access, telemetry, implicit tokens, inherited proxy use, and Python user-site imports. The frontend used `127.0.0.1:18082`; oMLX assigned a separate loopback Splash port. These flags provide no OS network sandbox.
- oMLX explicitly selected Splash and the absolute local draft. Logs confirmed the pinned backend, draft, and text generation. No second native model load or native fallback occurred.

## Request policy and cache caveat

Sequential requests used the same specialist instruction body, synthetic packet, temperature 0, and thinking-off policy as the standalone trial. PromQL allowed 256 output tokens; Alloy allowed 1,024. The selected engine settings used INT8 KV, BF16 activations, Neural Engine prefill off, one concurrent request, queue size 1, and no SSD cache. oMLX clamped the requested 22 GiB application allocation cap to its admission budget. The trial changed no OS/Metal limits.

**The integrated requests used prefix caching.** Despite `omlx --no-cache` and distinct `cache_salt` values, Splash reused RAM prefixes: 160 cached tokens for repeated PromQL and 128 for each Alloy request. First PromQL reported zero cached tokens. Do not compare the cached warm times below directly with the earlier uncached native/standalone times or attribute the difference to `DFlash` alone.

## Measurements

HTTP client wall-clock seconds and oMLX-reported generation rates:

| Configuration | Cached PromQL total | Alloy total | PromQL tok/s | Alloy tok/s | Reminder tok/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2,000 ms, automatic backend context | 6.53 | 25.82 | 23.07 | 32.01 | 35.35 |
| 1,000 ms, automatic backend context, accepted retry | 6.51 | 25.94 | 23.10 | 31.80 | 35.04 |
| 2,000 ms, explicit 8K backend context | 6.51 | 25.97 | 23.12 | 31.77 | 34.89 |

All three configurations produced identical response hashes for the four HTTP cases. PromQL emitted 144 tokens, Alloy 577, and the reminder hit 1,024. Repeated PromQL's first content arrived in about 0.28 seconds. The reminder took 37.11–37.45 seconds and ended at the output limit.

The final frontend became ready in **11.60 seconds**, before lazy model loading. Its first PromQL request then took **70.98 seconds**, including a reported **62.15-second model load**. Readiness does not measure model-loaded latency. Earlier starts and available RAM differed; the trial did not control file caches or runtime warm-up. These small, ordered samples establish neither a cold-start advantage nor performance distributions.

The final Pi smoke request took **18.60 seconds including CLI startup**. Pi reported 152 output tokens, 158 uncached input tokens, and 128 cached input tokens. It returned the expected rate expression with `stopReason=stop`, no tools, and no thinking blocks. Its request formatting differs from the direct HTTP cases: treat this as an interoperability check, not a comparable latency measurement. The disposable client used the rendered helper for local dispatch, a loopback endpoint override, temperature 0, and no sessions, inherited resources, retries, or hosted fallback. It did not test installed UI consent/events or production dispatcher deployment.

## Explicit context correction

The first two accepted runs configured a 4,096-token frontend limit, but the backend logs reported **28,657** and **65,521** tokens. Inspection of the [oMLX engine construction](https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/engine_pool.py#L2607-L2630) explained the missing argument: when its memory estimate says the requested context cannot fit, oMLX drops the explicit limit and lets Splash plan from the budget. The frontend still caps prompts; the frontend limit does not set the backend allocation limit.

The final adapter appended `--max-context 8192`, matching the existing Pi work catalog. The backend confirmed **context 8K**. The installer-generated work wrapper now carries this policy, along with offline text generation, concurrency/queue limits of 1, and bounded 2,000 ms command-scope prefill. The official home wrapper receives none of these work options. This corrects the launch policy; it does not prove quality or memory fit for an 8K input. All evaluation prompts stayed below 700 tokens.

## Memory and owned shutdown

Startup required **20.15 GiB available**: checkpoint bytes plus one third of the BF16 draft's file size plus 4 GiB. This draft allowance provides a planning heuristic rather than a peak-memory bound. Low-memory starts stayed blocked; the user closed Slack before the first accepted integrated run. Nothing closed applications automatically.

| Sampled metric | 2,000 ms, automatic | 1,000 ms, accepted retry | 2,000 ms, explicit 8K |
| --- | ---: | ---: | ---: |
| Starting available RAM | 20.92 GiB | 21.19 GiB | 23.40 GiB |
| Lowest available RAM | 4.47 GiB | 4.33 GiB | 4.18 GiB |
| Lowest pressure-free percentage | 29% | 27% | 27% |
| Largest swap growth | 0 MiB | 0 MiB | 0 MiB |

Retained starting swap occupied **736.06 MiB**, not zero. The final run recorded 171 memory samples. The watchdog retained the existing stop thresholds: below 2 GiB available, below 10% pressure-free, above 256 MiB new swap, missing metrics, or ten minutes. Sampled checks can overshoot and provide no OS quota.

Before model loading, the adapter registered the Splash watchdog group with the owner. PID ancestry and group checks preceded its acknowledgment; frontend readiness also required the owned oMLX listener PID. Shutdown restricted signals to spawned or checked owned groups, escalated when needed, and checked group absence and listener closure. Cancellation joined startup before taking the resource snapshot. Synthetic checks covered stop/disconnect during socket creation and log opening.

One earlier 1,000 ms trial completed responses but crashed its shutdown verifier on `kill(-group, 0): EPERM`. Accepted safety/timing comparisons exclude it. Independent PID/group and port checks then found nothing remaining. Fifty short synthetic process exit checks reproduced 13 EPERM probes, including a same-user zombie group. The fix treats EPERM as alive/unconfirmed and waits for ESRCH before confirming absence. Denied signals stay unconfirmed and never justify privilege escalation. Fault-injection checks and 50 further synthetic exit checks passed, followed by two successful full runs. The trial stopped no unrelated process.

## Remaining work

[Structured results, hashes, and complete synthetic responses](o11y-omlx-splash-m1-integrated-trial.json) preserve the accepted runs and the discarded trial's limitation. The benchmark drivers, isolated homes, binaries, and raw logs stay in untracked scratch storage.

A separate source integration must share the proven owner between manual startup and Pi, preserve consent and existing-listener non-interference, check the pinned runtime and draft, generate clean settings, and test nested shutdown errors. Review and approve a scoped deployment preview before applying anything. Keep the work specialist experimental, and defer home tuning until working on the M4 laptop.
