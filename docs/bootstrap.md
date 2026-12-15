# New machine bootstrap

Setup for a new Apple Silicon macOS machine. Return to the [README](../README.md) for daily commands. Mise manages host packages and CLI tools.

The checked-in `bootstrap` helper runs the platform checks and initializes Chezmoi from `git@github.com:jotu/dotfiles.git` by default (`mise exec -- chezmoi init ...`). It deliberately stops before applying files. Set `DOTFILES_REPO_URL` to use a different repository. Run it from a checked-out copy after the machine has GitHub access.

## macOS

The macOS setup targets Apple Silicon and uses standalone Mise with its Homebrew-compatible package backend. The baseline does not require real Homebrew; the personal oMLX setup does. Install Mise first:

```bash
curl -fsSL https://mise.run | sh
export PATH="$HOME/.local/bin:$PATH"

eval "$(mise activate zsh)"
mise use --global gh@latest
```

Authenticate GitHub using the existing SSH setup or `gh`, then run the checked-in bootstrap helper. The helper installs Chezmoi through Mise and initializes this repository by default; set `DOTFILES_REPO_URL` first when using another repository:

```bash
gh auth login --hostname github.com --git-protocol ssh
bash bootstrap
# Or: DOTFILES_REPO_URL=git@github.com:you/dotfiles.git bash bootstrap
mise exec -- chezmoi edit-config
mise exec -- chezmoi data
mise exec -- chezmoi diff
mise exec -- chezmoi apply
mise install ruby
mise exec -- mise bootstrap packages status
mise exec -- mise bootstrap packages apply --dry-run
mise exec -- mise bootstrap packages apply
~/.local/bin/mise-github install
```

`mise-github` supplies a scoped GitHub token so tool downloads avoid anonymous API rate limits; see [git-identity.md](git-identity.md).

After installing tools, run `mise run pi:shared-skills:install` to install the shared skills on a fresh machine. Or run `mup`; see [Pi setup](pi.md#subagents). Tool installation alone does not install these skills.

Mise installs the declared macOS formulae and casks into `/opt/homebrew`. Keep those declarations under Mise ownership: use Mise to upgrade them rather than running a general `brew upgrade`.

### Local-model setup

Both Mac profiles can install oMLX. If you lack Homebrew, follow the reviewed [Homebrew](https://brew.sh/) installation instructions. Homebrew and Mise share `/opt/homebrew`; review the installer's proposed changes and preserve existing packages. Do not rerun the installer on a machine that already has Homebrew. Confirm `command -v brew` succeeds in the current shell.

Run `mup` to install or upgrade oMLX after Mise upgrades its tools. For a runtime update without the other steps, run `mise run omlx:install`. Neither command downloads a model or starts a server.

For personal model downloads and server setup, see [Local models with oMLX](omlx.md). Pi keeps local models out of its default cycling scope.

Keep the packages updated with Mise:

```bash
mise exec -- mise bootstrap packages upgrade
mise-github up
```

## oMLX and Mise

The oMLX tap formula uses Homebrew's `MacOS.version` API. Mise does not expose that API while evaluating third-party tap formulae. On Mise `2026.9.12` and again on `2026.11.2`, `mise bootstrap packages apply --dry-run` with the `jundot/omlx` tap and `brew:jundot/omlx/omlx` declared fails with `uninitialized constant Omlx::MacOS` (`Formula/omlx.rb:23`). The accompanying API metadata `404` is expected for this tap; it is not the root cause.

The oMLX tap and package declaration stay out of `[bootstrap.packages]`. The `omlx:install` task checks out a reviewed tap commit and uses `brew install --formula jundot/omlx/omlx` to install the runtime or upgrade an older installation. The formula verifies the SHA-256 of the release tarball. Homebrew can install or upgrade dependencies required by the formula. The task disables Homebrew's automatic update and cleanup and does not run a general `brew upgrade`.

To advance the oMLX pin, review the new formula, change `tap_commit`, and apply the updated task before running `mup` or `mise run omlx:install`. Plain `mise install` and `mise up` do not run the task. Without Homebrew, `mup` skips oMLX.

## Post-apply checks

Run after `chezmoi apply`:

```bash
git config --show-origin --list
gh auth status --hostname github.com
ssh -T git@github.com
mise run dotfiles:health:check
```

The health check verifies Mise and AeroSpace on both profiles, plus oMLX on personal machines. It checks the personal GitHub profile and, on work machines, the work profile too. Run `mise run gh:auth:login:personal` to authenticate the personal profile; work machines also provide `mise run gh:auth:login:work`. Diagnostics ignore inherited GitHub tokens so they check each profile's stored login.

AeroSpace is installed and configured on macOS by chezmoi. Grant it Accessibility permission in System Settings → Privacy & Security → Accessibility. It starts automatically at login and uses `~/.aerospace.toml`.

