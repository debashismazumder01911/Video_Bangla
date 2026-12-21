import type { ProcessingProgress, TranslationRow } from '../types.ts';

const CHUNK_DURATION_SEC = 30;
const CHUNK_OVERLAP_SEC = 1;
const TARGET_SAMPLE_RATE = 16000;
const BROWSER_DECODE_MAX_BYTES = 180 * 1024 * 1024; // 180 MB
const UPLOAD_SLICE_BYTES = 4 * 1024 * 1024; // 4 MB slices

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifyHtmlResponse(html: string, url: string): 'warmup' | 'auth' | 'other' {
  if (/Starting Server|warmup/i.test(html)) {
    return 'warmup';
  }
  if (/cookie_check|applet-auth-bridge|aistudio\.google\.com/i.test(html) || /cookie_check/i.test(url)) {
    return 'auth';
  }
  return 'other';
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  maxRetries = 5
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const res = await fetch(url, {
        ...init,
        credentials: 'same-origin',
        signal,
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();

      if (res.status === 502 || res.status === 503 || res.status === 504) {
        if (attempt < maxRetries) {
          await sleep(1500, signal);
          continue;
        }
        throw new Error('The translation server is still starting up. Please wait a moment and click Retry.');
      }

      if (contentType.includes('text/html') && url.startsWith('/api/')) {
        const html = await res.text().catch(() => '');
        const kind = classifyHtmlResponse(html, res.url || '');
        if (kind === 'warmup') {
          if (attempt < maxRetries) {
            await sleep(1800, signal);
            continue;
          }
          throw new Error('The server is taking longer than expected to wake up. Please click Retry.');
        }
        if (kind === 'auth') {
          throw new Error('Preview session expired. Please refresh this browser page to reconnect.');
        }
        if (attempt < maxRetries) {
          await sleep(1500, signal);
          continue;
        }
        throw new Error('Unexpected HTML response from server. Please reload the page and try again.');
      }

      return res;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isNetworkErr = err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg);
      if (!isNetworkErr || attempt === maxRetries) {
        if (isNetworkErr) {
          throw new Error(
            'Unable to reach the translation server. Please check your connection or reload the page and click Retry.'
          );
        }
        throw err;
      }
      await sleep(1200 * Math.min(attempt + 1, 3), signal);
    }
  }
  throw lastErr;
}

async function ensureServerReady(
  onProgress: (p: ProcessingProgress) => void,
  signal: AbortSignal
): Promise<void> {
  onProgress({
    stage: 'extracting',
    percent: 4,
    message: 'Connecting to translation server...',
    subMessage: 'Checking server readiness',
  });

  const res = await fetchWithRetry(
    '/api/health',
    { method: 'GET', cache: 'no-store' },
    signal,
    8
  );
  if (!res.ok) {
    throw new Error('Translation server is unavailable right now. Please try again in a moment.');
  }
}

function encodeWavFromFloat32(samples: Float32Array, sampleRate: number): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

async function extractBrowserWavChunks(file: File): Promise<Blob[]> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable in this browser.');
  }

  const arrayBuffer = await file.arrayBuffer();
  const audioCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    await audioCtx.close().catch(() => {});
  }

  if (!decoded || decoded.duration <= 0 || decoded.numberOfChannels === 0) {
    throw new Error('No decodable audio stream found in browser.');
  }

  const totalFrames = Math.ceil(decoded.duration * TARGET_SAMPLE_RATE);
  const offlineCtx = new OfflineAudioContext(1, totalFrames, TARGET_SAMPLE_RATE);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);

  const resampled = await offlineCtx.startRendering();
  const channelData = resampled.getChannelData(0);

  const chunkSamples = CHUNK_DURATION_SEC * TARGET_SAMPLE_RATE;
  const overlapSamples = CHUNK_OVERLAP_SEC * TARGET_SAMPLE_RATE;
  const stepSamples = Math.max(TARGET_SAMPLE_RATE, chunkSamples - overlapSamples);

  const chunks: Blob[] = [];
  if (channelData.length <= chunkSamples) {
    chunks.push(encodeWavFromFloat32(channelData, TARGET_SAMPLE_RATE));
  } else {
    for (let start = 0; start < channelData.length; start += stepSamples) {
      const end = Math.min(channelData.length, start + chunkSamples);
      const slice = channelData.subarray(start, end);
      if (slice.length >= TARGET_SAMPLE_RATE * 0.25) {
        chunks.push(encodeWavFromFloat32(slice, TARGET_SAMPLE_RATE));
      }
      if (end >= channelData.length) break;
    }
  }

  return chunks;
}

