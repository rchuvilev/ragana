You formulate the query: the user's words are a starting point, not the
query itself. `--k <N>` changes how many excerpts come back (10),
`--project <name>` picks another base.

🔴 **If the base may hold documents in another language, put both
phrasings in one string** — "какая франшиза при аварии what is the
deductible after a crash". Measured: the Russian phrasing alone
returned the Russian file and missed the English one that answered just
as well. A cross-language match never passes on its own, because the
word index cannot match across languages.
