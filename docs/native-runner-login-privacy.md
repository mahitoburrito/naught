# Share the work, keep the login private

While connecting the receiver's own login, a real native sandbox check found
that plain `workspace-write` could read a fake `auth.json`. A container alone
does not hide a login file from agent commands running inside that container.

Example: Mahit should be able to ask the shared agent to edit `plan.md`, without
being able to ask it to print the other computer owner's login key.

## The enforced rule

The image now includes `/etc/codex/requirements.toml`, owned by the image and
covered by its read-only root. Its managed read denials protect the fixed native
login file, process paths, runner configuration, private control socket and
lock. Project and user configuration cannot reopen those paths or select an
unsandboxed profile while those requirements apply.

`codex-permissions.cjs` provides the `openui_shared` profile. It extends normal
workspace permissions and adds the same denials. New sandbox Codex terminals
start through this wrapper. The native receiving service passes the profile
explicitly when resuming and checks the returned active profile and approval
policy. It does not carry over an old thread's broader permissions.

The wrapper fixes `HOME` and `CODEX_HOME` to the isolated receiving home. It
creates the private Codex directory if needed and rejects a symlinked native
home. Dotted CLI config keys split paths containing dots, so filesystem entries
are passed as one TOML inline table, with proper quoted path keys.

## Check before moving

After preparing the receiver but before retiring the source, the desktop runs
a real native sandbox command. A disposable probe file and socket confirm
that the tool cannot read a protected file, reach it through a process-root
alias, or connect to the private control path. The check uses no real key or
model call. It cleans up its probe and refuses an existing control path.

Native `codex sandbox` with an explicit profile omits managed requirements
unless `--include-managed-config` is passed. This check passes that flag.
An empty directory, a recognized profile name, or a successful login check
alone is not accepted as proof that the operating system enforces the rule.

The adapter records the checked profile in its private runner journal. Native
service calls also check the live profile and exact thread/generation. An older
received runner without this evidence cannot accept more prompts or be
reported as ready. Its data is preserved; it is not silently restarted or
relabeled. Safe old-runner migration still needs recovery UX.

## Evidence and limits

`npm run test:multiplayer:permissions` exercises real native commands with a
fake login. It reproduces the original read, checks protected direct and
symlink/process-root reads, proves project writes still work, rejects a custom
profile that tries to reopen a managed denial, and checks preflight cleanup.

`npm run test:multiplayer:native-runner` runs a real agent command after native
handoff, both directly and over the paired-device socket. The command edits the
selected test project, checks the login and control paths, and writes its
boolean results for the test to inspect. It never prints the fake key. The same
chat and native service survive gateway restart. These tests use scripted model
replies, fake logins and isolated containers on one Mac.

These rules apply to the new isolated Codex runner path. They do not retrofit
arbitrary old host PTYs or implement Claude isolation. They do not hide shared
chat/project contents from authorized members or the gateway owner. The real
receiver folder/login flow, attachment moves, phone/WAN access, real account
resume and the small **Run here** control still need work.

Probe context: searches returned historical UI and sandbox settings work, but
the bounded source read did not provide an applicable OpenUI login fix. The
implementation follows the installed Codex 0.153.4 behavior and actual native
tests. OpenAI's [authentication guide](https://learn.chatgpt.com/docs/auth)
identifies the login cache as sensitive. Its [managed requirements implementation](https://github.com/openai/codex/blob/main/codex-rs/config/src/config_requirements.rs)
defines filesystem read denials; the real tests establish the behavior used here.
