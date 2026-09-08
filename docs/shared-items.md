# Share the selected item

The current build shares files and folders into the existing Mine / Shared
canvas. These are live previews of the original files. A download is a separate
copy. **Keep in sync** adds a local copy with ongoing two-way sync in the desktop.

Example: `openui_share({items:[{kind:"file",path:"/project/plan.md"}],with:["mahit"]})`.
Mahit gets an OpenUI notification for that file. Later saved changes appear in
its preview without another invitation.

- `openui_share` accepts explicit session, file and folder targets. Missing
  targets mean only the current session. It never substitutes a working folder.
- Each desktop publishes its own selected files. A connected member uses the
  same Share button or `openui_share`; the desktop keeps the source path local.
  The gateway accepts labels and a connected device, and generates a private
  copy directory. Remote members cannot supply a path to browse that computer.
- Each item has a stable ID and named grants. Retries reuse its ID and unread
  notification. Source paths stay in private host state.
- A file share cannot read its parent. Folder entries reject traversal and
  symlinks and skip the displayed private/cache patterns, including later
  additions. This is not a secret scanner for arbitrary file contents.
- Downloads are attachments. Only detected PNG/JPG/GIF/WebP bytes may render as
  images. Text is escaped; HTML and SVG are never executed in previews.
- Preview reads recheck access, use content hashes, and stop after revocation.
  Polling refreshes previews and folder lists. Native kept copies use a separate
  checked sync helper and the same grants.
- Removing an item ends its shares and removes its card. Source files remain.
- Current limits: 32 MB per file, 5,000 entries per folder and 256 KB for text
  previews. Larger supported binary files can be downloaded.

Validation includes the real gateway and local desktop proxy, three disposable
accounts, the actual CLI tools, path escapes, symlink replacement, exclusions,
later edits/additions/deletions, caching, ownership, revocation, and rendered
inbox/file flows. No real teammate or project is used by these checks.

The desktop pairs once and keeps each incoming item in a new dedicated folder.
Saved edits travel both ways without another Share. Conflicts keep both versions.
The agent can use `openui_keep_local` and `openui_local_items` to find the local
copy. See [native file sync](native-file-sync.md) for checks and limits. Agent
moves and execution isolation remain unfinished pieces of multiplayer.

## Sharing back from another desktop

Example: Mahit opens `plan.md` on his laptop and shares it with Ash. The existing
Share dialog starts ongoing sync and sends Ash an inbox entry. Ash can preview
it in the browser or keep a local copy; edits to that copy travel back to Mahit.
New files in a shared folder also join automatically, with the same exclusions.

The remote account receives only a name, kind, connected transport ID and a
random publication ID. Repeating the action or restarting the desktop reuses
that publication. Each publishing account has its own gateway sync identity and
checked copy. The gateway never starts with an empty placeholder file that
could overwrite the real source. It shows a waiting state until data arrives.

The native Share button uses the signed-in account. Agent publishing uses the
agent's own Share permission, even if the desktop is signed into a more powerful
account. A read-only agent fails before starting a file connection. A desktop
sign-in change during publication stops subsequent account requests.

`test-remote-publishing.mjs` uses three real supervised engines and disposable
accounts. It covers member-owned publication, private defaults, two-way edits,
source and service restarts, later folder additions, private sibling and `.env`
exclusion, wrong-device rejection, path rejection and unsharing. It runs in
`npm run test:multiplayer:native-sync` with a verified engine; no paid agent runs.

The packaged macOS app also passed the existing Markdown pane's Share button,
the receiving browser's live preview, later source edits, and the actual
`openui_share` tool. A read-only tool key was refused despite the desktop being
signed in. This used disposable accounts on one physical Mac, not Mahit's laptop.

Probe context: the older [shared-files UI](https://github.com/prbe-ai/research-os/commit/162f9a1e336ce810ef5359911bba2cf6c1da7d8b)
provided an upload/share flow, not ongoing local publishing. The adapter keeps
explicit per-folder/device membership using [Syncthing's configuration](https://docs.syncthing.net/users/config.html).
