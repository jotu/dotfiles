# oMLX 0.8.9 upgrade review

## Formula and ownership

Use upstream formula commit **`77e1ba9d6ab69de43ea56142cad7c37ae4f59f23`**, the [0.8.9 formula bump](https://github.com/jundot/omlx/commit/77e1ba9d6ab69de43ea56142cad7c37ae4f59f23). The release commit itself still contains the 0.8.8 formula; do not substitute the release tag for the reviewed formula commit.

The [pinned formula](https://github.com/jundot/omlx/blob/77e1ba9d6ab69de43ea56142cad7c37ae4f59f23/Formula/omlx.rb) declares:

- Source: `https://github.com/jundot/omlx/archive/refs/tags/v0.8.9.tar.gz`
- SHA-256: `ba9f37369862fd60eab4e24ddc1f3a1c9c37216d5fe484a6d1c08e956f9b48da`
- Python 3.11, Apple Silicon, macOS Sequoia or later, and build-time Rust.
- Optional native kernels through `--with-custom-kernel`, requiring Xcode and Metal tooling. This change does not select that option.

The formula still calls `MacOS.version`. Keep the existing Mise task calling Homebrew rather than adding the formula to Mise's host-package declarations. This review did not rerun the documented formula-evaluation error against a newer Mise release. Chezmoi owns the task, Mise provides the entry point, and Homebrew supplies the runtime's Python environment. No general Homebrew update belongs in that path.

## Splash request compatibility

The [0.8.9 source](https://github.com/jundot/omlx/blob/7053ba8ec993290e17856c317e184a20a4a016f7/omlx/engine/splash.py) declares four unsupported fields: `logit_bias`, `no_repeat_ngram_size`, `repetition_context_size`, and `xtc_probability`. The [server guard](https://github.com/jundot/omlx/blob/7053ba8ec993290e17856c317e184a20a4a016f7/omlx/server.py#L2199-L2204) returns HTTP 400 for non-neutral values. The installed-SDK synthetic request check asserts that the managed specialist omits all four fields; no model inference runs in that check.

According to the [cache-control documentation](https://github.com/jundot/omlx/blob/7053ba8ec993290e17856c317e184a20a4a016f7/docs/admin-api.md), `X-oMLX-Cache: off` bypasses reads. The Splash adapter now supplies a fresh `cache_salt`; supported Splash versions still store the resulting prompt. Do not equate this header with disabling Splash storage, and verify observed cache use in any later performance comparison.

The [Splash documentation](https://github.com/jundot/omlx/blob/7053ba8ec993290e17856c317e184a20a4a016f7/docs/Splash.md) describes the separate external engine. Homebrew's native-kernel option does not rebuild Splash. The new exact-cached-states option can increase recurrent-state storage; leave it unchanged pending separate memory testing.

## Verification boundary

The archive checksum above records upstream's declared value, not an independently recomputed digest. No archive download, Homebrew install, service start, saved-settings inspection, or inference formed part of this upgrade review. Historical trials keep oMLX 0.8.8 and their original cache qualifications. Neither this version bump nor the lifecycle regression tests establish a fix for incorrect Alloy answers.
