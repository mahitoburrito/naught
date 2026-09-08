# Keep it here, in the same chat

Example: Mahit says “keep Ash's `plan.md` here.” The continued Codex creates a
fresh copy inside Mahit's already chosen project. The same agent can edit it;
later saved changes sync both ways. His existing `plan.md` is not overwritten.

`openui_keep_local` accepts an exact shared item ID, or a name and optional
owner username. Ambiguous names stop with an explanation. It never accepts an
origin, account, host path or destination from the model. The trusted desktop
chooses a fresh directory directly beneath the pinned project. No downloaded
file or project hook is executed by the copying step.

The authenticated prompt sender must match the active desktop account. The
account needs Manage enabled; local item listing needs Read. Before each copy
step, the desktop rechecks its account, runner generation and project. The
gateway rechecks the live Manage switch, the deadline and item access after
reading the request body. A received chat does not change who owns its files.

The helper checks the paired file-sync account too. It creates a fresh directory
atomically and records the existing bridge binding. Repeated requests reuse that
binding, and helper restart restores it. Neither a browser link nor renderer
input can supply the trusted project destination or permission callback.

`openui_local_items` shows only this account's copies within this chat's project.
It returns `/workspace/project/...` paths, names and sync state, never host paths,
login keys, other accounts or other project folders. Files can still be arriving;
connection state is not a claim that every file is current. The receiving agent
must check the needed file before using it. Native status appears in the existing
notice; keeping a copy does not open another file pane or move the chat.
Long lists use a size-bounded page with `nextCursor`; the agent follows it until
null. No entries are silently dropped to fit the native tool's reply limit.

If this item is already synced outside the chosen project, the tool explains
that and keeps the existing connection intact. Use the existing Run here picker
to work in that copy. Multiple simultaneous local bindings of one item are not
implemented. A received file inside a shared project has the access already
granted to that project and its chat; keeping it there does not create a new
private area inside a shared project.

Disabling an agent action prevents new copies or shares; it does not revoke
existing item grants. Remove a person from item sharing to stop future delivery.
Previously received files stay on disk. The existing sync exclusions apply;
ordinary file text can still contain secrets. Claude and legacy native PTY
agents remain separate paths.

Probe context: current lookups returned unrelated permission hooks, old UI
version notes and another dashboard's project-tree work. No matching sync
architecture was available. This extends the existing OpenUI native file bridge,
account scopes and pinned project implementation.
