# Dependency upgrade review — November 2026

> Historical record. Later changes dropped the MCP adapter and its integration tests; see the MCP section of `docs/pi.md`.

This review covers the pins changed in the accompanying update, not a full security audit. Applying Chezmoi targets or installing host tools requires separate approval; repository tests do not establish live compatibility.

## Pi and MCP

- Pi 1.7.0 removes install telemetry and changes terminal resume handling. Pi 1.6.1 also migrates cache-miss notice settings. The repository has no references to the removed settings. Review the [Pi changelog](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/CHANGELOG.md#170---2026-11-27) and installed subagent changes before an approved installation.
- Adapter 7.0.1 supports Pi 1.x in its [published peer dependencies](https://registry.npmjs.org/pi-mcp-adapter/7.0.1). Adapter 5.2 includes the fix for [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h), which also stops cross-host OAuth redirects. Versions 5–7 change configuration discovery, tool exposure, scripting and semantic search. Follow the [migration guidance](../pi.md#mcp-adapter-7-migration) before applying; the review did not inspect private MCP settings or servers. [Adapter changelog](https://github.com/nicobailon/pi-mcp-adapter/blob/v7.0.1/CHANGELOG.md)
- Worktrunk 0.83.0 includes worktree safety fixes. The upstream Pi extension did not change from 0.82.0. [Release](https://github.com/max-sixty/worktrunk/releases/tag/v0.83.0), [comparison](https://github.com/max-sixty/worktrunk/compare/v0.82.0...v0.83.0)

## Other host tools

- Chezmoi 2.74.2 provides patch fixes; Vale 3.29.0 changes parsing and matching, so compare diagnostics when upgrading. `hk` 2.14.0 adds opt-in functionality; keep its CLI and `Pkl` import aligned. [Chezmoi](https://github.com/twpayne/chezmoi/releases/tag/v2.74.2), [Vale](https://github.com/vale-cli/vale/releases/tag/v3.29.0), [`hk`](https://github.com/jdx/hk/releases/tag/v2.14.0)
- Yarn 4.19.0 fixes linking, registry isolation and shell behavior. Renovate must query `@yarnpkg/cli-dist`, not the Yarn Classic `yarn` package. [Release](https://github.com/yarnpkg/berry/releases/tag/%40yarnpkg%2Fcli%2F4.19.0), [npm metadata](https://registry.npmjs.org/@yarnpkg/cli-dist/latest)
- Skills 1.9.1 includes argument, lock and symlink changes since 1.7.6. The Matt skill update changes workflow instructions, which remain subordinate to repository and user approval rules. Refreshing tracked skills can overwrite local edits. [CLI comparison](https://github.com/vercel-labs/skills/compare/v1.7.6...v1.9.1), [skill comparison](https://github.com/mattpocock/skills/compare/49dd158d1076134a641b33efb035946536778336...bbadaa631c37af594e5a05c9cefacd9956136b18)
- Proton's [stable manifest](https://proton.me/download/pass-cli/versions.json) identifies 2.7.1. An independent hash of the published macOS ARM64 artifact matched the manifest before updating the version and checksum together. Runtime migration needs verification.
- The oMLX tap retains its existing commit. The newer formula adds the `cluster` extra and discovery dependencies; defaults, network exposure and model compatibility need more review and local testing. Updating the tap pin alone would not upgrade an already installed formula. [Formula comparison](https://github.com/jundot/omlx/compare/2165e75726ba83d9651dbaced61c97728da77bba...cf6abf1ca379e4d1b19fc09b546245d2a3d11062)

## Verification

The offline suite passed with isolated Mise state and the candidate repository tools. A disposable Pi 1.7.0 session loaded adapter 7.0.1 and the managed extensions, then called a synthetic local MCP server through the adapter's runtime event. The skills 1.9.1 CLI installed and listed one pinned Matt skill in a disposable home. No host configuration or installed skills changed.

The 20 follow-up integration tests use the actual Pi tool pipeline with a synthetic model stream and local stdio server. They verify proxy and `codemode` calls, headless approval requirements, broker denial and one-call grants, nested Pi `tool_call` denial, project admission, and default/opt-out roots. Denied tool calls never reach the server's tool-call boundary; blocked project servers never start. Tool approval alone does not prevent server startup for discovery. These tests use an isolated home and in-memory model credentials, and fail on unexpected JavaScript fetches; they do not provide OS or network isolation.

The adapter proxy reports approval and project-admission failures in `details.error`, without setting its outer `isError` flag. A `codemode` script can finish successfully while returning a nested MCP error result. The tests check these error details and actual server calls rather than treating outer completion as proof of tool success.

Run `bash tests/run-pi-untrusted-tool-results-integration.sh /absolute/approved-pi-sdk-directory` after a separately approved local installation of the managed Pi and adapter versions in that directory. The runner never installs packages and rejects version mismatches. A two-minute process-group deadline stops the whole run, with forced termination after a short grace interval, including ordinary fixture children. It replaces individual Node test timeouts so unfinished test bodies cannot overlap later tests after cancellation. We removed the supervisor's offline tests. `tests/run-with-deadline.mjs` stays for the opt-in integration runner because macOS lacks `timeout` and the run needs process-group cleanup. Children that deliberately create separate process groups can escape this cleanup; it does not provide containment. The opt-in Mise task `test:pi:untrusted-tool-results:integration` takes the directory through `PI_TOOL_RESULTS_TEST_SDK`; the offline suite does not require downloaded Pi packages.

Still unverified: real MCP servers and OAuth; interactive personal/work profiles and user-scoped subagent results; live headless project-scoped subagent denial; disposable Obsidian-vault `/learn` creation and cancellation. Existing offline fixtures cover safety-gate and learning-capture logic, not these live checks.

## CI

Artifact 7 and CodeQL 4 use Node 24; artifact 7 requires a sufficiently recent Actions runner. Existing inputs and permissions remain supported by the reviewed upstream definitions. The workflow now enables `fail_on_publish_error` so Scorecard API rejection fails CI; transient publication outages still produce warnings. Scorecard still references its container image by tag rather than digest. Confirm actual publication and code-scanning results after CI runs. [Artifact](https://github.com/actions/upload-artifact/releases/tag/v7.0.2), [CodeQL](https://github.com/github/codeql-action/releases/tag/v4.39.5), [Scorecard](https://github.com/ossf/scorecard-action/releases/tag/v2.6.0), [mise action](https://github.com/jdx/mise-action/releases/tag/v5.3.0)
