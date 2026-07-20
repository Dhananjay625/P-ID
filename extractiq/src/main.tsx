import React from "react";
import ReactDOM from "react-dom/client";
import { zipSync, strToU8 } from "fflate";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.mjs?url";
import { Icons } from "./icons";
import "./styles.css";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const API_BASE = import.meta.env.VITE_API_BASE || "http://127.0.0.1:5174";

const EXPORT_COLUMNS = [
  "Plant",
  "Process",
  "P&ID",
  "Document title",
  "Reference equipment",
  "Source type",
  "Progressive n°",
  "Source subtype",
  "Tag",
  "DN (mm)",
  "Insulation",
  "Indication of accessibility",
  "Stream phase",
  "Stream code"
] as const;

type ApiMode = "OpenAI live" | "Demo fallback" | "OCR only" | "NVIDIA NIM";
type ConnectivityStatus = "checking" | "connected" | "offline";

type SampleFile = {
  name: string;
  size: number;
  url: string;
};

type DocumentTreeNode = {
  type: "folder" | "file";
  id?: string;
  name: string;
  path: string;
  size?: number;
  mimeType?: string;
  modifiedAt?: number;
  children?: DocumentTreeNode[];
};

type DraggedDocumentItem = {
  type: "folder" | "file";
  path: string;
};

type DocumentModalState =
  | { kind: "create-folder"; parentPath: string; parentName: string; value: string }
  | { kind: "rename"; node: DocumentTreeNode; value: string }
  | { kind: "remove"; node: DocumentTreeNode };

type RenderedImage = {
  dataUrl: string;
  width: number;
  height: number;
};

type BoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type ReviewStatus = "pending" | "pending_review" | "approved" | "rejected" | "corrected" | "needs_attention";

type TextBox = BoundingBox & {
  text: string;
};

type ExtractionImage = {
  label: string;
  dataUrl: string;
  kind: "page" | "tile" | "region";
  bounds: BoundingBox;
};

type SnapshotRegion = {
  id: string;
  label: string;
  pageNumber: number;
  bounds: BoundingBox;
  dataUrl: string;
  createdAt: number;
};

type PendingCandidate = ExtractionRow & {
  candidateId: string;
  snapshotLabel: string;
};

type QaLearningEvent = {
  id: string;
  type: "snapshot-created" | "snapshot-removed" | "snapshots-submitted" | "candidate-returned" | "candidate-accepted" | "candidate-rejected" | "manual-row-added" | "field-edited" | "row-approved" | "row-rejected";
  timestamp: number;
  pageNumber: number;
  summary: string;
  details?: Record<string, unknown>;
};

type TextSpan = BoundingBox & {
  text: string;
  itemCount: number;
};

type ExtractionRow = {
  id: string;
  plant: string;
  process: string;
  pid: string;
  documentTitle: string;
  referenceEquipment: string;
  sourceType: string;
  progressiveNumber: string;
  sourceSubtype: string;
  tag: string;
  dnMm: string;
  insulation: string;
  accessibility: string;
  streamPhase: string;
  streamCode: string;
  confidenceScore: number;
  confidenceBand: "High" | "Medium" | "Low";
  sourcePage: number;
  evidenceText: string;
  drawingRegion: string;
  boundingBox: BoundingBox | null;
  pagePixelBox?: BoundingBox | null;
  boundingBoxSource?: "model" | "text" | "region" | "ocr" | "validated" | "raw-ai";
  category?: string;
  rejectedReason?: string;
  // Multi-run agreement. Present ONLY on rows compiled from a reviewer-invoked review
  // sweep; null on every ordinary single-run extraction. Null means "no agreement was
  // measured" — which is NOT the same as low agreement, and must never render as a badge.
  candidateId?: string;
  runsValidated?: number | null;
  runsTotal?: number | null;
  agreement?: number | null;
  agreementLevel?: "high" | "medium" | "low" | "unknown" | "";
  methaneRelevance: "Likely methane" | "Possible methane" | "Unclear" | "Not methane indicated";
  methaneReasoning: string;
  uncertaintyReason: string;
  validationStatus: ReviewStatus;
  reviewerNotes: string;
};

type OverlayItem = {
  id: string;
  bbox: BoundingBox;
  tag?: string;
  text?: string;
  cleanedText?: string;
  category?: string;
  confidence?: number;
  rejectedReason?: string;
  reviewStatus?: ReviewStatus;
};

type SymbolOverlayItem = {
  id: string;
  bbox: BoundingBox;
  confidence?: number;
  symbolType?: string;
  symbolGroup?: string;
};

type TileOverlay = {
  id: string;
  tileX: number;
  tileY: number;
  tileWidth: number;
  tileHeight: number;
};

type PageOverlayPayload = {
  page?: {
    imageWidth: number;
    imageHeight: number;
    pageNumber: number;
  };
  tiles: TileOverlay[];
  ocr: OverlayItem[];
  candidates: OverlayItem[];
  symbols: SymbolOverlayItem[];
  rawAi: OverlayItem[];
  validated: OverlayItem[];
};

type DebugOverlays = {
  coordinateGrid: boolean;
  tileBoundaries: boolean;
  ocrBoxes: boolean;
  symbolBoxes: boolean;
  rawAiBoxes: boolean;
  validatedBoxes: boolean;
  rejectedBoxes: boolean;
  confidenceLabels: boolean;
  rejectionLabels: boolean;
};

// Present only when a reviewer-invoked multi-run review sweep produced this register.
// Null for an ordinary single-run extraction — the distinction matters, see ReviewBanner.
type ReviewSummary = {
  runsRequested: number;
  runsCompleted: number;
  // Register rows counted per run, on byte-identical input. The spread between them is the
  // DOCUMENT's instability, which is a different thing from any single row's agreement.
  rowCountSwing: number;
  high: number;
  medium: number;
  low: number;
  unknown: number;
  pages: Array<{ pageNumber: number; rowsPerRun: number[]; rowCountSwing: number | null }>;
};

type ExtractionResult = {
  documentSummary: {
    documentTitle: string;
    drawingNumber: string;
    pageNumber: number;
    overallConfidence: number;
    notes: string;
  };
  review?: ReviewSummary | null;
  warnings: string[];
  rows: ExtractionRow[];
};

type SourceDocument = {
  documentId?: string;
  name: string;
  kind: "library";
  fileType: "pdf" | "image" | "other";
  url?: string;
  file?: File;
  path?: string;
  size?: number;
  mimeType?: string;
  renderable: boolean;
};

type PreviewScale = "fit" | "50" | "75" | "100" | "125" | "150" | "200" | "250";

const ZOOM_STEPS: PreviewScale[] = ["50", "75", "100", "125", "150", "200", "250"];

const fieldLabels: Record<keyof Pick<ExtractionRow, "plant" | "process" | "pid" | "documentTitle" | "referenceEquipment" | "sourceType" | "progressiveNumber" | "sourceSubtype" | "tag" | "dnMm" | "insulation" | "accessibility" | "streamPhase" | "streamCode">, string> = {
  plant: "Plant",
  process: "Process",
  pid: "P&ID",
  documentTitle: "Document title",
  referenceEquipment: "Reference equipment",
  sourceType: "Source type",
  progressiveNumber: "Progressive n°",
  sourceSubtype: "Source subtype",
  tag: "Tag",
  dnMm: "DN (mm)",
  insulation: "Insulation",
  accessibility: "Accessibility",
  streamPhase: "Stream phase",
  streamCode: "Stream code"
};

