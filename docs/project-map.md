# Project map

A project map is a mind map of one project: what it is made of, what each part is for and where it is, and what
is still to be made. It helps the user understand a project an agent works on, and it turns what they fill in on
the map into a prompt. It is a feature of the app. The daemon only has an AI write the first map of a project; the
relay knows nothing about it.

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
  is; the page says how many such lines there are.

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
| Changes to the tree, open to-dos, sides of the map | `sync/domains/projectMap/projectMapEdits.ts` |
| Reading and writing the file on the machine | `components/projectMap/file/projectMapFileAccess.ts` |
| State of an open map: editing, saving, undo, conflicts | `components/projectMap/projectMapController.ts` |
| The prompt | `components/projectMap/projectMapPrompt.ts` |
| Starting a session in the project | `components/projectMap/useProjectMapNewSession.ts` |
| The page | `components/projectMap/ProjectMapView.tsx` |
| The map beside a session | `components/projectMap/SessionProjectMapView.tsx` |
| The folder a session works in | `sync/ops/sessionMachineTarget.ts` (`resolveSessionFolderFromState`) |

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
- The agent is asked once, may only read, and runs on an account chosen as for any execution run. It is asked to keep
  nothing of the conversation (`leavesNoConversation`): Claude Code runs with `--no-session-persistence`, Codex in an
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

## Reading and saving

For everything after that the app uses the machine RPCs `statFile`, `readFile` and `writeFile`.

- "No project map yet", and the button that has one written, appear only when the machine says the file does not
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
