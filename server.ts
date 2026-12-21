import 'dotenv/config';
import crypto from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import ExcelJS from 'exceljs';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';

const execFile = promisify(execFileCb);

const PORT = Number(process.env.PORT || 3000);
const UPLOAD_ROOT = path.resolve(os.tmpdir(), 'vbte-uploads');
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.webm', '.mkv', '.m4v', '.mpeg', '.mpg']);
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/flac',
]);

// Ensure upload root exists
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

function getAiClient(apiVersion?: 'v1' | 'v1beta'): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.');
    (err as Error & { statusCode?: number }).statusCode = 500;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...segments);
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid path access.');
  }
  return target;
}

function getUploadDir(uploadId: string): string {
  if (!UUID_REGEX.test(uploadId)) {
    throw new Error('Invalid upload identifier.');
  }
  return resolveConfinedPath(UPLOAD_ROOT, uploadId);
}

async function cleanupStaleUploads(): Promise<void> {
  try {
    const entries = await fsp.readdir(UPLOAD_ROOT, { withFileTypes: true });
    const now = Date.now();
    const maxAgeMs = 60 * 60 * 1000; // 1 hour
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = resolveConfinedPath(UPLOAD_ROOT, entry.name);
      const stat = await fsp.stat(dirPath);
      if (now - stat.mtimeMs > maxAgeMs) {
        await fsp.rm(dirPath, { recursive: true, force: true });
      }
    }
  } catch {
    // Non-fatal cleanup error
  }
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      const isDailyQuota = /per day|daily|requests per day/i.test(msg);
      const isTransient = /429|503|500|RESOURCE_EXHAUSTED|UNAVAILABLE|timeout|ECONNRESET/i.test(msg);
      if (isDailyQuota || !isTransient || attempt === maxRetries) {
        throw error;
      }
      const delayMs = 800 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  let raw = error instanceof Error ? error.message : 'An unexpected error occurred while calling Gemini API.';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      raw = parsed.error.message;
    }
  } catch {
    // Keep raw string
  }
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return {
      status: 401,
      message: 'The server Gemini API key is invalid or unauthorized. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|Quota exceeded|rate.?limit|429/i.test(raw)) {
    return {
      status: 429,
      message:
        'API rate limit or daily free-tier quota reached. Please wait a moment and click Retry, or select a billing-enabled API key in Settings > Secrets.',
    };
  }
  const statusCode = (error as { statusCode?: number }).statusCode || 500;
  return { status: statusCode, message: raw };
}

let preferHydrogenForAudio = false;

function extractTranscriptionFromResponse(response: {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        audioTranscription?: { text?: string };
      }>;
    };
  }>;
  text?: string;
}): string {
  const candidateParts = response.candidates?.[0]?.content?.parts;
  if (Array.isArray(candidateParts) && candidateParts.length > 0) {
    const textChunks: string[] = [];
    const transcriptionChunks: string[] = [];
    for (const part of candidateParts) {
      if (!part.thought && typeof part.text === 'string' && part.text.trim()) {
        textChunks.push(part.text.trim());
      }
      if (part.audioTranscription && typeof part.audioTranscription.text === 'string' && part.audioTranscription.text.trim()) {
        transcriptionChunks.push(part.audioTranscription.text.trim());
      }
    }
    if (textChunks.length > 0) {
      return textChunks.join('\n').trim();
    }
    if (transcriptionChunks.length > 0) {
      return transcriptionChunks.join('\n').trim();
    }
    return '';
  }
  return (response.text ?? '').trim();
}

