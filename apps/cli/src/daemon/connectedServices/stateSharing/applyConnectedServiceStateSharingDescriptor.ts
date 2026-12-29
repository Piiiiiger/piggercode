import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';

import { parse, stringify, TomlError, type TomlTable } from 'smol-toml';

import type { ConnectedServiceStateSharingDescriptor } from '@/backends/types';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import type {
  ConnectedServiceStateSharingManifestV1,
  ConnectedServiceStateSharingSessionFileMappingV1,
  ConnectedServiceStateSharingMode,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';

import {
  copyConnectedServiceHomeEntry,
  isConnectedServiceHomeEntryLinkedToSource,
  linkConnectedServiceHomeEntry,
  moveConnectedServiceHomeEntryAside,
  prepareManagedConnectedServiceHomeDestination,
  removeLinkedConnectedServiceHomeEntries,
  tryLstatConnectedServiceHomeEntry,
  tryStatConnectedServiceHomeEntry,
} from './connectedServiceHomeEntrySync';
import { createConnectedServiceSharedStateLink, ConnectedServiceSharedStateLinkUnavailableError } from './createSharedStateLink';
import { importConnectedServiceSessionFiles, type ConnectedServiceSessionFileImportDetail, type ConnectedServiceSessionFileImportRoot } from './importConnectedServiceSessionFiles';
import { removeConnectedServiceStateSharingManifestEntries } from './connectedServiceStateSharingManifest';

export type ApplyConnectedServiceStateSharingDescriptorInput = Readonly<{
  descriptor: ConnectedServiceStateSharingDescriptor;
  /** The home the settings and the shared state are taken from. */
  sourceRoot: string;
  /** The home that is prepared. */
  targetRoot: string;
  configMode: 'linked' | 'copied' | 'isolated';
  requestedStateMode: ConnectedServiceStateSharingMode;
  effectiveStateMode: ConnectedServiceStateSharingMode;
  existingManifest?: ConnectedServiceStateSharingManifestV1;
  configEntryNames?: readonly string[];
  /** A home in which links to state are tried before anything is changed; without one the source itself. */
  statePreflightSourceRoot?: string;
  copyTransformByEntry?: Readonly<Record<string, (content: string) => string>>;
  /** Rewrites a settings file of the home's own, one that is not made from the source, where it lies. */
  ownConfigTransformByEntry?: Readonly<Record<string, (content: string) => string>>;
  /** Prepares the settings only: the state, and what the manifest says of it, stays as it is, whatever mode is chosen. */
  leaveState?: boolean;
  /** Runs after shared-state link preflight succeeds and before state is imported or linked. */
  prepareSharedStateSource?: () => Promise<void>;
  sessionImportRoots?: readonly ConnectedServiceSessionFileImportRoot[];
  resolveVendorResumeIdFromImportedFile?: (detail: ConnectedServiceSessionFileImportDetail) => string | null;
  providerLabel?: string;
}>;

export type ApplyConnectedServiceStateSharingDescriptorResult = Readonly<{
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
  manifest: ConnectedServiceStateSharingManifestV1;
}>;

function isWin32ShapedPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path)
    || path.startsWith('\\\\?\\')
    || path.startsWith('\\\\')
    || path.startsWith('//')
    || path.includes('\\');
}

