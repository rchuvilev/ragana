// Проверка, что рабочая копия подготовлена.
//
// ЗАЧЕМ ЭТО В САМОЙ ПРОГРАММЕ, А НЕ ТОЛЬКО В README. models/ и vendor/ в
// репозитории не лежат (388 МБ, причём три файла перешагивают жёсткий
// лимит GitHub в 100 МБ), а src/assets.ts вшивает их СТАТИЧЕСКИМ
// импортом `with { type: 'file' }`. На свежем клоне это давало
//
//   ошибка: Cannot find module '../models/.../model_quantized.onnx'
//           from '/.../src/assets.ts'
//
// то есть сообщение про модуль там, где причина — неподготовленное
// окружение. Падало на любой команде, включая --index из TUI.
//
// В СОБРАННОМ БИНАРЕ проверка не делается и не нужна: файлы уже внутри,
// а tools/ рядом нет.

import { join } from 'node:path';
import { C } from './colors.ts';

const ROOT = new URL('..', import.meta.url).pathname;

/** Файлы, по которым видно, что `npm run setup` отработал. */
const MARKERS = [
  'node_modules/@huggingface/transformers/package.json',
  'models/multilingual-e5-small/onnx/model_quantized.onnx',
  'models/florence-2-base/onnx/vision_encoder_quantized.onnx',
  'vendor/ort-common.mjs',
];

/** Запуск из исходников: интерпретатор bun, а не собранный бинарь. */
export function isDevRun(): boolean {
  return /[\\/]bun(\.exe)?$/.test(process.execPath);
}

export async function missingAssets(root = ROOT): Promise<string[]> {
  const missing: string[] = [];
  for (const m of MARKERS) {
    if (!(await Bun.file(join(root, m)).exists())) missing.push(m);
  }
  return missing;
}

/**
 * Готовит окружение, если оно не готово. Идемпотентна и дёшева:
 * в подготовленном дереве это четыре обращения к файлам.
 *
 * Запускается именно `npm run setup`, а не отдельные скрипты: так
 * существует один способ подготовки, и расхождение между тем, что
 * написано в README, и тем, что делает программа, невозможно.
 *
 * @returns true, если что-то пришлось доустанавливать
 */
export async function ensureAssets(): Promise<boolean> {
  if (!isDevRun()) return false;

  const missing = await missingAssets();
  if (missing.length === 0) return false;

  console.log(C.y('окружение не подготовлено, не хватает:'));
  for (const m of missing) console.log(C.dim(`  ${m}`));
  console.log(C.b('npm run setup') + C.dim(' — до 388 МБ, один раз'));
  console.log();

  const proc = Bun.spawn(['npm', 'run', 'setup'], {
    cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
  });
  if ((await proc.exited) !== 0) {
    throw new Error('подготовка не удалась — запустите `npm run setup` вручную');
  }

  // Успешный код возврата ещё не значит, что файлы на месте: скрипт мог
  // пропустить часть работы. Проверяем по тем же меткам.
  const left = await missingAssets();
  if (left.length > 0) {
    throw new Error(`после подготовки всё ещё нет: ${left.join(', ')}`);
  }

  console.log(C.g('окружение готово'));
  console.log();
  return true;
}