function App() {
  const [apiMode, setApiMode] = React.useState<ApiMode>("Demo fallback");
  const [connectivityStatus, setConnectivityStatus] = React.useState<ConnectivityStatus>("checking");
  const [apiReachable, setApiReachable] = React.useState<boolean | null>(null);
  const [model, setModel] = React.useState("demo");
  const [highAccuracyModel, setHighAccuracyModel] = React.useState("gpt-5.5");
  const [nvidiaModel, setNvidiaModel] = React.useState("nvidia/nemotron-3-ultra-550b-a55b");
  const [nvidiaConfigured, setNvidiaConfigured] = React.useState(false);
  const [selectedModelMode, setSelectedModelMode] = React.useState<"standard" | "high" | "nvidia">("standard");
  const [documentTree, setDocumentTree] = React.useState<DocumentTreeNode | null>(null);
  const [selectedFolderPath, setSelectedFolderPath] = React.useState("");
  const [expandedFolders, setExpandedFolders] = React.useState<Set<string>>(() => new Set([""]));
  const [isDraggingDocuments, setIsDraggingDocuments] = React.useState(false);
  const [isUploadingDocuments, setIsUploadingDocuments] = React.useState(false);
  const [draggedDocumentItem, setDraggedDocumentItem] = React.useState<DraggedDocumentItem | null>(null);
  const [documentModal, setDocumentModal] = React.useState<DocumentModalState | null>(null);
  const [isDocumentModalBusy, setIsDocumentModalBusy] = React.useState(false);
  const [source, setSource] = React.useState<SourceDocument | null>(null);
  const [pageNumber, setPageNumber] = React.useState(1);
  const [pageCount, setPageCount] = React.useState(1);
  const [rendered, setRendered] = React.useState<RenderedImage | null>(null);
  const [textBoxes, setTextBoxes] = React.useState<TextBox[]>([]);
  const [tiles, setTiles] = React.useState<ExtractionImage[]>([]);
  const [extractMode, setExtractMode] = React.useState<"high-precision" | "full-page">("high-precision");
  const [previewScale, setPreviewScale] = React.useState<PreviewScale>("fit");
  const [canvasHeight, setCanvasHeight] = React.useState(360);
  const [isRendering, setIsRendering] = React.useState(false);
  const [isExtracting, setIsExtracting] = React.useState(false);
  const [isRegionToolActive, setIsRegionToolActive] = React.useState(false);
  const [isRegionRescanning, setIsRegionRescanning] = React.useState(false);
  const [regionDraft, setRegionDraft] = React.useState<BoundingBox | null>(null);
  const [snapshotQueue, setSnapshotQueue] = React.useState<SnapshotRegion[]>([]);
  const [pendingCandidates, setPendingCandidates] = React.useState<PendingCandidate[]>([]);
  const [qaLearningEvents, setQaLearningEvents] = React.useState<QaLearningEvent[]>([]);
  const [qaTrailReadyKey, setQaTrailReadyKey] = React.useState("");
  const [result, setResult] = React.useState<ExtractionResult | null>(null);
  const [rows, setRows] = React.useState<ExtractionRow[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pulseBoxId, setPulseBoxId] = React.useState<string | null>(null);
  const [showAllBoxes, setShowAllBoxes] = React.useState(false);
  const [isDocumentsCollapsed, setIsDocumentsCollapsed] = React.useState(false);
  const [isInspectorCollapsed, setIsInspectorCollapsed] = React.useState(false);
  const [pageOverlays, setPageOverlays] = React.useState<PageOverlayPayload | null>(null);
  const [debugOverlays, setDebugOverlays] = React.useState<DebugOverlays>({
    coordinateGrid: false,
    tileBoundaries: false,
    ocrBoxes: false,
    symbolBoxes: false,
    rawAiBoxes: false,
    validatedBoxes: true,
    rejectedBoxes: false,
    confidenceLabels: false,
    rejectionLabels: false
  });
  const [isCanvasExpanded, setIsCanvasExpanded] = React.useState(false);
  const [isPanning, setIsPanning] = React.useState(false);
  const previewStageRef = React.useRef<HTMLDivElement | null>(null);
  const pageFrameRef = React.useRef<HTMLDivElement | null>(null);
  const expandedPreviewStageRef = React.useRef<HTMLDivElement | null>(null);
  const expandedPageFrameRef = React.useRef<HTMLDivElement | null>(null);
  const pulseTimerRef = React.useRef<number | null>(null);
  const resizeStateRef = React.useRef<{ startY: number; startHeight: number } | null>(null);
  const panStateRef = React.useRef<{
    stage: HTMLDivElement;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  React.useEffect(() => {
    void refreshHealth();
    void loadDocuments();
    void checkConnectivity();

    const handleOnline = () => void checkConnectivity();
    const handleOffline = () => setConnectivityStatus("offline");
    const interval = window.setInterval(() => {
      void checkConnectivity();
      void refreshHealth();
    }, 30000);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      if (pulseTimerRef.current) {
        window.clearTimeout(pulseTimerRef.current);
      }
      window.clearInterval(interval);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  React.useEffect(() => {
    if (!source) return;
    if (!source.renderable) {
      clearRenderedDocument();
      return;
    }
    void renderSource(source, pageNumber);
  }, [source, pageNumber]);

  React.useEffect(() => {
    if (!source?.documentId) {
      setPageOverlays(null);
      return;
    }
    void loadPageOverlays(source.documentId, pageNumber);
  }, [source?.documentId, pageNumber]);

  // Load stored rows once per document (not per page) so re-opening a processed drawing shows its
  // register immediately. runExtraction still overwrites rows with its live result on the same doc.
  React.useEffect(() => {
    if (!source?.documentId) return;
    void loadStoredRows(source.documentId);
  }, [source?.documentId]);

  const currentDocumentName = source?.name || "No document selected";
  const selectedModelName = selectedModelMode === "nvidia" ? nvidiaModel : selectedModelMode === "high" ? highAccuracyModel : model;
  const isLiveAiMode = apiMode === "OpenAI live" || apiMode === "NVIDIA NIM";
  const pageRowsWithBoxes = rows.filter((row) => row.sourcePage === pageNumber && getBoundingBox(row));
  const isExtractionBusy = isExtracting || isRegionRescanning;
  const qaTrailKey = buildQaTrailKey(source, pageNumber);
  const qaLearningSummary = React.useMemo(() => buildQaLearningSummary(qaLearningEvents), [qaLearningEvents]);

  React.useEffect(() => {
    setQaTrailReadyKey("");
    setQaLearningEvents(readQaLearningEvents(qaTrailKey));
    setSnapshotQueue([]);
    setPendingCandidates([]);
    setRegionDraft(null);
    setQaTrailReadyKey(qaTrailKey);
  }, [qaTrailKey]);

  React.useEffect(() => {
    if (qaTrailReadyKey !== qaTrailKey) return;
    writeQaLearningEvents(qaTrailKey, qaLearningEvents);
  }, [qaTrailKey, qaTrailReadyKey, qaLearningEvents]);

  const selectedRow = rows.find((row) => row.id === selectedId) || rows[0] || null;
  const approvedRows = rows.filter((row) => row.validationStatus === "approved" || row.validationStatus === "corrected");
  const exportRows = approvedRows.length > 0 ? approvedRows : rows.filter((row) => row.validationStatus !== "rejected");
  const lowConfidenceRows = rows.filter((row) => row.confidenceBand === "Low" || row.confidenceScore < 50);
  // Agreement UI appears ONLY when a multi-run sweep actually produced these rows. Gate on
  // the sweep summary, not on the rows: if a sweep ran, every row has a measured agreement
  // (even 1/3), so an absent value means the measurement was never taken, not that it was
  // zero. Rendering a badge in that case would invent a measurement.
  const reviewSummary = result?.review ?? null;
  const hasAgreement = Boolean(reviewSummary);
  const methaneRows = rows.filter((row) => row.methaneRelevance === "Likely methane" || row.methaneRelevance === "Possible methane");

  React.useEffect(() => {
    if (!selectedRow || !rendered) return;
    if (selectedRow.sourcePage !== pageNumber) return;
    scrollToRowBox(selectedRow);
  }, [selectedId, rendered, pageNumber, rows, isCanvasExpanded]);

  React.useEffect(() => {
    const stages = [previewStageRef.current, expandedPreviewStageRef.current].filter(Boolean) as HTMLDivElement[];
    if (stages.length === 0) return;

    const handleWheel = (event: WheelEvent) => {
      handlePreviewWheel(event, event.currentTarget as HTMLDivElement);
    };

    stages.forEach((stage) => stage.addEventListener("wheel", handleWheel, { passive: false }));
    return () => {
      stages.forEach((stage) => stage.removeEventListener("wheel", handleWheel));
    };
  }, [rendered, previewScale, isCanvasExpanded]);

  React.useEffect(() => {
    if (!isCanvasExpanded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsCanvasExpanded(false);
      }
    };
    document.body.classList.add("canvas-expanded-active");
    window.addEventListener("keydown", handleKeyDown);
    window.setTimeout(() => selectedRow && scrollToRowBox(selectedRow), 120);
    return () => {
      document.body.classList.remove("canvas-expanded-active");
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isCanvasExpanded, selectedRow]);

  async function refreshHealth() {
    try {
      const response = await fetch(`${API_BASE}/api/health`);
      const data = await response.json();
      setApiMode(data.mode);
      setModel(data.model);
      setHighAccuracyModel(data.highAccuracyModel || data.model);
      setNvidiaModel(data.nvidiaModel || "nvidia/nemotron-3-ultra-550b-a55b");
      setNvidiaConfigured(Boolean(data.nvidiaConfigured));
      setApiReachable(true);
    } catch {
      setApiReachable(false);
      setError(`Could not reach the ExtractIQ API at ${API_BASE}. Start the backend with \`npm run dev\` (or \`npm run dev:server\`).`);
    }
  }

  async function checkConnectivity() {
    if (!navigator.onLine) {
      setConnectivityStatus("offline");
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3500);
    try {
      await fetch("https://www.gstatic.com/generate_204", {
        cache: "no-store",
        mode: "no-cors",
        signal: controller.signal
      });
      setConnectivityStatus("connected");
    } catch {
      setConnectivityStatus("offline");
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function loadDocuments() {
    try {
      const response = await fetch(`${API_BASE}/api/documents`);
      const data = await response.json();
      setDocumentTree(data.tree || null);
    } catch {
      setError("Could not load documents from the local API server.");
    }
  }

  async function loadPageOverlays(documentId: string, nextPageNumber: number) {
    try {
      const response = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(documentId)}/pages/${nextPageNumber}/overlays`);
      if (!response.ok) return;
      const data = await response.json();
      setPageOverlays(data);
    } catch {
      setPageOverlays(null);
    }
  }

  // Repopulate the review register with the document's already-extracted rows when it is opened, so a
  // previously-processed drawing shows its tags immediately instead of an empty "0 rows" table. Rows are
  // document-wide (all pages); the register filters to the current page itself.
  async function loadStoredRows(documentId: string) {
    try {
      const response = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(documentId)}/rows`);
      if (!response.ok) return;
      const data = await response.json();
      const storedRows = normalizeRowsForReview(data.rows || [], textBoxes);
      setRows(storedRows);
      setSelectedId((current) => current ?? storedRows[0]?.id ?? null);
    } catch {
      // Non-fatal: leave the register empty if stored rows cannot be fetched.
    }
  }

  async function renderSource(nextSource: SourceDocument, nextPage: number) {
    setError(null);
    setIsRendering(true);
    setRendered(null);
    setTextBoxes([]);
    setTiles([]);
    try {
      if (nextSource.fileType === "image") {
        const dataUrl = nextSource.file
          ? await readFileAsDataUrl(nextSource.file)
          : await fetchDocumentDataUrl(nextSource);
        await setImageRender(dataUrl);
        setPageCount(1);
        return;
      }

      const buffer = nextSource.file
        ? await nextSource.file.arrayBuffer()
        : await fetchDocumentBuffer(nextSource);

      const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
      setPageCount(pdf.numPages);
      const safePage = Math.min(Math.max(nextPage, 1), pdf.numPages);
      if (safePage !== nextPage) {
        setPageNumber(safePage);
        return;
      }
      const page = await pdf.getPage(safePage);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(3, Math.max(1.5, 1700 / baseViewport.width));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas rendering is not available in this browser.");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const dataUrl = canvas.toDataURL("image/png");
      setRendered({ dataUrl, width: canvas.width, height: canvas.height });
      const textContent = await page.getTextContent();
      setTextBoxes(extractPdfTextBoxes(textContent, viewport, canvas.width, canvas.height));
      setTiles(createTiles(canvas));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRendering(false);
    }
  }

  async function setImageRender(dataUrl: string) {
    const image = await loadImage(dataUrl);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1900 / image.width);
    canvas.width = Math.max(1, Math.floor(image.width * scale));
    canvas.height = Math.max(1, Math.floor(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas rendering is not available in this browser.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    setRendered({ dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height });
    setTiles(createTiles(canvas));
  }

  async function runExtraction() {
    if (!rendered && !source?.documentId) {
      setError("Render or upload a drawing page before extraction.");
      return;
    }
    if (isExtractionBusy) return;
    setIsExtracting(true);
    setError(null);
    try {
      if (source?.documentId) {
        const response = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(source.documentId)}/process`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            aiProvider: selectedModelMode === "nvidia" ? "nvidia" : "openai",
            accuracyMode: selectedModelMode === "high" ? "high" : "standard",
            requestedModel: selectedModelName
          })
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.detail || data.error || "OCR-first extraction failed.");
        }
        setApiMode(data.mode);
        setModel(data.model);
        const nextRows = normalizeRowsForReview(data.result?.rows || [], textBoxes);
        setResult(data.result);
        setRows(nextRows);
        setSelectedId(nextRows[0]?.id || null);
        setPageOverlays(data.overlays || null);
        setShowAllBoxes(true);
        return;
      }

      if (!rendered) {
        setError("Render or upload a drawing page before extraction.");
        return;
      }

      const fullPageImage: ExtractionImage = {
        label: `Full page ${pageNumber}`,
        dataUrl: rendered.dataUrl,
        kind: "page",
        bounds: { x: 0, y: 0, width: 100, height: 100 }
      };
      const images = extractMode === "high-precision" && tiles.length > 0
        ? [fullPageImage, ...tiles]
        : [fullPageImage];

      const response = await fetch(`${API_BASE}/api/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentName: source?.name || "Uploaded P&ID",
          pageNumber,
          extractionMode: extractMode,
          accuracyMode: selectedModelMode === "high" ? "high" : "standard",
          requestedModel: selectedModelMode === "nvidia" ? model : selectedModelName,
          images,
          qaLearningSummary
        })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || data.error || "Extraction failed.");
      }
      setApiMode(data.mode);
      setModel(data.model);
      const nextRows = normalizeRowsForReview(data.result.rows || [], textBoxes);
      setResult(data.result);
      setRows(nextRows);
      setSelectedId(nextRows[0]?.id || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExtracting(false);
    }
  }

  async function runSnapshotBatchRescan() {
    if (!rendered || snapshotQueue.length === 0) {
      setError("Draw at least one snapshot region before rescanning.");
      return;
    }
    if (isExtractionBusy) return;

    setIsRegionRescanning(true);
    setError(null);
    try {
      const fullPageImage: ExtractionImage = {
        label: `Full page ${pageNumber}`,
        dataUrl: rendered.dataUrl,
        kind: "page",
        bounds: { x: 0, y: 0, width: 100, height: 100 }
      };
      const images: ExtractionImage[] = [
        fullPageImage,
        ...snapshotQueue.map((snapshot) => ({
          label: snapshot.label,
          dataUrl: snapshot.dataUrl,
          kind: "region" as const,
          bounds: snapshot.bounds
        }))
      ];
      logQaEvent("snapshots-submitted", `Submitted ${snapshotQueue.length} reviewer snapshot${snapshotQueue.length === 1 ? "" : "s"} for batch rescan.`, {
        snapshotIds: snapshotQueue.map((snapshot) => snapshot.id),
        labels: snapshotQueue.map((snapshot) => snapshot.label)
      });

      const response = await fetch(`${API_BASE}/api/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentName: source?.name || "Uploaded P&ID",
          pageNumber,
          extractionMode: "snapshot-batch-rescan",
          accuracyMode: selectedModelMode === "high" ? "high" : "standard",
          requestedModel: selectedModelMode === "nvidia" ? model : selectedModelName,
          images,
          qaLearningSummary
        })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || data.error || "Snapshot rescan failed.");
      }

      setApiMode(data.mode);
      setModel(data.model);
      const candidates = normalizeRowsForReview(data.result.rows || [], textBoxes).map((row, index) => ({
        ...row,
        candidateId: `candidate-${Date.now()}-${index + 1}`,
        boundingBoxSource: row.boundingBoxSource || "region",
        snapshotLabel: findSnapshotLabelForRow(row, snapshotQueue)
      }));
      setResult((current) => data.result || current);
      setPendingCandidates(candidates);
      setShowAllBoxes(true);
      setIsRegionToolActive(false);
      candidates.forEach((candidate) => {
        logQaEvent("candidate-returned", `Model returned ${candidate.tag || candidate.sourceSubtype || candidate.sourceType || "candidate"} from ${candidate.snapshotLabel}.`, {
          candidateId: candidate.candidateId,
          tag: candidate.tag,
          sourceType: candidate.sourceType,
          confidenceBand: candidate.confidenceBand,
          snapshotLabel: candidate.snapshotLabel
        });
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRegionRescanning(false);
    }
  }

  async function fetchDocumentBuffer(nextSource: SourceDocument) {
    const url = nextSource.path
      ? `${API_BASE}/api/documents/file?path=${encodeURIComponent(nextSource.path)}`
      : `${API_BASE}${nextSource.url}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Could not load the selected document.");
    }
    return response.arrayBuffer();
  }

  async function fetchDocumentDataUrl(nextSource: SourceDocument) {
    const url = nextSource.path
      ? `${API_BASE}/api/documents/file?path=${encodeURIComponent(nextSource.path)}`
      : `${API_BASE}${nextSource.url}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Could not load the selected image.");
    }
    const blob = await response.blob();
    return readBlobAsDataUrl(blob);
  }

  function clearRenderedDocument() {
    setRendered(null);
    setTextBoxes([]);
    setTiles([]);
    setPageCount(1);
    setIsRendering(false);
  }

  function resetReviewState() {
    setPageNumber(1);
    setResult(null);
    setRows([]);
    setSelectedId(null);
    setPageOverlays(null);
  }

  function chooseDocument(file: DocumentTreeNode) {
    const renderType = getRenderableFileType(file.name, file.mimeType);
    setError(null);
    setSource({
      documentId: file.id,
      name: file.name,
      kind: "library",
      fileType: renderType || "other",
      path: file.path,
      size: file.size,
      mimeType: file.mimeType,
      renderable: Boolean(renderType)
    });
    resetReviewState();
  }

  function createFolder() {
    setDocumentModal({
      kind: "create-folder",
      parentPath: selectedFolderPath,
      parentName: selectedFolderPath || "Root",
      value: ""
    });
  }

  async function performCreateFolder(folderName: string, parentPath: string) {
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/api/documents/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentPath, name: folderName.trim() })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not create folder.");
      }
      setExpandedFolders((current) => new Set([...current, parentPath, data.path || ""]));
      setSelectedFolderPath(data.path || parentPath);
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files);
    event.target.value = "";
  }

  async function uploadFiles(fileList: FileList | File[] | null) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setIsUploadingDocuments(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append("targetPath", selectedFolderPath);
      files.forEach((file) => formData.append("files", file));
      const response = await fetch(`${API_BASE}/api/documents/upload`, {
        method: "POST",
        body: formData
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not upload files.");
      }
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUploadingDocuments(false);
      setIsDraggingDocuments(false);
    }
  }

  function handleDocumentDragOver(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    setIsDraggingDocuments(true);
  }

  function handleDocumentDragLeave(event: React.DragEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDraggingDocuments(false);
    }
  }

  function handleDocumentDrop(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    if (draggedDocumentItem) {
      void moveDocumentItem(draggedDocumentItem, selectedFolderPath);
      return;
    }
    void uploadFiles(event.dataTransfer.files);
  }

  function toggleFolder(path: string) {
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }

  function selectFolder(path: string) {
    setSelectedFolderPath(path);
    setExpandedFolders((current) => new Set([...current, path]));
  }

  function handleDocumentDragStart(event: React.DragEvent<HTMLElement>, node: DocumentTreeNode) {
    const item = { type: node.type, path: node.path } satisfies DraggedDocumentItem;
    setDraggedDocumentItem(item);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-extractiq-document", JSON.stringify(item));
    event.dataTransfer.setData("text/plain", node.path);
  }

  function handleDocumentDragEnd() {
    setDraggedDocumentItem(null);
    setIsDraggingDocuments(false);
  }

  function handleFolderDragOver(event: React.DragEvent<HTMLElement>, folderPath: string) {
    if (!draggedDocumentItem && Array.from(event.dataTransfer.types).includes("Files")) {
      event.preventDefault();
      setIsDraggingDocuments(true);
      return;
    }
    if (draggedDocumentItem && canMoveDocumentItem(draggedDocumentItem, folderPath)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
  }

  function handleFolderDrop(event: React.DragEvent<HTMLElement>, folderPath: string) {
    event.preventDefault();
    event.stopPropagation();
    selectFolder(folderPath);
    if (draggedDocumentItem) {
      void moveDocumentItem(draggedDocumentItem, folderPath);
      return;
    }
    void uploadFiles(event.dataTransfer.files);
  }

  function canMoveDocumentItem(item: DraggedDocumentItem, targetFolderPath: string) {
    if (item.path === targetFolderPath) return false;
    if (getParentPath(item.path) === targetFolderPath) return false;
    return item.type !== "folder" || !isSameOrChildDocumentPath(targetFolderPath, item.path);
  }

  async function moveDocumentItem(item: DraggedDocumentItem, targetParentPath: string) {
    if (!canMoveDocumentItem(item, targetParentPath)) {
      setDraggedDocumentItem(null);
      setIsDraggingDocuments(false);
      return;
    }
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/api/documents/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcePath: item.path, targetParentPath })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not move document item.");
      }
      updateDocumentPathReferences(item.path, data.path || item.path);
      setExpandedFolders((current) => new Set([...current, targetParentPath]));
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDraggedDocumentItem(null);
      setIsDraggingDocuments(false);
    }
  }

  function renameDocumentItem(node: DocumentTreeNode) {
    setDocumentModal({ kind: "rename", node, value: node.name });
  }

  async function performRenameDocumentItem(node: DocumentTreeNode, nextName: string) {
    if (!nextName.trim() || nextName.trim() === node.name) return;
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/api/documents/rename`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: node.path, name: nextName.trim() })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not rename document item.");
      }
      updateDocumentPathReferences(node.path, data.path || node.path);
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  function removeDocumentItem(node: DocumentTreeNode) {
    setDocumentModal({ kind: "remove", node });
  }

  async function performRemoveDocumentItem(node: DocumentTreeNode) {
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/api/documents?path=${encodeURIComponent(node.path)}`, {
        method: "DELETE"
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not remove document item.");
      }
      if (source?.path && isSameOrChildDocumentPath(source.path, node.path)) {
        setSource(null);
        clearRenderedDocument();
        resetReviewState();
      }
      if (isSameOrChildDocumentPath(selectedFolderPath, node.path)) {
        setSelectedFolderPath(getParentPath(node.path));
      }
      setExpandedFolders((current) => {
        const next = new Set(Array.from(current).filter((path) => !isSameOrChildDocumentPath(path, node.path)));
        next.add(getParentPath(node.path));
        return next;
      });
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  function updateDocumentPathReferences(previousPath: string, nextPath: string) {
    setSelectedFolderPath((current) => replaceDocumentPathPrefix(current, previousPath, nextPath));
    setExpandedFolders((current) => new Set(Array.from(current).map((path) => replaceDocumentPathPrefix(path, previousPath, nextPath))));
    setSource((current) => {
      if (!current?.path || !isSameOrChildDocumentPath(current.path, previousPath)) return current;
      const path = replaceDocumentPathPrefix(current.path, previousPath, nextPath);
      const renderType = getRenderableFileType(path);
      return { ...current, path, name: getPathName(path), fileType: renderType || "other", renderable: Boolean(renderType) };
    });
  }

  function getSelectedFolderNode(): DocumentTreeNode {
    return {
      type: "folder",
      name: getPathName(selectedFolderPath),
      path: selectedFolderPath,
      children: []
    };
  }

  function closeDocumentModal() {
    if (isDocumentModalBusy) return;
    setDocumentModal(null);
  }

  function updateDocumentModalValue(value: string) {
    setDocumentModal((current) => {
      if (!current || current.kind === "remove") return current;
      return { ...current, value };
    });
  }

  async function submitDocumentModal(event?: React.FormEvent) {
    event?.preventDefault();
    if (!documentModal || isDocumentModalBusy) return;
    setIsDocumentModalBusy(true);
    try {
      if (documentModal.kind === "create-folder") {
        const value = documentModal.value.trim();
        if (!value) return;
        await performCreateFolder(value, documentModal.parentPath);
      } else if (documentModal.kind === "rename") {
        const value = documentModal.value.trim();
        if (!value || value === documentModal.node.name) return;
        await performRenameDocumentItem(documentModal.node, value);
      } else {
        await performRemoveDocumentItem(documentModal.node);
      }
      setDocumentModal(null);
    } finally {
      setIsDocumentModalBusy(false);
    }
  }

  function updateRow(id: string, patch: Partial<ExtractionRow>) {
    const existingRow = rows.find((row) => row.id === id);
    if (existingRow) {
      Object.entries(patch).forEach(([field, nextValue]) => {
        const previousValue = existingRow[field as keyof ExtractionRow];
        if (String(previousValue ?? "") === String(nextValue ?? "")) return;
        if (field === "validationStatus") {
          const eventType = nextValue === "approved" ? "row-approved" : nextValue === "rejected" ? "row-rejected" : "field-edited";
          logQaEvent(eventType, `${existingRow.tag || existingRow.sourceSubtype || "Row"} marked ${String(nextValue)}.`, {
            rowId: existingRow.id,
            tag: existingRow.tag,
            previousValue,
            nextValue
          });
          return;
        }
        logQaEvent("field-edited", `Reviewer changed ${field} on ${existingRow.tag || existingRow.sourceSubtype || "row"}.`, {
          rowId: existingRow.id,
          tag: existingRow.tag,
          field,
          previousValue,
          nextValue
        });
      });
    }
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    void persistReviewPatch(id, patch);
  }

  async function persistReviewPatch(id: string, patch: Partial<ExtractionRow>) {
    if (!source?.documentId || id.startsWith("manual-")) return;
    const payload: Record<string, unknown> = { documentId: source.documentId };
    if (patch.validationStatus) payload.reviewStatus = patch.validationStatus;
    if (patch.tag !== undefined) payload.tag = patch.tag;
    if (patch.category !== undefined || patch.sourceSubtype !== undefined) payload.category = patch.category || patch.sourceSubtype;
    if (patch.pagePixelBox) payload.bbox = patch.pagePixelBox;
    else if (patch.boundingBox && pageOverlays?.page) payload.bbox = percentToPixelBox(patch.boundingBox, pageOverlays.page);
    if (patch.rejectedReason !== undefined) payload.rejectedReason = patch.rejectedReason;
    try {
      await fetch(`${API_BASE}/api/extractions/${encodeURIComponent(id)}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch {
      // Local UI stays responsive; refresh overlays will reveal any persistence issue.
    }
  }

  async function mergeSelectedDuplicates() {
    if (!selectedRow) return;
    const selectedBox = getBoundingBox(selectedRow);
    const duplicates = rows.filter((row) => {
      if (row.id === selectedRow.id || row.sourcePage !== selectedRow.sourcePage) return false;
      if (normalizeReviewKey(row.category || row.sourceSubtype || row.sourceType) !== normalizeReviewKey(selectedRow.category || selectedRow.sourceSubtype || selectedRow.sourceType)) return false;
      if (normalizeReviewKey(row.tag) && normalizeReviewKey(row.tag) !== normalizeReviewKey(selectedRow.tag)) return false;
      const rowBox = getBoundingBox(row);
      return Boolean(selectedBox && rowBox && calculatePercentIoU(selectedBox, rowBox) >= 0.35);
    });
    if (duplicates.length === 0) return;
    if (source?.documentId) {
      try {
        await fetch(`${API_BASE}/api/extractions/merge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: source.documentId,
            keepId: selectedRow.id,
            mergeIds: duplicates.map((row) => row.id)
          })
        });
      } catch {
        // Keep local merge state; persisted overlays can be refreshed later.
      }
    }
    setRows((current) => current.map((row) => duplicates.some((duplicate) => duplicate.id === row.id)
      ? { ...row, validationStatus: "rejected", rejectedReason: "Merged into duplicate review item" }
      : row));
    logQaEvent("field-edited", `Merged ${duplicates.length} duplicate row${duplicates.length === 1 ? "" : "s"} into ${selectedRow.tag || selectedRow.sourceSubtype || "selected row"}.`, {
      keepId: selectedRow.id,
      mergeIds: duplicates.map((row) => row.id)
    });
  }

  async function addBlankRow() {
    if (source?.documentId) {
      try {
        const response = await fetch(`${API_BASE}/api/extractions/manual`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: source.documentId,
            pageNumber,
            category: "unknown",
            tag: "",
            description: "",
            evidenceText: "Manually added by reviewer."
          })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not add manual row.");
        const row = data.row as ExtractionRow;
        setRows((current) => [...current, row]);
        setSelectedId(row.id);
        logQaEvent("manual-row-added", "Reviewer manually added a register row.", {
          rowId: row.id,
          pageNumber: row.sourcePage
        });
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const blank: ExtractionRow = {
      id: `manual-${Date.now()}`,
      plant: "",
      process: "",
      pid: source?.name.replace(/\.pdf$/i, "") || "",
      documentTitle: source?.name || "",
      referenceEquipment: "",
      sourceType: "",
      progressiveNumber: "",
      sourceSubtype: "",
      tag: "",
      dnMm: "",
      insulation: "",
      accessibility: "",
      streamPhase: "",
      streamCode: "",
      confidenceScore: 100,
      confidenceBand: "High",
      sourcePage: pageNumber,
      evidenceText: "Manually added by reviewer.",
      drawingRegion: "",
      boundingBox: null,
      methaneRelevance: "Unclear",
      methaneReasoning: "",
      uncertaintyReason: "",
      validationStatus: "pending",
      reviewerNotes: ""
    };
    setRows((current) => [...current, blank]);
    setSelectedId(blank.id);
    logQaEvent("manual-row-added", "Reviewer manually added a register row.", {
      rowId: blank.id,
      pageNumber: blank.sourcePage
    });
  }

  function logQaEvent(type: QaLearningEvent["type"], summary: string, details?: Record<string, unknown>) {
    const event: QaLearningEvent = {
      id: `qa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      timestamp: Date.now(),
      pageNumber,
      summary,
      details
    };
    setQaLearningEvents((current) => [...current, event].slice(-250));
  }

  function acceptCandidates(candidates: PendingCandidate[]) {
    if (candidates.length === 0) return;
    const acceptedRows = candidates.map(({ candidateId, snapshotLabel, ...row }) => row);
    setRows((current) => [...current, ...acceptedRows]);
    setSelectedId(acceptedRows[0]?.id || selectedId);
    setPendingCandidates((current) => current.filter((candidate) => !candidates.some((accepted) => accepted.candidateId === candidate.candidateId)));
    candidates.forEach((candidate) => {
      logQaEvent("candidate-accepted", `Reviewer accepted ${candidate.tag || candidate.sourceSubtype || candidate.sourceType || "candidate"} from ${candidate.snapshotLabel}.`, {
        candidateId: candidate.candidateId,
        rowId: candidate.id,
        tag: candidate.tag,
        sourceType: candidate.sourceType,
        snapshotLabel: candidate.snapshotLabel
      });
    });
  }

  function rejectCandidate(candidate: PendingCandidate) {
    setPendingCandidates((current) => current.filter((item) => item.candidateId !== candidate.candidateId));
    logQaEvent("candidate-rejected", `Reviewer rejected ${candidate.tag || candidate.sourceSubtype || candidate.sourceType || "candidate"} from ${candidate.snapshotLabel}.`, {
      candidateId: candidate.candidateId,
      tag: candidate.tag,
      sourceType: candidate.sourceType,
      snapshotLabel: candidate.snapshotLabel
    });
  }

  function clearSnapshot(snapshot: SnapshotRegion) {
    setSnapshotQueue((current) => current.filter((item) => item.id !== snapshot.id));
    logQaEvent("snapshot-removed", `Removed ${snapshot.label} from the snapshot queue.`, {
      snapshotId: snapshot.id,
      label: snapshot.label,
      bounds: snapshot.bounds
    });
  }

  function selectRow(row: ExtractionRow) {
    setSelectedId(row.id);
    const nextPage = Number(row.sourcePage || pageNumber || 1);
    if (nextPage !== pageNumber) {
      setPageNumber(nextPage);
      return;
    }
    scrollToRowBox(row);
  }

  function scrollToRowBox(row: ExtractionRow) {
    const box = getBoundingBox(row);
    const stage = (isCanvasExpanded ? expandedPreviewStageRef.current : previewStageRef.current) || previewStageRef.current;
    const frame = (isCanvasExpanded ? expandedPageFrameRef.current : pageFrameRef.current) || pageFrameRef.current;
    if (!box || !stage || !frame) return;

    if (previewScale === "fit" && row.boundingBoxSource !== "region" && (box.width < 3.2 || box.height < 2.2)) {
      setPreviewScale("125");
    }

    window.setTimeout(() => {
      const frameLeft = frame.offsetLeft;
      const frameTop = frame.offsetTop;
      const centerX = frameLeft + ((box.x + box.width / 2) / 100) * frame.clientWidth;
      const centerY = frameTop + ((box.y + box.height / 2) / 100) * frame.clientHeight;
      stage.scrollTo({
        left: Math.max(0, centerX - stage.clientWidth / 2),
        top: Math.max(0, centerY - stage.clientHeight / 2),
        behavior: "smooth"
      });
      setPulseBoxId(row.id);
      if (pulseTimerRef.current) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => setPulseBoxId(null), 1300);
    }, 160);
  }

  function renderCanvasControls(expanded = false) {
    const debugLayerItems = buildDebugLayerItems({
      toggles: debugOverlays,
      overlays: pageOverlays,
      rows,
      setDebugOverlays
    });
    return (
      <div className="toolbar-controls">
        <label>
          Page
          <input
            type="number"
            min={1}
            max={pageCount}
            value={pageNumber}
            onChange={(event) => setPageNumber(Number(event.target.value))}
          />
        </label>
        <span className="page-count">of {pageCount}</span>
        <label>
          Mode
          <select value={extractMode} onChange={(event) => setExtractMode(event.target.value as "high-precision" | "full-page")}>
            <option value="high-precision">High precision</option>
            <option value="full-page">Fast full page</option>
          </select>
        </label>
        <label>
          Zoom
          <select value={previewScale} onChange={(event) => setZoom(event.target.value as PreviewScale)}>
            <option value="fit">Fit width</option>
            <option value="50">50%</option>
            <option value="75">75%</option>
            <option value="100">100%</option>
            <option value="125">125%</option>
            <option value="150">150%</option>
            <option value="200">200%</option>
            <option value="250">250%</option>
          </select>
        </label>
        <div className="zoom-buttons" aria-label="PDF zoom controls">
          <button className="icon-button" type="button" title="Zoom out" onClick={() => stepZoom(-1)}>
            <Icons.ZoomOut className="icon-muted" />
          </button>
          <button className="icon-button" type="button" title="Zoom in" onClick={() => stepZoom(1)}>
            <Icons.ZoomIn className="icon-muted" />
          </button>
          <button className="icon-button fit-button" type="button" title="Fit to width" onClick={() => setZoom("fit")}>
            <Icons.PanelLeft className="icon-domain" />
            Fit
          </button>
        </div>
        <button
          className="icon-button fit-button"
          type="button"
          title={expanded ? "Exit expanded canvas" : "Expand document canvas"}
          disabled={!rendered}
          onClick={() => setIsCanvasExpanded(!expanded)}
        >
          {expanded ? <Icons.X className="icon-danger" /> : <Icons.Expand className="icon-domain" />}
          {expanded ? "Close" : "Expand"}
        </button>
        <label className="toggle-control">
          <input type="checkbox" checked={showAllBoxes} onChange={(event) => setShowAllBoxes(event.target.checked)} />
          Show boxes
        </label>
        <details className="debug-overlay-menu layers-menu">
          <summary><Icons.Layers className="icon-muted" /> Layers</summary>
          <div className="debug-overlay-panel layers-panel" role="group" aria-label="Debug overlay layers">
            <div className="layers-panel-header">
              <span>Layers</span>
              <small>{debugLayerItems.filter((item) => item.enabled).length} visible</small>
            </div>
            {debugLayerItems.map((item) => (
              <button
                className={item.enabled ? "layer-row active" : "layer-row"}
                type="button"
                key={item.key}
                onClick={() => item.setEnabled(!item.enabled)}
                title={`${item.enabled ? "Hide" : "Show"} ${item.label}`}
              >
                {item.enabled ? <Icons.Eye /> : <Icons.EyeOff />}
                <i className={`layer-dot ${item.tone}`} />
                <span>{item.label}</span>
                {typeof item.count === "number" && <strong>{item.count}</strong>}
              </button>
            ))}
          </div>
        </details>
        <button
          className={isRegionToolActive ? "ghost-button region-tool active" : "ghost-button region-tool"}
          type="button"
          disabled={!rendered || isExtractionBusy}
          title="Draw a reviewer snapshot region for targeted OpenAI rescan"
          onClick={() => {
            setIsRegionToolActive((current) => !current);
            setRegionDraft(null);
          }}
        >
          <Icons.ScanSearch className="icon-evidence" />
          {isRegionToolActive ? "Drawing region" : "Snapshot region"}
        </button>
        <button
          className="ghost-button region-rescan-button"
          type="button"
          disabled={!rendered || snapshotQueue.length === 0 || isExtractionBusy}
          title="Rescan all queued snapshot regions"
          onClick={runSnapshotBatchRescan}
        >
          <Icons.AiBoundingBox className="icon-domain" />
          {isRegionRescanning ? "Rescanning..." : `Rescan snapshots${snapshotQueue.length ? ` (${snapshotQueue.length})` : ""}`}
        </button>
        {snapshotQueue.length > 0 && (
          <button
            className="icon-button"
            type="button"
            disabled={isExtractionBusy}
            title="Clear all queued snapshots"
            onClick={() => {
              snapshotQueue.forEach((snapshot) => {
                logQaEvent("snapshot-removed", `Cleared ${snapshot.label} from the snapshot queue.`, {
                  snapshotId: snapshot.id,
                  label: snapshot.label,
                  bounds: snapshot.bounds
                });
              });
              setSnapshotQueue([]);
              setRegionDraft(null);
            }}
          >
            <Icons.X className="icon-muted" />
          </button>
        )}
        <button className="ghost-button" disabled={!source || isRendering || isExtractionBusy} onClick={() => source && renderSource(source, pageNumber)}>
          <Icons.RotateCw className="icon-domain" />
          Render
        </button>
      </div>
    );
  }

  function renderPreviewStage(
    stageRef: React.RefObject<HTMLDivElement | null>,
    frameRef: React.RefObject<HTMLDivElement | null>,
    expanded = false
  ) {
    return (
      <div
        ref={stageRef}
        className={`preview-stage scale-${previewScale} ${expanded ? "expanded-preview" : ""} ${isPanning ? "is-panning" : ""}`}
        onPointerDown={beginPreviewPan}
      >
        {isRendering && <SkeletonState label="Rendering drawing page..." />}
        {isExtractionBusy && !isRendering && (
          <ExtractionLoadingOverlay
            mode={isRegionRescanning ? "region" : "full"}
            imageCount={isRegionRescanning ? snapshotQueue.length + 1 : extractMode === "high-precision" ? tiles.length + 1 : 1}
            snapshotCount={isRegionRescanning ? snapshotQueue.length : 0}
            highPrecision={!isRegionRescanning && extractMode === "high-precision"}
            hasQaLearning={qaLearningSummary.length > 0}
          />
        )}
        {!isRendering && rendered && (
          <div
            ref={frameRef}
            className="page-frame"
            style={{ "--page-width": `${rendered.width}px` } as React.CSSProperties}
          >
            <img src={rendered.dataUrl} alt="Rendered P&ID page" />
            <DebugOverlayLayer overlays={pageOverlays} toggles={debugOverlays} rendered={rendered} />
            <div className={showAllBoxes ? "box-overlay show-all" : "box-overlay focused"}>
              {pageRowsWithBoxes.map((row) => (
                <BoundingBoxMarker
                  key={row.id}
                  row={row}
                  selected={selectedRow?.id === row.id}
                  pulsing={pulseBoxId === row.id}
                  showLabel={showAllBoxes}
                  onLocate={() => selectRow(row)}
                />
              ))}
            </div>
            {(snapshotQueue.length > 0 || regionDraft) && (
              <div className={isRegionToolActive ? "region-selection-preview active" : "region-selection-preview"}>
                {snapshotQueue.map((snapshot) => (
                  <div className="region-selection-box queued" style={boxStyle(snapshot.bounds)} key={snapshot.id}>
                    <span>{snapshot.label}</span>
                    <button
                      type="button"
                      title={`Remove ${snapshot.label}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        clearSnapshot(snapshot);
                      }}
                    >
                      <Icons.X />
                    </button>
                  </div>
                ))}
                {regionDraft && (
                  <div className="region-selection-box active-draft" style={boxStyle(regionDraft)}>
                    <span>Drawing snapshot</span>
                  </div>
                )}
              </div>
            )}
            {isRegionToolActive && (
              <div
                className="region-selection-layer"
                role="presentation"
                onPointerDown={(event) => beginRegionSelection(event, frameRef)}
              />
            )}
          </div>
        )}
        {!isRendering && !rendered && (
          <EmptyState
            title={source && !source.renderable ? "File stored in directory" : "No page rendered"}
            body={source && !source.renderable
              ? `${source.name} is saved, but this file type cannot be rendered for extraction.`
              : "Select a PDF or image from the document directory."}
            Icon={source ? getDocumentFileIcon(source.name, source.mimeType).Icon : undefined}
            iconClassName={source ? getDocumentFileIcon(source.name, source.mimeType).className : undefined}
          />
        )}
      </div>
    );
  }

  function renderDocumentNode(node: DocumentTreeNode, depth: number): React.ReactNode {
    if (node.type === "folder") {
      const isExpanded = expandedFolders.has(node.path);
      const isSelected = selectedFolderPath === node.path;
      const children = node.children || [];
      const canEditFolder = depth > 0;
      return (
        <div key={node.path || "root"} className="tree-group">
          <div
            className={isSelected ? "tree-row folder-row selected" : "tree-row folder-row"}
            style={{ "--tree-depth": depth } as React.CSSProperties}
            draggable={canEditFolder}
            onDragStart={(event) => canEditFolder && handleDocumentDragStart(event, node)}
            onDragEnd={handleDocumentDragEnd}
            onDragOver={(event) => handleFolderDragOver(event, node.path)}
            onDrop={(event) => handleFolderDrop(event, node.path)}
          >
            <button className="tree-toggle" type="button" title={isExpanded ? "Collapse folder" : "Expand folder"} onClick={() => toggleFolder(node.path)}>
              {isExpanded ? <Icons.ChevronDown /> : <Icons.ChevronRight />}
            </button>
            <button className="tree-main" type="button" title={node.path || "Root"} onClick={() => selectFolder(node.path)}>
              {depth === 0 ? <Icons.FolderRoot className="icon-muted" /> : isExpanded ? <Icons.FolderOpen className="icon-domain" /> : <Icons.Folder className="icon-muted" />}
              <span>{depth === 0 ? "Root" : node.name}</span>
            </button>
            {canEditFolder && (
              <div className="tree-actions">
                <button className="icon-muted-action" type="button" title="Rename folder" onClick={(event) => { event.stopPropagation(); void renameDocumentItem(node); }}>
                  <Icons.Pencil />
                </button>
                <button className="icon-danger-action" type="button" title="Remove folder" onClick={(event) => { event.stopPropagation(); void removeDocumentItem(node); }}>
                  <Icons.FolderMinus />
                </button>
              </div>
            )}
          </div>
          {isExpanded && (
            <div className="tree-children">
              {children.length > 0
                ? children.map((child) => renderDocumentNode(child, depth + 1))
                : <div className="tree-empty" style={{ "--tree-depth": depth + 1 } as React.CSSProperties}>Empty folder</div>}
            </div>
          )}
        </div>
      );
    }

    const fileIcon = getDocumentFileIcon(node.name, node.mimeType);
    const isActive = source?.kind === "library" && source.path === node.path;
    return (
      <div
        key={node.path}
        className={isActive ? "tree-row file-row active" : "tree-row file-row"}
        style={{ "--tree-depth": depth } as React.CSSProperties}
        title={node.path}
        draggable
        onDragStart={(event) => handleDocumentDragStart(event, node)}
        onDragEnd={handleDocumentDragEnd}
      >
        <button className="tree-file-main" type="button" onClick={() => chooseDocument(node)}>
          <fileIcon.Icon className={fileIcon.className} />
          <span>{node.name}</span>
          <small>{typeof node.size === "number" ? formatBytes(node.size) : "File"}</small>
        </button>
        <div className="tree-actions">
          <button className="icon-muted-action" type="button" title="Rename file" onClick={(event) => { event.stopPropagation(); void renameDocumentItem(node); }}>
            <Icons.Pencil />
          </button>
          <button className="icon-danger-action" type="button" title="Remove file" onClick={(event) => { event.stopPropagation(); void removeDocumentItem(node); }}>
            <Icons.Trash2 />
          </button>
        </div>
      </div>
    );
  }

  function renderDocumentModal() {
    if (!documentModal) return null;

    const isRemove = documentModal.kind === "remove";
    const itemType = isRemove ? documentModal.node.type : documentModal.kind === "rename" ? documentModal.node.type : "folder";
    const title = documentModal.kind === "create-folder"
      ? "New Folder"
      : documentModal.kind === "rename"
        ? `Rename ${itemType === "folder" ? "Folder" : "File"}`
        : `Remove ${itemType === "folder" ? "Folder" : "File"}`;
    const description = documentModal.kind === "create-folder"
      ? `Create a subfolder in ${documentModal.parentName || "Root"}.`
      : documentModal.kind === "rename"
        ? `Update the name for ${documentModal.node.name}.`
        : documentModal.node.type === "folder"
          ? `Remove ${documentModal.node.name} and everything inside it.`
          : `Remove ${documentModal.node.name}.`;
    const inputValue = documentModal.kind === "remove" ? "" : documentModal.value;
    const canSubmit = documentModal.kind === "remove"
      || (inputValue.trim().length > 0 && (documentModal.kind !== "rename" || inputValue.trim() !== documentModal.node.name));

    return (
      <div className="document-modal-layer" role="dialog" aria-modal="true" aria-labelledby="document-modal-title">
        <button className="document-modal-backdrop" type="button" aria-label="Close document action" onClick={closeDocumentModal} />
        <form className="document-modal" onSubmit={submitDocumentModal}>
          <div className={isRemove ? "document-modal-icon danger" : "document-modal-icon"}>
            {documentModal.kind === "create-folder" ? <Icons.FolderPlus className="icon-success" /> : isRemove ? <Icons.Trash2 className="icon-danger" /> : <Icons.Pencil className="icon-domain" />}
          </div>
          <div className="document-modal-copy">
            <h2 id="document-modal-title">{title}</h2>
            <p>{description}</p>
          </div>
          {!isRemove && (
            <label className="document-modal-field">
              Name
              <input
                autoFocus
                value={inputValue}
                onChange={(event) => updateDocumentModalValue(event.target.value)}
                placeholder={documentModal.kind === "create-folder" ? "Folder name" : "New name"}
              />
            </label>
          )}
          {isRemove && (
            <div className="document-modal-warning">
              <strong>This cannot be undone.</strong>
              <span>{documentModal.node.type === "folder" ? "All files and subfolders inside this folder will be deleted." : "The file will be removed from the project data folder."}</span>
            </div>
          )}
          <div className="document-modal-actions">
            <button className="ghost-button" type="button" disabled={isDocumentModalBusy} onClick={closeDocumentModal}>
              Cancel
            </button>
            <button className={isRemove ? "danger-button" : "primary-button"} type="submit" disabled={!canSubmit || isDocumentModalBusy}>
              {isDocumentModalBusy ? "Working..." : isRemove ? "Remove" : documentModal.kind === "create-folder" ? "Create" : "Rename"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  function setZoom(nextScale: PreviewScale) {
    setPreviewScale(nextScale);
  }

  function stepZoom(direction: -1 | 1) {
    const current = previewScale === "fit" ? "100" : previewScale;
    const currentIndex = ZOOM_STEPS.indexOf(current);
    const nextIndex = clampNumber(currentIndex + direction, 0, ZOOM_STEPS.length - 1);
    setZoom(ZOOM_STEPS[nextIndex]);
  }

  function handlePreviewWheel(event: WheelEvent, stage: HTMLDivElement) {
    if (!event.ctrlKey) return;

    event.preventDefault();
    event.stopPropagation();
    if (!rendered || Math.abs(event.deltaY) < 1) return;

    const current = previewScale === "fit" ? "100" : previewScale;
    const currentIndex = ZOOM_STEPS.indexOf(current);
    const direction = event.deltaY > 0 ? -1 : 1;
    const nextIndex = clampNumber(currentIndex + direction, 0, ZOOM_STEPS.length - 1);
    const nextScale = ZOOM_STEPS[nextIndex];
    if (nextScale === previewScale) return;

    const rect = stage.getBoundingClientRect();
    const pointerX = event.clientX - rect.left;
    const pointerY = event.clientY - rect.top;
    const contentX = stage.scrollLeft + pointerX;
    const contentY = stage.scrollTop + pointerY;
    const oldScrollWidth = Math.max(1, stage.scrollWidth);
    const oldScrollHeight = Math.max(1, stage.scrollHeight);

    setPreviewScale(nextScale);

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const scaleX = stage.scrollWidth / oldScrollWidth;
        const scaleY = stage.scrollHeight / oldScrollHeight;
        stage.scrollLeft = Math.max(0, contentX * scaleX - pointerX);
        stage.scrollTop = Math.max(0, contentY * scaleY - pointerY);
      });
    });
  }

  function beginPreviewPan(event: React.PointerEvent<HTMLDivElement>) {
    if (isRegionToolActive) return;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, select, textarea, label, .bbox-marker")) return;

    const stage = event.currentTarget;
    const canPan = stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight;
    if (!canPan) return;

    event.preventDefault();
    panStateRef.current = {
      stage,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    };
    setIsPanning(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const state = panStateRef.current;
      if (!state) return;
      state.stage.scrollLeft = state.scrollLeft - (moveEvent.clientX - state.startX);
      state.stage.scrollTop = state.scrollTop - (moveEvent.clientY - state.startY);
    };

    const handleUp = () => {
      panStateRef.current = null;
      setIsPanning(false);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  }

  function beginRegionSelection(event: React.PointerEvent<HTMLDivElement>, frameRef: React.RefObject<HTMLDivElement | null>) {
    if (event.button !== 0 || !rendered || isExtractionBusy) return;
    const frame = frameRef.current;
    if (!frame) return;

    event.preventDefault();
    event.stopPropagation();

    const startPoint = getFramePoint(event, frame);
    setRegionDraft({ x: startPoint.x, y: startPoint.y, width: 0, height: 0 });

    const handleMove = (moveEvent: PointerEvent) => {
      const nextPoint = getFramePoint(moveEvent, frame);
      setRegionDraft(normalizeRegionBounds(startPoint, nextPoint));
    };

    const handleUp = (upEvent: PointerEvent) => {
      const endPoint = getFramePoint(upEvent, frame);
      const nextRegion = normalizeRegionBounds(startPoint, endPoint);
      const minWidth = Math.max(1.2, (24 / frame.clientWidth) * 100);
      const minHeight = Math.max(1.2, (24 / frame.clientHeight) * 100);
      if (nextRegion.width >= minWidth && nextRegion.height >= minHeight) {
        void addSnapshotRegion(nextRegion);
      }
      setRegionDraft(null);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  }

  async function addSnapshotRegion(bounds: BoundingBox) {
    if (!rendered) return;
    try {
      const dataUrl = await cropRenderedRegion(rendered.dataUrl, bounds);
      const snapshot: SnapshotRegion = {
        id: `snapshot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        label: `Snapshot ${snapshotQueue.length + 1}`,
        pageNumber,
        bounds,
        dataUrl,
        createdAt: Date.now()
      };
      setSnapshotQueue((current) => [...current, snapshot]);
      logQaEvent("snapshot-created", `Reviewer captured ${snapshot.label}.`, {
        snapshotId: snapshot.id,
        label: snapshot.label,
        bounds
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function resetCanvasHeight() {
    setCanvasHeight(360);
  }

  function beginCanvasResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    resizeStateRef.current = { startY: event.clientY, startHeight: canvasHeight };
    const handleMove = (moveEvent: PointerEvent) => {
      const state = resizeStateRef.current;
      if (!state) return;
      const nextHeight = state.startHeight + moveEvent.clientY - state.startY;
      const maxHeight = Math.max(260, window.innerHeight - 430);
      setCanvasHeight(clampNumber(nextHeight, 220, maxHeight));
    };
    const handleUp = () => {
      resizeStateRef.current = null;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  }

  function exportCsv() {
    const csv = [
      EXPORT_COLUMNS.join(","),
      ...exportRows.map((row) => mapExportRow(row).map(csvEscape).join(","))
    ].join("\n");
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "pid-extraction-export.csv");
  }

  function exportXlsx() {
    const workbook = buildMinimalXlsx([[...EXPORT_COLUMNS], ...exportRows.map(mapExportRow)]);
    downloadBlob(
      new Blob([workbook], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      "pid-extraction-export.xlsx"
    );
  }

  return (
    <main className={isCanvasExpanded ? "app-shell canvas-expanded" : "app-shell"}>
      <header className="command-header">
        <div className="brand-block">
          <img className="brand-logo" src="/extractiq-logo-transparent.png" alt="ExtractIQ - Precision extraction for engineering documents" />
          <div className="brand-meta">
            <p>{currentDocumentName}</p>
          </div>
        </div>

        <div className="command-actions">
          <div
            className={`connectivity-chip ${apiReachable === false ? "offline" : connectivityStatus}`}
            title={
              apiReachable === false
                ? `ExtractIQ API unreachable at ${API_BASE} — start the backend with \`npm run dev\``
                : connectivityStatus === "connected"
                  ? "Internet connection detected; API server reachable"
                  : connectivityStatus === "offline"
                    ? "No internet connection detected"
                    : "Checking connection"
            }
            aria-live="polite"
          >
            {apiReachable === false ? (
              <Icons.WifiOff className="icon-danger" />
            ) : connectivityStatus === "connected" ? (
              <Icons.Wifi className="icon-success" />
            ) : (
              <Icons.WifiOff className={connectivityStatus === "offline" ? "icon-danger" : "icon-muted"} />
            )}
            <span>{apiReachable === false ? "API offline" : connectivityStatus === "connected" ? "Connected" : connectivityStatus === "offline" ? "Offline" : "Checking"}</span>
          </div>
          <div className={`mode-chip ${isLiveAiMode ? "live" : "demo"}`} title={isLiveAiMode ? `Selected model: ${selectedModelName}` : model}>
            {isLiveAiMode ? <Icons.HumanVerified className="icon-success" /> : <Icons.ReviewRequired className="icon-warning" />}
            <div>
              <span>{isLiveAiMode ? "Live extraction" : "Demo mode"}</span>
              {isLiveAiMode ? (
                <label className="model-picker">
                  <select
                    value={selectedModelMode}
                    onChange={(event) => {
                      const nextMode = event.target.value as "standard" | "high" | "nvidia";
                      setSelectedModelMode(nextMode);
                      if (nextMode === "high") {
                        setExtractMode("high-precision");
                      }
                    }}
                    title="Extraction model"
                  >
                    <option value="standard">Standard: {model}</option>
                    <option value="high">High precision: {highAccuracyModel}</option>
                    <option value="nvidia">NVIDIA NIM: {nvidiaModel}{nvidiaConfigured ? "" : " (set key)"}</option>
                  </select>
                </label>
              ) : (
                <small>{model}</small>
              )}
            </div>
          </div>
          <button className="ghost-button icon-domain-action" onClick={addBlankRow}>
            <Icons.InstrumentTag />
            Add row
          </button>
          <button className="ghost-button icon-export-action" disabled={exportRows.length === 0} onClick={exportCsv}>
            <Icons.Table />
            CSV
          </button>
          <button className="ghost-button icon-export-action" disabled={exportRows.length === 0} onClick={exportXlsx}>
            <Icons.Sheet />
            XLSX
          </button>
          <button className="primary-button icon-primary-action" disabled={!rendered || isExtractionBusy} onClick={runExtraction}>
            <Icons.AiBoundingBox />
            {isExtracting ? "Extracting..." : "Run extraction"}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner">
          <Icons.CircleX className="icon-danger" />
          {error}
        </div>
      )}

      <section className={`workspace-grid ${isDocumentsCollapsed ? "documents-collapsed" : ""} ${isInspectorCollapsed ? "inspector-collapsed" : ""}`}>
        <aside
          className={`document-rail ${isDraggingDocuments ? "drag-active" : ""} ${isDocumentsCollapsed ? "collapsed" : ""}`}
          onDragOver={handleDocumentDragOver}
          onDragLeave={handleDocumentDragLeave}
          onDrop={handleDocumentDrop}
        >
          <div className="rail-header">
            <div className="rail-title">
              <Icons.FolderKanban className="icon-muted" />
              {!isDocumentsCollapsed && <h2>Documents</h2>}
            </div>
            {!isDocumentsCollapsed && (
              <div className="rail-actions">
                <button className="icon-button icon-success-action" type="button" title="New subfolder" onClick={createFolder}>
                  <Icons.FolderPlus />
                </button>
                <button className="icon-button icon-muted-action" type="button" title="Rename selected folder" disabled={!selectedFolderPath} onClick={() => void renameDocumentItem(getSelectedFolderNode())}>
                  <Icons.Pencil />
                </button>
                <button className="icon-button icon-danger-action" type="button" title="Remove selected folder" disabled={!selectedFolderPath} onClick={() => void removeDocumentItem(getSelectedFolderNode())}>
                  <Icons.FolderMinus />
                </button>
              </div>
            )}
            <button
              className="icon-button collapse-rail-button"
              type="button"
              title={isDocumentsCollapsed ? "Expand documents" : "Collapse documents"}
              onClick={() => setIsDocumentsCollapsed((current) => !current)}
            >
              <Icons.PanelLeft className={isDocumentsCollapsed ? "flipped" : ""} />
            </button>
          </div>
          {isDocumentsCollapsed ? (
            <button className="collapsed-rail-tab" type="button" title="Expand documents" onClick={() => setIsDocumentsCollapsed(false)}>
              <Icons.FolderOpen className="icon-domain" />
              <span>Documents</span>
            </button>
          ) : (
            <>
              <label className="upload-box">
                <Icons.FolderUp className="icon-domain" />
                <span>{isUploadingDocuments ? "Uploading..." : "Upload files"}</span>
                <input type="file" multiple onChange={handleUpload} />
              </label>
              <div className="folder-target">
                <Icons.FolderOpen className="icon-muted" />
                <span>{selectedFolderPath || "Root"}</span>
              </div>
              <div className="document-tree">
                {documentTree ? renderDocumentNode(documentTree, 0) : <EmptyState title="No documents loaded" body="The local document directory is not available yet." compact />}
              </div>
            </>
          )}
        </aside>

        <div className="center-stack" style={{ "--canvas-height": `${canvasHeight}px` } as React.CSSProperties}>
        <section className="document-workspace">
          <div className="section-toolbar">
            <div>
              <h2><Icons.AiBoundingBox className="icon-domain" /> Document Canvas</h2>
              <p>{source ? "Rendered engineering drawing page" : "Select a PDF or image from the document directory."}</p>
            </div>
            {renderCanvasControls()}
          </div>
          {renderPreviewStage(previewStageRef, pageFrameRef)}
        </section>

        <div
          className="canvas-resizer"
          role="separator"
          aria-label="Resize document canvas and extraction register"
          title="Drag to resize the PDF canvas and extraction register"
          tabIndex={0}
          onPointerDown={beginCanvasResize}
          onDoubleClick={resetCanvasHeight}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") setCanvasHeight((height) => clampNumber(height - 28, 220, Math.max(260, window.innerHeight - 430)));
            if (event.key === "ArrowDown") setCanvasHeight((height) => clampNumber(height + 28, 220, Math.max(260, window.innerHeight - 430)));
          }}
        >
          <span />
        </div>

        <section className="register-workbench">
          <div className="section-toolbar compact">
            <div>
              <h2><Icons.ExtractionComplete className="icon-domain" /> Extraction Register</h2>
              <p>{rows.length > 0 ? "Review, correct, approve, then export template-ready rows." : "Render a page, then run extraction."}</p>
            </div>
            <div className="toolbar-controls">
              <button className="ghost-button icon-domain-action" onClick={addBlankRow}>
                <Icons.InstrumentTag />
                Add row
              </button>
              <button className="ghost-button icon-export-action" disabled={exportRows.length === 0} onClick={exportCsv}>
                <Icons.FileSpreadsheet />
                CSV
              </button>
              <button className="ghost-button icon-export-action" disabled={exportRows.length === 0} onClick={exportXlsx}>
                <Icons.Sheet />
                XLSX
              </button>
            </div>
          </div>
          {result && (
            <div className="summary-strip">
              <Metric label="Rows" value={rows.length} Icon={Icons.ListOrdered} />
              <Metric label="Approved" value={approvedRows.length} tone="good" Icon={Icons.HumanVerified} />
              <Metric label="Low confidence" value={lowConfidenceRows.length} tone={lowConfidenceRows.length ? "warn" : "neutral"} Icon={Icons.TriangleAlert} />
              <Metric label="Methane relevant" value={methaneRows.length} tone="info" Icon={Icons.MethaneSource} />
              <span className="summary-note">{result.documentSummary.documentTitle || source?.name}</span>
            </div>
          )}
          {/* Sits ABOVE the table on purpose: the document-level instability warning has to be
              read before the per-row badges, or the badges will be read as trust. */}
          {reviewSummary ? <ReviewBanner review={reviewSummary} /> : null}
          <div className="register-table-wrap">
            <table className="register-table">
              <colgroup>
                <col className="col-status" />
                <col className="col-tag" />
                <col className="col-type" />
                <col className="col-confidence" />
                {hasAgreement ? <col className="col-agreement" /> : null}
                <col className="col-dn" />
                <col className="col-subtype" />
                <col className="col-stream" />
                <col className="col-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th><span className="table-heading tone-muted"><Icons.CircleDot /> Status</span></th>
                  <th><span className="table-heading tone-domain"><Icons.InstrumentTag /> Tag</span></th>
                  <th><span className="table-heading tone-domain"><Icons.Valve /> Category</span></th>
                  <th><span className="table-heading tone-warning"><Icons.Gauge /> Confidence</span></th>
                  {/* The agreement column exists only when a review sweep actually ran. An
                      always-present column would have to render *something* for ordinary
                      single-run rows, and any placeholder there reads as a measurement. */}
                  {hasAgreement ? <th><span className="table-heading tone-warning"><Icons.CircleDot /> Agreement</span></th> : null}
                  <th><span className="table-heading tone-domain"><Icons.FileText /> Page</span></th>
                  <th><span className="table-heading tone-muted"><Icons.EvidenceLink /> Evidence</span></th>
                  <th><span className="table-heading tone-warning"><Icons.TriangleAlert /> Rejected reason</span></th>
                  <th><span className="table-heading tone-muted"><Icons.MoreHorizontal /> Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className={selectedRow?.id === row.id ? "selected" : ""} onClick={() => selectRow(row)}>
                    <td>
                      <StatusBadge status={row.validationStatus} />
                    </td>
                    <EditableCell value={row.tag} onChange={(value) => updateRow(row.id, { tag: value })} />
                    <EditableCell value={row.category || row.sourceSubtype || row.sourceType} onChange={(value) => updateRow(row.id, { category: value, sourceSubtype: value })} />
                    <td><ConfidenceChip row={row} /></td>
                    {hasAgreement ? <td><AgreementChip row={row} /></td> : null}
                    <td>{row.sourcePage}</td>
                    <td title={row.evidenceText}>{truncateText(row.evidenceText, 88)}</td>
                    <td title={row.rejectedReason || row.uncertaintyReason}>{truncateText(row.rejectedReason || "", 72)}</td>
                    <td>
                      <div className="row-actions">
                        <button title="Approve row" onClick={(event) => { event.stopPropagation(); updateRow(row.id, { validationStatus: "approved" }); }}>
                          <Icons.Check />
                        </button>
                        <button title="Reject row" onClick={(event) => { event.stopPropagation(); updateRow(row.id, { validationStatus: "rejected" }); }}>
                          <Icons.X />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <EmptyState title="No extraction rows yet" body="Run extraction to populate the register, or add a row manually." compact />}
          </div>
        </section>
        </div>

        <aside className={`review-inspector ${isInspectorCollapsed ? "collapsed" : ""}`}>
          <div className="inspector-header">
            <Icons.ReviewRequired className="icon-warning" />
            {!isInspectorCollapsed && (
              <div>
                <h2>Review Inspector</h2>
                <p>{selectedRow ? selectedRow.tag || selectedRow.sourceSubtype || "Selected row" : "No row selected"}</p>
              </div>
            )}
            <button
              className="icon-button collapse-rail-button"
              type="button"
              title={isInspectorCollapsed ? "Expand review inspector" : "Collapse review inspector"}
              onClick={() => setIsInspectorCollapsed((current) => !current)}
            >
              <Icons.PanelLeft className={isInspectorCollapsed ? "" : "flipped"} />
            </button>
          </div>
          {isInspectorCollapsed ? (
            <button className="collapsed-rail-tab" type="button" title="Expand review inspector" onClick={() => setIsInspectorCollapsed(false)}>
              <Icons.ReviewRequired className="icon-warning" />
              <span>Review</span>
            </button>
          ) : selectedRow ? (
            <EvidencePanel row={selectedRow} updateRow={(patch) => updateRow(selectedRow.id, patch)} onLocate={() => selectRow(selectedRow)} onMergeDuplicates={mergeSelectedDuplicates} />
          ) : (
            <EmptyState title="Select a row" body="Select a row to inspect evidence, methane assessment, export fields, and notes." compact />
          )}
        </aside>
      </section>

      {isCanvasExpanded && (
        <div className="canvas-expand-layer" role="dialog" aria-modal="true" aria-label="Expanded document canvas">
          <button className="canvas-backdrop" type="button" aria-label="Close expanded document canvas" onClick={() => setIsCanvasExpanded(false)} />
          <section className="expanded-document-workspace">
            <div className="section-toolbar expanded-toolbar">
              <div>
                <h2><Icons.Expand className="icon-domain" /> Document Canvas</h2>
                <p>{currentDocumentName}</p>
              </div>
              {renderCanvasControls(true)}
            </div>
            {renderPreviewStage(expandedPreviewStageRef, expandedPageFrameRef, true)}
          </section>
        </div>
      )}
      {renderDocumentModal()}
      {pendingCandidates.length > 0 && (
        <CandidateReviewModal
          candidates={pendingCandidates}
          onAccept={(candidate) => acceptCandidates([candidate])}
          onReject={rejectCandidate}
          onAcceptAll={() => acceptCandidates(pendingCandidates)}
          onClose={() => setPendingCandidates([])}
        />
      )}
    </main>
  );
}

function EditableCell({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <td>
      <input value={value || ""} onChange={(event) => onChange(event.target.value)} onClick={(event) => event.stopPropagation()} />
    </td>
  );
}

function BoundingBoxMarker({
  row,
  selected,
  pulsing,
  showLabel,
  onLocate
}: {
  row: ExtractionRow;
  selected: boolean;
  pulsing: boolean;
  showLabel: boolean;
  onLocate: () => void;
}) {
  const box = getBoundingBox(row);
  if (!box) return null;
  const band = row.confidenceBand.toLowerCase();
  const source = row.boundingBoxSource || "model";
  return (
    <button
      type="button"
      className={`bbox-marker ${band} ${source} ${selected ? "selected" : ""} ${pulsing ? "pulse" : ""} ${showLabel ? "show-label" : ""}`}
      style={{
        left: `${box.x}%`,
        top: `${box.y}%`,
        width: `${box.width}%`,
        height: `${box.height}%`
      }}
      title={row.tag || row.sourceSubtype || row.sourceType || "Extraction evidence"}
      onClick={(event) => {
        event.stopPropagation();
        onLocate();
      }}
    >
      <span>{row.tag || row.sourceSubtype || row.sourceType || "item"}</span>
    </button>
  );
}

function DebugOverlayLayer({
  overlays,
  toggles,
  rendered
}: {
  overlays: PageOverlayPayload | null;
  toggles: DebugOverlays;
  rendered: RenderedImage;
}) {
  if (!overlays) {
    return toggles.coordinateGrid ? <div className="debug-overlay coordinate-grid" /> : null;
  }
  const page = overlays.page || { imageWidth: rendered.width, imageHeight: rendered.height, pageNumber: 1 };
  const rejected = overlays.validated.filter((item) => item.rejectedReason || item.reviewStatus === "needs_attention" || item.reviewStatus === "rejected");
  const validated = overlays.validated.filter((item) => !item.rejectedReason && item.reviewStatus !== "needs_attention" && item.reviewStatus !== "rejected");
  return (
    <div className="debug-overlay" aria-hidden="true">
      {toggles.coordinateGrid && <div className="coordinate-grid" />}
      {toggles.tileBoundaries && overlays.tiles.map((tile) => (
        <div
          className="debug-box tile"
          key={tile.id}
          style={pixelBoxStyle({ x: tile.tileX, y: tile.tileY, width: tile.tileWidth, height: tile.tileHeight }, page)}
        >
          <span>{tile.id.split("-").slice(-2).join("-")}</span>
        </div>
      ))}
      {toggles.ocrBoxes && overlays.ocr.map((item) => (
        <DebugBox key={item.id} item={item} page={page} className="ocr" label="" showConfidence={false} />
      ))}
      {toggles.symbolBoxes && overlays.symbols.map((item) => (
        <DebugBox key={item.id} item={item} page={page} className="symbol" label={item.symbolType || item.symbolGroup || "symbol"} showConfidence={toggles.confidenceLabels} />
      ))}
      {toggles.rawAiBoxes && overlays.rawAi.map((item) => (
        <DebugBox key={item.id} item={item} page={page} className="raw-ai" label={item.tag || item.category || "AI"} showConfidence={toggles.confidenceLabels} />
      ))}
      {toggles.validatedBoxes && validated.map((item) => (
        <DebugBox key={item.id} item={item} page={page} className="validated" label={item.tag || item.category || "Validated"} showConfidence={toggles.confidenceLabels} />
      ))}
      {toggles.rejectedBoxes && rejected.map((item) => (
        <DebugBox
          key={`rejected-${item.id}`}
          item={item}
          page={page}
          className="rejected"
          label={toggles.rejectionLabels ? item.rejectedReason || "Needs attention" : item.tag || item.category || "Rejected"}
          showConfidence={toggles.confidenceLabels}
        />
      ))}
    </div>
  );
}

function buildDebugLayerItems({
  toggles,
  overlays,
  rows,
  setDebugOverlays
}: {
  toggles: DebugOverlays;
  overlays: PageOverlayPayload | null;
  rows: ExtractionRow[];
  setDebugOverlays: React.Dispatch<React.SetStateAction<DebugOverlays>>;
}) {
  const rejectedCount = overlays?.validated.filter((item) => item.rejectedReason || item.reviewStatus === "needs_attention" || item.reviewStatus === "rejected").length || 0;
  const validatedCount = overlays?.validated.filter((item) => !item.rejectedReason && item.reviewStatus !== "needs_attention" && item.reviewStatus !== "rejected").length || rows.length;
  const items: Array<{
    key: keyof DebugOverlays;
    label: string;
    tone: string;
    count?: number;
  }> = [
    { key: "symbolBoxes", label: "Symbols (YOLO)", tone: "symbol", count: overlays?.symbols.length || 0 },
    { key: "rawAiBoxes", label: "AI Detections", tone: "ai", count: overlays?.rawAi.length || 0 },
    { key: "ocrBoxes", label: "OCR Text", tone: "ocr", count: overlays?.ocr.length || 0 },
    { key: "validatedBoxes", label: "Validated", tone: "validated", count: validatedCount },
    { key: "rejectedBoxes", label: "Rejected", tone: "rejected", count: rejectedCount },
    { key: "tileBoundaries", label: "Tile Boundaries", tone: "tiles", count: overlays?.tiles.length || 0 },
    { key: "coordinateGrid", label: "Grid", tone: "grid" },
    { key: "confidenceLabels", label: "Confidence Labels", tone: "confidence" },
    { key: "rejectionLabels", label: "Reason Labels", tone: "reasons" }
  ];

  return items.map((item) => ({
    ...item,
    enabled: toggles[item.key],
    setEnabled: (enabled: boolean) => setDebugOverlays((current) => ({ ...current, [item.key]: enabled }))
  }));
}

function DebugBox({
  item,
  page,
  className,
  label,
  showConfidence
}: {
  item: OverlayItem;
  page: { imageWidth: number; imageHeight: number };
  className: string;
  label: string;
  showConfidence: boolean;
}) {
  const confidence = typeof item.confidence === "number" ? normalizeConfidenceValue(item.confidence) : null;
  const labelText = `${showConfidence && confidence !== null ? `${Math.round(confidence)}% ` : ""}${truncateText(label, 42)}`.trim();
  return (
    <div className={`debug-box ${className}`} style={pixelBoxStyle(item.bbox, page)}>
      {labelText && <span>{labelText}</span>}
    </div>
  );
}

function CandidateReviewModal({
  candidates,
  onAccept,
  onReject,
  onAcceptAll,
  onClose
}: {
  candidates: PendingCandidate[];
  onAccept: (candidate: PendingCandidate) => void;
  onReject: (candidate: PendingCandidate) => void;
  onAcceptAll: () => void;
  onClose: () => void;
}) {
  const groupedCandidates = groupCandidatesBySnapshot(candidates);
  return (
    <div className="candidate-modal-layer" role="dialog" aria-modal="true" aria-label="Review snapshot candidates">
      <button className="candidate-modal-backdrop" type="button" aria-label="Close snapshot candidate review" onClick={onClose} />
      <section className="candidate-modal">
        <header className="candidate-modal-header">
          <div>
            <span className="candidate-kicker"><Icons.ScanSearch className="icon-evidence" /> Snapshot QA Review</span>
            <h2>Review returned fields</h2>
            <p>{candidates.length} candidate row{candidates.length === 1 ? "" : "s"} found. Accept only the rows supported by visible evidence.</p>
          </div>
          <div className="candidate-modal-actions">
            <button className="ghost-button icon-success-action" type="button" onClick={onAcceptAll}>
              <Icons.Check />
              Accept all
            </button>
            <button className="icon-button" type="button" title="Close" onClick={onClose}>
              <Icons.X className="icon-muted" />
            </button>
          </div>
        </header>
        <div className="candidate-groups">
          {groupedCandidates.map(({ label, items }) => (
            <section className="candidate-group" key={label}>
              <div className="candidate-group-title">
                <Icons.AiBoundingBox className="icon-domain" />
                {label}
              </div>
              {items.map((candidate) => (
                <article className="candidate-card" key={candidate.candidateId}>
                  <div className="candidate-card-top">
                    <div>
                      <strong>{candidate.tag || candidate.sourceSubtype || candidate.sourceType || "Untitled candidate"}</strong>
                      <span>{candidate.sourceType || "Unknown type"} {candidate.sourceSubtype ? `/ ${candidate.sourceSubtype}` : ""}</span>
                    </div>
                    <div className="candidate-badges">
                      <ConfidenceChip row={candidate} />
                      <MethaneBadge value={candidate.methaneRelevance} />
                    </div>
                  </div>
                  <div className="candidate-field-grid">
                    <FieldPill label="DN" value={candidate.dnMm} />
                    <FieldPill label="Stream" value={candidate.streamCode} />
                    <FieldPill label="Equipment" value={candidate.referenceEquipment} />
                    <FieldPill label="Page" value={String(candidate.sourcePage || "")} />
                  </div>
                  <div className="candidate-evidence">
                    <p>{candidate.evidenceText || "No evidence text returned."}</p>
                    <small>{candidate.uncertaintyReason || "No uncertainty noted."}</small>
                  </div>
                  <div className="candidate-row-actions">
                    <button className="approve" type="button" onClick={() => onAccept(candidate)}>
                      <Icons.Check />
                      Accept
                    </button>
                    <button className="reject" type="button" onClick={() => onReject(candidate)}>
                      <Icons.X />
                      Reject
                    </button>
                  </div>
                </article>
              ))}
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}

function FieldPill({ label, value }: { label: string; value: string }) {
  return (
    <span className="candidate-field-pill">
      <small>{label}</small>
      <strong>{value || "-"}</strong>
    </span>
  );
}

type ExtractionLoadingPhase = {
  label: string;
  title: string;
  detail: string;
  Icon: React.ElementType;
};

function buildExtractionLoadingPhases({
  mode,
  imageCount,
  snapshotCount,
  highPrecision,
  hasQaLearning
}: {
  mode: "full" | "region";
  imageCount: number;
  snapshotCount: number;
  highPrecision: boolean;
  hasQaLearning: boolean;
}): ExtractionLoadingPhase[] {
  if (mode === "region") {
    return [
      {
        label: "Snapshots",
        title: `Packaging ${snapshotCount || 1} reviewer snapshot${snapshotCount === 1 ? "" : "s"}`,
        detail: "Cropping selected regions and keeping full-page coordinates attached.",
        Icon: Icons.Crosshair
      },
      {
        label: "Context",
        title: "Attaching P&ID reference context",
        detail: "Sending the Kimray guide plus project extraction rules with the drawing evidence.",
        Icon: Icons.FileText
      },
      {
        label: "Vision",
        title: "OpenAI reading the focused evidence",
        detail: "Checking symbols, tags, line labels, valves, instruments, and visible boundaries.",
        Icon: Icons.Brain
      },
      {
        label: "Audit",
        title: "Running second-pass miss check",
        detail: "Comparing the first JSON result against the same snapshots for missed or corrected rows.",
        Icon: Icons.SearchCheck
      },
      {
        label: "Review",
        title: "Preparing candidate rows",
        detail: "Normalizing returned fields for the review popup without auto-adding them.",
        Icon: Icons.ClipboardList
      }
    ];
  }

  return [
    {
      label: "Evidence",
      title: highPrecision ? `Preparing full page plus ${Math.max(0, imageCount - 1)} precision tiles` : "Preparing full-page drawing evidence",
      detail: highPrecision ? "High-precision mode is sending tiled crops so dense clusters stay readable." : "Full-page mode is sending the rendered drawing with page bounds.",
      Icon: Icons.AiBoundingBox
    },
    {
      label: "Context",
      title: "Loading the P&ID reference pack",
      detail: "Using the Kimray guide as the reading reference and project DOCX files for extraction rules.",
      Icon: Icons.FileText
    },
    {
      label: "Vision",
      title: "OpenAI interpreting symbols and tags",
      detail: "Looking for instruments, valves, streams, line numbers, service labels, and QA evidence.",
      Icon: Icons.Brain
    },
    {
      label: "Audit",
      title: "Checking the first pass for misses",
      detail: "A second pass reviews the first JSON result for omissions, broad boxes, and bad classifications.",
      Icon: Icons.SearchCheck
    },
    {
      label: "Register",
      title: "Building the extraction register",
      detail: "Deduplicating obvious repeats and preparing review-ready rows for the table.",
      Icon: Icons.Table
    }
  ].concat(hasQaLearning ? [{
    label: "QA Trail",
    title: "Applying reviewer learning",
    detail: "Recent accepts, rejects, edits, and snapshot feedback are included as compact guidance.",
    Icon: Icons.History
  }] : []);
}

function ExtractionLoadingOverlay({
  mode,
  imageCount,
  snapshotCount,
  highPrecision,
  hasQaLearning
}: {
  mode: "full" | "region";
  imageCount: number;
  snapshotCount: number;
  highPrecision: boolean;
  hasQaLearning: boolean;
}) {
  const isRegion = mode === "region";
  const phases = React.useMemo(
    () => buildExtractionLoadingPhases({ mode, imageCount, snapshotCount, highPrecision, hasQaLearning }),
    [mode, imageCount, snapshotCount, highPrecision, hasQaLearning]
  );
  const [phaseIndex, setPhaseIndex] = React.useState(0);
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);

  React.useEffect(() => {
    setPhaseIndex(0);
    setElapsedSeconds(0);
  }, [mode, imageCount, snapshotCount, highPrecision, hasQaLearning]);

  React.useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setElapsedSeconds(elapsed);
      setPhaseIndex(Math.min(phases.length - 1, Math.floor(elapsed / 4)));
    }, 600);
    return () => window.clearInterval(timer);
  }, [phases.length]);

  const activePhase = phases[phaseIndex] || phases[0];
  const ActiveIcon = activePhase.Icon;
  const progress = Math.round(((phaseIndex + 1) / phases.length) * 100);

  return (
    <div className="extraction-loading-overlay" role="status" aria-live="polite">
      <div className="extraction-loader-panel">
        <div className="extraction-loader-visual">
          <div className="extraction-loader-frame">
            <span className="loader-corner top-left" />
            <span className="loader-corner top-right" />
            <span className="loader-corner bottom-left" />
            <span className="loader-corner bottom-right" />
            <span className="loader-scan-line" />
            <span className="loader-grid-pulse" />
            <ActiveIcon className={isRegion ? "icon-warning" : "icon-domain"} />
          </div>
          <span className="extraction-loader-timer">{elapsedSeconds}s</span>
        </div>
        <div className="extraction-loader-copy">
          <div className="extraction-loader-kicker">
            <span>{isRegion ? "Snapshot rescan" : "Live extraction"}</span>
            <span>{imageCount} image{imageCount === 1 ? "" : "s"}</span>
          </div>
          <strong>{activePhase.title}</strong>
          <span>{activePhase.detail}</span>
          <div className="extraction-loader-meter" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
          <div className="extraction-loader-facts" aria-hidden="true">
            <span>{isRegion ? `${snapshotCount || 1} snapshot${snapshotCount === 1 ? "" : "s"}` : highPrecision ? "High precision" : "Full page"}</span>
            <span>Context pack</span>
            <span>Audit pass</span>
            {hasQaLearning && <span>QA learning</span>}
          </div>
        </div>
        <div className="extraction-loader-steps" aria-hidden="true">
          {phases.map((phase, index) => (
            <span className={index < phaseIndex ? "complete" : index === phaseIndex ? "active" : ""} key={phase.label}>
              {phase.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value, tone = "neutral", Icon }: { label: string; value: number; tone?: "neutral" | "good" | "warn" | "info"; Icon?: React.ElementType }) {
  return (
    <div className={`metric ${tone}`}>
      <strong>{Icon && <Icon />}{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function StatusBadge({ status }: { status: ExtractionRow["validationStatus"] }) {
  const label = status === "approved"
    ? "Approved"
    : status === "rejected"
      ? "Rejected"
      : status === "corrected"
        ? "Corrected"
        : status === "needs_attention"
          ? "Needs attention"
          : "Pending review";
  const StatusIcon = status === "approved" || status === "corrected"
    ? Icons.HumanVerified
    : status === "rejected"
      ? Icons.XCircle
      : Icons.ReviewRequired;
  const iconClass = status === "approved" || status === "corrected"
    ? "icon-success"
    : status === "rejected"
      ? "icon-danger"
      : "icon-warning";
  return (
    <span className={`status-badge ${status}`}>
      <StatusIcon className={iconClass} />
      {label}
    </span>
  );
}

function ConfidenceChip({ row }: { row: ExtractionRow }) {
  const band = row.confidenceBand.toLowerCase();
  const score = Math.round(normalizeConfidenceValue(row.confidenceScore));
  return (
    <span className={`confidence-chip ${band}`}>
      <Icons.Gauge className={band === "high" ? "icon-success" : band === "medium" ? "icon-warning" : "icon-danger"} />
      <span>{row.confidenceBand}</span>
      <i style={{ width: `${score}%` }} />
    </span>
  );
}

// Per-ROW agreement: how many independent validation runs kept this candidate.
//
// Deliberately reads "2/3 runs", not a percentage or a grade. A percentage invites the row
// to be read as a probability of correctness, which it is not: agreement measures how
// REPEATABLE the model's decision was, not whether it was RIGHT. A candidate the model is
// consistently wrong about scores 3/3.
function AgreementChip({ row }: { row: ExtractionRow }) {
  const { runsValidated, runsTotal, agreementLevel } = row;
  // An unjoinable row: the model echoed a candidate id that does not exist, so there is no
  // key to compile it across runs. It is neither trusted nor discarded — it is shown as
  // unknown, because pretending to have measured it would be worse than admitting we didn't.
  if (agreementLevel === "unknown") {
    return (
      <span className="agreement-chip unknown" title="This row could not be traced back to a real candidate, so its agreement across runs could not be measured. It has been flagged for attention rather than trusted or dropped.">
        <Icons.TriangleAlert className="icon-warning" />
        <span>untraceable</span>
      </span>
    );
  }
  if (typeof runsValidated !== "number" || typeof runsTotal !== "number") return null;

  const level = agreementLevel || "low";
  const title = level === "high"
    ? `Every one of the ${runsTotal} independent validation runs kept this row. Note: this measures how REPEATABLE the model's decision was, not whether it is correct — a consistently wrong answer also scores ${runsTotal}/${runsTotal}.`
    : level === "medium"
      ? `A majority (${runsValidated} of ${runsTotal}) of independent validation runs kept this row; the rest dropped it.`
      : `Only ${runsValidated} of ${runsTotal} independent validation runs kept this row — the model disagreed with itself on identical input. Flagged for a human.`;

  return (
    <span className={`agreement-chip ${level}`} title={title}>
      <Icons.CircleDot className={level === "high" ? "icon-success" : level === "medium" ? "icon-warning" : "icon-danger"} />
      <span>{runsValidated}/{runsTotal} runs</span>
    </span>
  );
}

// DOCUMENT-level instability. This is the point the register table cannot make on its own.
//
// A 3/3 badge says "the model was self-consistent about THIS ROW". It says nothing about the
// document. On 01066 the register has swung 30 -> 209 rows across runs of byte-identical
// input while individual rows still scored 3/3 — so a table full of green badges can sit
// inside a document whose contents are barely reproducible at all. Multi-run review makes
// that instability VISIBLE; it does not fix it. If we let the badges speak alone, we would
// be laundering nondeterminism into false confidence, which is worse than not measuring.
//
// The swing is computed from THIS sweep's own runs — not a hardcoded list of known-bad
// documents — so it stays true for documents nobody has characterised yet.
const UNSTABLE_ROW_COUNT_SWING = 1.5; // >1.5x row-count spread across identical runs

function ReviewBanner({ review }: { review: ReviewSummary }) {
  const { runsCompleted, runsRequested, rowCountSwing, high, medium, low, unknown } = review;
  const worstRun = review.pages.reduce<number[]>((worst, page) => {
    const rows = page.rowsPerRun || [];
    return rows.length && (!worst.length || Math.max(...rows) - Math.min(...rows) > Math.max(...worst) - Math.min(...worst))
      ? rows
      : worst;
  }, []);
  const unstable = rowCountSwing >= UNSTABLE_ROW_COUNT_SWING;

  return (
    <div className={`review-banner ${unstable ? "unstable" : "stable"}`}>
      <div className="review-banner-head">
        <Icons.CircleDot className={unstable ? "icon-danger" : "icon-success"} />
        <strong>
          Multi-run review — {runsCompleted} of {runsRequested} validation runs compiled
        </strong>
      </div>
      <p className="review-banner-bands">
        <span className="agreement-chip high">{high} unanimous</span>
        <span className="agreement-chip medium">{medium} majority</span>
        <span className="agreement-chip low">{low} minority</span>
        {unknown > 0 ? <span className="agreement-chip unknown">{unknown} untraceable</span> : null}
      </p>
      {unstable ? (
        <p className="review-banner-warning">
          <Icons.TriangleAlert className="icon-danger" />
          <span>
            <strong>This document is unstable, and multi-run review does not fix that.</strong>{" "}
            On identical input the register came back with{" "}
            {worstRun.length ? worstRun.join(", ") : "differing numbers of"} rows across runs
            {rowCountSwing ? ` — a ${rowCountSwing}x swing` : ""}. Agreement below is measured{" "}
            <em>per row</em>: a row marked {runsCompleted}/{runsCompleted} means the model was
            self-consistent about that row, <strong>not</strong> that this document's extraction
            is trustworthy. Treat the register as incomplete and rely on the page image.
          </span>
        </p>
      ) : (
        <p className="review-banner-note">
          Row counts held steady across runs on identical input. Agreement is still a measure of the
          model's <em>self-consistency</em>, not of correctness — a consistently wrong row also scores
          {" "}{runsCompleted}/{runsCompleted}.
        </p>
      )}
    </div>
  );
}

function MethaneBadge({ value }: { value: ExtractionRow["methaneRelevance"] }) {
  const className = value === "Likely methane"
    ? "likely"
    : value === "Possible methane"
      ? "possible"
      : value === "Unclear"
        ? "unclear"
        : "not-indicated";
  return (
    <span className={`methane-badge ${className}`}>
      <Icons.MethaneSource className={className === "not-indicated" ? "icon-muted" : "icon-methane"} />
      {value}
    </span>
  );
}

function EmptyState({
  title,
  body,
  compact = false,
  Icon = Icons.ExtractiqAppIcon,
  iconClassName = "icon-domain"
}: {
  title: string;
  body: string;
  compact?: boolean;
  Icon?: React.ElementType;
  iconClassName?: string;
}) {
  return (
    <div className={compact ? "empty-state compact" : "empty-state"}>
      <Icon className={iconClassName} />
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
}

function SkeletonState({ label }: { label: string }) {
  return (
    <div className="skeleton-state">
      <Icons.LoaderCircle className="icon-domain" />
      <div className="skeleton-line wide" />
      <div className="skeleton-grid">
        <span />
        <span />
        <span />
        <span />
      </div>
      <p>{label}</p>
    </div>
  );
}

function EvidencePanel({
  row,
  updateRow,
  onLocate,
  onMergeDuplicates
}: {
  row: ExtractionRow;
  updateRow: (patch: Partial<ExtractionRow>) => void;
  onLocate: () => void;
  onMergeDuplicates: () => void;
}) {
  const boxStatus = getBoxStatus(row);
  const statusClass = getLocationStatusClass(boxStatus);
  const editableBox = getBoundingBox(row);
  return (
    <div className="evidence-content">
      <div className="inspector-actions">
        <StatusBadge status={row.validationStatus} />
        <button className="locate" title="Locate on drawing" disabled={!getBoundingBox(row)} onClick={onLocate}>
          <Icons.EvidenceLink className="icon-evidence" />
          Locate
        </button>
        <button className="approve" title="Approve row" onClick={() => updateRow({ validationStatus: "approved" })}>
          <Icons.HumanVerified />
          Approve
        </button>
        <button className="reject" title="Reject row" onClick={() => updateRow({ validationStatus: "rejected" })}>
          <Icons.XCircle />
          Reject
        </button>
        <button className="locate" title="Merge overlapping duplicate rows" onClick={onMergeDuplicates}>
          <Icons.Layers />
          Merge
        </button>
      </div>

      <section className="inspector-section">
        <div className="section-label tone-domain"><Icons.ScanSearch /> Why this row was extracted</div>
        <div className="evidence-card">
          <p>{buildExtractionReason(row)}</p>
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-label tone-evidence"><Icons.EvidenceLink /> Visible evidence</div>
        <div className={`box-status ${statusClass}`}>
          {statusClass === "located" ? <Icons.Target className="icon-success" /> : statusClass === "approximate" ? <Icons.TriangleAlert className="icon-warning" /> : <Icons.CircleDot className="icon-muted" />}
          {boxStatus}
        </div>
        <div className="evidence-card">
          <p>{row.evidenceText || "No evidence text returned."}</p>
          <small>Drawing region: {row.drawingRegion || "Unspecified"}</small>
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-label tone-warning"><Icons.ReviewRequired /> Reviewer check</div>
        <div className={row.boundingBoxSource === "region" ? "evidence-card reviewer-card approximate-note" : "evidence-card reviewer-card"}>
          <p>{buildReviewerCheck(row)}</p>
        </div>
        {editableBox && (
          <div className="bbox-edit-grid">
            {(["x", "y", "width", "height"] as const).map((key) => (
              <label key={key}>
                {key}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={Number(editableBox[key]).toFixed(1)}
                  onChange={(event) => {
                    const nextBox = {
                      ...editableBox,
                      [key]: clampNumber(Number(event.target.value), 0, 100)
                    };
                    updateRow({ boundingBox: nextBox, validationStatus: "corrected" });
                  }}
                />
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="inspector-section">
        <div className="section-label tone-methane"><Icons.MethaneSource /> Methane Assessment</div>
        <div className="assessment-row">
          <MethaneBadge value={row.methaneRelevance} />
          <ConfidenceChip row={row} />
        </div>
        <div className="evidence-card muted-block">
          <p>{row.methaneReasoning || "No methane reasoning returned."}</p>
          <small>Uncertainty: {row.uncertaintyReason || "No uncertainty noted."}</small>
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-label tone-domain"><Icons.FileSpreadsheet /> Export Fields</div>
        <div className="field-grid">
          {(Object.keys(fieldLabels) as Array<keyof typeof fieldLabels>).map((key) => (
            <label key={key}>
              {fieldLabels[key]}
              <input value={String(row[key] || "")} onChange={(event) => updateRow({ [key]: event.target.value } as Partial<ExtractionRow>)} />
            </label>
          ))}
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-label tone-muted"><Icons.StickyNote /> Reviewer Notes</div>
        <label className="notes-field">
          <textarea
            placeholder="Add validation notes, corrections, or reasons for rejection."
            value={row.reviewerNotes || ""}
            onChange={(event) => updateRow({ reviewerNotes: event.target.value })}
          />
        </label>
      </section>
    </div>
  );
}

function createTiles(canvas: HTMLCanvasElement): ExtractionImage[] {
  const gridSize = 3;
  const tileWidth = Math.floor(canvas.width / gridSize);
  const tileHeight = Math.floor(canvas.height / gridSize);
  const labels = ["top-left", "top-center", "top-right", "middle-left", "middle-center", "middle-right", "bottom-left", "bottom-center", "bottom-right"];
  return labels.map((label, index) => {
    const tile = document.createElement("canvas");
    const column = index % gridSize;
    const row = Math.floor(index / gridSize);
    const sx = column * tileWidth;
    const sy = row * tileHeight;
    const sourceWidth = column === gridSize - 1 ? canvas.width - sx : tileWidth;
    const sourceHeight = row === gridSize - 1 ? canvas.height - sy : tileHeight;
    tile.width = sourceWidth;
    tile.height = sourceHeight;
    const context = tile.getContext("2d");
    if (!context) {
      return {
        label,
        dataUrl: canvas.toDataURL("image/png"),
        kind: "tile",
        bounds: { x: 0, y: 0, width: 100, height: 100 }
      };
    }
    context.drawImage(canvas, sx, sy, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
    return {
      label,
      dataUrl: tile.toDataURL("image/png"),
      kind: "tile",
      bounds: {
        x: (sx / canvas.width) * 100,
        y: (sy / canvas.height) * 100,
        width: (sourceWidth / canvas.width) * 100,
        height: (sourceHeight / canvas.height) * 100
      }
    };
  });
}

function groupCandidatesBySnapshot(candidates: PendingCandidate[]) {
  const groups = new Map<string, PendingCandidate[]>();
  candidates.forEach((candidate) => {
    const label = candidate.snapshotLabel || "Unmatched snapshot evidence";
    groups.set(label, [...(groups.get(label) || []), candidate]);
  });
  return Array.from(groups.entries()).map(([label, items]) => ({ label, items }));
}

function findSnapshotLabelForRow(row: ExtractionRow, snapshots: SnapshotRegion[]) {
  const box = getBoundingBox(row);
  if (!box) return "Snapshot evidence";
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const match = snapshots.find((snapshot) => (
    centerX >= snapshot.bounds.x &&
    centerX <= snapshot.bounds.x + snapshot.bounds.width &&
    centerY >= snapshot.bounds.y &&
    centerY <= snapshot.bounds.y + snapshot.bounds.height
  ));
  return match?.label || "Snapshot evidence";
}

function buildQaTrailKey(source: SourceDocument | null, pageNumber: number) {
  const documentKey = source?.path || source?.name || "no-document";
  return `extractiq:qa-learning:${documentKey}:page-${pageNumber}`;
}

function readQaLearningEvents(key: string): QaLearningEvent[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-250) : [];
  } catch {
    return [];
  }
}

function writeQaLearningEvents(key: string, events: QaLearningEvent[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(events.slice(-250)));
  } catch {
    // Local persistence is helpful, but extraction should continue if storage is unavailable.
  }
}

function buildQaLearningSummary(events: QaLearningEvent[]) {
  if (events.length === 0) return "";
  const recent = events.slice(-80);
  const snapshotCount = recent.filter((event) => event.type === "snapshot-created").length;
  const accepted = recent.filter((event) => event.type === "candidate-accepted").slice(-8).map((event) => event.summary);
  const rejected = recent.filter((event) => event.type === "candidate-rejected" || event.type === "row-rejected").slice(-8).map((event) => event.summary);
  const edits = recent.filter((event) => event.type === "field-edited").slice(-10).map((event) => event.summary);
  const manual = recent.filter((event) => event.type === "manual-row-added").length;
  const lines = [
    `QA Learning Trail: ${recent.length} recent reviewer events for this document page.`,
    snapshotCount ? `Reviewer captured ${snapshotCount} snapshot region${snapshotCount === 1 ? "" : "s"} to inspect previously weak or missed areas.` : "",
    manual ? `Reviewer manually added ${manual} row${manual === 1 ? "" : "s"}; treat manual additions as evidence that extraction missed or needed human correction.` : "",
    edits.length ? `Recent field corrections: ${edits.join(" | ")}` : "",
    accepted.length ? `Accepted snapshot candidates: ${accepted.join(" | ")}` : "",
    rejected.length ? `Rejected/invalid patterns to avoid: ${rejected.join(" | ")}` : ""
  ].filter(Boolean);
  return lines.join("\n").slice(0, 1800);
}

async function cropRenderedRegion(dataUrl: string, region: BoundingBox) {
  const image = await loadImage(dataUrl);
  const sx = Math.floor((region.x / 100) * image.width);
  const sy = Math.floor((region.y / 100) * image.height);
  const sourceWidth = Math.max(1, Math.ceil((region.width / 100) * image.width));
  const sourceHeight = Math.max(1, Math.ceil((region.height / 100) * image.height));
  const scale = Math.min(2.5, Math.max(1, 1800 / Math.max(sourceWidth, sourceHeight)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(sourceWidth * scale));
  canvas.height = Math.max(1, Math.floor(sourceHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas cropping is not available in this browser.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, sx, sy, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

function getFramePoint(event: PointerEvent | React.PointerEvent, frame: HTMLDivElement) {
  const rect = frame.getBoundingClientRect();
  return {
    x: clampNumber(((event.clientX - rect.left) / rect.width) * 100, 0, 100),
    y: clampNumber(((event.clientY - rect.top) / rect.height) * 100, 0, 100)
  };
}

function normalizeRegionBounds(start: { x: number; y: number }, end: { x: number; y: number }): BoundingBox {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x,
    y,
    width: Math.min(100 - x, Math.abs(end.x - start.x)),
    height: Math.min(100 - y, Math.abs(end.y - start.y))
  };
}

function boxStyle(box: BoundingBox): React.CSSProperties {
  return {
    left: `${box.x}%`,
    top: `${box.y}%`,
    width: `${box.width}%`,
    height: `${box.height}%`
  };
}

function pixelBoxStyle(box: BoundingBox, page: { imageWidth: number; imageHeight: number }): React.CSSProperties {
  return {
    left: `${(box.x / Math.max(1, page.imageWidth)) * 100}%`,
    top: `${(box.y / Math.max(1, page.imageHeight)) * 100}%`,
    width: `${(box.width / Math.max(1, page.imageWidth)) * 100}%`,
    height: `${(box.height / Math.max(1, page.imageHeight)) * 100}%`
  };
}

function percentToPixelBox(box: BoundingBox, page: { imageWidth: number; imageHeight: number }): BoundingBox {
  return {
    x: (box.x / 100) * page.imageWidth,
    y: (box.y / 100) * page.imageHeight,
    width: (box.width / 100) * page.imageWidth,
    height: (box.height / 100) * page.imageHeight
  };
}

function getBoundingBox(row: ExtractionRow): BoundingBox | null {
  const box = row.boundingBox;
  if (!box) return null;
  const x = Number(box.x);
  const y = Number(box.y);
  const width = Number(box.width);
  const height = Number(box.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null;
  }
  const safeX = Math.min(100, Math.max(0, x));
  const safeY = Math.min(100, Math.max(0, y));
  return {
    x: safeX,
    y: safeY,
    width: Math.min(100 - safeX, Math.max(0.5, width)),
    height: Math.min(100 - safeY, Math.max(0.5, height))
  };
}

function getBoxStatus(row: ExtractionRow) {
  if (!getBoundingBox(row)) return "No box returned";
  if (row.boundingBoxSource === "model") return "Precise";
  if (row.boundingBoxSource === "ocr") return "OCR evidence";
  if (row.boundingBoxSource === "validated") return "Validated evidence";
  if (row.boundingBoxSource === "raw-ai") return "Raw AI evidence";
  if (row.boundingBoxSource === "text") return "Text matched";
  if (row.boundingBoxSource === "region") return "Approximate area";
  return row.confidenceBand === "High" ? "Precise" : "Text matched";
}

function getLocationStatusClass(status: string) {
  if (status === "Precise" || status === "Text matched") return "located";
  if (status === "OCR evidence" || status === "Validated evidence" || status === "Raw AI evidence") return "located";
  if (status === "Approximate area") return "approximate";
  return "missing";
}

function buildExtractionReason(row: ExtractionRow) {
  const label = row.tag || row.referenceEquipment || row.sourceSubtype || row.sourceType || "This item";
  const type = [row.sourceType, row.sourceSubtype].filter(Boolean).join(" / ");
  const stream = row.streamCode ? ` on stream ${row.streamCode}` : "";
  return `${label} was extracted as ${type || "a visible P&ID source"}${stream}. Review the visible evidence and location quality before approving.`;
}

function buildReviewerCheck(row: ExtractionRow) {
  if (!getBoundingBox(row)) {
    return "No drawing location was found. Use the evidence text and manually inspect the drawing before approving this row.";
  }
  if (row.boundingBoxSource === "region") {
    return "Approximate search area only; verify visually. Confirm the exact tag, source symbol, line label, and nearby stream/equipment context before approving.";
  }
  if (row.boundingBoxSource === "text") {
    return "Text-matched location. Confirm the highlighted label belongs to the same symbol or line before approving.";
  }
  return "Precise model location. Confirm the highlighted evidence matches the row fields before approving.";
}

function normalizeRowsForReview(rows: ExtractionRow[], boxes: TextBox[]): ExtractionRow[] {
  return rows.filter(isRegisterDisplayRow).map((row) => {
    const confidenceScore = normalizeConfidenceValue(row.confidenceScore);
    const confidenceBand = confidenceBandFromScore(confidenceScore);
    const modelBox = getBoundingBox(row);
    if (modelBox) {
      const source: ExtractionRow["boundingBoxSource"] = row.boundingBoxSource || "model";
      return { ...row, confidenceScore, confidenceBand, boundingBox: modelBox, boundingBoxSource: source };
    }
    const textBox = findTextBoundingBox(row, boxes);
    if (textBox) {
      return { ...row, confidenceScore, confidenceBand, boundingBox: textBox, boundingBoxSource: "text" };
    }
    const regionBox = findRegionBoundingBox(row.drawingRegion);
    return { ...row, confidenceScore, confidenceBand, boundingBox: regionBox, boundingBoxSource: regionBox ? "region" : undefined };
  });
}

function isRegisterDisplayRow(row: ExtractionRow) {
  if (row.rejectedReason) return false;
  return row.validationStatus !== "rejected" && row.validationStatus !== "needs_attention";
}

function normalizeConfidenceValue(value: number | undefined) {
  const score = Number(value || 0);
  if (!Number.isFinite(score)) return 0;
  const normalized = score > 0 && score <= 1 ? score * 100 : score;
  return clampNumber(normalized, 0, 100);
}

function confidenceBandFromScore(score: number): ExtractionRow["confidenceBand"] {
  if (score >= 85) return "High";
  if (score >= 65) return "Medium";
  return "Low";
}

function extractPdfTextBoxes(textContent: { items: unknown[] }, viewport: unknown, pageWidth: number, pageHeight: number): TextBox[] {
  const viewportLike = viewport as { transform: number[]; scale?: number };
  const scale = Number(viewportLike.scale || 1);
  return textContent.items
    .map((item) => {
      const textItem = item as { str?: string; transform?: number[]; width?: number; height?: number };
      const text = String(textItem.str || "").trim();
      if (!text || !Array.isArray(textItem.transform)) return null;
      const transform = pdfjsLib.Util.transform(viewportLike.transform, textItem.transform);
      const fontHeight = Math.max(4, Math.hypot(transform[2], transform[3]), Number(textItem.height || 0) * scale);
      const width = Math.max(Number(textItem.width || 0) * scale, text.length * fontHeight * 0.36, 4);
      const height = Math.max(fontHeight, 4);
      const x = transform[4];
      const y = transform[5] - height;
      if (![x, y, width, height].every(Number.isFinite)) return null;
      return {
        text,
        x: clampNumber((x / pageWidth) * 100, 0, 100),
        y: clampNumber((y / pageHeight) * 100, 0, 100),
        width: clampNumber((width / pageWidth) * 100, 0.2, 100),
        height: clampNumber((height / pageHeight) * 100, 0.2, 100)
      };
    })
    .filter((box): box is TextBox => Boolean(box));
}

function findTextBoundingBox(row: ExtractionRow, boxes: TextBox[]): BoundingBox | null {
  if (boxes.length === 0) return null;
  const candidates = buildLocationCandidates(row);
  const spans = buildTextSpans(boxes);
  for (const candidate of candidates) {
    const needle = compactText(candidate);
    if (needle.length < 4) continue;
    const exact = spans.find((span) => compactText(span.text) === needle);
    if (exact) {
      return expandBoundingBox(exact, 0.28);
    }
    const contained = spans
      .map((span) => ({ span, haystack: compactText(span.text) }))
      .filter(({ span, haystack }) => {
        if (haystack.length < 4) return false;
        if (haystack.includes(needle)) return true;
        return needle.length >= 8 && span.itemCount <= 3 && needle.includes(haystack);
      })
      .sort((a, b) => {
        const aDelta = Math.abs(a.haystack.length - needle.length);
        const bDelta = Math.abs(b.haystack.length - needle.length);
        return aDelta - bDelta || a.span.itemCount - b.span.itemCount;
      });
    if (contained.length > 0) {
      return expandBoundingBox(contained[0].span, contained[0].span.itemCount > 1 ? 0.45 : 0.35);
    }
  }
  return null;
}

function buildTextSpans(boxes: TextBox[]): TextSpan[] {
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const spans: TextSpan[] = sorted.map((box) => ({ ...box, itemCount: 1 }));
  for (let index = 0; index < sorted.length; index += 1) {
    let currentBox: BoundingBox = sorted[index];
    let combinedText = sorted[index].text;
    for (let nextIndex = index + 1; nextIndex < Math.min(sorted.length, index + 5); nextIndex += 1) {
      const next = sorted[nextIndex];
      if (!isNearbyText(currentBox, next)) break;
      combinedText = `${combinedText} ${next.text}`;
      currentBox = unionBoxes(currentBox, next);
      spans.push({ ...currentBox, text: combinedText, itemCount: nextIndex - index + 1 });
    }
  }
  return spans;
}

function isNearbyText(left: BoundingBox, right: BoundingBox) {
  const sameLine = Math.abs((left.y + left.height / 2) - (right.y + right.height / 2)) <= Math.max(left.height, right.height) * 0.9;
  const gap = right.x - (left.x + left.width);
  return sameLine && gap >= -0.15 && gap <= 2.4;
}

function unionBoxes(a: BoundingBox, b: BoundingBox): BoundingBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function findRegionBoundingBox(region: string): BoundingBox | null {
  const value = region.toLowerCase();
  if (!value || value === "unspecified") return null;

  if (value.includes("title block")) {
    return { x: 66, y: 76, width: 20, height: 8 };
  }
  if (value.includes("notes")) {
    return { x: 10, y: 64, width: 18, height: 12 };
  }

  let x = 44;
  let y = 44;
  const width = 12;
  const height = 8;

  if (value.includes("left")) x = 12;
  if (value.includes("center-left") || value.includes("middle-left")) x = 32;
  if (value.includes("center") || value.includes("middle")) x = 44;
  if (value.includes("center-right") || value.includes("middle-right")) x = 56;
  if (value.includes("right")) x = 76;

  if (value.includes("upper") || value.includes("top")) y = 13;
  if (value.includes("middle") || value.includes("center")) y = 44;
  if (value.includes("lower") || value.includes("bottom")) y = 72;

  return { x, y, width, height };
}

function buildLocationCandidates(row: ExtractionRow) {
  const rawCandidates = [
    row.tag,
    row.referenceEquipment,
    row.progressiveNumber,
    row.pid,
    row.streamCode && row.tag ? `${row.streamCode} ${row.tag}` : "",
    ...String(row.evidenceText || "").match(/[A-Za-z0-9][A-Za-z0-9./_-]{2,}/g) || []
  ];
  const blocked = new Set([
    "valve",
    "line",
    "source",
    "fuel",
    "gas",
    "page",
    "visible",
    "around",
    "nearby",
    "upper",
    "lower",
    "center",
    "shown",
    "title",
    "equipment",
    "vessel",
    "heater"
  ]);
  return Array.from(new Set(rawCandidates.map((value) => String(value || "").trim()).filter(Boolean)))
    .filter((value) => {
      const compact = compactText(value);
      return compact.length >= 4 && !blocked.has(compact) && !/^\d{1,3}$/.test(compact);
    })
    .sort((a, b) => compactText(b).length - compactText(a).length);
}

function expandBoundingBox(box: BoundingBox, paddingPercent: number): BoundingBox {
  const x = clampNumber(box.x - paddingPercent, 0, 100);
  const y = clampNumber(box.y - paddingPercent, 0, 100);
  const right = clampNumber(box.x + box.width + paddingPercent, 0, 100);
  const bottom = clampNumber(box.y + box.height + paddingPercent, 0, 100);
  return {
    x,
    y,
    width: Math.max(0.5, right - x),
    height: Math.max(0.5, bottom - y)
  };
}

function compactText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalizeReviewKey(value: string | undefined) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function calculatePercentIoU(a: BoundingBox, b: BoundingBox) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  if (intersection <= 0) return 0;
  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  return intersection / Math.max(1, areaA + areaB - intersection);
}

function truncateText(value: string, maxLength: number) {
  const text = String(value || "");
  return text.length > maxLength ? `${text.slice(0, Math.max(0, maxLength - 3))}...` : text;
}

function mapExportRow(row: ExtractionRow) {
  const object = mapExportObject(row);
  return EXPORT_COLUMNS.map((column) => object[column]);
}

function mapExportObject(row: ExtractionRow): Record<(typeof EXPORT_COLUMNS)[number], string> {
  return {
    "Plant": row.plant || "",
    "Process": row.process || "",
    "P&ID": row.pid || "",
    "Document title": row.documentTitle || "",
    "Reference equipment": row.referenceEquipment || "",
    "Source type": row.sourceType || "",
    "Progressive n°": row.progressiveNumber || "",
    "Source subtype": row.sourceSubtype || "",
    "Tag": row.tag || "",
    "DN (mm)": row.dnMm || "",
    "Insulation": row.insulation || "",
    "Indication of accessibility": row.accessibility || "",
    "Stream phase": row.streamPhase || "",
    "Stream code": row.streamCode || ""
  };
}

function csvEscape(value: string) {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

function buildMinimalXlsx(rows: string[][]) {
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => {
          const ref = `${columnName(columnIndex + 1)}${rowIndex + 1}`;
          const style = rowIndex === 0 ? ' s="1"' : "";
          return `<c r="${ref}" t="inlineStr"${style}><is><t>${xmlEscape(value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Extraction" sheetId="1" r:id="rId1"/></sheets>
</workbook>`),
    "xl/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
</styleSheet>`),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>${EXPORT_COLUMNS.map((_, index) => `<col min="${index + 1}" max="${index + 1}" width="22" customWidth="1"/>`).join("")}</cols>
  <sheetData>${sheetRows}</sheetData>
</worksheet>`)
  };

  return zipSync(files);
}

function columnName(index: number) {
  let name = "";
  let current = index;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

function xmlEscape(value: string) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Image could not be loaded."));
    image.src = dataUrl;
  });
}

function getRenderableFileType(name: string, mimeType = ""): "pdf" | "image" | null {
  const lowerName = name.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf")) return "pdf";
  if (lowerMime.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(lowerName)) return "image";
  return null;
}

function getDocumentFileIcon(name: string, mimeType = ""): { Icon: React.ElementType; className: string } {
  const lowerName = name.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf")) return { Icon: Icons.FileText, className: "icon-evidence" };
  if (lowerName.endsWith(".xlsx") || lowerName.endsWith(".xls") || lowerMime.includes("spreadsheet")) {
    return { Icon: Icons.FileSpreadsheet, className: "icon-domain" };
  }
  if (lowerName.endsWith(".csv")) return { Icon: Icons.Table, className: "icon-domain" };
  if (lowerName.endsWith(".json") || lowerMime.includes("json")) return { Icon: Icons.Braces, className: "icon-muted" };
  if (lowerName.endsWith(".txt") || lowerMime.startsWith("text/")) return { Icon: Icons.FileText, className: "icon-muted" };
  if (lowerName.endsWith(".zip") || lowerMime.includes("zip")) return { Icon: Icons.Archive, className: "icon-muted" };
  if (lowerName.includes("report")) return { Icon: Icons.FileBarChart, className: "icon-domain" };
  if (lowerName.endsWith(".svg")) return { Icon: Icons.ImageIcon, className: "icon-domain" };
  if (lowerMime.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp)$/i.test(lowerName)) return { Icon: Icons.Image, className: "icon-domain" };
  return { Icon: Icons.File, className: "icon-muted" };
}

function getParentPath(path: string) {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function getPathName(path: string) {
  const parts = path.split("/").filter(Boolean);
  return parts.at(-1) || "Root";
}

function isSameOrChildDocumentPath(path: string, parentPath: string) {
  if (!parentPath) return true;
  return path === parentPath || path.startsWith(`${parentPath}/`);
}

function replaceDocumentPathPrefix(path: string, previousPath: string, nextPath: string) {
  if (!isSameOrChildDocumentPath(path, previousPath)) return path;
  if (path === previousPath) return nextPath;
  return `${nextPath}/${path.slice(previousPath.length + 1)}`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const rootElement = document.getElementById("root")!;
const rootWindow = window as typeof window & { __extractiqRoot?: ReturnType<typeof ReactDOM.createRoot> };
const root = rootWindow.__extractiqRoot || ReactDOM.createRoot(rootElement);
rootWindow.__extractiqRoot = root;

root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