function normalizeWin32ExtendedLengthPath(path: string): string {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice('\\\\?\\UNC\\'.length)}`;
  if (path.startsWith('\\\\?\\')) return path.slice('\\\\?\\'.length);
  return path;
}

function resolveForPathComparison(path: string): string {
  if (isWin32ShapedPath(path)) return win32.resolve(normalizeWin32ExtendedLengthPath(path));
  return resolve(path);
}

function relativeForPathComparison(root: string, path: string): string {
  if (isWin32ShapedPath(path) || isWin32ShapedPath(root)) {
    return win32.relative(resolveForPathComparison(root), resolveForPathComparison(path));
  }

  return relative(resolveForPathComparison(root), resolveForPathComparison(path));
}

function isPathWithin(path: string, root: string): boolean {
  const rel = relativeForPathComparison(root, path);
  if (rel.length === 0) return true;
  if (isWin32ShapedPath(path) || isWin32ShapedPath(root)) {
    return !rel.startsWith('..') && !win32.isAbsolute(rel) && !rel.includes(`..${win32.sep}`);
  }
  return !rel.startsWith('..') && !isAbsolute(rel) && !rel.includes(`..${sep}`);
}

function assertSourceRootInvariant(input: ApplyConnectedServiceStateSharingDescriptorInput): void {
  if (!isPathWithin(input.sourceRoot, input.targetRoot)) return;
  throw new Error('sourceRoot must not be nested under targetRoot');
}

/** An entry named one by one ('skills/review') belongs to the described one that holds it. */
function isDescribedBy(described: string, entryName: string): boolean {
  return entryName === described || entryName.startsWith(`${described}/`);
}

async function copyEntryWithOptionalTransform(params: Readonly<{
  sourcePath: string;
  destinationPath: string;
  transform?: ((content: string) => string) | undefined;
  removeMissingDestinationEntries?: boolean;
}>): Promise<void> {
  if (!params.transform) {
    await copyConnectedServiceHomeEntry(params.sourcePath, params.destinationPath, params);
    return;
  }
  const sourceStat = await tryStatConnectedServiceHomeEntry(params.sourcePath);
  if (!sourceStat || !sourceStat.isFile()) {
    await copyConnectedServiceHomeEntry(params.sourcePath, params.destinationPath, params);
    return;
  }
  const content = await readFile(params.sourcePath, 'utf8');
  await mkdir(dirname(params.destinationPath), { recursive: true });
  await writeConfigContentIfChanged(params.destinationPath, params.transform(content));
}

async function writeConfigContentIfChanged(destinationPath: string, content: string): Promise<void> {
  try {
    if (await readFile(destinationPath, 'utf8') === content) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(destinationPath), { recursive: true });
  await writeFile(destinationPath, content, { encoding: 'utf8', mode: 0o600 });
}

async function preflightStateLink(params: Readonly<{
  providerLabel: string;
  entryName: string;
  sourcePath: string;
  destinationPath: string;
}>): Promise<void> {
  const sourceStat = await tryStatConnectedServiceHomeEntry(params.sourcePath);
  if (!sourceStat) return;
  const tempLinkPath = `${params.destinationPath}.happier-link-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await mkdir(dirname(params.destinationPath), { recursive: true });
    await createConnectedServiceSharedStateLink({
      providerLabel: params.providerLabel,
      entryName: params.entryName,
      sourcePath: params.sourcePath,
      destinationPath: tempLinkPath,
      sourceStat,
    });
  } finally {
    await rm(tempLinkPath, { recursive: true, force: true });
  }
}

