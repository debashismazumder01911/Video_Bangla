import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileVideo,
  FolderOpen,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { ProcessingProgress, VideoMetadata } from '../types.ts';
import { formatDuration, formatFileSize } from '../lib/exportUtils.ts';

interface VideoUploaderProps {
  videos: VideoMetadata[];
  activeVideoId: string | null;
  progress: ProcessingProgress;
  errorMessage: string | null;
  isProcessing: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFilesSelected: (files: FileList | File[]) => void;
  onSelectActiveVideo: (id: string) => void;
  onRemoveVideo: (id: string) => void;
  onClearAllVideos: () => void;
  onAnalyzeAll: () => void;
  onRetryVideo: (id: string) => void;
  onCancelAnalysis: () => void;
  onRetryAll: () => void;
}

const ACCEPTED_FORMATS = '.mp4,.mov,.avi,.webm,.mkv,.m4v,.mpeg,.mpg,video/*';

export function VideoUploader({
  videos,
  activeVideoId,
  progress,
  errorMessage,
  isProcessing,
  fileInputRef,
  onFilesSelected,
  onSelectActiveVideo,
  onRemoveVideo,
  onClearAllVideos,
  onAnalyzeAll,
  onRetryVideo,
  onCancelAnalysis,
  onRetryAll,
}: VideoUploaderProps) {
  const [isDragging, setIsDragging] = useState(false);
  const dragCounter = useRef(0);

  const activeVideo = videos.find((v) => v.id === activeVideoId) || videos[0] || null;
  const pendingOrErrorCount = videos.filter((v) => v.status === 'pending' || v.status === 'error').length;
  const completedCount = videos.filter((v) => v.status === 'completed').length;

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current += 1;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setIsDragging(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounter.current = 0;
    if (isProcessing) return;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFilesSelected(e.dataTransfer.files);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFilesSelected(e.target.files);
    }
    e.target.value = '';
  };

  const getAnalyzeButtonLabel = () => {
    if (videos.length === 1) {
      return activeVideo?.status === 'completed' ? 'Re-Analyze Video' : 'Analyze Video';
    }
    if (pendingOrErrorCount > 0 && completedCount > 0) {
      return `Analyze Remaining (${pendingOrErrorCount})`;
    }
    if (completedCount === videos.length) {
      return `Re-Analyze All (${videos.length})`;
    }
    return `Analyze All Videos (${videos.length})`;
  };

  return (
    <section
      id="upload-section"
      aria-labelledby="upload-heading"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={`bg-white border rounded-xl overflow-hidden transition-colors ${
        isDragging && videos.length > 0 ? 'border-blue-600 ring-2 ring-blue-600/20' : 'border-slate-200'
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_FORMATS}
        onChange={handleInputChange}
        className="hidden"
        aria-label="Upload Bengali video files"
      />

      <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 id="upload-heading" className="text-base font-semibold text-slate-900">
            Video Source &amp; Audio Analysis
          </h2>
          <p className="text-sm text-slate-600 font-bangla mt-0.5">
            এক বা একাধিক বাংলা ভিডিও আপলোড করে Preview দেখুন এবং ইংরেজি অনুবাদ শুরু করুন
          </p>
        </div>

        {videos.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Videos</span>
            </button>
            <button
              type="button"
              onClick={onClearAllVideos}
              disabled={isProcessing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-slate-200 rounded-lg hover:bg-red-50 hover:border-red-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{videos.length > 1 ? 'Clear All' : 'Remove'}</span>
            </button>
          </div>
        )}
      </div>

      <div className="p-6">
        {videos.length === 0 ? (
          <div
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`border-2 border-dashed rounded-xl px-6 py-14 text-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              isDragging
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-300 bg-slate-50/60 hover:border-blue-500 hover:bg-blue-50/30'
            }`}
          >
            <div className="mx-auto w-12 h-12 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center mb-4">
              <UploadCloud className="w-6 h-6" />
            </div>

            <h3 className="text-base font-semibold text-slate-900">
              Drag and drop one or multiple Bengali videos here
            </h3>
            <p className="text-sm text-slate-600 mt-1 font-bangla">
              অথবা নিচের বাটনে ক্লিক করে একসাথে একাধিক ভিডিও ফাইল নির্বাচন করুন
            </p>

            <div className="mt-5">
              <span className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap">
                <FolderOpen className="w-4 h-4" />
                <span>Browse File</span>
              </span>
            </div>

            <p className="mt-5 text-xs text-slate-500">
              Supports multiple files at once · MP4, MOV, AVI, WEBM, MKV · Large videos are automatically chunked
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Active Video Preview Frame */}
              <div className="lg:col-span-7 bg-slate-950 rounded-lg overflow-hidden border border-slate-200 flex items-center justify-center min-h-[240px] max-h-[380px]">
                {activeVideo && (
                  <video
                    key={activeVideo.url}
                    src={activeVideo.url}
                    controls
                    preload="metadata"
                    className="w-full h-full max-h-[380px] object-contain"
                  />
                )}
              </div>

              {/* Active Video Metadata, Batch Progress & Primary Action */}
              <div className="lg:col-span-5 flex flex-col justify-between gap-6 py-1">
                <div>
                  {activeVideo && (
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                        <FileVideo className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-slate-900 truncate" title={activeVideo.name}>
                          {activeVideo.name}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600 font-mono-tabular">
                          <span>{formatDuration(activeVideo.durationSeconds)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatFileSize(activeVideo.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{activeVideo.formatLabel}</span>
                          {videos.length > 1 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-blue-700 font-medium">
                                {videos.length} videos queued
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Progress Indicator */}
                  {(isProcessing || progress.stage === 'completed') && (
                    <div className="mt-6 pt-5 border-t border-slate-200">
                      <div className="flex items-center justify-between gap-3 text-sm mb-2">
                        <span className="font-medium text-slate-900 truncate">{progress.message}</span>
                        <span className="font-mono-tabular font-semibold text-blue-700 shrink-0">
                          {progress.percent}%
                        </span>
                      </div>
                      <div
                        className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80"
                        role="progressbar"
                        aria-valuenow={progress.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={`h-full transition-all duration-300 ease-out ${
                            progress.stage === 'completed' ? 'bg-emerald-600' : 'bg-blue-600'
                          }`}
                          style={{ width: `${Math.max(4, progress.percent)}%` }}
                        />
                      </div>
                      {progress.subMessage && (
                        <p className="text-xs text-slate-500 mt-2 truncate">{progress.subMessage}</p>
                      )}
                    </div>
                  )}

                  {/* Error Alert */}
                  {errorMessage && !isProcessing && (
                    <div
                      role="alert"
                      className="mt-5 p-4 rounded-lg bg-red-50 border border-red-200 text-red-900"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold">Analysis could not be completed</p>
                          <p className="text-xs text-red-800 mt-1 leading-relaxed">{errorMessage}</p>
                          <button
                            type="button"
                            onClick={onRetryAll}
                            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Retry Analysis</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Primary Action Row */}
                <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center gap-3">
                  {!isProcessing ? (
                    <button
                      type="button"
                      onClick={onAnalyzeAll}
                      className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>{getAnalyzeButtonLabel()}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onCancelAnalysis}
                      className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      <span>Cancel Processing</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Uploaded Video Queue List (always shown when >= 1 video so users can see & manage multiple videos) */}
            <div className="border-t border-slate-200 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <p className="text-xs font-semibold text-slate-700">
                  Uploaded Videos ({videos.length})
                </p>
                <p className="text-xs text-slate-500">
                  Click any video to preview · Drop more files anywhere above or click Add Videos
                </p>
              </div>

              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                {videos.map((item, idx) => {
                  const isActive = activeVideo?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelectActiveVideo(item.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectActiveVideo(item.id);
                        }
                      }}
                      className={`px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isActive ? 'bg-blue-50/70' : 'bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <span className="font-mono-tabular text-xs font-semibold text-slate-500 w-6 shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-slate-900 truncate" title={item.name}>
                            {item.name}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono-tabular">
                            <span>{formatDuration(item.durationSeconds)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatFileSize(item.sizeBytes)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.formatLabel}</span>
                          </div>
                          {item.status === 'error' && item.error && (
                            <p className="text-xs text-red-700 mt-1">{item.error}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {item.status === 'processing' && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Analyzing</span>
                          </span>
                        )}
                        {item.status === 'completed' && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap font-mono-tabular">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{item.rowCount ?? 0} entries</span>
                          </span>
                        )}
                        {item.status === 'error' && (
                          <button
                            type="button"
                            onClick={() => onRetryVideo(item.id)}
                            disabled={isProcessing}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                        {item.status === 'pending' && (
                          <span className="text-xs text-slate-500 whitespace-nowrap">Ready</span>
                        )}

                        <button
                          type="button"
                          onClick={() => onRemoveVideo(item.id)}
                          disabled={isProcessing && item.status === 'processing'}
                          title="Remove video"
                          aria-label={`Remove ${item.name}`}
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
