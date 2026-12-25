# The blocks

The parts of the instructions that are the SAME in every wrapper, kept
once. A wrapper (`../skill-ragana-search.md`,
`../command-ragana-search.md`, `../codex-ragana-search.md`) carries the
format its host needs — frontmatter, headings, `$ARGUMENTS`, which
calls to show — and names a block with `{{QUERY}}`, `{{ANSWER}}` or
`{{RULES}}`. `render()` in `src/cli/install.ts` substitutes them, then
`{{RAGANA}}`, in that order, so a block may contain the call.

🔴 **A block is written to fit all three at once**: body text only, no
headings (the wrapper supplies those) and no reference to its
surroundings — not "the skill", not "the words above", not "the
command below". The three used to say the same four things in three
lengths, and the short ones were quietly losing rules 4 and 5.

🔴 **Each block is a STATIC `with { type: 'file' }` import.** The
directory is never read at runtime: that is what makes the paths
resolve in an installed package and not only in this repository — the
same rule as `src/cli/assets.ts`. A new block is a new import plus a
line in `BLOCKS`.

| block | what it covers |
|---|---|
| `query.md` | the query is yours to write, the flags, the cross-language rule |
| `answer.md` | the shape of an excerpt, what `meaning+words` means, exit 3 and 4 |
| `rules.md` | the five rules for answering from citations |
