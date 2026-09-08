# Use the shared folder in the same chat

The local **Run here** picker starts at the account's kept folder when exactly
one eligible folder is available. The person still chooses it. This makes an
already shared project easy to find without silently sharing another folder.

The suggestion requires the same exact OpenUI origin and account, a folder
item, a checked canonical local directory, and connected/waiting/partial sync.
A shared file never expands into its parent folder. Multiple folders, ended
shares, conflicts and blocked folders leave the normal native picker in place.

After moving, the existing chat shows one quiet line with its actual local
project and ongoing file-sync state. The name is the shared item's human name,
not the suffix used to keep local directories unique. It adds no buttons.
The native caller checks current chat access and the coordinator's actual
runner binding, then reads that runner's immutable project plan. A different
account, changed connection, ended chat access or nonlocal runner returns no
project. Host paths never enter this IPC response or the gateway metadata.

The status means the file connection is on, waiting, stopped, or needs attention.
It does not promise that every edit has arrived. Syncthing tracks delivery in a
separate [completion API](https://docs.syncthing.net/rest/db-completion-get.html).
An ordinary local project has the label “Local folder”; this does not make any
claim about separately shared files inside it.

## Verification and limits

The combined native test uses Codex 0.153.4, Syncthing 2.1.3, two actual working
copies and a real selected-folder Docker mount. A native agent writes the kept
project, the other copy receives it, an offline edit catches up after restart,
and removing the folder grant stops new file updates while preserving the chat.
Wrong accounts/origins cannot supply the picker suggestion or view its status.
All accounts and model responses are fixtures. No real auth files or paid
provider requests are used.

The Electron test clicks the existing menu, checks the native picker default,
prompts the same chat and verifies both the live and stopped file labels. Its
real sync manager runs in the test parent and supplies the native synced-item
callback through a private snapshot. Folder selection and login are scripted.

This does not auto-share a local folder, associate every chat with a shared
project, or prove two physical computers. People with several synced projects
still choose the right folder. Real account login/reauthentication, legacy
native-session moves, Claude continuation, receiving-agent sharing tools and
phone/WAN verification remain separate work in the larger multiplayer goal.

Probe context: the lookup found shared-file ownership work for ResearchOS, but
no matching OpenUI chat/project integration. That app's ownership-transfer
semantics were not applied to OpenUI's explicit per-item grants.