async function materializeLinkedStateEntry(params: Readonly<{
  providerLabel: string;
  entryName: string;
  sourcePath: string;
  destinationPath: string;
}>): Promise<boolean> {
  const sourceStat = await tryStatConnectedServiceHomeEntry(params.sourcePath);
  if (!sourceStat) {
    if ((await tryLstatConnectedServiceHomeEntry(params.destinationPath))?.isSymbolicLink()) {
      await prepareManagedConnectedServiceHomeDestination(params.destinationPath);
    }
    return false;
  }
  if (await isConnectedServiceHomeEntryLinkedToSource(params.sourcePath, params.destinationPath)) return true;
  await prepareManagedConnectedServiceHomeDestination(params.destinationPath);
  // The temp link is created as a sibling of the destination, so its parent directory must exist
  // before symlink(). Previously this was created incidentally by a displaced session import landing
  // under the same parent; with imports now backfilling into the native shared store (CS-FINDING-6)
  // that side effect is gone, so create the parent explicitly here.
  await mkdir(dirname(params.destinationPath), { recursive: true });
  const tempLinkPath = `${params.destinationPath}.happier-link-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await createConnectedServiceSharedStateLink({
      providerLabel: params.providerLabel,
      entryName: params.entryName,
      sourcePath: params.sourcePath,
      destinationPath: tempLinkPath,
      sourceStat,
    });

    // A live provider can recreate its state directory after the preflight/removal above but before
    // the atomic link rename. POSIX reports that directory-vs-symlink race as EISDIR/ENOTEMPTY (and
    // Windows commonly reports EEXIST/EPERM). Reconcile the newly appeared destination and retry
    // the SAME prepared link; never create a competing materialization path or drop the provider directory.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let destinationStat;
      try {
        destinationStat = await lstat(params.destinationPath);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        if (err?.code !== 'ENOENT') throw error;
      }

      if (destinationStat) {
        if (destinationStat.isSymbolicLink()) {
          await rm(params.destinationPath, { recursive: true, force: true });
        } else {
          await moveConnectedServiceHomeEntryAside(params.destinationPath);
        }
      }
      await mkdir(dirname(params.destinationPath), { recursive: true });
      try {
        await rename(tempLinkPath, params.destinationPath);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        const destinationAppeared = code === 'EISDIR'
          || code === 'ENOTEMPTY'
          || code === 'EEXIST'
          || code === 'EPERM';
        if (!destinationAppeared || attempt === 2) throw error;
      }
    }
    throw new Error('State-link promotion retry loop exhausted without returning or throwing');
  } catch (error) {
    await rm(tempLinkPath, { recursive: true, force: true });
    throw error;
  }
}

function isConnectedServiceSharedStateLinkUnavailableError(error: unknown): error is ConnectedServiceSharedStateLinkUnavailableError {
  if (error instanceof ConnectedServiceSharedStateLinkUnavailableError) return true;
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return code === 'state_symlink_unavailable';
}

export function parseConnectedServiceTomlConfig(content: string, configPath: string): TomlTable {
  try {
    return parse(content, { integersAsBigInt: 'asNeeded' });
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    // Parser messages and codeblocks contain nearby config values. Retain only
    // safe classification and location metadata when reporting the file error.
    throw new Error(`Invalid TOML in ${configPath} (line ${error.line}, column ${error.column})`, {
      cause: { name: 'TomlError', line: error.line, column: error.column },
    });
  }
}

function applyRewriteTomlSetStringValues(
  content: string,
  setStringValues: Readonly<Record<string, string>>,
  configPath: string,
): string {
  const config = parseConnectedServiceTomlConfig(content, configPath);
  for (const [key, value] of Object.entries(setStringValues)) {
    if (key.trim()) config[key] = value;
  }
  return stringify(config);
}

function buildDescriptorCopyTransformByEntry(
  descriptor: ConnectedServiceStateSharingDescriptor,
  sourceRoot: string,
): Readonly<Record<string, (content: string) => string>> {
  return Object.fromEntries((descriptor.transforms ?? []).map(({ entry, spec }) => [
    entry,
    (content) => applyRewriteTomlSetStringValues(content, spec.setStringValues, join(sourceRoot, entry)),
  ]));
}

function dedupeManifestEntries(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const relativeEntry of entries) {
    const entry = relativeEntry.replaceAll('\\', '/');
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function buildSessionFileMappings(params: Readonly<{
  details: readonly ConnectedServiceSessionFileImportDetail[];
  resolveVendorResumeIdFromImportedFile?: (detail: ConnectedServiceSessionFileImportDetail) => string | null;
}>): ConnectedServiceStateSharingSessionFileMappingV1[] {
  if (!params.resolveVendorResumeIdFromImportedFile) return [];
  const now = Date.now();
  const seen = new Set<string>();
  const mappings: ConnectedServiceStateSharingSessionFileMappingV1[] = [];
  for (const detail of params.details) {
    const vendorResumeId = params.resolveVendorResumeIdFromImportedFile(detail);
    if (!vendorResumeId) continue;
    const dedupeKey = `${vendorResumeId}\u0000${detail.destinationPath}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    mappings.push({
      vendorResumeId,
      sourcePath: detail.sourcePath,
      destinationPath: detail.destinationPath,
      importedAtMs: now,
      verifiedAtMs: null,
    });
  }
  return mappings;
}

