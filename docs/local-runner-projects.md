# The same chat, the chosen local project

Mahit chooses a project once for a shared chat. A later move of that chat can
reuse the choice. Another chat has its own choice. A running agent stays on the
folder it started with, even if Mahit chooses a different folder for a future
move.

This is the local project backend, not the finished **Run here** desktop flow.
The native folder picker and the receiver's own login still need wiring. The
existing white/glass desktop, shared chat UI and **Live sync** controls are
unchanged by this phase.

## Local authority

`LocalRunnerProjects` keeps a private journal for one origin, account and
desktop runner host. Only trusted local code can call `choose(sessionId, path)`;
there is no HTTP or device-wire path-selection method. An incoming session ID
can select only a previously approved entry. It cannot name a laptop path.

The move coordinator now carries the public `sessionId` separately from the
temporary `runnerId`. New journal entries and all move messages preserve that
identity. Existing two-field bindings remain readable, but cannot create a
local project mount without a public chat identity and a local choice.

Each receiving runner gets an immutable project plan before Docker creation.
The saved path, directory device and inode are checked before use. Replacing,
removing or redirecting the directory refuses new commands. A new choice
affects future runners only. Cleanup can still stop the old container when the
folder is missing. These checks run at command boundaries; they do not stop an
already running command at the instant someone renames a folder.

## Saved edits

The trusted `MultiplayerSandbox.createForLocalProject` method mounts one
selected folder at `/workspace/project`. Files saved by the agent go directly
to that local folder; later local saves are visible inside the same runner.
There is no import/export step between those two views. If that folder is
already kept through OpenUI's file sync, its existing sync engine can carry
those saved edits to the other copy.

This is a whole local project mount: it includes project files such as Git
metadata and local configuration. Choosing it gives members of this chat
agent-mediated access to its contents. The native picker must explain that
scope. It does not itself publish the folder as a shared file item; that uses
the existing explicit sharing grants and file exclusions.

The container retains its own home and workspace volumes, fixed firewall and
protected Codex profile. No home, Docker socket, other project or arbitrary
mount list is added. Submounts are disabled and propagation is private. Mount
arguments use CSV quoting so commas, quotes and shell characters in filenames
remain literal. Default `create()` sessions still have no host bind mounts.

Docker Desktop translates macOS paths under `/host_mnt`; validation accepts
only the exact selected path or that exact platform translation. A temporary,
random proof file also verifies read and write through the actual local
directory before starting any agent, so a remote Docker daemon cannot pass
merely by reporting a matching path. The proof file is removed afterward.

This follows Docker's documented [bind mount behavior and recursive mount
options](https://docs.docker.com/engine/storage/bind-mounts/). Directory mounting
does not filter arbitrary sensitive content already inside the chosen project.

## Adapter wiring

The desktop host factory should own one `LocalRunnerProjects` instance next to
its account-specific runner journal. After a native folder choice, the adapter
uses these existing hooks:

```ts
createWorkspace: async (binding, checkpoint, preferences) => {
  await sandbox.createForLocalProject(
    binding.runnerId, preferences, projects.plan(binding),
  );
},
validateWorkspace: async runnerId => {
  await sandbox.validateLocalProject(runnerId, projects.validate(runnerId));
},
prepareWorkspace: async runnerId => {
  // Install only this computer owner's own Codex login through local code.
  return { cwd: LOCAL_PROJECT_CWD };
},
```

`createWorkspace` starts no agent. The coordinator still requires receiving
preflight, positive source retirement and a new generation before activation.
The existing protected setup must pass before any real login is used.

## Verification

The local project suite covers separate chats, saved choices after restart,
immutable existing runners, cross-account rejection, home/shortcut refusal,
root replacement and real Docker read/write through a path with commas and
quotes. It also checks that a shortcut to an unrelated host file cannot be
read, and stopping a runner works after its chosen folder disappears.

The native Codex suite now uses this actual local mount through both the local
gateway and outbound device socket. Its agent edits must reach the host's
selected file, while the old native history, protected credentials and live
service survive the move and gateway reconnection.

Tests use disposable projects, fake logins and scripted model replies on one
Mac. They do not prove two physical computers, paid-provider continuity, or a
finished native picker/login flow.

An earlier parallel test run saw one receiving Codex startup exit with the
existing generic "Codex stopped" message. The isolated retry and both native
cases in the subsequent sequential suite passed. The original startup cause
is not established; it must not be described as a fixed failure.
