"use client"

import { useEffect, useRef, useState, useCallback } from "react"
import { useRouter } from "next/navigation"

// ─── Types ────────────────────────────────────────────────────────────────────
type FileKind = "pdf" | "image" | "unsupported"

interface ViewerTarget {
  jobId: string
  fileIndex: string
  name: string
  token: string
}

function guessKind(name: string): FileKind {
  const ext = name.split(".").pop()?.toLowerCase() || ""
  if (ext === "pdf") return "pdf"
  if (["png", "jpg", "jpeg"].includes(ext)) return "image"
  return "unsupported"
}

export default function ViewerPage() {
  const router = useRouter()

  const [target, setTarget]     = useState<ViewerTarget | null>(null)
  const [status, setStatus]     = useState<"loading" | "done" | "error">("loading")
  const [errorMsg, setErrorMsg] = useState("")
  const [pageNum, setPageNum]   = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [imgSrc, setImgSrc]     = useState("")
  const [printing, setPrinting] = useState(false)
  const [printProgress, setPrintProgress] = useState({ current: 0, total: 0 })
  const [hasPrintPages, setHasPrintPages] = useState(false)

  const canvasRef    = useRef<HTMLCanvasElement>(null)
  const printAreaRef = useRef<HTMLDivElement>(null)
  const pdfDocRef    = useRef<any>(null)
  const renderTask   = useRef<any>(null)

  const PREVIEW_SCALE = 1.4
  const fileName = target?.name || ""
  const fileIndex = target?.fileIndex || "0"
  const kind: FileKind = fileName ? guessKind(fileName) : "unsupported"

  const backendUrl = (process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:4000").replace(/\/+$/, "")

  // ── Fetch binary from our server (auth protected) ─────────────────────────
  const fetchBinary = useCallback(async (t: ViewerTarget): Promise<ArrayBuffer> => {
    const fileUrl = `${backendUrl}/api/v1/shopkeeper/file/${t.jobId}/${t.fileIndex}`
    const res = await fetch(fileUrl, {
      headers: { Authorization: `Bearer ${t.token}` },
      credentials: "include",
    })
    if (!res.ok) throw new Error(`Server returned ${res.status}`)
    return res.arrayBuffer()
  }, [backendUrl])

  // ── Render one PDF page onto screen canvas (HiDPI crisp) ──────────────────
  const renderPage = useCallback(async (pdf: any, num: number, s: number) => {
    if (!canvasRef.current) return
    if (renderTask.current) {
      renderTask.current.cancel()
      renderTask.current = null
    }
    const page        = await pdf.getPage(num)
    const viewport    = page.getViewport({ scale: s })
    const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3)
    const canvas      = canvasRef.current

    canvas.width        = Math.floor(viewport.width * outputScale)
    canvas.height       = Math.floor(viewport.height * outputScale)
    canvas.style.width  = `${Math.floor(viewport.width)}px`
    canvas.style.height = "auto"

    const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined
    renderTask.current = page.render({
      canvas,
      viewport,
      transform,
      intent: "display",
    })
    await renderTask.current.promise
    renderTask.current = null
  }, [])

  // ── Load PDF ───────────────────────────────────────────────────────────────
  const loadPdf = useCallback(async (t: ViewerTarget) => {
    setStatus("loading")
    try {
      const buffer = await fetchBinary(t)

      // Dynamic import keeps the worker bundle lazy
      const pdfjsLib = await import("pdfjs-dist")
      // Serve worker locally from /public — avoids CDN fetch failures
      pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.js"

      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise
      pdfDocRef.current = pdf
      setTotalPages(pdf.numPages)
      await renderPage(pdf, 1, PREVIEW_SCALE)
      setStatus("done")
    } catch (e: any) {
      if (e?.name === "RenderingCancelledException") return
      setErrorMsg(e.message || "Failed to load file")
      setStatus("error")
    }
  }, [fetchBinary, renderPage])

  // ── Load Image ─────────────────────────────────────────────────────────────
  const loadImage = useCallback(async (t: ViewerTarget) => {
    setStatus("loading")
    try {
      const buffer = await fetchBinary(t)
      const blob   = new Blob([buffer])
      setImgSrc(URL.createObjectURL(blob))
      setStatus("done")
    } catch (e: any) {
      setErrorMsg(e.message || "Failed to load image")
      setStatus("error")
    }
  }, [fetchBinary])

  // ── Clear off-screen print canvases to release RAM ────────────────────────
  const cleanupPrintArea = useCallback(() => {
    const container = printAreaRef.current
    if (!container) return
    container.querySelectorAll("canvas").forEach((c) => {
      c.width = 0
      c.height = 0
    })
    container.innerHTML = ""
    setHasPrintPages(false)
    setPrinting(false)
    setPrintProgress({ current: 0, total: 0 })
  }, [])

  // ── High-DPI Multi-Page Print Handler ─────────────────────────────────────
  const handlePrint = useCallback(async () => {
    if (status !== "done" || printing || !printAreaRef.current) return

    const container = printAreaRef.current
    cleanupPrintArea()

    if (kind === "image" && imgSrc) {
      setPrinting(true)
      try {
        const wrapper = document.createElement("div")
        wrapper.className = "print-page"
        const img = document.createElement("img")
        img.src = imgSrc
        img.alt = fileName
        img.draggable = false
        wrapper.appendChild(img)
        container.appendChild(wrapper)

        if (typeof img.decode === "function") {
          await img.decode().catch(() => {})
        }
        setHasPrintPages(true)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        window.print()
      } finally {
        setPrinting(false)
      }
      return
    }

    if (kind === "pdf" && pdfDocRef.current) {
      setPrinting(true)
      try {
        const pdf = pdfDocRef.current
        const numPages = pdf.numPages
        // 300 DPI for typical jobs, scaled cleanly for huge multi-page PDFs to avoid OOM
        const targetDpi = numPages <= 15 ? 300 : numPages <= 40 ? 240 : 180
        const targetScale = targetDpi / 72

        for (let p = 1; p <= numPages; p++) {
          setPrintProgress({ current: p, total: numPages })
          const page = await pdf.getPage(p)
          const baseViewport = page.getViewport({ scale: 1 })
          const maxDim = Math.max(baseViewport.width, baseViewport.height)
          const safeScale = Math.min(targetScale, 4096 / maxDim)
          const viewport = page.getViewport({ scale: safeScale })

          const wrapper = document.createElement("div")
          wrapper.className = "print-page"

          const printCanvas = document.createElement("canvas")
          printCanvas.width = Math.floor(viewport.width)
          printCanvas.height = Math.floor(viewport.height)

          await page.render({
            canvas: printCanvas,
            viewport,
            intent: "print",
          }).promise

          wrapper.appendChild(printCanvas)
          container.appendChild(wrapper)
        }

        setHasPrintPages(true)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        window.print()
      } catch (e: any) {
        console.error("Print render error:", e)
        cleanupPrintArea()
      } finally {
        setPrinting(false)
      }
    }
  }, [status, printing, kind, imgSrc, fileName, cleanupPrintArea])

  // ── Resolve viewer target from session/localStorage (keeps URL clean) ─────
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search)
    const paramJobId = urlParams.get("jobId")
    const paramIndex = urlParams.get("fileIndex") || "0"
    const paramName  = urlParams.get("name") || ""
    const paramToken = urlParams.get("token") || ""

    const authToken = paramToken || localStorage.getItem("token") || ""

    if (paramJobId) {
      const resolved = { jobId: paramJobId, fileIndex: paramIndex, name: paramName }
      sessionStorage.setItem("viewerTarget", JSON.stringify(resolved))
      window.history.replaceState(null, "", "/viewer")
      setTarget({ ...resolved, token: authToken })
      return
    }

    const sessionRaw = sessionStorage.getItem("viewerTarget")
    const localRaw   = localStorage.getItem("viewerTarget")
    const raw        = sessionRaw || localRaw

    if (!sessionRaw && localRaw) {
      sessionStorage.setItem("viewerTarget", localRaw)
    }

    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        setTarget({
          jobId: parsed.jobId || "",
          fileIndex: String(parsed.fileIndex ?? "0"),
          name: parsed.name || "",
          token: authToken,
        })
        return
      } catch {
        // fall through to empty target error
      }
    }

    setTarget({ jobId: "", fileIndex: "0", name: "", token: authToken })
  }, [])

  // ── Load file once target is resolved ──────────────────────────────────────
  useEffect(() => {
    if (!target) return
    if (!target.jobId || !target.token) {
      setErrorMsg("No file selected. Please open a file from your dashboard.")
      setStatus("error")
      return
    }
    const detectedKind = guessKind(target.name)
    if (detectedKind === "pdf")        loadPdf(target)
    else if (detectedKind === "image") loadImage(target)
    else { setErrorMsg("Preview not available for this file type."); setStatus("error") }
  }, [target, loadPdf, loadImage])

  const handleBack = () => {
    if (window.history.length > 1) router.back()
    else router.push("/dashboard")
  }

  // ── Re-render on page change ──────────────────────────────────────────────
  useEffect(() => {
    if (pdfDocRef.current && status === "done") {
      renderPage(pdfDocRef.current, pageNum, PREVIEW_SCALE)
    }
  }, [pageNum])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── Intercept Ctrl+P for 300-DPI print, block Ctrl+S, cleanup after print ─
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
        e.preventDefault()
        handlePrint()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
      }
    }
    const onAfterPrint = () => cleanupPrintArea()

    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("afterprint", onAfterPrint)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("afterprint", onAfterPrint)
    }
  }, [handlePrint, cleanupPrintArea])

  // ── Cleanup blob URL & print canvases on unmount ──────────────────────────
  useEffect(() => () => {
    if (imgSrc) URL.revokeObjectURL(imgSrc)
    cleanupPrintArea()
  }, [imgSrc, cleanupPrintArea])

  // ─── Render ────────────────────────────────────────────────────────────────
  return (
    <div
      id="viewer-root"
      data-has-print-pages={hasPrintPages ? "true" : "false"}
      className="min-h-screen flex flex-col"
      style={{
        background: "linear-gradient(135deg, #f8f9fa 0%, #fef9f8 60%, #fdecea 100%)",
        userSelect: "none",
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Top bar */}
      <div
        className="no-print flex items-center justify-between px-4 md:px-6 py-3 gap-3 flex-wrap shadow-sm"
        style={{ backgroundColor: "#ffffff", borderBottom: "1px solid #e5e7eb" }}
      >
        <div className="flex items-center gap-3">
          <button
            onClick={handleBack}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium transition hover:shadow cursor-pointer"
            style={{ backgroundColor: "#fdecea", color: "#c0392b" }}
          >
            ← Back
          </button>
          <div className="hidden sm:flex items-center gap-1.5">
            <span className="text-xl">🖨️</span>
            <span className="text-base font-bold" style={{ color: "#1a1a2e" }}>
              Page<span style={{ color: "#c0392b" }}>Print</span>
            </span>
          </div>
        </div>

        <p
          className="text-sm font-semibold truncate max-w-xs"
          style={{ color: "#1a1a2e" }}
        >
          📄 {fileName || `File ${Number(fileIndex) + 1}`}
        </p>

        {/* Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {kind === "pdf" && status === "done" && (
            <>
              <button
                disabled={pageNum <= 1}
                onClick={() => setPageNum((p) => p - 1)}
                className="px-3 py-1.5 rounded-lg text-sm font-bold transition hover:bg-gray-100 disabled:opacity-30 cursor-pointer"
                style={{ backgroundColor: "#f8f9fa", color: "#1a1a2e", border: "1px solid #e5e7eb" }}
              >
                ‹
              </button>
              <span className="text-sm font-medium px-1" style={{ color: "#6b7280" }}>
                {pageNum} / {totalPages}
              </span>
              <button
                disabled={pageNum >= totalPages}
                onClick={() => setPageNum((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg text-sm font-bold transition hover:bg-gray-100 disabled:opacity-30 cursor-pointer"
                style={{ backgroundColor: "#f8f9fa", color: "#1a1a2e", border: "1px solid #e5e7eb" }}
              >
                ›
              </button>
            </>
          )}

          {status === "done" && (
            <button
              onClick={handlePrint}
              disabled={printing}
              className="px-4 py-1.5 rounded-lg text-sm font-semibold transition hover:shadow-md hover:opacity-95 disabled:opacity-60 cursor-pointer"
              style={{ backgroundColor: "#c0392b", color: "#ffffff" }}
            >
              {printing
                ? printProgress.total > 0
                  ? `Preparing ${printProgress.current}/${printProgress.total}…`
                  : "Preparing…"
                : "🖨️ Print"}
            </button>
          )}
        </div>
      </div>

      {/* Content area */}
      <div className="viewer-stage flex-1 flex items-center justify-center p-4 md:p-6 overflow-auto">
        {status === "loading" && (
          <div className="no-print text-center">
            <svg
              className="animate-spin h-10 w-10 mx-auto mb-3"
              style={{ color: "#c0392b" }}
              viewBox="0 0 24 24"
              fill="none"
            >
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <p className="text-sm font-medium" style={{ color: "#6b7280" }}>Loading file…</p>
          </div>
        )}

        {status === "error" && (
          <div
            className="no-print text-center p-8 rounded-2xl max-w-md"
            style={{ backgroundColor: "#ffffff", border: "1px solid #e5e7eb", boxShadow: "0 4px 20px rgba(192,57,43,0.08)" }}
          >
            <p className="text-4xl mb-3">⚠️</p>
            <p className="font-semibold" style={{ color: "#c0392b" }}>{errorMsg}</p>
            <button
              onClick={handleBack}
              className="mt-4 px-5 py-2 rounded-lg text-sm font-medium cursor-pointer"
              style={{ backgroundColor: "#c0392b", color: "#fff" }}
            >
              Go back
            </button>
          </div>
        )}

        {/* PDF canvas */}
        {kind === "pdf" && (
          <canvas
            ref={canvasRef}
            style={{
              display: status === "done" ? "block" : "none",
              maxWidth: "100%",
              backgroundColor: "#ffffff",
              borderRadius: "10px",
              border: "1px solid #e5e7eb",
              boxShadow: "0 10px 30px rgba(26, 26, 46, 0.1)",
              pointerEvents: "none",   // disables drag-to-save
            }}
          />
        )}

        {/* Image viewer */}
        {kind === "image" && status === "done" && imgSrc && (
          <img
            src={imgSrc}
            alt={fileName}
            draggable={false}
            style={{
              maxWidth: "100%",
              maxHeight: "85vh",
              backgroundColor: "#ffffff",
              borderRadius: "10px",
              border: "1px solid #e5e7eb",
              boxShadow: "0 10px 30px rgba(26, 26, 46, 0.1)",
              pointerEvents: "none",
            }}
          />
        )}
      </div>

      {/* High-DPI print container (visible only in @media print) */}
      <div id="print-area" ref={printAreaRef} aria-hidden="true" />

      {/* Footer note */}
      <div
        className="no-print text-center py-2.5"
        style={{ backgroundColor: "#ffffff", borderTop: "1px solid #e5e7eb" }}
      >
        <p className="text-xs font-medium" style={{ color: "#6b7280" }}>
          🔒 Viewing only — file is auto-deleted after printing
        </p>
      </div>
    </div>
  )
}
