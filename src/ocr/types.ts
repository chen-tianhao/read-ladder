export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLine {
  box: Box;
  text: string;
  /** 识别置信度 0–1，逐字符概率的均值 */
  conf: number;
}

export interface OcrPage {
  width: number;
  height: number;
  lines: OcrLine[];
}

export type OcrStage = 'model' | 'det' | 'rec';

export type OcrProgress = (stage: OcrStage, ratio: number) => void;

export const MODEL_BASE = 'ocr/';