async function transcribeAudioBuffer(audioBuffer: Buffer, mimeType: string): Promise<string> {
  const aiBeta = getAiClient('v1beta');
  const aiDefault = getAiClient();
  const base64Audio = audioBuffer.toString('base64');

  const promptText =
    'Listen carefully to this audio clip and transcribe all spoken Bengali (Bangla) words, phrases, and sentences verbatim in Bengali script (বাংলা লিপি). ' +
    'Put each natural spoken sentence, clause, or standalone word on its own line. ' +
    'Do NOT translate into English. Do NOT add timestamps, speaker labels, or commentary. ' +
    'If any word or phrase is indistinct, muffled, or unclear, write [অস্পষ্ট: <best guess>] or [অস্পষ্ট] inline. ' +
    'If the clip contains only silence, music, or non-speech noise with no spoken Bengali words, respond with exactly: [NO_SPEECH]';

  const parts = [
    {
      inlineData: {
        mimeType,
        data: base64Audio,
      },
    },
    { text: promptText },
  ];

  const runHydrogenOrLiteAudio = async () => {
    try {
      return await withRetry(() =>
        aiDefault.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/404|NOT_FOUND|429|RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg)) {
        return await withRetry(() =>
          aiDefault.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: { parts },
          })
        );
      }
      throw err;
    }
  };

  let response;
  if (preferHydrogenForAudio) {
    response = await runHydrogenOrLiteAudio();
  } else {
    try {
      response = await withRetry(() =>
        aiBeta.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: { parts },
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/404|NOT_FOUND|not supported|429|RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg)) {
        preferHydrogenForAudio = true;
        response = await runHydrogenOrLiteAudio();
      } else {
        throw err;
      }
    }
  }

  const text = extractTranscriptionFromResponse(response as Parameters<typeof extractTranscriptionFromResponse>[0]);
  if (!text || text === '[NO_SPEECH]' || /^\[?NO_SPEECH\]?$/i.test(text)) {
    return '';
  }
  return text;
}

interface TranslationSegment {
  bangla: string;
  english: string;
  itemType: 'word' | 'sentence';
  isUnclear: boolean;
  unclearNote?: string;
}

async function translateTranscriptBatch(transcriptText: string): Promise<TranslationSegment[]> {
  const ai = getAiClient();

  const runTranslate = (model: string, thinkingLevel: ThinkingLevel) =>
    withRetry(() =>
      ai.models.generateContent({
        model,
        contents:
          'Analyze the following Bengali (Bangla) speech transcript and produce structured Bangla-to-English translation entries.\n\n' +
          'Transcript:\n' +
          transcriptText,
        config: {
          systemInstruction:
            'You are an expert Bengali-to-English linguist and translator. ' +
            'Process the provided Bengali speech transcript strictly according to these rules:\n' +
            '1. Segment the speech cleanly into meaningful units: standalone spoken words OR complete spoken sentences.\n' +
            '2. Single-word rule: If an entry is a single Bengali word (noun, adjective, verb, greeting word), translate it to the single most accurate English word (e.g., "সুন্দর" -> "Beautiful").\n' +
            '3. Sentence rule: If an entry is a Bengali phrase or sentence, translate it into a complete, natural, grammatically accurate English sentence preserving full context and meaning.\n' +
            '4. Deduplication: Remove unnecessary exact or near-identical repetitions (including repeated filler lines or chunk boundary overlaps) while keeping distinct meaningful dialogue.\n' +
            '5. Unclear audio: If a segment contains [অস্পষ্ট...] or is clearly marked uncertain/indistinct, keep the best readable Bengali text (removing raw bracket tags if clear enough, or keeping [অস্পষ্ট] if unintelligible), set isUnclear to true, and provide a short unclearNote like "Unclear or muffled pronunciation". Otherwise set isUnclear to false and unclearNote to "".\n' +
            '6. Never invent or hallucinate speech not present in the transcript.',
          thinkingConfig: { thinkingLevel },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                bangla: {
                  type: Type.STRING,
                  description: 'The clean Bengali word or sentence in Bengali script.',
                },
                english: {
                  type: Type.STRING,
                  description: 'Concise English word (for single Bangla word) or full English sentence (for Bangla sentence).',
                },
                itemType: {
                  type: Type.STRING,
                  description: 'Either "word" or "sentence".',
                },
                isUnclear: {
                  type: Type.BOOLEAN,
                  description: 'True if this segment was unclear or partially unintelligible in audio.',
                },
                unclearNote: {
                  type: Type.STRING,
                  description: 'Short note if isUnclear is true, otherwise empty string.',
                },
              },
              required: ['bangla', 'english', 'itemType', 'isUnclear'],
            },
          },
        },
      })
    );

  let response;
  try {
    response = await runTranslate('gemini-4-hydrogen', ThinkingLevel.LOW);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/429|RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg)) {
      response = await runTranslate('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL);
    } else {
      throw err;
    }
  }

  const rawJson = (response.text ?? '[]').trim();
  const parsed = JSON.parse(rawJson) as Array<Partial<TranslationSegment>>;
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter((item) => typeof item.bangla === 'string' && item.bangla.trim().length > 0 && typeof item.english === 'string' && item.english.trim().length > 0)
    .map((item) => ({
      bangla: item.bangla!.trim(),
      english: item.english!.trim(),
      itemType: item.itemType === 'word' ? 'word' : 'sentence',
      isUnclear: Boolean(item.isUnclear),
      unclearNote: typeof item.unclearNote === 'string' ? item.unclearNote.trim() : '',
    }));
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[।.,!?;:'"“”‘’\-—–\s]+/g, ' ')
    .trim();
}