export async function applyConnectedServiceStateSharingDescriptor(
  input: ApplyConnectedServiceStateSharingDescriptorInput,
): Promise<ApplyConnectedServiceStateSharingDescriptorResult> {
  assertSourceRootInvariant(input);

  const providerLabel = input.providerLabel ?? input.descriptor.providerId;
  const targetRoot = resolve(input.targetRoot);
  const sourceRoot = resolve(input.sourceRoot);
  const diagnostics: ConnectedServicesMaterializationDiagnostic[] = [];
  const descriptorCopyTransformByEntry = buildDescriptorCopyTransformByEntry(input.descriptor, sourceRoot);
  const previousManifest = input.existingManifest ? {
    ...input.existingManifest,
    configEntries: dedupeManifestEntries(input.existingManifest.configEntries),
    stateEntries: dedupeManifestEntries(input.existingManifest.stateEntries),
  } : undefined;
  const configEntryNames = dedupeManifestEntries(input.configEntryNames ?? input.descriptor.config.entries.map((entry) => entry.path));
  const stateEntryNames = input.descriptor.state.entries;
  const configRemovalCandidates = dedupeManifestEntries([
    ...(previousManifest?.configEntries ?? []),
    ...input.descriptor.config.entries.map((entry) => entry.path),
    ...configEntryNames,
  ]);
  const stateRemovalCandidates = dedupeManifestEntries([
    ...(previousManifest?.stateEntries ?? []),
    ...stateEntryNames,
  ]);
  const configEntries: string[] = [];
  const stateEntries: string[] = [];
  let effectiveStateMode = input.effectiveStateMode;
  let sessionFileMappings: readonly ConnectedServiceStateSharingSessionFileMappingV1[] = [];

  await mkdir(targetRoot, { recursive: true });

  const activeConfigEntries = input.configMode === 'isolated' ? [] : configEntryNames;
  await removeConnectedServiceStateSharingManifestEntries(targetRoot,
    (previousManifest?.configEntries ?? []).filter((entry) => !activeConfigEntries.includes(entry)));
  await removeLinkedConnectedServiceHomeEntries(targetRoot,
    configRemovalCandidates.filter((entry) => !activeConfigEntries.some((active) => active === entry || active.startsWith(`${entry}/`))));

  if (input.configMode !== 'isolated') {
    for (const entryName of configEntryNames) {
      const described = input.descriptor.config.entries.find((entry) => isDescribedBy(entry.path, entryName));
      if (!described) continue;
      const linked = input.configMode === 'linked' && described.mode === 'linked_or_copied';
      const sourcePath = join(sourceRoot, entryName);
      const destinationPath = join(targetRoot, entryName);
      const sourceStat = await tryStatConnectedServiceHomeEntry(sourcePath);
      const descriptorTransform = descriptorCopyTransformByEntry[entryName];
      const profileTransform = input.copyTransformByEntry?.[entryName];
      const transform = profileTransform
        ? (content: string) => profileTransform(descriptorTransform ? descriptorTransform(content) : content)
        : descriptorTransform;
      if (!sourceStat) {
        if (!transform) {
          if (previousManifest?.configEntries.includes(entryName)) {
            await removeConnectedServiceStateSharingManifestEntries(targetRoot, [entryName]);
          } else {
            await removeLinkedConnectedServiceHomeEntries(targetRoot, [entryName]);
          }
          continue;
        }
        const destinationStat = await tryLstatConnectedServiceHomeEntry(destinationPath);
        if (!previousManifest?.configEntries.includes(entryName) || (destinationStat && !destinationStat.isFile())) {
          await prepareManagedConnectedServiceHomeDestination(destinationPath);
        }
        await writeConfigContentIfChanged(destinationPath, transform(''));
        configEntries.push(entryName);
        continue;
      }
      if (linked && await isConnectedServiceHomeEntryLinkedToSource(sourcePath, destinationPath)) {
        configEntries.push(entryName);
        continue;
      }
      const destinationStat = await tryLstatConnectedServiceHomeEntry(destinationPath);
      const destinationNeedsReplacement = destinationStat && (
        destinationStat.isSymbolicLink() || destinationStat.isDirectory() !== sourceStat.isDirectory()
      );
      const replaceManagedDestination = linked && Boolean(destinationStat)
        && !destinationNeedsReplacement && previousManifest?.configEntries.includes(entryName);
      if (destinationNeedsReplacement || !previousManifest?.configEntries.includes(entryName)) {
        await prepareManagedConnectedServiceHomeDestination(destinationPath);
      }
      if (!linked) {
        await copyEntryWithOptionalTransform({
          sourcePath,
          destinationPath,
          transform,
          removeMissingDestinationEntries: true,
        });
      } else {
        try {
          await linkConnectedServiceHomeEntry(sourcePath, destinationPath, sourceStat, { replaceManagedDestination });
        } catch {
          await copyEntryWithOptionalTransform({
            sourcePath,
            destinationPath,
            transform,
            removeMissingDestinationEntries: true,
          });
        }
      }
      configEntries.push(entryName);
    }
  }

  // What was not made from the user's settings is the home's own, and is cleaned where it lies.
  for (const [entryName, transform] of Object.entries(input.ownConfigTransformByEntry ?? {})) {
    if (configEntries.includes(entryName)) continue;
    const path = join(targetRoot, entryName);
    if (!(await tryLstatConnectedServiceHomeEntry(path))?.isFile()) continue;
    await writeConfigContentIfChanged(path, transform(await readFile(path, 'utf8')));
  }

  if (input.leaveState) {
    return {
      diagnostics,
      manifest: {
        v: 1,
        requestedStateMode: previousManifest?.requestedStateMode ?? 'isolated',
        effectiveStateMode: previousManifest?.effectiveStateMode ?? 'isolated',
        lastSyncAtMs: Date.now(),
        configEntries: dedupeManifestEntries(configEntries),
        stateEntries: previousManifest?.stateEntries ?? [],
        sessionFileMappings: previousManifest?.sessionFileMappings ?? [],
        diagnostics: previousManifest?.diagnostics ?? [],
      },
    };
  }

  if (input.requestedStateMode === 'shared' && effectiveStateMode === 'shared') {
    try {
      for (const entryName of stateEntryNames) {
        const destinationPath = join(targetRoot, entryName);
        if (await isConnectedServiceHomeEntryLinkedToSource(join(sourceRoot, entryName), destinationPath)) continue;
        await preflightStateLink({
          providerLabel,
          entryName,
          sourcePath: join(input.statePreflightSourceRoot ?? sourceRoot, entryName),
          destinationPath,
        });
      }
    } catch (error) {
      if (!isConnectedServiceSharedStateLinkUnavailableError(error)
        || input.descriptor.state.symlinkUnavailableDegradePolicy !== 'degrade_to_isolated') {
        throw error;
      }
      effectiveStateMode = 'isolated';
      diagnostics.push({
        code: 'state_symlink_unavailable',
        providerId: input.descriptor.providerId,
        requestedStateMode: input.requestedStateMode,
        effectiveStateMode,
        entryName: error.entryName,
        reason: 'symlink_unavailable',
        ...(error.fsCode ? { fsCode: error.fsCode } : {}),
      });
    }
  }

  // The manifest tracks sharing, not ownership of provider-written private state. Retain real
  // entries until the existing importer has adopted them; only obsolete links are detached.
  const activeStateEntries = input.requestedStateMode === 'shared' && effectiveStateMode === 'shared' ? stateEntryNames : [];
  const inactiveStateEntries = stateRemovalCandidates.filter((entry) => !activeStateEntries.includes(entry));
  await removeLinkedConnectedServiceHomeEntries(targetRoot, inactiveStateEntries);
  for (const entryName of inactiveStateEntries) {
    if (!previousManifest?.stateEntries.includes(entryName)) continue;
    if (await isConnectedServiceHomeEntryLinkedToSource(join(sourceRoot, entryName), join(targetRoot, entryName))) {
      await rm(join(targetRoot, entryName), { force: true });
    }
  }

  if (input.requestedStateMode === 'shared' && effectiveStateMode === 'shared') {
    await input.prepareSharedStateSource?.();
    if (input.sessionImportRoots && input.sessionImportRoots.length > 0) {
      const importResult = await importConnectedServiceSessionFiles({ roots: input.sessionImportRoots });
      sessionFileMappings = buildSessionFileMappings({
        details: importResult.details,
        resolveVendorResumeIdFromImportedFile: input.resolveVendorResumeIdFromImportedFile,
      });
    }

    for (const entryName of stateEntryNames) {
      if (await materializeLinkedStateEntry({
        providerLabel,
        entryName,
        sourcePath: join(sourceRoot, entryName),
        destinationPath: join(targetRoot, entryName),
      })) stateEntries.push(entryName);
    }
  }

  return {
    diagnostics,
    manifest: {
      v: 1,
      requestedStateMode: input.requestedStateMode,
      effectiveStateMode,
      lastSyncAtMs: Date.now(),
      configEntries: dedupeManifestEntries(configEntries),
      stateEntries,
      sessionFileMappings,
      diagnostics,
    },
  };
}
