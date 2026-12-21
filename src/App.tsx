import { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, FolderOpen } from 'lucide-react';
import { VideoUploader } from './components/VideoUploader.tsx';
import { TranslationTable } from './components/TranslationTable.tsx';
import { analyzeVideoAndTranslate } from './lib/audioProcessor.ts';
import { downloadExcelFile, downloadTxtFile, getVideoBaseName } from './lib/exportUtils.ts';
import type { ProcessingProgress, TranslationRow, VideoMetadata } from './types.ts';

const INITIAL_PROGRESS: ProcessingProgress = {
  stage: 'idle',
  percent: 0,
  message: '',
};

const ALLOWED_VIDEO_EXT_REGEX = /\.(mp4|mov|avi|webm|mkv|m4v|mpeg|mpg)$/i;

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[।.,!?;:'"“”‘’\-—–\s]+/g, ' ')
    .trim();
}

function extractVideoMetadata(file: File): Promise<VideoMetadata> {
  return new Promise((resolve) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const url = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';

    const ext = file.name.split('.').pop()?.toUpperCase() || 'VIDEO';
    const fallbackTimeout = window.setTimeout(() => {
      resolve({
        id,
        file,
        url,
        name: file.name,
        sizeBytes: file.size,
        durationSeconds: 0,
        mimeType: file.type || 'video/mp4',
        formatLabel: ext,
        status: 'pending',
      });
    }, 3000);

    probe.onloadedmetadata = () => {
      window.clearTimeout(fallbackTimeout);
      resolve({
        id,
        file,
        url,
        name: file.name,
        sizeBytes: file.size,
        durationSeconds: Number.isFinite(probe.duration) ? probe.duration : 0,
        mimeType: file.type || 'video/mp4',
        formatLabel: ext,
        status: 'pending',
      });
    };

    probe.onerror = () => {
      window.clearTimeout(fallbackTimeout);
      resolve({
        id,
        file,
        url,
        name: file.name,
        sizeBytes: file.size,
        durationSeconds: 0,
        mimeType: file.type || 'video/mp4',
        formatLabel: ext,
        status: 'pending',
      });
    };

    probe.src = url;
  });
}

