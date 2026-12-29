# Project map

A project map is a mind map of one project: what it is made of, what each part is for and where it is, and what
is still to be made. It helps the user understand a project an agent works on, and it turns what they fill in on
the map into a prompt. It is a feature of the app. The daemon has an AI write the first map of a project, and finds out
later what no longer fits; the relay knows nothing about it.

## Where it is

The map is one Markdown file in the project's own folder: `.piggercode/project-map.md`. That file is the only
source of truth. Nothing about the map is synced or stored on the relay, and both the user and agents may edit
the file by hand.

- The project folder is the folder whose menu was opened in the session explorer, or the one the session beside the
  map works in. No parent folder is searched.
- `.piggercode/.gitignore` keeps the map, and itself, out of Git. The daemon writes it together with the first map.
  When a `.gitignore` is already there, only the missing lines are added at its end.
- The page is `/machine/<id>/map?path=<folder>&serverId=<id>`, opened with "Project map" in the menu of a folder
  on a machine whose folders the app can manage.
- Beside a session the same map is a tab of the details pane, like Review, opened with the "Project map" icon in the
  rail on the right. Its address is the session's with `details=projectMap`. The rail is there from tablet width on;
  a phone has the folder's menu. A session keeps its folder, and so its map, while its machine cannot be reached.

## Format

```markdown
# Shop

A small web shop.

- Pages `src/pages`：what customers see
  - Cart `src/pages/cart`：what they are about to buy
  - [ ] Coupons：a code takes money off the cart

    One code per order. Expired codes say so.
- [x] Receipts：sent by mail after paying
```

- The first `# ` line names the project. Text before the first item describes it.
- An item is `` - name `path`：description ``. Path and description are optional. `: ` is read as well as `：`, and
  after a path also ` - ` and ` — `. The app always writes `：`.
- `- ` is there already, `- [ ]` is to be made, `- [x]` has been made.
- Indented text below an item is its note. Deeper list items are inside it.
- Text between two top-level items cannot be shown on the map. It goes on until the next item and stays where it
  is; the line under the map says how many such lines there are, and opens the text.

`packages/protocol/src/projectMap/projectMapFile.ts` is the only reader and writer of this format. It keeps
every word of a file it reads. A map is changed on the map only when writing it leaves every other line of the file
as it is, in its place, and reads back the same (`projectMapCanBeEdited`). Any other map, for example one with a
paragraph in the middle of a branch, can be read on the map, and only its text can be changed.

## Owners

| What | Where (`apps/ui/sources/`, unless it says otherwise) |
| --- | --- |
| Format, ignore lines | `packages/protocol/src/projectMap/projectMapFile.ts` |
| Requests for the first map, how it stands, why there is none | `packages/protocol/src/projectMap/projectMapGeneration.ts` |
| Having the first map written: the job, the prompt, the answer, the file | `apps/cli/src/daemon/projectMap/projectMapGenerations.ts` and the files beside it |
| Following that on the page | `components/projectMap/useProjectMapGeneration.ts`, `components/projectMap/ProjectMapGenerate.tsx` |
| Requests for an update of the map | `packages/protocol/src/projectMap/projectMapUpdate.ts` |
| What has changed in a project, and what to change on its map | `apps/cli/src/daemon/projectMap/projectMapUpdates.ts` and the files beside it |
| When the page asks for that | `useProjectMapUpdates` in `components/projectMap/ProjectMapView.tsx` |
| Changes to the tree, open to-dos, sides of the map | `sync/domains/projectMap/projectMapEdits.ts` |
| Reading and writing the file on the machine | `components/projectMap/file/projectMapFileAccess.ts` |
| State of an open map: editing, saving, undo, conflicts | `components/projectMap/projectMapController.ts` |
| The prompt | `components/projectMap/projectMapPrompt.ts` |
| Starting a session in the project | `components/projectMap/useProjectMapNewSession.ts` |
| The page: which of its views is shown, when the file is read again | `components/projectMap/ProjectMapView.tsx` |
| The page with a map: toolbar, map, panel, the line under the map | `components/projectMap/ProjectMapWorkspace.tsx` |
| Branches on one side or both, first look, keys, what is in view | `components/projectMap/map/ProjectMapCanvas.tsx` |
| How large the map is shown, scrolling, zooming | `components/projectMap/map/ProjectMapStage.web.tsx`, `components/projectMap/map/projectMapViewport.ts`; tablets and phones: `ProjectMapStage.tsx` |
| Where the panel lies | `components/projectMap/panel/projectMapPanelPlace.ts` |
| The map beside a session | `components/projectMap/SessionProjectMapView.tsx` |
| The folder a session works in | `sync/ops/sessionMachineTarget.ts` (`resolveSessionFolderFromState`) |

