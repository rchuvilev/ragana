// Внешние программы, без которых часть форматов не читается.
//
// 🔴 ЗАЧЕМ ЯВНАЯ ПРОВЕРКА. Все вызовы идут через `.nothrow()`, поэтому
// ОТСУТСТВИЕ программы выглядело ровно как «текста не нашлось»: скан
// молча давал пустую расшифровку, а картинка — пустой OCR. Отличить
// «нет tesseract» от «на картинке нечего распознавать» было невозможно,
// хотя лечится это одной строкой установки.
//
// Программы НЕ вшиваются в бинарь: tesseract с языками весит сотни
// мегабайт и существует во всех системах как пакет, а ffmpeg и poppler
// у большинства уже стоят. Вшивание раздуло бы бинарь ради того, что
// ставится одной командой.

/** Что сломается без программы — попадает в предупреждение. */
const PURPOSE: Record<string, string> = {
  tesseract: 'распознавание текста на картинках и сканах',
  pdftotext: 'текстовый слой PDF',
  pdftoppm: 'рендер страниц PDF для распознавания',
  ffmpeg: 'расшифровка аудио и видео',
  // 🔴 ffprobe ОТДЕЛЬНО, хотя приезжает тем же пакетом: durationOf()
  // зовёт именно его, и собранный без него ffmpeg дал бы длительность 0
  // без единого объяснения.
  ffprobe: 'длительность аудио и видео',
  magick: 'подготовка картинок для Florence-2',
};

/** Как поставить, по менеджеру пакетов каждой системы. */
const INSTALL: Record<string, Record<string, string>> = {
  tesseract: {
    darwin: 'brew install tesseract tesseract-lang',
    linux: 'sudo apt install tesseract-ocr tesseract-ocr-rus',
    win32: 'scoop install tesseract',
  },
  // pdftotext и pdftoppm — один пакет poppler
  pdftotext: {
    darwin: 'brew install poppler',
    linux: 'sudo apt install poppler-utils',
    win32: 'scoop install poppler',
  },
  pdftoppm: {
    darwin: 'brew install poppler',
    linux: 'sudo apt install poppler-utils',
    win32: 'scoop install poppler',
  },
  ffmpeg: {
    darwin: 'brew install ffmpeg',
    linux: 'sudo apt install ffmpeg',
    win32: 'scoop install ffmpeg',
  },
  ffprobe: {
    darwin: 'brew install ffmpeg',
    linux: 'sudo apt install ffmpeg',
    win32: 'scoop install ffmpeg',
  },
  magick: {
    darwin: 'brew install imagemagick',
    linux: 'sudo apt install imagemagick',
    win32: 'scoop install imagemagick',
  },
};

/**
 * Есть ли программа в PATH.
 *
 * Bun.which, а не `command -v` через оболочку: не поднимает процесс и
 * одинаково работает на Windows.
 */
export function hasTool(name: string): boolean {
  return Bun.which(name) !== null;
}

/**
 * Текст про недостающую программу.
 *
 * Отделён от проверки, чтобы его можно было проверить тестом для любой
 * системы, а не только для той, где тест запущен.
 *
 * Сообщение сразу содержит команду установки: предупреждение, по
 * которому непонятно, что делать, ничем не лучше молчания.
 */
export function describeMissing(name: string, platform = process.platform): string {
  const how = INSTALL[name]?.[platform];
  const purpose = PURPOSE[name];
  return `нет программы ${name}`
    + (purpose ? ` (${purpose})` : '')
    + (how ? ` — установите: ${how}` : '');
}

/** Сообщение о недостающей программе — или null, если она на месте. */
export function missingTool(name: string): string | null {
  return hasTool(name) ? null : describeMissing(name);
}

/**
 * Все внешние программы, которыми пользуется приложение.
 *
 * Один список на всё: он же показывается в --status, он же в TUI. Две
 * копии разошлись бы, и человек увидел бы «всё на месте» при нехватке.
 */
export const TOOLS = [
  'pdftotext', 'pdftoppm', 'tesseract', 'ffmpeg', 'ffprobe', 'magick',
] as const;

export interface ToolInfo {
  name: string;
  purpose: string;
  /** Есть ли в PATH. */
  ok: boolean;
  /** Команда установки для текущей системы. */
  install: string;
}

export function toolStatus(platform = process.platform): ToolInfo[] {
  return TOOLS.map((name) => ({
    name,
    purpose: PURPOSE[name] ?? '',
    ok: hasTool(name),
    install: INSTALL[name]?.[platform] ?? '',
  }));
}

/** Первая недостающая из списка. Нужен весь набор — хватит одного отказа. */
export function missingAnyTool(...names: string[]): string | null {
  for (const n of names) {
    const m = missingTool(n);
    if (m) return m;
  }
  return null;
}
