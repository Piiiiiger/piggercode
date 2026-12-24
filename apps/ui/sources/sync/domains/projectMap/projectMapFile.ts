/**
 * A project's map: what the project is made of and what is still to be made, kept as one Markdown list in
 * the project's own folder. The file is the only source of truth; these functions turn it into a tree and
 * back without losing a word of it. `docs/project-map.md` describes the format.
 */

const PROJECT_MAP_FOLDER = '.piggercode';
const PROJECT_MAP_FILE_NAME = 'project-map.md';

/** Where the map of the project in `folder` is. */
export function projectMapFilePath(folder: string): string {
    return `${projectMapFolderPath(folder)}/${PROJECT_MAP_FILE_NAME}`;
}

/** The file that keeps the map, and itself, out of the project's Git. */
export function projectMapIgnoreFilePath(folder: string): string {
    return `${projectMapFolderPath(folder)}/.gitignore`;
}

function projectMapFolderPath(folder: string): string {
    return `${folder.replace(/\/+$/, '')}/${PROJECT_MAP_FOLDER}`;
}

/**
 * What to add to the ignore file so it has the lines for the map and for itself (empty when they are there), and
 * whether it has lines of the user's own. `existing` is what the file says now, or null when there is none.
 */
export function planProjectMapIgnoreLines(existing: string | null): Readonly<{ add: string; ownRules: boolean }> {
    const wanted = [PROJECT_MAP_FILE_NAME, '.gitignore'];
    const lines = (existing ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
    const missing = wanted.filter((line) => !lines.includes(line));
    const separator = existing && !existing.endsWith('\n') ? '\n' : '';
    return {
        add: missing.length > 0 ? `${separator}${missing.join('\n')}\n` : '',
        ownRules: lines.some((line) => !wanted.includes(line)),
    };
}

/** `have` is there already (`- name`), `todo` is to be made (`- [ ]`), `done` has been made (`- [x]`). */
export type ProjectMapItemKind = 'have' | 'todo' | 'done';

export type ProjectMapNode = Readonly<{
    /** Lives only in this app: it stays with the item while the map changes and is never written to the file. */
    id: string;
    kind: ProjectMapItemKind;
    name: string;
    path: string;
    desc: string;
    note: string;
    /** Top-level items only: text the file has below this branch that the map cannot show. */
    after: string;
    children: ReadonlyArray<ProjectMapNode>;
}>;

export type ProjectMapDoc = Readonly<{
    root: ProjectMapNode;
    comments: ReadonlyArray<string>;
}>;

/** The same item while the file is being read. */
interface MutableNode {
    id: string;
    kind: ProjectMapItemKind;
    name: string;
    path: string;
    desc: string;
    note: string;
    after: string;
    children: MutableNode[];
}

let lastId = 0;

function newNode(fields: Partial<Omit<ProjectMapNode, 'id' | 'children'>> = {}): MutableNode {
    lastId += 1;
    return { id: `item-${lastId}`, kind: 'have', name: '', path: '', desc: '', note: '', after: '', children: [], ...fields };
}

/** A new item with an id of its own. */
export function createProjectMapItem(fields: Partial<Omit<ProjectMapNode, 'id' | 'children'>> = {}): ProjectMapNode {
    return newNode(fields);
}

const ITEM = /^(\s*)[-*+](?:\s+|$)(?:\[( |x|X)\](?:\s+|$))?(.*)$/;
const FENCE = /^\s*(```+|~~~+)/;
const HEADING = /^#{1,6}\s/;

const NAME_ENDS = /：|:\s/;

/** `` name `path`：text ``. Path and text are optional; `: ` and, after a path, ` - ` or ` — ` are read too. */
function parseItemText(raw: string): Pick<ProjectMapNode, 'name' | 'path' | 'desc'> {
    const text = raw.trim();
    const withPath = /^([^`]*?)\s*`([^`]+)`(?:\s*：\s*|\s*:(?:\s+|$)|\s+[—–-]+\s+|$)(.*)$/.exec(text);
    if (withPath && !NAME_ENDS.test(withPath[1]!)) return { name: withPath[1]!.trim(), path: withPath[2]!.trim(), desc: withPath[3]!.trim() };
    const plain = /^(.+?)(?:\s*：\s*|\s*:\s+)(.*)$/.exec(text);
    if (plain) return { name: plain[1]!.trim(), path: '', desc: plain[2]!.trim() };
    return { name: text, path: '', desc: '' };
}

type ItemLine = Pick<ProjectMapNode, 'kind' | 'name' | 'path' | 'desc'>;

/** The item a line of the list says, and how far in it stands; null for any other line. */
function readItemLine(line: string): Readonly<{ indent: number; item: ItemLine }> | null {
    const match = ITEM.exec(line);
    if (!match) return null;
    const kind: ProjectMapItemKind = match[2] === undefined ? 'have' : match[2] === ' ' ? 'todo' : 'done';
    return { indent: indentWidth(match[1]!), item: { kind, ...parseItemText(match[3]!) } };
}

/** The line that says an item, without the space before it. */
function writeItemLine(item: ItemLine): string {
    const box = item.kind === 'todo' ? '[ ] ' : item.kind === 'done' ? '[x] ' : '';
    return `- ${box}${projectMapItemText(item)}`;
}

function indentWidth(line: string): number {
    let width = 0;
    for (const char of line) {
        if (char === '\t') width += 4;
        else if (char === ' ') width += 1;
        else break;
    }
    return width;
}

function dropIndent(line: string, width: number): string {
    let seen = 0;
    let at = 0;
    while (at < line.length && seen < width && (line[at] === ' ' || line[at] === '\t')) {
        seen += line[at] === '\t' ? 4 : 1;
        at += 1;
    }
    return line.slice(at).replace(/\s+$/, '');
}

type TextTarget = 'summary' | 'note' | 'after';

/** Reads the file. Everything it says ends up somewhere in the result, also what the map cannot show. */
export function parseProjectMap(source: string): ProjectMapDoc {
    const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const root = newNode();
    const comments: string[] = [];
    const stack: Array<Readonly<{ indent: number; node: MutableNode }>> = [{ indent: -1, node: root }];
    let current: MutableNode | null = null; // the item the next indented line belongs to
    let currentIndent = 0;
    let noteIndent: number | null = null; // indentation of the first line of its note
    let isOffMap = false; // text that is not on the map has begun; it goes on until the next item
    let blanks = 0;
    // An open code block: everything in it is text, also lines that look like items.
    let block: Readonly<{ mark: string; target: TextTarget }> | null = null;

    const glue = (text: string, line: string) => text + (text ? '\n'.repeat(blanks ? 2 : 1) : '') + line;
    const add = (target: TextTarget, line: string) => {
        if (target === 'note' && current) {
            noteIndent ??= indentWidth(line);
            current.note = glue(current.note, dropIndent(line, noteIndent));
            return;
        }
        const trimmed = line.replace(/\s+$/, '');
        const top = root.children[root.children.length - 1];
        if (target === 'after' && top) top.after = glue(top.after, trimmed);
        else root.desc = glue(root.desc, trimmed);
    };

    for (const line of lines) {
        if (!line.trim()) {
            blanks += 1;
            continue;
        }
        if (block) {
            add(block.target, line);
            const mark = FENCE.exec(line)?.[1];
            if (mark && mark[0] === block.mark[0] && mark.length >= block.mark.length) block = null;
            blanks = 0;
            continue;
        }
        const read = readItemLine(line);
        if (read) {
            const { indent } = read;
            while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) stack.pop();
            const node = newNode(read.item);
            stack[stack.length - 1]!.node.children.push(node);
            stack.push({ indent, node });
            current = node;
            currentIndent = indent;
            noteIndent = null;
            isOffMap = false;
            blanks = 0;
            continue;
        }
        let target: TextTarget = 'summary';
        if (!current) {
            if (!root.name && /^#\s+\S/.test(line)) {
                root.name = line.replace(/^#\s+/, '').trim();
                blanks = 0;
                continue;
            }
            if (/^<!--.*-->$/.test(line.trim())) {
                comments.push(line.trim());
                blanks = 0;
                continue;
            }
        } else {
            // Text between two branches is not on the map, and stays where it is.
            isOffMap ||= indentWidth(line) <= currentIndent && (blanks > 0 || HEADING.test(line));
            target = isOffMap ? 'after' : 'note';
        }
        const open = FENCE.exec(line)?.[1];
        if (open) block = { mark: open, target };
        add(target, line);
        blanks = 0;
    }
    return { root, comments };
}

/** An item the way the file writes it, without its list mark. */
export function projectMapItemText(item: Pick<ProjectMapNode, 'name' | 'path' | 'desc'>): string {
    const head = [item.name, item.path && `\`${item.path}\``].filter(Boolean).join(' ');
    return head + (item.desc ? `：${item.desc}` : '');
}