function estimateColumnWidth(texts: string[], minWidth: number, maxWidth: number): number {
  let maxLen = minWidth;
  for (const t of texts) {
    const lines = t.split('\n');
    for (const line of lines) {
      // Bengali glyphs and wide characters take slightly more horizontal space in Excel
      const hasBengali = /[\u0980-\u09FF]/.test(line);
      const effectiveLen = hasBengali ? Math.ceil(line.length * 1.18) : line.length;
      if (effectiveLen > maxLen) {
        maxLen = effectiveLen;
      }
    }
  }
  return Math.min(maxWidth, Math.max(minWidth, maxLen + 4));
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const chunkUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  // Periodic cleanup
  setInterval(() => {
    void cleanupStaleUploads();
  }, 15 * 60 * 1000).unref();

  // Health check endpoint for warmup readiness polling
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // 1. Transcribe an extracted audio chunk (client-side WAV/MP3/WebM chunk)
  app.post('/api/transcribe-chunk', chunkUpload.single('audio'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Audio chunk is required.' });
        return;
      }

      const rawMime = (req.file.mimetype || 'audio/wav').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_AUDIO_MIME_TYPES.has(rawMime)) {
        res.status(400).json({ error: `Unsupported audio chunk format: ${rawMime}` });
        return;
      }

      const chunkIndex = Number(req.body?.chunkIndex ?? 0);
      const transcript = await transcribeAudioBuffer(req.file.buffer, rawMime);

      res.json({
        chunkIndex: Number.isFinite(chunkIndex) ? chunkIndex : 0,
        transcript,
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2. Fallback server-side video chunked upload + ffmpeg audio segmentation
  app.post('/api/upload/init', async (req: Request, res: Response) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'video.mp4';
      const fileSize = Number(req.body?.fileSize ?? 0);
      const ext = path.extname(fileName).toLowerCase() || '.mp4';

      if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
        res.status(400).json({ error: 'Unsupported video format. Please upload MP4, MOV, AVI, or WEBM.' });
        return;
      }
      if (fileSize > 500 * 1024 * 1024) {
        res.status(400).json({ error: 'Video file exceeds the 500 MB maximum limit.' });
        return;
      }

      const uploadId = crypto.randomUUID();
      const uploadDir = getUploadDir(uploadId);
      await fsp.mkdir(uploadDir, { recursive: true });
      await fsp.writeFile(resolveConfinedPath(uploadDir, 'meta.json'), JSON.stringify({ ext, createdAt: Date.now() }));

      res.json({ uploadId });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to initialize upload.' });
    }
  });

  app.post('/api/upload/chunk', chunkUpload.single('chunk'), async (req: Request, res: Response) => {
    try {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
      if (!UUID_REGEX.test(uploadId) || !req.file) {
        res.status(400).json({ error: 'Valid uploadId and file chunk are required.' });
        return;
      }
      const uploadDir = getUploadDir(uploadId);
      const videoPath = resolveConfinedPath(uploadDir, 'source.video');
      await fsp.appendFile(videoPath, req.file.buffer);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to store upload chunk.' });
    }
  });

  app.post('/api/upload/extract', async (req: Request, res: Response) => {
    try {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
      if (!UUID_REGEX.test(uploadId)) {
        res.status(400).json({ error: 'Invalid uploadId.' });
        return;
      }
      const uploadDir = getUploadDir(uploadId);
      const videoPath = resolveConfinedPath(uploadDir, 'source.video');
      if (!fs.existsSync(videoPath)) {
        res.status(404).json({ error: 'Uploaded video not found.' });
        return;
      }

      // Check if audio stream exists
      const { stdout: probeOut } = await execFile('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=index',
        '-of',
        'csv=p=0',
        videoPath,
      ]);

      if (!probeOut.trim()) {
        res.status(400).json({ error: 'This video does not contain an audio track to transcribe.' });
        return;
      }

      const chunkPattern = resolveConfinedPath(uploadDir, 'chunk_%03d.mp3');
      await execFile('ffmpeg', [
        '-y',
        '-i',
        videoPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        'segment',
        '-segment_time',
        '30',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '48k',
        chunkPattern,
      ]);

      // Remove original large video immediately after audio extraction
      await fsp.rm(videoPath, { force: true });

      const files = (await fsp.readdir(uploadDir))
        .filter((f) => /^chunk_\d{3}\.mp3$/.test(f))
        .sort();

      if (files.length === 0) {
        res.status(400).json({ error: 'No audio could be extracted from this video.' });
        return;
      }

      res.json({ uploadId, chunkCount: files.length });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Audio extraction failed.' });
    }
  });

  app.post('/api/upload/transcribe-server-chunk', async (req: Request, res: Response) => {
    try {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
      const chunkIndex = Number(req.body?.chunkIndex);
      if (!UUID_REGEX.test(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 999) {
        res.status(400).json({ error: 'Valid uploadId and chunkIndex are required.' });
        return;
      }
      const uploadDir = getUploadDir(uploadId);
      const chunkFileName = `chunk_${String(chunkIndex).padStart(3, '0')}.mp3`;
      const chunkPath = resolveConfinedPath(uploadDir, chunkFileName);

      if (!fs.existsSync(chunkPath)) {
        res.status(404).json({ error: 'Audio chunk not found.' });
        return;
      }

      const audioBuffer = await fsp.readFile(chunkPath);
      const transcript = await transcribeAudioBuffer(audioBuffer, 'audio/mp3');
      res.json({ chunkIndex, transcript });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.delete('/api/upload/:uploadId', async (req: Request, res: Response) => {
    try {
      const uploadId = String(req.params.uploadId || '');
      if (UUID_REGEX.test(uploadId)) {
        const uploadDir = getUploadDir(uploadId);
        await fsp.rm(uploadDir, { recursive: true, force: true });
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // 3. Segment, deduplicate, and translate Bengali transcripts to English
  app.post('/api/translate-segments', async (req: Request, res: Response) => {
    try {
      const transcripts = req.body?.transcripts;
      if (!Array.isArray(transcripts)) {
        res.status(400).json({ error: 'Transcript array is required.' });
        return;
      }

      const combinedLines = transcripts
        .map((t: { text?: unknown }) => (typeof t?.text === 'string' ? t.text.trim() : ''))
        .filter((t: string) => t.length > 0)
        .join('\n')
        .split('\n')
        .map((line: string) => line.trim())
        .filter((line: string) => line.length > 0);

      if (combinedLines.length === 0) {
        res.json({ items: [] });
        return;
      }

      // Batch into chunks of up to 90 lines so very long videos stay well within output token limits
      const batchSize = 90;
      const allItems: TranslationSegment[] = [];
      for (let i = 0; i < combinedLines.length; i += batchSize) {
        const batchText = combinedLines.slice(i, i + batchSize).join('\n');
        const batchResult = await translateTranscriptBatch(batchText);
        allItems.push(...batchResult);
      }

      // Final deduplication pass preserving order
      const seen = new Set<string>();
      const deduplicated: TranslationSegment[] = [];
      for (const item of allItems) {
        const key = normalizeForDedupe(item.bangla);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        deduplicated.push(item);
      }

      res.json({ items: deduplicated });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Generate styled Unicode Excel (.xlsx) export
  app.post('/api/export-excel', async (req: Request, res: Response) => {
    try {
      const rows = req.body?.rows;
      const rawFileName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'bangla-to-english-translation';
      const safeBaseName = rawFileName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'bangla-to-english-translation';

      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'At least one translation row is required to export.' });
        return;
      }

      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Video Bangla to English Translator';
      workbook.created = new Date();

      const sheet = workbook.addWorksheet('Bangla to English', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const serialStrings = rows.map((_, idx) => String(idx + 1).padStart(2, '0'));
      const banglaStrings = rows.map((r: { bangla?: unknown }) => String(r?.bangla ?? '').trim());
      const englishStrings = rows.map((r: { english?: unknown }) => String(r?.english ?? '').trim());

      const banglaWidth = estimateColumnWidth(['Bangla', ...banglaStrings], 24, 58);
      const englishWidth = estimateColumnWidth(['English', ...englishStrings], 24, 58);

      sheet.columns = [
        { header: 'Serial No.', key: 'serialNo', width: 14 },
        { header: 'Bangla', key: 'bangla', width: banglaWidth },
        { header: 'English', key: 'english', width: englishWidth },
      ];

      // Style header row (Bold + Royal Blue fill + White text)
      const headerRow = sheet.getRow(1);
      headerRow.height = 30;
      headerRow.eachCell((cell, colNumber) => {
        cell.font = {
          name: 'Calibri',
          size: 12,
          bold: true,
          color: { argb: 'FFFFFFFF' },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF1D4ED8' },
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 1 ? 'center' : 'left',
          wrapText: true,
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF1E40AF' } },
          left: { style: 'thin', color: { argb: 'FF1E40AF' } },
          bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
          right: { style: 'thin', color: { argb: 'FF1E40AF' } },
        };
      });

      rows.forEach((rawRow: { bangla?: unknown; english?: unknown; isUnclear?: unknown }, index: number) => {
        const serialNo = serialStrings[index];
        const bangla = String(rawRow?.bangla ?? '').trim();
        const english = String(rawRow?.english ?? '').trim();
        const isUnclear = Boolean(rawRow?.isUnclear);

        const row = sheet.addRow({ serialNo, bangla, english });

        // Estimate wrapped line count for clean row height
        const banglaLines = Math.max(1, Math.ceil((bangla.length * 1.18) / Math.max(18, banglaWidth - 4)));
        const englishLines = Math.max(1, Math.ceil(english.length / Math.max(18, englishWidth - 4)));
        const maxLines = Math.max(banglaLines, englishLines);
        row.height = Math.max(24, maxLines * 18 + 8);

        const fillColor = isUnclear ? 'FFFEF3C7' : index % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

        row.eachCell((cell, colNumber) => {
          cell.font = {
            name: colNumber === 2 ? 'Nirmala UI' : 'Calibri',
            size: 11,
            color: { argb: 'FF0F172A' },
          };
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: fillColor },
          };
          cell.alignment = {
            vertical: 'middle',
            horizontal: colNumber === 1 ? 'center' : 'left',
            wrapText: true,
          };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          };
          if (colNumber === 1) {
            cell.numFmt = '@';
          }
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safeBaseName}.xlsx"`);
      res.send(Buffer.from(buffer));
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to generate Excel file.' });
    }
  });

  // Ensure unknown /api/* routes always return JSON rather than Vite HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global error handler for multer/express errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Request processing error.';
    res.status(400).json({ error: message });
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  httpServer.requestTimeout = 300000;
  httpServer.keepAliveTimeout = 65000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Video Bangla to English Translator running on http://localhost:${PORT}`);
  });
}

void startServer();
