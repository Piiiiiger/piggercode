# Text and translations

Every text the app shows goes through `t('key', params)` from `@/text`. There is no external library:
a language is one TypeScript object, and a key is a path in it.

```typescript
import { t } from '@/text';

t('common.cancel')                              // a constant
t('passwordLogin.passwordHint', { count: 8 })   // a function with an object of parameters
```

- Keys and parameters are type-checked. A key that does not exist, a missing parameter or a wrong
  type is a compile error.
- A value is a string, or a function from one object of parameters to a string. Plurals and other
  choices are written in that function.
- `tLoose(key)` is for keys that only exist as text at run time. It returns the key itself when there
  is no such text, so prefer `t`.
- The app's name is written as `Happier` in the texts and replaced by the product name of the build
  (`productName.ts`).

## Files

| File | Content |
|---|---|
| `translations/en.ts` | the English texts; its shape is the contract for every other language |
| `translations/zh-Hans.ts` | the Simplified Chinese texts |
| `_types.ts` | the types derived from `en.ts` |
| `_all.ts` | the languages the app offers |
| `i18n.ts` | `t`, `tLoose`, and the choice of the active language |

## Adding a text

Add the key to `en.ts` and to every other language; the type check names the ones that are missing.
Remove a key together with its last use.

A new language is generated rather than written by hand: see
[`translations/README.md`](./translations/README.md).