## The page

The map has the page to itself. A panel comes with what is chosen, and goes with it.

- In a browser and in the desktop app all of the map is in view, made smaller when it has to be, down to 75 %. A larger
  map is as wide as the page and is scrolled. Branches are on both sides of the project, unless the map could not be
  read that way (its width at 75 % is more than the page has). The first look has the descriptions when all of the map
  can be read with them, otherwise the names only.
- Ctrl or ⌘ with the wheel, two fingers on a trackpad, and the buttons under the map zoom. The map then stays at that
  scale until "Fit to window", which shows all of it however small that is. The empty ground can be dragged.
- The panel lies over the map: on the side the chosen item is not on where there is room for it (320 px), otherwise
  above or below. It covers the chosen item only on a page too low to have room for it anywhere. While it is open the
  map can be moved out from under it. It shows the item and, when something inside it is to be done, the prompt for that.
  "Generate prompt" in the toolbar shows the prompt for all of the map there. Close, Escape and a press on the empty
  ground put it away; Escape with no panel open belongs to what is around the page.
- What is unticked stays out of every prompt until it is ticked again or the page is left.
- Up to 480 px the map is a list, and the panel is below it.
- On tablets the map is drawn at its own size and scrolls both ways; the panel is beside the map, or below it up to
  760 px.

## The first map

Where a project has no map, its page has an AI write one. No session is opened for that, and nothing of it is in the
app's sessions, background work, badges or notifications: the page shows how it goes, and then the map.

- The app asks the project's own machine: `daemon.projectMap.generation.start` with the agent (Claude Code, Codex or
  Antigravity) and the app's language, `.get` every two seconds while the page is looked at, and `.stop` for the one
  the user saw. Leaving the page or closing the app changes nothing.
- The daemon does one at a time per folder. It is a job in a set of action operations of its own, which
  `actionOperation.list.v1` does not see, and is kept in memory only: after a restart of the daemon the page says that
  it was cut short.
- The daemon lists the project's folders for the prompt: at most 100, nearest first, with 40 names each. That keeps the
  prompt short; it says so when something is missing. Shared folders are read one request at a time, which for a large
  project takes half a minute, so the page shows where that is, and afterwards what the agent looks at.
