import { Capacitor } from "@capacitor/core";
import * as sources from "./sources";
import {
  RangeUnavailable,
  createRangeReader,
  turnProgress,
  withTimeout,
} from "./range-source";
import { fingerprintFromWindows, fingerprintWindows } from "./storage.js";
import { PageTurnAudio } from "./page-audio";
import pageTurnSoundUrl from "./assets/page-turn.mp3?url";
import { horizontalIntent, interiorFoldPoint, completeTurn } from "./gestures";
import "./style.css";
import {
  createIcons,
  AlignJustify,
  ArrowUpRight,
  Ban,
  BookOpen,
  BookOpenCheck,
  BookOpenText,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronUp,
  ChevronsRight,
  CircleHelp,
  Columns2,
  Crop,
  Coffee,
  Contrast,
  Download,
  Ellipsis,
  Expand,
  File as FileIcon,
  FileCheck,
  FileDown,
  FolderOpen,
  FolderSync,
  GalleryHorizontalEnd,
  Highlighter,
  LibraryBig,
  List,
  LockKeyhole,
  Maximize,
  Menu,
  MessageSquare,
  Minimize,
  Minus,
  CloudMoon,
  Image as ImageIcon,
  Moon,
  MoonStar,
  MoveHorizontal,
  NotebookPen,
  PanelRightOpen,
  PanelsLeftBottom,
  PanelsTopLeft,
  Paperclip,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Timer,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
} from "lucide";
const icons = {
  AlignJustify,
  ArrowUpRight,
  Ban,
  BookOpen,
  BookOpenCheck,
  BookOpenText,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronUp,
  ChevronsRight,
  CircleHelp,
  Columns2,
  Crop,
  Coffee,
  Contrast,
  Download,
  Ellipsis,
  Expand,
  File: FileIcon,
  FileCheck,
  FileDown,
  FolderOpen,
  FolderSync,
  GalleryHorizontalEnd,
  Highlighter,
  LibraryBig,
  List,
  LockKeyhole,
  Maximize,
  Menu,
  MessageSquare,
  Minimize,
  Minus,
  Moon,
  MoonStar,
  CloudMoon,
  Image: ImageIcon,
  MoveHorizontal,
  NotebookPen,
  PanelRightOpen,
  PanelsLeftBottom,
  PanelsTopLeft,
  Paperclip,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Timer,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
};
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { PDFDocument, rgb } from "pdf-lib";
import * as store from "./storage";
import { PageCurl } from "./curl";
import { makeDemo } from "./demo";
import {
  canonicalPageText,
  findTextMatches,
  rangesForTextMatches,
} from "./text-search.js";
import { lookupWord } from "./dictionary.js";
import {
  DEFAULT_LIBRARY,
  EMPTY_LIBRARY,
  artworkFromCanvas,
  newArtwork,
  pickArtwork,
  readArtworkFile,
} from "./backgrounds.js";
import { builtinFor } from "./artwork-library.js";
import {
  mergeRects,
  relativeRects,
  selectionText,
  wordBounds,
} from "./text-selection.js";
const supportedBookExtensions = new Set([
  "pdf",
  "epub",
  "mobi",
  "azw",
  "azw3",
  "cbz",
  "cbr",
  "djvu",
  "djv",
  "txt",
  "html",
  "htm",
]);
const supportsBook = (name) =>
  supportedBookExtensions.has(name.split(".").pop()?.toLowerCase());
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const pdfOptions = {
  standardFontDataUrl: import.meta.env.BASE_URL + "standard_fonts/",
  cMapUrl: import.meta.env.BASE_URL + "cmaps/",
  cMapPacked: true,
};

/* ── timeouts ──────────────────────────────────────────────────────────────
 * A PDF.js worker can be suspended or killed by Android while the app sits in
 * the background. Every call that crosses into it therefore gets a deadline: a
 * worker that never answers must cost the reader a retry, never a tap that
 * hangs forever. */
const OPEN_TIMEOUT = 12_000; // parsing a fresh document
const PAGE_TIMEOUT = 4_000; // one page's object
const RENDER_TIMEOUT = 8_000; // one page's raster
const DESTROY_TIMEOUT = 700; // a wedged worker must not delay the next book
const PROBE_TIMEOUT = 1_800; // "is this worker still alive?"
const RESUME_PROBE_AFTER = 20_000; // backgrounded longer than this, check first

/** A PDF.js call that did not come back. Distinct from a missing file. */
class PdfStalled extends Error {
  constructor(what) {
    super(`The page engine stopped answering (${what}).`);
    this.name = "PdfStalled";
  }
}

// One worker for the reader, created on demand so it can be terminated and
// replaced without reloading the app. A terminated worker never blocks: its
// destroy() does not wait for a reply that will not come.
/**
 * A worker belongs to a document, not to the app.
 *
 * There used to be one shared worker. Opening a book therefore posted its
 * `getDocument` to a worker that might still be chewing on the previous book
 * (or suspended with it), and — worse — the *previous* book's destroy timeout
 * called `killWorker()`, which terminated the worker the *new* book was already
 * reading through. Each open now gets its own worker, and a teardown can only
 * ever terminate its own.
 */
let pdfWorker = null;
function readerWorker() {
  try {
    return new pdfjs.PDFWorker({ name: "flipvault-reader" }) || undefined;
  } catch {
    return undefined;
  }
}
/** Terminate a worker that nothing is reading through any more. */
function retireWorker(worker) {
  if (!worker) return;
  try {
    worker.destroy();
  } catch {
    /* already gone */
  }
  if (pdfWorker === worker) pdfWorker = null;
}
/** Terminate the live document's worker. Terminating never waits for a reply. */
function killWorker() {
  retireWorker(pdfWorker);
  pdfWorker = null;
}

/** Hand a canvas's backing store back now instead of at the next GC. */
function releaseCanvas(canvas) {
  if (!canvas) return;
  try {
    // 1×1 rather than 0×0: both free the backing store, but a stray drawImage
    // of a released canvas silently draws nothing instead of throwing.
    canvas.width = 1;
    canvas.height = 1;
  } catch {
    /* a canvas already detached is fine */
  }
}
/** A page bitmap and the decoded image data PDF.js keeps behind it. */
function releaseEntry(entry) {
  releaseCanvas(entry?.canvas);
  try {
    entry?.pdfPage?.cleanup?.();
  } catch {
    /* page already released */
  }
}
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const icon = (name, cls = "") => `<i data-lucide="${name}" class="${cls}"></i>`;
const btn = (id, name, label, cls = "") =>
  `<button id="${id}" class="icon-btn ${cls}" title="${label}" aria-label="${label}">${icon(name)}</button>`;
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let nativeVaultEnabled = false;
// The document's open and teardown bookkeeping. `pdfTask` is the loading task
// (destroying it is what frees the worker), `pdfTransport` a range transport
// for a linked file, `pdfReader` its reader. `openToken` makes a tap on a
// second book cancel the first rather than race it.
let pdfStallSuspected = false;
// What the last open actually did: "range" (windows of the original file) or
// "bytes" (a copy handed to PDF.js). Read by the stability suite.
let lastOpenInfo = null;
let pdfTask = null,
  pdfTransport = null,
  pdfReader = null,
  openToken = 0,
  pendingDoc = null,
  healing = false,
  hiddenSince = 0;
let pdf,
  book,
  state,
  page = 1,
  theme = "original",
  background = "black",
  mode = "auto",
  rtl = false,
  zoom = 1,
  muted = false,
  filmstripCollapsed = false,
  trimMargins = false,
  edgeTapTurn = true,
  preserveImages = true,
  cropBoxes = new Map(),
  imageRects = new Map(),
  cache = new Map(),
  thumbs = new Map(),
  textCache = new Map(),
  vaultHandle,
  saveTimer,
  renderToken = 0,
  turning = false,
  searchToken = 0,
  searchHits = [],
  activeSearchHit = -1,
  searchQuery = "",
  selectionSnapshot = { text: "", page: 0, rect: null },
  selectionRange = null,
  selecting = false,
  highlightColor = "#FFE066",
  searchRects = new Map(),
  installEvent,
  fullscreen = false;
let artwork = { ...EMPTY_LIBRARY },
  artworkShown = { home: null, reader: null };
let clipColor = "#b9c6ce",
  sessionStart = Date.now(),
  baseSeconds = 0,
  focusEnd = 0,
  saveQueue = Promise.resolve(),
  ready = false,
  gesture = null,
  holdTimer,
  tocTree = [],
  tocLoading = 0,
  scrollObserver = null,
  scrollLive = new Set(),
  scrollSlots = new Map(),
  scrollSyncFrame = 0,
  referencePage = 1;
const app = $("#app");
app.innerHTML = `
<aside class="rail"><a class="brand" href="#" aria-label="FlipVault home">${icon("book-open")}</a><div class="rail-group">${btn("library", "library-big", "Your library")}${btn("reader", "book-open-text", "Reading room", "active")}${btn("clips", "paperclip", "Paperclips, notes & highlights")}${btn("search", "search", "Search this book")}</div><div class="rail-bottom">${btn("help", "circle-help", "Help & getting started")}<span class="avatar">Y</span></div></aside>
<div class="shell"><header class="topbar hud"><button id="scrollPageChip" class="scroll-page-chip" aria-label="Go to page" hidden><strong>1</strong><span>/12</span></button><div id="scrollRailRule" class="scroll-rail-rule" hidden></div><button id="homeBrand" class="wordmark" aria-label="Go to my library">FlipVault <span>PRO</span></button>${btn("tocBtn", "list", "Table of contents", "icon-btn top-icon toc-btn")}<div class="breadcrumb"><button id="crumbHome" class="crumb-home">My library</button>${icon("chevron-right")}<strong id="bookTitle">Welcome</strong></div><div class="top-actions">${btn("focusSearch", "search", "Find in this book", "icon-btn top-icon")}${btn("clipsTop", "paperclip", "Paperclips, notes & highlights", "icon-btn top-icon")}${btn("scrollThumbsBtn", "gallery-horizontal-end", "Page thumbnails", "icon-btn top-icon scroll-only-btn")}${btn("focusTools", "sliders-horizontal", "Reader tools", "icon-btn top-icon")}${btn("scrollZoomReset", "scan", "Zoom out to fit width", "icon-btn top-icon scroll-only-btn")}${btn("exitFocus", "minimize", "Exit focus mode", "icon-btn top-icon")}${btn("scrollHomeBtn", "library-big", "My library", "icon-btn top-icon scroll-only-btn")}<button id="vault" class="vault-pill">${icon("shield-check")}<span>Saved on device</span><b></b></button>${btn("import", "plus", "Import a book", "import-btn")}</div></header>
<main><section id="home" class="home" aria-label="Your library"><div class="home-hero"><div><div class="eyebrow">YOUR READING ROOM</div><h1>A little less noise. A little more book.</h1><p class="home-sub">Everything you read and mark stays on this device.</p></div><div class="home-hero-actions"><button id="homeImport" class="primary home-import">${icon("plus")}<span>Add a book</span></button><button id="homeBackup" class="secondary home-backup">${icon("shield-check")}<span>Back up reading data</span></button></div></div><div id="homeContinue" class="home-continue" hidden></div><div class="home-head-row"><h2 class="home-title">Your books</h2><span id="homeCount" class="home-count"></span></div><div id="homeGrid" class="home-grid"></div></section>
<div class="workspace-header hud"><div><div class="eyebrow">YOUR READING ROOM</div><h1>A little less noise. A little more book.</h1></div><button id="focus" class="subtle">${icon("maximize")}<span>Focus mode</span></button></div>
<div class="reader-toolbar hud"><div class="toolbar-group"><button id="layout" class="text-btn">${icon("panels-top-left")}<span>Auto spread</span>${icon("chevron-down")}</button><span class="divider"></span><button id="theme" class="text-btn">${icon("sun")}<span>Original paper</span>${icon("chevron-down")}</button></div><div class="toolbar-group"><span class="tool-label">TOOLS</span>${btn("addClip", "paperclip", "Attach a paperclip")}</div></div>
<section id="stage" class="stage" aria-label="Interactive book reader"><div class="stage-ambient"></div><div id="bookViewport" class="book-viewport"><div id="bookSurface" class="book-surface"><div id="leftPage" class="page left-page"><canvas id="leftPdf"></canvas><canvas id="leftPreserve" class="image-preserve-layer" aria-hidden="true"></canvas><div id="leftHighlightLayer" class="text-highlight-layer" aria-hidden="true"></div><div id="leftSearchLayer" class="search-layer" aria-hidden="true"></div><div id="leftTextLayer" class="text-layer" aria-label="Selectable page text"></div><div id="leftSelectionLayer" class="selection-layer" aria-hidden="true"></div><div id="leftUI" class="page-ui"></div></div><div id="rightPage" class="page right-page"><canvas id="pdfCanvas"></canvas><canvas id="pdfPreserve" class="image-preserve-layer" aria-hidden="true"></canvas><div id="highlightLayer" class="text-highlight-layer"></div><div id="searchLayer" class="search-layer" aria-hidden="true"></div><div id="textLayer" class="text-layer" aria-label="Selectable page text"></div><div id="selectionLayer" class="selection-layer" aria-hidden="true"></div><div id="uiLayer" class="page-ui"></div></div><div id="edgeTabs" class="edge-tabs"></div><canvas id="curlCanvas"></canvas></div><div id="scrollStack" class="scroll-stack" hidden aria-label="Continuous pages"></div></div><div class="stage-caption hud"><span>${icon("move-horizontal")} Swipe to turn the page · press and hold a word to select it</span><span id="readingTime">A little time, well spent.</span></div></section>
<footer class="bottom-panel hud"><button id="filmShutter" class="film-shutter" aria-label="Hide page thumbnails" aria-expanded="true"><span class="film-shutter-grip"></span><span class="film-shutter-down">${icon("chevron-down")}</span><span class="film-shutter-up">${icon("chevron-up")}</span><span class="film-shutter-label"></span></button><div class="page-controls"><div class="progress-copy"><span id="progressLabel">YOUR PROGRESS</span><strong id="progressPercent">0%</strong></div><div class="pagination"><label class="page-input"><input id="pageInput" type="number" min="1" value="1" aria-label="Go to page"><span id="pageTotal">/ 12</span></label></div><div class="footer-actions">${btn("sound", "volume-2", "Toggle page sound")}${btn("filmToggle", "gallery-horizontal-end", "Toggle page thumbnails", "active")}${btn("export", "download", "Export & study summary")}</div></div><div id="filmstrip" class="filmstrip" aria-label="Page thumbnails"></div><div class="footer-note"><span>${icon("lock-keyhole")} Your books. Your notes. Only on your device.</span><span id="sessionLabel">MADE FOR SLOW READING</span></div></footer>
</main></div><div id="loading" class="loading" hidden><span class="spinner"></span><span>Preparing your pages…</span></div><div id="drawerBackdrop" class="drawer-backdrop" hidden></div><aside id="drawer" class="drawer" hidden></aside><aside id="tocDrawer" class="toc-drawer" aria-label="Table of contents" hidden></aside><div id="popover" class="popover" hidden></div><section id="focusPanel" class="focus-tools-panel" aria-label="Reader tools" hidden></section><button id="resumeDialog" class="resume-popup" hidden>${icon("message-square")}<span>Resume dialog</span></button><button id="resumeDrawer" class="resume-popup resume-drawer" hidden>${icon("panel-right-open")}<span>Resume panel</span></button><button id="resumePopover" class="resume-popup resume-menu" hidden>${icon("menu")}<span>Resume menu</span></button><button id="resumeReference" class="resume-popup resume-reference" hidden>${icon("panels-left-bottom")}<span>Resume reference</span></button><div id="toast" class="toast" role="status" hidden></div><section id="readerSearch" class="reader-search" role="search" aria-label="Search this book" hidden><button id="closeSearch" class="search-close" aria-label="Close search">${icon("x")}</button><input id="searchInput" type="search" enterkeyhint="search" placeholder="Find in this document" aria-label="Find in this document" autocomplete="off"><span id="searchStatus" class="search-status" aria-live="polite">0 of 0</span><button id="previousSearchHit" aria-label="Previous match">${icon("chevron-left")}</button><button id="nextSearchHit" aria-label="Next match">${icon("chevron-right")}</button><button id="selectSearchHit" aria-label="Actions for current match" title="Select this match for copy, highlight or meaning" disabled>⋯</button></section><div id="selectionActions" class="selection-actions" role="toolbar" aria-label="Selected text actions" hidden><span id="selectionCount">Selected text</span><button id="copySelection">Copy</button><button id="highlightSelection">Highlight</button><button id="meaningSelection">Meaning</button><button id="translateSelection">Translate</button><button id="commentSelection">Comment</button><button id="moreSelection" aria-expanded="false">More</button><button id="clearSelection" aria-label="Dismiss selection actions">×</button></div><div id="selectionMenu" class="selection-menu" hidden><button id="selectAllSelection">Select all on page</button><button id="shareSelection">Share selection</button><div class="highlight-colors" role="group" aria-label="Highlight colour"></div></div><input id="pdfFile" type="file" accept=".pdf,.epub,.mobi,.azw,.azw3,.cbz,.cbr,.djvu,.djv,.txt,.html,.htm,application/pdf,application/epub+zip,text/plain,text/html" multiple hidden><input id="vaultFile" type="file" accept=".json,.flipvault,application/json" hidden><input id="artworkFile" type="file" accept="image/jpeg,image/png,image/webp" hidden><input id="artworkPdf" type="file" accept=".pdf,application/pdf" hidden><dialog id="dialog"></dialog><div id="reference" class="reference" hidden></div>`;
function refreshIcons() {
  createIcons({ icons, attrs: { "stroke-width": 1.65 } });
}
refreshIcons();
// No book, no map: the Contents button is out of the way until one has an
// outline of its own.
updateTocButton();
const curl = new PageCurl($("#curlCanvas"));
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("#toast").hidden = true), 4000);
}
function fail(error) {
  console.error(error);
  // A call that ran out of time is not the same as a bad file: ask the worker
  // whether it is still there, and rebuild the reader around it if it is not.
  if (error instanceof PdfStalled) {
    pdfStallSuspected = true;
    hideVeil();
    run(healStalledWorker)();
    return;
  }
  toast(error.message || "Something went wrong. Please try again.");
  hideVeil();
}
// The veil is a shared element, so its label belongs to whoever raised it. It
// is only ever raised for an import or for opening a book — never for a page
// turn — and the text is always rewritten when it is raised, so a reader can
// never see the previous import's sentence while a page is rasterising.
let veilText = "Preparing your pages…";
function showVeil(text = veilText) {
  veilText = text;
  const label = $("#loading span:last-child");
  if (label) label.textContent = veilText;
  $("#loading").hidden = false;
}
function hideVeil() {
  $("#loading").hidden = true;
}
const run =
  (fn) =>
  (...a) =>
    Promise.resolve()
      .then(() => fn(...a))
      .catch(fail);
function on(id, fn) {
  $("#" + id).addEventListener("click", run(fn));
}
function getState(hash) {
  return {
    pdfHash: hash,
    lastPage: 1,
    zoomLevel: 1,
    readingMode: "auto",
    theme: "original",
    rtl: false,
    totalReadingTimeSeconds: 0,
    lastOpenedTimestamp: Date.now(),
    paperclips: [],
    textHighlights: {},
    readingGoal: 20,
  };
}
let vaultSyncQueue = Promise.resolve();
/**
 * Write the backup copy of the reading data (Android Documents, or a linked
 * vault file) off to one side.
 *
 * This is a file system write to somewhere the app does not control; a slow or
 * unreachable provider used to be awaited inside `save()`, which meant it could
 * stall `openBook()` and `showHome()` behind a Documents provider that had gone
 * to sleep. The IndexedDB write is what the reader depends on, and that has
 * already happened by the time this runs.
 */
function syncVaultCopy() {
  vaultSyncQueue = vaultSyncQueue
    .catch(() => {})
    .then(async () => {
      let data;
      try {
        data = await store.vaultData();
      } catch {
        return;
      }
      if (nativeVaultEnabled) {
        const written = await withTimeout(store.syncNativeVault(data), 8000);
        if (!written.ok) {
          nativeVaultEnabled = false;
          toast("Auto-backup needs attention. Open Vault to enable it again.");
        }
      }
      if (vaultHandle) {
        try {
          const writable = await vaultHandle.createWritable();
          await writable.write(JSON.stringify(data));
          await writable.close();
        } catch {
          $("#vault span").textContent = "Backup needs attention";
          toast("Local backup failed. Relink your vault file.");
          vaultHandle = null;
        }
      }
    });
  return vaultSyncQueue;
}
async function save() {
  if (!state) return;
  state.lastPage = page;
  state.zoomLevel = zoom;
  state.readingMode = mode;
  state.theme = theme;
  state.rtl = rtl;
  state.totalReadingTimeSeconds =
    baseSeconds + Math.floor((Date.now() - sessionStart) / 1000);
  state.lastOpenedTimestamp = Date.now();
  const snapshot = structuredClone(state);
  saveQueue = saveQueue
    .catch(() => {})
    .then(async () => {
      await store.put("readingState", snapshot);
      await store.put("settings", snapshot.pdfHash, "activePdfHash");
      $("#vault span").textContent =
        vaultHandle || nativeVaultEnabled ? "Vault synced" : "Saved on device";
    });
  // Deliberately not awaited: the reading state is durable already.
  if (nativeVaultEnabled || vaultHandle) saveQueue.then(syncVaultCopy);
  return saveQueue;
}
let lastScheduledPage = 0;
function scheduleSave(delay = null) {
  clearTimeout(saveTimer);
  $("#vault span").textContent = "Saving…";
  // A page turn is the one thing a reader expects to survive an immediate
  // reload, so persist it almost at once; everything else can wait.
  if (delay == null) delay = page === lastScheduledPage ? 350 : 60;
  lastScheduledPage = page;
  saveTimer = setTimeout(() => save().catch(fail), Math.max(0, delay));
}
async function importPDF(
  file,
  { open = true, picked = null, stay = false } = {},
) {
  showVeil(`Reading ${file.name} on this device…`);
  try {
    const sourceData = await file.arrayBuffer();
    const hash = await store.fingerprint(sourceData);
    const format = file.name.split(".").pop()?.toLowerCase();
    const imported =
      format === "pdf"
        ? { data: sourceData, title: file.name.replace(/\.pdf$/i, ""), format }
        : await import("./importers").then(({ importBook }) =>
            importBook(file, sourceData),
          );
    const buffer =
      imported.data instanceof ArrayBuffer
        ? imported.data
        : imported.data.buffer.slice(
            imported.data.byteOffset,
            imported.data.byteOffset + imported.data.byteLength,
          );
    // A PDF we can reach again on this device never needs a second copy: the
    // catalog keeps a reference, a cover and the reader's own notes. Formats we
    // convert (EPUB, CBZ, MOBI…) still need their generated pages stored.
    const reference =
      format === "pdf" ? sources.referenceFrom(picked) : { kind: "stored" };
    const copyStored = sources.keepsCopy(reference);
    let existing = await store.get("pdfFiles", hash);
    if (!existing) {
      // A cover is a nice-to-have: it gets the same deadline as an open, and
      // the document and the canvas are released on every path out of here.
      const worker = readerWorker();
      let doc = null,
        cover = null,
        pageCount = 0,
        c = null,
        /** Kept so a document that never finishes opening can be thrown away:
         *  the load task owns the worker's document, not just the promise. */
        task = null;
      try {
        task = pdfjs.getDocument({
          ...pdfOptions,
          data: buffer.slice(0),
          worker,
        });
        const opened = await withTimeout(task.promise, OPEN_TIMEOUT);
        if (!opened.ok) {
          // A load that timed out is still holding the file open in the worker.
          try {
            task.destroy?.().catch?.(() => {});
          } catch {
            /* already gone */
          }
          throw opened.error || new PdfStalled("reading a cover");
        }
        doc = opened.value;
        const pageResult = await withTimeout(doc.getPage(1), PAGE_TIMEOUT);
        if (!pageResult.ok)
          throw pageResult.error || new PdfStalled("reading a cover");
        // Read the count while the document is alive: the old code asked for
        // it after the finally had already destroyed the document, so every
        // imported book was recorded as 0 pages.
        pageCount = doc.numPages || 0;
        const p = pageResult.value,
          vp = p.getViewport({ scale: 0.35 });
        c = document.createElement("canvas");
        c.width = vp.width;
        c.height = vp.height;
        const painted = await withTimeout(
          p.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise,
          RENDER_TIMEOUT,
        );
        if (!painted.ok)
          throw painted.error || new PdfStalled("painting a cover");
        cover = c.toDataURL("image/webp", 0.7);
        try {
          p.cleanup?.();
        } catch {
          /* already released */
        }
      } finally {
        releaseCanvas(c);
        // A destroyed document can wait forever on a worker that has already
        // stopped answering; the worker is retired below either way.
        await withTimeout(doc?.destroy?.(), DESTROY_TIMEOUT).catch(() => {});
        doc = null;
        retireWorker(worker);
      }
      existing = {
        pdfHash: hash,
        title: imported.title || file.name.replace(/\.[^.]+$/, ""),
        sourceName: file.name,
        sourceFormat: imported.format || "pdf",
        pageCount,
        fileSize: file.size,
        cover,
        importedAt: Date.now(),
        source: reference,
      };
      // A converted book carries its headings as a table of contents; the
      // reader falls back to it when the generated PDF has no outline.
      if (Array.isArray(imported.toc) && imported.toc.length)
        existing.toc = imported.toc;
      if (copyStored) existing.data = buffer;
      await sources.rememberSource(hash, reference, picked);
      await store.put("pdfFiles", existing);
    } else if (!copyStored && sources.keepsCopy(existing.source)) {
      // Re-adding a book we already hold is the moment to stop duplicating it.
      existing.source = reference;
      delete existing.data;
      await sources.rememberSource(hash, reference, picked);
      await store.put("pdfFiles", existing);
    }
    if (open) await openBook(existing);
    // A second book in the same selection must not yank the reader back to the
    // shelf out from under the book the first one just opened.
    else if (!stay) await renderHome();
    toast(
      imported.format === "pdf"
        ? "Your book is ready. Make yourself at home."
        : `${file.name} is ready for offline reading.`,
    );
  } finally {
    hideVeil();
  }
}
/**
 * A linked book whose file has moved, been deleted or lost its permission.
 * Nothing is lost on our side — the notes, cover and position are all still
 * here — so the reader is offered the file back rather than an error.
 */
async function offerRelink(b, error) {
  const permission = error?.reason === "permission";
  const d = dialog(
    permission ? "FlipVault needs the file again" : "That file has moved",
    `<p>FlipVault keeps your books where you saved them, so a 40&nbsp;MB PDF costs nothing on top. <strong>${esc(b.title)}</strong> ${
      permission
        ? "is still on this device, but the app no longer has permission to read it."
        : "has been moved, renamed or deleted since you added it."
    } Point FlipVault at it again and everything — notes, highlights, your page — is exactly where you left it.</p>`,
    `<button id="relinkFind" class="primary">Find the file</button><button id="relinkRemove" class="secondary">Remove from library</button>`,
  );
  $("#relinkFind").onclick = run(async () => {
    d.close();
    let picks = [];
    try {
      picks = await sources.pickBookFiles();
    } catch {
      toast("No file picker answered. Try again from My library.");
      return;
    }
    if (!picks.length) return;
    const hash = await fingerprintPick(picks[0]).catch(() => null);
    if (hash !== b.pdfHash) {
      toast("That is a different book. Import it separately to keep both.");
      return;
    }
    const reference = sources.referenceFrom(picks[0]);
    const updated = { ...b, source: reference };
    // Only a reference that could not be made durable needs a second copy in
    // the vault; a linked file is read from where it already is.
    if (sources.keepsCopy(reference)) {
      const file = await sources.fileFor(picks[0]);
      updated.data = await file.arrayBuffer();
    } else delete updated.data;
    await sources.rememberSource(b.pdfHash, reference, picks[0]);
    await store.put("pdfFiles", updated);
    await openBook(updated);
    toast("Found it. Right where you left it.");
  });
  $("#relinkRemove").onclick = run(async () => {
    d.close();
    if (book?.pdfHash === b.pdfHash) book = null;
    await sources.forgetSource(b.pdfHash);
    await store.remove("pdfFiles", b.pdfHash);
    await renderHome();
  });
}
/**
 * Replace a legacy inside-the-vault copy with a link to the original file. The
 * copy is only dropped after the picked file hashes to the same document, and
 * notes, highlights, bookmarks and the reading position live in `readingState`
 * keyed by that hash, so nothing the reader made is touched. Cancelling, or
 * picking the wrong file, changes nothing at all.
 */
async function linkStoredBook(record) {
  if (!sources.canReference()) {
    toast("This device has no file linking. Your books stay in the vault.");
    return false;
  }
  if (record.sourceFormat !== "pdf") {
    toast("Converted books keep their pages inside FlipVault.");
    return false;
  }
  let picks;
  try {
    picks = await sources.pickBookFiles();
  } catch {
    toast("No file picker answered. Try again in a moment.");
    return false;
  }
  if (!picks.length) return false;
  const pick = picks[0];
  if ((await fingerprintPick(pick).catch(() => null)) !== record.pdfHash) {
    toast("That is a different file. Nothing was changed.");
    return false;
  }
  const reference = sources.referenceFrom(
    pick.persisted === false ? null : pick,
  );
  if (sources.keepsCopy(reference)) {
    toast("That file cannot be linked, so the vault copy stays.");
    return false;
  }
  const updated = { ...record, source: reference };
  delete updated.data;
  await sources.rememberSource(record.pdfHash, reference, pick);
  await store.put("pdfFiles", updated);
  if (book?.pdfHash === record.pdfHash) book = updated;
  return true;
}

/**
 * Is the page engine still answering?
 *
 * Android can suspend or kill the PDF.js worker while an app is backgrounded.
 * The document object survives that with every pending promise still pending,
 * so nothing fails — everything just waits. This asks one page for its object
 * with a deadline, which is the cheapest question that distinguishes "slow"
 * from "gone".
 */
async function pdfAnswers(doc = pdf, n = page) {
  if (!doc) return true;
  const answer = await withTimeout(
    doc.getPage(Math.max(1, Math.min(doc.numPages || 1, n))),
    PROBE_TIMEOUT,
  );
  return answer.ok;
}

/**
 * Wake a wedged worker without losing the reader's place.
 *
 * The old document is thrown away (its worker is terminated, not asked to
 * close), every cached bitmap goes with it, and the book is reopened on the
 * page the reader was on. If the file itself has gone, the open path offers the
 * relink dialog instead of pretending nothing happened.
 */
async function healStalledWorker() {
  if (healing || !book || !pdf) return false;
  healing = true;
  try {
    if (await pdfAnswers()) return false;
    const target = book,
      atPage = page;
    toast("Reconnecting to your book…");
    await retireDocument();
    killWorker();
    clearPageCache();
    dropComposites();
    thumbs.clear();
    textCache.clear();
    thumbQueue.length = 0;
    await openBook(target, { atPage, heal: true });
    return true;
  } finally {
    healing = false;
  }
}

/**
 * A range transport over a linked file: PDF.js asks for the window it needs and
 * the reader reads exactly that many bytes from the original.
 *
 * `disableAutoFetch`/`disableStream` are set by the caller, so a 524-page PDF is
 * never pulled into memory ahead of the page being read. A read that fails
 * aborts the transport rather than leaving PDF.js waiting for bytes that will
 * never arrive.
 */
function rangeTransportFor(reader) {
  const transport = new pdfjs.PDFDataRangeTransport(reader.size, null);
  let loadingTask = null;
  let failOpen = null;
  // A read that fails has to fail the open at once: PDF.js would otherwise ask
  // for the same window again and wait forever, which is indistinguishable
  // from a hung worker behind the veil.
  const failed = new Promise((_, reject) => {
    failOpen = reject;
  });
  failed.catch(() => {});
  transport.requestDataRange = (begin, end) => {
    if (reader.aborted) return;
    reader.read(begin, end - begin).then(
      (chunk) => {
        if (reader.aborted) return;
        transport.onDataRange(begin, chunk);
      },
      (error) => {
        reader.abort();
        try {
          loadingTask?.destroy?.();
        } catch {
          /* already gone */
        }
        // A missing file or a revoked grant travels as itself: offerRelink()
        // tells the two apart, and "read-failed" would erase that.
        failOpen(
          error instanceof RangeUnavailable ||
            error instanceof sources.SourceUnavailable
            ? error
            : new RangeUnavailable("read-failed"),
        );
      },
    );
  };
  return {
    transport,
    failed,
    bind(task) {
      loadingTask = task;
    },
  };
}
/**
 * Get a document for a book, reading as little of it as possible.
 *
 * A linked file is opened through a range transport, so only the bytes the
 * visible page needs are read; a stored or browser file is handed over as
 * bytes, which is the only way pdf.js can parse it. Either way the call has a
 * deadline: `getDocument` on a dead worker must not hang the tap.
 */
async function loadBookDocument(b) {
  let info = null;
  try {
    info = await sources.rangeInfo(b);
  } catch (error) {
    // "the file is gone" and "we lost permission" are answers, not failures to
    // read: falling back to a whole-file read here turned a missing book into a
    // slow, confusing fetch and lost the reason offerRelink() needs.
    if (error instanceof sources.SourceUnavailable) throw error;
  }
  if (info) {
    let reader = null;
    try {
      reader = await sources.rangeReader(b);
      if (reader) {
        const { transport, failed, bind } = rangeTransportFor(reader);
        const worker = readerWorker();
        const task = pdfjs.getDocument({
          ...pdfOptions,
          range: transport,
          length: info.size,
          disableAutoFetch: true,
          disableStream: true,
          worker,
        });
        bind(task);
        const opened = await withTimeout(
          Promise.race([task.promise, failed]),
          OPEN_TIMEOUT,
        );
        if (!opened.ok) {
          reader.abort();
          task.destroy().catch(() => {});
          retireWorker(worker);
          if (opened.error instanceof Error) throw opened.error;
          throw new PdfStalled("opening the book");
        }
        lastOpenInfo = {
          mode: "range",
          disableAutoFetch: true,
          disableStream: true,
          size: info.size,
        };
        return {
          doc: opened.value,
          task,
          transport,
          reader,
          worker,
          mode: "range",
        };
      }
    } catch (error) {
      reader?.abort();
      // The file being gone (or its permission revoked) is not "this provider
      // cannot seek": re-reading it whole cannot work either, and the reader
      // needs the real reason so it can offer to relink.
      if (error instanceof sources.SourceUnavailable) throw error;
      // A provider that cannot seek, or a bridge that cannot answer, is not a
      // broken book: read it in one piece instead. This is the path a phone
      // with an older plugin build takes.
      console.warn("Range open unavailable, reading the whole file", error);
    }
  }
  const bytes = await sources.readBookBytes(b);
  const worker = readerWorker();
  const task = pdfjs.getDocument({
    ...pdfOptions,
    data: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    worker,
  });
  const opened = await withTimeout(task.promise, OPEN_TIMEOUT);
  if (!opened.ok) {
    task.destroy().catch(() => {});
    retireWorker(worker);
    if (opened.error instanceof Error) throw opened.error;
    throw new PdfStalled("opening the book");
  }
  lastOpenInfo = {
    mode: "bytes",
    disableAutoFetch: false,
    disableStream: false,
  };
  return {
    doc: opened.value,
    task,
    transport: null,
    reader: null,
    worker,
    mode: "bytes",
  };
}

/** Drop everything that was true of the book that is leaving the stage. */
function resetReaderRuntime() {
  ready = false;
  thumbRetries.clear();
  turning = false;
  pendingNav = null;
  gesture = null;
  pointers.clear();
  clearTimeout(prefetchTimer);
  clearTimeout(holdTimer);
  thumbQueue.length = 0;
  pageRenders.clear();
  textCache.clear();
  thumbs.clear();
  clearPageCache();
  dropComposites();
  curl.cancel();
  textJobs = 0;
  renderToken += 1;
  searchToken += 1;
  // A new book has a new map, and no stack from the previous one survives it.
  tocTree = [];
  tocExpanded = new Set();
  tocLoading += 1;
  updateTocButton();
  destroyScrollStack();
  // The strip's rail, its open sheets and its seam class belong to the book
  // that is being closed.
  clearTimeout(scrollHudTimer);
  scrollHudTimer = 0;
  scrollTapLast = null;
  scrollPinch = null;
  scrollPointers.clear();
  document.body.classList.remove(
    "scroll-layout",
    "scroll-hud-open",
    "scroll-thumbs-open",
  );
  delete document.body.dataset.strip;
  $("#bookViewport").style.setProperty("--scroll-zoom", "1");
  $("#bookViewport").classList.remove("strip-zoomed");
  clearStageSurfaces();
}

/**
 * Blank the paper and everything painted on it.
 *
 * A canvas keeps its last pixels: closing a book and opening another one used
 * to show the old page — and the old page's preserved pictures — until the new
 * raster landed, and the page under the veil showed the previous book.
 */
function clearStageSurfaces() {
  for (const id of ["#pdfCanvas", "#leftPdf"]) {
    const canvas = $(id);
    if (canvas) releaseCanvas(canvas);
  }
  for (const id of ["#pdfPreserve", "#leftPreserve"]) {
    resetPreserveLayer($(id));
  }
  preserveQueue.clear();
  preserveTargets.clear();
  preservePainted.clear();
  clearTimeout(preserveTimer);
  preserveTimer = 0;
  for (const id of [
    "#textLayer",
    "#leftTextLayer",
    "#highlightLayer",
    "#leftHighlightLayer",
    "#searchLayer",
    "#leftSearchLayer",
    "#uiLayer",
    "#leftUI",
    "#edgeTabs",
    "#filmstrip",
  ]) {
    const el = $(id);
    if (el) el.replaceChildren();
  }
  const right = $("#rightPage");
  if (right) delete right.dataset.page;
  const left = $("#leftPage");
  if (left) delete left.dataset.page;
}

/** Free every page bitmap, and the decoded page data behind it. */
function clearPageCache() {
  for (const entry of cache.values()) releaseEntry(entry);
  cache.clear();
  // A crop belongs to a raster and to the size it was measured at.
  cropBoxes.clear();
  // Detected picture rectangles are cached per page proxy for the same reason.
  imageRects.clear();
}

/**
 * Let go of the document that is being replaced.
 *
 * `PDFDocumentProxy.destroy()` posts a message to the worker and waits for an
 * answer. When Android has suspended that worker the answer never comes, and a
 * plain `await` here was the deadlock that left every tap on Home doing
 * nothing. The wait is therefore bounded, and a worker that misses its deadline
 * is terminated outright — which is instant, because terminating does not ask
 * the worker anything.
 */
async function retireDocument() {
  const dyingTask = pdfTask,
    dyingDoc = pdf,
    dyingReader = pdfReader,
    dyingWorker = pdfWorker;
  pdf = null;
  pdfTask = null;
  pdfTransport = null;
  pdfReader = null;
  if (pdfWorker === dyingWorker) pdfWorker = null;
  // A range reader that is still queued behind the transport must let go of
  // its chunk buffer and its file descriptor now, not when the GC notices.
  try {
    dyingReader?.abort?.();
  } catch {
    /* already closed */
  }
  if (!dyingDoc && !dyingTask) {
    retireWorker(dyingWorker);
    return true;
  }
  const teardown = (async () => {
    if (dyingTask?.destroy) await dyingTask.destroy();
    else if (dyingDoc?.destroy) await dyingDoc.destroy();
  })().catch(() => {});
  const settled = await withTimeout(teardown, DESTROY_TIMEOUT);
  // Only this document's worker: a timeout here used to terminate whichever
  // worker happened to be current, which was the new book's.
  retireWorker(dyingWorker);
  return settled.ok;
}

/** Rail and toolbar state: exactly one of library / reading room is active. */
function setRailActive(where) {
  const library = $("#library"),
    reader = $("#reader");
  library?.classList.toggle("active", where === "library");
  reader?.classList.toggle("active", where === "reader");
  if (library)
    library.setAttribute(
      "aria-current",
      where === "library" ? "page" : "false",
    );
  if (reader)
    reader.setAttribute("aria-current", where === "reader" ? "page" : "false");
}

async function openBook(b, { atPage = 0, heal = false } = {}) {
  if (!b) {
    await renderHome();
    return;
  }
  const token = ++openToken;
  const cameFromHome = document.body.classList.contains("at-home");
  // Opening a book is the one place a veil is legitimate: parsing a 40 MB file
  // really does take a moment. It is a fixed overlay now, so this is visible on
  // the shelf too — a tap that is working never looks like a tap that is not.
  showVeil("Preparing your pages…");
  let loaded = null;
  try {
    // A document an import already parsed is handed over rather than read a
    // second time: importing a linked 100 MB PDF used to read the whole file,
    // fingerprint it, then read it again to open it.
    if (pendingDoc && pendingDoc.pdfHash === b.pdfHash) {
      loaded = pendingDoc;
      pendingDoc = null;
    } else {
      loaded = await loadBookDocument(b);
    }
  } catch (error) {
    // A stale open owns no veil: the newer tap that superseded it does.
    if (token !== openToken) return;
    hideVeil();
    if (error instanceof sources.SourceUnavailable) {
      await offerRelink(b, error);
      if (cameFromHome) await renderHome();
      return;
    }
    console.error(error);
    toast(
      error instanceof PdfStalled
        ? "This book stalled. Try opening it again."
        : error?.message || "That book could not be opened.",
    );
    if (cameFromHome) await renderHome();
    return;
  }
  if (token !== openToken) {
    // A newer tap owns the stage now; this document is not wanted, and neither
    // is its worker. The veil belongs to that newer tap until it is done.
    try {
      loaded.task?.destroy?.();
    } catch {
      /* already gone */
    }
    retireWorker(loaded.worker);
    return;
  }
  // From here the open is committed. A failure inside it must still leave the
  // reader in a coherent state and take the veil down.
  try {
    if (state && book) await save().catch(() => {});
    resetReaderRuntime();
    await retireDocument();
    book = b;
    pdf = loaded.doc;
    pdfTask = loaded.task || null;
    pdfTransport = loaded.transport || null;
    pdfReader = loaded.reader || null;
    pdfWorker = loaded.worker || null;
    state = (await store.get("readingState", b.pdfHash)) || getState(b.pdfHash);
    state.textHighlights ??= {};
    page = atPage
      ? Math.max(1, Math.min(pdf.numPages, Math.round(atPage)))
      : Math.max(1, Math.min(pdf.numPages, state.lastPage));
    zoom = state.zoomLevel || 1;
    mode = state.readingMode || "auto";
    // A phone cannot show two pages, and a webtoon cannot be folded: on the
    // first open of a book whose pages are all taller than the screen, the
    // strip layout is chosen for the reader. A book they placed themselves is
    // never overruled (layoutChosen).
    await autoDetectStrip();
    theme = state.theme || "original";
    rtl = !!state.rtl;
    baseSeconds = state.totalReadingTimeSeconds || 0;
    sessionStart = Date.now();
    rememberReader(b.pdfHash);
    const mobileReader = matchMedia("(max-width: 700px)").matches;
    clearSelection();
    document.body.classList.remove("at-home");
    $("#bookTitle").textContent = b.title;
    if (mobileReader) {
      document.body.classList.add("focus-mode", "focus-filmstrip");
      fullscreen = true;
      autoFocus = true;
      $("#filmstrip").hidden = false;
    }
    $("#pageTotal").textContent = "/ " + pdf.numPages;
    $("#pageInput").max = pdf.numPages;
    setRailActive("reader");
    applyTheme();
    closeDrawer();
    // The shutter has to be in place before the first fit: a shut strip gives
    // the page 52 px more height, and measuring before it would open every book
    // one size too small.
    setFilmstripCollapsed(filmstripCollapsed, { persist: false });
    await render();
    buildFilm();
    // The contents panel is read from the file's own outline; it is not needed
    // to read the first page, so it must never hold the book up.
    loadOutline().catch(() => {});
    // The book is readable the moment its pages and thumbnails exist; the
    // state write that follows must not keep keyboard and touch input locked.
    ready = true;
    await save();
    if (heal) toast("Back where you were.");
  } catch (error) {
    console.error(error);
    // A half-open book is not a book: drop the document rather than leave the
    // reader pointing at something that cannot render.
    await retireDocument().catch(() => {});
    book = null;
    state = null;
    ready = false;
    await showHome().catch(() => {});
    toast(
      error instanceof PdfStalled
        ? "This book stalled. Try opening it again."
        : "That book could not be opened.",
    );
  } finally {
    if (token === openToken) hideVeil();
  }
}
function isSpread() {
  return (
    page > 1 &&
    (mode === "spread" ||
      (mode === "auto" && innerWidth > 1050 && innerHeight > 600))
  );
}
/**
 * Where the ink actually is on a page, as a fraction of the page.
 *
 * Scans are mostly margin: a 15 mm gutter on every edge costs a third of the
 * readable size on a phone. The box is found from row and column ink
 * *projections* rather than from the outermost dark pixel, because a scanned
 * page usually carries corner registration squares and a speckled border, and
 * taking the outermost dark pixel would keep every one of them in frame.
 *
 * Outliers are rejected by mass, not by position: the box has to swallow all but
 * 0.4 % of the page's ink, and a 3 %-square registration mark in a corner is far
 * less than that. Then 2 % of breathing room is added back on each side, and a
 * page that comes back suspiciously small (a blank page, a page whose only
 * "ink" is a stray mark) is left uncropped.
 */
function computeInkBox(canvas) {
  try {
    // 360 samples across the page: enough that a line of type is still dense
    // after the box filter (at 240 the thin strokes averaged away and only
    // solid blocks — registration squares — survived the threshold).
    const width = Math.min(360, canvas.width),
      height = Math.round((width * canvas.height) / Math.max(1, canvas.width));
    if (!(width >= 8 && height >= 8)) return null;
    const small = document.createElement("canvas");
    small.width = width;
    small.height = height;
    const ctx = small.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(canvas, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const rows = new Uint32Array(height),
      cols = new Uint32Array(width);
    let mass = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        // Ink is anything that is not paper. Paper is near-white on almost every
        // book a phone is asked to read; a cream stock still sits far above
        // this threshold, and a photograph's mid-tones count as ink, which only
        // ever makes the crop more generous. 200 rather than a deep 150 keeps
        // anti-aliased type (grey after downsampling) on the ink side.
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (lum < 200) {
          rows[y] += 1;
          cols[x] += 1;
          mass += 1;
        }
      }
    }
    small.width = 1;
    small.height = 1;
    if (mass < width * height * 0.0005) return null;
    // How much ink a row (or column) must carry before it counts as content.
    // The bar is a share of the *median* ink-bearing row, not of the densest one
    // and not of the total: a page has hundreds of rows of type and only a few
    // corner marks, so the median is the type. Four registration squares share
    // the same handful of rows, which makes them look like a fat line to any
    // peak- or mass-based bar.
    const median = (counts) => {
      const ink = [];
      for (const count of counts) if (count) ink.push(count);
      if (!ink.length) return 0;
      ink.sort((a, b) => a - b);
      return ink[Math.floor(ink.length / 2)];
    };
    const rowMed = median(rows),
      colMed = median(cols),
      rowBar = Math.max(2, rowMed * 0.5),
      colBar = Math.max(2, colMed * 0.5),
      // Content that is thinner than a full line — the last line of a
      // paragraph, a footnote — is recovered by growing back out from the core
      // box, but only across a gap of at most 2 % of the page: that is a line
      // break, not the empty margin between the text and a corner mark.
      rowLow = Math.max(1, rowMed * 0.2),
      colLow = Math.max(1, colMed * 0.2),
      rowGap = Math.max(2, Math.round(height * 0.02)),
      colGap = Math.max(2, Math.round(width * 0.02));
    let top = 0,
      bottom = height - 1,
      left = 0,
      right = width - 1;
    while (top < bottom && rows[top] < rowBar) top += 1;
    while (bottom > top && rows[bottom] < rowBar) bottom -= 1;
    while (left < right && cols[left] < colBar) left += 1;
    while (right > left && cols[right] < colBar) right -= 1;
    const grow = (counts, origin, start, limit, step, low, gapLimit) => {
      let at = start,
        gap = 0,
        found = origin;
      while (at >= 0 && at < limit && gap <= gapLimit) {
        if (counts[at] >= low) {
          found = at;
          gap = 0;
        } else gap += 1;
        at += step;
      }
      return found;
    };
    top = grow(rows, top, top - 1, -1, -1, rowLow, rowGap);
    bottom = grow(rows, bottom, bottom + 1, height, 1, rowLow, rowGap);
    left = grow(cols, left, left - 1, -1, -1, colLow, colGap);
    right = grow(cols, right, right + 1, width, 1, colLow, colGap);
    const pad = 0.02,
      box = {
        x: Math.max(0, left / width - pad),
        y: Math.max(0, top / height - pad),
        w: 0,
        h: 0,
      };
    box.w = Math.min(1 - box.x, (right + 1) / width + pad - box.x);
    box.h = Math.min(1 - box.y, (bottom + 1) / height + pad - box.y);
    // Nothing that carries real ink may be cropped away: a page whose box would
    // leave more than a tenth of its ink outside (a frame, a marginal note, a
    // running head) keeps its margins instead.
    let inside = 0;
    for (let y = top; y <= bottom; y++) inside += rows[y];
    if (inside < mass * 0.9) return null;
    // A page whose ink covers almost nothing is not a page with huge margins:
    // cropping it would show three letters blown up to the full stage.
    if (box.w < 0.06 || box.h < 0.06) return null;
    if (box.w >= 0.995 && box.h >= 0.995) return null;
    return box;
  } catch {
    return null;
  }
}
/** The crop in force for a page, or null when margins are kept. */
function cropFor(n) {
  return trimMargins ? cropBoxes.get(n) || null : null;
}
/** A trimmed page keeps its crop until the paper changes size. */
function rememberCrop(n, entry) {
  if (!trimMargins || !entry?.canvas) return null;
  if (!cropBoxes.has(n)) cropBoxes.set(n, computeInkBox(entry.canvas));
  return cropBoxes.get(n);
}
/** Page-normalised highlight coordinates are stored untrimmed, always. */
function uncropRect(rect, crop) {
  if (!crop) return rect;
  return {
    x: crop.x + rect.x * crop.w,
    y: crop.y + rect.y * crop.h,
    w: rect.w * crop.w,
    h: rect.h * crop.h,
  };
}
function cropRect(rect, crop) {
  if (!crop) return rect;
  const x = (rect.x - crop.x) / crop.w,
    y = (rect.y - crop.y) / crop.h;
  return {
    x,
    y,
    w: rect.w / crop.w,
    h: rect.h / crop.h,
  };
}
/** One page raster onto the reader's canvas, cropped if the margins are gone. */
function paintEntry(canvas, entry, crop) {
  if (!entry?.canvas) return;
  const full = entry.canvas;
  if (!crop) {
    canvas.width = full.width;
    canvas.height = full.height;
    canvas.getContext("2d").drawImage(full, 0, 0);
    return;
  }
  const sx = Math.round(crop.x * full.width),
    sy = Math.round(crop.y * full.height),
    sw = Math.max(1, Math.round(crop.w * full.width)),
    sh = Math.max(1, Math.round(crop.h * full.height));
  canvas.width = sw;
  canvas.height = sh;
  canvas.getContext("2d").drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
}
function fitSize(n = page, aspectOverride = 0) {
  const stage = $("#stage"),
    spread = isSpread(),
    // Always measure a page from its own aspect ratio. Sizing every page from
    // the one that happened to be open meant a prefetched neighbour was
    // rasterised at the wrong height as soon as two pages differed by a
    // fraction of a millimetre — and that bitmap was then thrown away the
    // moment it landed, which is what flashed the loading veil mid-turn.
    aspect =
      aspectOverride ||
      cache.get(n)?.aspect ||
      cache.get(page)?.aspect ||
      0.737,
    focused = document.body.classList.contains("focus-mode"),
    compact = innerWidth < 700;
  // In focus mode the toolbar and the thumbnail rail float above the page, so
  // the paper may use the whole stage. Only the glass margins (and, on wide
  // screens, the side rail) still take room away from the text column.
  // A shut shutter leaves only its handle and the page controls along the
  // bottom edge, so the paper may run almost to the foot of the screen; an open
  // dock is ~84 px tall and the page must not disappear underneath it.
  const reserveY =
    focused && compact
      ? filmstripCollapsed
        ? 30
        : 84
      : filmstripCollapsed
        ? 26
        : 78;
  // Edge to edge in focus mode: no rail, no toolbar gutter, nothing to reserve.
  const reserveX = focused ? 0 : compact ? 38 : 170;
  const trim = cropFor(n);
  // Only the ink is on screen, so the page's shape is the ink's shape: the same
  // stage then shows the text considerably larger.
  const shape = trim ? aspect * (trim.w / trim.h) : aspect;
  const h = Math.min(
    stage.clientHeight - reserveY,
    (stage.clientWidth - reserveX) / (shape * (spread ? 2 : 1)),
  );
  return { h: Math.max(140, h), w: Math.max(140, h) * shape };
}
const pageRenders = new Map();
// How many page bitmaps we keep around. Each one is a full-resolution canvas,
// so the window is deliberately narrow: the visible page, its two neighbours
// (prefetched so a turn never waits on a raster) and nothing else.
const PAGE_CACHE_WINDOW = 1;
function renderTarget(scaleBoost = zoom) {
  // Rasterise at the screen's own pixel density. Capping below devicePixelRatio
  // (the old 2.35 floor) left the compositor upscaling every page, which is
  // exactly why text looked softer than a native reader on the same PDF.
  const memory = navigator.deviceMemory || 4;
  const dprCap = memory <= 2 ? 2.5 : 3.25;
  return Math.min(dprCap, devicePixelRatio || 1) * Math.min(scaleBoost, 3);
}
function cached(n, scaleBoost = zoom) {
  const entry = cache.get(n);
  if (!entry) return false;
  // `res` alone is not enough: a bitmap rastered for a short stage keeps its
  // scale ratio but has too few pixels once the stage grows. Reuse it only
  // when it was rendered for (at least) the height this page will get, judged
  // with the same one-pixel tolerance the rasteriser uses.
  return (
    entry.res >= renderTarget(scaleBoost) && entry.cssH >= fitSize(n).h - 1
  );
}
async function getPageCanvas(n, scaleBoost = zoom) {
  if (!pdf || n < 1 || n > pdf.numPages) return null;
  const target = renderTarget(scaleBoost),
    key = n;
  const old = cache.get(key);
  if (old && old.res >= target && old.cssH >= fitSize(n).h - 1) return old;
  const pending = pageRenders.get(key);
  if (pending && pending.target >= target) return pending.promise;
  // A newer, sharper request for the same page supersedes the one in flight:
  // both would raster the same page, and the older one's pixels are thrown away
  // the moment it lands.
  if (pending && pending.target < target) pending.cancel?.();
  // Remember which document this request belongs to. A render that finishes
  // after the reader has moved to another book must not touch this book's
  // caches, and must never be resurrected by a caller that moved on.
  const activeDocument = pdf;
  const task = { target, promise: null, renderTask: null, cancel: null };
  task.cancel = () => {
    try {
      task.renderTask?.cancel();
    } catch {
      /* already finished */
    }
  };
  const promise = (async () => {
    const pageResult = await withTimeout(
      activeDocument.getPage(n),
      PAGE_TIMEOUT,
    );
    if (!pageResult.ok) throw new PdfStalled(`page ${n}`);
    const p = pageResult.value,
      v = p.getViewport({ scale: 1 });
    // The target page's own shape decides how tall its raster must be.
    const size = fitSize(n, v.width / v.height);
    const memory = navigator.deviceMemory || 4;
    // Enough headroom for a 3x raster of an A4 page, capped so that a single
    // page can never dwarf the device's GPU memory. A phone reporting 2–4 GB
    // gets 8 MP: two full pages plus a composite used to be 45 MB each, which
    // is most of the free RAM such a device has.
    const pixelBudget =
      memory <= 2 ? 6_000_000 : memory <= 4 ? 8_000_000 : 16_000_000;
    // Trimmed margins leave only the ink on screen, so the raster behind it has
    // to be sharper by roughly 1/crop-height for the type to stay crisp.
    const cropNow = cropFor(n);
    const sharp = cropNow ? Math.min(2.4, 1 / Math.max(0.34, cropNow.h)) : 1;
    // A page on the table is fitted by height; a strip is fitted by width.
    // Fitting an 800 × 2400 panel to the stage's height rasterised it 180 px
    // wide and then stretched it across a 393 px phone, which is why webtoons
    // looked soft no matter the zoom.
    const fitHeight = isScrollMode() ? 0 : size.h;
    const stripWidth = isScrollMode() ? Math.min(scrollPageWidth(), 860) : 0;
    const scale = Math.min(
      stripWidth
        ? (target * stripWidth * sharp) / v.width
        : (target * fitHeight * sharp) / v.height,
      Math.sqrt(pixelBudget / (v.width * v.height)),
      4600 / Math.max(v.width, v.height),
    );
    const vp = p.getViewport({ scale }),
      c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    const renderTask = p.render({
      canvasContext: c.getContext("2d", { alpha: false }),
      viewport: vp,
    });
    task.renderTask = renderTask;
    const rendered = await withTimeout(renderTask.promise, RENDER_TIMEOUT);
    if (!rendered.ok) {
      try {
        renderTask.cancel();
      } catch {
        /* already gone */
      }
      releaseCanvas(c);
      // Zooming mid-render cancels the superseded task. That is the reader
      // being fast, not the worker being dead: returning null says "no sheet"
      // without raising a false alarm that used to trigger a worker heal.
      if (isCancellation(rendered.error)) return null;
      if (rendered.timedOut) throw new PdfStalled(`page ${n}`);
      throw rendered.error || new PdfStalled(`page ${n}`);
    }
    const entry = {
      canvas: c,
      aspect: v.width / v.height,
      cssH: size.h,
      res: target,
      pdfWidth: v.width,
      pdfHeight: v.height,
      viewport: vp,
      pdfPage: p,
    };
    if (pdf !== activeDocument) {
      // The book changed while this raster was being drawn: it belongs to a
      // document nobody is reading any more.
      releaseEntry(entry);
      return null;
    }
    if (Math.abs(n - page) <= PAGE_CACHE_WINDOW) {
      const cachedEntry = cache.get(key);
      if (!cachedEntry || cachedEntry.res <= target) {
        if (cachedEntry && cachedEntry !== entry) releaseEntry(cachedEntry);
        cache.set(key, entry);
      } else if (cachedEntry !== entry) {
        // A sharper raster landed while this one was in flight; this one is
        // already garbage.
        releaseEntry(entry);
        return cachedEntry;
      }
    } else if (n !== page && !isScrollMode()) {
      // Rendered for a preload and kept nowhere: the caller draws this canvas
      // once, so the worker's decoded copy goes with it. The canvas itself is
      // untouched — it is still on its way to the screen. A page in the scroll
      // stack *does* stay: its slot owns the raster until it is evicted, and
      // releasing the proxy here would make its slot re-fetch on every pass.
      try {
        p.cleanup?.();
      } catch {
        /* already released */
      }
    }
    return entry;
  })();
  task.promise = promise;
  pageRenders.set(key, task);
  try {
    return await promise;
  } finally {
    if (pageRenders.get(key) === task) pageRenders.delete(key);
  }
}
/** PDF.js's way of saying "you cancelled me", under a stable name. */
function isCancellation(error) {
  return (
    error?.name === "RenderingCancelledException" ||
    /cancell?ed/i.test(String(error?.message || error))
  );
}
function drawClips(ctx, n, w, h, crop = null) {
  for (const c of state.paperclips.filter((c) => c.page === n)) {
    // A clipped page keeps its clip on the paper the reader can see.
    if (crop) {
      if (c.edge === "top" && crop.y > 0.02) continue;
      if (c.edge === "bottom" && crop.y + crop.h < 0.98) continue;
      if (c.edge === "right" && crop.x + crop.w < 0.98) continue;
    }
    const x = c.edge === "right" ? w - 13 : c.position * w,
      y = c.edge === "top" ? 5 : c.edge === "bottom" ? h - 48 : c.position * h;
    ctx.save();
    ctx.translate(x, y);
    if (c.edge === "right") ctx.rotate(Math.PI / 2);
    const s = w / 560;
    ctx.scale(s, s);
    ctx.shadowColor = "#0006";
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 3;
    ctx.strokeStyle = c.color;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(4, 33);
    ctx.lineTo(4, 3);
    ctx.bezierCurveTo(4, -13, 24, -13, 24, 3);
    ctx.lineTo(24, 37);
    ctx.bezierCurveTo(24, 50, -4, 50, -4, 35);
    ctx.lineTo(-4, 1);
    ctx.stroke();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "#ffffff99";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
}
function drawTextHighlights(ctx, n, w, h, crop = null) {
  for (const item of state?.textHighlights?.[n] || []) {
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.fillStyle = item.color;
    for (const rect of item.rects || []) {
      const r = crop ? cropRect(rect, crop) : rect;
      ctx.fillRect(r.x * w, r.y * h, r.w * w, r.h * h);
    }
    ctx.restore();
  }
}
// A composited sheet (page + highlights + clips) used by the page-fold
// renderer. Building one costs a full-size canvas plus two blits, so the
// results are kept while their source raster lives and reused across turns.
const composites = new Map();
const COMPOSITE_LIMIT = 3;
// A composite is a full-size canvas: forgetting the reference leaves tens of
// megabytes to the garbage collector on a phone that has none to spare.
function dropComposites() {
  for (const item of composites.values()) releaseCanvas(item.canvas);
  composites.clear();
}
/**
 * The filter that turns a rendered page into the reader's paper.
 *
 * The reader's own page canvas is filtered by CSS. The fold is a canvas of its
 * own, so it used to be filtered separately — and cream, mocha and slate had no
 * rule at all, which flashed a blinding white page on every flip in the three
 * themes people read at night in. The same filter is now applied while the fold
 * composite is drawn, so the sheet and the page it lifts from always match.
 */
function themeFilter() {
  // Preserving pictures is a per-image decision now (see preservedRects): the
  // paper is always themed, and the pictures are drawn back on top of it in
  // their own colours. Blanking the filter here was what turned "preserve
  // images" into "give up on the theme".
  if (theme === "dark") return "invert(1) hue-rotate(180deg)";
  if (theme === "cream")
    return "invert(0.92) sepia(0.65) saturate(1.35) hue-rotate(-12deg) brightness(1.04) contrast(0.98)";
  if (theme === "mocha")
    return "invert(0.86) sepia(0.85) saturate(1.7) hue-rotate(-20deg) brightness(0.8) contrast(1.02)";
  if (theme === "slate")
    return "invert(0.86) sepia(0.4) saturate(1.2) hue-rotate(180deg) brightness(1) contrast(1.02)";
  if (theme === "sepia")
    return "brightness(0.72) sepia(0.58) saturate(1.25) contrast(0.94)";
  if (theme === "ink") return "grayscale(1) contrast(1.35)";
  return "none";
}
/** How much light the fold's sheen may reflect for this paper. */
function themeSheen() {
  if (theme === "dark" || theme === "slate") return 0.16;
  if (theme === "cream" || theme === "mocha") return 0.28;
  // Warm paper that is already dimmed cannot take a bright highlight: the sheen
  // used to be the brightest thing on screen in this theme.
  if (theme === "sepia") return 0.38;
  return 0.65;
}
/** The back of a lifted sheet: paper, in whatever shade this reader uses. */
function themePaper() {
  if (theme === "dark" || theme === "slate") return "#0d1210";
  if (theme === "cream" || theme === "mocha") return "#171310";
  // The same paper the sheet lifts from (see the sepia .page rule).
  if (theme === "sepia") return "#dbc8a7";
  if (theme === "ink") return "#f2f2ef";
  return "#fdfbf7";
}
/** Canvas 2D filters need Chromium 52; an older WebView falls back to CSS. */
const canvasFilterSupport = (() => {
  try {
    return "filter" in document.createElement("canvas").getContext("2d");
  } catch {
    return false;
  }
})();
function annotationStamp(n) {
  if (!state) return "0";
  const marks = (state.textHighlights?.[n] || []).map(
    (h) => `${h.id}:${h.color}:${h.rects?.length || 0}`,
  );
  const clips = state.paperclips
    .filter((c) => c.page === n)
    .map(
      (c) => `${c.id}:${c.edge}:${c.color}:${Math.round(c.position * 1000)}`,
    );
  const crop = cropFor(n);
  const trim = crop
    ? `trim:${crop.x.toFixed(3)},${crop.y.toFixed(3)},${crop.w.toFixed(3)},${crop.h.toFixed(3)}`
    : "full";
  return `${marks.join("|")}#${clips.join("|")}@${theme}:${preserveImages ? "img" : "flat"}:${trim}`;
}
async function composite(n, { curl: forCurl = false } = {}) {
  const e = await getPageCanvas(n);
  if (!e) return null;
  const stamp = annotationStamp(n);
  // Two sizes exist for the same page: the fold only ever needs a 1200 px
  // sheet, while a study summary wants the full raster. Building the fold's
  // sheet at the page's own resolution meant a 45 MB canvas per turn that was
  // immediately shrunk and thrown away.
  const key = forCurl ? `${n}:curl` : n;
  const hit = composites.get(key);
  if (hit && hit.source === e.canvas && hit.stamp === stamp) return hit.canvas;
  const crop = rememberCrop(n, e);
  const srcX = crop ? crop.x * e.canvas.width : 0,
    srcY = crop ? crop.y * e.canvas.height : 0,
    srcW = crop ? crop.w * e.canvas.width : e.canvas.width,
    srcH = crop ? crop.h * e.canvas.height : e.canvas.height;
  const edge = Math.max(srcW, srcH);
  const scale = forCurl && edge > CURL_MAX_EDGE ? CURL_MAX_EDGE / edge : 1;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(srcW * scale));
  c.height = Math.max(1, Math.round(srcH * scale));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "medium";
  const filter = forCurl && canvasFilterSupport ? themeFilter() : "none";
  if (filter !== "none") ctx.filter = filter;
  ctx.drawImage(e.canvas, srcX, srcY, srcW, srcH, 0, 0, c.width, c.height);
  // Highlights are drawn the way the reader sees them: the page's text layer
  // and highlights are siblings of the canvas on screen, never filtered.
  ctx.filter = "none";
  drawTextHighlights(ctx, n, c.width, c.height, crop);
  drawClips(ctx, n, c.width, c.height, crop);
  // The sheet in the air is a picture of the page on the table, pictures and
  // all: a fold that dropped them snapped from a themed page to a bright white
  // one the moment it started and back again when it landed. Trimmed margins
  // take the pictures with them, so the same crop applies.
  if (filter !== "none") {
    for (const rect of await preservedRects(n, e)) {
      const r = crop ? cropRect(rect, crop) : rect;
      if (r.x > 1 || r.y > 1 || r.x + r.w < 0 || r.y + r.h < 0) continue;
      ctx.drawImage(
        e.canvas,
        rect.x * e.canvas.width,
        rect.y * e.canvas.height,
        rect.w * e.canvas.width,
        rect.h * e.canvas.height,
        r.x * c.width,
        r.y * c.height,
        r.w * c.width,
        r.h * c.height,
      );
    }
    ctx.filter = "none";
  }
  const previous = composites.get(key);
  if (previous) releaseCanvas(previous.canvas);
  composites.set(key, { source: e.canvas, canvas: c, stamp });
  while (composites.size > COMPOSITE_LIMIT * 2) {
    const oldest = composites.keys().next().value;
    if (oldest === key) break;
    releaseCanvas(composites.get(oldest)?.canvas);
    composites.delete(oldest);
  }
  return c;
}
// The fold animation is transient and moves fast; rasterising it at the full
// 3x page resolution triples the per-frame fill cost for no visible gain.
const CURL_MAX_EDGE = 1200;
function curlSheet(sheet) {
  if (!sheet) return null;
  const edge = Math.max(sheet.width, sheet.height);
  if (edge <= CURL_MAX_EDGE) return sheet;
  const s = CURL_MAX_EDGE / edge;
  const copy = document.createElement("canvas");
  copy.width = Math.round(sheet.width * s);
  copy.height = Math.round(sheet.height * s);
  const ctx = copy.getContext("2d");
  ctx.imageSmoothingQuality = "medium";
  ctx.drawImage(sheet, 0, 0, copy.width, copy.height);
  return copy;
}
let prefetchTimer = 0;
function prefetchNeighbours() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    const doc = pdf;
    if (!doc || document.hidden) return;
    // Forward first: the next page is the one a reader is about to need, so it
    // must never queue behind the page they just left.
    const order = [page + 1, page - 1];
    const step = () => {
      if (pdf !== doc) return;
      // A turn, an active raster, a text extraction — and above all the
      // preservation pass for the page the reader is *looking at* — all outrank
      // prefetching. On a 90 MB linked PDF the operator list for the next page
      // queued in front of the current page's, so the page on screen stayed
      // inverted while the worker read a page nobody had asked for yet.
      if (
        turning ||
        pageRenders.size ||
        textJobs ||
        preserveQueue.size ||
        preserveRunning
      )
        return setTimeout(step, 120);
      const n = order.shift();
      if (n === undefined) return;
      if (n < 1 || n > doc.numPages) return step();
      if (cached(n)) return step();
      getPageCanvas(n)
        .then((entry) => (entry ? composite(n, { curl: true }) : null))
        .then(
          () => setTimeout(step, 24),
          () => setTimeout(step, 24),
        );
    };
    step();
  }, 350);
}
const activeTextLayers = new WeakMap();

function visibleLayers() {
  // A strip has one set of layers per mounted page; the same highlight, search
  // and selection passes then work there without a second implementation.
  if (isScrollMode()) {
    const pairs = [];
    for (const [n, slot] of scrollSlots) {
      if (!slot.text) continue;
      pairs.push({
        page: n,
        text: slot.text,
        search: slot.search,
        selection: slot.selection,
        highlights: slot.hl,
      });
    }
    return pairs;
  }
  const pairs = [
    {
      page: Number($("#rightPage").dataset.page) || page,
      text: $("#textLayer"),
      search: $("#searchLayer"),
      selection: $("#selectionLayer"),
      highlights: $("#highlightLayer"),
    },
  ];
  if (!$("#leftPage").hidden)
    pairs.unshift({
      page: Number($("#leftPage").dataset.page) || Math.max(1, page - 1),
      text: $("#leftTextLayer"),
      search: $("#leftSearchLayer"),
      selection: $("#leftSelectionLayer"),
      highlights: $("#leftHighlightLayer"),
    });
  return pairs;
}

function pageElement(layer) {
  return layer?.closest(".page, .scroll-page") || null;
}

function projectRects(overlay, rects, className, dataset) {
  if (!overlay) return [];
  const nodes = [];
  for (const rect of rects) {
    const div = document.createElement("div");
    div.className = className;
    if (dataset)
      for (const [key, value] of Object.entries(dataset))
        div.dataset[key] = value;
    div.style.left = `${rect.x * 100}%`;
    div.style.top = `${rect.y * 100}%`;
    div.style.width = `${rect.w * 100}%`;
    div.style.height = `${rect.h * 100}%`;
    overlay.append(div);
    nodes.push(div);
  }
  return nodes;
}

// --- text layer ---------------------------------------------------------
// pdf.js sizes its spans with --scale-factor and multiplies the viewport
// scale by devicePixelRatio internally. Handing it the device-scale viewport
// stretches every span horizontally, which is why search hits and selections
// used to appear away from the words they belonged to.
// How many text extractions are in flight. Thumbnail work and prefetching wait
// for this to drop to zero so they can never queue ahead of the page the reader
// is looking at on the single-threaded PDF.js worker.
let textJobs = 0;
async function renderTextLayer(n, entry, container) {
  const token = (activeTextLayers.get(container) || 0) + 1;
  activeTextLayers.set(container, token);
  container.replaceChildren();
  container.dataset.page = n;
  const baseViewport = entry.pdfPage.getViewport({ scale: 1 });
  const page = pageElement(container);
  const crop = cropFor(n);
  const cssWidth = page?.clientWidth || entry.viewport.width;
  // With the margins trimmed the element is only the ink, so the text layer is
  // laid out at the scale the *whole* page would need and then shifted by the
  // crop origin: the spans stay where the glyphs are.
  const cssScale =
    (crop ? cssWidth / crop.w : cssWidth) / baseViewport.width || 1;
  container.style.setProperty("--scale-factor", cssScale);
  container.style.transform = crop
    ? `translate(${-crop.x * baseViewport.width * cssScale}px, ${-crop.y * baseViewport.height * cssScale}px)`
    : "";
  textJobs += 1;
  try {
    const text = await withTimeout(
      entry.pdfPage.getTextContent({ includeMarkedContent: true }),
      PAGE_TIMEOUT,
    );
    if (!text.ok) throw text.error || new PdfStalled("page text");
    const content = text.value;
    if (activeTextLayers.get(container) !== token) return;
    const layer = new pdfjs.TextLayer({
      textContentSource: content,
      container,
      viewport: entry.pdfPage.getViewport({ scale: cssScale }),
    });
    await layer.render();
    if (activeTextLayers.get(container) !== token) {
      container.replaceChildren();
      return;
    }
    paintSearchOverlay();
  } catch (error) {
    if (activeTextLayers.get(container) === token) container.replaceChildren();
    console.warn("Page text layer unavailable", error);
  } finally {
    textJobs = Math.max(0, textJobs - 1);
  }
}

// --- selection ----------------------------------------------------------
function caretFromPoint(x, y) {
  let range = document.caretRangeFromPoint?.(x, y);
  if (!range) {
    const position = document.caretPositionFromPoint?.(x, y);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
    }
  }
  if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  return range;
}

function wordRangeAt(node, offset) {
  const bounds = wordBounds(node.nodeValue, offset);
  if (!bounds) return null;
  const range = document.createRange();
  range.setStart(node, bounds.start);
  range.setEnd(node, bounds.end);
  return range;
}

function usefulRange(range) {
  return range && selectionText(range) ? range : null;
}

// Taps can land on the whitespace pdf.js leaves between words; in that case
// fall back to the surrounding line so a press always produces something the
// reader can highlight, copy or look up.
function nearestTextRange(node, offset) {
  const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  const span = element?.closest?.("span");
  if (!span) return null;
  const line = document.createRange();
  line.selectNodeContents(span);
  return usefulRange(line);
}

function textRangeOfSpan(span) {
  if (!span) return null;
  const range = document.createRange();
  range.selectNodeContents(span);
  return usefulRange(range);
}

// Some text layers put a single space or line-break in its own span, and a
// press can land exactly on it. Rather than losing the press, grab the nearest
// span that actually carries words.
function nearbyTextRange(layer, x, y) {
  if (!layer) return null;
  const hit = document.elementFromPoint?.(x, y)?.closest?.("span");
  if (hit && layer.contains(hit)) {
    const direct = textRangeOfSpan(hit);
    if (direct) return direct;
    for (
      let node = hit.previousElementSibling;
      node;
      node = node.previousElementSibling
    ) {
      const range = textRangeOfSpan(node);
      if (range) return range;
    }
    for (
      let node = hit.nextElementSibling;
      node;
      node = node.nextElementSibling
    ) {
      const range = textRangeOfSpan(node);
      if (range) return range;
    }
  }
  let best = null,
    bestDistance = Infinity;
  for (const candidate of layer.querySelectorAll("span")) {
    const rect = candidate.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const distance =
      Math.abs(rect.top + rect.height / 2 - y) * 4 + Math.abs(rect.left - x);
    if (distance >= bestDistance) continue;
    const range = textRangeOfSpan(candidate);
    if (!range) continue;
    bestDistance = distance;
    best = range;
  }
  return best;
}

// A selection may start on a text node (word/sentence) or on the layer
// element itself (select-all), so resolve the owning text layer either way.
function layerForNode(node) {
  const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return element?.closest?.(".text-layer") || null;
}

// The single word under a point, falling back to the surrounding line when
// the point sits in the gap between words.
function wordRangeAtPoint(x, y) {
  const caret = caretFromPoint(x, y);
  if (caret) {
    const range = usefulRange(
      wordRangeAt(caret.startContainer, caret.startOffset),
    );
    if (range) return range;
    const layer = layerForNode(caret.startContainer);
    const near = nearbyTextRange(layer, x, y);
    if (near) return near;
  }
  const scope = isScrollMode()
    ? [...document.querySelectorAll("#scrollStack .scroll-page")]
    : [$("#rightPage"), $("#leftPage")];
  for (const layer of scope) {
    const textLayer = layer?.querySelector(".text-layer");
    if (!textLayer) continue;
    const box = textLayer.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom)
      continue;
    const near = nearbyTextRange(textLayer, x, y);
    if (near) return near;
  }
  return null;
}

function paintSelection() {
  for (const entry of visibleLayers()) entry.selection.replaceChildren();
  if (!selectionRange) return;
  const layer = selectionLayerFor(selectionRange);
  const pageEl = pageElement(layer);
  if (!pageEl) return;
  const overlay = pageEl.classList.contains("scroll-page")
    ? pageEl.querySelector(".selection-layer")
    : layer.id === "leftTextLayer"
      ? $("#leftSelectionLayer")
      : $("#selectionLayer");
  projectRects(
    overlay,
    mergeRects(
      relativeRects(
        selectionRange.getClientRects(),
        pageEl.getBoundingClientRect(),
      ),
    ),
    "selection-rect",
  );
}

function selectionLayerFor(range) {
  return layerForNode(range?.startContainer);
}

function clearSelection() {
  selectionRange = null;
  selecting = null;
  selectionSnapshot = { text: "", page: 0, rect: null };
  if ($("#selectionActions")) {
    $("#selectionActions").hidden = true;
    $("#selectionMenu").hidden = true;
    $("#moreSelection").setAttribute("aria-expanded", "false");
    $("#selectionCount").textContent = "Selected text";
  }
  for (const entry of visibleLayers()) entry.selection.replaceChildren();
}

function selectedPageText() {
  return selectionText(selectionRange);
}

function updateSelectionActions(reposition = true) {
  const text = selectedPageText();
  const actions = $("#selectionActions"),
    menu = $("#selectionMenu");
  if (!text || !selectionRange) {
    actions.hidden = true;
    menu.hidden = true;
    return;
  }
  const layer = selectionLayerFor(selectionRange);
  const pageEl = pageElement(layer);
  const box = pageEl?.getBoundingClientRect();
  const rect = selectionRange.getBoundingClientRect();
  selectionSnapshot = {
    text,
    page: Number(layer?.dataset.page) || page,
    rect: {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    },
    box: box
      ? { left: box.left, top: box.top, width: box.width, height: box.height }
      : null,
  };
  const words = text.split(/\s+/).filter(Boolean).length;
  $("#selectionCount").textContent = `${words}w · ${text.length}c`;
  $("#selectionCount").setAttribute(
    "aria-label",
    `${words} word${words === 1 ? "" : "s"} selected`,
  );
  $("#selectionCount").title = text;
  actions.hidden = false;
  if (!reposition) return;
  // Measure after the bar is visible so it can be clamped to the screen.
  const width = actions.offsetWidth || 280,
    height = actions.offsetHeight || 44;
  const left = Math.max(
    8,
    Math.min(innerWidth - width - 8, rect.left + rect.width / 2 - width / 2),
  );
  const above = rect.top - height - 12;
  const top =
    above > 64 ? above : Math.min(innerHeight - height - 8, rect.bottom + 12);
  actions.style.left = `${left}px`;
  actions.style.top = `${Math.max(64, top)}px`;
  if (!menu.hidden) {
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, actions.getBoundingClientRect().bottom + 6))}px`;
  }
}

// --- press-and-drag selection -------------------------------------------
// One gesture, the one every other PDF reader uses: press and hold on a
// word to select it, then keep dragging to extend the selection word by
// word. There is no separate "select mode", and no tap counting.
const HOLD_MS = 380;
let hold = null;

function clearHold() {
  if (hold?.timer) clearTimeout(hold.timer);
  hold = null;
}

function beginSelectionAt(x, y, pointerId) {
  const range = wordRangeAtPoint(x, y);
  const layer = layerForNode(range?.startContainer);
  if (!range || !layer) return false;
  gesture = null;
  clearTimeout(holdTimer);
  if (curl.running) curl.cancel();
  selecting = {
    pointerId,
    layer,
    anchor: {
      node: range.startContainer,
      offset: range.startOffset,
      range: range.cloneRange(),
    },
  };
  selectionRange = range;
  paintSelection();
  updateSelectionActions();
  navigator.vibrate?.(12);
  return true;
}

// Grow or shrink the highlight from the word the press started on to the
// word currently under the finger, so the selection always follows the drag.
function extendSelectionTo(x, y) {
  if (!selecting) return;
  const caret = caretFromPoint(x, y);
  if (!caret) return;
  const layer = layerForNode(caret.startContainer);
  if (!layer || layer !== selecting.layer) return;
  const word = wordRangeAt(caret.startContainer, caret.startOffset);
  if (!word) return;
  const anchor = selecting.anchor.range;
  const range = document.createRange();
  const startsBefore =
    word.compareBoundaryPoints(Range.START_TO_START, anchor) < 0;
  const endsAfter = word.compareBoundaryPoints(Range.END_TO_END, anchor) > 0;
  if (startsBefore) {
    range.setStart(word.startContainer, word.startOffset);
    range.setEnd(anchor.endContainer, anchor.endOffset);
  } else if (endsAfter) {
    range.setStart(anchor.startContainer, anchor.startOffset);
    range.setEnd(word.endContainer, word.endOffset);
  } else {
    range.setStart(anchor.startContainer, anchor.startOffset);
    range.setEnd(anchor.endContainer, anchor.endOffset);
  }
  if (!selectionText(range)) return;
  selectionRange = range;
  paintSelection();
  updateSelectionActions(false);
}

function finishSelection() {
  if (!selecting) return false;
  selecting = null;
  clearHold();
  updateSelectionActions();
  return true;
}

function selectAllVisiblePageText() {
  const layer = selectionLayerFor(selectionRange) || $("#textLayer");
  if (!layer?.textContent.trim()) return;
  const range = document.createRange();
  range.selectNodeContents(layer);
  selectionRange = range;
  $("#selectionMenu").hidden = true;
  $("#moreSelection").setAttribute("aria-expanded", "false");
  paintSelection();
  updateSelectionActions();
}

// --- persistent text highlights ----------------------------------------
function pageHighlights(n) {
  return state?.textHighlights?.[n] || [];
}

function renderHighlightOverlays() {
  if (!state) return;
  for (const entry of visibleLayers()) {
    entry.highlights.replaceChildren();
    const items = pageHighlights(entry.page);
    if (!items.length) continue;
    const crop = cropFor(entry.page);
    for (const item of items) {
      for (const stored of item.rects || []) {
        // The rectangles were saved against the whole page; the page on screen
        // may be only its ink.
        const rect = cropRect(stored, crop);
        const div = document.createElement("div");
        div.className = "text-highlight";
        div.style.left = `${rect.x * 100}%`;
        div.style.top = `${rect.y * 100}%`;
        div.style.width = `${rect.w * 100}%`;
        div.style.height = `${rect.h * 100}%`;
        div.style.setProperty("--mark", item.color);
        div.dataset.highlight = item.id;
        div.title = item.text;
        entry.highlights.append(div);
      }
    }
  }
}

function openHighlight(item, pageNumber) {
  const d = dialog(
    "Highlight",
    `<p class="selected-quote">“${esc(item.text.slice(0, 400))}${item.text.length > 400 ? "…" : ""}”</p><p class="muted">Page ${pageNumber} · saved on this device</p>`,
    `<button id="closeHighlight" class="secondary">Keep reading</button><button id="removeHighlight" class="primary danger">Remove highlight</button>`,
  );
  $("#closeHighlight").onclick = () => d.close();
  $("#removeHighlight").onclick = run(async () => {
    state.textHighlights[pageNumber] = pageHighlights(pageNumber).filter(
      (h) => h.id !== item.id,
    );
    if (!state.textHighlights[pageNumber].length)
      delete state.textHighlights[pageNumber];
    d.close();
    await save();
    renderHighlightOverlays();
    updateFilmMarkers();
    toast("Highlight removed.");
  });
}

async function highlightSelection() {
  const text = selectedPageText();
  if (!text || !selectionRange) return;
  const layer = selectionLayerFor(selectionRange);
  const pageEl = pageElement(layer);
  const pageNumber = Number(layer?.dataset.page) || page;
  if (!pageEl) return;
  const crop = cropFor(pageNumber);
  // Selections are measured against what is on screen. They are stored against
  // the whole page, so turning the margins back on cannot slide them off the
  // words they mark.
  const rects = mergeRects(
    relativeRects(
      selectionRange.getClientRects(),
      pageEl.getBoundingClientRect(),
    ),
  ).map((rect) => uncropRect(rect, crop));
  if (!rects.length) return;
  state.textHighlights ??= {};
  state.textHighlights[pageNumber] ??= [];
  state.textHighlights[pageNumber].push({
    id: `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    color: highlightColor,
    text,
    rects,
    createdAt: Date.now(),
  });
  await save();
  renderHighlightOverlays();
  updateFilmMarkers();
  clearSelection();
  closeSelectionMenus();
  toast("Highlight saved. Tap it any time to remove it.");
}

function closeSelectionMenus() {
  $("#selectionMenu").hidden = true;
  $("#moreSelection").setAttribute("aria-expanded", "false");
}

// Clicking a saved highlight explains it and offers removal.
for (const layer of [$("#highlightLayer"), $("#leftHighlightLayer")]) {
  layer?.addEventListener("click", (event) => {
    const id = event.target.closest("[data-highlight]")?.dataset.highlight;
    if (!id || !state) return;
    for (const [n, items] of Object.entries(state.textHighlights || {})) {
      const item = items.find((entry) => entry.id === id);
      if (item) return openHighlight(item, Number(n));
    }
  });
}

// --- search painting ----------------------------------------------------
function clearSearchHighlights() {
  for (const entry of visibleLayers()) entry.search.replaceChildren();
}

function paintSearchOverlay() {
  if (!state) return;
  for (const entry of visibleLayers()) {
    entry.search.replaceChildren();
    if (!searchQuery || !searchHits.length) continue;
    if (!entry.text.childNodes.length) continue;
    const ranges = rangesForTextMatches(entry.text, searchQuery);
    if (!ranges.length) continue;
    const box = pageElement(entry.text)?.getBoundingClientRect();
    if (!box) continue;
    const firstOnPage = searchHits.findIndex((hit) => hit.page === entry.page);
    if (firstOnPage < 0) continue;
    ranges.forEach((match, index) => {
      const rects = mergeRects(
        relativeRects(match.range.getClientRects(), box),
      );
      projectRects(
        entry.search,
        rects,
        `search-rect${firstOnPage + index === activeSearchHit ? " current" : ""}`,
      );
    });
  }
}

async function openExternalUrl(url) {
  if (store.isNative()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
function renderMeaningEntry(entry) {
  const groups = new Map();
  for (const sense of entry.senses) {
    if (!groups.has(sense.p)) groups.set(sense.p, []);
    groups.get(sense.p).push(sense);
  }
  return `<article class="meaning-entry"><h3>${esc(entry.word)}</h3>${[
    ...groups,
  ]
    .map(
      ([pos, senses]) =>
        `<div class="meaning-group"><span class="meaning-pos">${esc(pos)}</span><ol>${senses
          .slice(0, 4)
          .map(
            (sense) =>
              `<li><p>${esc(sense.d.replace(/\s*;\s*$/, ""))}</p>${
                sense.s?.length
                  ? `<p class="meaning-syn"><em>Synonyms</em> ${sense.s.map(esc).join(", ")}</p>`
                  : ""
              }${
                sense.e?.length
                  ? `<p class="meaning-example">“${esc(sense.e[0])}”</p>`
                  : ""
              }</li>`,
          )
          .join("")}</ol></div>`,
    )
    .join("")}</article>`;
}

// The dictionary answers for one word at a time: the word the press started
// on, even when the reader has dragged the selection further.
async function showMeaning(selection) {
  const text = String(selection ?? "").trim();
  const word = (text.match(/[\p{L}\p{M}][\p{L}\p{M}_’'-]*/u) || [])[0];
  if (!word) {
    toast("Select an English word to look up.");
    return;
  }
  closeSelectionMenus();
  const d = dialog(
    "Meaning",
    `<p class="selected-quote">“${esc(word)}”</p><p class="muted">Searching the offline dictionary…</p>`,
    `<button id="closeMeaning" class="secondary">Keep reading</button>`,
  );
  $("#closeMeaning").onclick = () => d.close();
  try {
    const { loadDictionaryChunk } = await import("./dictionary-data.js");
    const entry = await lookupWord(word, loadDictionaryChunk);
    if (!d.open) return;
    d.querySelector(".dialog-body").innerHTML = entry
      ? `<div class="meaning-panel">${renderMeaningEntry(entry)}</div><p class="fine-print">Offline WordNet dictionary · English headwords and common inflections.</p>`
      : `<p class="selected-quote">“${esc(word)}”</p><p class="muted">No offline entry for “${esc(word)}”. The dictionary is English-only and skips proper nouns and invented words.</p>`;
    refreshIcons();
  } catch (error) {
    if (d.open)
      d.querySelector(".dialog-body").innerHTML =
        '<p class="muted">The dictionary could not be opened on this device.</p>';
    console.warn("Dictionary unavailable", error);
  }
}
function translateSelection() {
  const text = selectedPageText();
  if (!text) return;
  const d = dialog(
    "Translate selection",
    `<p class="muted">The selected passage will open in Google Translate. Translation requires an internet connection.</p><p class="selected-quote">“${esc(text.slice(0, 500))}${text.length > 500 ? "…" : ""}”</p><label class="field-label" for="translateLanguage">TRANSLATE TO</label><select id="translateLanguage" class="full-input"><option value="en">English</option><option value="hi">Hindi</option><option value="bn">Bengali</option><option value="ta">Tamil</option><option value="te">Telugu</option><option value="ur">Urdu</option><option value="fr">French</option><option value="es">Spanish</option><option value="de">German</option><option value="ja">Japanese</option></select>`,
    `<button id="cancelTranslate" class="secondary">Cancel</button><button id="openTranslate" class="primary">Open Translate</button>`,
  );
  $("#cancelTranslate").onclick = () => d.close();
  $("#openTranslate").onclick = async () => {
    const target = $("#translateLanguage").value;
    d.close();
    await openExternalUrl(
      `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(target)}&text=${encodeURIComponent(text)}`,
    );
  };
}
function commentSelection() {
  const text = selectedPageText();
  if (!text) return;
  const pageNumber = selectionSnapshot.page || page;
  const rect = selectionSnapshot.rect;
  const bounds =
    selectionSnapshot.box ||
    (pageNumber === page
      ? $("#rightPage")
      : $("#leftPage")
    ).getBoundingClientRect();
  const position = rect
    ? Math.max(
        0.02,
        Math.min(
          0.98,
          (rect.top + rect.height / 2 - bounds.top) / bounds.height,
        ),
      )
    : 0.5;
  $("#selectionMenu").hidden = true;
  $("#moreSelection").setAttribute("aria-expanded", "false");
  editClip(null, { page: pageNumber, position, quote: text, isComment: true });
}
async function copySelection() {
  const text = selectedPageText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    const copied = document.execCommand("copy");
    field.remove();
    if (!copied)
      throw Error("Your browser did not allow copying this selection.");
  }
  toast("Selected passage copied.");
}
async function shareSelection() {
  const text = selectedPageText();
  if (!text) return;
  if (!navigator.share) {
    await copySelection();
    toast("Sharing is not available here, so the passage was copied instead.");
    return;
  }
  try {
    await navigator.share({
      title: book?.title || "A passage from FlipVault Pro",
      text,
    });
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  }
}
$("#copySelection").onclick = run(copySelection);
$("#translateSelection").onclick = translateSelection;
$("#commentSelection").onclick = commentSelection;
$("#highlightSelection").onclick = run(highlightSelection);
$("#meaningSelection").onclick = () => {
  const text = selectedPageText();
  if (text) showMeaning(text);
};
const highlightPalette = ["#FFE066", "#A5E887", "#9ED8FF", "#FFB3D1"];
function paintHighlightPalette() {
  const holder = $(".highlight-colors");
  if (!holder) return;
  holder.innerHTML = highlightPalette
    .map(
      (color) =>
        `<button class="highlight-swatch${color === highlightColor ? " chosen" : ""}" data-highlight-color="${color}" style="background:${color}" aria-label="Highlight colour ${color}"></button>`,
    )
    .join("");
  holder.querySelectorAll("[data-highlight-color]").forEach(
    (button) =>
      (button.onclick = () => {
        highlightColor = button.dataset.highlightColor;
        paintHighlightPalette();
      }),
  );
}
paintHighlightPalette();
$("#moreSelection").onclick = () => {
  const menu = $("#selectionMenu");
  menu.hidden = !menu.hidden;
  $("#moreSelection").setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) {
    const actions = $("#selectionActions").getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, actions.left + actions.width - menu.offsetWidth))}px`;
    menu.style.top = `${Math.min(innerHeight - menu.offsetHeight - 8, actions.bottom + 6)}px`;
  }
};
$("#selectAllSelection").onclick = selectAllVisiblePageText;
$("#shareSelection").onclick = run(shareSelection);
$("#clearSelection").onclick = () => {
  clearSelection();
  closeSelectionMenus();
};
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("#selectionActions,#selectionMenu")) {
    $("#selectionMenu").hidden = true;
    $("#moreSelection").setAttribute("aria-expanded", "false");
  }
});

async function render() {
  if (!pdf) return;
  const token = ++renderToken;
  // A page turn never raises the veil. The only veil in the reader belongs to
  // opening a book, and paintPages() drops it the instant a canvas is on
  // screen — text extraction no longer keeps the reader dimmed.
  try {
    updateReaderModeChrome();
    if (isScrollMode()) await renderScroll(token);
    else await paintPages(token);
  } catch (error) {
    if (token === renderToken) fail(error);
  }
}

async function paintPages(token) {
  const entry = await getPageCanvas(page);
  // A superseded render returns null instead of throwing; the newer render
  // owns the stage, so there is nothing to do here.
  if (!entry || token !== renderToken) return;
  const spread = isSpread();
  $("#bookSurface").classList.toggle("spread", spread);
  const crop = rememberCrop(page, entry),
    size = fitSize(page, entry.aspect);
  $("#bookSurface").style.setProperty("--page-w", size.w + "px");
  $("#bookSurface").style.setProperty("--page-h", size.h + "px");
  $("#bookSurface").style.setProperty("--zoom", zoom);
  $("#bookViewport").classList.toggle("zoomed", zoom > 1);
  paintEntry($("#pdfCanvas"), entry, crop);
  // Pictures keep their own colours on top of the themed paper (1.2). The
  // page's own operator list is read after the turn has settled.
  schedulePreserveLayer($("#pdfPreserve"), page, entry, crop);
  $("#rightPage").dataset.page = page;
  // The page is readable from this line on, so nothing below may keep a veil up.
  hideVeil();
  // Text extraction is deliberately not awaited: it runs on the PDF.js worker
  // and used to hold the whole reader hostage for seconds on scanned books.
  // renderTextLayer() repaints the search overlay itself when it finishes and
  // is cancelled by its own token as soon as another page is shown.
  renderTextLayer(page, entry, $("#textLayer")).catch(() => {});
  $("#leftPage").hidden = !spread;
  if (spread) {
    const leftNum = page > 1 ? page - 1 : Math.min(2, pdf.numPages);
    const left = await getPageCanvas(leftNum);
    if (!left || token !== renderToken) return;
    paintEntry($("#leftPdf"), left, rememberCrop(leftNum, left));
    schedulePreserveLayer(
      $("#leftPreserve"),
      leftNum,
      left,
      rememberCrop(leftNum, left),
    );
    renderPageClips($("#leftUI"), leftNum);
    renderTextLayer(leftNum, left, $("#leftTextLayer")).catch(() => {});
    $("#leftPage").dataset.page = leftNum;
  }
  renderPageClips($("#uiLayer"), page);
  renderTabs();
  $("#pageInput").value = page;
  $("#progressPercent").textContent =
    Math.round((page / pdf.numPages) * 100) + "%";
  $("#layout span").textContent = layoutLabel();
  syncFilmSelection();
  updateShutterLabel();
  cache.forEach((v, n) => {
    if (Math.abs(n - page) > PAGE_CACHE_WINDOW) {
      // `canvas.width = 1` frees the pixels but leaves the decoded page data
      // in the worker for good; releaseEntry() also calls pdfPage.cleanup().
      releaseEntry(v);
      cache.delete(n);
    }
  });
  for (const [key, item] of [...composites]) {
    const n = parseInt(String(key), 10);
    // `"5:curl" - page` is NaN, so the fold sheets were never evicted at all.
    if (!Number.isFinite(n) || Math.abs(n - page) > 1) {
      releaseCanvas(item.canvas);
      composites.delete(key);
    }
  }
  updateTocActive();
  renderHighlightOverlays();
  paintSearchOverlay();
  if (selectionRange) paintSelection();
  scheduleSave();
  updateReadingStats();
  prefetchNeighbours();
  // The reference panel is its own view of its own page. Rebuilding it inside
  // paintPages() re-rastered and re-laid-out a panel nobody had touched on
  // every single turn, on the same frame as the page the reader was waiting
  // for. It refreshes when it is opened, resized or asked for a new page.
}
let pendingNav = null;
async function go(n, animate = false, playSound = true) {
  // A navigation can be queued (a swipe mid-turn, a reference jump) and arrive
  // after the reader has gone Home, where there is no document to navigate.
  if (!pdf) return;
  n = Math.max(1, Math.min(pdf.numPages, Math.round(n)));
  if (!Number.isFinite(n)) return;
  if (turning) {
    pendingNav = n;
    return;
  }
  if (n === page) return;
  clearSelection();
  if (
    !isScrollMode() &&
    animate &&
    Math.abs(n - page) === 1 &&
    zoom === 1 &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    await turn(n > page ? 1 : -1);
    return;
  }
  const activePdf = pdf;
  page = n;
  // A jump that is not a fold (a page number, a search hit, the filmstrip) must
  // not leave a sheet from the previous turn in the air.
  if (curl.running) curl.cancel();
  if (isScrollMode()) {
    // In a continuous strip there is no page to turn to: the reader is scrolled
    // to the slot that already holds it.
    await render();
    scrollToSlot(n, animate);
    if (playSound && pdf === activePdf && page === n) pageAudio.play();
    centerFilmOnPage("smooth");
    return;
  }
  await render();
  if (playSound && pdf === activePdf && page === n) pageAudio.play();
  centerFilmOnPage("smooth");
}
/**
 * Start a fold with everything the sheet needs to look like this page.
 *
 * The canvas is positioned from the page's own box (a backward fold needs the
 * half of the surface on the *right* of the page, a forward fold the half on
 * the left), it is filled with this reader's paper shade, and — on WebViews
 * without canvas filters — it still gets the theme through CSS.
 */
function startCurl(current, next, anchor, reverse) {
  const pageEl = $("#rightPage");
  const pageWidth = pageEl?.clientWidth || curl.w;
  const pageHeight = pageEl?.clientHeight || curl.h;
  return curl.begin(current, next, anchor, reverse, {
    pageLeft: pageEl?.offsetLeft || 0,
    pageWidth,
    pageHeight,
    paper: themePaper(),
    sheen: themeSheen(),
    backface: 0.2,
    filter: canvasFilterSupport ? "none" : themeFilter(),
  });
}
async function turn(dir) {
  if (!pdf || turning || page + dir < 1 || page + dir > pdf.numPages) return;
  turning = true;
  try {
    const [now, upcoming] = await Promise.all([
      composite(page, { curl: true }),
      composite(page + dir, { curl: true }),
    ]);
    const current = curlSheet(now),
      next = curlSheet(upcoming);
    // Mid-flip the document can move out from under us (a page that failed to
    // raster, a book that closed): there is no sheet to fold.
    if (!current || !next) {
      turning = false;
      return;
    }
    const reverse = rtl ? dir > 0 : dir < 0;
    // No teleport: the sheet lifts from the edge it is bound to, and the fold
    // is thrown inward at a speed that settles in the same ~180 ms.
    if (!startCurl(current, next, current.height * 0.88, reverse)) {
      turning = false;
      return;
    }
    pageAudio.play();
    // A key press or a tap on the filmstrip has no finger to follow: give the
    // sheet a little diagonal drift so it lifts from its corner like paper
    // instead of sliding as a vertical line.
    curl.move({
      x: curl.p.x,
      y: curl.p.y + (reverse ? -1 : 1) * current.height * 0.06,
    });
    // The page is committed the moment the sheet starts to fall. The fold is a
    // picture of the old page lifting away, so what sits underneath is already
    // the next page: waiting for the sheet to come to rest meant half a second
    // of staring at a page that had been replaced in a few milliseconds.
    page += dir;
    turning = false;
    render()
      .catch(fail)
      .finally(() => {
        const nextNav = pendingNav;
        pendingNav = null;
        if (nextNav && nextNav !== page && pdf) go(nextNav, true).catch(fail);
      });
    curl.release(true, () => {}, {
      velocity: (reverse ? 1 : -1) * current.width * 9,
      velocityY: (reverse ? -1 : 1) * current.height * 0.8,
    });
  } catch (e) {
    turning = false;
    throw e;
  }
}
function clipSVG(color) {
  return `<svg viewBox="0 0 32 66" class="metal-clip"><defs><linearGradient id="metal-${color.replace("#", "")}" x1="0" x2="1"><stop stop-color="#fff"/><stop offset=".22" stop-color="${color}"/><stop offset=".55" stop-color="#fff"/><stop offset=".73" stop-color="${color}"/><stop offset="1" stop-color="#555"/></linearGradient></defs><path d="M10 48V15C10 2 29 2 29 15V49C29 69 2 69 2 49V13C2-4 23-4 23 13V47C23 56 15 56 15 47V18" fill="none" stroke="url(#metal-${color.replace("#", "")})" stroke-width="3.8" stroke-linecap="round"/></svg>`;
}
function renderPageClips(el, n) {
  el.innerHTML = state.paperclips
    .filter((c) => c.page === n)
    .map(
      (c) =>
        `<button class="physical-clip ${c.edge}" data-id="${c.id}" style="--pos:${c.position * 100}%" title="${esc(c.note || "Paperclip")}" aria-label="Paperclip: ${esc(c.note || "Untitled")}">${clipSVG(c.color)}</button>`,
    )
    .join("");
  el.querySelectorAll(".physical-clip").forEach((b) => {
    let moved = false;
    const c = state.paperclips.find((c) => c.id === b.dataset.id);
    b.onpointerdown = (e) => {
      e.stopPropagation();
      b.setPointerCapture(e.pointerId);
    };
    b.onpointermove = (e) => {
      if (!b.hasPointerCapture(e.pointerId)) return;
      moved = true;
      const r = el.getBoundingClientRect();
      c.position = Math.max(
        0.04,
        Math.min(
          0.94,
          c.edge === "right"
            ? (e.clientY - r.top) / r.height
            : (e.clientX - r.left) / r.width,
        ),
      );
      b.style.setProperty("--pos", c.position * 100 + "%");
    };
    b.onpointerup = (e) => {
      e.stopPropagation();
      if (moved) {
        scheduleSave();
        renderTabs();
        moved = false;
      } else editClip(c);
    };
  });
}
function renderTabs() {
  if (!pdf || !state) return;
  $("#edgeTabs").innerHTML = state.paperclips
    .map(
      (c) =>
        `<button class="edge-tab" data-id="${c.id}" style="top:${5 + (c.page / pdf.numPages) * 88}%;background:${c.color}" title="Page ${c.page} · ${esc(c.note || "Paperclip")}" aria-label="Go to page ${c.page}: ${esc(c.note || "Paperclip")}"></button>`,
    )
    .join("");
  $$(".edge-tab").forEach(
    (el) =>
      (el.onclick = () =>
        go(state.paperclips.find((c) => c.id === el.dataset.id).page)),
  );
}
async function thumbnail(n) {
  if (thumbs.has(n)) {
    const hit = thumbs.get(n);
    // Re-insert so the oldest entry stays at the front of the Map: thumbnails
    // are a convenience, a thousand-page book must not keep a thousand data
    // URLs alive.
    thumbs.delete(n);
    thumbs.set(n, hit);
    return hit;
  }
  const activeDocument = pdf;
  if (!activeDocument) return null;
  const pageResult = await withTimeout(activeDocument.getPage(n), PAGE_TIMEOUT);
  if (!pageResult.ok) throw new PdfStalled(`thumbnail ${n}`);
  const p = pageResult.value,
    vp = p.getViewport({ scale: 0.13 }),
    c = document.createElement("canvas");
  c.width = vp.width;
  c.height = vp.height;
  const renderTask = p.render({
    canvasContext: c.getContext("2d"),
    viewport: vp,
  });
  const rendered = await withTimeout(renderTask.promise, RENDER_TIMEOUT);
  if (!rendered.ok) {
    try {
      renderTask.cancel();
    } catch {
      /* already gone */
    }
    releaseCanvas(c);
    try {
      p.cleanup?.();
    } catch {
      /* already released */
    }
    if (isCancellation(rendered.error)) return null;
    if (rendered.timedOut) throw new PdfStalled(`thumbnail ${n}`);
    throw rendered.error || new PdfStalled(`thumbnail ${n}`);
  }
  const url = c.toDataURL("image/webp", 0.65);
  releaseCanvas(c);
  // The thumbnail cache holds the data URL, not the page: a filmstrip scrolled
  // through a 500-page book used to leave every decoded page in worker RAM.
  if (!cache.has(n)) {
    try {
      p.cleanup?.();
    } catch {
      /* already released */
    }
  }
  // A thumbnail that finished after the reader moved to another book used to
  // land in the new book's cache, which showed the wrong page.
  if (pdf !== activeDocument || !pdf) return url;
  thumbs.set(n, url);
  while (thumbs.size > 240) thumbs.delete(thumbs.keys().next().value);
  return url;
}
// Thumbnails used to be rendered from the IntersectionObserver the moment the
// strip existed, which meant a dozen 0.13-scale rasters were queued on the
// PDF.js worker ahead of the text layer of the page the reader was on. They now
// go through a single queue that yields to every turn, raster and extraction.
const thumbQueue = [];
const thumbRetries = new Map();
let thumbRunning = false;
function queueThumbnail(n) {
  if (thumbs.has(n) || thumbQueue.includes(n)) return;
  thumbQueue.push(n);
  pumpThumbnails();
}
const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function pumpThumbnails() {
  if (thumbRunning) return;
  thumbRunning = true;
  try {
    while (thumbQueue.length) {
      if (turning || pageRenders.size || textJobs) {
        await after(150);
        continue;
      }
      const n = thumbQueue.shift();
      const img = $(`#filmstrip .thumb[data-page="${n}"] img`);
      if (!img) continue; // scrolled out of the built strip
      let url = null;
      try {
        url = await thumbnail(n);
      } catch (error) {
        // A stalled worker is worth healing; anything else gets one more go
        // later instead of staying a blank square for the rest of the session.
        if (error instanceof PdfStalled) {
          fail(error);
          return;
        }
        thumbRetries.set(n, (thumbRetries.get(n) || 0) + 1);
        if ((thumbRetries.get(n) || 0) <= 2)
          setTimeout(() => queueThumbnail(n), 900);
      }
      if (url && img.isConnected) img.src = url;
      await after(20);
    }
  } finally {
    thumbRunning = false;
  }
}
let filmObserver;
// The thumbnail strip follows the page you are on: whenever the page changes
// the matching thumbnail is scrolled to the middle of the strip.
function centerFilmOnPage(behavior = "auto", { force = false } = {}) {
  const strip = $("#filmstrip");
  if (!strip || strip.hidden) return;
  // A reader dragging the strip is not asking to be pulled back to the page
  // they are reading: only a page turn may re-centre it.
  if (!force && Date.now() - filmScrolledAt < 1200) return;
  const thumb = strip.querySelector(".thumb.selected");
  if (!thumb) return;
  const target =
    thumb.offsetLeft + thumb.offsetWidth / 2 - strip.clientWidth / 2;
  if (Math.abs(strip.scrollLeft - target) < 2) return;
  strip.scrollTo({ left: Math.max(0, target), behavior });
}
/**
 * The thumbnail rail is a shutter, not a place to live: open by default, but a
 * reader who shuts it means it, including after a restart. Shutting it gives
 * the page the room the strip used to take.
 */
function setFilmstripCollapsed(collapsed, { persist = true } = {}) {
  filmstripCollapsed = !!collapsed;
  const strip = $("#filmstrip"),
    toggle = $("#filmToggle");
  if (strip) strip.hidden = filmstripCollapsed;
  toggle?.classList.toggle("active", !filmstripCollapsed);
  toggle?.setAttribute("aria-pressed", String(!filmstripCollapsed));
  document.body.classList.toggle("film-collapsed", filmstripCollapsed);
  const focused = document.body.classList.contains("focus-mode");
  document.body.classList.toggle(
    "focus-filmstrip",
    focused && !filmstripCollapsed,
  );
  $("#toolFilmstrip")?.setAttribute(
    "aria-pressed",
    String(!filmstripCollapsed),
  );
  // The handle says which way it will move: a pill to shut the dock, a tab with
  // the page number to pull it back up.
  const shutter = $("#filmShutter");
  if (shutter) {
    shutter.setAttribute("aria-expanded", String(!filmstripCollapsed));
    shutter.setAttribute(
      "aria-label",
      filmstripCollapsed ? "Show page thumbnails" : "Hide page thumbnails",
    );
    updateShutterLabel();
  }
  if (persist)
    store
      .put("settings", filmstripCollapsed, "filmstripCollapsed")
      .catch(() => {});
  if (!filmstripCollapsed) {
    // A hidden strip measures zero; opening it is the moment to learn the real
    // pitch, put the spacers back and centre the page again.
    requestAnimationFrame(() => {
      measureFilmMetrics();
      applyFilmSpacers();
      centerFilmOnPage();
    });
  }
}
/**
 * Margins on or off. A scan's white border is not part of the book, and on a
 * phone it is most of the screen; this makes the text the page.
 */
async function setTrimMargins(on) {
  trimMargins = !!on;
  document.body.classList.toggle("trim-margins", trimMargins);
  await store.put("settings", trimMargins, "trimMargins").catch(() => {});
  if (pdf) {
    clearPageCache();
    dropComposites();
    // The strip's slots hold rasters of the untrimmed page at the untrimmed
    // scale, so they have to be built again rather than repainted.
    if (isScrollMode()) destroyScrollStack();
    await render().catch(() => {});
  }
}
/** Re-measure after the shutter moves: the page it reveals is a new size. */
function wireShutter() {
  const shutter = $("#filmShutter");
  if (!shutter) return;
  shutter.addEventListener("click", () => {
    setFilmstripCollapsed(!filmstripCollapsed);
    refitAfterShutter();
  });
  // A finger on the handle may also pull it: down to shut, up to open. The
  // dock must not start a page drag underneath it.
  let pull = null;
  shutter.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    pull = { id: e.pointerId, y: e.clientY, at: Date.now(), moved: false };
  });
  shutter.addEventListener("pointermove", (e) => {
    if (!pull || e.pointerId !== pull.id) return;
    if (Math.abs(e.clientY - pull.y) > 10) pull.moved = true;
  });
  shutter.addEventListener("pointerup", (e) => {
    const press = pull;
    pull = null;
    if (!press || press.id !== e.pointerId || !press.moved) return;
    const dy = e.clientY - press.y;
    if (Math.abs(dy) < 24) return;
    const shut = dy > 0;
    if (shut === filmstripCollapsed) return;
    setFilmstripCollapsed(shut);
    refitAfterShutter();
  });
  shutter.addEventListener("pointercancel", () => {
    pull = null;
  });
}
function refitAfterShutter() {
  clearPageCache();
  dropComposites();
  render().catch(fail);
  setTimeout(() => {
    clearPageCache();
    render().catch(fail);
  }, 120);
}
/**
 * How many thumbnails the strip builds at once.
 *
 * One button per page is fine for a book; on an 8,000-page one it was 40,000
 * DOM nodes built synchronously in the middle of opening the book, which is the
 * three-second freeze the reader saw. Above this many pages the strip becomes a
 * window that follows the reader.
 */
const FILM_WINDOW = 160;
const FILM_WINDOW_MAX_BOOK = 200;
// How close the scrolled centre may come to the edge of the mounted window
// before it is shifted. Coarse enough that a fling shifts a handful of times,
// fine enough that a thumbnail is always mounted before it is needed.
const FILM_EDGE = 35;
let filmWindow = { start: 1, end: 0 };
let filmMetrics = { width: 55, gap: 16, pitch: 71 };
let filmScrolledAt = 0;
let filmScrollFrame = 0;

/** The pages the strip should hold, centred on `center`. */
function filmRange(center = page) {
  const total = pdf?.numPages || 0;
  if (!total) return { start: 1, end: 0 };
  if (total <= FILM_WINDOW_MAX_BOOK) return { start: 1, end: total };
  const half = Math.floor(FILM_WINDOW / 2);
  const start = Math.max(1, Math.min(center - half, total - FILM_WINDOW + 1));
  return { start, end: Math.min(total, start + FILM_WINDOW - 1) };
}
/**
 * The width of one button and the gap after it.
 *
 * Every page of the book sits at exactly `(k - 1) * pitch` on the strip's
 * virtual track, so the two spacer elements can stand in for the pages that are
 * not mounted and the scrollbar tells the truth about the whole book.
 */
function measureFilmMetrics(strip = $("#filmstrip")) {
  if (!strip) return filmMetrics;
  const thumb = strip.querySelector(".thumb");
  const style = getComputedStyle(strip);
  const gap = parseFloat(style.columnGap || style.gap || "16") || 0;
  const width = thumb?.offsetWidth || 0;
  if (width > 0) filmMetrics = { width, gap, pitch: width + gap };
  // A hidden strip measures zero; a hidden strip still needs a pitch, so the
  // last good one (or the CSS breakpoint's) is kept.
  else if (!filmMetrics.pitch)
    filmMetrics = { width: 55, gap: 16, pitch: 55 + 16 };
  return filmMetrics;
}
function filmSpacers(strip) {
  return {
    left: strip.querySelector(".film-spacer-left"),
    right: strip.querySelector(".film-spacer-right"),
  };
}
/** Put the two spacers back to the widths that place page k at (k-1)·pitch. */
function applyFilmSpacers(strip = $("#filmstrip")) {
  if (!strip) return;
  const total = pdf?.numPages || 0;
  const { gap, pitch } = measureFilmMetrics(strip);
  const { start, end } = filmWindow;
  const { left, right } = filmSpacers(strip);
  if (left) {
    const span = start > 1 ? Math.max(0, (start - 1) * pitch - gap) : 0;
    left.hidden = !(start > 1);
    left.style.width = `${span}px`;
  }
  if (right) {
    const span =
      end > 0 && end < total ? Math.max(0, (total - end) * pitch - gap) : 0;
    right.hidden = !(end > 0 && end < total);
    right.style.width = `${span}px`;
  }
}
function thumbMarkup(n) {
  return `<button class="thumb ${n === page ? "selected" : ""}" data-page="${n}" aria-label="Page ${n}"><div class="thumb-paper"><img alt="" loading="lazy"><span class="thumb-mark"></span></div><span class="thumb-number">${String(n).padStart(2, "0")}</span></button>`;
}
function thumbNode(n) {
  const holder = document.createElement("div");
  holder.innerHTML = thumbMarkup(n);
  const el = holder.firstElementChild;
  const url = thumbs.get(n);
  const img = el.querySelector("img");
  if (url && img) img.src = url;
  filmObserver?.observe(el);
  return el;
}
/** A thumbnail already in the cache goes straight back onto a rebuilt strip. */
function restoreThumb(n) {
  const url = thumbs.get(n);
  if (!url) return;
  const img = $(`#filmstrip .thumb[data-page="${n}"] img`);
  if (img) img.src = url;
}
function observeFilmThumbs(strip) {
  if (!filmObserver)
    filmObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) {
            queueThumbnail(+e.target.dataset.page);
            filmObserver.unobserve(e.target);
          }
      },
      { root: strip, rootMargin: "100px" },
    );
  for (const el of strip.querySelectorAll(".thumb")) {
    filmObserver.observe(el);
    restoreThumb(+el.dataset.page);
  }
}
function buildFilm() {
  if (!pdf) return;
  // A shut shutter stays shut across books and restarts.
  setFilmstripCollapsed(filmstripCollapsed, { persist: false });
  filmObserver?.disconnect();
  filmObserver = null;
  const { start, end } = filmRange(page);
  filmWindow = { start, end };
  const strip = $("#filmstrip");
  const html = ['<div class="film-spacer film-spacer-left" hidden></div>'];
  for (let n = start; n <= end; n += 1) html.push(thumbMarkup(n));
  html.push('<div class="film-spacer film-spacer-right" hidden></div>');
  strip.innerHTML = html.join("");
  measureFilmMetrics(strip);
  applyFilmSpacers(strip);
  observeFilmThumbs(strip);
  updateFilmMarkers();
  centerFilmOnPage();
}
/**
 * Shift the mounted window so `center` is inside it, without touching the
 * scroll position.
 *
 * The old strip rebuilt itself around the current page and re-centred, so
 * dragging it past the 80th mounted page hit a wall: there was nothing behind
 * it and nothing ahead of it. The spacers keep the track's geometry true, and
 * this only adds or removes the handful of buttons at the edges that changed —
 * which is what lets a fling keep its momentum and its thumbnails.
 */
function updateFilmWindow(center, { force = false } = {}) {
  const strip = $("#filmstrip");
  if (!strip || !pdf) return false;
  const total = pdf.numPages;
  const next = filmRange(center);
  if (!next.end) return false;
  const { start, end } = filmWindow;
  if (!force && next.start === start && next.end === end) return false;
  measureFilmMetrics(strip);
  const { left } = filmSpacers(strip);
  const at = (n) => strip.querySelector(`.thumb[data-page="${n}"]`);
  const overlaps =
    next.start <= end && next.end >= start && end > 0 && start > 0;
  if (!overlaps) {
    // A jump from page 4 to page 900: one batch, then re-centre.
    for (const el of strip.querySelectorAll(".thumb")) el.remove();
    const frag = document.createDocumentFragment();
    for (let n = next.start; n <= next.end; n += 1) frag.append(thumbNode(n));
    if (left) left.after(frag);
    else strip.append(frag);
  } else {
    // Trailing edge first, then the leading edge: the buttons that stay keep
    // their identity, their image and their marks (and the fling keeps its
    // momentum, because nothing under the finger was replaced).
    for (let n = start; n < next.start; n += 1) at(n)?.remove();
    for (let n = next.end + 1; n <= end; n += 1) at(n)?.remove();
    if (next.start < start) {
      const frag = document.createDocumentFragment();
      for (let n = next.start; n < start; n += 1) frag.append(thumbNode(n));
      const first = strip.querySelector(".thumb");
      if (first) first.before(frag);
      else if (left) left.after(frag);
      else strip.append(frag);
    }
    if (next.end > end) {
      const frag = document.createDocumentFragment();
      for (let n = end + 1; n <= next.end; n += 1) frag.append(thumbNode(n));
      const { right } = filmSpacers(strip);
      if (right) right.before(frag);
      else strip.append(frag);
    }
  }
  filmWindow = { start: next.start, end: next.end };
  applyFilmSpacers(strip);
  if (!overlaps) {
    observeFilmThumbs(strip);
    updateFilmMarkers();
    markFilmSelected();
  }
  return true;
}
/** The page under the middle of the strip, from its own scroll offset. */
function filmCentrePage(strip = $("#filmstrip")) {
  const total = pdf?.numPages || 0;
  if (!strip || !total) return page;
  const { pitch } = measureFilmMetrics(strip);
  const raw =
    (strip.scrollLeft + strip.clientWidth / 2) / Math.max(1, pitch) + 1;
  return Math.max(1, Math.min(total, Math.round(raw)));
}
/**
 * Follow a scroll of the strip itself: move the mounted window when the reader
 * nears one of its edges, and never re-centre under their finger.
 */
function onFilmScroll() {
  filmScrolledAt = Date.now();
  if (filmScrollFrame) return;
  filmScrollFrame = requestAnimationFrame(() => {
    filmScrollFrame = 0;
    const strip = $("#filmstrip");
    if (!strip || !pdf) return;
    filmScrolledAt = Date.now();
    const total = pdf.numPages;
    if (total <= FILM_WINDOW_MAX_BOOK) return;
    const centre = filmCentrePage(strip);
    const { start, end } = filmWindow;
    const nearStart = start > 1 && centre - start <= FILM_EDGE;
    const nearEnd = end < total && end - centre <= FILM_EDGE;
    if (nearStart || nearEnd || centre < start || centre > end) {
      // Every page keeps its own offset on the track, so restoring the numeric
      // scroll position after the window moves is exact — and it is what stops
      // a long jump (a batch replacement) from throwing the reader back to the
      // start of the strip.
      const anchor = strip.scrollLeft;
      updateFilmWindow(centre);
      if (Math.abs(strip.scrollLeft - anchor) > 2) strip.scrollLeft = anchor;
      queueThumbnail(filmCentrePage(strip));
    }
  });
}
$("#filmstrip").addEventListener("scroll", onFilmScroll, { passive: true });
/**
 * Mark exactly the page being read, keeping it inside the mounted window.
 *
 * Doing this with `$$(".thumb").forEach` on every turn is what made an
 * 8,000-page book stutter: the strip holds at most FILM_WINDOW buttons now, and
 * only the previous and the current one are touched.
 */
let filmSyncedPage = 0;
function syncFilmSelection() {
  if (!pdf) return;
  const strip = $("#filmstrip");
  if (!strip) return;
  // Nothing about the selection changed, and the reader is moving the strip:
  // rebuilding it here would clamp the scroll position back to the top.
  if (page === filmSyncedPage && Date.now() - filmScrolledAt < 1200) {
    // The strip moved under the reader; the page did not. Only the mark has to
    // be right, and rebuilding the window here would clamp the scroll back.
    markFilmSelected();
    return;
  }
  const pageChanged = page !== filmSyncedPage;
  filmSyncedPage = page;
  const total = pdf.numPages;
  if (page < filmWindow.start || page > filmWindow.end) {
    if (total > FILM_WINDOW_MAX_BOOK && filmWindow.end > 0) {
      updateFilmWindow(page, { force: true });
      if (page < filmWindow.start || page > filmWindow.end) {
        buildFilm();
        return;
      }
    } else {
      buildFilm();
      return;
    }
  }
  if (
    total > FILM_WINDOW_MAX_BOOK &&
    ((filmWindow.start > 1 && page - filmWindow.start <= 15) ||
      (filmWindow.end < total && filmWindow.end - page <= 15))
  )
    updateFilmWindow(page);
  if (!markFilmSelected()) {
    buildFilm();
    return;
  }
  // A page turn is a request to see that page, even if the reader was flinging
  // the strip a moment ago (a jump rebuilds the window, and the browser clamps
  // the scroll to zero while the old buttons are gone).
  if (pageChanged) centerFilmOnPage("auto", { force: true });
  // Anything else (a theme change, a bookmark) only re-centres an idle strip.
  else if (Date.now() - filmScrolledAt > 900) centerFilmOnPage();
}
/** The collapsed shutter's tab says where the reader is. */
function updateShutterLabel() {
  const label = $("#filmShutter .film-shutter-label");
  if (!label) return;
  label.textContent =
    filmstripCollapsed && pdf ? `${page} / ${pdf.numPages}` : "";
}
/** Exactly one thumbnail carries the mark, whichever path rebuilt the strip. */
function markFilmSelected() {
  const strip = $("#filmstrip");
  if (!strip) return false;
  const next = strip.querySelector(`.thumb[data-page="${page}"]`);
  if (!next) return false;
  for (const el of strip.querySelectorAll(".thumb.selected"))
    if (el !== next) el.classList.remove("selected");
  if (!next.classList.contains("selected")) next.classList.add("selected");
  return true;
}
function updateFilmMarkers() {
  const strip = $("#filmstrip");
  if (!strip) return;
  for (const el of strip.querySelectorAll(".thumb")) {
    const n = +el.dataset.page;
    const mark = el.querySelector(".thumb-mark");
    if (!mark) continue;
    mark.textContent = state.paperclips.some((c) => c.page === n)
      ? "●"
      : state.textHighlights?.[n]?.length
        ? "✦"
        : "";
  }
}
// One listener for every thumbnail the strip will ever build: the old code
// closed a `go(n)` over each button, which on a long book meant thousands of
// handlers and a frame of work per rebuild.
$("#filmstrip").addEventListener("click", (event) => {
  const thumb = event.target.closest?.(".thumb[data-page]");
  if (!thumb) return;
  const n = Number(thumb.dataset.page);
  if (Number.isFinite(n) && n > 0) go(n).catch(fail);
});
const pageAudio = new PageTurnAudio({
  url: pageTurnSoundUrl,
  onError: () => {
    toast(
      "Page audio is unavailable. Tap the speaker to retry; reading still works.",
    );
  },
});
pageAudio.preload();
function updateSoundButton() {
  const button = $("#sound"),
    label = muted
      ? "Unmute recorded page-turn sound"
      : "Mute recorded page-turn sound";
  button.innerHTML = icon(muted ? "volume-x" : "volume-2");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(muted));
  refreshIcons();
}
function unlockPageAudio(e) {
  if (e.isTrusted) pageAudio.unlock();
}
document.addEventListener("pointerdown", unlockPageAudio, {
  capture: true,
  passive: true,
});
document.addEventListener("keydown", unlockPageAudio, { capture: true });
function dialog(title, body, actions = "") {
  const d = $("#dialog");
  $("#resumeDialog").hidden = true;
  if (d.open) d.close();
  d.innerHTML = `<div class="dialog-head"><div><span class="eyebrow">FLIPVAULT PRO</span><h2>${title}</h2></div><div class="dialog-window-actions"><button id="minimizeDialog" class="icon-btn" aria-label="Minimize dialog" title="Minimize">${icon("minus")}</button><button id="closeDialog" class="icon-btn" aria-label="Close dialog" title="Close">${icon("x")}</button></div></div><div class="dialog-body">${body}</div>${actions ? `<div class="dialog-actions">${actions}</div>` : ""}`;
  d.showModal();
  $("#closeDialog").onclick = () => {
    $("#resumeDialog").hidden = true;
    d.close();
  };
  $("#minimizeDialog").onclick = () => {
    d.close();
    $("#resumeDialog").hidden = false;
  };
  refreshIcons();
  return d;
}
function confirmDialog(title, body, fn) {
  const d = dialog(
    title,
    `<p>${body}</p>`,
    `<button id="cancelAction" class="secondary">Keep reading</button><button id="confirmAction" class="primary danger">Clear highlights</button>`,
  );
  $("#cancelAction").onclick = () => d.close();
  $("#confirmAction").onclick = () => {
    fn();
    d.close();
  };
}
function editClip(clip, context = {}) {
  // Clips belong to a book: on the shelf there is no state to write them to.
  if (!state) return;
  const editing = !!clip;
  const commentMode = !editing && context.isComment;
  const c = clip || {
    id: crypto.randomUUID(),
    page: context.page || page,
    edge: commentMode ? "right" : "top",
    position: context.position ?? 0.78,
    color: clipColor,
    note: "",
    quote: context.quote?.slice(0, 5000) || "",
  };
  const quotePreview = c.quote
    ? `<blockquote class="selected-quote">“${esc(c.quote.slice(0, 500))}${c.quote.length > 500 ? "…" : ""}”</blockquote>`
    : "";
  const d = dialog(
    commentMode
      ? "Add a comment"
      : editing
        ? "A note worth keeping."
        : "Mark a little moment.",
    `${quotePreview}<p class="muted">${commentMode ? `Comment on the selected passage on page ${c.page}.` : `A physical bookmark for page ${c.page}. Drag it along the page edge to find its perfect place.`}</p><label class="field-label">CLIP FINISH</label><div class="clip-palette">${[
      ["#b9c6ce", "Silver"],
      ["#d1ac58", "Gold"],
      ["#c64d54", "Crimson"],
      ["#4d79c6", "Royal blue"],
      ["#44886d", "Emerald"],
      ["#9676bd", "Violet"],
    ]
      .map(
        ([color, name]) =>
          `<button data-clip-color="${color}" class="clip-choice ${c.color === color ? "chosen" : ""}" title="${name}">${clipSVG(color)}<span>${name}</span></button>`,
      )
      .join(
        "",
      )}</div><label class="field-label" for="clipEdge">PAGE EDGE</label><select id="clipEdge" class="full-input"><option value="top">Top edge</option><option value="right">Right outer edge</option><option value="bottom">Bottom edge</option></select><label class="field-label" for="clipNote">${commentMode ? "COMMENT" : "LABEL / NOTE"}</label><textarea id="clipNote" rows="3" maxlength="1000" placeholder="${commentMode ? "Write a comment on this passage…" : "A thought, a quote, something to come back to…"}">${esc(c.note)}</textarea>`,
    ` ${editing ? '<button id="deleteClip" class="secondary danger">Remove clip</button>' : ""}<button id="saveClip" class="primary">${editing ? "Save note" : commentMode ? "Save comment" : "Attach paperclip"}</button>`,
  );
  $("#clipEdge").value = c.edge;
  let color = c.color;
  $$("[data-clip-color]").forEach(
    (el) =>
      (el.onclick = () => {
        color = el.dataset.clipColor;
        $$("[data-clip-color]").forEach((e) =>
          e.classList.toggle("chosen", e === el),
        );
      }),
  );
  $("#saveClip").onclick = () => {
    const note = $("#clipNote").value.trim();
    if (commentMode && !note) {
      toast("Write a comment before saving it.");
      return;
    }
    Object.assign(c, {
      color,
      edge: $("#clipEdge").value,
      note,
      quote: c.quote || "",
    });
    clipColor = color;
    if (!editing) state.paperclips.push(c);
    d.close();
    renderPageClips($("#uiLayer"), page);
    renderTabs();
    updateFilmMarkers();
    scheduleSave();
    toast(
      editing
        ? "Note saved."
        : commentMode
          ? "Comment saved with its passage."
          : "A little moment, saved.",
    );
  };
  if (editing)
    $("#deleteClip").onclick = () => {
      state.paperclips = state.paperclips.filter((x) => x.id !== c.id);
      d.close();
      renderPageClips($("#uiLayer"), page);
      renderTabs();
      updateFilmMarkers();
      scheduleSave();
    };
}
function openDrawer(title, subtitle, body) {
  $("#drawer").innerHTML =
    `<div class="drawer-head"><div><span class="eyebrow">YOUR PERSONAL SPACE</span><h2>${title}</h2><p>${subtitle}</p></div><div class="drawer-actions"><button id="minimizeDrawer" class="icon-btn" aria-label="Minimize panel">${icon("minus")}</button>${btn("closeDrawer", "x", "Close panel")}</div></div><div class="drawer-content">${body}</div>`;
  $("#drawer").hidden = false;
  $("#drawerBackdrop").hidden = false;
  $("#resumeDrawer").hidden = true;
  $("#closeDrawer").onclick = closeDrawer;
  $("#minimizeDrawer").onclick = () => {
    $("#drawer").hidden = true;
    $("#drawerBackdrop").hidden = true;
    $("#resumeDrawer").hidden = false;
  };
  refreshIcons();
}
function closeDrawer() {
  $("#drawer").hidden = true;
  $("#drawerBackdrop").hidden = true;
  $("#resumeDrawer").hidden = true;
  searchToken++;
}
async function tutorialSeenFlag() {
  try {
    if (localStorage.getItem("flipvault.tutorialSeen") === "1") return true;
  } catch {
    /* private mode: fall back to IndexedDB only */
  }
  return !!(await store.get("settings", "tutorialSeen"));
}

async function markTutorialSeen() {
  try {
    localStorage.setItem("flipvault.tutorialSeen", "1");
  } catch {
    /* ignore */
  }
  await store.put("settings", true, "tutorialSeen").catch(() => {});
}

function bookCard(book, stateForBook, currentHash) {
  const total = book.pageCount || 1;
  const lastPage = Math.max(1, Math.min(total, stateForBook?.lastPage || 1));
  // Page one is the first page, not eight percent of the book. An unstarted
  // book reads as unstarted.
  const progress = lastPage <= 1 ? 0 : Math.round((lastPage / total) * 100);
  return `<article class="home-book${book.pdfHash === currentHash ? " current" : ""}" data-hash="${book.pdfHash}"><button class="home-book-open" data-open="${book.pdfHash}" aria-label="Open ${esc(book.title)}"><span class="home-book-cover"><img src="${book.cover}" alt="" loading="lazy"><span class="home-book-ring"></span></span><span class="home-book-body"><strong>${esc(book.title)}</strong><small title="${sources.keepsCopy(book.source) ? "A copy lives inside FlipVault" : `${esc(book.source?.name || book.sourceName || "The original file")} · read in place, nothing duplicated`}">${total} pages · ${sources.keepsCopy(book.source) ? `${Math.round((book.fileSize || 0) / 1024)} KB in the vault` : "linked · 0 KB copied"}</small><span class="home-progress"><span style="width:${progress}%"></span></span><small class="home-progress-label">${book.pdfHash === currentHash ? "Reading now" : lastPage > 1 ? `Page ${lastPage} of ${total} · ${progress}%` : "Not started"}</small></span></button><button class="home-book-remove" data-remove="${book.pdfHash}" aria-label="Remove ${esc(book.title)}" title="Remove from this device">${icon("trash-2")}</button></article>`;
}

async function renderHome() {
  const books = await store.all("pdfFiles");
  const states = await store.all("readingState");
  const stateFor = (hash) => states.find((s) => s.pdfHash === hash);
  const ordered = [...books].sort(
    (a, b) =>
      (stateFor(b.pdfHash)?.lastOpenedTimestamp || b.importedAt || 0) -
      (stateFor(a.pdfHash)?.lastOpenedTimestamp || a.importedAt || 0),
  );
  $("#homeCount").textContent = books.length
    ? `${books.length} book${books.length === 1 ? "" : "s"} on this device`
    : "No books yet";
  const recent = ordered[0];
  const recentState = recent ? stateFor(recent.pdfHash) : null;
  const continueCard = $("#homeContinue");
  if (recent) {
    const total = recent.pageCount || 1;
    const lastPage = Math.max(1, Math.min(total, recentState?.lastPage || 1));
    const progress = lastPage <= 1 ? 0 : Math.round((lastPage / total) * 100);
    continueCard.hidden = false;
    continueCard.innerHTML = `<div class="continue-cover"><img src="${recent.cover}" alt=""></div><div class="continue-copy"><span class="eyebrow">${lastPage > 1 ? "PICK UP WHERE YOU LEFT OFF" : "START YOUR NEXT BOOK"}</span><h2>${esc(recent.title)}</h2><p>${lastPage > 1 ? `Page ${lastPage} of ${total} · ${progress}% read` : `${total} pages, waiting for you`}</p><span class="home-progress"><span style="width:${progress}%"></span></span></div><button id="homeContinueButton" class="primary">${lastPage > 1 ? "Continue reading" : "Start reading"}</button>`;
    $("#homeContinueButton").onclick = run(async () => {
      const b = await store.get("pdfFiles", recent.pdfHash);
      if (b) await openBook(b);
    });
  } else {
    continueCard.hidden = true;
    continueCard.replaceChildren();
  }
  $("#homeGrid").innerHTML = ordered.length
    ? ordered
        .map((b) => bookCard(b, stateFor(b.pdfHash), book?.pdfHash))
        .join("")
    : `<button id="homeEmptyAdd" class="home-empty">${icon("plus")}<strong>Add your first book</strong><span>PDF, EPUB, MOBI/AZW, CBZ/CBR, DjVu, TXT or HTML — imported on this device.</span></button>`;
  $("#homeEmptyAdd")?.addEventListener("click", startBookImport);
  $$("[data-open]").forEach(
    (el) =>
      (el.onclick = run(async () => {
        const b = await store.get("pdfFiles", el.dataset.open);
        if (b) await openBook(b);
      })),
  );
  $$("[data-remove]").forEach(
    (el) =>
      (el.onclick = run(async (event) => {
        event.stopPropagation();
        const hash = el.dataset.remove;
        const target = books.find((b) => b.pdfHash === hash);
        // On the shelf the last book you read is not "being read": it is a card
        // like any other, and refusing to remove it left no way to clear the
        // device from the screen that lists it.
        const onShelf = document.body.classList.contains("at-home");
        if (book?.pdfHash === hash && !onShelf) {
          toast(
            "You are reading this book. Open another one before removing it.",
          );
          return;
        }
        if (
          !confirm(
            `Remove “${target?.title || "this book"}” from this device? Saved notes are kept for a re-import.`,
          )
        )
          return;
        if (book?.pdfHash === hash) {
          // Release the document before its file goes away.
          clearTimeout(prefetchTimer);
          thumbQueue.length = 0;
          clearPageCache();
          dropComposites();
          thumbs.clear();
          textCache.clear();
          await retireDocument();
          pdf = null;
          book = null;
          state = null;
          ready = false;
          rememberReader(null);
        }
        await sources.forgetSource(hash);
        await store.remove("pdfFiles", hash);
        await renderHome();
        toast("Book removed from this device.");
      })),
  );
  refreshIcons();
}

function rememberReader(hash) {
  try {
    if (hash) sessionStorage.setItem("flipvault.readingSession", hash);
    else sessionStorage.removeItem("flipvault.readingSession");
  } catch {
    /* private mode: no session memory, the library is still fine */
  }
}

function rememberReaderHash() {
  try {
    return sessionStorage.getItem("flipvault.readingSession");
  } catch {
    return null;
  }
}

async function showHome() {
  // Leaving the reader is an open in its own right: a tap on a book while the
  // shelf is arriving must win, and this teardown must not then undress it.
  const token = ++openToken;
  // Clear the session marker before anything is awaited: the shelf is on
  // screen the moment `.at-home` appears, and a WebView that reloads at that
  // instant must not resume the book the reader has just left.
  rememberReader(null);
  if (state) await save().catch(() => {});
  if (token !== openToken) return;
  // Leaving the reader frees its bitmaps, its queue and — the part that made
  // every tap on the shelf dead — its document.
  clearTimeout(prefetchTimer);
  thumbQueue.length = 0;
  textCache.clear();
  thumbs.clear();
  thumbRetries.clear();
  clearPageCache();
  dropComposites();
  renderToken += 1;
  searchToken += 1;
  turning = false;
  pendingNav = null;
  gesture = null;
  curl.cancel();
  await retireDocument();
  if (token !== openToken) return;
  pdf = null;
  book = null;
  state = null;
  ready = false;
  clearStageSurfaces();
  destroyScrollStack();
  clearTimeout(scrollHudTimer);
  scrollHudTimer = 0;
  setRailActive("library");
  document.body.classList.add("at-home");
  document.body.classList.remove(
    "focus-mode",
    "focus-filmstrip",
    "scroll-layout",
    "scroll-hud-open",
    "scroll-thumbs-open",
  );
  delete document.body.dataset.strip;
  clearSelection();
  closeToc();
  closeReaderTools();
  updateTocButton();
  $("#reference").hidden = true;
  $("#resumeReference").hidden = true;
  $("#bookTitle").textContent = "Welcome";
  document.title = "FlipVault Pro";
  closeDrawer();
  closeSearch();
  clearSelection();
  // Menus that hang off reader controls: on the shelf they point at nothing
  // and steal the first tap of whatever the reader does next.
  $("#popover").hidden = true;
  $("#resumePopover").hidden = true;
  $("#resumeDialog").hidden = true;
  await renderHome();
  wakeHUD();
  // The failed open that sent us here bumped openToken by way of this very
  // call, so openBook's `finally` no longer owns the veil. Without this the
  // fixed, full-screen veil stayed over the shelf for ever.
  if (token === openToken) hideVeil();
}

async function openLastBook() {
  if (book) {
    document.body.classList.remove("at-home");
    await render();
    return;
  }
  const books = await store.all("pdfFiles");
  const states = await store.all("readingState");
  const ranked = [...books].sort(
    (a, b) =>
      (states.find((s) => s.pdfHash === b.pdfHash)?.lastOpenedTimestamp || 0) -
      (states.find((s) => s.pdfHash === a.pdfHash)?.lastOpenedTimestamp || 0),
  );
  if (!ranked.length) {
    toast("Add a book first — your library is empty.");
    return;
  }
  await openBook(ranked[0]);
}

function showClips() {
  // The rail is on screen while the shelf is, and there is no book to have kept
  // paperclips or highlights in yet.
  if (!state || !book) {
    toast("Open a book first — your notes live on its pages.");
    return;
  }
  const clips = [...state.paperclips].sort((a, b) => a.page - b.page);
  const highlights = Object.entries(state.textHighlights || {})
    .filter(([, items]) => items.length)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  openDrawer(
    "Little things, kept.",
    "Your paperclips, notes & highlighted passages.",
    `<div class="drawer-stat"><strong>${clips.length}</strong><span>paperclips</span><strong>${highlights.reduce((total, [, items]) => total + items.length, 0)}</strong><span>highlights</span></div><button id="drawerAddClip" class="secondary full">${icon("plus")} Clip this page</button><div class="notes-list">${
      clips
        .map(
          (c) =>
            `<button class="note-card" data-clip="${c.id}"><span class="note-clip">${clipSVG(c.color)}</span><div><small>PAGE ${c.page} · ${c.edge.toUpperCase()} EDGE</small><strong>${esc(c.note || "An important page")}</strong>${c.quote ? `<small class="quote-preview">“${esc(c.quote.slice(0, 110))}${c.quote.length > 110 ? "…" : ""}”</small>` : ""}</div>${icon("arrow-up-right")}</button>`,
        )
        .join("") ||
      '<div class="empty-state">No paperclips yet.<br>Keep a thought. Mark a discovery.</div>'
    }</div><h3 class="section-title">Highlighted passages</h3><div class="notes-list">${
      highlights
        .map(([n, items]) =>
          items
            .map(
              (item) =>
                `<button class="note-card" data-page="${n}" data-highlight="${item.id}"><span class="marker-dot" style="background:${item.color}"></span><div><small>PAGE ${n}</small><strong>“${esc(item.text.slice(0, 120))}${item.text.length > 120 ? "…" : ""}”</strong></div>${icon("arrow-up-right")}</button>`,
            )
            .join(""),
        )
        .join("") ||
      '<p class="muted">Select text on a page, then tap Highlight to keep a passage here.</p>'
    }</div>`,
  );
  $("#drawerAddClip").onclick = () => editClip();
  $$("[data-clip]").forEach(
    (el) =>
      (el.onclick = async () => {
        const c = state.paperclips.find((c) => c.id === el.dataset.clip);
        await go(c.page);
        editClip(c);
      }),
  );
  $$(".note-card[data-page]").forEach(
    (el) => (el.onclick = () => go(+el.dataset.page)),
  );
  refreshIcons();
}
function showSearch() {
  if (!pdf || !book) {
    toast("Open a book first, then search inside it.");
    return;
  }
  const bar = $("#readerSearch");
  bar.hidden = false;
  document.body.classList.add("search-open");
  closeSelectionMenus();
  const input = $("#searchInput");
  input.focus();
  input.select();
  if (searchQuery) input.value = searchQuery;
}
function closeSearch() {
  searchToken++;
  searchQuery = "";
  searchHits = [];
  activeSearchHit = -1;
  $("#readerSearch").hidden = true;
  document.body.classList.remove("search-open");
  $("#searchInput").value = "";
  $("#searchStatus").textContent = "0 of 0";
  $("#previousSearchHit").disabled = true;
  $("#nextSearchHit").disabled = true;
  $("#selectSearchHit").disabled = true;
  clearSearchHighlights();
}
async function pageText(n) {
  if (!textCache.has(n)) {
    const chapter = await withTimeout(pdf.getPage(n), PAGE_TIMEOUT);
    if (!chapter.ok) throw new PdfStalled(`text ${n}`);
    const text = await withTimeout(
      chapter.value.getTextContent(),
      PAGE_TIMEOUT,
    );
    if (!text.ok) throw text.error || new PdfStalled(`text ${n}`);
    const content = text.value;
    // The canonical string is all the reader ever asks for again; the PDF.js
    // item array (one object per glyph run) was kept for every page and cost
    // more than the text it described.
    textCache.set(n, canonicalPageText(content.items));
    if (!cache.has(n) && pdf) {
      // Searching a long book decodes page after page; the text is what stays.
      try {
        (await withTimeout(chapter.value.cleanup?.(), PAGE_TIMEOUT)).ok;
      } catch {
        /* already released */
      }
    }
  }
  return textCache.get(n);
}
async function ensureCurrentTextLayer() {
  const layer = $("#textLayer");
  if (Number(layer.dataset.page) !== page || !layer.childNodes.length) {
    const entry = await getPageCanvas(page);
    if (entry) await renderTextLayer(page, entry, layer);
  }
  return layer;
}
async function navigateSearchHit(index) {
  if (!searchHits.length) return;
  activeSearchHit = (index + searchHits.length) % searchHits.length;
  const hit = searchHits[activeSearchHit];
  $("#searchStatus").textContent =
    `${activeSearchHit + 1} of ${searchHits.length}`;
  $("#previousSearchHit").disabled = false;
  $("#nextSearchHit").disabled = false;
  $("#selectSearchHit").disabled = false;
  if (hit.page !== page) await go(hit.page, false, false);
  if (hit.page !== page) return;
  await ensureCurrentTextLayer();
  paintSearchOverlay();
  // Bring the exact matched words into view, not merely the page.
  const current = $("#searchLayer .search-rect.current");
  if (current) {
    const rect = current.getBoundingClientRect();
    const viewport = $("#bookViewport").getBoundingClientRect();
    if (rect.top < viewport.top + 90 || rect.bottom > viewport.bottom - 24)
      current.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}
async function selectSearchHit() {
  const index = activeSearchHit;
  const hit = searchHits[index];
  if (!hit) return;
  if (hit.page !== page) await navigateSearchHit(index);
  if (hit.page !== page) return;
  const query = searchQuery;
  const occurrenceOnPage = searchHits
    .slice(0, index)
    .filter((match) => match.page === hit.page).length;
  const ranges = rangesForTextMatches($("#textLayer"), query);
  const match = ranges[occurrenceOnPage] || ranges[0];
  closeSearch();
  if (!match?.range) {
    toast("This match cannot be selected as text in this document.");
    return;
  }
  selectionRange = match.range;
  paintSelection();
  updateSelectionActions();
}
async function searchBook(query) {
  if (!pdf) return;
  const token = ++searchToken;
  searchQuery = query;
  searchHits = [];
  activeSearchHit = -1;
  clearSearchHighlights();
  if (!query) {
    $("#searchStatus").textContent = "0 of 0";
    return;
  }

  const activePdf = pdf;
  $("#searchStatus").textContent = `Searching 0 / ${pdf.numPages}`;
  for (let n = 1; n <= pdf.numPages; n++) {
    if (token !== searchToken || activePdf !== pdf) return;
    const text = await pageText(n);
    for (const match of findTextMatches(text, query))
      searchHits.push({ page: n, ...match });
    $("#searchStatus").textContent =
      `Searching ${n} / ${pdf.numPages} · ${searchHits.length} found`;
    if (n % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (token !== searchToken || activePdf !== pdf) return;
  if (!searchHits.length) {
    $("#searchStatus").textContent = "0 of 0 · No matches";
    $("#previousSearchHit").disabled = true;
    $("#nextSearchHit").disabled = true;
    return;
  }
  await navigateSearchHit(0);
}

let searchInputTimer;
$("#searchInput").oninput = () => {
  clearTimeout(searchInputTimer);
  searchToken++;
  searchQuery = $("#searchInput").value.trim();
  searchHits = [];
  activeSearchHit = -1;
  $("#searchStatus").textContent = searchQuery ? "Searching…" : "0 of 0";
  $("#previousSearchHit").disabled = true;
  $("#nextSearchHit").disabled = true;
  $("#selectSearchHit").disabled = true;
  clearSearchHighlights();
  searchInputTimer = setTimeout(() => searchBook(searchQuery).catch(fail), 160);
};
$("#searchInput").onkeydown = (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    navigateSearchHit(activeSearchHit + (event.shiftKey ? -1 : 1)).catch(fail);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeSearch();
  }
};
$("#focusSearch").onclick = showSearch;
$("#closeSearch").onclick = closeSearch;
$("#previousSearchHit").onclick = () =>
  navigateSearchHit(activeSearchHit - 1).catch(fail);
$("#nextSearchHit").onclick = () =>
  navigateSearchHit(activeSearchHit + 1).catch(fail);
$("#selectSearchHit").onclick = () => selectSearchHit().catch(fail);
function toggleMenu(id, show) {
  const pop = $("#popover");
  if (!pop.hidden && pop.dataset.owner === id) {
    pop.hidden = true;
    return;
  }
  pop.dataset.owner = id;
  show();
}
function popover(anchor, html) {
  const p = $("#popover");
  p.innerHTML = `<div class="popover-window-actions"><button id="minimizePopover" class="icon-btn" aria-label="Minimize menu" title="Minimize menu">${icon("minus")}</button></div>${html}`;
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  $("#minimizePopover").onclick = () => {
    p.hidden = true;
    $("#resumePopover").hidden = false;
  };
  $("#resumePopover").hidden = true;
  p.style.top =
    Math.max(12, Math.min(r.bottom + 10, innerHeight - p.offsetHeight - 12)) +
    "px";
  p.style.left = Math.max(12, Math.min(r.left, innerWidth - 275)) + "px";
  refreshIcons();
}
function applyBackground() {
  document.documentElement.dataset.background = background;
  const colors = {
    black: "#000000",
    charcoal: "#141414",
    forest: "#172827",
    parchment: "#29231e",
  };
  document.querySelector('meta[name="theme-color"]').content =
    colors[background];
}
// Every theme only filters the rendered page; the PDF file never changes.
const THEMES = [
  ["original", "sun", "Original paper", "The printed page, untouched."],
  ["sepia", "coffee", "Warm parchment", "Dimmed warm paper for long evenings."],
  ["cream", "moon-star", "Dark cream", "Dark, warm and soft — easy at night."],
  ["mocha", "moon", "Mocha", "Deep brown with light text."],
  ["slate", "cloud-moon", "Slate night", "Cool, low-glare charcoal."],
  ["dark", "moon", "AMOLED dark", "Pure black for OLED screens."],
  ["ink", "contrast", "E-ink contrast", "Grey, high contrast."],
];
function themeLabel() {
  return THEMES.find(([id]) => id === theme)?.[2] || "Original paper";
}
function applyTheme() {
  // A sheet already in the air carries the old paper: let it land first.
  if (curl.running) curl.cancel();
  document.documentElement.dataset.theme = theme;
  const label = $("#theme span");
  if (label) label.textContent = themeLabel();
  // A page that is already on screen keeps its own raster; only the picture
  // layer has to be redrawn for the new theme.
  refreshPreserve();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && ["cream", "mocha", "slate", "dark"].includes(theme)) {
    const tint = {
      cream: "#14100c",
      mocha: "#100d09",
      slate: "#0b0f12",
      dark: "#060b09",
    };
    meta.content = tint[theme];
  } else if (meta) applyBackground();
}
function showThemes() {
  popover(
    $("#theme"),
    `<span class="menu-label">MAKE YOURSELF COMFORTABLE</span>${THEMES.map(
      ([id, i, label, hint]) =>
        `<button data-theme="${id}" class="menu-item"><span class="menu-copy">${icon(i)}<span><strong>${label}</strong><small>${hint}</small></span></span>${theme === id ? icon("check") : ""}</button>`,
    ).join(
      "",
    )}<hr><span class="menu-label">SURROUNDINGS · THE PAGE KEEPS ITS OWN COLOUR</span><div class="background-options">${[
      ["black", "Pure black", "#000000"],
      ["charcoal", "Charcoal", "#141414"],
      ["forest", "Forest", "#172827"],
      ["parchment", "Warm brown", "#29231e"],
    ]
      .map(
        ([id, label, color]) =>
          `<button data-background="${id}" aria-pressed="${background === id}" class="background-choice"><span style="background:${color}"></span>${label}${background === id ? icon("check") : ""}</button>`,
      )
      .join(
        "",
      )}</div><button id="openBackgrounds" class="menu-item">${icon("image")}Background images…</button><label class="menu-item small"><input id="preserveImages" type="checkbox" ${preserveImages ? "checked" : ""}> Preserve images in dark &amp; tinted themes</label><label class="menu-item small"><input id="trimMargins" type="checkbox" ${trimMargins ? "checked" : ""}> Trim page margins</label>`,
  );
  $$("[data-theme]")
    .filter((el) => el.tagName === "BUTTON")
    .forEach(
      (el) =>
        (el.onclick = () => {
          theme = el.dataset.theme;
          applyTheme();
          scheduleSave();
          $("#popover").hidden = true;
        }),
    );
  $$("button[data-background]").forEach(
    (el) =>
      (el.onclick = run(async () => {
        background = el.dataset.background;
        applyBackground();
        await store.put("settings", background, "readerBackground");
        showThemes();
      })),
  );
  $("#openBackgrounds").onclick = () => {
    $("#popover").hidden = true;
    showBackgrounds();
  };
  $("#trimMargins").onchange = run(async (e) => {
    await setTrimMargins(e.target.checked);
    $("#popover").hidden = true;
  });
  $("#preserveImages").onchange = run(async (e) => {
    preserveImages = e.target.checked;
    document.body.classList.toggle("preserve-images", preserveImages);
    await store.put("settings", preserveImages, "preserveImages");
    // The switch has to show what it did, now: the page is already on screen.
    await render();
    toast(
      preserveImages
        ? "Pictures keep their own colours; the page keeps its theme."
        : "The theme now colours pictures along with the page.",
    );
  });
}
// --- reader artwork -----------------------------------------------------
// Everything a surface can show: the built-in reading rooms and desks first,
// then whatever the reader has added themselves.
function artworkPool(surface) {
  return [...builtinFor(surface), ...(artwork.images || [])];
}
/**
 * Paint the reading room.
 *
 * `pin` keeps the picture the reader just chose. Rotating on every repaint
 * meant picking a tile (or nudging the dim slider) with rotation enabled threw
 * the choice away in the same frame: the app kept the *previous* image as the
 * "don't repeat this one" hint and rolled a new one, so a tap on a tile looked
 * like a tap on nothing.
 */
function applyArtwork({ pin = false } = {}) {
  const root = document.documentElement;
  for (const surface of ["home", "reader"]) {
    const image = pickArtwork(
      artwork,
      surface,
      artworkShown[surface],
      artworkPool(surface),
      { pin },
    );
    artworkShown[surface] = image?.id || null;
    root.style.setProperty(
      `--${surface}-art`,
      image ? `url("${image.dataUrl}")` : "none",
    );
    root.dataset[surface === "home" ? "homeArt" : "readerArt"] = image
      ? "on"
      : "off";
  }
  root.style.setProperty("--art-dim", String(artwork.dim ?? 0.44));
}

// A new rotation is drawn once per launch and whenever the app comes back to
// the foreground, so "change every time I open the app" means exactly that.
function rotateArtwork() {
  if (!artwork.rotate) return;
  if (artworkPool("home").length < 2 || artworkPool("reader").length < 2)
    return;
  artworkShown = { home: artworkShown.home, reader: artworkShown.reader };
  applyArtwork();
}

async function saveArtwork({ pin = true } = {}) {
  // Anything the reader picks, uploads or clears is a decision of theirs: the
  // default room is never handed back to them again.
  artwork.userCustomized = true;
  await store.put("settings", artwork, "backgroundLibrary");
  // A reader-driven change shows what the reader asked for; only launching the
  // app (or coming back to it) draws a different picture from the rotation.
  applyArtwork({ pin });
}

function artworkTile(image, surface) {
  const active = artwork[surface] === image.id;
  return `<button class="background-tile" data-artwork="${image.id}" aria-pressed="${active}" title="${esc(image.name)}"><img alt="" src="${image.dataUrl}" loading="lazy"><span>${esc(image.name)}</span></button>`;
}

function showBackgrounds(target = "reader") {
  const surface = target === "home" ? "home" : "reader";
  const body = `
    <p class="muted">Pick artwork for the library, the reading room, or both. Images are cropped to fill the screen and dimmed so text stays readable; anything under 800 × 800 px is refused because it would look blurred.</p>
    <div class="focus-tools-row" role="group" aria-label="Where this background is used">
      <button class="chip" id="artworkForHome" aria-pressed="${surface === "home"}">${icon("library-big")}Library</button>
      <button class="chip" id="artworkForReader" aria-pressed="${surface === "reader"}">${icon("book-open")}Reading room</button>
    </div>
    <p class="background-note">Each place keeps its own choice.</p>
    <div class="background-preview" id="backgroundPreview"></div>
    <div class="background-actions">
      <button id="addArtwork" class="primary">${icon("image")}Add an image</button>
      <button id="addArtworkPdf" class="secondary">${icon("file")}From a PDF page</button>
      ${artwork.images.length ? `<button id="clearArtwork" class="secondary">${icon("trash-2")}Remove all</button>` : ""}
    </div>
    <span class="menu-label">${surface === "home" ? "READING ROOMS" : "DESKS"}</span>
    <div class="background-grid" id="backgroundGrid">
      <button class="background-tile background-none" data-artwork="" aria-pressed="${!artwork[surface]}">${icon("ban")}<span>No background</span></button>
      ${artworkPool(surface)
        .map((image) => artworkTile(image, surface))
        .join("")}
    </div>
    <p class="background-note">The rooms and desks are included with the app. ${artwork.images.length ? `${artwork.images.length} of your own image${artwork.images.length === 1 ? "" : "s"} ${artwork.images.length === 1 ? "is" : "are"} added after them.` : "Add your own below and it will join the rotation."}</p>
    <span class="menu-label">ADVANCED</span>
    <label class="menu-item small"><input id="artworkRotate" type="checkbox" ${artwork.rotate ? "checked" : ""}> Change the background every time I open the app</label>
    <p class="background-note">Leave this off to keep the picture you picked. With it on, the app draws a different one from the list above each time it starts.</p>
    <label class="field-label" for="artworkDim">DIM THE ARTWORK · ${Math.round((artwork.dim ?? 0.44) * 100)}%</label>
    <input id="artworkDim" class="full-input" type="range" min="0" max="90" step="5" value="${Math.round((artwork.dim ?? 0.44) * 100)}">
    <p class="background-note">JPG, PNG and WebP work. Images stay on this device.</p>`;
  const d = dialog(
    "Backgrounds",
    body,
    `<button id="closeBackgrounds" class="secondary">Done</button>`,
  );
  refreshIcons();
  const paint = () => {
    const image = artworkPool(surface).find((i) => i.id === artwork[surface]);
    const preview = $("#backgroundPreview");
    if (preview)
      preview.style.backgroundImage = image
        ? `url("${image.dataUrl}")`
        : "none";
    $$("#backgroundGrid [data-artwork]").forEach((tile) =>
      tile.setAttribute(
        "aria-pressed",
        String((tile.dataset.artwork || null) === (artwork[surface] || null)),
      ),
    );
  };
  paint();
  $("#closeBackgrounds").onclick = () => d.close();
  $("#artworkForHome").onclick = () => {
    d.close();
    showBackgrounds("home");
  };
  $("#artworkForReader").onclick = () => {
    d.close();
    showBackgrounds("reader");
  };
  $$("#backgroundGrid [data-artwork]").forEach(
    (tile) =>
      (tile.onclick = run(async () => {
        artwork[surface] = tile.dataset.artwork || null;
        await saveArtwork();
        paint();
        toast(
          tile.dataset.artwork ? "Background updated." : "Background removed.",
        );
      })),
  );
  $("#addArtwork").onclick = () => {
    pendingArtworkSurface = surface;
    $("#artworkFile").click();
  };
  $("#addArtworkPdf").onclick = () => {
    pendingArtworkSurface = surface;
    $("#artworkPdf").click();
  };
  const clear = $("#clearArtwork");
  if (clear)
    clear.onclick = run(async () => {
      artwork = { ...EMPTY_LIBRARY, dim: artwork.dim };
      await saveArtwork();
      d.close();
      toast("All backgrounds removed.");
    });
  $("#artworkRotate").onchange = run(async (event) => {
    artwork.rotate = event.target.checked;
    await saveArtwork();
    toast(
      artwork.rotate
        ? "A different background will greet you each time."
        : "Your background will stay put.",
    );
  });
  $("#artworkDim").oninput = (event) => {
    artwork.dim = Number(event.target.value) / 100;
    document.documentElement.style.setProperty(
      "--art-dim",
      String(artwork.dim),
    );
    event.target
      .closest(".dialog-body")
      .querySelector("label[for=artworkDim]")
      ?.replaceChildren(
        document.createTextNode(
          `DIM THE ARTWORK · ${Math.round(artwork.dim * 100)}%`,
        ),
      );
  };
  $("#artworkDim").onchange = run(() => saveArtwork());
}

let pendingArtworkSurface = "reader";

async function addArtworkFromFile(file) {
  const surface = pendingArtworkSurface;
  let prepared;
  try {
    prepared = await readArtworkFile(file);
  } catch (error) {
    // A file that fails the size rules is a normal answer, not a crash.
    toast(error.message);
    return;
  }
  const image = newArtwork({
    ...prepared,
    name: (file.name || "Background").replace(/\.[^.]+$/, ""),
  });
  artwork.images = [...artwork.images, image];
  artwork[surface] = image.id;
  await saveArtwork();
  toast(
    `${image.name} is now your ${surface === "home" ? "library" : "reading room"} background.`,
  );
  showBackgrounds(surface);
}

async function addArtworkFromPdf(file) {
  const surface = pendingArtworkSurface;
  const label = surface === "home" ? "library" : "reading room";
  const d = dialog(
    "Artwork from a PDF",
    `<p class="muted">The chosen page is rendered once and kept as a picture on this device. The PDF itself is not stored.</p><label class="field-label" for="artworkPage">PAGE NUMBER</label><input id="artworkPage" class="full-input" type="number" min="1" value="1">`,
    `<button id="cancelArtworkPage" class="secondary">Cancel</button><button id="confirmArtworkPage" class="primary">Use this page</button>`,
  );
  $("#cancelArtworkPage").onclick = () => d.close();
  $("#confirmArtworkPage").onclick = run(async () => {
    const requested = Math.max(1, Number($("#artworkPage").value) || 1);
    const data = await file.arrayBuffer();
    // Its own worker, the reader's own options: this document is a picture
    // grab, and it must neither join nor disturb the book on screen.
    const worker = readerWorker();
    let doc = null,
      canvas = null,
      source = null;
    try {
      const opened = await withTimeout(
        pdfjs.getDocument({ ...pdfOptions, data, worker }).promise,
        OPEN_TIMEOUT,
      );
      if (!opened.ok) throw opened.error || new PdfStalled("reading artwork");
      doc = opened.value;
      const number = Math.min(requested, doc.numPages);
      const pageResult = await withTimeout(doc.getPage(number), PAGE_TIMEOUT);
      if (!pageResult.ok)
        throw pageResult.error || new PdfStalled(`artwork ${number}`);
      source = pageResult.value;
      const base = source.getViewport({ scale: 1 });
      const scale = Math.min(3, 1800 / Math.max(base.width, base.height));
      const viewport = source.getViewport({ scale });
      canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const painted = await withTimeout(
        source.render({ canvasContext: canvas.getContext("2d"), viewport })
          .promise,
        RENDER_TIMEOUT,
      );
      if (!painted.ok)
        throw painted.error || new PdfStalled("painting the artwork");
      const prepared = artworkFromCanvas(canvas, file.name);
      const image = newArtwork({
        ...prepared,
        name: `${(file.name || "PDF").replace(/\.[^.]+$/, "")} · page ${number}`,
      });
      artwork.images = [...artwork.images, image];
      artwork[surface] = image.id;
      await saveArtwork();
      d.close();
      toast(`Page ${number} is now your ${label} background.`);
      showBackgrounds(surface);
    } finally {
      // The page raster, the decoded page and the document (and its worker) all
      // go, on the happy path and on every failure path.
      releaseCanvas(canvas);
      try {
        source?.cleanup?.();
      } catch {
        /* already released */
      }
      await withTimeout(doc?.destroy?.(), DESTROY_TIMEOUT);
      doc = null;
      retireWorker(worker);
    }
  });
}

$("#artworkFile").onchange = run(async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) await addArtworkFromFile(file);
});
$("#artworkPdf").onchange = run(async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) await addArtworkFromPdf(file);
});

function showLayout() {
  popover(
    $("#layout"),
    `<span class="menu-label">READ YOUR WAY</span>${[
      ["auto", "smartphone", "Automatic"],
      ["single", "file", "Single page"],
      ["spread", "book-open", "Book spread"],
      ["scroll", "align-justify", "Vertical scroll"],
    ]
      .map(
        ([m, i, t]) =>
          `<button data-mode="${m}" class="menu-item">${icon(i)}${t}${mode === m ? icon("check") : ""}</button>`,
      )
      .join(
        "",
      )}<hr><label class="menu-item"><input id="rtlToggle" type="checkbox" ${rtl ? "checked" : ""}> Right-to-left / Manga</label>`,
  );
  $$("[data-mode]").forEach(
    (el) =>
      (el.onclick = run(async () => {
        // A deliberate choice is final: the strip detector never overrules it.
        mode = el.dataset.mode;
        if (state) state.layoutChosen = true;
        clearPageCache();
        $("#popover").hidden = true;
        await render();
        scheduleSave();
        if (mode === "scroll")
          toast("Vertical scroll enabled. Change anytime in Layout.");
      })),
  );
  $("#rtlToggle").onchange = (e) => {
    rtl = e.target.checked;
    scheduleSave();
    toast(rtl ? "Manga direction enabled." : "Left-to-right reading enabled.");
  };
}
async function showVault() {
  await save();
  const supported = "showSaveFilePicker" in window;
  const persisted = await navigator.storage?.persisted?.();
  // Books imported before linking existed still carry a full copy. They can be
  // reclaimed in place, and the vault says so instead of hiding the cost.
  const copied = (await store.all("pdfFiles")).filter(
    (b) => b.data && b.sourceFormat === "pdf",
  );
  const copiedBytes = copied.reduce((n, b) => n + (b.data.byteLength || 0), 0);
  const reclaim = copied.length
    ? `<span class="menu-label">SPACE HELD BY BOOK COPIES</span>${copied
        .map(
          (b) =>
            `<button class="option-card" data-link="${b.pdfHash}">${icon("folder-sync")}<span><strong>${esc(b.title)}</strong><small>${Math.max(1, Math.round((b.data.byteLength || 0) / 1024))} KB inside FlipVault · link the original to free it</small></span>${icon("arrow-up-right")}</button>`,
        )
        .join(
          "",
        )}<p class="fine-print">${Math.round(copiedBytes / 1024)} KB can be freed. A copy is only removed after the file you pick has been checked byte for byte, so notes, highlights and your page stay exactly where they are.</p>`
    : "";
  dialog(
    "Your notes, for keeps.",
    `<div class="vault-hero">${icon("shield-check")}<div><strong>Private by design. Backed up by you.</strong><p>Your books stay in this browser. A vault backup keeps your notes safe outside it.</p></div></div><div class="backup-status"><span class="status-dot"></span> Device storage ${persisted ? "protected against automatic eviction" : "active · browser may evict data"}</div><button id="downloadVault" class="option-card">${icon("download")}<span><strong>Download a vault backup</strong><small>All books’ notes, highlights & reading positions · .json</small></span>${icon("arrow-up-right")}</button><button id="restoreVault" class="option-card">${icon("folder-open")}<span><strong>Restore a backup</strong><small>Match notes to your PDFs, even after a browser reset</small></span>${icon("arrow-up-right")}</button>${supported ? `<button id="linkVault" class="option-card">${icon("folder-sync")}<span><strong>${vaultHandle ? "Relink" : "Link"} an auto-sync vault file</strong><small>Automatically write changes to a file on this device</small></span>${icon("arrow-up-right")}</button><button id="openLinkedVault" class="option-card">${icon("file-check")}<span><strong>Open an existing vault file</strong><small>Restore and continue syncing to it</small></span></button>` : '<div class="info-note">Your browser does not support direct file linking. Download a vault backup regularly, and restore it with the button above.</div>'}${store.isNative() ? `<button id="nativeAutoBackup" class="option-card">${icon("folder-sync")}<span><strong>${nativeVaultEnabled ? "Refresh" : "Enable"} Android auto-backup</strong><small>Writes notes to Documents / FlipVault on every change</small></span></button>` : ""}${reclaim}<p class="fine-print">Backups contain annotations, not the original PDFs. Keep your PDF files separately. Clearing all site data deletes browser storage and file permissions; select your backup and re-import your PDFs to recover. File linking must be reauthorized after reopening.</p>`,
  );
  if (store.isNative())
    $("#nativeAutoBackup").onclick = run(async () => {
      await store.syncNativeVault(await store.vaultData());
      nativeVaultEnabled = true;
      await store.put("settings", true, "nativeAutoBackup");
      await save();
      toast("Auto-backup enabled in Documents / FlipVault.");
    });
  $("#downloadVault").onclick = run(async () => {
    await store.download(
      JSON.stringify(await store.vaultData()),
      "FlipVault-" + new Date().toISOString().slice(0, 10) + ".flipvault.json",
    );
    toast("Backup downloaded. Keep it somewhere safe.");
  });
  $("#restoreVault").onclick = () => $("#vaultFile").click();
  $$("[data-link]").forEach((el) => {
    el.onclick = run(async () => {
      const record = copied.find((b) => b.pdfHash === el.dataset.link);
      if (!record) return;
      if (!(await linkStoredBook(record))) return;
      $("#dialog").close();
      await renderHome();
      toast("Copy removed. Your notes stayed.");
    });
  });
  if (supported) {
    $("#linkVault").onclick = run(async () => {
      try {
        const handle = await showSaveFilePicker({
          suggestedName: "My Library.flipvault",
          types: [
            {
              description: "FlipVault backup",
              accept: { "application/json": [".flipvault"] },
            },
          ],
        });
        vaultHandle = handle;
        await save();
        $("#dialog").close();
        toast("Vault linked. Your changes will sync automatically.");
      } catch (e) {
        if (e.name !== "AbortError") throw e;
      }
    });
    $("#openLinkedVault").onclick = run(async () => {
      try {
        const [h] = await showOpenFilePicker({
          types: [
            {
              description: "FlipVault backup",
              accept: { "application/json": [".flipvault", ".json"] },
            },
          ],
        });
        const data = JSON.parse(await (await h.getFile()).text());
        await store.restoreVault(data);
        vaultHandle = h;
        state = null;
        await openBook(book);
        $("#dialog").close();
        toast("Vault restored and linked.");
      } catch (e) {
        if (e.name !== "AbortError") throw e;
      }
    });
  }
  refreshIcons();
}
async function exportPDF() {
  await save();
  toast("Preparing your annotated PDF…");
  // Linked books have no stored bytes: the original file is the only source of
  // truth, and it may have been moved, renamed or had its permission revoked.
  let bytes;
  try {
    bytes = await sources.readBookBytes(book);
  } catch (error) {
    if (error instanceof sources.SourceUnavailable) {
      toast("Export needs the original file. Find it again to continue.");
      await offerRelink(book, error).catch(() => {});
      return;
    }
    throw error;
  }
  const out = await PDFDocument.load(bytes);
  for (const [n, items] of Object.entries(state.textHighlights || {})) {
    if (!items.length) continue;
    const p = out.getPage(+n - 1),
      { width, height } = p.getSize();
    for (const item of items) {
      const hex = item.color.replace("#", "");
      const color = rgb(
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
      );
      for (const rect of item.rects || []) {
        p.drawRectangle({
          x: rect.x * width,
          y: height - (rect.y + rect.h) * height,
          width: rect.w * width,
          height: rect.h * height,
          color,
          opacity: 0.35,
        });
      }
    }
  }
  for (const c of state.paperclips) {
    const p = out.getPage(c.page - 1),
      size = p.getSize();
    const text = (c.note || "Paperclip")
      .replace(/[^\x20-\x7E]/g, "?")
      .slice(0, 100);
    p.drawText(`[Clip] ${text}`, {
      x: 20,
      y: Math.max(
        16,
        size.height -
          20 -
          state.paperclips.filter((x) => x.page === c.page).indexOf(c) * 14,
      ),
      size: 9,
      maxWidth: size.width - 40,
    });
  }
  await store.download(
    await out.save(),
    book.title + " — annotated.pdf",
    "application/pdf",
  );
  toast("Annotated PDF exported.");
}
async function studySummary() {
  await save();
  const pages = [
    ...new Set([
      ...state.paperclips.map((c) => c.page),
      ...Object.keys(state.textHighlights || {})
        .filter((n) => state.textHighlights[n]?.length)
        .map(Number),
    ]),
  ].sort((a, b) => a - b);
  if (!pages.length) {
    toast(
      "Highlight a passage or add a paperclip to build your study summary.",
    );
    return;
  }
  toast("Collecting your study pages…");
  const out = await PDFDocument.create();
  for (const n of pages) {
    // One page at a time: a half-size JPEG of the sheet, made in a scratch
    // canvas that is released straight away. Encoding a full-resolution PNG
    // data URL per study page cost several megabytes of base64 per page and
    // left every one of those pixels to the collector.
    const c = await composite(n);
    if (!c) continue;
    const scratch = document.createElement("canvas");
    scratch.width = Math.max(1, Math.round(c.width * 0.5));
    scratch.height = Math.max(1, Math.round(c.height * 0.5));
    const sctx = scratch.getContext("2d", { alpha: false });
    sctx.fillStyle = "#ffffff";
    sctx.fillRect(0, 0, scratch.width, scratch.height);
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(c, 0, 0, scratch.width, scratch.height);
    const jpeg = await new Promise((resolve) =>
      scratch.toBlob(resolve, "image/jpeg", 0.88),
    );
    // Sizes first: releaseCanvas() zeroes the canvas, and this page was laid
    // out from the *released* 1×1 canvas — a 1×66 pt page with a 1 px image.
    const pageW = scratch.width,
      pageH = scratch.height;
    releaseCanvas(scratch);
    if (!jpeg) continue;
    const p = out.addPage([pageW, pageH + 65]);
    const image = await out.embedJpg(await jpeg.arrayBuffer());
    p.drawImage(image, { x: 0, y: 65, width: pageW, height: pageH });
    // A study page the reader is not looking at has no reason to stay in the
    // composite cache: hand its pixels back as soon as it is embedded.
    const cached = composites.get(n);
    if (cached && Math.abs(n - page) > 1) {
      releaseCanvas(cached.canvas);
      composites.delete(n);
    }

    const notes = state.paperclips
      .filter((c) => c.page === n)
      .map((c) => c.note)
      .filter(Boolean)
      .join(" / ");
    p.drawText(
      ("Page " + n + " | " + (notes || "Highlighted study page"))
        .replace(/[^\x20-\x7E]/g, "?")
        .slice(0, 150),
      { x: 16, y: 30, size: 9, maxWidth: p.getWidth() - 32 },
    );
  }
  await store.download(
    await out.save(),
    book.title + " — study summary.pdf",
    "application/pdf",
  );
  toast("Printable study summary downloaded.");
}
function showExport() {
  popover(
    $("#export"),
    `<span class="menu-label">TAKE YOUR IDEAS WITH YOU</span><button id="exportPDF" class="menu-item">${icon("file-down")}Annotated PDF</button><button id="studyPDF" class="menu-item">${icon("notebook-pen")}Printable study summary</button><button id="exportBackup" class="menu-item">${icon("shield-check")}Vault backup & restore</button>`,
  );
  $("#exportPDF").onclick = run(() => {
    $("#popover").hidden = true;
    return exportPDF();
  });
  $("#studyPDF").onclick = run(() => {
    $("#popover").hidden = true;
    return studySummary();
  });
  $("#exportBackup").onclick = () => {
    $("#popover").hidden = true;
    showVault();
  };
}
function referenceBox() {
  // Opens in the middle of the screen, not in a corner: the last saved geometry
  // is only a preference, and a window that reopens half off the edge is worse
  // than one that opens where the reader is looking.
  const width = Math.min(300, Math.max(REFERENCE_MIN.width, innerWidth - 24));
  const height = Math.min(
    360,
    Math.max(REFERENCE_MIN.height, innerHeight - 140),
  );
  const fallback = {
    width,
    height,
    left: Math.max(8, Math.round((innerWidth - width) / 2)),
    top: Math.max(64, Math.round(innerHeight * 0.12)),
  };
  try {
    const saved = JSON.parse(localStorage.getItem("flipvault.referenceBox"));
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.width))
      return { ...fallback, ...saved };
  } catch {
    /* ignore malformed saved geometry */
  }
  return fallback;
}

/* The smallest a reference window may be and still be a window: two 38 px grips
   and a header that can still be read, with room left for a page. */
const REFERENCE_MIN = { width: 150, height: 160 };
function clampReference(box) {
  const width = Math.max(
    REFERENCE_MIN.width,
    Math.min(box.width, innerWidth - 16),
  );
  const height = Math.max(
    REFERENCE_MIN.height,
    Math.min(box.height, innerHeight - 90),
  );
  return {
    width,
    height,
    left: Math.max(8, Math.min(box.left, innerWidth - width - 8)),
    top: Math.max(8, Math.min(box.top, innerHeight - height - 8)),
  };
}

function applyReferenceBox(box, { persist = true } = {}) {
  const panel = $("#reference"),
    safe = clampReference(box);
  // Below 245 px the header has to stack: the title, the page box and three
  // buttons do not fit on one line, and the buttons used to be pushed outside
  // the panel where nothing could reach them.
  panel.classList.toggle("reference-compact", safe.width < 245);
  panel.style.left = `${safe.left}px`;
  panel.style.top = `${safe.top}px`;
  panel.style.width = `${safe.width}px`;
  panel.style.height = `${safe.height}px`;
  panel.style.right = "auto";
  panel.style.bottom = "auto";
  fitReferenceCanvas();
  // localStorage is synchronous and serialises the whole value: writing it on
  // every pointermove frame made a panel drag stutter.
  if (persist) {
    try {
      localStorage.setItem("flipvault.referenceBox", JSON.stringify(safe));
    } catch {
      /* storage may be unavailable; geometry is cosmetic */
    }
  }
  return safe;
}

/**
 * Size the reference page to its window.
 *
 * The canvas keeps its raster resolution; only its CSS box is fitted, with one
 * scale for both axes so the page is never squashed. `Math.min` of the two
 * ratios is the whole point: a 160×180 window shows a 160 px-wide page, not a
 * canvas spilling past the panel and hiding its own buttons.
 */
function fitReferenceCanvas() {
  const panel = $("#reference"),
    body = panel?.querySelector(".reference-body"),
    c = $("#referenceCanvas");
  if (!panel || !body || !c || panel.hidden) return;
  const source = { w: c.width, h: c.height };
  if (!(source.w > 1 && source.h > 1)) return;
  const boxW = body.clientWidth - 16,
    boxH = body.clientHeight - 16;
  if (!(boxW > 0 && boxH > 0)) return;
  const scale = Math.min(boxW / source.w, boxH / source.h, 4);
  c.style.width = `${Math.max(1, Math.round(source.w * scale))}px`;
  c.style.height = `${Math.max(1, Math.round(source.h * scale))}px`;
  const preserve = $("#referencePreserve");
  if (preserve) {
    preserve.style.width = c.style.width;
    preserve.style.height = c.style.height;
  }
}

async function showReference(n) {
  if (!pdf) return;
  referencePage = Math.max(1, Math.min(pdf.numPages, n));
  const entry = await getPageCanvas(referencePage, 1);
  if (!entry) return;
  const panel = $("#reference");
  panel.hidden = false;
  panel.innerHTML = `<div class="reference-head" id="referenceHead" title="Drag to move"><span class="reference-grip">${icon("panels-left-bottom")}</span><strong>Keep in view</strong><div class="reference-nav"><button id="refPrev" class="icon-btn" aria-label="Previous reference page">${icon("chevron-left")}</button><input id="refInput" aria-label="Reference page" type="number" min="1" max="${pdf.numPages}" value="${referencePage}"><button id="refNext" class="icon-btn" aria-label="Next reference page">${icon("chevron-right")}</button></div><button id="minimizeReference" class="icon-btn" aria-label="Minimize reference">${icon("minus")}</button><button id="closeReference" class="icon-btn reference-close" aria-label="Close reference view">${icon("x")}</button></div><div class="reference-body"><canvas id="referenceCanvas"></canvas><canvas id="referencePreserve" class="image-preserve-layer" aria-hidden="true"></canvas></div><div id="referenceResize" class="reference-resize" role="separator" aria-label="Resize reference view"></div><div id="referenceResizeLeft" class="reference-resize reference-resize-left" role="separator" aria-label="Resize reference view from the left"></div>`;
  applyReferenceBox(referenceBox());
  const c = $("#referenceCanvas");
  c.width = entry.canvas.width;
  c.height = entry.canvas.height;
  c.getContext("2d").drawImage(entry.canvas, 0, 0);
  // The reference panel is a second reader: the page under it is themed, so
  // the pictures on it must keep their colours here too (1.2).
  fitReferenceCanvas();
  // A reference page is usually far from the page being read, so the cache
  // never kept it: hand its bitmap and its decoded page straight back — but
  // only once the picture layer has finished reading it, or the release zeroes
  // the canvas the layer is about to copy from.
  const releaseWhenDone = () => {
    if (!cache.has(referencePage)) releaseEntry(entry);
  };
  if (preserveImages && theme !== "original") {
    paintPreserveLayer($("#referencePreserve"), referencePage, entry, null)
      .catch(() => {})
      .finally(releaseWhenDone);
  } else {
    $("#referencePreserve").hidden = true;
    releaseWhenDone();
  }
  $("#refPrev").onclick = () => showReference(referencePage - 1);
  $("#refNext").onclick = () => showReference(referencePage + 1);
  $("#refInput").onchange = (e) => showReference(+e.target.value);
  $("#closeReference").onclick = () => {
    panel.hidden = true;
    $("#resumeReference").hidden = true;
  };
  $("#minimizeReference").onclick = () => {
    panel.hidden = true;
    $("#resumeReference").hidden = false;
  };
  $("#resumeReference").hidden = true;

  // Drag from the header; resize from the corner grip. Both are pointer based
  // so they work with a finger, not just a mouse.
  const head = $("#referenceHead");
  head.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button,input")) return;
    event.stopPropagation();
    const box = panel.getBoundingClientRect();
    const start = {
      x: event.clientX,
      y: event.clientY,
      left: box.left,
      top: box.top,
    };
    head.setPointerCapture(event.pointerId);
    let last = null;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      last = applyReferenceBox(
        {
          ...referenceBox(),
          left: start.left + (e.clientX - start.x),
          top: start.top + (e.clientY - start.y),
          width: panel.offsetWidth,
          height: panel.offsetHeight,
        },
        { persist: false },
      );
    };
    const up = (e) => {
      if (e && e.pointerId !== event.pointerId) return;
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      // One write per gesture, after the last frame.
      if (last) applyReferenceBox(last);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  });
  head.addEventListener("dblclick", () =>
    applyReferenceBox({
      left: Math.max(12, innerWidth - 320),
      top: Math.max(72, innerHeight - 430),
      width: 300,
      height: 360,
    }),
  );

  const grip = $("#referenceResize");
  grip.addEventListener("pointerdown", (event) => {
    // A drag on a grip is the window's, never the page's: without this the
    // pointerdown ran the reading gestures and the drag turned a page.
    event.preventDefault();
    event.stopPropagation();
    const box = panel.getBoundingClientRect();
    const start = {
      x: event.clientX,
      y: event.clientY,
      width: box.width,
      height: box.height,
    };
    grip.setPointerCapture(event.pointerId);
    let last = null;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      last = applyReferenceBox(
        {
          left: panel.offsetLeft,
          top: panel.offsetTop,
          width: start.width + (e.clientX - start.x),
          height: start.height + (e.clientY - start.y),
        },
        { persist: false },
      );
    };
    const up = (e) => {
      if (e && e.pointerId !== event.pointerId) return;
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      // One write per gesture, after the last frame.
      if (last) applyReferenceBox(last);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });

  // The left grip grows the window towards the left edge while its right edge
  // stays put, so a reader who shrank it into a corner can still widen it.
  const leftGrip = $("#referenceResizeLeft");
  leftGrip?.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const box = panel.getBoundingClientRect();
    const start = {
      x: event.clientX,
      right: box.left + box.width,
      top: box.top,
      width: box.width,
      height: box.height,
    };
    leftGrip.setPointerCapture(event.pointerId);
    let last = null;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      const width = Math.min(
        start.right - 8,
        start.width + (start.x - e.clientX),
      );
      last = applyReferenceBox(
        {
          left: start.right - width,
          top: start.top,
          width,
          height: start.height + (e.clientY - start.y),
        },
        { persist: false },
      );
    };
    const up = (e) => {
      if (e && e.pointerId !== event.pointerId) return;
      leftGrip.removeEventListener("pointermove", move);
      leftGrip.removeEventListener("pointerup", up);
      leftGrip.removeEventListener("pointercancel", up);
      if (last) applyReferenceBox(last);
    };
    leftGrip.addEventListener("pointermove", move);
    leftGrip.addEventListener("pointerup", up);
    leftGrip.addEventListener("pointercancel", up);
  });
  refreshIcons();
}
function updateReadingStats() {
  if (!pdf) return;
  const seconds = baseSeconds + Math.floor((Date.now() - sessionStart) / 1000),
    minutes = Math.floor(seconds / 60),
    eta =
      page > 1
        ? Math.round(((seconds / (page - 1)) * (pdf.numPages - page)) / 60)
        : null;
  $("#readingTime").textContent =
    eta === null
      ? "Settle in. There’s no hurry."
      : `${eta} min left in this book`;
  $("#sessionLabel").textContent = focusEnd
    ? `FOCUS · ${Math.max(0, Math.ceil((focusEnd - Date.now()) / 60000))} MIN LEFT`
    : `${minutes} MIN READ · ${Math.round((page / pdf.numPages) * 100)}% COMPLETE`;
  if (focusEnd && Date.now() >= focusEnd) {
    focusEnd = 0;
    toast("A lovely little reading session. Time to rest your eyes.");
  }
}
// --- system back navigation ---------------------------------------------
// One back press always peels a single layer: an open dialog, drawer, tools
// sheet or menu first, then the selection, then the reader itself. Only when
// there is nothing left to dismiss does the app hand the press back to
// Android (which minimises it).
function dismissTopLayer() {
  const dialog = $("#dialog");
  if (dialog?.open) {
    dialog.close();
    return true;
  }
  if (closeToc()) return true;
  if (!$("#drawer").hidden) {
    closeDrawer();
    return true;
  }
  if (!$("#resumeDrawer").hidden) {
    $("#resumeDrawer").hidden = true;
    return true;
  }
  if (closeReaderTools()) return true;
  if (!$("#popover").hidden) {
    $("#popover").hidden = true;
    document
      .querySelectorAll('[data-owner][aria-expanded="true"]')
      .forEach((el) => el.setAttribute("aria-expanded", "false"));
    return true;
  }
  if (!$("#readerSearch").hidden) {
    closeSearch();
    return true;
  }
  if (!$("#selectionMenu").hidden) {
    closeSelectionMenus();
    return true;
  }
  if (selectionRange) {
    clearSelection();
    return true;
  }
  if (!$("#reference").hidden) {
    $("#reference").hidden = true;
    $("#resumeReference").hidden = false;
    return true;
  }
  return false;
}
async function handleBackPress() {
  if (dismissTopLayer()) return true;
  if (document.fullscreenElement) {
    await document.exitFullscreen().catch(() => {});
    return true;
  }
  if (pdf && !document.body.classList.contains("at-home")) {
    clearTimeout(saveTimer);
    await save().catch(() => {});
    await showHome();
    return true;
  }
  return false;
}
async function installBackHandler() {
  if (!store.isNative()) return;
  try {
    const { App } = await import("@capacitor/app");
    await App.addListener("backButton", () => {
      run(async () => {
        const handled = await handleBackPress();
        if (!handled) await App.minimizeApp();
      })();
    });
  } catch {
    /* Older WebViews without the plugin simply keep the default behaviour. */
  }
}

function readerToolsBody() {
  const filmOn = !$("#filmstrip").hidden;
  const focusOn = document.body.classList.contains("focus-mode");
  const fullscreenAvailable = !!document.fullscreenEnabled;
  return `<div class="focus-tools-head"><strong>Reader tools</strong><button id="minimizeFocusTools" class="icon-btn" aria-label="Close reader tools">${icon("x")}</button></div>
    <span class="menu-label">APPEARANCE</span>
    <div class="focus-tools-row"><button id="toolLayout" class="chip">${icon("panels-top-left")}${layoutLabel()}</button><button id="toolTheme" class="chip">${icon("sun")}${themeLabel()}</button><button id="toolBackground" class="chip">${icon("image")}Background</button></div>
    <span class="menu-label">PAGES</span>
    <div class="focus-tools-grid"><button id="toolEdgeTap" aria-pressed="${edgeTapTurn}">${icon("columns-2")}<span>Tap borders to turn</span></button><button id="toolTrimMargins" aria-pressed="${trimMargins}">${icon("crop")}<span>Trim page margins</span></button><button id="toolPreserve" aria-pressed="${preserveImages}">${icon("image")}<span>Preserve pictures</span></button><button id="toolFilmstrip" aria-pressed="${filmOn}">${icon("gallery-horizontal-end")}<span>Page thumbnails</span></button><button id="toolGoToPage">${icon("book-open")}<span>Go to page</span></button><button id="toolBookmark">${icon("bookmark-plus")}<span>Bookmark page</span></button><button id="toolReference">${icon("panels-left-bottom")}<span>Reference view</span></button><button id="toolSound">${icon(muted ? "volume-x" : "volume-2")}<span>${muted ? "Sound off" : "Page sound"}</span></button><button id="toolTimer">${icon("timer")}<span>${focusEnd ? "Stop timer" : "20-min ritual"}</span></button>${fullscreenAvailable ? `<button id="toolFullscreen">${icon("expand")}<span>Fullscreen</span></button>` : ""}<button id="toolClips">${icon("paperclip")}<span>Notes &amp; highlights</span></button><button id="toolGuide">${icon("circle-help")}<span>Reader guide</span></button><button id="toolTour">${icon("book-open-check")}<span>Guided tour</span></button><button id="toolHome">${icon("library-big")}<span>My library</span></button></div>
    <p class="fine-print">Select text by pressing and holding a word, then keep dragging to extend the selection.</p>`;
}

// Reads the viewport the user actually sees. Android WebView can report a
// layout width that differs from the visual viewport (and keeps reporting it
// while the panel is open), which is how the tools panel used to be positioned
// partly off the left edge of the screen.
function visualWidth() {
  return visualViewport?.width || innerWidth;
}
function closeReaderTools() {
  const panel = $("#focusPanel");
  if (!panel || panel.hidden) return false;
  panel.hidden = true;
  $("#focusTools").setAttribute("aria-expanded", "false");
  return true;
}
function openReaderTools() {
  const panel = $("#focusPanel"),
    button = $("#focusTools");
  // The tools panel and the selection bar would fight for the same corner.
  clearSelection();
  closeSelectionMenus();
  panel.innerHTML = readerToolsBody();
  // Below 700px the panel is a bottom sheet pinned by CSS alone, so no script
  // arithmetic can push it outside the screen. Wider layouts still drop the
  // panel out of its button.
  if (innerWidth > 700) {
    const box = button.getBoundingClientRect();
    panel.style.top = `${Math.round(box.bottom + 8)}px`;
    panel.style.right = `${Math.max(8, Math.round(visualWidth() - box.right))}px`;
  } else {
    panel.style.top = "";
    panel.style.right = "";
  }
  panel.hidden = false;
  button.setAttribute("aria-expanded", "true");
  refreshIcons();

  const close = () => {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  const act = (id, fn) => {
    const el = $("#" + id);
    if (el)
      el.onclick = () => {
        close();
        fn();
      };
  };
  $("#minimizeFocusTools").onclick = close;
  act("toolLayout", () => setTimeout(() => toggleMenu("layout", showLayout)));
  act("toolTheme", () => setTimeout(() => toggleMenu("theme", showThemes)));
  act("toolBackground", () => showBackgrounds());
  act("toolEdgeTap", () => {
    edgeTapTurn = !edgeTapTurn;
    store.put("settings", edgeTapTurn, "edgeTapTurn").catch(() => {});
    toast(
      edgeTapTurn
        ? "Tap the left or right border to turn a page."
        : "Border taps no longer turn pages.",
    );
  });
  act("toolTrimMargins", () => setTrimMargins(!trimMargins));
  act("toolPreserve", async () => {
    preserveImages = !preserveImages;
    document.body.classList.toggle("preserve-images", preserveImages);
    await store.put("settings", preserveImages, "preserveImages");
    await render();
    toast(
      preserveImages
        ? "Pictures keep their own colours."
        : "The theme colours pictures along with the page.",
    );
  });
  act("toolReference", () => showReference(page));
  act("toolTimer", () => {
    focusEnd = focusEnd ? 0 : Date.now() + 20 * 60000;
    updateReadingStats();
    toast(
      focusEnd
        ? "Twenty minutes, just you and your book."
        : "Reading timer stopped.",
    );
  });
  act("toolFullscreen", () =>
    run(async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    })(),
  );
  act("toolClips", showClips);
  act("toolGuide", showHelp);
  act("toolTour", () => showTutorial(0));
  act("toolHome", () =>
    run(async () => {
      await save();
      showHome();
    })(),
  );
  act("toolBookmark", () => editClip());
  act("toolSound", () => $("#sound").click());
  $("#toolFilmstrip").onclick = () => {
    setFilmstripCollapsed(!filmstripCollapsed);
    refitAfterShutter();
  };
  $("#toolGoToPage").onclick = () => {
    close();
    openGoToPageDialog();
  };
}

/** The one "Go to page" dialog: the rail's page chip and the tools both use it. */
function openGoToPageDialog() {
  if (!pdf) return;
  const pageDialog = dialog(
    "Go to page",
    `<p class="muted">Enter a page from 1 to ${pdf.numPages}.</p><label class="field-label" for="focusPageInput">PAGE NUMBER</label><input id="focusPageInput" class="full-input" type="number" min="1" max="${pdf.numPages}" value="${page}">`,
    `<button id="cancelFocusPage" class="secondary">Cancel</button><button id="goToFocusPage" class="primary">Go to page</button>`,
  );
  $("#focusPageInput").focus();
  $("#focusPageInput").select();
  $("#cancelFocusPage").onclick = () => pageDialog.close();
  $("#goToFocusPage").onclick = run(async () => {
    const target = Number($("#focusPageInput").value);
    if (!Number.isInteger(target) || target < 1 || target > pdf.numPages) {
      toast(`Choose a page from 1 to ${pdf.numPages}.`);
      return;
    }
    await go(target);
    pageDialog.close();
  });
}

const tutorialSteps = [
  {
    title: "Welcome to FlipVault Pro.",
    eyebrow: "1 OF 3 · YOUR READING ROOM",
    text: "Everything stays on this device. Your library is the first screen: pick up any book where you left it, or add a new one.",
    visual: "library-big",
  },
  {
    title: "Read without clutter.",
    eyebrow: "2 OF 3 · TURN & ZOOM",
    text: "Turn pages with a thumbnail or by holding and dragging across the paper. Pinch to zoom and drag to pan. Double-tap toggles a closer look.",
    visual: "book-open",
  },
  {
    title: "Keep what matters.",
    eyebrow: "3 OF 3 · SELECT & HIGHLIGHT",
    text: "Press and hold a word to select it, then keep dragging to extend the selection. Highlight it, look up its meaning, copy, translate or comment. No selection mode, no marker, no eraser.",
    visual: "type",
  },
];
function showTutorial(step = 0) {
  step = Math.max(0, Math.min(tutorialSteps.length - 1, step));
  const item = tutorialSteps[step];
  const actions = `<button id="tutorialSkip" class="secondary">${step === tutorialSteps.length - 1 ? "Finish" : "Skip tour"}</button><span class="tutorial-spacer"></span>${step ? '<button id="tutorialBack" class="secondary">Back</button>' : ""}<button id="tutorialNext" class="primary">${step === tutorialSteps.length - 1 ? "Start reading" : "Next"}</button>`;
  const d = dialog(
    item.title,
    `<div class="tutorial-card"><span class="tutorial-eyebrow">${item.eyebrow}</span><div class="tutorial-illustration">${icon(item.visual)}</div><p>${item.text}</p><div class="tutorial-dots" aria-label="Step ${step + 1} of ${tutorialSteps.length}">${tutorialSteps.map((_, i) => `<span class="${i === step ? "active" : ""}"></span>`).join("")}</div></div>`,
    actions,
  );
  const finish = () => {
    d.close();
    markTutorialSeen().catch(() => {});
  };
  // Closing the window with its own X must also retire the tour for good.
  const closeButton = $("#closeDialog");
  if (closeButton) closeButton.onclick = finish;
  $("#tutorialSkip").onclick = finish;
  $("#tutorialNext").onclick = () =>
    step === tutorialSteps.length - 1 ? finish() : showTutorial(step + 1);
  if (step) $("#tutorialBack").onclick = () => showTutorial(step - 1);
}
function updateFocusFilmstrip() {
  const control = $("#toolFilmstrip");
  if (control)
    control.setAttribute("aria-pressed", String(!$("#filmstrip").hidden));
  $("#filmToggle").classList.toggle("active", !$("#filmstrip").hidden);
}
function showHelp() {
  $("#popover").hidden = true;
  dialog(
    "Made for your fingertips.",
    `<p>Turn pages by swiping anywhere on the page or typing a page number. Swipe left for the next page; swipe right for the previous page. Manga mode reverses the direction.</p><div class="gesture-guide"><article><span>${icon("move-horizontal")}</span><strong>Turn a page</strong><small>Swipe across the paper, or type a page number.</small></article><article><span>${icon("hand")}</span><strong>Zoom & move</strong><small>Pinch to zoom; drag to pan. Double-tap to enlarge.</small></article><article><span>${icon("type")}</span><strong>Select & keep</strong><small>Press and hold a word, then drag to extend the selection.</small></article><article><span>${icon("paperclip")}</span><strong>Save a thought</strong><small>Add a page clip to bookmark it and attach a note.</small></article></div><div class="info-note"><strong>Reader tools</strong> in the top bar holds thumbnails, page jumps, appearance, backgrounds, sound and the guided tour. <strong>Find</strong> sits next to it.</div>`,
    `<button id="replayTutorial" class="secondary">Start the guided tour</button>`,
  );
  $("#replayTutorial").onclick = () => showTutorial(0);
}
const pointers = new Map();
let lastTap = 0,
  zoomTimer;
function curlPoint(e) {
  const r = $("#rightPage").getBoundingClientRect(),
    w = curl.w;
  if (gesture.interior) {
    const anchorY = curl.c.y;
    const point = interiorFoldPoint(
      w,
      curl.h,
      anchorY,
      { x: gesture.startX, y: gesture.startY },
      e,
      r,
      gesture.reverse,
    );
    // A grab in the middle of the sheet folds the paper sideways; the finger's
    // vertical travel is damped so a straight swipe never lifts the whole page.
    return { x: point.x, y: anchorY + (point.y - anchorY) * 0.35 };
  }
  return {
    x: ((e.clientX - r.left) / r.width) * w,
    y: ((e.clientY - r.top) / r.height) * curl.h,
  };
}
function pointerSnapshot(e) {
  return { clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId };
}
/** The flick's speed in px/ms, or 0 when the finger had already stopped. */
function flickVelocity(g) {
  if (!g || !g.lastMoveAt) return 0;
  return performance.now() - g.lastMoveAt > 90 ? 0 : g.velocity || 0;
}
async function prepareCurl(g) {
  if (g.preparing || g.curl) return;
  if (page + g.dir < 1 || page + g.dir > pdf.numPages) {
    g.blocked = true;
    return;
  }
  g.preparing = true;
  const activePage = page,
    activePdf = pdf;
  try {
    const [now, upcoming] = await Promise.all([
      composite(page, { curl: true }),
      composite(page + g.dir, { curl: true }),
    ]);
    if (gesture !== g || pdf !== activePdf || page !== activePage) return;
    const current = curlSheet(now),
      next = curlSheet(upcoming);
    if (!pointers.has(g.pointerId) && !g.releaseEvent) return;
    // The sheet has to exist before anything reads its height.
    if (!current || !next) {
      g.blocked = true;
      return;
    }
    const y = g.anchorY;
    const anchor = g.interior
      ? y * current.height
      : y < 0.22
        ? 0
        : y > 0.78
          ? current.height
          : y * current.height;
    if (!startCurl(current, next, anchor, g.reverse)) {
      g.blocked = true;
      return;
    }
    g.curl = true;
    if (
      g.latest &&
      Math.hypot(g.latest.clientX - g.startX, g.latest.clientY - g.startY) > 0
    )
      curl.move(curlPoint(g.latest));
  } finally {
    g.preparing = false;
  }
  if (gesture === g && g.releaseEvent)
    await pointerEnd(g.releaseEvent, g.canceled);
}
const surface = $("#bookSurface");
surface.addEventListener("contextmenu", (e) => e.preventDefault());
surface.addEventListener(
  "pointerdown",
  run(async (e) => {
    if (
      !ready ||
      turning ||
      e.target.closest("button") ||
      (e.pointerType === "mouse" && e.button !== 0)
    )
      return;
    if (!e.target.closest("#selectionActions, #selectionMenu")) {
      if (selectionRange) {
        // A tap anywhere on the page dismisses the selection, exactly like
        // every other PDF reader, and does not turn a page.
        clearSelection();
        closeSelectionMenus();
        lastTap = 0;
        return;
      }
      clearHold();
      hold = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          hold = null;
          if (!ready || turning) return;
          if (!beginSelectionAt(e.clientX, e.clientY, e.pointerId))
            navigator.vibrate?.(0);
        }, HOLD_MS),
      };
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    surface.setPointerCapture(e.pointerId);
    // A fast second swipe used to collide with the previous sheet's release
    // loop: both wrote curl.p, and the fold jumped between two trajectories.
    if (curl.running) curl.cancel();
    if (pointers.size === 2) {
      clearHold();
      clearTimeout(holdTimer);
      if (curl.running) curl.cancel();
      const pts = [...pointers.values()];
      gesture = {
        pinch: true,
        distance: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        zoom,
        startX: (pts[0].x + pts[1].x) / 2,
        lastX: (pts[0].x + pts[1].x) / 2,
      };
      return;
    }
    if (pointers.size > 2) return;
    const r = $("#rightPage").getBoundingClientRect(),
      x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height;
    const onRight = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    const leftRect = $("#leftPage").getBoundingClientRect();
    const onLeft =
      isSpread() &&
      e.clientX >= leftRect.left &&
      e.clientX <= leftRect.right &&
      e.clientY >= leftRect.top &&
      e.clientY <= leftRect.bottom;
    if (!onRight && !onLeft) {
      gesture = null;
      return;
    }
    const edge = onRight && (x < 0.045 || x > 0.955);
    gesture = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastTime: performance.now(),
      velocity: 0,
      drawing: false,
      edge,
      interior: !edge,
      anchorY: Math.max(0, Math.min(1, y)),
      latest: pointerSnapshot(e),
      leftPage: onLeft ? +$("#leftPage").dataset.page : null,
      // When this press began: the border zone compares it against the turn it
      // made, so a tap and the sheet it lifts can never turn the same page.
      startedAt: Date.now(),
    };
    if (zoom > 1) {
      gesture.pan = true;
      gesture.scrollX = $("#bookViewport").scrollLeft;
      gesture.scrollY = $("#bookViewport").scrollTop;
      return;
    }
    if (onLeft) return;
    if (!edge) {
      gesture.pending = true;
      return;
    }
    gesture.reverse = x < 0.5;
    gesture.dir = (gesture.reverse ? -1 : 1) * (rtl ? -1 : 1);
    await prepareCurl(gesture);
  }),
);
surface.addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId);
  if (prev) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (selecting && selecting.pointerId === e.pointerId) {
    e.preventDefault();
    extendSelectionTo(e.clientX, e.clientY);
    return;
  }
  if (hold && hold.pointerId === e.pointerId) {
    if (Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 14) clearHold();
    else return;
  }
  if (!gesture) return;
  if (gesture.pinch && pointers.size === 2) {
    const pts = [...pointers.values()],
      distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    zoom = Math.max(
      1,
      Math.min(4, (gesture.zoom * distance) / gesture.distance),
    );
    surface.style.setProperty("--zoom", zoom);
    $("#bookViewport").classList.toggle("zoomed", zoom > 1);
    gesture.lastX = (pts[0].x + pts[1].x) / 2;
    return;
  }
  if (gesture.pan) {
    $("#bookViewport").scrollLeft =
      gesture.scrollX - (e.clientX - gesture.startX);
    $("#bookViewport").scrollTop =
      gesture.scrollY - (e.clientY - gesture.startY);
    return;
  }
  const g = gesture,
    now = performance.now();
  g.latest = pointerSnapshot(e);
  // A flick is the speed the finger had when it left, not the speed of the
  // last frame: one 4 px jitter frame used to read as a 4000 px/s throw. The
  // smoothed value is kept with the time it was taken so pointerEnd() can
  // decide whether it is still warm — the release may happen a composite away.
  const instant = (e.clientX - g.lastX) / (now - g.lastTime || 1);
  g.velocity = g.velocity ? g.velocity * 0.65 + instant * 0.35 : instant;
  g.lastX = e.clientX;
  g.lastTime = now;
  g.lastMoveAt = now;
  if (
    (g.pending || g.blocked) &&
    horizontalIntent(e.clientX - g.startX, e.clientY - g.startY)
  ) {
    g.pending = false;
    g.blocked = false;
    g.reverse = e.clientX > g.startX;
    g.dir = (g.reverse ? -1 : 1) * (rtl ? -1 : 1);
    prepareCurl(g).catch((error) => {
      if (gesture === g) gesture = null;
      fail(error);
    });
  }
  if (g.curl) curl.move(curlPoint(e));
});
async function pointerEnd(e, cancel = false) {
  pointers.delete(e.pointerId);
  clearHold();
  clearTimeout(holdTimer);
  if (selecting && selecting.pointerId === e.pointerId) {
    if (cancel) clearSelection();
    else finishSelection();
    return;
  }
  if (!gesture) return;
  const g = gesture;
  if (g.pinch) {
    if (pointers.size === 0) {
      gesture = null;
      if (Math.abs(g.lastX - g.startX) > 70 && Math.abs(zoom - g.zoom) < 0.12) {
        zoom = g.zoom;
        await go(page + (g.lastX < g.startX ? 1 : -1) * (rtl ? -1 : 1), true);
      } else await render();
    }
    return;
  }
  if (g.preparing) {
    g.releaseEvent = pointerSnapshot(e);
    g.canceled = cancel;
    // Taken here, at the real pointerup, not after the composite that the
    // deferred release is waiting for.
    g.releaseVelocity = flickVelocity(g);
    return;
  }
  gesture = null;
  if (g.curl) {
    const flick = g.releaseVelocity ?? flickVelocity(g),
      distance = Math.hypot(e.clientX - g.startX, e.clientY - g.startY),
      vx = flick * (g.reverse ? -1 : 1),
      progress = turnProgress(curl.w, curl.p.x, g.reverse);
    // A tap is never a fold. The sheet lifts, the finger leaves without
    // travelling, and the paper springs back — for a border tap that is the
    // whole point: the border zone has already turned the page on this same
    // pointerup, and `completeTurn()` used to count `distance < 7` as a turn,
    // so one tap on the outer 4.5 % of the page flipped two pages. Dragging
    // still curls from anywhere, exactly as before.
    if (distance < 7 && cancel === false) {
      const border = edgeTapTurn && edgeTapDirection(e.clientX) !== 0;
      curl.release(false, () => {}, { velocity: 0 });
      // A border tap must never arm the double-tap zoom either: two quick taps
      // on the border are two pages, not a zoom.
      lastTap = border ? 0 : Date.now();
      return;
    }
    // The finger moved in CSS pixels; the sheet lives in its own raster pixels,
    // which are 2–4× larger on a phone. Without this the throw was scaled away.
    const pageRect = $("#rightPage").getBoundingClientRect(),
      scaleX = pageRect.width ? curl.w / pageRect.width : 1;
    const canvasVelocity = flick * 1000 * scaleX;
    const complete = completeTurn({
      canceled: cancel,
      interior: g.interior,
      progress,
      velocity: vx,
      distance,
      horizontalDistance: Math.abs(e.clientX - g.startX),
      pageWidth: $("#rightPage").getBoundingClientRect().width,
    });
    turning = true;
    if (complete) pageAudio.play();
    // The page has been turned here, so the border zone must not turn it again
    // when the same pointerup reaches it.
    if (complete) edgeTapHandledAt = Date.now();
    // Same rule as a key press: the sheet that flies away is a picture of the
    // page being left, so the next page can be swapped in underneath it at
    // once. A drag that snaps back keeps the page it started on.
    if (complete) page += g.dir;
    turning = false;
    if (complete) render().catch(fail);
    // A finger moving right pulls the sheet right: the same sign for both
    // fold directions, because a backward fold *is* the sheet going right.
    curl.release(complete, () => {}, { velocity: canvasVelocity });
    return;
  }
  if (cancel) {
    lastTap = 0;
    return;
  }
  if (g.leftPage && !g.pan) {
    // The left leaf of a spread belongs to the previous page: a tap or a
    // horizontal drag on it goes back, mirroring "drag anywhere".
    const dx = e.clientX - g.startX,
      dy = e.clientY - g.startY;
    if (Math.hypot(dx, dy) < 8 || horizontalIntent(dx, dy)) {
      // The border zone must not turn the same page a second time.
      edgeTapHandledAt = Date.now();
      await go(g.leftPage);
      return;
    }
  }
  // A tap that lands in a border strip belongs to the edge zone (1.3). It has
  // already been turned there, and it must never arm the double-tap zoom, or a
  // run of rapid page taps would zoom the page instead of the book.
  const border = edgeTapTurn && edgeTapDirection(e.clientX) !== 0;
  // A zoomed page pans instead of turning, but a *tap* on it still zooms back
  // out; only a two-finger gesture and a border tap are excluded.
  const tap =
    !g.pinch &&
    !border &&
    Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 8;
  const now = Date.now();
  if (tap && now - lastTap < 300) setZoom(zoom === 1 ? 2 : 1);
  lastTap = tap ? now : 0;
}
surface.addEventListener(
  "pointerup",
  run((e) => pointerEnd(e)),
);
surface.addEventListener(
  "pointercancel",
  run((e) => pointerEnd(e, true)),
);
async function setZoom(z) {
  if (curl.running) curl.cancel();
  zoom = Math.max(1, Math.min(4, z));
  surface.style.setProperty("--zoom", zoom);
  $("#bookViewport").classList.toggle("zoomed", zoom > 1);
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => render().catch(fail), 180);
}
$("#bookViewport").addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setZoom(zoom - e.deltaY * 0.005);
    }
  },
  { passive: false },
);
function leaveFocusMode() {
  autoFocus = false;
  document.body.classList.remove("focus-mode", "focus-filmstrip");
  fullscreen = false;
  $("#focusPanel").hidden = true;
  $("#focusTools").setAttribute("aria-expanded", "false");
  // Back to whatever the reader had: dropping focus mode must not silently
  // reopen a dock they had shut.
  setFilmstripCollapsed(filmstripCollapsed, { persist: false });
  $("#focus").innerHTML = icon("maximize") + "<span>Focus mode</span>";
  refreshIcons();
  clearPageCache();
  render().catch(fail);
}
on("exitFocus", leaveFocusMode);
on("tocBtn", showToc);
wireShutter();
$("#resumeDialog").onclick = () => {
  $("#resumeDialog").hidden = true;
  $("#dialog").showModal();
};
$("#resumeDrawer").onclick = () => {
  $("#resumeDrawer").hidden = true;
  $("#drawer").hidden = false;
  $("#drawerBackdrop").hidden = false;
};
$("#resumePopover").onclick = () => {
  $("#resumePopover").hidden = true;
  $("#popover").hidden = false;
};
$("#resumeReference").onclick = () => {
  $("#resumeReference").hidden = true;
  $("#reference").hidden = false;
};
$("#focusTools").onclick = () => {
  if ($("#focusPanel").hidden) openReaderTools();
  else {
    $("#focusPanel").hidden = true;
    $("#focusTools").setAttribute("aria-expanded", "false");
  }
};
on("library", showHome);
on("reader", openLastBook);
on("clips", showClips);
on("clipsTop", showClips);
on("search", showSearch);
on("help", showHelp);
on("addClip", () => editClip());
on("theme", () => toggleMenu("theme", showThemes));
on("layout", () => toggleMenu("layout", showLayout));
on("vault", showVault);
on("export", () => toggleMenu("export", showExport));
/**
 * The single import path behind every trigger: the reader's Import button, the
 * home hero button and the empty shelf. The platform picker hands back durable
 * references, so books keep living wherever the reader saved them; everything
 * it hands back is imported, not just the first file. Only a platform that
 * cannot produce a reference falls back to the plain file input, which has to
 * store a copy.
 */
async function importFromPlatform() {
  let picks = [];
  try {
    picks = await sources.pickBookFiles({ multiple: true });
  } catch (error) {
    // A picker that could not run is not a cancellation: the platform never
    // showed one, so the WebView's own file chooser takes over. A picker the
    // reader actually cancelled resolves to an empty list and stays quiet.
    console.warn("Platform picker failed, using the file chooser", error);
    $("#pdfFile").click();
    return;
  }
  if (!picks.length) return;
  for (let i = 0; i < picks.length; i += 1) {
    const pick = picks[i];
    const linkable = pick.persisted !== false;
    try {
      // A linked PDF never has to be pulled into memory: its fingerprint comes
      // from three windows and PDF.js reads the pages it needs. Everything else
      // (converted formats, non-seekable providers) still goes through a real
      // file.
      if (linkable && /\.pdf$/i.test(pick.name || "")) {
        const done = await importLinkedPDF(pick, {
          open: i === 0,
          stay: i > 0,
        });
        if (done) continue;
      }
      const file = await sources.fileFor(pick);
      await importPDF(file, {
        picked: linkable ? pick : null,
        open: i === 0,
        stay: i > 0,
      });
    } catch (error) {
      console.warn("Import failed", pick?.name, error);
      toast(`${pick?.name || "That file"} could not be added.`);
    }
  }
}

/** A cover image for the shelf, rendered from page one. */
async function coverFor(doc) {
  const p = await doc.getPage(1),
    vp = p.getViewport({ scale: 0.35 }),
    c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(vp.width));
  c.height = Math.max(1, Math.round(vp.height));
  await p.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  const cover = c.toDataURL("image/webp", 0.7);
  releaseCanvas(c);
  return cover;
}

/**
 * Add a linked PDF by reading windows of it, never the whole file.
 *
 * Importing used to read the entire document twice: once to fingerprint it and
 * draw a cover, then again to open it. Both steps work from a range transport
 * now, and when the book is about to be opened the parsed document is handed to
 * the reader instead of being thrown away. Returns false when this provider
 * cannot be read in ranges, so the caller can fall back to a one-shot read.
 */
async function importLinkedPDF(pick, { open = false, stay = false } = {}) {
  const reference = sources.referenceFrom(pick);
  if (sources.keepsCopy(reference)) return false;
  const info = await sources.rangeInfo(pick).catch(() => null);
  if (!info) return false;
  const reader = await sources.rangeReader(pick).catch(() => null);
  if (!reader) return false;
  showVeil(`Reading ${pick.name} on this device…`);
  let doc = null;
  let task = null;
  let worker = null;
  try {
    const parts = await reader.fingerprintParts(fingerprintWindows(info.size));
    const hash = await fingerprintFromWindows(info.size, parts);
    let existing = await store.get("pdfFiles", hash);
    if (existing && !open) {
      // The catalog entry is already complete: page count, cover and notes are
      // all here, so the only thing left is the (possibly refreshed) reference.
      // It used to parse the whole document anyway, for a cover nobody needed.
      if (sources.keepsCopy(existing.source)) {
        existing.source = reference;
        delete existing.data;
        await sources.rememberSource(hash, reference, pick);
        await store.put("pdfFiles", existing);
      }
      reader.abort();
      if (!stay) await renderHome();
      toast("This book is already on your shelf.");
      return true;
    }
    const { transport, failed, bind } = rangeTransportFor(reader);
    lastOpenInfo = {
      mode: "range",
      disableAutoFetch: true,
      disableStream: true,
      size: info.size,
    };
    worker = readerWorker();
    task = pdfjs.getDocument({
      ...pdfOptions,
      range: transport,
      length: info.size,
      disableAutoFetch: true,
      disableStream: true,
      worker,
    });
    bind(task);
    const opened = await withTimeout(
      Promise.race([task.promise, failed]),
      OPEN_TIMEOUT,
    );
    if (!opened.ok) {
      reader.abort();
      task.destroy().catch(() => {});
      retireWorker(worker);
      // A password or a broken file is a real answer from a worker that is
      // working: handing it back to the caller as "cannot link" made the app
      // read the whole file again and fail a second, slower way.
      if (!(opened.error instanceof RangeUnavailable))
        throw opened.error || new PdfStalled("reading the book");
      return false;
    }
    doc = opened.value;
    if (!existing) {
      existing = {
        pdfHash: hash,
        title: (pick.name || "Book.pdf").replace(/\.[^.]+$/, ""),
        sourceName: pick.name,
        sourceFormat: "pdf",
        pageCount: doc.numPages,
        fileSize: info.size,
        cover: await coverFor(doc),
        importedAt: Date.now(),
        source: reference,
      };
      await sources.rememberSource(hash, reference, pick);
      await store.put("pdfFiles", existing);
    } else if (sources.keepsCopy(existing.source)) {
      existing.source = reference;
      delete existing.data;
      await sources.rememberSource(hash, reference, pick);
      await store.put("pdfFiles", existing);
    }
    if (open) {
      // Hand the parsed document over: no second read, no second parse. The
      // previous hand-off was never consumed (another tap opened something
      // else), so its document and worker go first — otherwise every such tap
      // leaked a worker.
      if (pendingDoc) {
        pendingDoc.reader?.abort?.();
        await pendingDoc.task?.destroy?.().catch(() => {});
        retireWorker(pendingDoc.worker);
        pendingDoc = null;
      }
      pendingDoc = { pdfHash: hash, doc, task, transport, reader, worker };
      doc = null;
      task = null;
      worker = null;
      await openBook(existing);
    } else {
      // The catalog entry is complete; this document was only needed for its
      // page count and cover. Its reader and its worker go with it.
      reader.abort();
      await task.destroy().catch(() => {});
      retireWorker(worker);
      worker = null;
      task = null;
      doc = null;
      if (!stay) await renderHome();
    }
    toast("Your book is ready. Make yourself at home.");
    return true;
  } catch (error) {
    reader.abort();
    if (task) await task.destroy().catch(() => {});
    task = null;
    doc = null;
    retireWorker(worker);
    // Only a provider that cannot answer a range is worth re-reading in one
    // piece. A missing book, a revoked grant and every other error are real
    // answers and are reported as such.
    if (
      error instanceof sources.SourceUnavailable ||
      !(error instanceof RangeUnavailable)
    ) {
      console.warn("Linked import failed", error);
      throw error;
    }
    // A provider that cannot seek is not a broken book: the caller reads it
    // the old way instead.
    console.warn("Range read unavailable, falling back", error);
    return false;
  } finally {
    hideVeil();
  }
}
function startBookImport() {
  if (!sources.canReference()) {
    $("#pdfFile").click();
    return;
  }
  run(importFromPlatform)();
}
on("import", startBookImport);
$("#homeImport").onclick = startBookImport;
$("#homeBackup").onclick = run(() => showVault());
$("#crumbHome").onclick = run(() => showHome());
$("#homeBrand").onclick = run(() => showHome());
// Page turns are swipes, the arrow keys, or typing a page number: there are no
// arrow buttons beside the page any more.
on("sound", async () => {
  muted = !muted;
  pageAudio.setMuted(muted);
  updateSoundButton();
  if (!muted) pageAudio.unlock();
  await store.put("settings", muted, "pageSoundMuted");
  toast(muted ? "Page sounds off." : "Recorded page sounds on.");
});
on("focus", () => {
  autoFocus = false;
  fullscreen = !document.body.classList.contains("focus-mode");
  if (fullscreen) {
    document.body.classList.add("focus-mode");
    $("#focus").innerHTML = icon("minimize") + "<span>Exit focus</span>";
    $("#focusPanel").hidden = true;
    $("#focusTools").setAttribute("aria-expanded", "false");
  } else leaveFocusMode();
  refreshIcons();
  setTimeout(() => {
    clearPageCache();
    render().catch(fail);
  }, 240);
});
on("filmToggle", () => {
  setFilmstripCollapsed(!filmstripCollapsed);
  refitAfterShutter();
});
$("#pageInput").onchange = run((e) => go(+e.target.value));
// A rotated phone or a resized window must never leave the reference panel
// hanging off the edge it was dragged to.
window.addEventListener("resize", () => {
  const panel = $("#reference");
  if (!panel || panel.hidden) return;
  applyReferenceBox(
    {
      left: panel.offsetLeft,
      top: panel.offsetTop,
      width: panel.offsetWidth,
      height: panel.offsetHeight,
    },
    { persist: false },
  );
});
$("#drawerBackdrop").onclick = () => {
  closeToc();
  closeDrawer();
};
$("#pdfFile").onchange = run(async (e) => {
  const files = [...e.target.files].filter((f) => {
    if (supportsBook(f.name)) return true;
    toast(`Unsupported file: ${f.name}`);
    return false;
  });
  // The first book opens; the rest join the shelf without taking the reader
  // away from it.
  for (const [i, f] of files.entries())
    await importPDF(f, { open: i === 0, stay: i > 0 });
  e.target.value = "";
});
$("#vaultFile").onchange = run(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  await save();
  await store.restoreVault(JSON.parse(await file.text()));
  // Restoring on the shelf means there is no book to reopen: this used to call
  // openBook(undefined) and crash inside the relink dialog.
  if (book) {
    state = null;
    await openBook(book);
  } else {
    await renderHome();
  }
  $("#dialog").close();
  toast("Your reading history and notes have been restored.");
  e.target.value = "";
});
document.addEventListener("click", (e) => {
  if (
    !e.target.closest("#popover,#theme,#layout,#more,#export,#resumePopover")
  ) {
    $("#popover").hidden = true;
    $("#resumePopover").hidden = true;
  }
});
document.addEventListener("keydown", (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (e.key === "Escape") {
    if ($("#dialog").open) return;
    closeDrawer();
    $("#popover").hidden = true;
    $("#resumePopover").hidden = true;
    if (document.body.classList.contains("focus-mode")) leaveFocusMode();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    showSearch();
    return;
  }
  if (typing || $("#dialog").open || !ready) return;
  const k = e.key.toLowerCase();
  if (k === "arrowright") go(page + (rtl ? -1 : 1), true).catch(fail);
  if (k === "arrowleft") go(page - (rtl ? -1 : 1), true).catch(fail);
});
let resizeTimer,
  autoFocus = false;
function syncFocusWithViewport() {
  if (!pdf || !autoFocus) return;
  const narrow = matchMedia("(max-width: 700px)").matches;
  const focused = document.body.classList.contains("focus-mode");
  if (!narrow && focused) {
    // A phone layout turned this on; a desktop window has room for the rail,
    // toolbar and footer again.
    document.body.classList.remove("focus-mode");
    fullscreen = false;
    $("#focusPanel").hidden = true;
    $("#focusTools").setAttribute("aria-expanded", "false");
    $("#focus").innerHTML = icon("maximize") + "<span>Focus mode</span>";
    refreshIcons();
  } else if (narrow && !focused) {
    document.body.classList.add("focus-mode", "focus-filmstrip");
    fullscreen = true;
  }
}
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  if (curl.running) curl.cancel();
  resizeTimer = setTimeout(() => {
    if (!pdf) return;
    syncFocusWithViewport();
    if (!$("#reference").hidden) fitReferenceCanvas();
    clearPageCache();
    dropComposites();
    // The strip's buttons change width at the phone breakpoint, so the virtual
    // track has to be re-measured with them.
    if (!$("#filmstrip").hidden) {
      measureFilmMetrics();
      applyFilmSpacers();
      centerFilmOnPage();
    }
    if (isScrollMode()) {
      // A rotation changes the column width, and every live raster in the strip
      // was drawn at the old one. Rebuild at the new width and put the reader
      // back on the page they were on.
      const keep = page;
      destroyScrollStack();
      render()
        .then(() => {
          if (!isScrollMode() || pdf == null || page !== keep) return;
          scrollToSlot(keep, false);
          syncScrollChrome();
        })
        .catch(fail);
      return;
    }
    render().catch(fail);
  }, 250);
});
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installEvent = e;
});
document.addEventListener("visibilitychange", () => {
  pageAudio.setBackgrounded(document.hidden);
  if (document.hidden) {
    hiddenSince = Date.now();
    clearTimeout(saveTimer);
    save().catch(fail);
    return;
  }
  if (state) {
    sessionStart = Date.now();
    baseSeconds = state.totalReadingTimeSeconds || 0;
  }
  resumeFromBackground();
});

/**
 * Coming back from hours in the background is where a suspended PDF.js worker
 * shows up: the document is still open, and every request into it hangs. A
 * short probe decides whether to carry on or rebuild, so the reader never sits
 * behind "Preparing your pages…" after a cold return.
 */
function resumeFromBackground() {
  const away = hiddenSince ? Date.now() - hiddenSince : 0;
  hiddenSince = 0;
  if (!pdf || !book) return;
  if (document.body.classList.contains("at-home")) return;
  const needsProbe = away >= RESUME_PROBE_AFTER || pdfStallSuspected;
  if (!needsProbe) return;
  pdfStallSuspected = false;
  run(healStalledWorker)();
}
window.addEventListener("pagehide", () => {
  pageAudio.stop();
  save().catch(() => {});
});
setInterval(() => {
  // Sitting on the shelf is not reading: this used to inflate the reading clock
  // and write to IndexedDB every half minute while the app was untouched.
  if (
    ready &&
    !document.hidden &&
    !document.body.classList.contains("at-home")
  ) {
    updateReadingStats();
    save().catch(fail);
  }
}, 30000);
// Drop files anywhere without navigating away from the reading room.
window.addEventListener("dragover", (e) => {
  e.preventDefault();
});
window.addEventListener(
  "drop",
  run(async (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => supportsBook(f.name));
    for (const [i, f] of files.entries())
      await importPDF(f, { open: i === 0, stay: i > 0 });
  }),
);
/**
 * Fingerprint a picked file without reading all of it.
 *
 * A linked PDF only needs three windows — the same three the importer uses — so
 * confirming "yes, this is the book you meant" on a re-link costs 200 KB
 * instead of 100 MB. Anything we cannot read in ranges is read whole.
 */
async function fingerprintPick(pick) {
  const info = await sources.rangeInfo(pick).catch(() => null);
  if (info?.size) {
    const reader = await sources.rangeReader(pick).catch(() => null);
    if (reader) {
      try {
        const parts = await reader.fingerprintParts(
          fingerprintWindows(info.size),
        );
        return await fingerprintFromWindows(info.size, parts);
      } catch {
        /* fall through to the whole-file path */
      }
    }
  }
  const file = await sources.fileFor(pick);
  return store.fingerprint(await file.arrayBuffer());
}
async function openWithUrl(url) {
  if (!url || !/^(content|file):/i.test(url)) return;
  let guessedName = url.split("/").pop() || "";
  try {
    guessedName = decodeURIComponent(guessedName);
  } catch {
    /* a stray % in a provider's path is not a reason to refuse the file */
  }
  // A PDF Android handed us with a durable grant needs no copy at all: link
  // it and open it straight from where it already lives. Reading it through
  // `convertFileSrc` first meant a 100 MB share was copied into WebView RAM
  // before the reader had even looked at it.
  const adopted = await sources.adoptUri(url, guessedName).catch(() => null);
  if (adopted && /\.pdf$/i.test(adopted.name || "")) {
    adopted.persisted = true;
    if (await importLinkedPDF(adopted, { open: true })) return true;
  }
  const response = await fetch(Capacitor.convertFileSrc(url));
  if (!response.ok) throw new Error("That document could not be opened.");
  const blob = await response.blob();
  const typeToExtension = {
    "application/pdf": "pdf",
    "application/epub+zip": "epub",
    "application/x-mobipocket-ebook": "mobi",
    "application/vnd.comicbook+zip": "cbz",
    "image/vnd.djvu": "djvu",
    "text/plain": "txt",
    "text/html": "html",
  };
  let name = guessedName;
  if (!name || !supportsBook(name))
    name = `Shared document.${typeToExtension[blob.type] || "pdf"}`;
  const file = new File([blob], name, { type: blob.type || "application/pdf" });
  if (!supportsBook(file.name)) {
    toast("That file type is not supported yet.");
    return false;
  }
  // If Android lets us keep the file itself, remember it instead of copying
  // the shared document into the vault.
  await importPDF(file, { picked: adopted });
  return true;
}

/** Register the app-level listeners. Returns the module for the launch URL. */
async function listenForSharedDocuments() {
  if (!store.isNative()) return null;
  let App;
  try {
    ({ App } = await import("@capacitor/app"));
  } catch {
    return null;
  }
  App.addListener("appUrlOpen", (event) => {
    openWithUrl(event.url).catch(fail);
  }).catch(() => {});
  // Android can stop and restart the WebView without a real page unload, so
  // persist the reading position on every background trip and keep the clock
  // honest when the reader comes back.
  App.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) {
      hiddenSince = Date.now();
      save().catch(() => {});
      return;
    }
    if (state) {
      sessionStart = Date.now();
      baseSeconds = state.totalReadingTimeSeconds || 0;
    }
    rotateArtwork();
    resumeFromBackground();
  }).catch(() => {});
  // Never the bare plugin: `App` is Capacitor's Proxy, and awaiting anything
  // that *returns* it makes the promise machinery probe `App.then`. The proxy
  // answers that probe with a bridge call to a native method that does not
  // exist, so neither resolve nor reject ever runs and `init()` waits for ever
  // on Android. A plain object cannot be mistaken for a thenable.
  return { app: App };
}

async function init() {
  await store.openDB();
  // Registered before anything can be opened: a back press or a file shared
  // from another app during the first launch used to arrive before these
  // listeners existed, and did nothing at all.
  // A native bridge call that never answers must not cost the reader the app:
  // the back listener and the launch URL are conveniences, not prerequisites.
  await withTimeout(installBackHandler(), 2000);
  // Only the listeners here: a cold "Open with" launch used to be handled at
  // this point, opened the shared book against uninitialised settings, and was
  // then torn down by the showHome()/resume that follows. The launch URL is
  // read once everything is ready, and a book it opened wins over the shelf.
  const sharedApp =
    (await listenForSharedDocuments().catch(() => null))?.app || null;
  // Independent settings in one batch: on a phone every read is a round trip
  // into IndexedDB, and eight of them in a row were a visible part of the cold
  // start before the shelf could paint.
  // `undefined` means the reader has never chosen; a stored `null` means they
  // chose "No background" and must not be handed the built-in room again.
  const [
    savedMuted,
    savedFilmstrip,
    savedTrim,
    savedBackground,
    savedLibrary,
    savedEdgeTap,
    savedPreserve,
    savedNativeVault,
  ] = await Promise.all([
    store.get("settings", "pageSoundMuted"),
    store.get("settings", "filmstripCollapsed"),
    store.get("settings", "trimMargins"),
    store.get("settings", "readerBackground"),
    store.get("settings", "backgroundLibrary"),
    store.get("settings", "edgeTapTurn"),
    store.get("settings", "preserveImages"),
    store.get("settings", "nativeAutoBackup"),
  ]);
  muted = !!savedMuted;
  filmstripCollapsed = !!savedFilmstrip;
  trimMargins = !!savedTrim;
  document.body.classList.toggle("trim-margins", trimMargins);
  pageAudio.setMuted(muted);
  pageAudio.setBackgrounded(document.hidden);
  updateSoundButton();
  background = ["black", "charcoal", "forest", "parchment"].includes(
    savedBackground,
  )
    ? savedBackground
    : "black";
  applyBackground();
  // A library written before the built-in rooms existed has no `userCustomized`
  // mark and no choice in it: it is a default that was saved, not a preference,
  // and the reader who never touched it gets the candlelit stacks and the oak
  // desk like every new install. A record with a mark, or with any choice of
  // its own ("No background" included), wins for good.
  const legacyDefault =
    savedLibrary !== undefined &&
    !savedLibrary?.userCustomized &&
    !savedLibrary?.home &&
    !savedLibrary?.reader &&
    !savedLibrary?.images?.length;
  artwork =
    savedLibrary === undefined || legacyDefault
      ? {
          ...DEFAULT_LIBRARY,
          ...(legacyDefault ? savedLibrary : {}),
          home: "builtin-candles",
          reader: "builtin-desk-oak",
          // A record that never chose anything may still carry a dim from an
          // older default (0.62 was the candlelit room once): the upgraded room
          // is meant to be bright and rich, so the default's own dim wins.
          dim: legacyDefault
            ? DEFAULT_LIBRARY.dim
            : (savedLibrary?.dim ?? DEFAULT_LIBRARY.dim),
        }
      : { ...EMPTY_LIBRARY, ...savedLibrary };
  applyArtwork();
  // Only an explicit "off" turns either convenience off: the reader who has
  // never touched the switch gets the behaviour the switch promises.
  edgeTapTurn = savedEdgeTap !== false;
  preserveImages = savedPreserve !== false;
  document.body.classList.toggle("preserve-images", preserveImages);
  navigator.storage?.persist?.().catch(() => {});
  nativeVaultEnabled = store.isNative() && !!savedNativeVault;

  // A cold start lands in the library. A WebView that Android reloaded while
  // the reader was open (a brief minimise, a memory trim) resumes that book
  // instead, so the reader never loses its place; an explicit trip to the
  // library clears the marker.
  // A file shared into the app before it started: `Open with` hands it over as
  // the launch URL. Handled here — settings, background and the sample book
  // already exist — and it wins over the shelf and over the resume marker, so
  // the book opens once, on a reader that is fully awake.
  let launchedBook = false;
  if (sharedApp) {
    const launch = await withTimeout(sharedApp.getLaunchUrl(), 2000);
    if (launch.ok && launch.value?.url)
      launchedBook = await openWithUrl(launch.value.url).catch(() => false);
  }
  const resumeHash = launchedBook ? null : rememberReaderHash();
  if (!launchedBook) document.body.classList.add("at-home");
  // Import the sample book before the library paints so the first frame
  // already shows a cover and a Continue-reading card.
  if (!(await store.all("pdfFiles")).length) {
    const data = await makeDemo();
    await importPDF(
      new File([data], "The art of paying attention.pdf", {
        type: "application/pdf",
      }),
      { open: false },
    );
  }
  if (!launchedBook) await showHome();
  if (resumeHash) {
    const recent = await store.get("pdfFiles", resumeHash);
    if (recent) await openBook(recent);
  }
  // The guided tour belongs to the very first open only; dismissing it once
  // (skip, finish or the close button) is enough for it never to return.
  if (!resumeHash && !launchedBook && !(await tutorialSeenFlag())) {
    await markTutorialSeen();
    showTutorial(0);
  }

  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    // A native install is served from the APK's own assets and must never be
    // shadowed by a service worker; a browser install is the opposite. Old
    // native builds could leave a worker behind, so native cleans up after
    // itself on every start (it is a no-op once nothing is registered).
    if (store.isNative()) await clearNativeWebCaches();
    else
      navigator.serviceWorker
        .register(import.meta.env.BASE_URL + "sw.js")
        .catch(() => {});
  }
}
init().catch(fail);

/**
 * Unregister service workers and drop the app's own Cache Storage entries.
 * IndexedDB — books, notes, highlights, reading positions — is deliberately
 * untouched: this cleans the shell, never the library.
 */
async function clearNativeWebCaches() {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations.map((registration) =>
        registration.unregister().catch(() => false),
      ),
    );
    if (typeof caches === "undefined") return;
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => /^flipvault-/i.test(name))
        .map((name) => caches.delete(name).catch(() => false)),
    );
  } catch {
    /* a locked-down WebView simply has nothing to clean */
  }
}
/* ── 1.1 continuous vertical scroll ──────────────────────────────────────────
 * A webtoon is one very tall page after another: the fold, the spread and every
 * gesture built on them assume a page that fits on the screen. Scroll mode
 * renders the same rasters into a virtualised stack instead, and keeps the page
 * number, the filmstrip, the progress readout and the saved position pointed at
 * whatever the middle of the viewport is showing.
 */
let scrollDoc = null;
let scrollSyncTimer = 0;
function isScrollMode() {
  return mode === "scroll";
}
function scrollStackEl() {
  return $("#scrollStack");
}
/** Slots are sized from the paper's own shape, so they can be laid out before
 * any of them has been rasterised. */
function scrollPageWidth() {
  const stack = scrollStackEl();
  const base = Math.max(120, Math.round(stack?.clientWidth || innerWidth));
  // A zoomed strip scales its column: the raster has to follow the CSS width
  // the page is actually drawn at, or zooming in only magnifies a blur.
  return Math.round(Math.min(base, 860) * Math.max(1, zoom));
}
/**
 * Zoom the strip. `--scroll-zoom` drives the layout and the rasters together;
 * they are rebuilt once the pinch has settled, not on every frame of it.
 */
let scrollZoomTimer = 0;
function setScrollZoom(next, { settle = true } = {}) {
  if (!isScrollMode()) return;
  const clamped = Math.max(1, Math.min(3, Number(next) || 1));
  if (Math.abs(clamped - zoom) < 0.01) return;
  zoom = clamped;
  const viewport = $("#bookViewport");
  viewport.style.setProperty("--scroll-zoom", String(clamped));
  viewport.classList.toggle("strip-zoomed", clamped > 1.01);
  updateScrollChip();
  if (!settle) return;
  clearTimeout(scrollZoomTimer);
  scrollZoomTimer = setTimeout(refreshScrollRasters, 200);
}
function resetScrollZoom() {
  if (!isScrollMode()) return;
  zoom = 1;
  $("#bookViewport").style.setProperty("--scroll-zoom", "1");
  $("#bookViewport").classList.remove("strip-zoomed");
  updateScrollChip();
  refreshScrollRasters();
}
$("#bookViewport").addEventListener(
  "wheel",
  (event) => {
    if (!isScrollMode() || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    setScrollZoom(zoom - Math.sign(event.deltaY) * 0.25, { settle: false });
    clearTimeout(scrollZoomTimer);
    scrollZoomTimer = setTimeout(refreshScrollRasters, 200);
  },
  { passive: false },
);
/* Two fingers on a strip zoom it. One finger still scrolls, and a double-tap
 * still belongs to the rail — the two never compete. */
const scrollPointers = new Map();
let scrollPinch = null;
$("#scrollStack").addEventListener(
  "pointerdown",
  (event) => {
    if (!isScrollMode()) return;
    scrollPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (scrollPointers.size === 2) {
      const [a, b] = [...scrollPointers.values()];
      scrollPinch = {
        start: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        zoom,
      };
    }
  },
  { passive: true },
);
$("#scrollStack").addEventListener(
  "pointermove",
  (event) => {
    if (!scrollPointers.has(event.pointerId)) return;
    scrollPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!scrollPinch || scrollPointers.size < 2) return;
    const [a, b] = [...scrollPointers.values()];
    const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    setScrollZoom((scrollPinch.zoom * distance) / scrollPinch.start, {
      settle: false,
    });
  },
  { passive: true },
);
const endScrollPointer = (event) => {
  if (!scrollPointers.has(event.pointerId)) return;
  scrollPointers.delete(event.pointerId);
  if (scrollPinch && scrollPointers.size < 2) {
    scrollPinch = null;
    clearTimeout(scrollZoomTimer);
    scrollZoomTimer = setTimeout(refreshScrollRasters, 160);
  }
};
$("#scrollStack").addEventListener("pointerup", endScrollPointer, {
  passive: true,
});
$("#scrollStack").addEventListener("pointercancel", endScrollPointer, {
  passive: true,
});
function scrollAspect() {
  const known = cache.get(page)?.aspect || cache.get(1)?.aspect;
  return known || 0.737;
}
/** Is this raster still owned by the page cache? */
function entryIsCached(entry) {
  for (const value of cache.values()) if (value === entry) return true;
  return false;
}
/** Let go of a slot's rasters. A raster the page cache still owns stays. */
function releaseScrollSlotImage(slot) {
  if (!slot) return;
  if (slot.canvas) {
    releaseCanvas(slot.canvas);
    slot.canvas.remove();
    slot.canvas = null;
  }
  if (slot.preserve) {
    resetPreserveLayer(slot.preserve);
    slot.preserve.remove();
    slot.preserve = null;
  }
  if (slot.text) slot.text.replaceChildren();
  if (slot.hl) slot.hl.replaceChildren();
  if (slot.search) slot.search.replaceChildren();
  if (slot.selection) slot.selection.replaceChildren();
  const entry = slot.entry;
  slot.entry = null;
  slot.doc = null;
  if (!entry || entryIsCached(entry)) return;
  releaseCanvas(entry.canvas);
  try {
    entry.pdfPage?.cleanup?.();
  } catch {
    /* already released */
  }
}
/** The page numbers with something on screen right now. */
function scrollVisibleSet() {
  const stack = scrollStackEl();
  if (!stack || !scrollSlots.size) return [];
  const top = stack.scrollTop,
    bottom = top + stack.clientHeight;
  const list = [];
  for (const [n, slot] of scrollSlots) {
    if (!slot.el) continue;
    if (slot.el.offsetTop + slot.el.offsetHeight < top) continue;
    if (slot.el.offsetTop > bottom) continue;
    list.push(n);
  }
  return list;
}
/**
 * A book this long is not mounted page by page.
 *
 * 8,000 slots is 8,000 layout boxes, and every scroll event measured all of
 * them. Up to SCROLL_VIRTUAL_MAX the whole book is in the DOM (the common case,
 * and what selection, search and the text layer expect); past it only the
 * pages near the reader exist, with spacers standing in for the rest.
 */
const SCROLL_VIRTUAL_MAX = 300;
const SCROLL_WINDOW = 120;
let scrollSpan = { start: 1, end: 0 };
let scrollGen = 0;
const scrollPending = new Map();
function scrollWindow(max) {
  return Math.max(60, Math.min(SCROLL_WINDOW, max));
}
function scrollRange(center = page) {
  const total = pdf?.numPages || 0;
  if (!total) return { start: 1, end: 0 };
  if (total <= SCROLL_VIRTUAL_MAX) return { start: 1, end: total };
  const size = scrollWindow(SCROLL_WINDOW);
  const half = Math.floor(size / 2);
  const start = Math.max(1, Math.min(center - half, total - size + 1));
  return { start, end: Math.min(total, start + size - 1) };
}
function scrollSlotPitch() {
  const stack = scrollStackEl();
  const slot = scrollSlots.values().next().value?.el;
  if (slot?.offsetHeight) {
    const gap = parseFloat(getComputedStyle(slot).marginTop || "0") || 0;
    return slot.offsetHeight + gap;
  }
  const aspect = scrollAspect() || 0.737;
  const width = Math.min(Math.max(120, stack?.clientWidth || innerWidth), 860);
  return Math.max(40, Math.round(width / aspect));
}
function scrollSpacers() {
  const stack = scrollStackEl();
  return {
    stack,
    top: stack?.querySelector(".scroll-spacer-top"),
    bottom: stack?.querySelector(".scroll-spacer-bottom"),
  };
}
/** Spacers put page k back at its true offset in the whole book. */
function applyScrollSpacers() {
  const { top, bottom } = scrollSpacers();
  const total = pdf?.numPages || 0;
  const { start, end } = scrollSpan;
  const pitch = scrollSlotPitch();
  if (top) {
    top.hidden = !(start > 1);
    top.style.height = start > 1 ? `${(start - 1) * pitch}px` : "0px";
  }
  if (bottom) {
    const after = end > 0 ? total - end : 0;
    bottom.hidden = !(after > 0);
    bottom.style.height = after > 0 ? `${after * pitch}px` : "0px";
  }
}
function makeScrollSlot(n, aspect) {
  const slot = document.createElement("div");
  slot.className = "scroll-page";
  slot.dataset.page = String(n);
  slot.style.aspectRatio = String(aspect);
  return slot;
}
async function buildScrollStack() {
  const stack = scrollStackEl();
  if (!stack || !pdf) return;
  destroyScrollStack();
  stack.hidden = false;
  scrollGen += 1;
  // The page's own shape, read from the document rather than from a raster that
  // may not exist yet: slots laid out on a guess jumped when they were painted.
  let aspect = scrollAspect();
  try {
    const got = await withTimeout(pdf.getPage(1), PAGE_TIMEOUT);
    if (got.ok) {
      const view = got.value.getViewport({ scale: 1 });
      if (view.width > 0 && view.height > 0) aspect = view.width / view.height;
      try {
        got.value.cleanup?.();
      } catch {
        /* already released */
      }
    }
  } catch {
    /* the fallback aspect is good enough to lay out a slot */
  }
  const total = pdf.numPages;
  scrollSpan = scrollRange(page);
  // The sampled shape is known now, so the strip can drop its seams before it
  // paints its first page.
  document.body.dataset.strip = "";
  applyStripFlag();
  const frag = document.createDocumentFragment();
  if (scrollSpan.start > 1 || scrollSpan.end < total) {
    const spacer = document.createElement("div");
    spacer.className = "scroll-spacer scroll-spacer-top";
    frag.append(spacer);
  }
  for (let n = scrollSpan.start; n <= scrollSpan.end; n += 1)
    frag.append(makeScrollSlot(n, aspect));
  if (scrollSpan.start > 1 || scrollSpan.end < total) {
    const spacer = document.createElement("div");
    spacer.className = "scroll-spacer scroll-spacer-bottom";
    frag.append(spacer);
  }
  stack.append(frag);
  scrollSlots.clear();
  for (const el of stack.querySelectorAll(".scroll-page")) {
    el.style.aspectRatio = String(aspect);
    scrollSlots.set(+el.dataset.page, {
      el,
      canvas: null,
      hl: null,
      preserve: null,
      text: null,
      search: null,
      selection: null,
      ui: null,
      entry: null,
      doc: null,
      textQueued: false,
    });
  }
  applyScrollSpacers();
  scrollObserver = new IntersectionObserver(
    (entries) => {
      for (const item of entries) {
        if (!item.isIntersecting) continue;
        const n = +item.target.dataset.page;
        if (n > 0) paintScrollPage(n).catch(() => {});
      }
    },
    { root: stack, rootMargin: "600px 0px", threshold: 0 },
  );
  for (const slot of scrollSlots.values()) scrollObserver.observe(slot.el);
  stack.addEventListener("scroll", onScrollStackScroll, { passive: true });
  cropBoxes.clear();
  // Without this every render compared `scrollDoc` with the document, found
  // them different, and tore the whole strip down and rebuilt it — once per
  // turn, on a book whose strip is hundreds of slots.
  scrollDoc = pdf;
}
/**
 * Move the mounted window over a very long book, keeping every mounted page at
 * its true offset by growing one spacer as the other shrinks: the scroll
 * position never has to be corrected, because nothing above it moved.
 */
function shiftScrollWindow(center, { force = false } = {}) {
  const stack = scrollStackEl();
  if (!stack || !pdf) return false;
  const next = scrollRange(center);
  if (!next.end) return false;
  const { start, end } = scrollSpan;
  if (!force && next.start === start && next.end === end) return false;
  const overlaps = next.start <= end && next.end >= start && start > 0;
  if (!overlaps) {
    // A jump from page 3 to page 900: rebuild the window below the spacers.
    const aspect = scrollAspect();
    scrollObserver?.disconnect();
    for (const [n, slot] of scrollSlots) {
      releaseScrollSlotImage(slot);
      slot.el.remove();
    }
    scrollSlots.clear();
    const frag = document.createDocumentFragment();
    for (let n = next.start; n <= next.end; n += 1)
      frag.append(makeScrollSlot(n, aspect));
    const top = stack.querySelector(".scroll-spacer-top");
    const bottom = stack.querySelector(".scroll-spacer-bottom");
    const anchor = top || bottom;
    if (anchor) anchor.after(frag);
    else stack.append(frag);
    for (const el of stack.querySelectorAll(".scroll-page")) {
      el.style.aspectRatio = String(aspect);
      scrollSlots.set(+el.dataset.page, {
        el,
        canvas: null,
        hl: null,
        preserve: null,
        text: null,
        search: null,
        selection: null,
        ui: null,
        entry: null,
        doc: null,
        textQueued: false,
      });
      scrollObserver?.observe(el);
    }
    scrollSpan = { start: next.start, end: next.end };
    applyScrollSpacers();
    return true;
  }
  // Incremental: drop the pages that left the window, mount the ones that
  // entered it, and let the spacers take up the difference.
  const aspect = scrollAspect();
  const top = stack.querySelector(".scroll-spacer-top");
  for (let n = start; n < next.start; n += 1) {
    const slot = scrollSlots.get(n);
    if (!slot) continue;
    releaseScrollSlotImage(slot);
    slot.el.remove();
    scrollSlots.delete(n);
  }
  for (let n = next.end + 1; n <= end; n += 1) {
    const slot = scrollSlots.get(n);
    if (!slot) continue;
    releaseScrollSlotImage(slot);
    slot.el.remove();
    scrollSlots.delete(n);
  }
  const insertFirst = (el) => {
    const first = stack.querySelector(".scroll-page");
    if (first) first.before(el);
    else top?.after(el) || stack.append(el);
  };
  for (let n = next.start; n < start; n += 1) {
    const el = makeScrollSlot(n, aspect);
    insertFirst(el);
    scrollSlots.set(n, {
      el,
      canvas: null,
      hl: null,
      preserve: null,
      text: null,
      search: null,
      selection: null,
      ui: null,
      entry: null,
      doc: null,
      textQueued: false,
    });
    scrollObserver?.observe(el);
  }
  let tail = stack.querySelector(".scroll-page:last-of-type");
  for (let n = end + 1; n <= next.end; n += 1) {
    const el = makeScrollSlot(n, aspect);
    if (tail && tail.parentElement === stack) tail.after(el);
    else stack.append(el);
    tail = el;
    scrollSlots.set(n, {
      el,
      canvas: null,
      hl: null,
      preserve: null,
      text: null,
      search: null,
      selection: null,
      ui: null,
      entry: null,
      doc: null,
      textQueued: false,
    });
    scrollObserver?.observe(el);
  }
  scrollSpan = { start: next.start, end: next.end };
  applyScrollSpacers();
  return true;
}
function destroyScrollStack() {
  const stack = scrollStackEl();
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }
  stack?.removeEventListener("scroll", onScrollStackScroll);
  scrollSyncTimer && clearTimeout(scrollSyncTimer);
  scrollSyncTimer = 0;
  scrollJumpLockUntil = 0;
  scrollGen += 1;
  scrollPending.clear();
  for (const slot of scrollSlots.values()) releaseScrollSlotImage(slot);
  scrollSlots.clear();
  scrollSpan = { start: 1, end: 0 };
  if (stack) {
    stack.hidden = true;
    stack.replaceChildren();
  }
  scrollDoc = null;
}
/** Where page `n` sits in the strip's scroll space (spacers included). */
function scrollSlotTop(n) {
  const slot = scrollSlots.get(n);
  const stack = scrollStackEl();
  if (!slot || !stack) return null;
  const first = stack.querySelector(".scroll-page");
  return slot.el.offsetTop - (first?.offsetTop || 0);
}
/**
 * A programmatic jump just before a scroll event must not be undone by it:
 * `syncScrollPosition()` would read whatever page the animation is passing
 * through and overwrite the page the reader asked for.
 */
let scrollJumpLockUntil = 0;
function scrollToSlot(n, animate = false) {
  const stack = scrollStackEl();
  if (!stack) return;
  if (scrollSlots.has(n)) {
    const slot = scrollSlots.get(n);
    // The slot is a record (`{ el, canvas, … }`), so its position lives on `el`.
    // Reading `slot.offsetTop` gave undefined, and `scrollTo({ top: NaN })` is a
    // no-op: jumping to a page in the strip never went anywhere.
    scrollJumpLockUntil = Date.now() + (animate ? 450 : 120);
    stack.scrollTo({
      top: Math.max(0, slot.el?.offsetTop || 0),
      behavior: animate ? "smooth" : "auto",
    });
    return;
  }
  // The page is outside the mounted window: move the window there and let the
  // spacers put it at its true offset, then scroll to the slot.
  if (!shiftScrollWindow(n, { force: true })) return;
  const slot = scrollSlots.get(n);
  if (!slot) return;
  scrollJumpLockUntil = Date.now() + (animate ? 450 : 120);
  stack.scrollTo({
    top: Math.max(0, slot.el?.offsetTop || 0),
    behavior: "auto",
  });
}
function onScrollStackScroll() {
  if (scrollSyncTimer) return;
  scrollSyncTimer = setTimeout(() => {
    scrollSyncTimer = 0;
    syncScrollPosition();
  }, 110);
}
/** The page crossing the middle of the viewport, by binary search on offsetTop. */
function scrollMiddlePage(stack) {
  const slots = [...scrollSlots.entries()].sort((a, b) => a[0] - b[0]);
  if (!slots.length) return page;
  const middle = stack.scrollTop + stack.clientHeight / 2;
  let lo = 0,
    hi = slots.length - 1,
    best = slots[0][0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const el = slots[mid][1].el;
    const top = el.offsetTop,
      bottom = top + el.offsetHeight;
    if (middle < top) hi = mid - 1;
    else if (middle > bottom) {
      best = slots[mid][0];
      lo = mid + 1;
    } else return slots[mid][0];
  }
  return best;
}
function syncScrollPosition() {
  const stack = scrollStackEl();
  if (!stack || !scrollSlots.size || !pdf) return;
  if (Date.now() < scrollJumpLockUntil) return;
  const best = scrollMiddlePage(stack);
  if (best === page) {
    // Still shed rasters that drifted away from the reader, which is what keeps
    // the strip to a handful of live canvases during a long scroll.
    evictScrollPages(page);
    return;
  }
  page = best;
  // The reader's new place decides what may stay in memory, so a fast scroll
  // cannot leave a trail of rasters behind it.
  evictScrollPages(page);
  syncScrollChrome();
  paintScrollPage(page).catch(() => {});
  const total = pdf.numPages;
  if (
    total > SCROLL_VIRTUAL_MAX &&
    ((scrollSpan.start > 1 && page - scrollSpan.start <= 20) ||
      (scrollSpan.end < total && scrollSpan.end - page <= 20))
  )
    shiftScrollWindow(page);
  scheduleSave();
  updateReadingStats();
  updateTocActive();
}
/**
 * Everything a scroll slot can carry, mounted the first time the slot is
 * painted: the same layers the paged reader has, so highlights, search, text
 * selection and per-page UI behave the same in a strip.
 */
function mountScrollOverlays(slot) {
  if (slot.hl) return;
  const make = (className, hidden = true) => {
    const div = document.createElement("div");
    div.className = className;
    if (hidden) div.setAttribute("aria-hidden", "true");
    slot.el.append(div);
    return div;
  };
  slot.hl = make("text-highlight-layer");
  slot.search = make("search-layer", false);
  slot.selection = make("selection-layer");
  slot.text = make("text-layer", false);
  slot.text.setAttribute("aria-label", "Selectable page text");
  slot.ui = make("page-ui");
}
/** The raster plus highlights and search marks for one slot. */
function paintScrollPageLayers(slot, n) {
  if (!state) return;
  renderHighlightOverlays();
  paintScrollSearch(slot, n);
}
function paintScrollSearch(slot, n) {
  if (!slot?.search || !state) return;
  slot.search.replaceChildren();
  if (!searchQuery || !searchHits.length) return;
  if (!slot.text?.childNodes.length) return;
  const ranges = rangesForTextMatches(slot.text, searchQuery);
  if (!ranges.length) return;
  const box = slot.el.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const firstOnPage = searchHits.findIndex((hit) => hit.page === n);
  if (firstOnPage < 0) return;
  ranges.forEach((match, index) => {
    const rects = mergeRects(relativeRects(match.range.getClientRects(), box));
    projectRects(
      slot.search,
      rects,
      `search-rect${firstOnPage + index === activeSearchHit ? " current" : ""}`,
    );
  });
}
/** Text for a slot, lazily: the reader's page first, never in bulk. */
async function queueScrollText(slot, n, entry) {
  if (!slot?.text || slot.textQueued) return;
  const pageProxy = entry?.pdfPage || slot.pdfPage;
  if (!pageProxy) return;
  slot.textQueued = true;
  const viewport = pageProxy.getViewport({ scale: 1 });
  await renderTextLayer(
    n,
    { pdfPage: pageProxy, viewport, pdfWidth: viewport.width },
    slot.text,
  ).catch(() => {});
  slot.textQueued = false;
  paintScrollSearch(slot, n);
}
/** Re-raster the slots on screen at the current column width and zoom. */
function refreshScrollRasters() {
  for (const n of scrollVisibleSet()) {
    const slot = scrollSlots.get(n);
    if (slot) releaseScrollSlotImage(slot);
  }
  for (const n of scrollVisibleSet()) paintScrollPage(n).catch(() => {});
}
/** One slot: the page raster (theme through a CSS canvas filter, exactly as the
 * paper canvas gets it), its highlights, text and preserved-image layer. */
async function paintScrollPage(n, { force = false } = {}) {
  const slot = scrollSlots.get(n);
  if (!slot || !pdf) return null;
  const doc = pdf;
  if (!force && slot.canvas && slot.doc === doc) return slot;
  const gen = scrollGen;
  const pending = scrollPending.get(n);
  if (pending && !force) return pending;
  const job = (async () => {
    const entry = await getPageCanvas(n, Math.min(zoom, 2));
    if (!entry) return null;
    if (pdf !== doc || scrollGen !== gen || !scrollSlots.has(n)) {
      if (!entryIsCached(entry)) {
        releaseCanvas(entry.canvas);
        try {
          entry.pdfPage?.cleanup?.();
        } catch {
          /* already released */
        }
      }
      return null;
    }
    // Scrolled away while it rendered: mounting it would evict the page the
    // reader is actually looking at.
    if (Math.abs(n - page) > 3) {
      if (!entryIsCached(entry)) {
        releaseCanvas(entry.canvas);
        try {
          entry.pdfPage?.cleanup?.();
        } catch {
          /* already released */
        }
      }
      return null;
    }
    const crop = rememberCrop(n, entry);
    const canvas = slot.canvas || document.createElement("canvas");
    canvas.className = "scroll-canvas";
    paintEntry(canvas, entry, crop);
    // The theme is a filter on the raster, so a slot already on screen can
    // follow a theme change without being rasterised again.
    canvas.style.filter = themeFilter();
    slot.el.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    if (!canvas.isConnected) slot.el.append(canvas);
    // Committed before any await: a second call for this page must find the
    // canvas, not append a duplicate one.
    slot.canvas = canvas;
    slot.doc = doc;
    slot.crop = crop;
    slot.pdfPage = entry.pdfPage;
    slot.pdfWidth = entry.pdfWidth;
    slot.pdfHeight = entry.pdfHeight;
    slot.entry = entry;
    mountScrollOverlays(slot);
    renderHighlightOverlays();
    queueScrollText(slot, n, entry).catch(() => {});
    // The preserved pictures are painted from the entry's own pixels while it
    // is still ours; the layer only exists when a theme actually needs it.
    const needPreserve = preserveImages && theme !== "original";
    if (needPreserve) {
      const layer = slot.preserve || document.createElement("canvas");
      layer.className = "image-preserve-layer";
      layer.id = `scrollPreserve-${n}`;
      layer.setAttribute("aria-hidden", "true");
      if (!layer.isConnected) slot.el.append(layer);
      slot.preserve = layer;
      try {
        await paintPreserveLayer(layer, n, entry, crop);
      } catch {
        /* a failed preserve pass leaves the page themed, which is harmless */
      }
    } else if (slot.preserve) {
      resetPreserveLayer(slot.preserve);
      slot.preserve = null;
    }
    // The slot already shows this raster; the page cache only keeps rasters
    // near the reader. Everything else is 8–32 MB of GPU texture that nothing
    // will ever draw again.
    if (!entryIsCached(entry)) {
      releaseCanvas(entry.canvas);
      slot.entry = null;
      try {
        entry.pdfPage?.cleanup?.();
      } catch {
        /* already released */
      }
    }
    evictScrollPages(page);
    return slot;
  })();
  scrollPending.set(n, job);
  try {
    return await job;
  } finally {
    if (scrollPending.get(n) === job) scrollPending.delete(n);
  }
}
/** Four or five live rasters is all a phone can hold. */
function evictScrollPages(center) {
  for (const [n, slot] of scrollSlots) {
    if (!slot.canvas || Math.abs(n - center) <= 2) continue;
    releaseScrollSlotImage(slot);
  }
}
function syncScrollChrome() {
  if (!pdf) return;
  $("#pageInput").value = page;
  $("#progressPercent").textContent =
    `${Math.round((page / pdf.numPages) * 100)}%`;
  $("#layout span").textContent = layoutLabel();
  syncFilmSelection();
  updateShutterLabel();
  updateScrollChip();
  applyStripFlag();
  for (const slot of scrollSlots.values())
    if (slot.canvas) slot.canvas.style.filter = themeFilter();
}
function layoutLabel() {
  return mode === "scroll"
    ? "Vertical scroll"
    : mode === "auto"
      ? "Auto spread"
      : mode === "spread"
        ? "Book spread"
        : "Single page";
}
async function renderScroll(token) {
  const stack = scrollStackEl();
  if (!stack) return;
  if (scrollDoc !== pdf || !stack.childElementCount) {
    stack.hidden = false;
    await buildScrollStack();
    if (token !== renderToken) return;
    hideVeil();
    scrollToSlot(page, false);
    syncScrollChrome();
  }
  hideVeil();
  await paintScrollPage(page);
  if (token !== renderToken) return;
  syncScrollChrome();
  scheduleSave();
}
/**
 * The one automatic decision this reader makes about layout.
 *
 * A manhwa or a webtoon is a column, not a page: pages three times taller than
 * they are wide cannot be shown whole on a phone. When the reader has never
 * chosen a layout for this book and nothing has been decided for it before,
 * four pages are measured and the strip layout is picked for them. A mixed book
 * (a normal page, a tall panel, a square) has no such shape and stays a book.
 */
async function autoDetectStrip() {
  if (!pdf || state.layoutChosen) return false;
  if ((state.readingMode || "auto") !== "auto") return false;
  const doc = pdf;
  const sample = Math.max(1, Math.min(4, doc.numPages));
  const ratios = [];
  for (let i = 1; i <= sample; i += 1) {
    let proxy = null;
    try {
      const got = await withTimeout(doc.getPage(i), PAGE_TIMEOUT);
      if (!got.ok) continue;
      proxy = got.value;
      const view = proxy.getViewport({ scale: 1 });
      if (view.width > 0 && view.height > 0)
        ratios.push(view.height / view.width);
    } catch {
      /* an unreadable page is simply not part of the sample */
    } finally {
      try {
        proxy?.cleanup?.();
      } catch {
        /* already released */
      }
    }
    if (pdf !== doc) return false;
  }
  if (!ratios.length) return false;
  const tall = ratios.some((r) => r >= 2.6);
  const columnar =
    ratios.length >= Math.min(2, doc.numPages) &&
    ratios.filter((r) => r >= 2.1).length / ratios.length >= 0.6;
  if (!tall && !columnar) return false;
  mode = "scroll";
  state.readingMode = "scroll";
  document.body.dataset.strip = "on";
  toast(
    "Vertical scroll enabled for this strip/manhwa. Change anytime in Layout.",
  );
  return true;
}

/** Every way in and out of scroll mode goes through here. */
/* ── the scroll rail ────────────────────────────────────────────────────────
 * A vertical strip has no page to turn and no margin to spare: the whole
 * screen is the book. Every control therefore lives in one glass rail pinned to
 * the right edge, hidden until the reader double-taps the page, and it fades
 * away again five seconds after they stop touching it.
 */
const SCROLL_HUD_MS = 5000;
const SCROLL_TAP_MS = 300;
let scrollHudTimer = 0;
let scrollTap = null;
function scrollOverlayOpen() {
  for (const id of [
    "#focusPanel",
    "#popover",
    "#tocDrawer",
    "#drawer",
    "#readerSearch",
    "#selectionActions",
  ]) {
    const el = $(id);
    if (el && !el.hidden) return true;
  }
  return !!document.querySelector("dialog[open]");
}
function armScrollHudTimer() {
  clearTimeout(scrollHudTimer);
  scrollHudTimer = setTimeout(() => {
    scrollHudTimer = 0;
    // A menu the reader has open is not idle time: wait for it to close.
    if (scrollOverlayOpen()) return armScrollHudTimer();
    hideScrollHud();
  }, SCROLL_HUD_MS);
}
function showScrollHud() {
  if (!isScrollMode()) return;
  document.body.classList.add("scroll-hud-open");
  armScrollHudTimer();
  updateScrollChip();
}
function hideScrollHud() {
  clearTimeout(scrollHudTimer);
  scrollHudTimer = 0;
  document.body.classList.remove("scroll-hud-open");
}
function toggleScrollHud() {
  if (document.body.classList.contains("scroll-hud-open")) hideScrollHud();
  else showScrollHud();
}
/** Keep the rail's page chip honest, and put the zoom reset away at 1x. */
function updateScrollChip() {
  const chip = $("#scrollPageChip");
  if (!chip || !pdf) return;
  const total = pdf.numPages;
  chip.hidden = !isScrollMode();
  chip.innerHTML = `<strong>${page}</strong><span>/${total}</span>`;
  const reset = $("#scrollZoomReset");
  if (reset) {
    reset.hidden = !isScrollMode() || zoom <= 1.01;
    reset.setAttribute(
      "aria-label",
      `Zoom ${zoom.toFixed(1)}× — back to fit width`,
    );
    reset.dataset.zoom = zoom.toFixed(1);
  }
}
/**
 * A tall column of panels gets no seam between them; a book of ordinary pages
 * keeps its hairline, so two pages never read as one long one.
 */
function applyStripFlag() {
  const strip = isScrollMode() && (stripBook() || (scrollAspect() || 1) < 0.48);
  document.body.dataset.strip = strip ? "on" : "off";
}
function updateReaderModeChrome() {
  const surface = $("#bookSurface"),
    stack = scrollStackEl();
  const scroll = isScrollMode();
  if (surface) surface.hidden = scroll;
  if (stack) stack.hidden = !scroll;
  $("#bookViewport").classList.toggle("scroll-mode", scroll);
  document.body.classList.toggle("scroll-layout", scroll);
  applyStripFlag();
  if (!scroll) {
    document.body.classList.remove("scroll-hud-open", "scroll-thumbs-open");
    clearTimeout(scrollHudTimer);
    scrollHudTimer = 0;
  }
  if (scroll) {
    // The strip honours zoom by scaling its column; the paged surface keeps
    // its own.
    surface?.style.setProperty("--zoom", 1);
    $("#bookViewport").classList.remove("zoomed");
    $("#bookViewport").style.setProperty("--scroll-zoom", String(zoom));
    $("#bookViewport").classList.toggle("strip-zoomed", zoom > 1.01);
  } else {
    $("#bookViewport").style.setProperty("--scroll-zoom", "1");
    $("#bookViewport").classList.remove("strip-zoomed");
  }
  updateScrollChip();
  if (!scroll && scrollSlots.size) destroyScrollStack();
}

/* ── 1.2 true per-image preservation ────────────────────────────────────────
 * The old switch was a whole-page bypass: it dropped the theme filter from the
 * paper, so the ink went black on a dark page and the photographs stayed right
 * by accident. What the reader asked for is narrower — keep the *pictures* in
 * their own colours and let the theme invert the type.
 */
const OPS = pdfjs.OPS;
const IMAGE_MIN_PX = 24;
function multiplyMatrix(m, x) {
  return [
    m[0] * x[0] + m[2] * x[1],
    m[1] * x[0] + m[3] * x[1],
    m[0] * x[2] + m[2] * x[3],
    m[1] * x[2] + m[3] * x[3],
    m[0] * x[4] + m[2] * x[5] + m[4],
    m[1] * x[4] + m[3] * x[5] + m[5],
  ];
}
function sameMatrix(a, b) {
  return a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
}
/** Every painted image on a page, as normalised page rectangles. */
async function pageImageRects(n, entry) {
  if (!entry?.pdfPage) return [];
  const hit = imageRects.get(n);
  if (hit && hit.page === entry.pdfPage) return hit.rects;
  let list;
  try {
    // Reading an operator list is a raster's worth of worker work on a linked
    // PDF: the 4 s page timeout fired on 90 MB books and the pictures were
    // simply dropped.
    const got = await withTimeout(
      entry.pdfPage.getOperatorList(),
      RENDER_TIMEOUT,
    );
    if (!got.ok) return [];
    list = got.value;
  } catch {
    return [];
  }
  if (!list?.fnArray?.length) return [];
  const view = entry.pdfPage.getViewport({ scale: 1 });
  const width = view.width || entry.pdfWidth || 1;
  const height = view.height || entry.pdfHeight || 1;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const formStack = [];
  const raw = [];
  const capture = (matrix = ctm) => {
    // The page's own viewport transform carries the CropBox origin and the
    // rotation; without it a cropped or rotated page put the pictures a few
    // percent off the marks they belong to.
    const total = multiplyMatrix(view.transform, matrix);
    const corners = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ].map(([x, y]) => [
      (total[0] * x + total[2] * y + total[4]) / width,
      (total[1] * x + total[3] * y + total[5]) / height,
    ]);
    const xs = corners.map((p) => p[0]),
      ys = corners.map((p) => p[1]);
    const x0 = Math.min(...xs),
      x1 = Math.max(...xs),
      y0 = Math.min(...ys),
      y1 = Math.max(...ys);
    // Clamp the *corners* to the page before measuring the box: clamping x and
    // w one at a time turned a picture hanging off the left edge into a box of
    // the right width in the wrong place.
    const cx0 = Math.max(0, Math.min(1, x0)),
      cx1 = Math.max(0, Math.min(1, x1)),
      cy0 = Math.max(0, Math.min(1, y0)),
      cy1 = Math.max(0, Math.min(1, y1));
    const rect = { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 };
    if (rect.w <= 0.0004 || rect.h <= 0.0004) return;
    // A 2 px floor, not the 24 px one: converters slice one illustration into a
    // stack of thin strips, and each strip on its own is not a picture.
    if (rect.w * width < 2 || rect.h * height < 2) return;
    raw.push(rect);
  };
  for (let i = 0; i < list.fnArray.length; i += 1) {
    const fn = list.fnArray[i],
      args = list.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = multiplyMatrix(ctm, args);
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject)
      capture();
    else if (fn === OPS.paintJpegXObject) capture();
    else if (fn === OPS.paintInlineImageXObjectGroup) capture();
    else if (fn === OPS.paintImageXObjectRepeat) {
      // [objId, scaleX, scaleY, [x0, y0, x1, y1, …]]: every stamp of a tiled
      // image is drawn with its own matrix, and the old code captured the same
      // rectangle `count` times at the page's own origin.
      const sx = Number(args?.[1]) || 1,
        sy = Number(args?.[2]) || 1,
        positions = Array.isArray(args?.[3]) ? args[3] : [];
      const stamps = Math.min(Math.floor(positions.length / 2), 64);
      for (let k = 0; k < stamps; k += 1)
        capture(
          multiplyMatrix(ctm, [
            sx,
            0,
            0,
            sy,
            Number(positions[k * 2]) || 0,
            Number(positions[k * 2 + 1]) || 0,
          ]),
        );
    } else if (fn === OPS.paintFormXObjectBegin) {
      // A form's own save/restore pairs balance inside it; recording the exact
      // depth means an unbalanced one can no longer corrupt the page's matrix
      // (which put every later picture in the wrong place).
      formStack.push({ depth: stack.length, ctm });
      if (Array.isArray(args?.[0])) ctm = multiplyMatrix(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) {
      const saved = formStack.pop();
      if (saved) {
        stack.length = saved.depth;
        ctm = saved.ctm;
      }
    }
    // A stencil mask (paintImageMaskXObject / …Repeat) is how PDF.js draws a
    // one-bit glyph or a filled rule: treating those as pictures repainted
    // whole headings and callout boxes in the page's own white on a dark theme.
  }
  const rects = mergeImageStrips(raw).filter(
    (r) =>
      Math.min(r.w, 1) * width >= IMAGE_MIN_PX &&
      Math.min(r.h, 1) * height >= IMAGE_MIN_PX,
  );
  imageRects.set(n, { page: entry.pdfPage, rects });
  return rects;
}
/**
 * Glue the horizontal strips of one sliced illustration back into one box.
 *
 * A PDF converter that cannot stream an image writes it as a stack of thin
 * horizontal strips. Any single strip is a few pixels tall and fails every size
 * test, so the whole illustration vanished from the preserve layer. Aligned,
 * vertically touching strips (same x and w, gap ≤ 0.5 % of the page) are one
 * picture.
 */
function mergeImageStrips(raw) {
  const out = [];
  for (const rect of raw) {
    if (out.some((r) => sameRect(r, rect))) continue;
    out.push({ ...rect });
  }
  const close = (a, b) => Math.abs(a - b) <= 0.01;
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const a = out[i],
          b = out[j];
        if (!close(a.x, b.x) || !close(a.w, b.w)) continue;
        const gap = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
        if (gap > 0.005) continue;
        const top = Math.min(a.y, b.y),
          bottom = Math.max(a.y + a.h, b.y + b.h);
        out[i] = {
          x: Math.min(a.x, b.x),
          y: top,
          w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x),
          h: bottom - top,
        };
        out.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  return out;
}
function sameRect(a, b) {
  return (
    Math.abs(a.x - b.x) < 0.002 &&
    Math.abs(a.y - b.y) < 0.002 &&
    Math.abs(a.w - b.w) < 0.002 &&
    Math.abs(a.h - b.h) < 0.002
  );
}
/**
 * What is inside an image region: colour, and paper.
 *
 * A photograph of a red door is colourful; a scanned page of type is white
 * paper with three greys on it. Reading both fractions from one 24 × 24 sample
 * is what lets a dark theme keep the photograph and stay dark behind the page.
 */
function analyzeImageRegion(canvas, rect) {
  const none = {
    colourRatio: 0,
    paperRatio: 1,
    fgColourRatio: 0,
    fgMidtoneRatio: 0,
    midBins: 0,
  };
  if (!canvas?.width || !canvas?.height) return none;
  const N = 48;
  const probe = document.createElement("canvas");
  probe.width = N;
  probe.height = N;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return none;
  try {
    // Nearest-neighbour: a bilinear probe averaged black type and white paper
    // into a fake grey midtone, which is the very signature of real artwork.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      canvas,
      Math.round(rect.x * canvas.width),
      Math.round(rect.y * canvas.height),
      Math.max(1, Math.round(rect.w * canvas.width)),
      Math.max(1, Math.round(rect.h * canvas.height)),
      0,
      0,
      N,
      N,
    );
    const data = ctx.getImageData(0, 0, N, N).data;
    const bins = new Array(16).fill(0);
    let total = 0,
      paper = 0,
      colourful = 0,
      fg = 0,
      fgColour = 0,
      fgMid = 0;
    for (let i = 0; i < data.length; i += 4) {
      total += 1;
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (spread > 24) colourful += 1;
      if (spread < 22 && Math.min(r, g, b) > 225) {
        paper += 1;
        continue;
      }
      fg += 1;
      if (spread > 22) fgColour += 1;
      if (lum >= 45 && lum <= 215) fgMid += 1;
      bins[Math.min(15, lum >> 4)] += 1;
    }
    if (!total) return none;
    let midBins = 0;
    if (fg) {
      // Bins 2…11 are luminance 32…191, the midtones: a shaded drawing fills
      // five to ten of them, a page of type only ever fills the two ends.
      for (let k = 2; k <= 11; k += 1) if (bins[k] / fg >= 0.025) midBins += 1;
    }
    return {
      colourRatio: colourful / total,
      paperRatio: paper / total,
      fgColourRatio: fg ? fgColour / fg : 0,
      fgMidtoneRatio: fg ? fgMid / fg : 0,
      midBins,
    };
  } catch {
    return none;
  } finally {
    releaseCanvas(probe);
  }
}
function stripBook() {
  // `importPDF()` files the format as `sourceFormat`; reading `kind`/`format`
  // meant a comic archive was never recognised and its full-page art was
  // dropped from the preserve layer.
  const kind = String(
    book?.sourceFormat || book?.kind || book?.format || "",
  ).toLowerCase();
  return kind === "cbz" || kind === "cbr";
}
/**
 * How many characters of *live, selectable* text sit inside `rect`.
 *
 * A margin graphic whose bounding box happens to lie over sixteen lines of body
 * type was preserved as a black-on-white rectangle pasted across the
 * paragraph: the pixels of the flattened page include the type, and the type
 * stays themed everywhere else. Text positions are therefore checked first —
 * but only for candidates that are already paper-heavy, so dense artwork never
 * waits on a text extraction.
 */
const pageTextRuns = new WeakMap();
async function textRuns(n, entry) {
  const page = entry?.pdfPage;
  if (!page) return [];
  const hit = pageTextRuns.get(page);
  if (hit) return hit;
  let items = [];
  try {
    const got = await withTimeout(page.getTextContent(), PAGE_TIMEOUT);
    if (got.ok) items = got.value?.items || [];
  } catch {
    items = [];
  }
  const view = page.getViewport({ scale: 1 });
  const width = view.width || entry.pdfWidth || 1;
  const height = view.height || entry.pdfHeight || 1;
  const runs = [];
  for (const item of items) {
    const str = typeof item?.str === "string" ? item.str : "";
    if (!str.trim()) continue;
    const m = item.transform;
    if (!Array.isArray(m) || m.length < 6) continue;
    const total = multiplyMatrix(view.transform, m);
    runs.push({
      x: total[4] / width,
      y: total[5] / height,
      chars: str.length,
    });
  }
  pageTextRuns.set(page, runs);
  return runs;
}
async function textCharsInRect(n, entry, rect) {
  const runs = await textRuns(n, entry);
  if (!runs.length) return 0;
  // Inset the box, so a caption in the margin beside a figure cannot veto it.
  const x0 = rect.x + 0.008,
    x1 = rect.x + rect.w - 0.008,
    y0 = rect.y + 0.008,
    y1 = rect.y + rect.h - 0.008;
  let chars = 0;
  for (const run of runs)
    if (run.x > x0 && run.x < x1 && run.y > y0 && run.y < y1)
      chars += run.chars;
  return chars;
}
/** Is this rectangle a picture the reader must keep, or part of the paper? */
function isPhotoOrArtwork(
  rect,
  stats,
  { comic = false, textCharsInside = 0 } = {},
) {
  if (comic) return true;
  const area = rect.w * rect.h;
  const aspect = Math.max(
    rect.w / Math.max(1e-4, rect.h),
    rect.h / Math.max(1e-4, rect.w),
  );
  // 1. A banner, a rule, a decorative margin strip: paper with a pattern on it.
  if (aspect >= 3.8 && stats.paperRatio >= 0.4) return false;
  // 2. Dense opaque colour: a photograph, a cover, a painted panel.
  if (stats.paperRatio < 0.35 && stats.colourRatio >= 0.2) return true;
  // 3. Dense opaque greyscale: a B&W plate, a pencil illustration, a manga page.
  if (
    stats.paperRatio < 0.48 &&
    stats.fgMidtoneRatio >= 0.4 &&
    stats.midBins >= 4
  )
    return true;
  // 4. Artwork on white paper — a character drawing, a white-background cover, a
  //    shaded figure. Type on paper and flat single-tint diagrams fail here.
  if (
    stats.paperRatio < 0.82 &&
    textCharsInside < 45 &&
    stats.fgMidtoneRatio >= 0.35 &&
    stats.midBins >= 4
  ) {
    if (area >= 0.45 && stats.paperRatio >= 0.5)
      return (
        stats.midBins >= 5 ||
        (stats.midBins >= 4 && stats.fgColourRatio >= 0.12)
      );
    return true;
  }
  return false;
}
/**
 * The rectangles on this page that must keep their own colours.
 *
 * A white-paper textbook page is mostly paper with black type and a coloured
 * border: preserving it turned a whole scanned page blinding white in dark
 * mode. Greyscale illustration, on the other hand, used to be inverted because
 * the old rule asked for colour — a pencil drawing has none. Width, paper and
 * tonal spread now decide, together with whether live text sits inside the box.
 */
async function preservedRects(n, entry) {
  if (!preserveImages || theme === "original") return [];
  const rects = await pageImageRects(n, entry);
  if (!rects.length) return [];
  const comic = stripBook();
  const kept = [];
  for (const rect of rects) {
    const stats = analyzeImageRegion(entry.canvas, rect);
    // Opaque colour needs no text check: a photograph is never a paragraph.
    if (stats.paperRatio < 0.35 && stats.colourRatio >= 0.2) {
      if (isPhotoOrArtwork(rect, stats, { comic })) kept.push(rect);
      continue;
    }
    const textCharsInside =
      stats.paperRatio >= 0.35 ? await textCharsInRect(n, entry, rect) : 0;
    if (isPhotoOrArtwork(rect, stats, { comic, textCharsInside }))
      kept.push(rect);
  }
  return kept;
}
/** Draw the preserved pictures of a page, unfiltered, over its paper. */
async function paintPreserveLayer(canvas, n, entry, crop, stamp = null) {
  if (!canvas) return;
  const id = preserveId(canvas);
  const wanted = stamp || preserveStamp(n, entry, crop);
  const activeDoc = pdf;
  const rects = await preservedRects(n, entry);
  // Reading an operator list is a worker round trip. The reader can leave the
  // book, turn the page or change the theme while it runs, and drawing then
  // pastes the old page over the new one.
  if (pdf !== activeDoc || wanted.doc !== activeDoc) return;
  if (preserveTargets.has(id) && !sameStamp(preserveTargets.get(id), wanted))
    return;
  const ownPage = preservePageOf(canvas);
  if (ownPage !== null && ownPage !== n) return;
  if (!rects.length) {
    if (canvas.width !== 1 || canvas.height !== 1) {
      canvas.width = 1;
      canvas.height = 1;
    }
    canvas.hidden = true;
    preservePainted.delete(id);
    return;
  }
  if (!entry?.canvas?.width) return;
  canvas.hidden = false;
  const full = entry.canvas;
  const sx = crop ? crop.x : 0,
    sy = crop ? crop.y : 0,
    sw = crop ? crop.w : 1,
    sh = crop ? crop.h : 1;
  const w = Math.max(1, Math.round(full.width * sw));
  const h = Math.max(1, Math.round(full.height * sh));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  for (const rect of rects) {
    const dx = ((rect.x - sx) / sw) * w,
      dy = ((rect.y - sy) / sh) * h,
      dw = (rect.w / sw) * w,
      dh = (rect.h / sh) * h;
    if (dx + dw <= 0 || dy + dh <= 0 || dx >= w || dy >= h) continue;
    ctx.drawImage(
      full,
      rect.x * full.width,
      rect.y * full.height,
      rect.w * full.width,
      rect.h * full.height,
      dx,
      dy,
      dw,
      dh,
    );
  }
  preservePainted.set(id, wanted);
}
/**
 * Preserving pictures asks the worker for a page's whole operator list, and the
 * worker is the same one that draws the next page and the sheet in the air. On
 * a turn that work must never be in front of the reader: it is queued, one page
 * at a time, and it waits for the fold to land.
 */
const preserveQueue = new Map();
let preserveTimer = 0;
// True while a preserve job is in the air. Prefetching and thumbnails wait for
// it: the worker is single-threaded and the page on screen comes first.
let preserveRunning = false;
// What each layer is *meant* to show, and what it actually shows. They differ
// only while a job is queued or in the air; comparing them is how a late
// operator list is stopped from painting the page before this one.
const preserveTargets = new Map();
const preservePainted = new Map();
const preserveId = (canvas) => canvas.id || "preserve";
function preserveStamp(n, entry, crop) {
  return {
    doc: pdf,
    n,
    theme,
    source: entry?.canvas || null,
    crop: crop ? [crop.x, crop.y, crop.w, crop.h] : null,
  };
}
function sameStamp(a, b) {
  if (!a || !b) return false;
  if (a.doc !== b.doc || a.n !== b.n || a.theme !== b.theme) return false;
  if (a.source !== b.source) return false;
  if (!a.crop !== !b.crop) return false;
  if (!a.crop) return true;
  return a.crop.every((v, i) => Math.abs(v - b.crop[i]) < 1e-6);
}
/** Blank a preserve canvas and forget what it was showing. */
function resetPreserveLayer(canvas) {
  if (!canvas) return;
  const id = preserveId(canvas);
  preserveTargets.delete(id);
  preservePainted.delete(id);
  preserveQueue.delete(id);
  canvas.hidden = true;
  releaseCanvas(canvas);
}
/** Which page this layer is a child of, when it is a page's own layer. */
function preservePageOf(canvas) {
  const pageEl = canvas.closest?.(".page");
  if (!pageEl) return null;
  const n = Number(pageEl.dataset.page);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function schedulePreserveLayer(canvas, n, entry, crop) {
  if (!canvas) return;
  const id = preserveId(canvas);
  if (!preserveImages || theme === "original") {
    resetPreserveLayer(canvas);
    return;
  }
  const stamp = preserveStamp(n, entry, crop);
  preserveTargets.set(id, stamp);
  if (sameStamp(preservePainted.get(id), stamp)) {
    // Already exactly this page in this theme: nothing to read, nothing to
    // flicker.
    preserveQueue.delete(id);
    return;
  }
  // The layer is about to be replaced. Clear it *now*: waiting for the operator
  // list left the previous page's pictures pasted over this one for as long as
  // the worker took.
  canvas.hidden = true;
  releaseCanvas(canvas);
  preservePainted.delete(id);
  preserveQueue.set(id, { canvas, n, entry, crop, stamp });
  // When this page's picture rectangles are already known there is nothing to
  // wait for: painting on the next frame turns the page straight into its final
  // state instead of flashing an inverted sheet for a quarter of a second first.
  const known = imageRects.get(n)?.page === entry?.pdfPage;
  if (known && !turning && !curl.running) {
    flushPreserveLayer();
    return;
  }
  clearTimeout(preserveTimer);
  preserveTimer = setTimeout(flushPreserveLayer, 80);
}
/** The theme decides whether pictures are preserved at all, so a new theme has
 * to repaint the layer that carries them — even though the page itself only
 * needs a CSS filter. */
/** Re-theme every mounted strip slot, pictures included. */
async function refreshScrollPreserve() {
  for (const [n, slot] of scrollSlots) {
    if (slot.canvas) slot.canvas.style.filter = themeFilter();
    if (!slot.canvas) continue;
    const needed = preserveImages && theme !== "original";
    if (!needed) {
      if (slot.preserve) {
        resetPreserveLayer(slot.preserve);
        slot.preserve.remove();
        slot.preserve = null;
      }
      continue;
    }
    if (!slot.preserve) {
      const layer = document.createElement("canvas");
      layer.className = "image-preserve-layer";
      layer.id = `scrollPreserve-${n}`;
      layer.setAttribute("aria-hidden", "true");
      slot.el.append(layer);
      slot.preserve = layer;
    }
    // The slot's canvas is this page's unfiltered raster, so it can stand in
    // for an entry whose 32 MB canvas has already been released — unless the
    // page is cropped, in which case the source has to be fetched again.
    const crop = cropFor(n);
    const source = slot.entry
      ? slot.entry
      : crop
        ? await getPageCanvas(n, Math.min(zoom, 2)).catch(() => null)
        : {
            canvas: slot.canvas,
            pdfPage: slot.pdfPage,
            pdfWidth: slot.pdfWidth,
            pdfHeight: slot.pdfHeight,
          };
    if (!source?.canvas) continue;
    await paintPreserveLayer(slot.preserve, n, source, crop).catch(() => {});
  }
  const reference = $("#reference");
  if (reference && !reference.hidden && referencePage)
    showReference(referencePage).catch(() => {});
}
function refreshPreserve() {
  if (!pdf || !state) return;
  // A strip has its own rasters, each a child of its own slot. The theme is a
  // filter on those, so a theme change has to repaint them in place — the page
  // canvases behind the strip are not what the reader is looking at.
  if (isScrollMode()) {
    refreshScrollPreserve().catch(() => {});
    const reference = $("#reference");
    if (reference && !reference.hidden && referencePage)
      showReference(referencePage).catch(() => {});
    return;
  }
  // The reference window carries a preserve layer of its own; a theme change
  // has to reach it or it keeps the old paper's pictures.
  const reference = $("#reference");
  if (reference && !reference.hidden && referencePage)
    showReference(referencePage).catch(() => {});
  const entry = cache.get(page);
  if (entry)
    schedulePreserveLayer($("#pdfPreserve"), page, entry, cropFor(page));
  const left = cache.get(page - 1);
  if (left)
    schedulePreserveLayer(
      $("#leftPreserve"),
      page - 1,
      left,
      cropFor(page - 1),
    );
}
async function flushPreserveLayer() {
  preserveTimer = 0;
  if (turning || curl.running) {
    preserveTimer = setTimeout(flushPreserveLayer, 260);
    return;
  }
  for (const [id, queued] of [...preserveQueue]) {
    preserveQueue.delete(id);
    preserveRunning = true;
    await paintPreserveLayer(
      queued.canvas,
      queued.n,
      queued.entry,
      queued.crop,
      queued.stamp,
    ).catch(() => {});
    preserveRunning = false;
    // One page per pass: the next one only runs if the reader has stopped
    // moving, so a fast flip never builds a queue of operator lists.
    if (preserveQueue.size) {
      preserveTimer = setTimeout(flushPreserveLayer, 90);
      return;
    }
  }
}
/* ── 1.4 full hierarchical contents ─────────────────────────────────────────
 * A PDF's outline is the only map of the book the file itself carries, and a
 * comic or a manual is unusable without it. It is read on the worker, kept as a
 * tree and shown in a left drawer with its own indentation, page numbers and
 * the reader's current place highlighted.
 */
let tocSeq = 0;
let tocExpanded = new Set();
function tocIcon(name) {
  return icon(name);
}
function tocTrim(title) {
  return String(title || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}
async function loadOutline() {
  tocTree = [];
  tocExpanded = new Set();
  const token = ++tocLoading;
  updateTocButton();
  if (!pdf) return;
  const doc = pdf;
  let outline = null;
  try {
    // An outline is a small object even in a huge book; the four-second page
    // timeout is for rasters, and on a linked 8,000-page book it expired before
    // the map could even be read.
    const got = await withTimeout(doc.getOutline(), OPEN_TIMEOUT);
    if (got.ok) outline = got.value;
  } catch {
    outline = null;
  }
  if (pdf !== doc || token !== tocLoading) return;
  let tree = [];
  if (Array.isArray(outline) && outline.length) tree = outlineToTree(outline);
  if (!tree.length && Array.isArray(book?.toc) && book.toc.length)
    tree = tocFromBook(book.toc);
  tocTree = tree;
  tocSeedExpanded();
  // The map exists now, so the button appears now. Resolving where each row
  // points is a native call per row — on a large outline that was tens of
  // seconds of waiting before the reader could even see the button.
  updateTocButton();
  if (tree.length && tocNodeCount(tree) <= 40) resolveTocAll(token);
}
/** How many rows a map holds, for deciding whether to resolve it all at once. */
function tocNodeCount(nodes) {
  let total = 0;
  tocWalk(nodes, () => {
    total += 1;
  });
  return total;
}
/**
 * The outline as a tree, read synchronously and without looking anything up.
 *
 * Every node keeps the raw destination it was written with; `page` stays null
 * until `resolveTocNode()` asks the document where that destination is.
 */
function outlineToTree(items, level = 0) {
  const nodes = [];
  if (!Array.isArray(items) || level > 20) return nodes;
  for (const raw of items) {
    if (!raw || typeof raw.title !== "string") continue;
    const title = tocTrim(raw.title);
    if (!title) continue;
    // Nothing in an outline may throw the drawer away: one broken destination
    // costs that row, not the map. There are no awaits here to throw from.
    const children = outlineToTree(raw.items || [], level + 1);
    const dest = raw.dest ?? null;
    // A part heading with no destination of its own is still part of the map;
    // a leaf with neither a page nor children is nothing at all.
    if (dest == null && !children.length) continue;
    nodes.push({
      id: `t${(tocSeq += 1)}`,
      title,
      page: null,
      dest,
      bold: !!raw.bold,
      italic: !!raw.italic,
      children,
    });
  }
  return nodes;
}
/** Where one row points, asked of the document at most once. */
async function resolveTocNode(node, doc = pdf, token = tocLoading) {
  if (!node || !doc) return null;
  if (node.page !== null) return node.page;
  if (node.dest == null) return null;
  try {
    let dest = node.dest;
    if (typeof dest === "string") dest = await doc.getDestination(dest);
    if (pdf !== doc || token !== tocLoading) return null;
    const ref = Array.isArray(dest) ? dest[0] : null;
    let pageNo = null;
    if (typeof ref === "number") pageNo = ref + 1;
    else if (ref && typeof ref === "object")
      pageNo = (await doc.getPageIndex(ref)) + 1;
    if (pdf !== doc || token !== tocLoading) return null;
    if (pageNo !== null && !(pageNo >= 1 && pageNo <= doc.numPages))
      pageNo = null;
    node.page = pageNo;
  } catch {
    node.page = null;
  }
  return node.page;
}
/** Show a resolved page number on the row that is already on screen. */
function paintTocRowPage(node) {
  const row = $(`#tocDrawer .toc-row[data-id="${node.id}"]`);
  if (!row) return;
  row.classList.toggle("is-heading", node.page === null);
  row.dataset.page = node.page === null ? "" : String(node.page);
  let pageEl = row.querySelector(".toc-page");
  if (node.page === null) {
    pageEl?.remove();
    return;
  }
  if (!pageEl) {
    pageEl = document.createElement("span");
    pageEl.className = "toc-page";
    row.append(pageEl);
  }
  pageEl.textContent = String(node.page);
}
/**
 * Resolve the rows the reader can actually see, one at a time.
 *
 * The drawer paints the whole visible tree first and fills the numbers in
 * behind it, so opening the map of a large book is instant and each row simply
 * gains its page.
 */
function resolveTocVisible() {
  const drawer = $("#tocDrawer");
  if (!drawer || drawer.hidden) return;
  const doc = pdf,
    token = tocLoading;
  const ids = new Set(
    [...drawer.querySelectorAll(".toc-row[data-id]")].map(
      (el) => el.dataset.id,
    ),
  );
  const pending = [];
  tocWalk(tocTree, (node) => {
    if (ids.has(node.id) && node.page === null && node.dest != null)
      pending.push(node);
  });
  if (!pending.length) return;
  (async () => {
    let seen = 0;
    for (const node of pending) {
      await resolveTocNode(node, doc, token);
      if (pdf !== doc || token !== tocLoading) return;
      paintTocRowPage(node);
      seen += 1;
      if (seen % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    updateTocActive();
  })().catch(() => {});
}
/** A small map is resolved in full, so the active chapter is right away. */
function resolveTocAll(token) {
  (async () => {
    const doc = pdf;
    let seen = 0;
    const nodes = [];
    tocWalk(tocTree, (node) => nodes.push(node));
    for (const node of nodes) {
      if (node.page === null && node.dest != null)
        await resolveTocNode(node, doc, token);
      if (pdf !== doc || token !== tocLoading) return;
      seen += 1;
      if (seen % 30 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    updateTocButton();
    paintToc();
    updateTocActive();
  })().catch(() => {});
}
/** The importer's contents, for books whose outline the file does not carry. */
function tocFromBook(list) {
  const node = (raw) => {
    const title = tocTrim(raw?.title);
    if (!title) return null;
    return {
      id: `t${(tocSeq += 1)}`,
      title,
      page: Number.isInteger(raw.page) && raw.page > 0 ? raw.page : null,
      bold: !!raw.bold,
      italic: !!raw.italic,
      children: (Array.isArray(raw.children) ? raw.children : [])
        .map(node)
        .filter(Boolean),
    };
  };
  // The importers write a tree (a heading's own children under it). A flat list
  // with levels is accepted too, so an older stored book still opens.
  if (list.some((item) => Array.isArray(item?.children)))
    return list.map(node).filter(Boolean);
  const roots = [];
  const stack = [];
  for (const raw of list) {
    if (!raw) continue;
    const title = tocTrim(raw.title);
    if (!title) continue;
    const level = Math.max(
      0,
      Math.min(20, Number.isInteger(raw.level) ? raw.level : 0),
    );
    const entry = {
      id: `t${(tocSeq += 1)}`,
      title,
      page: Number.isInteger(raw.page) && raw.page > 0 ? raw.page : null,
      bold: false,
      italic: false,
      children: [],
    };
    stack.length = Math.min(stack.length, level);
    const parent = level > 0 ? stack[level - 1] : null;
    if (parent) parent.children.push(entry);
    else roots.push(entry);
    stack[level] = entry;
  }
  return roots;
}
function updateTocButton() {
  const btn = $("#tocBtn");
  if (!btn) return;
  btn.hidden =
    !tocTree.length ||
    !pdf ||
    !book ||
    document.body.classList.contains("at-home");
}
function tocWalk(nodes, fn, trail = []) {
  for (const node of nodes) {
    fn(node, trail);
    tocWalk(node.children, fn, [...trail, node.id]);
  }
}
/** The row the reader is in: the last entry at or before the current page. */
function tocActiveId() {
  let best = null,
    bestPage = 0;
  tocWalk(tocTree, (node) => {
    if (node.page !== null && node.page <= page && node.page >= bestPage) {
      best = node.id;
      bestPage = node.page;
    }
  });
  return best;
}
/** The tree opens one level deep the first time it is read, and remembers what
 * the reader closed afterwards. */
function tocSeedExpanded() {
  tocExpanded = new Set();
  for (const node of tocTree)
    if (node.children.length) tocExpanded.add(node.id);
  const active = tocActiveId();
  if (active)
    tocWalk(tocTree, (node, trail) => {
      if (node.id === active) for (const id of trail) tocExpanded.add(id);
    });
}
function tocOpenIds() {
  const open = new Set(tocExpanded);
  const active = tocActiveId();
  if (active) {
    tocWalk(tocTree, (node, trail) => {
      if (node.id === active) for (const id of trail) open.add(id);
    });
  }
  return open;
}
function tocRowsHtml(nodes, level, open, active) {
  return nodes
    .map((node) => {
      const kids = node.children.length > 0;
      const isOpen = kids && open.has(node.id);
      const heading = node.page === null;
      const twist = kids
        ? `<button class="toc-twist" data-twist="${node.id}" aria-expanded="${isOpen}" aria-label="${isOpen ? "Collapse" : "Expand"} ${esc(node.title)}">${tocIcon(isOpen ? "chevron-down" : "chevron-right")}</button>`
        : `<span class="toc-twist is-leaf" aria-hidden="true"></span>`;
      return `<div class="toc-node"><div class="toc-row${node.id === active ? " active" : ""}${heading ? " is-heading" : ""}" data-id="${node.id}" data-page="${heading ? "" : node.page}" style="--toc-depth:${Math.min(level, 6)}">
        ${twist}<span class="toc-title"${node.bold ? ' style="font-weight:600"' : ""}${node.italic ? ' data-italic="1"' : ""}>${esc(node.title)}</span>${heading ? "" : `<span class="toc-page">${node.page}</span>`}</div>
        ${isOpen ? `<div class="toc-children">${tocRowsHtml(node.children, level + 1, open, active)}</div>` : ""}</div>`;
    })
    .join("");
}
function tocHeadHtml() {
  const total = pdf?.numPages || 1;
  const percent = Math.round((page / total) * 100);
  const cover = book?.cover
    ? `<img class="toc-cover" alt="" src="${book.cover}">`
    : `<span class="toc-cover toc-cover-empty">${tocIcon("book-open")}</span>`;
  const size = Number(book?.fileSize || 0);
  const sizeLabel =
    size >= 1024 * 1024
      ? `${(size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(size / 1024))} KB`;
  const kind = String(
    book?.sourceFormat || book?.format || "pdf",
  ).toUpperCase();
  return `<div class="toc-head">${cover}<div class="toc-head-copy"><strong class="toc-book-title">${esc(book?.title || "This book")}</strong><span class="toc-meta">${sizeLabel} · ${esc(kind)}</span><div class="toc-progress" aria-hidden="true"><span style="width:${percent}%"></span></div><span class="toc-place">Page ${page} of ${total} · ${percent}%</span></div><button id="closeToc" class="icon-btn" aria-label="Close table of contents">${tocIcon("x")}</button></div>`;
}
function paintToc() {
  const drawer = $("#tocDrawer");
  if (!drawer || drawer.hidden) return;
  const open = tocOpenIds();
  const active = tocActiveId();
  const scroll = drawer.querySelector(".toc-body")?.scrollTop || 0;
  drawer.innerHTML = `${tocHeadHtml()}<div class="toc-body" role="tree">${
    tocTree.length
      ? tocRowsHtml(tocTree, 0, open, active)
      : `<p class="toc-empty">This book has no table of contents.</p>`
  }</div>`;
  const body = drawer.querySelector(".toc-body");
  if (body) body.scrollTop = scroll;
  wireToc();
  refreshIcons();
  const row = drawer.querySelector(".toc-row.active");
  row?.scrollIntoView({ block: "center" });
}
function wireToc() {
  const drawer = $("#tocDrawer");
  if (!drawer) return;
  $("#closeToc")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeToc();
  });
  drawer.querySelectorAll("[data-twist]").forEach(
    (el) =>
      (el.onclick = (e) => {
        e.stopPropagation();
        const id = el.dataset.twist;
        if (tocExpanded.has(id)) tocExpanded.delete(id);
        else tocExpanded.add(id);
        // Collapsing a heading must also collapse what is under it, or a
        // reopened branch shows its grandchildren with no parent in sight.
        paintToc();
      }),
  );
  drawer.querySelectorAll(".toc-row").forEach(
    (el) =>
      (el.onclick = run(async () => {
        const id = el.dataset.id;
        let node = null;
        tocWalk(tocTree, (n) => {
          if (n.id === id) node = n;
        });
        if (!node) return;
        if (node.page === null && node.dest != null) {
          // One destination, resolved the moment it is asked for.
          const resolved = await resolveTocNode(node, pdf, tocLoading);
          if (resolved) {
            closeToc();
            await go(resolved);
            return;
          }
        }
        if (node.page === null) {
          if (tocExpanded.has(id)) tocExpanded.delete(id);
          else tocExpanded.add(id);
          paintToc();
          return;
        }
        closeToc();
        await go(node.page);
      })),
  );
}
function updateTocActive() {
  const drawer = $("#tocDrawer");
  if (!drawer || drawer.hidden) return;
  const active = tocActiveId();
  drawer.querySelectorAll(".toc-row").forEach((el) => {
    el.classList.toggle("active", el.dataset.id === active);
  });
}
function showToc() {
  const drawer = $("#tocDrawer");
  if (!drawer || !tocTree.length) return;
  if (!drawer.hidden) {
    closeToc();
    return;
  }
  closeDrawer();
  $("#popover") && ($("#popover").hidden = true);
  drawer.hidden = false;
  $("#drawerBackdrop").hidden = false;
  paintToc();
  refreshIcons();
  // The map is on screen already; the page numbers fill in behind it.
  resolveTocVisible();
}
function closeToc() {
  const drawer = $("#tocDrawer");
  if (!drawer || drawer.hidden) return false;
  drawer.hidden = true;
  if ($("#drawer").hidden) $("#drawerBackdrop").hidden = true;
  return true;
}

/* ── 1.3 invisible full-height edge tap zones ───────────────────────────────
 * The borders of the reading area turn the page, everywhere from the toolbar to
 * the shutter, without a visible control and without waking the chrome. A zone
 * is the whole margin between the screen edge and the paper plus EDGE_REACH px
 * of the paper itself, so a thumb that lands a little short of the edge still
 * turns the page — while a deliberate tap further in is a tap on the page.
 */
let edgeTapHandledAt = 0;
let edgePress = null;
const EDGE_TAP_SLOP = 8;
const EDGE_TAP_MS = 300;
// How far a border tap reaches *into* the paper. A thumb that lands a little
// short of the edge still turns the page; a deliberate tap on the page's own
// margin is still a tap on the page. 38 px is the ceiling: the page-audio suite
// taps 40 px inside the paper and expects nothing to happen.
const EDGE_REACH = 38;
/**
 * The paper's box, not the screen's.
 *
 * On a phone in the reading room the page sits 78 px in from either edge, so a
 * zone measured from the screen edge was entirely off the paper: the only way
 * to turn a page was to hit the black margin or the last few pixels of the
 * sheet. The zone now runs from the edge of the screen to `EDGE_REACH` px
 * inside the page on both sides.
 */
function visiblePaperBox() {
  let box = null;
  for (const el of [$("#leftPage"), $("#rightPage")]) {
    if (!el || el.hidden || !el.offsetParent) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    box = box
      ? {
          left: Math.min(box.left, r.left),
          right: Math.max(box.right, r.right),
        }
      : { left: r.left, right: r.right };
  }
  return box;
}
function edgeZoneWidth() {
  const paper = visiblePaperBox();
  const inset = paper
    ? Math.max(0, Math.min(paper.left, innerWidth - paper.right))
    : 0;
  // A finger's width of paper, on every screen: 10% of the viewport, never
  // under half a thumb and never past the ceiling above.
  const reach = Math.min(
    EDGE_REACH,
    Math.max(30, Math.round(innerWidth * 0.1)),
  );
  return Math.floor(Math.min(innerWidth / 2 - 1, inset + reach));
}
function edgeTapDirection(x) {
  const zone = edgeZoneWidth();
  if (x <= zone) return -1;
  if (x >= innerWidth - zone) return 1;
  return 0;
}
function edgeTapArmed() {
  if (!edgeTapTurn || !ready || !pdf || turning) return false;
  if (isScrollMode() || zoom !== 1 || selectionRange || selecting) return false;
  if (document.body.classList.contains("at-home")) return false;
  if ($("#dialog")?.open) return false;
  for (const id of [
    "#drawer",
    "#tocDrawer",
    "#popover",
    "#focusPanel",
    "#readerSearch",
    "#reference",
    "#selectionMenu",
    "#selectionActions",
  ]) {
    const el = $(id);
    if (el && !el.hidden) return false;
  }
  return true;
}
function edgeTapAllowed(event) {
  if (!edgeTapArmed()) return false;
  if (!edgeTapDirection(event.clientX)) return false;
  const target = event.target;
  if (
    target?.closest?.(
      "button, input, textarea, select, label, a, [role='button'], .thumb, #filmstrip, .bottom-panel, .topbar, .rail, .reference, .drawer, .toc-drawer, .popover, dialog, .edge-tab",
    )
  )
    return false;
  const stage = $("#stage")?.getBoundingClientRect();
  if (!stage) return false;
  return event.clientY >= stage.top && event.clientY <= stage.bottom;
}
function edgeFlip(dir) {
  if (!pdf) return;
  edgeTapHandledAt = Date.now();
  lastTap = 0;
  const step = dir > 0 ? (rtl ? -1 : 1) : rtl ? 1 : -1;
  const target = Math.max(1, Math.min(pdf.numPages, page + step));
  if (target === page) {
    toast(dir > 0 ? "You are on the last page." : "You are on the first page.");
    return;
  }
  go(target, true).catch(fail);
}
// The listener sits on the room, not on the stage: the stage is inset by the
// reader's padding, so the outermost strip of the screen — exactly where a
// border tap lands — never reached a stage listener at all. `edgeTapAllowed()`
// still confines the tap to the stage's vertical band and away from the chrome.
const edgeStage = document.querySelector("main") || $("#stage");
edgeStage?.addEventListener(
  "pointerdown",
  (e) => {
    if (!e.isPrimary) {
      edgePress = null;
      return;
    }
    edgePress = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      at: Date.now(),
      moved: false,
    };
  },
  { passive: true },
);
edgeStage?.addEventListener(
  "pointermove",
  (e) => {
    if (!edgePress || e.pointerId !== edgePress.id || edgePress.moved) return;
    if (
      Math.hypot(e.clientX - edgePress.x, e.clientY - edgePress.y) >
      EDGE_TAP_SLOP
    )
      edgePress.moved = true;
  },
  { passive: true },
);
edgeStage?.addEventListener(
  "pointerup",
  (e) => {
    const press = edgePress;
    edgePress = null;
    if (!press || press.id !== e.pointerId) return;
    // The page's own handler owns a drag that started on the paper; this one
    // only ever sees a tap that went nowhere.
    if (press.moved || Date.now() - press.at > EDGE_TAP_MS) return;
    // Only the pointerup that *made* the turn is ignored: a new press that
    // starts after it is a new tap, even if it arrives a millisecond later.
    if (edgeTapHandledAt >= press.at) return;
    if (!edgeTapAllowed(e)) return;
    edgeFlip(edgeTapDirection(e.clientX));
  },
  { passive: true },
);
edgeStage?.addEventListener(
  "pointercancel",
  () => {
    edgePress = null;
  },
  { passive: true },
);
let hudTimer;
function wakeHUD() {
  document.body.classList.remove("hud-idle");
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => document.body.classList.add("hud-idle"), 3500);
}
// Only a deliberate, non-drag tap reveals the chrome. Waking on pointermove
// meant every swipe that turned a page, every pan and every pinch flung the HUD
// and the thumbnail strip back over the page the reader had just turned to —
// the gesture that turns a page must leave the page alone.
let hudPress = null;
const HUD_TAP_SLOP = 8;
const HUD_TAP_MS = 600;
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!e.isPrimary) return;
    hudPress = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      at: Date.now(),
      drag: false,
    };
  },
  { passive: true },
);
document.addEventListener(
  "pointermove",
  (e) => {
    if (!hudPress || e.pointerId !== hudPress.id || hudPress.drag) return;
    if (
      Math.hypot(e.clientX - hudPress.x, e.clientY - hudPress.y) > HUD_TAP_SLOP
    )
      hudPress.drag = true;
  },
  { passive: true },
);
document.addEventListener(
  "pointerup",
  (e) => {
    const press = hudPress;
    hudPress = null;
    if (!press || press.id !== e.pointerId) return;
    // A drag, a pinch or a long press is navigation, not a request for chrome.
    if (press.drag || Date.now() - press.at > HUD_TAP_MS) return;
    // Nor is a tap on a border strip: the page turns under a finger that never
    // asked to see the toolbar again (1.3).
    if (edgeTapHandledAt >= press.at) return;
    // In a vertical strip a tap is a tap on the page: the chrome comes back on
    // a double-tap, and only on a double-tap.
    if (isScrollMode()) return;
    wakeHUD();
  },
  { passive: true },
);
document.addEventListener(
  "pointercancel",
  () => {
    hudPress = null;
  },
  { passive: true },
);
document.addEventListener("keydown", wakeHUD);

/* Double-tap anywhere on the strip to reveal the rail; double-tap again to put
 * it away. Zoom is not on that menu here — a double-tap that zoomed the page
 * and opened the controls at the same time was unusable. */
let scrollTapLast = null;
$("#scrollStack").addEventListener(
  "pointerdown",
  (e) => {
    if (!isScrollMode() || !e.isPrimary) return;
    scrollTap = { x: e.clientX, y: e.clientY, at: Date.now(), id: e.pointerId };
  },
  { passive: true },
);
$("#scrollStack").addEventListener(
  "pointerup",
  (e) => {
    if (!isScrollMode() || !scrollTap || scrollTap.id !== e.pointerId) return;
    const tap = scrollTap;
    scrollTap = null;
    const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
    if (moved > 10 || Date.now() - tap.at > SCROLL_TAP_MS) return;
    if (
      e.target.closest?.(
        "button, a, input, .text-highlight, .selection-actions",
      )
    )
      return;
    const now = Date.now();
    if (
      scrollTapLast &&
      now - scrollTapLast.at < 320 &&
      Math.hypot(tap.x - scrollTapLast.x, tap.y - scrollTapLast.y) < 48
    ) {
      scrollTapLast = null;
      toggleScrollHud();
      return;
    }
    scrollTapLast = { x: tap.x, y: tap.y, at: now };
  },
  { passive: true },
);
// Touching the rail (or a sheet it opened) is not idleness: restart the clock.
for (const id of [
  ".topbar",
  ".bottom-panel",
  "#focusPanel",
  "#popover",
  "#readerSearch",
  "#tocDrawer",
  "#drawer",
])
  document.querySelector(id)?.addEventListener(
    "pointerdown",
    () => {
      if (document.body.classList.contains("scroll-hud-open"))
        armScrollHudTimer();
    },
    { passive: true },
  );
/* Press and hold a word in the strip and it selects, exactly as on a page; the
 * same drag-extend and the same actions bar follow. A finger that moves is
 * scrolling, not selecting, so a 14 px slop cancels the hold. */
const SCROLL_HOLD_MS = 380;
const SCROLL_HOLD_SLOP = 14;
let scrollHold = null;
$("#scrollStack").addEventListener(
  "pointerdown",
  (event) => {
    if (!isScrollMode() || !event.isPrimary) return;
    if (scrollPointers.size > 1) return;
    if (
      event.target.closest?.(
        "button, a, input, .text-highlight, .selection-actions",
      )
    )
      return;
    clearTimeout(scrollHold?.timer);
    scrollHold = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        scrollHold = null;
        if (!ready || turning || !isScrollMode()) return;
        if (!beginSelectionAt(event.clientX, event.clientY, event.pointerId))
          navigator.vibrate?.(0);
      }, SCROLL_HOLD_MS),
    };
  },
  { passive: true },
);
$("#scrollStack").addEventListener(
  "pointermove",
  (event) => {
    if (selecting && selecting.pointerId === event.pointerId) {
      extendSelectionTo(event.clientX, event.clientY);
      return;
    }
    if (!scrollHold || scrollHold.id !== event.pointerId) return;
    if (
      Math.hypot(event.clientX - scrollHold.x, event.clientY - scrollHold.y) >
      SCROLL_HOLD_SLOP
    ) {
      clearTimeout(scrollHold.timer);
      scrollHold = null;
    }
  },
  { passive: true },
);
const endScrollSelection = (event) => {
  if (scrollHold?.id === event.pointerId) {
    clearTimeout(scrollHold.timer);
    scrollHold = null;
  }
  if (selecting && selecting.pointerId === event.pointerId) finishSelection();
};
$("#scrollStack").addEventListener("pointerup", endScrollSelection, {
  passive: true,
});
$("#scrollStack").addEventListener("pointercancel", endScrollSelection, {
  passive: true,
});
// A saved highlight in the strip opens the same sheet as one on a page.
$("#scrollStack").addEventListener("click", (event) => {
  const mark = event.target.closest?.(".text-highlight[data-highlight]");
  if (!mark) return;
  const n = Number(mark.closest(".scroll-page")?.dataset.page);
  const item = pageHighlights(n).find((h) => h.id === mark.dataset.highlight);
  if (item) openHighlight(item, n);
});
$("#scrollPageChip")?.addEventListener("click", () => openGoToPageDialog());
$("#scrollThumbsBtn")?.addEventListener("click", (event) => {
  event.stopPropagation();
  document.body.classList.toggle("scroll-thumbs-open");
  if (document.body.classList.contains("scroll-thumbs-open"))
    setFilmstripCollapsed(false, { persist: false });
  armScrollHudTimer();
});
$("#scrollZoomReset")?.addEventListener("click", () => resetScrollZoom());
$("#scrollHomeBtn")?.addEventListener("click", () => {
  hideScrollHud();
  showHome().catch(fail);
});
wakeHUD();

/* ── diagnostics ─────────────────────────────────────────────────────────────
 * Read-only handles to the live reader, and nothing else. They exist so the
 * regression suites can wedge a worker on purpose (a `destroy()` that never
 * settles, a `getPage()` that never answers) and prove the reader recovers,
 * which is not something a test can arrange from outside. They are only
 * installed when the URL asks for them (`?debug=1`) and change no behaviour. */
if (/[?&]debug=1\b/.test(location.search)) {
  window.__flipvault = {
    get pdf() {
      return pdf;
    },
    get pdfTask() {
      return pdfTask;
    },
    get book() {
      return book;
    },
    get state() {
      return state;
    },
    get page() {
      return page;
    },
    get lastOpen() {
      return lastOpenInfo;
    },
    get veilVisible() {
      return !$("#loading").hidden;
    },
    get atHome() {
      return document.body.classList.contains("at-home");
    },
    openBook,
    showHome,
    go,
    composite,
    heal: () => healStalledWorker(),
    probe: () => pdfAnswers(),
    imageRects: async (n) => {
      const entry = await getPageCanvas(n, 1);
      if (!entry) return null;
      const rects = await pageImageRects(n, entry);
      const out = [];
      for (const rect of rects)
        out.push({
          rect,
          stats: analyzeImageRegion(entry.canvas, rect),
          text: await textCharsInRect(n, entry, rect),
        });
      return out;
    },
    keepRects: async (n) => {
      const entry = await getPageCanvas(n, 1);
      if (!entry) return null;
      return (await preservedRects(n, entry)).map((r) => ({ ...r }));
    },
  };
}