export default function App() {
  const [videos, setVideos] = useState<VideoMetadata[]>([]);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [rows, setRows] = useState<TranslationRow[]>([]);
  const [progress, setProgress] = useState<ProcessingProgress>(INITIAL_PROGRESS);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const videosRef = useRef<VideoMetadata[]>([]);
  videosRef.current = videos;

  const isProcessing =
    progress.stage === 'extracting' ||
    progress.stage === 'uploading' ||
    progress.stage === 'transcribing' ||
    progress.stage === 'translating';

  useEffect(() => {
    return () => {
      for (const v of videosRef.current) {
        URL.revokeObjectURL(v.url);
      }
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const validFiles = incoming.filter(
      (f) => f.type.startsWith('video/') || ALLOWED_VIDEO_EXT_REGEX.test(f.name)
    );
    const rejectedCount = incoming.length - validFiles.length;

    if (validFiles.length === 0) {
      setErrorMessage('Unsupported file type. Please choose MP4, MOV, AVI, or WEBM video files.');
      return;
    }

    setErrorMessage(
      rejectedCount > 0
        ? `${rejectedCount} non-video file(s) were skipped. Supported formats: MP4, MOV, AVI, WEBM.`
        : null
    );

    const metas = await Promise.all(validFiles.map((f) => extractVideoMetadata(f)));

    setVideos((prev) => {
      // Avoid adding exact duplicate name+size if already queued in same state
      const existingKeys = new Set(prev.map((v) => `${v.name}::${v.sizeBytes}`));
      const uniqueNew = metas.filter((m) => {
        const key = `${m.name}::${m.sizeBytes}`;
        if (existingKeys.has(key)) {
          URL.revokeObjectURL(m.url);
          return false;
        }
        existingKeys.add(key);
        return true;
      });
      const updated = [...prev, ...uniqueNew];
      if (!activeVideoId && updated.length > 0) {
        setActiveVideoId(updated[0].id);
      } else if (uniqueNew.length > 0 && prev.length === 0) {
        setActiveVideoId(uniqueNew[0].id);
      }
      return updated;
    });

    if (progress.stage === 'completed' || progress.stage === 'error') {
      setProgress(INITIAL_PROGRESS);
    }
  };

  const handleRemoveVideo = (id: string) => {
    const target = videos.find((v) => v.id === id);
    if (target) {
      URL.revokeObjectURL(target.url);
    }
    const remaining = videos.filter((v) => v.id !== id);
    setVideos(remaining);
    setRows((prev) => prev.filter((r) => r.sourceVideoId !== id));

    if (activeVideoId === id) {
      setActiveVideoId(remaining[0]?.id || null);
    }
    if (remaining.length === 0) {
      setProgress(INITIAL_PROGRESS);
      setErrorMessage(null);
    }
  };

  const handleClearAllVideos = () => {
    abortControllerRef.current?.abort();
    for (const v of videos) {
      URL.revokeObjectURL(v.url);
    }
    setVideos([]);
    setActiveVideoId(null);
    setRows([]);
    setProgress(INITIAL_PROGRESS);
    setErrorMessage(null);
  };

  const processVideoQueue = async (targetVideos: VideoMetadata[]) => {
    if (targetVideos.length === 0 || isProcessing) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMessage(null);

    const totalVideos = targetVideos.length;
    let totalAddedRows = 0;
    let failedCount = 0;
    let lastError = '';

    for (let i = 0; i < totalVideos; i++) {
      if (controller.signal.aborted) break;
      const currentVideo = targetVideos[i];

      setActiveVideoId(currentVideo.id);
      setVideos((prev) =>
        prev.map((v) =>
          v.id === currentVideo.id ? { ...v, status: 'processing', error: undefined } : v
        )
      );

      try {
        const videoRows = await analyzeVideoAndTranslate(
          currentVideo.file,
          (vp) => {
            const overallPercent = Math.min(
              99,
              Math.round(((i + vp.percent / 100) / totalVideos) * 100)
            );
            const prefix = totalVideos > 1 ? `Video ${i + 1}/${totalVideos} (${currentVideo.name}): ` : '';
            setProgress({
              ...vp,
              percent: overallPercent,
              message: `${prefix}${vp.message}`,
              currentVideoIndex: i + 1,
              totalVideos,
            });
          },
          controller.signal
        );

        const taggedRows: TranslationRow[] = videoRows.map((r) => ({
          ...r,
          sourceVideoId: currentVideo.id,
          sourceVideoName: currentVideo.name,
        }));

        // Replace any previous rows from this same video ID and deduplicate globally across batch
        setRows((prev) => {
          const withoutThisVideo = prev.filter((r) => r.sourceVideoId !== currentVideo.id);
          const seen = new Set(withoutThisVideo.map((r) => normalizeForDedupe(r.bangla)));
          const uniqueForVideo = taggedRows.filter((r) => {
            const key = normalizeForDedupe(r.bangla);
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return [...withoutThisVideo, ...uniqueForVideo];
        });

        totalAddedRows += taggedRows.length;
        setVideos((prev) =>
          prev.map((v) =>
            v.id === currentVideo.id
              ? { ...v, status: 'completed', error: undefined, rowCount: taggedRows.length }
              : v
          )
        );
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || controller.signal.aborted) {
          setVideos((prev) =>
            prev.map((v) => (v.status === 'processing' ? { ...v, status: 'pending' } : v))
          );
          setProgress(INITIAL_PROGRESS);
          return;
        }
        failedCount += 1;
        lastError =
          err instanceof Error ? err.message : 'Unable to analyze this video. Please try again.';
        setVideos((prev) =>
          prev.map((v) =>
            v.id === currentVideo.id ? { ...v, status: 'error', error: lastError } : v
          )
        );
      }
    }

    if (controller.signal.aborted) {
      setProgress(INITIAL_PROGRESS);
      return;
    }

    if (failedCount === totalVideos) {
      setErrorMessage(lastError || 'Analysis failed for all selected videos.');
      setProgress({
        stage: 'error',
        percent: 0,
        message: 'Processing failed',
      });
    } else if (failedCount > 0) {
      setErrorMessage(
        `${totalVideos - failedCount} of ${totalVideos} videos completed. ${failedCount} video(s) failed — use Retry on the failed item below.`
      );
      setProgress({
        stage: 'completed',
        percent: 100,
        message: `Completed with ${failedCount} warning(s).`,
        subMessage: 'Review results below or retry the failed video',
      });
    } else {
      setProgress({
        stage: 'completed',
        percent: 100,
        message:
          totalVideos > 1
            ? `Completed! Processed ${totalVideos} videos (${totalAddedRows} entries).`
            : `Completed! ${totalAddedRows} Bangla-to-English entries ready.`,
        subMessage: 'Review, edit, or export your spreadsheet below',
      });
    }
  };

  const handleAnalyzeAll = () => {
    const pendingOrFailed = videos.filter((v) => v.status === 'pending' || v.status === 'error');
    const targets = pendingOrFailed.length > 0 ? pendingOrFailed : videos;
    void processVideoQueue(targets);
  };

  const handleRetryVideo = (id: string) => {
    const target = videos.find((v) => v.id === id);
    if (target) {
      void processVideoQueue([target]);
    }
  };

  const handleRetryAll = () => {
    const failed = videos.filter((v) => v.status === 'error' || v.status === 'pending');
    void processVideoQueue(failed.length > 0 ? failed : videos);
  };

  const handleCancelAnalysis = () => {
    abortControllerRef.current?.abort();
    setVideos((prev) =>
      prev.map((v) => (v.status === 'processing' ? { ...v, status: 'pending' } : v))
    );
    setProgress(INITIAL_PROGRESS);
  };

  const handleAddRow = (bangla: string, english: string) => {
    const wordCount = bangla.trim().split(/\s+/).length;
    setRows((prev) => [
      ...prev,
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        bangla,
        english,
        itemType: wordCount <= 1 ? 'word' : 'sentence',
        isUnclear: false,
      },
    ]);
  };

  const handleUpdateRow = (id: string, bangla: string, english: string) => {
    setRows((prev) =>
      prev.map((row) =>
        row.id === id ? { ...row, bangla, english, isUnclear: false, unclearNote: '' } : row
      )
    );
  };

  const handleDeleteRow = (id: string) => {
    setRows((prev) => prev.filter((row) => row.id !== id));
  };

  const exportBaseName =
    videos.length > 1
      ? `bangla-to-english-${videos.length}-videos`
      : getVideoBaseName(videos[0]?.name);

  const handleDownloadExcel = async () => {
    if (rows.length === 0 || isExporting) return;
    setIsExporting(true);
    setErrorMessage(null);
    try {
      await downloadExcelFile(rows, exportBaseName);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to generate Excel (.xlsx) file.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadTxt = () => {
    if (rows.length === 0) return;
    downloadTxtFile(rows, exportBaseName);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Navigation Bar (Strict 3-Zone Contract) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Video Bangla to English Translator
          </a>

          {/* Zone 2: Concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#upload-section"
              className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0"
            >
              Video Upload
            </a>
            <a
              href="#results-section"
              className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0"
            >
              Translation Table
            </a>
            <a
              href="#workflow-section"
              className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0"
            >
              Workflow
            </a>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            {rows.length > 0 ? (
              <button
                type="button"
                onClick={handleDownloadExcel}
                disabled={isExporting}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>{isExporting ? 'Exporting...' : 'Download Excel'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessing}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
                <span>Upload Videos</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Dashboard Workspace */}
      <main id="top" className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Compact Workspace Intro */}
        <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-6">
          <div className="max-w-3xl">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
              Transcribe Bengali Video Speech into Structured English Spreadsheets
            </h1>
            <p className="mt-2 text-sm sm:text-base text-slate-600 font-bangla leading-relaxed">
              এক বা একাধিক বাংলা ভিডিও আপলোড করুন, অডিও থেকে প্রতিটি শব্দ ও বাক্য শনাক্ত করে সঠিক ইংরেজি অনুবাদ তৈরি করুন এবং সাজানো Excel (.xlsx) ফাইল ডাউনলোড করুন।
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-500 shrink-0">
            <span>MP4 · MOV · AVI · WEBM</span>
            <span aria-hidden="true">·</span>
            <span>Batch Upload · Unicode XLSX</span>
          </div>
        </section>

        {/* Step 1 & 2: Multi-Video Upload, Preview & Progress */}
        <VideoUploader
          videos={videos}
          activeVideoId={activeVideoId}
          progress={progress}
          errorMessage={errorMessage}
          isProcessing={isProcessing}
          fileInputRef={fileInputRef}
          onFilesSelected={handleFilesSelected}
          onSelectActiveVideo={setActiveVideoId}
          onRemoveVideo={handleRemoveVideo}
          onClearAllVideos={handleClearAllVideos}
          onAnalyzeAll={handleAnalyzeAll}
          onRetryVideo={handleRetryVideo}
          onCancelAnalysis={handleCancelAnalysis}
          onRetryAll={handleRetryAll}
        />

        {/* Step 3: Results Table & Export */}
        <TranslationTable
          rows={rows}
          isProcessing={isProcessing}
          isExporting={isExporting}
          onAddRow={handleAddRow}
          onUpdateRow={handleUpdateRow}
          onDeleteRow={handleDeleteRow}
          onDownloadExcel={handleDownloadExcel}
          onDownloadTxt={handleDownloadTxt}
        />

        {/* Compact 4-Step Workflow Reference */}
        <section
          id="workflow-section"
          aria-labelledby="workflow-heading"
          className="bg-white border border-slate-200 rounded-xl p-6"
        >
          <h2 id="workflow-heading" className="text-sm font-semibold text-slate-900">
            How Translation &amp; Export Works
          </h2>
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="text-xs font-mono-tabular font-semibold text-blue-600">01. Batch Upload</p>
              <p className="mt-1 text-sm font-medium text-slate-900">Select One or Many Videos</p>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Select multiple MP4, MOV, AVI, or WEBM files at once via Browse File or drag and drop.
              </p>
            </div>
            <div>
              <p className="text-xs font-mono-tabular font-semibold text-blue-600">02. Audio Chunking</p>
              <p className="mt-1 text-sm font-medium text-slate-900">Bengali Speech Recognition</p>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Each video is segmented into audio chunks to transcribe Bangla words and dialogue accurately.
              </p>
            </div>
            <div>
              <p className="text-xs font-mono-tabular font-semibold text-blue-600">03. Smart Translation</p>
              <p className="mt-1 text-sm font-medium text-slate-900">Word &amp; Sentence Matching</p>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Single Bangla words map to English words, full sentences map to complete English sentences, and duplicates are merged.
              </p>
            </div>
            <div>
              <p className="text-xs font-mono-tabular font-semibold text-blue-600">04. Edit &amp; Export</p>
              <p className="mt-1 text-sm font-medium text-slate-900">Styled Excel (.xlsx)</p>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Edit, add, search, or copy rows anytime, then download one formatted Unicode Excel or TXT file.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>Video Bangla to English Translator</span>
          <span>Compatible with Microsoft Excel &amp; Google Sheets</span>
        </div>
      </footer>
    </div>
  );
}