- The agent is asked once, may only read ([Runs that only look](cli-architecture.md#runs-that-only-look)), and runs on an
  account chosen as for any execution run. In a folder the user has not trusted yet, Claude Code does not read the project's
  own settings and `CLAUDE.md`. It keeps the prompt cache for five minutes instead of an hour (`promptCache: '5m'`), since
  nothing comes back to it afterwards. The agent is asked to keep nothing of the conversation (`leavesNoConversation`): Claude Code runs with `--no-session-persistence`, Codex in an
  `ephemeral` thread. Antigravity has no such option; its conversation belongs to an empty folder of its own that is
  deleted afterwards, not to the project.
- The daemon takes the map from the answer, leaves out every path that is not in the project, and writes the file. It
  never replaces or removes a map, also not one that came meanwhile, and writes nothing where `.piggercode` or its
  `.gitignore` is a link. One that was stopped or failed leaves nothing in the project. Only the last step, putting the
  finished file in place, can no longer be stopped; when that fails, because of the drive or because a map came at that
  moment, the ignore lines can stay, and where files cannot have two names (exFAT, some network drives) also the
  beginning of the map.
- Why there is no map is one of `PROJECT_MAP_GENERATION_ERROR_CODES`; the app has the words for each. The daemon logs
  that code and the place in its own code, never what an AI or an error said.
- A computer connected through the desktop app runs no agents, so it writes none: its page says to open the project on
  the machine the sessions run on.

## Keeping it right

With "Update automatically" on (account setting `projectMapAutoUpdate`, on by default), the map follows the project
while its page is open. The page asks `daemon.projectMap.update.get` with what the file says, once when it comes to the
front and once each time the agent beside it has ended a turn. It does not ask while its text is open.

- The daemon first compares without an AI. In a Git repository it asks for what differs between the commit of the last
  time and the last one, and for files that were added or deleted and are not committed (`scm.log.list` with `since`; a
  shared folder is asked on the computer that has it). What is changed and not committed yet is no change. Anywhere else
  it compares the names in the folders, which shows only what is new or gone.
- What it compares with is one small file per project among the daemon's own
  (`<server>/daemon/project-maps/<hash of the folder>.json`), written with the first map, and whenever the map was found
  right or an update was saved. Without it, or when the repository no longer has that commit, the project is only
  recorded as it stands. Git's answer and the names are kept side by side.
- Only when something has changed does it ask Claude Haiku (`askForMapUpdate.ts`): one question of its own with the map
  and the names of what changed, no tools, no settings or instructions of the user's (`standsAlone`), and no prompt cache
  (`promptCache: 'none'`). It has nothing to do with the session beside the map, whose cache it neither uses nor renews.
- The answer is held against the project (`projectMapUpdateAnswer.ts`): an item is added, moved or taken off only when the
  changes show that and the disk agrees, and reworded only when something at its path changed. To-dos, what was ticked
  off, and items with a note stay as they are. An answer that is none is a failure and leaves the map alone.
- The app writes the update like an edit, with the hash of the version it was made for, shows it after that, and tells
  the daemon (`.taken`), which only then records the project as compared. When the user has changed something meanwhile,
  or the file is another one, the update is dropped; the daemon still has it when the page asks again for the same map.
- An update is one step to undo. The items it changed are marked until the next change, and the toolbar says how many.
  The version before is not offered as an earlier one.
- A computer that runs no agents compares, and refuses with `agents_not_hosted` when there is something to ask.

## Reading and saving

For everything after that the app uses the machine RPCs `statFile`, `readFile` and `writeFile`.

- "No project map", and the button that has one written, appear only when the machine says the file does not
  exist. Any other failure is shown as a failure, with a way to try again.
- Every finished edit is saved at once. A write carries the hash of the version it was made on (`expectedHash`) and
  is refused when the file has changed meanwhile. The user then chooses which version to keep; the other one stays
  readable on the page. Until they have chosen, nothing is written and no session is opened, also after the page was
  closed and opened again, and whatever the file says by then.
- After a write the file is read back: it is saved only when it says what was written. A file with only the beginning
  of the map is said to be that. Whether the save stopped halfway or somebody removed the rest cannot be known, so this
  is the user's choice too. Only such a file may end in the middle of a character; any other that is not UTF-8 is not
  opened.
- Before a session is opened from the map, the map is saved or, with nothing to save, the file is read again. When
  that fails, or finds another version, no session is opened and the page says why.
- The project folder is checked before anything is written, so a folder that was deleted is not made again.
- The file is read again whenever the page comes back into view, its window is used again, or the agent of the session
  beside it begins or ends a turn. While the user is typing, saving or choosing, or has the text open to be changed, it
  waits and is read as soon as that is over. A version from elsewhere replaces the one on the page. When an item, a
  description or a note is missing from the new one, the page says so and offers the one before, until it is back or
  the user puts that away. An agent that ticks to-dos, corrects paths and adds to the map leaves nothing to look back
  for (`projectMapStillSays`).
- For each map the device keeps the version it saw last, an edit that is not in the file yet, the text of the map as
  far as it was changed but not applied (from the moment it is typed: the app may end without the page being left), and
  earlier versions: the last one from which something was left out elsewhere, and all the user wrote and then gave up
  for the file's version or lost with the file, until they put these away. They are copies for the user to read or go
  on with, never another source of truth.
- The same map can be open on more than one page of a device. An answer that comes late, to a page that was closed,
  does not touch what a page opened since has left there. A page that another one went on from writes nothing more, and
  goes on from what that one left when it is looked at again. When it is changed before it could show that, what the
  user wrote on the other one becomes an earlier version.
- A text that was not applied comes back with the version it was made on. When the file says something else by then,
  applying it gives the user the choice above.

## Prompts

Prompts are built by rules, without a model. They speak of the to-dos in the chosen part of the map, or in all of it
when the user asks for that, and leave out what the user unticked, at any depth. Each to-do comes with its place on
the map, what it should be, the nearest known path, and what is inside it. The prompt gives the absolute path of the
map and asks the agent to tick what it finished there. The map is saved before a session is opened with the prompt.

A session is opened through `components/sessions/new/navigation/openNewSessionInDirectory.ts`, the function the
session explorer uses too. When the project's server is not among those the user has selected, nothing is opened and
the page says which server the project is on.
