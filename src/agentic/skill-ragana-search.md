---
name: ragana-search
description: >-
  Search the user's own documents and notes — PDFs, scans, images, text,
  audio, video — and get verbatim citations with a page number or a
  timecode. Use it before answering about anything the user may have
  written down: past decisions, reviews, agreements, contracts,
  policies, meeting records, "what did we settle on", "how do we do X
  here". It works offline and nothing leaves the machine.
---

# Document search (ragana)

## When

**Before answering from memory about anything the user could have
written down.** The trigger is the shape of the question, not your
confidence: past decisions and their reasons, reviews, tickets, meeting
notes, a named document, "why did we", "what did we agree", "how do we
do X here", anything "in the contract" / "per the policy" / "in my
notes".

**Not for instructions to act** — "run the tests", "commit this", "keep
going". A command is not a question, and a search costs ~1.4 s.

## Calls

```sh
{{RAGANA}} ask "a question in your own words"   # excerpts, ready to read
{{RAGANA}} find "the same question"             # JSON, weak leads included
{{RAGANA}} projects                             # the bases, current marked
```

{{QUERY}}

## The answer

{{ANSWER}}

## Rules

{{RULES}}
