"use client";

import { roundPrice } from "@/lib/calculations";
import { useState, useRef, useMemo, useEffect } from 'react';
import { ProgressBar } from '@/components/ui/motion';
import { Upload, X, Loader2, CheckCircle, AlertTriangle, ArrowLeft, FileSpreadsheet, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { createUpload, importRows, recordLastImport, getLastImport, undoLastImport, checkDatabaseColumns, fixDatabaseColumns, type LastImportInfo } from '@/lib/api';
import { importCategoryForMc, isCrownImport, parseMasterlistFile, type ParsedMasterlistRow, type ParsedSheetSummary } from '@/lib/masterlistImport';
import { parseMasterlistImage, isImageFile } from '@/lib/masterlistOcr';
import { getMasterlistMapping, TABBY_MC_CATEGORY } from '@/lib/masterlistMapping';
import { Input } from '@/components/ui/input';
import { useDataOptions, mergeOptions } from '@/lib/dataOptions';
import { getOptions } from '@/lib/optionsConfig';
import { orderBox, outsourceName } from '@/lib/fulfilment';
import type { DatabaseRowType } from '@/types';
import { reviewImportRow, importReviewKey } from '@/lib/importReview';

interface Props {
  onRefresh: () => void;
  /** Existing records: photos are checked against the outsource's earlier orders. */
  records?: DatabaseRowType[];
}

interface Group extends ParsedSheetSummary {
  /** Where this sheet/photo's rows sit in Parsed.rows. */
  start: number;
  isPhoto: boolean;
  warnings: string[];
  /** Excel files: the per-worksheet breakdown (for the summary chips). */
  subSheets?: ParsedSheetSummary[];
}

/** Outsource list: every row gets the outsource as Source and (optionally) goes straight to the Outsource box. */
interface OutsourceChoice {
  on: boolean;
  name: string;
  toBox: boolean;
}

const upper = (v: unknown) => String(v ?? '').toUpperCase().replace(/\s+/g, ' ').trim();

/**
 * The known outsource this list belongs to: one whose name shares a word with
 * the list's title ("TEAM BESHY" -> BESHY) or starts like its codes (BESH01).
 */
function matchOutsource(known: string[], title: string, codes: string[]): string {
  const words = upper(title).split(' ').filter((w) => w.length >= 4 && w !== 'TEAM');
  const prefix = upper(codes.find((c) => /^[A-Z]{3,}\d/i.test(c)) ?? '').replace(/\d.*$/, '');
  return known.find((k) => {
    const kw = upper(k).split(' ');
    return words.some((w) => kw.includes(w)) || (prefix.length >= 3 && kw.some((w) => w.length >= prefix.length && w.startsWith(prefix)));
  }) ?? '';
}

interface Parsed {
  crown: boolean;
  rows: ParsedMasterlistRow[];
  liverName: string;
  pageName: string;
  sheets: Group[];
  /** orderId@groupIndex of photo rows whose numbers didn't add up. */
  flagged: Set<string>;
  /** orderId@groupIndex → what the photo reader corrected on that row. */
  notes: Map<string, string>;
}

/**
 * Parses the masterlist in the browser, shows a PREVIEW (per-sheet counts +
 * sample rows + validation warnings) and only writes to the sheet after the
 * user confirms — so a malformed file can't silently import bad rows.
 */
export default function UploadMasterlistFAB({ onRefresh, records = [] }: Props) {
  const [open, setOpen] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [pct, setPct] = useState(0);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const selectedFile = selectedFiles[0] ?? null;
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());
  // Rows whose category was picked by hand: an MC edit no longer replaces it.
  const [manualCategory, setManualCategory] = useState<Set<number>>(new Set());
  const [sources, setSources] = useState<{ name: string; url: string; image: boolean }[]>([]);
  useEffect(() => {
    const files = selectedFiles.map(file => ({ name: file.name, url: URL.createObjectURL(file), image: isImageFile(file) }));
    setSources(files);
    return () => files.forEach(file => URL.revokeObjectURL(file.url));
  }, [selectedFiles]);
  const [lastImport, setLastImport] = useState<LastImportInfo | null>(null);
  const [undoing, setUndoing] = useState(false);
  // Columns the app writes that this customer's Google Sheet doesn't have yet.
  const [missingCols, setMissingCols] = useState<string[]>([]);
  const [fixingCols, setFixingCols] = useState(false);

  // Whenever a preview is shown, check the customer's sheet has every column
  // the import writes (otherwise those values would be silently dropped).
  useEffect(() => {
    if (!parsed) { setMissingCols([]); return; }
    checkDatabaseColumns().then((r) => setMissingCols(r.missing || [])).catch(() => setMissingCols([]));
  }, [parsed]);

  const doFixColumns = async () => {
    setFixingCols(true);
    try {
      const r = await fixDatabaseColumns();
      if (!r.success) { toast.error(r.error || 'Could not update the sheet'); return; }
      toast.success(r.added.length ? `Added ${r.added.length} column(s) to the sheet: ${r.added.join(', ')}` : 'Sheet already has every column');
      setMissingCols([]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the sheet');
    } finally {
      setFixingCols(false);
    }
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const dataOpts = useDataOptions();
  // DATA'S categories, else the ones in Settings (Gold Normal, Special Price…), as Add Client uses.
  const categoryList = useMemo(() => mergeOptions(dataOpts.categories, getOptions('category')), [dataOpts.categories]);
  const [outsource, setOutsource] = useState<OutsourceChoice>({ on: false, name: '', toBox: true });

  // Outsources already in the app (items in the Outsource box) plus DATA'S sources.
  const knownOutsources = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of records) {
      if (orderBox(r) !== 'outsource') continue;
      const n = upper(outsourceName(r));
      if (n && n !== 'NO OUTSOURCE NAME') count.set(n, (count.get(n) || 0) + 1);
    }
    for (const s of dataOpts.sources) { const n = upper(s); if (n && !count.has(n)) count.set(n, 0); }
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  }, [records, dataOpts.sources]);
  // The status this customer uses for the Outsource box (spelt as in their records).
  const outsourceStatus = useMemo(() => {
    const seen = new Map<string, number>();
    records.forEach((r) => { const st = String(r.status ?? '').trim(); if (/outsourc/i.test(st)) seen.set(st, (seen.get(st) || 0) + 1); });
    return [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Outsource';
  }, [records]);

  // Load the most recent (undoable) import whenever the panel opens.
  useEffect(() => {
    if (!open) return;
    getLastImport().then(setLastImport).catch(() => setLastImport(null));
  }, [open]);

  const reset = () => { setSelectedFiles([]); setParsed(null); setProgress(null); };

  const doParse = async () => {
    if (!selectedFiles.length) { toast.error('Please select a file'); return; }
    setReviewed(new Set());
    setManualCategory(new Set());
    setParsing(true);
    try {
      // Excel/CSV files and screenshots can be mixed; each photo = one sheet.
      const crown = await isCrownImport();
      const rows: ParsedMasterlistRow[] = [];
      const sheets: Group[] = [];
      const flagged = new Set<string>();
      const notes = new Map<string, string>();
      for (let fi = 0; fi < selectedFiles.length; fi++) {
        const f = selectedFiles[fi];
        if (isImageFile(f)) {
          setProgress(`Reading photo ${fi + 1} of ${selectedFiles.length}…`);
          const res = await parseMasterlistImage(f, undefined, records, crown);
          const gi = sheets.length;
          sheets.push({ sheetName: f.name, page: res.pageName, liverName: res.liverName, liveDate: res.liveDate, globalRate: res.globalRate, rowCount: res.rows.length, start: rows.length, isPhoto: true, warnings: res.warnings });
          res.flagged.forEach((code) => flagged.add(`${code}@${gi}`));
          Object.entries(res.rowNotes).forEach(([code, note]) => notes.set(`${code}@${gi}`, note));
          rows.push(...res.rows);
        } else {
          const res = await parseMasterlistFile(f, undefined, crown);
          sheets.push({ sheetName: f.name, page: res.pageName, liverName: res.liverName, liveDate: res.liveDate, globalRate: res.globalRate, rowCount: res.rows.length, start: rows.length, isPhoto: false, warnings: res.skipped.length ? [`${res.skipped.length} row(s) not imported — ${res.skipped.slice(0, 5).join('; ')}${res.skipped.length > 5 ? '…' : ''}`] : [], subSheets: res.sheets });
          rows.push(...res.rows);
        }
      }
      if (rows.length === 0) {
        toast.error('No valid rows found. Check the file matches this customer\'s masterlist setup.');
        return;
      }
      // Gold bars (24K): this customer's own gold bar category, if DATA'S has one.
      const barCat = categoryList.find((c) => /gold\s*-?\s*bar|24\s*k/i.test(c));
      if (barCat) rows.forEach((r) => { if (/24K/i.test(r.tog)) r.category = barCat; });
      // Same spelling as the category list ("GOLD NORMAL" → "Gold Normal"), so the dropdown shows it.
      rows.forEach((r) => { const hit = categoryList.find((c) => c.toLowerCase() === String(r.category ?? '').toLowerCase()); if (hit) r.category = hit; });
      const title = sheets[0]?.page || sheets[0]?.liverName || '';
      const match = matchOutsource(knownOutsources, title, rows.map((r) => r.orderId));
      setOutsource({ on: !!match, name: match || upper(title), toBox: true });
      setParsed({ crown, rows, liverName: sheets[0]?.liverName ?? '', pageName: sheets[0]?.page ?? '', sheets, flagged, notes });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not read file');
    } finally {
      setParsing(false);
      setProgress(null);
    }
  };

  // ── Editing photo results before import ──
  const groupOf = (i: number) => parsed?.sheets.findIndex((g) => i >= g.start && i < g.start + g.rowCount) ?? -1;
  const editGroup = (gi: number, patch: { liverName?: string; liveDate?: string }) =>
    setParsed((p) => {
      if (!p) return p;
      const g = p.sheets[gi];
      const rows = p.rows.map((r, i) =>
        i >= g.start && i < g.start + g.rowCount
          ? { ...r, ...(patch.liverName !== undefined ? { liverName: patch.liverName } : {}), ...(patch.liveDate !== undefined ? { dateOfLive: patch.liveDate } : {}) }
          : r);
      const sheets = p.sheets.map((s, k) => (k === gi ? { ...s, ...patch } : s));
      return { ...p, rows, sheets };
    });
  const editRow = (i: number, patch: Partial<ParsedMasterlistRow>) =>
    setParsed((p) => {
      if (!p) return p;
      const m = getMasterlistMapping();
      const rows = p.rows.map((r, k) => {
        if (k !== i) return r;
        const next = { ...r, ...patch };
        if (patch.mc !== undefined || patch.goldRate !== undefined) {
          const mc = parseFloat(next.mc) || 0;
          if (m.priceMode === 'rate_plus_mc') next.clientRate = String((parseFloat(next.goldRate) || 0) + mc);
          const cat = importCategoryForMc(m, mc, p.crown);
          if (cat.toLowerCase() === TABBY_MC_CATEGORY.toLowerCase()) {
            next.modeOfPayment = 'Tabby';
            next.tabbyIncluded = 'Yes';
          } else {
            if (cat && !manualCategory.has(i)) next.category = cat;
            if (r.tabbyIncluded) { next.modeOfPayment = undefined; next.tabbyIncluded = undefined; }
          }
        }
        return next;
      });
      return { ...p, rows };
    });

  // Validation warnings against the customer's DATA'S option lists.
  const warnings = useMemo(() => {
    if (!parsed) return { noPrice: 0, unknownCategories: [] as string[], unknownSources: [] as string[] };
    const catSet = new Set(categoryList.map((c) => c.toLowerCase()));
    const srcSet = new Set(dataOpts.sources.map((s) => s.toLowerCase()));
    const unknownCats = new Set<string>();
    const unknownSrc = new Set<string>();
    let noPrice = 0;
    for (const r of parsed.rows) {
      if (!(parseFloat(r.clientRate) > 0)) noPrice++;
      if (catSet.size && r.category && !catSet.has(r.category.toLowerCase())) unknownCats.add(r.category);
      if (srcSet.size && r.source && !srcSet.has(r.source.toLowerCase())) unknownSrc.add(r.source);
    }
    return { noPrice, unknownCategories: [...unknownCats].slice(0, 12), unknownSources: [...unknownSrc].slice(0, 12) };
  }, [parsed, dataOpts, categoryList]);

  // One import id per parsed file, kept across retries: a retry after a failure
  // resends the same Row Keys and the server skips the ones already saved.
  const importIdRef = useRef<{ parsed: unknown; id: string } | null>(null);
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [dupFound, setDupFound] = useState(0);

  const reviewRows = (parsed?.rows ?? []).map((row, i) => {
    const gi = groupOf(i);
    const group = parsed!.sheets[gi];
    const note = parsed!.notes.get(`${row.orderId}@${gi}`);
    const check = reviewImportRow(row);
    // reasons = real problems: the row needs a fix or a "Checked" tick before Import.
    // info = notes only (an auto-correction that adds up, "compare with the photo").
    const info = [note, group?.isPhoto ? 'Compare with the photo before importing.' : ''].filter(Boolean) as string[];
    const reasons = [row.warning, check.mismatch ? 'Calculated amount differs from the source amount.' : '',
      parsed!.flagged.has(`${row.orderId}@${gi}`) ? 'Photo reading needs verification.' : '',
      ...check.errors].filter(Boolean) as string[];
    if (categoryList.length && !categoryList.some(c => c.toLowerCase() === row.category.toLowerCase())) reasons.push('Category is not in your configured category list.');
    if (getMasterlistMapping().priceMode === 'rate_plus_mc' && Number(row.goldRate) > 0 &&
      Math.abs(Number(row.goldRate) + Number(row.mc) - Number(row.clientRate)) > 0.01) {
      reasons.push('Selling rate differs from gold rate + MC. Check or confirm the override.');
    }
    const key = importReviewKey(row, [i, reasons, group?.liveDate, group?.liverName]);
    const required = reasons.length > 0;
    return { ...check, reasons, info, key, required, confirmed: reviewed.has(key) };
  });
  const unresolved = reviewRows.filter(r => r.errors.length || (r.required && !r.confirmed)).length;
  // Which rows hold Import back, and why, for the message beside the button.
  const blockers = reviewRows.map((r, i) => ({ r, code: parsed?.rows[i]?.orderId || `row ${i + 1}` }))
    .filter(({ r }) => r.errors.length || (r.required && !r.confirmed));
  const confirmReview = (key: string, checked: boolean) => setReviewed(previous => {
    const next = new Set(previous); if (checked) next.add(key); else next.delete(key); return next;
  });

  const doImport = async () => {
    if (!parsed) return;
    if (unresolved || missingCols.length) { toast.error('Resolve the highlighted rows and sheet columns before importing.'); return; }
    setImporting(true);
    if (importIdRef.current?.parsed !== parsed) {
      importIdRef.current = { parsed, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
    }
    const importId = importIdRef.current.id;
    const { rows, liverName, pageName, sheets } = parsed;
    const sheetLabel = sheets.length > 1 ? `${sheets.length} sheets` : `${liverName} / ${pageName}`;
    const fileName = `${selectedFiles.length > 1 ? `${selectedFiles.length} files` : (selectedFile?.name ?? 'masterlist')} (${sheetLabel})`;
    let created = 0;
    let duplicates = 0;
    let resumed = 0;
    let matched = 0;
    const allErrors: string[] = [];
    try {
      // Remember the batch BEFORE writing, so even a half-finished import can be undone.
      await recordLastImport({ importId, fileName, count: 0, at: new Date().toISOString(), by: '' }).catch(() => {});
      const BATCH_SIZE = 100; // server appends the whole batch in one request
      for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        setProgress(`Importing ${i + 1}-${Math.min(i + BATCH_SIZE, rows.length)} of ${rows.length}…`);
        setPct(Math.round((i / rows.length) * 100));
        const out = outsource.on && outsource.name.trim() ? upper(outsource.name) : '';
        const batch = rows.slice(i, i + BATCH_SIZE).map((r, j) => {
          const { warning: _w, sourceAmount: _sourceAmount, ...rest } = r;
          void _w;
          return {
            ...rest,
            ...(out ? { source: out, ...(outsource.toBox ? { status: outsourceStatus } : {}) } : {}),
            rowKey: `IMP-${importId}-${i + j}`,
          };
        });
        const result = await importRows({ rows: batch as unknown as Record<string, string>[], importId, allowDuplicates, matchManual: true });
        created += result.createdCount;
        duplicates += result.duplicates || 0;
        resumed += result.alreadyImported || 0;
        matched += result.matchedManual || 0;
        allErrors.push(...result.errors);
        if (created + resumed > 0) {
          await recordLastImport({ importId, fileName, count: created + resumed, at: new Date().toISOString(), by: '' }).catch(() => {});
        }
      }
      await createUpload({
        masterlistFile: fileName,
        status: allErrors.length ? `Processed ${created} items, ${allErrors.length} errors` : `Processed ${created} items`,
      });
      if (created + resumed > 0) {
        const info: LastImportInfo = { importId, fileName, count: created + resumed, at: new Date().toISOString(), by: '' };
        setLastImport(info);
      }
      if (matched > 0) {
        toast.info(`${matched} item${matched === 1 ? ' was' : 's were'} already added by hand (same client, date and code or grams) — linked to that record, not added twice.`);
      }
      if (duplicates > 0) {
        setDupFound(duplicates);
        toast.warning(`${duplicates} item${duplicates === 1 ? ' was' : 's were'} already in Admin (same liver, date, code and description) — skipped, not imported twice.`);
      }
      if (allErrors.length) {
        toast.warning(`Imported ${created} of ${rows.length}. ${allErrors.length} failed — check console.`);
        console.error('Masterlist import errors:', allErrors);
      } else if (created > 0) {
        toast.success(`Imported ${created} item(s)!${resumed ? ` (${resumed} were already saved from the earlier try)` : ''}`);
      } else if (!duplicates && !matched) {
        toast.message('Nothing new to import.');
      }
      if (outsource.on && outsource.name.trim() && created > 0) {
        toast.info(`${created} item(s) saved under outsource ${upper(outsource.name)}${outsource.toBox ? ' in the Outsource box' : ''}.`);
      }
      if (!duplicates || created > 0) { reset(); setDupFound(0); setAllowDuplicates(false); importIdRef.current = null; }
      onRefresh();
    } catch (err) {
      toast.error(`${err instanceof Error ? err.message : 'Import failed'} — ${created} saved so far. Press Import again to continue; nothing will be doubled.`);
    } finally {
      setImporting(false);
      setProgress(null);
      setPct(0);
    }
  };

  const doUndo = async () => {
    if (!lastImport) return;
    if (!confirm(`Undo last import?\n\nThis deletes the ${lastImport.count} row(s) added from "${lastImport.fileName}". This cannot be redone.`)) return;
    setUndoing(true);
    try {
      const res = await undoLastImport({ importId: lastImport.importId });
      if (res.success) {
        toast.success(`Removed ${res.deleted} imported row(s).`);
        setLastImport(null);
        onRefresh();
      } else {
        toast.error(res.error || 'Nothing to undo.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Undo failed');
    } finally {
      setUndoing(false);
    }
  };

  const hasPhotos = !!parsed?.sheets.some((g) => g.isPhoto);
  // Photos: show every row (so each can be checked/edited). Excel: a sample.
  const warnCount = parsed?.rows.filter(r => r.warning).length ?? 0;
  const preview = parsed?.rows ?? [];
  const chips = parsed?.sheets.flatMap((g) => g.subSheets ?? [g]) ?? [];

  return (
    <Sheet open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <SheetTrigger asChild>
        <Button size="sm" className="h-7 px-2 text-[10px] sm:text-xs cursor-pointer font-cinzel uppercase tracking-wider">
          <Upload className="h-3 w-3 sm:mr-1" />
          <span className="hidden sm:inline">Upload Masterlist</span>
          <span className="sr-only sm:hidden">Upload</span>
        </Button>
      </SheetTrigger>

      <SheetContent side="bottom" className="border-border pb-8 bg-card max-h-[92vh] overflow-y-auto" aria-describedby={undefined}>
        <SheetHeader className="mb-4">
          <SheetTitle className="font-cinzel text-primary">
            {parsed ? 'Preview import' : 'Upload Masterlist'}
          </SheetTitle>
        </SheetHeader>

        {!parsed ? (
          <div className="space-y-4">
            {lastImport && (
              <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] text-muted-foreground">Last import</p>
                  <p className="text-xs text-foreground truncate">{lastImport.fileName}</p>
                  <p className="text-[11px] text-muted-foreground">{lastImport.count} row(s) added</p>
                </div>
                <Button variant="outline" size="sm" onClick={doUndo} disabled={undoing} className="shrink-0 h-8 text-xs">
                  {undoing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Undo2 className="h-3.5 w-3.5 mr-1.5" /> Undo</>}
                </Button>
              </div>
            )}
            <div>
              <Label className="text-sm text-muted-foreground mb-2 block">Liver or outsource masterlist (Excel / CSV or photo)</Label>
              <div
                className="border-2 border-dashed border-border rounded-lg p-6 text-center cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => fileRef.current?.click()}
              >
                {selectedFiles.length > 1 ? (
                  <div className="flex items-center justify-center gap-2">
                    <CheckCircle className="h-4 w-4 text-primary" />
                    <span className="text-sm text-foreground">{selectedFiles.length} files selected</span>
                    <button onClick={(e) => { e.stopPropagation(); setSelectedFiles([]); }}><X className="h-4 w-4 text-muted-foreground" /></button>
                  </div>
                ) : selectedFile ? (
                  <div className="flex items-center justify-center gap-2">
                    <CheckCircle className="h-4 w-4 text-primary" />
                    <span className="text-sm text-foreground truncate max-w-[200px]">{selectedFile.name}</span>
                    <button onClick={(e) => { e.stopPropagation(); setSelectedFiles([]); }}><X className="h-4 w-4 text-muted-foreground" /></button>
                  </div>
                ) : (
                  <div>
                    <Upload className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">Tap to select file</p>
                    <p className="text-[11px] text-muted-foreground mt-1">Excel / CSV, or screenshots (PNG/JPG) — you can pick several at once</p>
                  </div>
                )}
              </div>
              <input ref={fileRef} type="file" multiple accept=".xlsx,.xls,.csv,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { setSelectedFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
            </div>
            <Button onClick={doParse} disabled={parsing || !selectedFile} className="w-full font-cinzel uppercase tracking-widest">
              {parsing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {progress || 'Reading…'}</> : 'Preview'}
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Summary */}
            <div className="rounded-lg border border-border p-3">
              <p className="text-sm">
                <span className="font-semibold text-primary">{parsed.rows.length}</span> items ready across{' '}
                <span className="font-semibold">{chips.length}</span> sheet{chips.length !== 1 ? 's' : ''}.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {chips.map((s) => (
                  <span key={s.sheetName} className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground flex items-center gap-1">
                    <FileSpreadsheet className="h-3 w-3" /> {s.page || s.sheetName}: {s.rowCount}
                  </span>
                ))}
              </div>
            </div>

            {/* Outsource list: one choice for every row instead of editing each client */}
            <div className={`rounded-lg border p-3 space-y-2 ${outsource.on ? 'border-primary/50 bg-primary/5' : 'border-border'}`}>
              <label className="flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={outsource.on} onChange={(e) => setOutsource((o) => ({ ...o, on: e.target.checked }))} />
                This list is from an outsource
              </label>
              {outsource.on && (
                <>
                  <label className="text-[11px] text-muted-foreground space-y-1 block">
                    <span>Outsource</span>
                    <Input list="known-outsources" value={outsource.name} onChange={(e) => setOutsource((o) => ({ ...o, name: e.target.value.toUpperCase() }))} className="h-7 text-xs" placeholder="e.g. BESHY" />
                    <datalist id="known-outsources">{knownOutsources.map((n) => <option key={n} value={n} />)}</datalist>
                  </label>
                  <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
                    <input type="checkbox" checked={outsource.toBox} onChange={(e) => setOutsource((o) => ({ ...o, toBox: e.target.checked }))} className="mt-0.5" />
                    <span>Put all {parsed.rows.length} items straight in the Outsource box (status &quot;{outsourceStatus}&quot;), so no client has to be opened one by one.</span>
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    {new Set(parsed.rows.map((r) => upper(r.minerName))).size} clients. Each item keeps its own liver.
                  </p>
                </>
              )}
            </div>

            {/* Warnings */}
            {(warnings.noPrice > 0 || warnings.unknownCategories.length > 0 || warnings.unknownSources.length > 0) && (
              <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 space-y-1">
                <p className="text-xs font-medium text-warning flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Check before importing</p>
                {warnings.noPrice > 0 && <p className="text-[11px] text-muted-foreground">{warnings.noPrice} row(s) have no price — enter a valid selling rate before importing.</p>}
                {warnings.unknownCategories.length > 0 && <p className="text-[11px] text-muted-foreground">Categories not in your DATA&apos;S list: {warnings.unknownCategories.join(', ')}</p>}
                {warnings.unknownSources.length > 0 && <p className="text-[11px] text-muted-foreground">Sources not in your DATA&apos;S list: {warnings.unknownSources.join(', ')}</p>}
              </div>
            )}

            <div className="rounded-lg border border-border p-3 space-y-2">
              <p className="font-semibold text-sm">Review before importing</p>
              <p className="text-xs text-muted-foreground">{unresolved} row(s) still need attention. Missing or invalid prices must be corrected. Confirm photo readings and warnings only after comparing with your original. Editing a reviewed row requires another check.</p>
              {sources.map((source, i) => <details key={source.url} open={sources.length === 1}>
                <summary className="cursor-pointer text-sm text-primary">Original {i + 1}: {source.name}</summary>
                <a href={source.url} target="_blank" rel="noreferrer" className="text-xs underline">Open original in another tab for side-by-side comparison</a>
                {source.image && <img src={source.url} alt={`Original masterlist: ${source.name}`} className="mt-2 max-h-[45vh] w-auto max-w-full object-contain" />}
                {!source.image && <p className="text-xs text-muted-foreground">Open the original workbook to compare its amounts and totals with the rows below.</p>}
              </details>)}
            </div>
            {/* Source-level warnings stay visible for photos and workbooks. */}
            {parsed.sheets.map((g, gi) => (
              <div key={gi} className="rounded-lg border border-border p-3 space-y-2">
                <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                  <FileSpreadsheet className="h-3 w-3" /> Photo: <span className="text-foreground truncate">{g.sheetName}</span> · {g.rowCount} item(s)
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] text-muted-foreground space-y-1">
                    <span>Liver</span>
                    <Input value={g.liverName} onChange={(e) => editGroup(gi, { liverName: e.target.value.toUpperCase() })} className="h-7 text-xs" />
                  </label>
                  <label className="text-[11px] text-muted-foreground space-y-1">
                    <span>Date of live</span>
                    <Input value={g.liveDate} onChange={(e) => editGroup(gi, { liveDate: e.target.value })} className="h-7 text-xs" placeholder="September 17, 2026" />
                  </label>
                </div>
                {g.warnings.map((w, k) => <p key={k} className="text-[11px] text-warning">⚠ {w}</p>)}
              </div>
            ))}

            {/* Sheet format check */}
            {missingCols.length > 0 && (
              <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 space-y-2">
                <p className="text-xs font-medium text-warning flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> This customer&apos;s Google Sheet is missing {missingCols.length} column(s)</p>
                <p className="text-[11px] text-muted-foreground">{missingCols.join(', ')}</p>
                <p className="text-[11px] text-muted-foreground">Values for these would be lost. Fix adds them at the end of the Database tab — existing columns and data aren&apos;t touched.</p>
                <Button size="sm" variant="outline" onClick={doFixColumns} disabled={fixingCols} className="h-7 text-xs">
                  {fixingCols ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null} Fix sheet format
                </Button>
              </div>
            )}

            {/* Sample rows */}
            <div className="rounded-lg border border-border overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-muted/50 text-muted-foreground">
                  <tr>
                    {hasPhotos && <th className="text-left px-2 py-1.5">Code</th>}
                    <th className="text-left px-2 py-1.5">Name</th>
                    <th className="text-left px-2 py-1.5">Item</th>
                    <th className="text-left px-2 py-1.5">Cat</th>
                    <th className="text-right px-2 py-1.5">Qty</th>
                    <th className="text-right px-2 py-1.5">Grams</th>
                    <th className="text-right px-2 py-1.5">Gold rate</th>
                    <th className="text-right px-2 py-1.5">MC</th>
                    <th className="text-right px-2 py-1.5">Rate</th>
                    <th className="text-right px-2 py-1.5">Amount</th>
                    <th className="text-left px-2 py-1.5">Cur</th>
                    <th className="text-left px-2 py-1.5">Price explanation & review</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((r, i) => {
                    const gi = groupOf(i);
                    // Photo rows and rows with a warning can be corrected before importing.
                    const photo = true;
                    const review = reviewRows[i];
                    const note = parsed.notes.get(`${r.orderId}@${gi}`);
                    const bad = parsed.flagged.has(`${r.orderId}@${gi}`) || !!r.warning; // orange = still needs fixing; an auto-correction that adds up only shows its note
                    const cellIn = (field: keyof ParsedMasterlistRow, w: string) => (
                      <Input aria-label={`${r.orderId || `Row ${i + 1}`} ${field}`} disabled={importing} value={String(r[field] ?? '')} onChange={(e) => editRow(i, { [field]: field === 'grams' || field === 'mc' ? e.target.value : e.target.value.toUpperCase() } as Partial<ParsedMasterlistRow>)} className={`h-6 px-1 text-[11px] ${w}`} />
                    );
                    return (
                      <tr key={i} title={[r.warning, note].filter(Boolean).join(' · ') || undefined} className={`border-t border-border/50 ${bad ? 'bg-warning/15' : ''}`}>
                        {hasPhotos && <td className="px-2 py-1 whitespace-nowrap">{photo ? cellIn('orderId', 'w-16') : r.orderId}</td>}
                        <td className="px-2 py-1 truncate max-w-[130px]">{photo ? cellIn('minerName', 'w-28') : r.minerName}</td>
                        <td className="px-2 py-1 truncate max-w-[160px]">{photo ? cellIn('itemDescription', 'w-36') : r.itemDescription}</td>
                        <td className="px-2 py-1">
                          {categoryList.length ? (
                            <select
                              aria-label={`${r.orderId || `Row ${i + 1}`} category`}
                              disabled={importing}
                              value={r.category}
                              onChange={(e) => { setManualCategory((s) => new Set(s).add(i)); editRow(i, { category: e.target.value }); }}
                              className={`h-6 w-36 rounded-md border bg-background px-1 text-[11px] ${categoryList.some((c) => c.toLowerCase() === r.category.toLowerCase()) ? 'border-input' : 'border-warning'}`}
                            >
                              {!categoryList.some((c) => c === r.category) && <option value={r.category}>{r.category || '— choose —'}</option>}
                              {categoryList.map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                          ) : cellIn('category', 'w-32')}
                        </td>
                        <td className="px-2 py-1 text-right">{cellIn('qty', 'w-12')}</td>
                        <td className="px-2 py-1 text-right">{photo ? cellIn('grams', 'w-14 text-right') : r.grams}</td>
                        <td className="px-2 py-1 text-right">{cellIn('goldRate', 'w-20')}</td>
                        <td className="px-2 py-1 text-right">{photo ? cellIn('mc', 'w-12 text-right') : (r.mc || '—')}</td>
                        <td className="px-2 py-1 text-right">{cellIn('clientRate', 'w-20')}</td>
                        <td className="px-2 py-1 text-right">{review.amount.toLocaleString()}</td>
                        <td className="px-2 py-1">{r.currency || 'AED'}</td>
                        <td className="px-2 py-2 min-w-64">
                          <p>{review.explanation} {r.currency || 'AED'}</p>
                          {getMasterlistMapping().priceMode === 'rate_plus_mc' && <p>Gold {r.goldRate || '0'} + MC {r.mc || '0'} = {(Number(r.goldRate) + Number(r.mc)).toFixed(2)} per gram. Selling rate: {r.clientRate}.</p>}
                          {r.sourceAmount !== undefined && <p>Source amount: {r.sourceAmount.toFixed(2)}</p>}
                          <p className="text-muted-foreground">Item totals use the same pricing rules as orders, including whole-unit rounding and applicable payment adjustments.</p>
                          <label className="block mt-1">Date of Live{cellIn('dateOfLive', 'w-36')}</label>
                          {review.info.map((line, n) => <p key={`i${n}`} className="text-muted-foreground">{line}</p>)}
                          {review.reasons.map((reason, n) => <p key={n} className="text-warning">{reason}</p>)}
                          {review.errors.length > 0 && <p className="text-destructive font-medium mt-1">Fix the value above to import this row.</p>}
                          {review.required && review.errors.length === 0 && <label className="flex items-center gap-2 mt-2 font-medium">
                            <input type="checkbox" disabled={importing} checked={review.confirmed} onChange={e => confirmReview(review.key, e.target.checked)} />
                            I checked this row against the photo — it&apos;s correct
                          </label>}
                          {!review.required && <span className="text-success">Ready</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {warnCount > 0 && (
                <div className="text-[11px] px-2 py-1.5 border-t border-border/50 text-warning space-y-0.5">
                  <p className="font-semibold">⚠ {warnCount} row(s) need a check (yellow) — hover a row to see why, and fix the white boxes:</p>
                  {parsed.rows.filter(r => r.warning).slice(0, 6).map((r, k) => <p key={k}>{r.orderId} {r.minerName}: {r.warning}</p>)}
                </div>
              )}
              {hasPhotos && <p className="text-[11px] text-muted-foreground px-2 py-1.5 border-t border-border/50">Read from a photo — check each row against the screenshot. Yellow rows didn&apos;t add up. You can edit any white box.</p>}
              {parsed.rows.length > preview.length && (
                <p className="text-[11px] text-muted-foreground px-2 py-1.5 border-t border-border/50">+ {parsed.rows.length - preview.length} more…</p>
              )}
            </div>

            {dupFound > 0 && (
              <label className="flex items-start gap-2 text-[11px] rounded-lg border border-warning/40 bg-warning/10 p-2 text-warning">
                <input type="checkbox" checked={allowDuplicates} onChange={(e) => setAllowDuplicates(e.target.checked)} className="mt-0.5" />
                <span>{dupFound} item(s) are already in Admin and were skipped. Tick only if they really are NEW items with the same code (then press Import again).</span>
              </label>
            )}

            {importing && <ProgressBar value={pct} label={progress || 'Importing…'} className="mb-1" />}

            {/* Why Import is locked, in plain words, right above the button. */}
            {!importing && (blockers.length > 0 || missingCols.length > 0) && (
              <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs space-y-1">
                <p className="font-semibold text-warning flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Import is locked until these are done:</p>
                {missingCols.length > 0 && <p>• Press <b>Fix sheet format</b> above (the sheet is missing {missingCols.length} column{missingCols.length !== 1 ? 's' : ''}).</p>}
                {blockers.slice(0, 8).map(({ r, code }) => (
                  <p key={code}>• <b>{code}</b>: {r.errors.length ? `fix it — ${r.errors[0]}` : `${r.reasons[0] ?? 'needs a check'} Compare with the photo, fix it if needed, then tick "I checked this row".`}</p>
                ))}
                {blockers.length > 8 && <p>• …and {blockers.length - 8} more row(s) marked in orange.</p>}
              </div>
            )}
            {!importing && parsed.rows.length > 0 && blockers.length === 0 && missingCols.length === 0 && (
              <p className="text-xs text-success">All rows are ready. Compare names and items with the photo, then press Import.</p>
            )}

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setParsed(null)} disabled={importing} className="flex-1">
                <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
              </Button>
              <Button onClick={doImport} disabled={importing || unresolved > 0 || missingCols.length > 0} className="flex-1 font-cinzel uppercase tracking-widest">
                {importing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {progress || 'Importing…'}</> : `Import ${parsed.rows.length}`}
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