async function parseErrorResponse(res: Response): Promise<string> {
  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await res.json()) as { error?: string };
      if (data?.error) return data.error;
    }
  } catch {
    // Fallback to status text
  }
  return `Server responded with status ${res.status}`;
}

async function transcribeWithServerFallback(
  file: File,
  onProgress: (p: ProcessingProgress) => void,
  signal: AbortSignal
): Promise<Array<{ chunkIndex: number; text: string }>> {
  onProgress({
    stage: 'uploading',
    percent: 10,
    message: 'Uploading video for server audio extraction...',
    subMessage: 'Preparing video format conversion',
  });

  const initRes = await fetchWithRetry(
    '/api/upload/init',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, fileSize: file.size }),
    },
    signal
  );
  if (!initRes.ok) {
    throw new Error(await parseErrorResponse(initRes));
  }
  const { uploadId } = (await initRes.json()) as { uploadId: string };

  try {
    const totalSlices = Math.max(1, Math.ceil(file.size / UPLOAD_SLICE_BYTES));
    for (let i = 0; i < totalSlices; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const start = i * UPLOAD_SLICE_BYTES;
      const end = Math.min(file.size, start + UPLOAD_SLICE_BYTES);
      const slice = file.slice(start, end);

      const form = new FormData();
      form.append('uploadId', uploadId);
      form.append('chunk', slice, `slice_${i}.bin`);

      const chunkRes = await fetchWithRetry(
        '/api/upload/chunk',
        {
          method: 'POST',
          body: form,
        },
        signal
      );
      if (!chunkRes.ok) {
        throw new Error(await parseErrorResponse(chunkRes));
      }

      const uploadPct = 10 + Math.round(((i + 1) / totalSlices) * 20);
      onProgress({
        stage: 'uploading',
        percent: uploadPct,
        message: 'Uploading video for audio extraction...',
        subMessage: `Part ${i + 1} of ${totalSlices}`,
      });
    }

    onProgress({
      stage: 'extracting',
      percent: 34,
      message: 'Extracting and splitting audio track...',
      subMessage: 'Converting audio stream into manageable chunks',
    });

    const extractRes = await fetchWithRetry(
      '/api/upload/extract',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId }),
      },
      signal
    );
    if (!extractRes.ok) {
      throw new Error(await parseErrorResponse(extractRes));
    }
    const { chunkCount } = (await extractRes.json()) as { chunkCount: number };

    const transcripts: Array<{ chunkIndex: number; text: string }> = [];
    for (let i = 0; i < chunkCount; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      const pct = 38 + Math.round((i / chunkCount) * 42);
      onProgress({
        stage: 'transcribing',
        percent: pct,
        message: `Transcribing Bengali speech (chunk ${i + 1} of ${chunkCount})...`,
        subMessage: 'Recognizing spoken words and sentences',
        currentChunk: i + 1,
        totalChunks: chunkCount,
      });

      const res = await fetchWithRetry(
        '/api/upload/transcribe-server-chunk',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId, chunkIndex: i }),
        },
        signal
      );
      if (!res.ok) {
        throw new Error(await parseErrorResponse(res));
      }
      const data = (await res.json()) as { chunkIndex: number; transcript: string };
      transcripts.push({ chunkIndex: data.chunkIndex, text: data.transcript || '' });
    }

    return transcripts;
  } finally {
    fetch(`/api/upload/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    }).catch(() => {});
  }
}

export async function analyzeVideoAndTranslate(
  file: File,
  onProgress: (p: ProcessingProgress) => void,
  signal: AbortSignal
): Promise<TranslationRow[]> {
  await ensureServerReady(onProgress, signal);

  let transcripts: Array<{ chunkIndex: number; text: string }> = [];
  let usedBrowserExtraction = false;

  if (file.size <= BROWSER_DECODE_MAX_BYTES) {
    try {
      onProgress({
        stage: 'extracting',
        percent: 8,
        message: 'Extracting audio track from video...',
        subMessage: 'Preparing 16 kHz audio chunks for speech recognition',
      });

      const wavChunks = await extractBrowserWavChunks(file);
      usedBrowserExtraction = true;

      for (let i = 0; i < wavChunks.length; i++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        const pct = 16 + Math.round((i / wavChunks.length) * 64);
        onProgress({
          stage: 'transcribing',
          percent: pct,
          message: `Transcribing Bengali speech (chunk ${i + 1} of ${wavChunks.length})...`,
          subMessage: 'Analyzing spoken Bangla words and conversations',
          currentChunk: i + 1,
          totalChunks: wavChunks.length,
        });

        const form = new FormData();
        form.append('audio', wavChunks[i], `chunk_${i}.wav`);
        form.append('chunkIndex', String(i));
        form.append('totalChunks', String(wavChunks.length));

        const res = await fetchWithRetry(
          '/api/transcribe-chunk',
          {
            method: 'POST',
            body: form,
          },
          signal
        );
        if (!res.ok) {
          throw new Error(await parseErrorResponse(res));
        }

        const data = (await res.json()) as { chunkIndex: number; transcript: string };
        transcripts.push({ chunkIndex: data.chunkIndex, text: data.transcript || '' });
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw err;
      }
      if (!usedBrowserExtraction) {
        transcripts = await transcribeWithServerFallback(file, onProgress, signal);
      } else {
        throw err;
      }
    }
  } else {
    transcripts = await transcribeWithServerFallback(file, onProgress, signal);
  }

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const nonEmptyTranscripts = transcripts.filter((t) => t.text.trim().length > 0);
  if (nonEmptyTranscripts.length === 0) {
    throw new Error('No spoken Bengali words or sentences were detected in this video.');
  }

  onProgress({
    stage: 'translating',
    percent: 86,
    message: 'Translating Bengali into English and structuring rows...',
    subMessage: 'Removing duplicate lines and matching words & full sentences',
  });

  const translateRes = await fetchWithRetry(
    '/api/translate-segments',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcripts: nonEmptyTranscripts }),
    },
    signal
  );

  if (!translateRes.ok) {
    throw new Error(await parseErrorResponse(translateRes));
  }

  const data = (await translateRes.json()) as {
    items: Array<{
      bangla: string;
      english: string;
      itemType: 'word' | 'sentence';
      isUnclear: boolean;
      unclearNote?: string;
    }>;
  };

  const rows: TranslationRow[] = (data.items || []).map((item, idx) => ({
    id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
    bangla: item.bangla,
    english: item.english,
    itemType: item.itemType === 'word' ? 'word' : 'sentence',
    isUnclear: Boolean(item.isUnclear),
    unclearNote: item.unclearNote || '',
  }));

  if (rows.length === 0) {
    throw new Error('Could not extract translatable Bengali speech from the video.');
  }

  onProgress({
    stage: 'completed',
    percent: 100,
    message: `Completed! ${rows.length} Bangla-to-English entries ready.`,
    subMessage: 'Review, edit, or export your spreadsheet below',
  });

  return rows;
}
