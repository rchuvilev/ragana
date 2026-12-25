// The progress line, which is the only thing a forty-minute indexing
// run says about itself.
//
// The requirement is "the progress and the estimated time left are
// visible", and two different consumers read it: a person in a
// terminal, where it is one line rewritten in place, and the
// interface, which reads the child's stdout and has to tell progress
// from the RESULT. Those are different outputs of the same function,
// and the second one is the one that broke — see the marker below.

import { test, expect } from 'bun:test';
import { formatProgress, humanEta } from '../src/cli/progress.ts';

test('seconds are read as time, not as a number', () => {
  expect(humanEta(0)).toBe('0 s');
  expect(humanEta(45)).toBe('45 s');
  expect(humanEta(60)).toBe('1 min');
  expect(humanEta(135)).toBe('2 min 15 s');
  expect(humanEta(3600)).toBe('60 min');
});

test('the line carries the phase, the file and what is left', () => {
  const line = formatProgress({
    phase: 'embed', done: 50, total: 200, file: '/docs/внутри/договор.pdf', etaSec: 135,
  });
  expect(line).toContain('embedding');
  // The basename only: a full path pushes everything else off the line.
  expect(line).toContain('договор.pdf');
  expect(line).not.toContain('/docs/');
  expect(line).toContain('25%');
  expect(line).toContain('~2 min 15 s left');
  expect(line).toContain('[####');
});

test('🔴 no total means no bar, instead of a bar pretending to know', () => {
  const line = formatProgress({ phase: 'scan', done: 0, total: 0 });
  expect(line).not.toContain('#');
  expect(line).not.toContain('%');
  expect(line).toContain('scanning');
  // The space the bar would take is still reserved, so the phase does
  // not jump sideways the moment a total appears.
  expect(line.indexOf('scanning')).toBe(
    formatProgress({ phase: 'embed', done: 1, total: 2 }).indexOf('embedding'),
  );
});

test('🔴 a note that repeats the phase is not printed twice', () => {
  // "scanning scanning folder" reads as broken output, and it was.
  expect(formatProgress({ phase: 'scan', done: 0, total: 0, note: 'scanning folder' }))
    .not.toContain('scanning scanning');
  expect(formatProgress({ phase: 'scan', done: 0, total: 0, note: 'walking the folder' }))
    .toContain('walking the folder');
});

test('an estimate of zero is not shown', () => {
  // "~0 s left" at the end of a run is noise, and before one it is a lie.
  expect(formatProgress({ phase: 'embed', done: 2, total: 2, etaSec: 0 })).not.toContain('left');
});

/**
 * 🔴 THE MARKER IS CHECKED IN A CHILD PROCESS, because the module
 * decides between the two modes ONCE, at load time, from the
 * environment — and a second import inside this run would get the
 * cached module and the mode it already chose.
 *
 * What it guards: without the marker the progress became part of the
 * RESULT. The interface collects the child's output and prints it
 * afterwards, so forty "loading the index" lines ended up above the
 * citations and inflated one search to eleven pages.
 */
async function inChild(env: Record<string, string>): Promise<string> {
  const script = `
    const { renderProgress, relayProgress } = await import('${
  new URL('../src/cli/progress.ts', import.meta.url).pathname}');
    renderProgress({ phase: 'embed', done: 1, total: 4 });
    relayProgress('  downloading: onnx/model_quantized.onnx  ');
    renderProgress({ phase: 'done', done: 4, total: 4 });
  `;
  const proc = Bun.spawn([process.execPath, '-e', script], {
    env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe',
  });
  await proc.exited;
  return await new Response(proc.stdout).text();
}

test('🔴 outside a terminal every progress line is MARKED', async () => {
  const out = await inChild({ RAGANA_PLAIN_PROGRESS: '1' });
  const lines = out.split('\n').filter((l) => l.length > 0);
  expect(lines.length).toBe(2);
  for (const line of lines) expect(line.startsWith('\x01')).toBe(true);
  expect(lines[0]).toContain('embedding');
  // Somebody else's output is relayed as progress too — `--setup`
  // streams two shell scripts through this.
  expect(lines[1]).toContain('downloading: onnx/model_quantized.onnx');
  // Trimmed: the scripts indent, and the interface shows one line.
  expect(lines[1]).toBe('\x01downloading: onnx/model_quantized.onnx');
  // 'done' is not a line in plain mode: there is no line to erase.
  expect(out).not.toContain('done');
});

test('in a pipe that is not the interface, nothing is written at all', async () => {
  // No TTY and no flag: a carriage return would turn the output into
  // garbage, and a marked line would be noise in somebody's pipeline.
  const out = await inChild({ RAGANA_PLAIN_PROGRESS: '0' });
  expect(out.replace(/\x1b\[[0-9;]*m/g, '').trim())
    .toBe('downloading: onnx/model_quantized.onnx');
});
