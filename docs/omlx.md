# Local models with oMLX

The macOS personal profile adds a local oMLX endpoint (`omlx` provider, `http://127.0.0.1:8000/v1`) to Pi's model cycling scope. Find install and upgrade steps in [bootstrap.md](bootstrap.md#omlx-and-mise). The work profile keeps the oMLX tasks but removes the provider from Pi and its cycling scope. Applying this configuration never deletes model files.

## Commands

```bash
mise run omlx:model:install [model]   # pins a Hugging Face revision; defaults to qwen3.5-9b-4bit
mise run omlx:start
mise run omlx:restart                 # after changing models or oMLX settings
```

Select a model with `/model` or cycle to it with Ctrl+P. Nothing pins a local model automatically. A subagent can override the selected model, including with a hosted one, so check its configuration before delegating private content.

## Models

| Model ID | Role | Approximate weights | Pi context limit |
|---|---|---|---|
| `qwen3.5-9b-4bit` | Default download; everyday candidate | 6.0 GB | 40,960 |
| `qwen3.5-4b-4bit` | Lightweight candidate | 3.0 GB | 40,960 |
| `gpt-oss-20b-mxfp4-q4` | Experimental reasoning and tool-use candidate | 11.2 GB | 40,960 |
| `Qwen4-35B-A3B-3bit-text` | Experimental text model; separate download | ~24.3 GB | 32,768 |

The installer stages each download separately and keeps the previous model in a hidden backup directory after a replacement, so an update can need space for both copies. An interrupted download leaves its partial directory and restarts on retry. If a forced termination leaves an install lock, confirm that both the installer and its Hugging Face download process have exited before removing the empty `.install-lock` directory.

The Qwen4 entry expects a separate download of [mlx-community/Qwen4-35B-A3B-3bit-text](https://huggingface.co/mlx-community/Qwen4-35B-A3B-3bit-text/tree/4516e87f30a760cf71d80a71b3f36fbdd866242a) into `~/.omlx/models/Qwen4-35B-A3B-3bit-text`; the model installer task does not download it. Its compatibility tokenizer avoids remote code but can differ from the reference tokenizer from Qwen. Chezmoi enables its SSD n-gram offload, disables remote code, and sets a 32,768-token context for Pi's compaction reserve. These settings do not guarantee that long conversations fit in memory.

## Memory

The sizes exclude runtime allocations and the KV cache, and the Pi context limit does not guarantee that the model and context fit in memory. Run one model at a time, watch memory pressure and swap, and stop if a model cannot fit. A 12 GB model once hit an approximately 6 GB dynamic ceiling and an HTTP 507 on the author's laptop. Chezmoi keeps the `aggressive` memory guard in `~/.omlx/settings.json` and patches only that key. Do not raise limits without checking available memory.

## Performance and quality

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
