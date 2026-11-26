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

/**
 * Вшиваемые ресурсы — ОДИН список, как TOOLS в src/tools.ts.
 *
 * Отсюда берутся и проверка подготовки, и показ в --status с TUI. Две
 * копии разошлись бы, и человек увидел бы «всё на месте» при нехватке.
 */
export interface Asset {
  name: string;
  purpose: string;
  /** Файл, по наличию которого видно, что ресурс готов. */
  marker: string;
}

export const ASSETS: readonly Asset[] = [
  {
    name: 'multilingual-e5-small',
    purpose: 'смысловой поиск, 113 МБ',
    marker: 'models/multilingual-e5-small/onnx/model_quantized.onnx',
  },
  {
    name: 'florence-2-base',
    purpose: 'описание картинок, 275 МБ',
    marker: 'models/florence-2-base/onnx/vision_encoder_quantized.onnx',
  },
  {
    name: 'onnxruntime',
    purpose: 'исполнение моделей (WASM)',
    marker: 'vendor/ort-common.mjs',
  },
  {
    name: '@huggingface/transformers',
    purpose: 'загрузка и запуск моделей',
    marker: 'node_modules/@huggingface/transformers/package.json',
  },
];

/** Модель, которой нет ни в бинаре, ни в setup: тянется по сети. */
export const REMOTE_MODEL = {
  name: 'whisper-tiny|base|small',
  purpose: 'расшифровка речи (--media)',
  note: 'скачивается с CDN при первом запуске',
};

/** Запуск из исходников: интерпретатор bun, а не собранный бинарь. */
export function isDevRun(): boolean {
  return /[\\/]bun(\.exe)?$/.test(process.execPath);
}

export interface AssetInfo extends Asset {
  ok: boolean;
  /** Откуда ресурс берётся при этом запуске. */
  where: 'бинарь' | 'диск' | 'нет';
}

/**
 * Состояние ресурсов.
 *
 * 🔴 В СОБРАННОМ БИНАРЕ ПРОВЕРЯТЬ НЕЧЕГО: модели вшиты через
 * `import … with { type: 'file' }`, файлов рядом нет, и поиск их на диске
 * дал бы ложное «НЕТ» при полностью рабочей программе. Поэтому там
 * сразу «вшито», а проверка по меткам — только для запуска из исходников.
 */
export async function assetStatus(root = ROOT): Promise<AssetInfo[]> {
  const dev = isDevRun();
  const out: AssetInfo[] = [];
  for (const a of ASSETS) {
    if (!dev) {
      out.push({ ...a, ok: true, where: 'бинарь' });
      continue;
    }
    const ok = await Bun.file(join(root, a.marker)).exists();
    out.push({ ...a, ok, where: ok ? 'диск' : 'нет' });
  }
  return out;
}

export async function missingAssets(root = ROOT): Promise<string[]> {
  const missing: string[] = [];
  for (const a of ASSETS) {
    if (!(await Bun.file(join(root, a.marker)).exists())) missing.push(a.marker);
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