/** A code block left open would turn every later branch into text; the file always gets it closed. */
function closeFence(text: string): string {
    let fence: string | null = null;
    for (const line of text.split('\n')) {
        const mark = FENCE.exec(line)?.[1];
        if (!mark) continue;
        if (!fence) fence = mark;
        else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
    }
    return fence ? `${text}\n${fence}` : text;
}

export function serializeProjectMap(doc: ProjectMapDoc): string {
    const out: string[] = [];
    if (doc.root.name) out.push(`# ${doc.root.name}`, '');
    if (doc.root.desc) out.push(closeFence(doc.root.desc), '');
    if (doc.comments.length > 0) out.push(...doc.comments, '');
    const write = (node: ProjectMapNode, depth: number) => {
        const pad = '  '.repeat(depth);
        out.push(pad + writeItemLine(node));
        if (node.note) out.push('', ...closeFence(node.note).split('\n').map((line) => (line ? `${pad}  ${line}` : '')));
        for (const child of node.children) write(child, depth + 1);
        if (node.after) out.push('', closeFence(node.after), '');
    };
    for (const child of doc.root.children) write(child, 0);
    return `${out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '')}\n`;
}

type Shape = readonly [string, string, string, string, string, string, readonly Shape[]];

function shape(node: ProjectMapNode): Shape {
    return [node.kind, node.name, node.path, node.desc, node.note, node.after, node.children.map(shape)];
}

