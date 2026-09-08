# Share the selected item

The current build shares files and folders into the existing Mine / Shared
canvas. These are live previews of the original files. A download is a separate
copy. **Keep in sync** adds a local copy with ongoing two-way sync in the desktop.

Example: `openui_share({items:[{kind:"file",path:"/project/plan.md"}],with:["mahit"]})`.
Mahit gets an OpenUI notification for that file. Later saved changes appear in
its preview without another invitation.

- `openui_share` accepts explicit session, file and folder targets. Missing
  targets mean only the current session. It never substitutes a working folder.
- Local file publication requires the host account on the host's local service.
  Remote members cannot supply a path to browse that computer.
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
