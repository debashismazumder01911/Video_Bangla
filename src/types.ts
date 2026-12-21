export type VideoItemStatus = 'pending' | 'processing' | 'completed' | 'error';

export interface VideoMetadata {
  id: string;
  file: File;
  url: string;
  name: string;
  sizeBytes: number;
  durationSeconds: number;
  mimeType: string;
  formatLabel: string;
  status: VideoItemStatus;
  error?: string;
  rowCount?: number;
}

export interface TranslationRow {
  id: string;
  bangla: string;
  english: string;
  itemType: 'word' | 'sentence';
  isUnclear: boolean;
  unclearNote?: string;
  sourceVideoId?: string;
  sourceVideoName?: string;
}

export type ProcessingStage =
  | 'idle'
  | 'extracting'
  | 'uploading'
  | 'transcribing'
  | 'translating'
  | 'completed'
  | 'error';

export interface ProcessingProgress {
  stage: ProcessingStage;
  percent: number;
  message: string;
  subMessage?: string;
  currentChunk?: number;
  totalChunks?: number;
  currentVideoIndex?: number;
  totalVideos?: number;
}
