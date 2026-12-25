Each excerpt carries its file, a coordinate and how it was found:

```
[1] meaning+words 0.032 · reviews/4741.md
…a verbatim excerpt…
```

`meaning+words` means both the embedder and the word index ranked it —
`ask` carries only those, because a word-only match on a question is
usually noise. The score is RRF: ~0.03 is strong, and it is comparable
only within one search.

Exit `4` — nothing matched, say so. Exit `3` — the index is empty: tell
the user to put files in the documents folder (`{{RAGANA}} --open`) and
run `{{RAGANA}} index`.