/** Whether what this map writes reads back as the same map. */
export function projectMapReadsBackTheSame(doc: ProjectMapDoc): boolean {
    const again = parseProjectMap(serializeProjectMap(doc));
    return JSON.stringify([shape(again.root), again.comments]) === JSON.stringify([shape(doc.root), doc.comments]);
}

/** What a file says, line by line and in its order, however it is laid out. The comments at its top may stand anywhere there. */
function linesOf(text: string, comments: ReadonlyArray<string>): string {
    const lines = text.split(/\r\n?|\n/).filter((line) => line.trim()).map((line) => {
        const read = readItemLine(line);
        return read ? writeItemLine(read.item) : line.trim().replace(/^#\s+/, '# ');
    });
    for (const comment of comments) lines.splice(lines.indexOf(comment), 1);
    return lines.join('\n');
}

/**
 * Whether the map of a file may be changed on the map: only when writing it leaves every other line of the file as
 * it is, in its place. Otherwise only the text of the file can be changed.
 */
export function projectMapCanBeEdited(source: string, doc: ProjectMapDoc): boolean {
    return projectMapReadsBackTheSame(doc) && linesOf(serializeProjectMap(doc), doc.comments) === linesOf(source, doc.comments);
}

/** The map the way the file will say it: a list typed in a note, for one, becomes items. */
export function asProjectMapFileSays(doc: ProjectMapDoc): ProjectMapDoc {
    if (projectMapReadsBackTheSame(doc)) return doc;
    const again = parseProjectMap(serializeProjectMap(doc));
    return { root: keepProjectMapIds(doc.root, again.root), comments: again.comments };
}

/** How many lines of the file the map cannot show. */
export function linesOffTheProjectMap(doc: ProjectMapDoc): number {
    return doc.root.children.reduce((sum, node) => sum + node.after.split('\n').filter((line) => line.trim()).length, 0);
}

/** Whether each of the old ones has a new one of its own that fits. */
function eachHasItsOwn<T>(olds: ReadonlyArray<T>, news: ReadonlyArray<T>, fits: (now: T, old: T) => boolean): boolean {
    const heldBy = new Map<number, T>();
    const find = (old: T, tried: Set<number>): boolean => news.some((now, at) => {
        if (tried.has(at) || !fits(now, old)) return false;
        tried.add(at);
        const holder = heldBy.get(at);
        if (holder !== undefined && !find(holder, tried)) return false; // the one that has it can take no other
        heldBy.set(at, old);
        return true;
    });
    return olds.every((old) => find(old, new Set()));
}

/** What an agent puts at the top of a map it makes: the day, and the commit. */
const isStamp = (comment: string) => /\d{4}-\d\d-\d\d.*\b[0-9a-f]{7,}\b/i.test(comment);

/**
 * Whether a map still has all that was said on another one: every item in its place, with its description and note. It
 * may say more. What is ticked, where things are and the stamp at the top follow the project, so they may be others.
 */
export function projectMapStillSays(now: ProjectMapDoc, was: ProjectMapDoc): boolean {
    const isTheSame = (item: ProjectMapNode, old: ProjectMapNode) => (old.name ? item.name === old.name : item.path === old.path);
    const saysAll = (item: ProjectMapNode, old: ProjectMapNode): boolean => (
        isTheSame(item, old) && item.desc.includes(old.desc) && item.note.includes(old.note) && item.after.includes(old.after)
        && eachHasItsOwn(old.children, item.children, saysAll)
    );
    return saysAll(now.root, was.root)
        && eachHasItsOwn(was.comments.filter((comment) => !isStamp(comment)), now.comments, (comment, old) => comment === old);
}

const sameItem = (a: ProjectMapNode, b: ProjectMapNode) => (
    a.kind === b.kind && a.name === b.name && a.path === b.path && a.desc === b.desc && a.note === b.note && a.after === b.after
);

/**
 * `after` with the ids its items had in `before`, so what is selected or folded stays so when the file is
 * read again. An item is the same one by its name and path, or else by its place. Items that did not change
 * come back as the very same objects.
 */
export function keepProjectMapIds(before: ProjectMapNode, after: ProjectMapNode): ProjectMapNode {
    const left: Array<ProjectMapNode | null> = [...before.children];
    const take = (at: number): ProjectMapNode | null => {
        const node = left[at] ?? null;
        if (node) left[at] = null;
        return node;
    };
    const byName = after.children.map((child) => take(left.findIndex((candidate) => (
        candidate !== null && candidate.name === child.name && candidate.path === child.path
    ))));
    const children = after.children.map((child, index) => {
        const same = byName[index] ?? take(index);
        return same ? keepProjectMapIds(same, child) : child;
    });
    const unchanged = sameItem(before, after)
        && children.length === before.children.length
        && children.every((child, index) => child === before.children[index]);
    return unchanged ? before : { ...after, id: before.id, children };
}
