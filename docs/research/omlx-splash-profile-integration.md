# oMLX → Splash: profile integration research

Checked **23 December 2026**, using public documentation, tagged source and unauthenticated release/model metadata. Research ran no installer or inference and read no weights or home settings. The supplied [video](https://www.youtube.com/watch?v=n66-meCv41Y) motivates the integration, not transferable memory or speed settings; research did not review its contents.

## Profile boundary

- **Work, M1 Pro / 32 GB:** keep one target: Grafana O11y-1 Flash, `manojm321/o11y-1-flash-4bit-mlx` revision `28a2e2a8da91ef9740e23aec9a69aa82a66ed8df`; select community **Splash 1.9.1-m1**. Keep the installed `incoai/Qwen3.8-27B-DFlash2` revision `015e795645c74b1a0eeef3b570031fb62e769bc5`. These supplied requirements agree with the [existing trial](o11y-splash-m1-trial.md), not a new local inventory.
- **Home, M4 / 24 GB:** keep one target: `mlx-community/Qwen4-35B-A3B-3bit-text` revision `4516e87f30a760cf71d80a71b3f36fbdd866242a`; select official **Splash 1.9.1**. Its [published config][qwen-config] specifies affine 3-bit/group-64, `qwen4_moe_text`, hidden size 2048 and vocabulary 248320. Do not replace it with a 4-bit/GGUF example.
- Use the confirmed installed **oMLX 0.8.8**, not the earlier release-candidate version in existing setup prose. Research source pin: [`9e7ef0703f902d0bbcdd5e61f707aef590cc9359`](https://github.com/jundot/omlx/commit/9e7ef0703f902d0bbcdd5e61f707aef590cc9359).

## Verified stable runtime pins

Both `/releases/latest` responses and the recent release lists identify these newest non-draft, non-prerelease releases. The `-m1` suffix does **not** imply a GitHub prerelease flag. Both releases report **`immutable: false`**: version-specific URLs do not guarantee immutable assets. Enforce the pinned SHA-256; do not resolve `latest` during installation. [Official metadata][official-meta], [M1 metadata][m1-meta].

| Profile | Version; publication UTC | Source commit | CLI archive bytes | Archive SHA-256 |
| --- | --- | --- | ---: | --- |
| Home | `1.9.1`; `2026-12-21T09:17:53Z` | `4250b8664936b2cfb21d556bea517c9dfe1961a8` | 126209372 | `67166819ab453bf2ffa222d77ff50bfbe1e08e7b7c54a100a3606fe1c158df94` |
| Work | `1.9.1-m1`; `2026-12-22T07:30:42Z` | `4d7c15be9d0fbc944912f175c8495c55a001997d` | 137211306 | `9d12028bcb455cd5c3fda364be2c904c10576499db23e9bd368026b5da3b1289` |

Exact CLI archive URLs:

```text
https://github.com/incoai/splash/releases/download/1.9.1/splash-1.9.1-arm64-macos26.tar.gz
https://github.com/paperniuk/splash/releases/download/1.9.1-m1/splash-1.9.1-m1-arm64-macos26.tar.gz
```

The published `.sha256` sidecars confirm both archive digests; official [`SHA256SUMS`](https://github.com/incoai/splash/releases/download/1.9.1/SHA256SUMS) agrees. Research verified metadata, not independent downloads/hashing of the archives. Optional official Homebrew bottle: `https://github.com/incoai/splash/releases/download/1.9.1/splash-1.9.1.arm64_tahoe.bottle.tar.gz`, 104183998 bytes, SHA-256 `b0df907a5bed7ce4bfc925ddad75b66a33a951d4e8aeabf7eba499d8c00e9d46`. [Release metadata][official-meta].

### Manual installation design, not run

- Both builds require Apple Silicon and macOS **26.4+**; official Splash needs M3+, community Splash targets M1/M2. [Official README](https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/README.md), [M1 release][m1-release].
- Avoid executing `install-m1.sh`: it clears quarantine with `xattr -dr`, replaces an existing version directory, updates `current`, and invokes the launcher. Published script SHA-256: `3ada676673e9cfe25f0109bddfc5a364a420d25c2257a8acc9d44be9ce02f842`; do not run it for this task. [Script][m1-installer].
- Proposed installer: fetch the fixed archive, verify its hard-coded digest before extraction, check archive paths/links, extract into a fresh staging directory, verify `release.json` version/source metadata, then promote without overwriting an unrelated destination. Preserve quarantine and permissions; stop for OS approval if blocked. No `sudo`, `xattr`, Gatekeeper changes, Homebrew mutation or automatic pruning.
- The archive has one top-level directory and bundles `python/bin/python3`, `install/launcher.py`, `engine/` and `release.json`. A version-specific wrapper should `exec "$RUNTIME/python/bin/python3" -s -u "$RUNTIME/install/launcher.py" "$@"`, with `PYTHONDONTWRITEBYTECODE=1`; use absolute paths and preserve arguments. This follows the [package builder][packaging], not the checkout's source-build launcher. Set `integrations.splash_path` to this wrapper, **not** `engine/splash`. Keep `splash` and `splash-m1` separate; avoid a mutable `current` link for the managed pin.

## oMLX 0.8.8 configuration contract

Web UI: **Settings → Integrations → External engines**, then model **Advanced → Use external engine → Splash**. Global fields live under `settings.json`'s **`integrations`** object; model fields belong to that model's settings. [Guide][omlx-guide], [settings source][settings], [model settings][model-settings].

| Key | Verified behavior |
| --- | --- |
| `integrations.splash_path` | Explicit executable path wins. Otherwise search `PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, then `~/.local/bin`; prefer `splash-m1` on M1/M2, `splash` elsewhere, with fallback. Explicit pin avoids fallback. |
| Model `external_engine: "splash"` | Selects Splash, not a standalone proxy. An incompatible/missing selected engine fails loading rather than falling back to native. |
| Model `dflash_draft_model` | Accepts a discovered helper ID **or an absolute local directory**; oMLX tries it before discovered helpers. This needs no separate `splash_draft_path` field or native `dflash_enabled` switch. |
| Model `max_context_window` | Explicit `--max-context`, capped by family/version. Otherwise Splash fits context to budget; oMLX adopts the resulting limit. |
| `integrations.splash_max_memory_gb` | GiB converted to bytes for `--max-memory`, limited by the oMLX admission ceiling and other loaded models. Empty uses the oMLX estimate for context. |
| `integrations.splash_kv_format` | `--kv-format`; default `int8`, with `bf16` available; `nvfp4` requires Qwen4 and Splash 1.8+. |
| `integrations.splash_activations` | `--activations`; oMLX defaults to `bf16`, not Splash's family-dependent defaults. |
| `integrations.splash_ssd_cache_gb` | GiB → per-model `--max-cache-disk`; `0` disables SSD cache. Empty inherits the oMLX SSD allowance. No writable oMLX SSD cache, or hot-cache mode, also forces `0`. |
| `integrations.splash_ane_prefill` | Defaults true; false adds `--disable-ane`. Native oMLX ANE settings do not govern Splash. |
| `integrations.splash_max_concurrent_requests` | `--max-concurrent-requests`; set **1** for this one-request lifecycle. Empty leaves Splash's default **4**. |

Source for actual resolution, memory clamping and command construction: [engine pool][pool], [Splash engine][engine]. Native MTP/DFlash/TurboQuant/PLE-offload toggles do not tune the external engine. Keep `trust_remote_code: false`. [Guide][omlx-guide].

### Draft discovery and pins

- Discovery uses checkpoint configuration, not folder spelling: draft/assistant/MTP architecture markers or `dflash_config` identify helpers. Splash matching specifically requires architecture **`DFlash2DraftModel`**, matching hidden size/vocabulary and `num_target_layers`; Qwen4 requires the latter **null**. Local directory names can carry a revision suffix. Helpers do not act as ordinary chat targets. [Discovery source][discovery], [engine][engine].
- Explicit `dflash_draft_model: "/absolute/pinned/draft"` avoids adding the drafts directory to the model search roots, and prevents accidental selection of another discovered compatible draft. A mismatched configured draft can fall through to discovered helpers: check the path/config/weights first to enforce strict pinning. [Pool][pool], [engine][engine].
- Work draft `model.safetensors`: **3848817896 bytes**, SHA-256 `67fc76d68dc5a9415511a4f394ef744d67510cd20e93b37cc2cc7d28e4bab65c`. [Pinned LFS metadata][work-draft].
- Existing documented compatible home draft: `RadixArk/Qwen4-35B-A3B-Dflash2` revision `162f0a55c9d0649a91eaf7d4514df15f6c5c95c8`; weights **790326352 bytes**, SHA-256 `50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d`. Its published config matches the oMLX Qwen4 draft checks; this establishes source compatibility, not a new runtime test. [Metadata][home-draft].
- Splash 1.9.1 now defaults to `incoai/Qwen4-35B-A3B-DFlash2`, a fine-tune of the former RadixArk draft. If changing the draft, pin revision `c5a9152602aa9af9165e518f1df3aa09688217fe`; weights **790326328 bytes**, SHA-256 `9b707b7f542bedc150929ccaa303f1d9a86214d9ea8dabdb24f09189373881a1`. Do **not** assume identical weights. [Family source][families], [metadata][new-home-draft].

## Offline operation and M1 tuning

- Integrated oMLX stages local target files as symlinks in `<base>/splash/hub`, sets `HF_HUB_CACHE` there and `HF_HUB_OFFLINE=1`, and starts Splash with **`--offline --draft-model /resolved/local/draft`**. First staging may read/hash the whole target; an HF snapshot skips that hashing. This launch path downloads no draft. [Guide][omlx-guide], [engine][engine].
- Standalone local mode also accepts **`--model local/name --model-dir /absolute/target --draft-model /absolute/draft --offline`**. Missing draft files fail, not download. Without explicit draft, local mode searches cached family drafts and fails if absent; normal Hub-ID mode without offline can download both. Qwen4 needs local tokenizer files or its compatibility tokenizer; the pinned text checkpoint lists `tokenizer.json` and `tokenizer_config.json`. [Local model contract][models], [local implementation][local], [target listing][qwen-list].
- Isolated `HOME` works for packaged CLI paths, but **does not provide isolation**. The oMLX child environment inherits almost everything except four Python variables. Start oMLX with an environment allowlist, isolated writable `HOME`/`TMPDIR`, no tokens/proxy credentials, implicit HF tokens off, and offline flags. `SPLASH_DATA_DIR` requires an absolute path; it redirects models/key, **not** runtime locks/pin ownership, which follow `HOME`. [Environment source][engine], [path source][paths]. These flags provide no OS network sandbox.
- M1 1.9.1 exposes **`--prefill-mode bounded`** (default), **`--prefill-bound-ms 2000`**, **`--prefill-bound-scope buffer|command`** (default `buffer`). `SPLASH_PREFILL_BOUND_MS` and `SPLASH_PREFILL_BOUND_SCOPE` supply the latter two defaults. Whole-command scope bounds more work than the default per-Metal-buffer scope; keep the trial's explicit `command` scope for comparison. [Option definitions][m1-options].
- oMLX 0.8.8 has **no integration keys forwarding these prefill options**. A profile-specific launcher can inject the M1 flags for `serve`, forwarding `--version` unchanged. The two environment defaults offer another supported route, but do not select prefill mode. Do not pass community-specific flags to the official build. [Command construction][engine], [M1 options][m1-options].
- M1 prefill measures prior work, uses multiples of 128 rows, and adapts after display-stall aborts: switch to command scope, then halve toward 500 ms. This gives a scheduling target, not a hard watchdog guarantee. `--contended-prefill-rows` defaults 256 and affects competing decodes; concurrency 1 avoids that contention. [M1 scheduler notes][m1-internals].
- Initial **candidate**, not a proven integrated preset: context 4096, concurrency 1, INT8 KV, BF16 activations, SSD cache 0, ANE off, explicit M1 bounded/2000/command. The standalone trial used 22 GiB Metal budget; oMLX may clamp below this. Account for target + draft + scratch, headroom and existing swap; do not raise OS/Metal limits to force loading. `--max-memory` caps Metal allocations, **not combined RSS**. [Trial](o11y-splash-m1-trial.md), [memory contract][server].
- ANE prefill calibrates dense feed-forward layers; it can add startup work/memory, and `--disable-ane` avoids it. M1-specific `--ane-ffn-share` and `--ane-ffn-minimum-rows` exist, but no source establishes an optimal setting for this M1 Pro. Splash's published 3-bit affine support includes groups 32/64/128, and Splash supports Qwen4 from 1.7.6; this supports keeping the existing 3-bit target. It does **not** establish its memory fit or speed under 1.9.1 on a 24 GB M4. PLE/expert streaming has its own auto planning, independent of native oMLX offload. [Formats][models], [server options][server], [guide][omlx-guide].

## Ownership, verification gaps and acceptance

- oMLX launches one Splash subprocess per loaded model on a free loopback port, with a random API key in the environment, `--no-webui` and `--idle-release off`. A watchdog shell leads a new session/process group. Normal unload sends group SIGTERM, waits up to 60 seconds, then SIGKILL and waits again. [Engine][engine].
- Watchdog polls oMLX and its child every 2 seconds and sends **`SIGTERM`**, without escalation, to its group after parent loss. Do not treat the documentation's two-second cleanup claim as proof that an unresponsive descendant has exited. The managed owner should stop its own oMLX/process tree and verify descendant exit/listener closure before considering memory released; never `pkill splash` or adopt or stop an unrelated listener. [Watchdog/stop source][engine].
- Still unverified: integrated startup/errors/cancellation/shutdown; actual pinned archive layout/signatures; home 3-bit memory/quality/tool calls on 1.9.1; longer work prompts/ANE benefit. The standalone work trial generated about 24–37 tok/s without sampled swap growth but scored **0/6 routing accuracy**. Speed does not establish reliability. Later acceptance needs isolated-home, offline, one-target tests, missing-draft rejection without downloads, command capture, memory checks and owned-child cleanup. No implementation or performance claim follows from this research alone.

[official-meta]: https://api.github.com/repos/incoai/splash/releases/latest
[m1-meta]: https://api.github.com/repos/paperniuk/splash/releases/latest
[m1-release]: https://github.com/paperniuk/splash/releases/tag/1.9.1-m1
[m1-installer]: https://github.com/paperniuk/splash/releases/download/1.9.1-m1/install-m1.sh
[omlx-guide]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/docs/Splash.md
[settings]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/settings.py#L1033-L1160
[model-settings]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/model_settings.py
[engine]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/engine/splash.py
[pool]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/engine_pool.py#L2335-L2645
[discovery]: https://github.com/jundot/omlx/blob/9e7ef0703f902d0bbcdd5e61f707aef590cc9359/omlx/model_discovery.py#L155-L220
[packaging]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/dev/tools/package.py
[models]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/docs/models.md
[server]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/docs/server.md
[local]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/install/local.py
[paths]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/install/paths.py
[families]: https://github.com/incoai/splash/blob/4250b8664936b2cfb21d556bea517c9dfe1961a8/install/families.py#L194-L205
[m1-options]: https://github.com/paperniuk/splash/blob/4d7c15be9d0fbc944912f175c8495c55a001997d/server/serve_options.py#L1260-L1345
[m1-internals]: https://github.com/paperniuk/splash/blob/4d7c15be9d0fbc944912f175c8495c55a001997d/docs/internals.md#L4155-L4178
[qwen-config]: https://huggingface.co/mlx-community/Qwen4-35B-A3B-3bit-text/blob/4516e87f30a760cf71d80a71b3f36fbdd866242a/config.json
[qwen-list]: https://huggingface.co/api/models/mlx-community/Qwen4-35B-A3B-3bit-text/revision/4516e87f30a760cf71d80a71b3f36fbdd866242a
[work-draft]: https://huggingface.co/api/models/incoai/Qwen3.8-27B-DFlash2/revision/015e795645c74b1a0eeef3b570031fb62e769bc5?blobs=true
[home-draft]: https://huggingface.co/api/models/RadixArk/Qwen4-35B-A3B-Dflash2/revision/162f0a55c9d0649a91eaf7d4514df15f6c5c95c8?blobs=true
[new-home-draft]: https://huggingface.co/api/models/incoai/Qwen4-35B-A3B-DFlash2/revision/c5a9152602aa9af9165e518f1df3aa09688217fe?blobs=true
