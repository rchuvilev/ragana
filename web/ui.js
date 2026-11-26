// The interface in React with no build step.
//
// 🔴 React 19 DOES NOT EXPORT `h` — only `createElement`. Verified by
// running it: `import { h } from 'react'` gives undefined, and
// htm.bind(h) silently renders nothing. So we bind createElement.
//
// htm gives a JSX-like syntax through template strings — no
// compilation needed, the browser loads the file as it is. That
// preserves the build's main property: the same files work in a
// browser, an Android WebView and a Chrome extension with no bundler.
//
// The dependencies come from a CDN and are cached by the browser;
// offline, after the first visit, the service worker serves them.

import { createElement, useState, useCallback, useRef } from 'https://esm.sh/react@19';
import { createRoot } from 'https://esm.sh/react-dom@19/client';
import htm from 'https://esm.sh/htm@3';

// 🔴 With `import htm from ...` the value IS ALREADY a function.
// Touching .default gave undefined and the crash
// 'Cannot read properties of undefined (reading bind)' — with a
// DYNAMIC import default is needed, with a static one it is not.
// Caught by running it: both ways were compared in the browser.
const html = htm.bind(createElement);

/** The source label with its coordinate: a page or a timecode. */
function sourceOf(chunk) {
  const name = chunk.path;
  if (chunk.label) return `${name} (${chunk.label})`;
  if (chunk.page !== undefined && chunk.page !== null) return `${name} (p. ${chunk.page})`;
  return name;
}

const VIA_LABEL = { hybrid: 'meaning + words', vector: 'meaning', lexical: 'words' };

/**
 * Highlighting the matches.
 *
 * 🔴 The word boundary goes through \p{L} and NOT \b: the latter is
 * defined via [A-Za-z0-9_] and does not work with Cyrillic — verified
 * by measurement, which is why 17 synonym rules once silently never
 * fired.
 *
 * Returns an array of nodes rather than an HTML string:
 * dangerouslySetInnerHTML over user text means injecting markup from
 * the document.
 */
function highlight(text, terms) {
  const safe = terms
    .filter((t) => t.length > 3)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (safe.length === 0) return [text];

  const re = new RegExp(`(?:^|[^\\p{L}])((?:${safe.join('|')})\\p{L}*)`, 'giu');
  const nodes = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const idx = (m.index ?? 0) + m[0].length - (m[1] ?? '').length;
    if (idx > last) nodes.push(text.slice(last, idx));
    nodes.push(html`<mark>${m[1]}</mark>`);
    last = idx + (m[1] ?? '').length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function Citation({ cite, index, terms }) {
  const { chunk, score, via } = cite;
  return html`
    <article class="hit ${via}">
      <div class="hit-head">
        <span class="hit-src">${index}. ${sourceOf(chunk)}</span>
        <span class="hit-meta">${VIA_LABEL[via] ?? via} · ${score.toFixed(4)}</span>
      </div>
      <div class="hit-text">${highlight(chunk.text, terms)}</div>
    </article>
  `;
}

/**
 * The search panel.
 *
 * A multi-line field instead of a single-line one: a query can be a
 * long question, and an input does not show it whole. Enter submits,
 * Shift+Enter inserts a line break — as is customary in chats.
 */
function SearchPanel({ onSearch, busy, disabled }) {
  const [query, setQuery] = useState('');
  const [expand, setExpand] = useState(true);
  const [mode, setMode] = useState('hybrid');
  const area = useRef(null);

  const submit = useCallback(() => {
    const q = query.trim();
    if (q && !busy) onSearch(q, { expand, mode });
  }, [query, expand, mode, busy, onSearch]);

  const onKeyDown = useCallback((e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }, [submit]);

  return html`
    <section class="card">
      <textarea
        ref=${area}
        class="prompt"
        rows="3"
        placeholder="Ask a question about your documents. Enter to search, Shift+Enter for a new line."
        value=${query}
        disabled=${disabled}
        onInput=${(e) => setQuery(e.target.value)}
        onKeyDown=${onKeyDown}
      />
      <div class="ask-row">
        <button class="primary" onClick=${submit} disabled=${busy || disabled || !query.trim()}>
          ${busy ? 'Searching…' : 'Search'}
        </button>
        <label class="muted small">
          <input type="checkbox" checked=${expand} onChange=${(e) => setExpand(e.target.checked)} />
          expand the query
        </label>
        <label class="muted small">
          mode
          <select value=${mode} onChange=${(e) => setMode(e.target.value)}>
            <option value="vector">meaning</option>
            <option value="hybrid">meaning + words</option>
            <option value="lexical">words only</option>
          </select>
        </label>
      </div>
    </section>
  `;
}

function Results({ result, terms }) {
  if (!result) return null;

  if (result.citations.length === 0) {
    return html`<div class="card muted">Nothing found for "${result.prompt}"</div>`;
  }

  return html`
    <section>
      ${result.queries && result.queries.length > 1 && html`
        <div class="muted small split-note">
          the question was split into ${result.queries.length}: ${result.queries.join(' | ')}
        </div>
      `}
      ${result.added && result.added.length > 0 && html`
        <div class="muted small split-note">+ ${result.added.join(' ')}</div>
      `}
      ${result.citations.map((c, i) => html`
        <${Citation} key=${c.chunk.id ?? i} cite=${c} index=${i + 1} terms=${terms} />
      `)}
      <div class="muted small split-note">
        ${result.citations.length} citations in ${Math.round(result.tookMs)} ms
      </div>
    </section>
  `;
}

/**
 * Mounts the search panel.
 *
 * Called from app.js once the engine is ready: React is responsible
 * ONLY for search and output, while folder selection and indexing stay
 * on plain DOM — there is no reason to rewrite what works for the sake
 * of uniformity.
 */
export function mountSearch(container, { onSearch }) {
  let setStateExternal = null;

  function Root() {
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [terms, setTerms] = useState([]);
    const [disabled, setDisabled] = useState(false);

    setStateExternal = { setBusy, setResult, setTerms, setDisabled };

    const handle = useCallback(async (q, opts) => {
      setBusy(true);
      try {
        const r = await onSearch(q, opts);
        setResult(r);
        setTerms([...q.split(/\s+/), ...(r.added ?? [])]);
      } finally {
        setBusy(false);
      }
    }, []);

    return html`
      <${SearchPanel} onSearch=${handle} busy=${busy} disabled=${disabled} />
      <${Results} result=${result} terms=${terms} />
    `;
  }

  createRoot(container).render(createElement(Root));

  return {
    /** Clearing the results — for example after the index is reset. */
    clear() {
      setStateExternal?.setResult(null);
    },
    setDisabled(v) {
      setStateExternal?.setDisabled(v);
    },
  };
}
