import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { TranslationRow } from '../types.ts';

interface TranslationTableProps {
  rows: TranslationRow[];
  isProcessing: boolean;
  isExporting: boolean;
  onAddRow: (bangla: string, english: string) => void;
  onUpdateRow: (id: string, bangla: string, english: string) => void;
  onDeleteRow: (id: string) => void;
  onDownloadExcel: () => void;
  onDownloadTxt: () => void;
}

export function TranslationTable({
  rows,
  isProcessing,
  isExporting,
  onAddRow,
  onUpdateRow,
  onDeleteRow,
  onDownloadExcel,
  onDownloadTxt,
}: TranslationTableProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBangla, setEditBangla] = useState('');
  const [editEnglish, setEditEnglish] = useState('');

  const [isAddingRow, setIsAddingRow] = useState(false);
  const [newBangla, setNewBangla] = useState('');
  const [newEnglish, setNewEnglish] = useState('');

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const indexedRows = useMemo(() => {
    return rows.map((row, idx) => ({
      ...row,
      serialNo: String(idx + 1).padStart(2, '0'),
    }));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return indexedRows;
    return indexedRows.filter(
      (r) =>
        r.bangla.toLowerCase().includes(q) ||
        r.english.toLowerCase().includes(q) ||
        r.serialNo.includes(q)
    );
  }, [indexedRows, searchQuery]);

  const unclearCount = useMemo(() => rows.filter((r) => r.isUnclear).length, [rows]);

  const handleStartEdit = (row: TranslationRow) => {
    setEditingId(row.id);
    setEditBangla(row.bangla);
    setEditEnglish(row.english);
  };

  const handleSaveEdit = (id: string) => {
    const b = editBangla.trim();
    const e = editEnglish.trim();
    if (!b || !e) return;
    onUpdateRow(id, b, e);
    setEditingId(null);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditBangla('');
    setEditEnglish('');
  };

  const handleSaveNewRow = (e: React.FormEvent) => {
    e.preventDefault();
    const b = newBangla.trim();
    const en = newEnglish.trim();
    if (!b || !en) return;
    onAddRow(b, en);
    setNewBangla('');
    setNewEnglish('');
    setIsAddingRow(false);
  };

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard fallback
    }
  };

  return (
    <section
      id="results-section"
      aria-labelledby="results-heading"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Table Header & Export Toolbar */}
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 id="results-heading" className="text-base font-semibold text-slate-900">
            Bangla to English Translation Table
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="font-mono-tabular">{rows.length} {rows.length === 1 ? 'entry' : 'entries'}</span>
            {searchQuery.trim() && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{filteredRows.length} matching</span>
              </>
            )}
            {unclearCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium font-mono-tabular">
                  {unclearCount} unclear {unclearCount === 1 ? 'segment' : 'segments'} flagged
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setIsAddingRow((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Row</span>
          </button>

          <button
            type="button"
            onClick={onDownloadTxt}
            disabled={rows.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Download TXT</span>
          </button>

          <button
            type="button"
            onClick={onDownloadExcel}
            disabled={rows.length === 0 || isExporting}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{isExporting ? 'Exporting...' : 'Download Excel'}</span>
          </button>
        </div>
      </div>

      {/* Search & Add Row Bar */}
      {(rows.length > 0 || isAddingRow) && (
        <div className="px-6 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-col gap-3">
          {rows.length > 0 && (
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Bangla or English word / sentence..."
                aria-label="Search translations"
                className="w-full pl-9 pr-8 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600 font-bangla"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {isAddingRow && (
            <form
              onSubmit={handleSaveNewRow}
              className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3.5 bg-white border border-blue-200 rounded-lg"
            >
              <div className="md:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Bangla (Word or Sentence)
                </label>
                <input
                  type="text"
                  required
                  value={newBangla}
                  onChange={(e) => setNewBangla(e.target.value)}
                  placeholder="যেমন: আমি ভালো আছি।"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md font-bangla focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="md:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  English Translation
                </label>
                <input
                  type="text"
                  required
                  value={newEnglish}
                  onChange={(e) => setNewEnglish(e.target.value)}
                  placeholder="e.g. I am fine."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="md:col-span-2 flex items-end gap-2">
                <button
                  type="submit"
                  className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddingRow(false)}
                  className="inline-flex items-center justify-center px-2.5 py-2 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
                  aria-label="Cancel add row"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Table Body / States */}
      {isProcessing && rows.length === 0 ? (
        <div className="p-6 space-y-3" aria-busy="true">
          {[1, 2, 3, 4].map((skeleton) => (
            <div
              key={skeleton}
              className="grid grid-cols-12 gap-4 py-3 border-b border-slate-100 animate-pulse"
            >
              <div className="col-span-1 h-4 bg-slate-200 rounded" />
              <div className="col-span-5 h-4 bg-slate-200 rounded" />
              <div className="col-span-5 h-4 bg-slate-200 rounded" />
              <div className="col-span-1 h-4 bg-slate-200 rounded" />
            </div>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <div className="mx-auto w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
            <Download className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            No translations generated yet
          </h3>
          <p className="text-sm text-slate-600 max-w-md mx-auto mt-1.5">
            Upload a Bengali video above and click <span className="font-semibold text-slate-800">Analyze Video</span>.
            Recognized Bangla words and sentences will appear here alongside their English translations.
          </p>
          <button
            type="button"
            onClick={() => setIsAddingRow(true)}
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Manual Entry</span>
          </button>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-800">
            No entries matched &ldquo;{searchQuery}&rdquo;
          </p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
          >
            Clear search filter
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-blue-600 text-white text-xs font-semibold">
                <th scope="col" className="py-3 px-4 w-24 text-center whitespace-nowrap">
                  Serial No.
                </th>
                <th scope="col" className="py-3 px-4 min-w-[240px]">
                  Bangla
                </th>
                <th scope="col" className="py-3 px-4 min-w-[240px]">
                  English
                </th>
                <th scope="col" className="py-3 px-4 w-32 text-right whitespace-nowrap">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {filteredRows.map((row) => {
                const isEditing = editingId === row.id;
                const copyBanglaKey = `b_${row.id}`;
                const copyEnglishKey = `e_${row.id}`;

                return (
                  <tr
                    key={row.id}
                    className={`transition-colors ${
                      row.isUnclear ? 'bg-amber-50/60 hover:bg-amber-50' : 'hover:bg-slate-50/90'
                    }`}
                  >
                    <td className="py-3.5 px-4 text-center align-top font-mono-tabular text-xs font-semibold text-slate-600">
                      {row.serialNo}
                    </td>

                    {/* Bangla Cell */}
                    <td className="py-3.5 px-4 align-top">
                      {isEditing ? (
                        <textarea
                          rows={2}
                          value={editBangla}
                          onChange={(e) => setEditBangla(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') handleCancelEdit();
                          }}
                          className="w-full px-2.5 py-1.5 text-sm font-bangla border border-blue-400 rounded-md bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
                        />
                      ) : (
                        <div className="group flex items-start justify-between gap-2">
                          <div className="space-y-1">
                            <p className="text-slate-900 font-bangla leading-relaxed">
                              {row.bangla}
                            </p>
                            {row.isUnclear && (
                              <div className="inline-flex items-center gap-1 text-xs font-medium text-amber-800">
                                <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>{row.unclearNote || 'Unclear speech detected — please verify'}</span>
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyText(copyBanglaKey, row.bangla)}
                            title="Copy Bangla text"
                            aria-label="Copy Bangla text"
                            className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors shrink-0 cursor-pointer"
                          >
                            {copiedKey === copyBanglaKey ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </td>

                    {/* English Cell */}
                    <td className="py-3.5 px-4 align-top">
                      {isEditing ? (
                        <textarea
                          rows={2}
                          value={editEnglish}
                          onChange={(e) => setEditEnglish(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') handleCancelEdit();
                          }}
                          className="w-full px-2.5 py-1.5 text-sm border border-blue-400 rounded-md bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
                        />
                      ) : (
                        <div className="group flex items-start justify-between gap-2">
                          <p className="text-slate-800 leading-relaxed">{row.english}</p>
                          <button
                            type="button"
                            onClick={() => handleCopyText(copyEnglishKey, row.english)}
                            title="Copy English text"
                            aria-label="Copy English text"
                            className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors shrink-0 cursor-pointer"
                          >
                            {copiedKey === copyEnglishKey ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </td>

                    {/* Row Actions */}
                    <td className="py-3.5 px-4 text-right align-top whitespace-nowrap">
                      {isEditing ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(row.id)}
                            title="Save changes"
                            aria-label="Save changes"
                            className="p-1.5 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded transition-colors cursor-pointer"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelEdit}
                            title="Cancel editing"
                            aria-label="Cancel editing"
                            className="p-1.5 text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleStartEdit(row)}
                            title="Edit row"
                            aria-label="Edit row"
                            className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteRow(row.id)}
                            title="Delete row"
                            aria-label="Delete row"
                            className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
