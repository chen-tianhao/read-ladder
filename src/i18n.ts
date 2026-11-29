/** 界面文案。内容正文不翻译，只翻译界面骨架。 */

export type UiLang = 'zh' | 'en';

type Dict = Record<string, string>;

const zh: Dict = {
  'app.title': '阅读阶梯',
  'app.tagline': '把一段话切成小台阶，一步一步读下去',
  'a11y.skip': '跳到正文',

  'tool.level': '辅助等级',
  'tool.rate': '语速',
  'tool.voice': '语音',
  'tool.font': '字号',
  'tool.pinyin': '拼音',
  'level.1': '长句块',
  'level.2': '短语',
  'level.3': '词',
  'level.hint.1': '每个色块是一句或半句，先练断句。',
  'level.hint.2': '每个色块是一小组词，读起来更轻。',
  'level.hint.3': '每个色块是一个词，适合刚起步的读者。',

  'library.title': '内容库',
  'action.paste': '自定义内容',
  'action.export': '导出 PDF',
  'action.cancel': '取消',
  'action.apply': '开始阅读',

  'voice.auto': '自动选择',
  'voice.none': '系统未安装语音',
  'pinyin.onlyZh': '拼音只对中文内容生效',
  'pinyin.failed': '拼音词库加载失败，请检查网络后重试',
  'hint.block': '点一下色块就会朗读；电脑上把鼠标停在色块上两秒也会朗读。',

  'paste.title': '自定义阅读内容',
  'paste.desc': '中文或英文都可以，建议整段粘贴，标点会帮你带出停顿。',
  'paste.placeholder': '把要读的文字粘贴到这里…',
  'paste.empty': '请先粘贴一些文字。',

  'footer.note': '预置内容均为公版或原创，可自由用于教学。',

  'meta.age': '{n} 岁',
  'meta.lang.zh': '中文',
  'meta.lang.en': '英文',
  'meta.chunks': '{n} 个色块',
  'meta.custom': '我的文本',

  'print.title': '阅读阶梯 · Read Ladder',

  'tab.text': '粘贴文本',
  'tab.photo': '上传照片',
  'ocr.notice':
    '只支持单语种打印稿：一页全中文，或全英文。请不要上传带拼音的教材、中英混排、手写或艺术字。',
  'ocr.lang': '文字语言',
  'ocr.pick': '选择照片，最多 5 张',
  'ocr.recognize': '开始识别',
  'ocr.heic': 'iPhone 的 HEIC 照片请先在相册里截图，再上传截图。',
  'ocr.shoot': '纸张平铺、正面拍摄、避免阴影与折痕。',
  'ocr.privacy': '识别在你的浏览器里完成，照片不会上传。',
  'ocr.loading': '正在下载识别模型（约 21 MB），仅第一次需要。',
  'ocr.stage.prepare': '预处理',
  'ocr.stage.det': '定位文字',
  'ocr.stage.rec': '识别文字',
  'ocr.stage.layout': '整理版面',
  'ocr.stage.crop': '裁切插图',
  'ocr.page': '第 {n} / {m} 页',
  'ocr.tooMany': '最多只能选 5 张。',
  'ocr.tooLarge': '这张图太大，请压缩或截图后再试。',
  'ocr.decodeFailed': '这张图没读出来，可能格式不受支持或文件已损坏。',
  'ocr.empty': '没有识别出文字，可以改用手动粘贴。',
  'ocr.failed': '识别失败，可以改用手动粘贴。',
  'ocr.unavailable': '当前浏览器不支持本地识别，请手动粘贴。',

  'ed.title': '校对识别结果',
  'ed.hint': '请对照原图核对标点、数字与拼写；低置信度的行已标黄。',
  'ed.done': '完成',
  'ed.kind.heading': '标题',
  'ed.kind.text': '段落',
  'ed.kind.table': '表格',
  'ed.kind.image': '插图',
  'ed.kind.caption': '图注',
  'ed.up': '上移',
  'ed.down': '下移',
  'ed.remove': '删除',
  'ed.tableHint': '每行一条，列之间用竖线分隔。',
  'ed.emptyHint': '全部内容已删除，完成后将清除自定义内容。',
};

