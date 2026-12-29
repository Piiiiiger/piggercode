# Locale files

One file per language, named for its code. PiggerCode ships two: `en.ts` and `zh-Hans.ts`; a device
in any other language reads English. `en.ts` is the source of truth — it holds the English AND
defines the shape every other locale must match.

A locale file is TypeScript, not data. Values are either strings or **functions** whose parameters
are typechecked and whose bodies interpolate `${...}`. `i18n.integrity.test.ts` requires every
locale to have identical key structure to `en.ts`, and requires sampled functions to still be
functions. That is why nobody hand-edits these files in bulk.

## Adding or retranslating a language

```bash
cd apps/ui

# 1. Offer every translatable string in en.ts, keyed by a stable id.
yarn i18n:locale:extract -- --locale fr --out /tmp/fr.todo.json

# 2. Fill in the translations: { "<key>": "<translation>" }.

# 3. Check the map before it touches the repo.
yarn i18n:locale:verify -- --translations /tmp/fr.json

# 4. Write the locale file. Use --out first to diff before replacing anything.
yarn i18n:locale:build -- --locale fr --translations /tmp/fr.json --out /tmp/fr.preview.ts
yarn i18n:locale:build -- --locale fr --translations /tmp/fr.json
```

Building only writes the locale file. Registering it is three edits, each a deliberate decision:

| File | Edit |
|---|---|
| `../_all.ts` | add the code to `SupportedLanguage` and its `nativeName` (the language picker is data-driven off this — no UI change needed) |
| `../i18n.ts` | import it and add a **thunk** to `TRANSLATION_TREE_BY_LANGUAGE`, so only the active language is materialised |
| `../i18n.integrity.test.ts` | add it to the locale lists, so it is held to the same completeness bar as every other language |

The tooling lives in `apps/ui/tools/i18n/`. It rewrites only the *interior* of string and template
literals, which is what keeps structure intact; `localeLiterals.test.ts` pins that with a round-trip
over every file in this folder.

## Rules that apply to every language

1. **`${...}` interpolations are structure.** You translate the text *between* them. A fragment may
   legitimately be a bare connector like `" and "` — translate it as a connector.
2. **Leading and trailing whitespace is load-bearing.** `" and "` must come back with both spaces.
   A trimmed fragment glues two words onto the interpolated value.
3. **Code stays byte-identical**: CLI invocations, paths, globs, flags, config keys, env vars,
   identifiers and URLs. A localised `piggercode attach <session-id>` is a command that does not run.
4. **Product names never translate**: Happier, Claude, Codex, Gemini, GitHub, MCP, tmux, zellij.
5. **Match the shape of the source**: no trailing period if the English has none; ALL CAPS stays
   ALL CAPS; a `\n` count must be preserved.
6. **Short source, short translation.** A string of ≤12 characters is a control label living in a
   button or tab that does not reflow.
7. A value identical to the English is reported by the integrity test. Sometimes that is correct
   (product names, true cognates) — those get an explicit allowlist entry, not a silent pass.
