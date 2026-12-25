# The reranker: measured and rejected

The decision was made from numbers, not from "this is how RAG is usually
done".

## What was measured

`Xenova/bge-reranker-base`, int8 quantized, on a Snapdragon 732G (Redmi
Note 10 Pro) — the same hardware the rest of the pipeline was measured
on.

| | |
|---|---|
| model size | **266 MB** |
| loading | 8.3 s |
| scoring one pair | **1546 ms** |

The quality is fine — the model tells relevance apart confidently:

```
 -2.321  Франшиза по каждому страховому случаю составляет 300 евро.
-10.178  Ежегодный отпуск предоставляется по согласованию…
-10.179  Выплата производится в течение десяти рабочих дней.
```

## Why it was rejected

A cross-encoder runs the model on **every pair** of "query + chunk".
Hence the cost:

| what | time |
|---|---|
| the entire current search | **0.3 s** |
| reranking the top-5 | 7.7 s |
| reranking the top-10 | 15.5 s |
| reranking the top-20 | **30.9 s** |

Reranking twenty results is **99x the cost of the whole search**. Plus
266 MB on top of a binary that is already 520 MB.

## What we lose

Not much, and that is measured too. The current figures on the labelled
set:

| | R@1 | R@3 | MRR |
|---|---|---|---|
| rules + query splitting | 9/11 | **11/11** | 0.89 |

**R@3 = 11/11**: the right chunk is always in the top three. A reranker
improves exactly the order inside the top-k — that is, the part where
there are almost no mistakes left. The ceiling of the improvement here
is moving 2 of 11 questions from positions 2–3 to the first one. For 31
seconds and 266 MB.

## When to revisit this

Three conditions under which the arithmetic changes:

1. **The corpus grows to thousands of documents.** Then R@3 will sag
   and the reranker will have something to improve.
2. **Stronger hardware appears.** On a desktop processor 1546 ms turn
   into tens of milliseconds, and 20 pairs fit into a second.
3. **A light multilingual cross-encoder shows up.**
   `ms-marco-MiniLM-L-6` is an order of magnitude faster, but **English
   only** — useless for Russian documents. At the time of checking there
   were no small multilingual models.

## What was done instead

Cheap techniques with a comparable effect at ~0 ms:

- **splitting a compound question** — each part is searched separately
  and the results are fused with RRF;
- **query expansion by rules** — MRR 0.82 → 0.89;
- **RRF fusion** — the agreement of independent methods instead of
  trusting one.