const en: Dict = {
  'app.title': 'Read Ladder',
  'app.tagline': 'Break a passage into small steps and read one at a time',
  'a11y.skip': 'Skip to text',

  'tool.level': 'Support level',
  'tool.rate': 'Speed',
  'tool.voice': 'Voice',
  'tool.font': 'Text size',
  'tool.pinyin': 'Pinyin',
  'level.1': 'Clause',
  'level.2': 'Phrase',
  'level.3': 'Word',
  'level.hint.1': 'Each block is a sentence or a clause — practise where to pause.',
  'level.hint.2': 'Each block is a small group of words — lighter to hold in mind.',
  'level.hint.3': 'Each block is a single word — for readers just starting out.',

  'library.title': 'Library',
  'action.paste': 'Customize content',
  'action.export': 'Export PDF',
  'action.cancel': 'Cancel',
  'action.apply': 'Start reading',

  'voice.auto': 'Automatic',
  'voice.none': 'No system voices found',
  'pinyin.onlyZh': 'Pinyin only applies to Chinese text',
  'pinyin.failed': 'Could not load the pinyin dictionary. Check your connection.',
  'hint.block': 'Tap a block to hear it. On a computer, hover over it for two seconds.',

  'paste.title': 'Custom reading content',
  'paste.desc': 'Chinese or English. Paste a whole paragraph — punctuation carries the pauses.',
  'paste.placeholder': 'Paste the text you want to read…',
  'paste.empty': 'Please paste some text first.',

  'footer.note': 'All built-in passages are public domain or original, free for classroom use.',

  'meta.age': 'ages {n}',
  'meta.lang.zh': 'Chinese',
  'meta.lang.en': 'English',
  'meta.chunks': '{n} blocks',
  'meta.custom': 'My text',

  'print.title': 'Read Ladder',

  'tab.text': 'Paste text',
  'tab.photo': 'Upload photos',
  'ocr.notice':
    'Single-language printed text only: a page entirely in Chinese, or entirely in English. No pinyin, no mixed languages, no handwriting.',
  'ocr.lang': 'Text language',
  'ocr.pick': 'Choose photos, up to 5',
  'ocr.recognize': 'Recognize text',
  'ocr.heic': 'For HEIC photos on iPhone, take a screenshot in Photos and upload that instead.',
  'ocr.shoot': 'Lay the page flat, shoot straight on, avoid shadows and creases.',
  'ocr.privacy': 'Recognition runs in your browser. Photos are never uploaded.',
  'ocr.loading': 'Downloading the recognition model (~21 MB), first time only.',
  'ocr.stage.prepare': 'Preparing',
  'ocr.stage.det': 'Finding text',
  'ocr.stage.rec': 'Reading',
  'ocr.stage.layout': 'Laying out',
  'ocr.stage.crop': 'Cropping figures',
  'ocr.page': 'Page {n} of {m}',
  'ocr.tooMany': 'You can choose at most 5 photos.',
  'ocr.tooLarge': 'This image is too large. Compress it or take a screenshot first.',
  'ocr.decodeFailed': 'This image could not be read. The format may be unsupported or the file damaged.',
  'ocr.empty': 'No text was found. You can paste the text instead.',
  'ocr.failed': 'Recognition failed. You can paste the text instead.',
  'ocr.unavailable': 'This browser cannot run local recognition. Please paste the text.',

  'ed.title': 'Review the result',
  'ed.hint': 'Check punctuation, numbers and spelling against the photo. Low-confidence lines are highlighted.',
  'ed.done': 'Done',
  'ed.kind.heading': 'Heading',
  'ed.kind.text': 'Paragraph',
  'ed.kind.table': 'Table',
  'ed.kind.image': 'Figure',
  'ed.kind.caption': 'Caption',
  'ed.up': 'Move up',
  'ed.down': 'Move down',
  'ed.remove': 'Delete',
  'ed.tableHint': 'One row per line, columns separated by a vertical bar.',
  'ed.emptyHint': 'Everything was deleted. Finishing will clear the custom content.',
};

const DICTS: Record<UiLang, Dict> = { zh, en };

export function t(lang: UiLang, key: string, vars?: Record<string, string | number>): string {
  let s = DICTS[lang][key] ?? DICTS.zh[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replaceAll(`{${k}}`, String(v));
    }
  }
  return s;
}

/** 把页面里所有 data-i18n / data-i18n-placeholder 节点刷成当前语言 */
export function applyI18n(lang: UiLang): void {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';

  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(lang, key);
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-placeholder]')) {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.setAttribute('placeholder', t(lang, key));
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-label]')) {
    const key = el.dataset.i18nLabel;
    if (key) el.setAttribute('aria-label', t(lang, key));
  }
}
