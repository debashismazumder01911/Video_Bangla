import type { TranslationRow } from '../types.ts';

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '00:00';
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function getVideoBaseName(fileName?: string): string {
  if (!fileName) return 'bangla-to-english-translation';
  const stripped = fileName.replace(/\.[^/.]+$/, '').trim();
  return stripped || 'bangla-to-english-translation';
}

export async function downloadExcelFile(rows: TranslationRow[], baseFileName: string): Promise<void> {
  const payload = JSON.stringify({
    fileName: baseFileName,
    rows: rows.map((r) => ({
      bangla: r.bangla,
      english: r.english,
      isUnclear: r.isUnclear,
    })),
  });

  let response: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch('/api/export-excel', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if ((res.status === 502 || res.status === 503 || res.status === 504 || ct.includes('text/html')) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    response = res;
    break;
  }

  if (!response) {
    throw new Error('Server is temporarily unavailable. Please try downloading again.');
  }

  if (!response.ok) {
    let message = 'Failed to export Excel spreadsheet.';
    try {
      const errData = (await response.json()) as { error?: string };
      if (errData?.error) message = errData.error;
    } catch {
      // Keep default message
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${baseFileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'bangla-to-english'}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadTxtFile(rows: TranslationRow[], baseFileName: string): void {
  const header = 'Serial No.\tBangla\tEnglish';
  const lines = rows.map((row, idx) => {
    const serial = String(idx + 1).padStart(2, '0');
    const cleanBangla = row.bangla.replace(/\s+/g, ' ').trim();
    const cleanEnglish = row.english.replace(/\s+/g, ' ').trim();
    return `${serial}\t${cleanBangla}\t${cleanEnglish}`;
  });
  const content = '\uFEFF' + [header, ...lines].join('\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${baseFileName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'bangla-to-english'}.txt`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
