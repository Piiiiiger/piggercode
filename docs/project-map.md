# Project map

A project map is a mind map of one project: what it is made of, what each part is for and where it is, and what
is still to be made. It helps the user understand a project an agent works on, and it turns what they fill in on
the map into a prompt. It is an `apps/ui` feature; the relay, the CLI and the daemon know nothing about it.

## Where it is

The map is one Markdown file in the project's own folder: `.piggercode/project-map.md`. That file is the only
source of truth. Nothing about the map is synced or stored on the relay, and both the user and agents may edit
the file by hand.

- The project folder is the folder whose menu was opened in the session explorer. No parent folder is searched.
- `.piggercode/.gitignore` keeps the map, and itself, out of Git. The app writes it before it asks an agent for a
  map. When a `.gitignore` is already there, only the missing lines are added at its end.
- The page is `/machine/<id>/map?path=<folder>&serverId=<id>`, opened with "Project map" in the menu of a folder
  on a machine whose folders the app can manage.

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

`apps/ui/sources/sync/domains/projectMap/projectMapFile.ts` is the only reader and writer of this format. It keeps
every word of a file it reads. A map is changed on the map only when writing it leaves every other line of the file
as it is, in its place, and reads back the same (`projectMapCanBeEdited`). Any other map, for example one with a
paragraph in the middle of a branch, can be read on the map, and only its text can be changed.

## Owners

| What | Where (`apps/ui/sources/`) |
| --- | --- |
| Format, ignore lines | `sync/domains/projectMap/projectMapFile.ts` |
| Changes to the tree, open to-dos, sides of the map | `sync/domains/projectMap/projectMapEdits.ts` |
| Reading and writing the file on the machine | `components/projectMap/file/projectMapFileAccess.ts` |
| State of an open map: editing, saving, undo, conflicts | `components/projectMap/projectMapController.ts` |
| The prompt | `components/projectMap/projectMapPrompt.ts` |
| Starting a session in the project | `components/projectMap/useProjectMapNewSession.ts` |
| The page | `components/projectMap/ProjectMapView.tsx` |

## Reading and saving

The app uses the machine RPCs `statFile`, `readFile` and `writeFile`; there is no request of its own.

- "No project map yet", and the button that has one written, appear only when the machine says the file does not
  exist. Any other failure is shown as a failure, with a way to try again.
- Every finished edit is saved at once. A write carries the hash of the version it was made on (`expectedHash`) and
  is refused when the file has changed meanwhile. The user then chooses which version to keep; the other one stays
  readable on the page. Until they have chosen, nothing is written and no session is opened, also after the page was
  closed and opened again, and whatever the file says by then.
- After a write, of the map or of the ignore file, the file is read back: it is saved only when it says what was
  written. A file with only the beginning of the map is said to be that. Whether the save stopped halfway or somebody
  removed the rest cannot be known, so this is the user's choice too. Only such a file may end in the middle of a
  character; any other that is not UTF-8 is not opened.
- Before a session is opened from the map, the map is saved or, with nothing to save, the file is read again. When
  that fails, or finds another version, no session is opened and the page says why.
- The project folder is checked before anything is written, so a folder that was deleted is not made again.
- The file is read again whenever the page comes back into view or its window is used again, but not while its text
  is open to be changed. A version from elsewhere replaces the one on the page, which then says so and offers the one
  before.
- For each map the device keeps the version it saw last, one earlier version, and an edit that is not in the file
  yet. They are copies for the user to read, never another source of truth. An answer that comes late, to a page that
  was closed, does not touch what a page opened since has left there.

## Prompts

Prompts are built by rules, without a model. They speak of the to-dos in the chosen part of the map, or in all of it
when the user asks for that, and leave out what the user unticked, at any depth. Each to-do comes with its place on
the map, what it should be, the nearest known path, and what is inside it. The prompt gives the absolute path of the
map and asks the agent to tick what it finished there. The map is saved before a session is opened with the prompt.

A session is opened through `components/sessions/new/navigation/openNewSessionInDirectory.ts`, the function the
session explorer uses too. When the project's server is not among those the user has selected, nothing is opened and
the page says which server the project is on.
