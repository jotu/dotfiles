# Local models with oMLX

Both Mac profiles register the oMLX provider at `http://127.0.0.1:8000/v1`. Pi leaves local models out of its default cycling scope. Check the selected model when resuming a session. See [runtime setup and updates](bootstrap.md#omlx-and-mise). Applying the configuration does not download or delete model files.

## Work: Grafana O11y-1 Flash

The work profile uses the [Apache 2.0 MLX conversion of Grafana O11y-1 Flash](https://huggingface.co/manojm321/o11y-1-flash-4bit-mlx/tree/28a2e2a8da91ef9740e23aec9a69aa82a66ed8df) by `manojm321`, not the base model. The installer downloads about 16.1 GB into `~/.omlx-o11y/models` and verifies the three weight hashes before promoting the model. It does not fetch the optional draft model. `mup` updates the runtime, not the weights.

```bash
mise run omlx:model:install        # separate, explicit download
mise run omlx:start                # foreground; stop with Ctrl+C
```

In another terminal, opt in explicitly:

```bash
pi --model omlx/o11y-1-flash-4bit-mlx --no-tools
```

The work server listens on loopback and runs without Splash or a login item. Other local processes can reach the endpoint. Work startup selects the `balanced` memory guard, disables caches, and allows one concurrent request. Personal startup stays unchanged. The managed model settings disable remote code and cap context at 8,192 tokens and output at 1,024 tokens. Stop and rerun the server after changing the model or settings.

### Review startup errors

A probe or memory error does not establish that the user missed confirmation. The lifecycle probes loopback and checks the model and memory before asking permission to start a new server. During an approved owned start, individual metadata timeouts retry within the existing 90-second readiness budget. Memory checks continue between probes; an unready or different-model pre-existing server stays untouched. Persistent startup errors keep their original cause in the tool result rather than appearing as a cancelled confirmation.

Synthetic tests reproduced the timeout/cancellation pair after an approved prompt and now cover recovery and error reporting. They do not prove successful startup on this machine or establish model-answer reliability. The [0.8.9 upgrade review](research/omlx-0.8.9-upgrade.md) records request compatibility and cache-control changes; the historical measurements below keep their original versions.

### Measured work baseline

On an M1 Pro with 32 GiB and oMLX 0.8.6rc2, an initial cold-load test crossed its absolute 1 GiB swap stop limit before completing a request. After closing Firefox, a retry started with 23.15 GiB available and 1,328 MiB of retained swap. The approved retry used three stop conditions: more than 256 MiB of new swap growth, less than 2 GiB available, or memory-pressure free percentage below 10%. These benchmark stop conditions do not run as part of `omlx:start`.

The retry completed with no sampled swap growth. Samples showed minima of 5.55 GiB available RAM and 35% memory-pressure free percentage. Server readiness took 10.70 seconds. Thinking stayed off, temperature stayed at zero, and input cache hits stayed at zero.

| Request | First content | Total | Check |
| --- | --- | --- | --- |
| PromQL, cold model | 13.18 s | 14.46 s | Correct rate expression |
| Same PromQL, warm model | 1.46 s | 2.75 s | Correct rate expression |
| Six-record Alloy packet | 12.81 s | 73.81 s | 0/6 destination sets correct |
| Same packet with filter-semantics reminder | 13.45 s | 65.92 s | 0/6 destination sets correct |

Warm generation ran at about 10.6–10.8 tokens per second. The requests used at most 700 prompt tokens, not the full 8K context. The two Alloy responses completed without truncation but contradicted their destination summaries and exceeded the requested 200-word budget. The reminder stated that any matching filter condition drops the record; it did not repair the analysis. These model errors do not establish a routing defect in a deployment. Independently verify claims and keep the specialist experimental. The server stopped after testing.

### Experimental Splash M1 comparison

A [local comparison on 23 December 2026](research/o11y-splash-m1-trial.md) ran the same pinned Grafana checkpoint with community Splash 1.9.1-m1 and its Qwen3.8 DFlash2 draft. Warm generation increased from about 10 tokens/s to 23–37 tokens/s without sampled swap growth. The warm PromQL response took 8.53 seconds instead of 18.28 seconds. Both engines still scored 0/6 on the routing packet without the reminder; both reminded responses hit the output cap and gave inconclusive results.

That first trial tested standalone Splash. A [follow-up integrated trial](research/o11y-omlx-splash-m1-integrated-trial.md) verified Pi 1.10.0 → oMLX 0.8.8 → Splash M1 with the local draft. Generation ran at about 23–35 tokens/s, with no sampled swap growth and confirmed owned-group shutdown. Repeated PromQL used RAM prefix caching; its 6.51-second time does not measure cache-free performance. A 1,000 ms prefill bound showed no meaningful advantage over 2,000 ms. The final backend enforced the existing Pi catalog's 8K context rather than allocating for a larger automatic context.

Neither trial changed native work settings or enabled Splash in the managed review workflow. The lifecycle guard still blocks external engines; enabling Splash there requires a separate integration change that preserves consent, memory checks, and shutdown. All trial servers stopped. Routing accuracy stays at 0/6.

Keep `gcx` separate. For any later use, select a non-production context explicitly and use a Grafana identity with server-enforced read and query permissions. Do not expose write tools to the model.

## Personal commands

```bash
mise run omlx:model:install [model]   # pins a Hugging Face revision; defaults to qwen3.5-9b-4bit
mise run omlx:start
mise run omlx:restart                 # after changing models or oMLX settings
```

Select a local model with `/model`, or use `/scoped-models` to add it to the Ctrl+P cycle. Applying the managed Pi settings restores the default cycling scope. Nothing pins a local model automatically. A subagent can override the selected model, including with a hosted one, so check its configuration before delegating private content.

## Personal models

| Model ID | Role | Approximate weights | Pi context limit |
|---|---|---|---|
| `qwen3.5-9b-4bit` | Default download; everyday candidate | 6.0 GB | 40,960 |
| `qwen3.5-4b-4bit` | Lightweight candidate | 3.0 GB | 40,960 |
| `gpt-oss-20b-mxfp4-q4` | Experimental reasoning and tool-use candidate | 11.2 GB | 40,960 |
| `Qwen4-35B-A3B-3bit-text` | Experimental text model; separate download | ~24.3 GB | 32,768 |

The installer stages each download separately and keeps the previous model in a hidden backup directory after a replacement, so an update can need space for both copies. An interrupted download leaves its partial directory and restarts on retry. If a forced termination leaves an install lock, confirm that both the installer and its Hugging Face download process have exited before removing the empty `.install-lock` directory.

The Qwen4 entry expects a separate download of [mlx-community/Qwen4-35B-A3B-3bit-text](https://huggingface.co/mlx-community/Qwen4-35B-A3B-3bit-text/tree/4516e87f30a760cf71d80a71b3f36fbdd866242a) into `~/.omlx/models/Qwen4-35B-A3B-3bit-text`; the model installer task does not download it. Its compatibility tokenizer avoids remote code but can differ from the reference tokenizer from Qwen. Chezmoi enables its SSD n-gram offload, disables remote code, and sets a 32,768-token context for Pi's compaction reserve. These settings do not guarantee that long conversations fit in memory.

## Pinned Splash runtimes

The new installer selects **community Splash 1.9.1-m1 for work** and **official Splash 1.9.1 for home**. Each profile uses a reviewed fixed pin rather than resolving `latest`. See the [integration research](research/omlx-splash-profile-integration.md) for source commits, archive hashes and compatibility checks. Home tuning waits for the M4 laptop; current performance work targets the M1 Pro.

Runtime installation support does **not** yet connect the managed startup or review lifecycle to Splash, change the model catalog, or replace saved settings. That integration still needs draft-aware memory checks and owned-child shutdown. Keep the work specialist experimental: its routing score stayed at 0/6.

Before installation, review and approve these three apply targets together:

- `~/.local/libexec/omlx/splash_install.py`
- `~/.local/share/omlx/splash-pin.json`
- `~/.config/mise/conf.d/00-tasks-omlx.toml`

Then, as a separate approved action:

```bash
mise run omlx:splash:install
```

The task needs Python 3.12 or newer, Apple Silicon and macOS 26.4 or newer. The home build also needs M3 or newer. It downloads the fixed archive without inherited proxies or tokens, checks its SHA-256 before extraction, blocks escaping paths and links, and checks release metadata. It runs neither upstream installers nor downloaded code, clears no quarantine attributes, and changes no memory limits. Installation leaves existing Splash copies and all weights untouched.

The version-specific installation lives under `~/.local/share/omlx/runtimes/splash-<version>-arm64-macos26/`. Its `omlx-splash` wrapper forwards version probes unchanged. When serving, the work wrapper appends offline text generation, a fixed 8,192-token context, concurrency/queue limits of 1, and bounded prefill at 2,000 ms with command scope. Work policy follows caller options so a larger context cannot override it. The home wrapper adds none of these flags. The prefill scheduling target does not guarantee a hard stall limit. Existing destinations without matching installation records stop the task rather than allowing replacement. Earlier installer-generated wrappers can also stop the task after a policy change, even with matching receipts; review a migration rather than overwrite them. Interrupted installs can leave a lock: inspect it and confirm the installer has exited before removing it.

Offline tests cover both profile pins, archive rejection, installation conflicts and wrapper arguments. The original M1 archive also passed extraction and metadata checks without launching its code. The integrated M1 path passed the isolated trial linked above. The official archive has not had a local extraction test, and home memory fit needs verification.

## Previous manual Splash setup for Qwen4

The following instructions record the earlier 1.8.0 setup, not the new pinned installer above.

[oMLX can launch Splash as an external engine](https://github.com/jundot/omlx/blob/v0.8.6rc1/docs/Splash.md) for the existing Qwen4 model; Pi still connects to oMLX. Enable Splash per model. The original test used oMLX 0.8.6rc1 and Splash 1.8.0; the managed Mise task now pins the Homebrew formula for oMLX 0.8.9 for both profiles. Splash requires an M3 or later Mac and macOS 26.4 or later. Upgrade oMLX using the [targeted Homebrew procedure](bootstrap.md#omlx-and-mise); changing the task pin alone does not upgrade an existing installation.

Install Splash from the [reviewed formula](https://github.com/incoai/homebrew-tap/blob/733f0c84105c232fc887143b86f7876c2544ddc7/Formula/splash.rb). This pins the tap for installation, not its future updates. Check an existing tap for local changes before moving its checkout. Homebrew owns Splash, separately from Mise.

```bash
(
  set -eu
  export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1
  brew tap incoai/tap https://github.com/incoai/homebrew-tap
  tap_dir="$(brew --repository incoai/tap)"
  test -z "$(git -C "$tap_dir" status --porcelain)" || { echo 'Splash tap has local changes; stop.'; exit 1; }
  git -C "$tap_dir" fetch origin 733f0c84105c232fc887143b86f7876c2544ddc7
  git -C "$tap_dir" checkout --detach 733f0c84105c232fc887143b86f7876c2544ddc7
  brew install incoai/tap/splash
)
```

Download the [DFlash2 draft](https://huggingface.co/RadixArk/Qwen4-35B-A3B-Dflash2/tree/162f0a55c9d0649a91eaf7d4514df15f6c5c95c8) separately (about 754 MiB). Do not overwrite an existing directory:

```bash
(
  set -eu
  model_dir="$HOME/.omlx/models/Qwen4-35B-A3B-Dflash2"
  test ! -e "$model_dir" || { echo 'Draft directory already exists; stop.'; exit 1; }
  env -u HF_TOKEN -u HUGGING_FACE_HUB_TOKEN HF_HUB_DISABLE_IMPLICIT_TOKEN=1 \
    "$(brew --prefix omlx)/libexec/bin/hf" download RadixArk/Qwen4-35B-A3B-Dflash2 \
    --revision 162f0a55c9d0649a91eaf7d4514df15f6c5c95c8 --local-dir "$model_dir"
)
```

Restart oMLX to discover the draft. In **Settings → Integrations → External engines**, check that oMLX finds Splash. Under the Qwen4 model's **Advanced** settings, enable **Use external engine → Splash**. Keep remote code turned off. Chezmoi preserves this choice but does not enable it on other machines. To revert, select the in-process engine in the same model settings.

Splash has its own memory and SSD-cache settings; the Qwen4 PLE-offload toggle in oMLX does not configure Splash. Its persistent SSD-cache limit applies per model and defaults to the oMLX SSD-cache size, which can grow large. Set an appropriate limit in Integrations if needed; cached data can contain conversation-derived state. Keep the memory guard and test short requests before longer contexts. Splash may fit a shorter context than Pi's configured limit. See the [upstream memory and cache notes](https://github.com/jundot/omlx/blob/v0.8.6rc1/docs/Splash.md#memory).

On an M4 Mac with 24 GB, native oMLX 0.8.5 refused to load this model under the dynamic memory ceiling. With oMLX 0.8.6rc1 and Splash 1.8.0, one short text request loaded and generated at about 21 tokens per second; a separate calculator tool-call request succeeded. The first load took about 37 seconds. These smoke tests do not establish quality or long-context performance.

## Memory

The sizes exclude runtime allocations and the KV cache, and the Pi context limit does not guarantee that the model and context fit in memory. Run one model at a time, watch memory pressure and swap, and stop if a model cannot fit. A 12 GB model once hit an approximately 6 GB dynamic ceiling and an HTTP 507 on the author's laptop. Chezmoi keeps the personal profile's `aggressive` memory guard in `~/.omlx/settings.json` and patches that key. Work startup selects `balanced` through its task, without changing OS or Metal memory limits. Do not raise limits without checking available memory.

## Performance and quality

For incorrect model answers, follow the [minimal diagnosis checkpoint](../dot_pi/agent/skills/observability-review/references/model-diagnosis.md) before expanding packets, response schemas, or verification code.

- Qwen3.5 speed depends on native oMLX custom kernels, which the managed Homebrew install does not request. Check the oMLX logs before comparing speed ([kernel guide](https://github.com/jundot/omlx/blob/v0.8.0/docs/custom-kernels.md)).
- Test model loading, tool calls, and response quality locally; results depend on the exact oMLX version.
- The built-in benchmark can upload results and machine metadata to a community leaderboard. Use an isolated network if results must stay local.
- Pi controls Qwen thinking as on or off. GPT-OSS requires reasoning and exposes low, medium, and high effort.
- A short smoke test on an M4 Mac with 24 GB and oMLX 0.8.0 loaded each model separately, and all three found a JavaScript bug and made a calculator tool call. Qwen 4B and 9B ran at roughly 28 and 18 tokens per second. GPT-OSS ran at about 42 including reasoning tokens, but reached about 1.2 GB of swap and hit the 180-token limit. The samples measure neither quality nor long-context speed. Start with Qwen 4B for responsiveness, try 9B for demanding work, and treat GPT-OSS as experimental.

## When to use a local model

Good fits:

- Commit messages from small diffs.
- Short summaries and diff explanations.
- Private or offline work.
- Cheap triage subtasks.

Poor fits; use a hosted model instead:

- Full PR-Agent reviews: the prompts run long, and a dense 9B model already ran too slowly.
- Long agentic coding sessions.
- Security-sensitive final judgments.

## Commit messages

Worktrunk's `[commit.generation]` runs `pi -p --model <provider/model>`, and Pi resolves `omlx/qwen3.5-4b-4bit` from `models.json`, so the local endpoint can write commit messages. The Chezmoi template defaults to a hosted model, and hosted generation can send change content to a remote service (Pi's `--offline` does not stop inference requests). Get task-scoped approval before a hosted request, or use a reviewed local or manual message. To try the local model, copy the command from `dot_config/worktrunk/config.toml.tmpl` into a local override (not this repository) with `--model omlx/qwen3.5-4b-4bit`. Start the server first and read the message before committing.
