import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, Minus, Pencil, Plus } from "lucide-react";

const RENDER_OPTIONS = {
  className: "imara-docx",
  breakPages: true,
  ignoreLastRenderedPageBreak: false,
  renderHeaders: true,
  renderFooters: true,
  useBase64URL: true,
};

export function DocxPagePreview({ blob, onEdit, editLoading = false }: { blob: Blob; onEdit?: () => void; editLoading?: boolean }) {
  const previewRef = useRef<HTMLDivElement>(null);
  const stylesRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(100);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);

  zoomRef.current = zoom;

  useEffect(() => {
    let active = true;
    let resizeObserver: ResizeObserver | null = null;
    let resizeFallback: (() => void) | null = null;
    let scrollListener: (() => void) | null = null;
    const styles = stylesRef.current;
    const pages = pagesRef.current;
    if (!styles || !pages) return;
    styles.replaceChildren();
    pages.replaceChildren();
    setError("");
    setRendering(true);

    void import("docx-preview")
      .then(({ renderAsync }) => renderAsync(blob, pages, styles, RENDER_OPTIONS))
      .then(() => {
        if (!active) return;
        const wrapper = pages.querySelector<HTMLElement>(".imara-docx-wrapper");
        const renderedPages = Array.from(pages.querySelectorAll<HTMLElement>("section.imara-docx"));
        const pageWidth = Math.max(...renderedPages.map((page) => page.offsetWidth), 0);
        const fitPages = () => {
          const availableWidth = pages.clientWidth - 48;
          if (!wrapper || pageWidth <= 0 || availableWidth <= 0) return;
          wrapper.style.zoom = String(Math.min(1, availableWidth / pageWidth) * zoomRef.current / 100);
        };
        const updateCurrentPage = () => {
          const viewport = previewRef.current;
          if (!viewport || !renderedPages.length) return;
          const center = viewport.getBoundingClientRect().top + viewport.clientHeight / 2;
          let closestIndex = 0;
          let closestDistance = Number.POSITIVE_INFINITY;
          renderedPages.forEach((page, index) => {
            const bounds = page.getBoundingClientRect();
            const distance = Math.abs(bounds.top + bounds.height / 2 - center);
            if (distance < closestDistance) {
              closestDistance = distance;
              closestIndex = index;
            }
          });
          setCurrentPage(closestIndex + 1);
        };
        scrollListener = updateCurrentPage;

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(fitPages);
          resizeObserver.observe(pages);
        } else {
          window.addEventListener("resize", fitPages);
          resizeFallback = fitPages;
        }
        previewRef.current?.addEventListener("scroll", updateCurrentPage, { passive: true });
        setPageCount(renderedPages.length);
        setCurrentPage(1);
        fitPages();
        setRendering(false);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "This Word document could not be rendered.");
          setRendering(false);
        }
      });

    return () => {
      active = false;
      resizeObserver?.disconnect();
      if (resizeFallback) window.removeEventListener("resize", resizeFallback);
      if (scrollListener) previewRef.current?.removeEventListener("scroll", scrollListener);
      styles.replaceChildren();
      pages.replaceChildren();
    };
  }, [blob]);

  useEffect(() => {
    const wrapper = pagesRef.current?.querySelector<HTMLElement>(".imara-docx-wrapper");
    const pages = pagesRef.current;
    const firstPage = pages?.querySelector<HTMLElement>("section.imara-docx");
    if (!wrapper || !pages || !firstPage) return;
    const pageWidth = Math.max(...Array.from(pages.querySelectorAll<HTMLElement>("section.imara-docx")).map((page) => page.offsetWidth));
    const availableWidth = pages.clientWidth - 48;
    if (pageWidth > 0 && availableWidth > 0) {
      wrapper.style.zoom = String(Math.min(1, availableWidth / pageWidth) * zoom / 100);
    }
  }, [zoom]);

  function changeZoom(amount: number) {
    setZoom((current) => Math.min(150, Math.max(50, current + amount)));
  }

  function goToPage(page: number) {
    const target = pagesRef.current?.querySelectorAll<HTMLElement>("section.imara-docx")[page - 1];
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    setCurrentPage(page);
  }

  return (
    <div className="docx-page-preview" ref={previewRef}>
      {error
        ? <p className="form-alert office-preview-error" role="alert">{error}</p>
        : <>
          <div className="docx-viewer-toolbar" role="toolbar" aria-label="Word document view controls">
            <div className="docx-viewer-page-controls">
              <button type="button" aria-label="Previous page" title="Previous page" disabled={currentPage <= 1 || rendering} onClick={() => goToPage(currentPage - 1)}><ChevronLeft size={16} /></button>
              <span aria-live="polite">Page {pageCount ? currentPage : "—"} of {pageCount || "—"}</span>
              <button type="button" aria-label="Next page" title="Next page" disabled={!pageCount || currentPage >= pageCount || rendering} onClick={() => goToPage(currentPage + 1)}><ChevronRight size={16} /></button>
            </div>
            <div className="docx-viewer-zoom-controls">
              <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 50} onClick={() => changeZoom(-10)}><Minus size={15} /></button>
              <span>{zoom}%</span>
              <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 150} onClick={() => changeZoom(10)}><Plus size={15} /></button>
            </div>
            {onEdit && <button className="button button-outline" type="button" disabled={editLoading} onClick={onEdit}>{editLoading ? <LoaderCircle size={14} className="file-viewer-spinner" /> : <Pencil size={14} />}{editLoading ? "Preparing…" : "Edit document"}</button>}
          </div>
          <div className="docx-preview-styles" ref={stylesRef} />
          <div className="docx-preview-pages" ref={pagesRef} />
          {rendering && <p className="docx-preview-loading" role="status">Rendering Word layout…</p>}
        </>}
    </div>
  );
}

export async function renderDocxAsPdf(blob: Blob, onProgress: (page: number, total: number) => void) {
  const host = document.createElement("div");
  const styles = document.createElement("div");
  const pages = document.createElement("div");
  host.style.cssText = "position:fixed;left:-100000px;top:0;width:max-content;z-index:-1;background:#fff;";
  pages.style.width = "max-content";
  host.append(styles, pages);
  document.body.append(host);

  try {
    const [{ renderAsync }, { default: html2canvas }, { PDFDocument }] = await Promise.all([
      import("docx-preview"),
      import("html2canvas"),
      import("pdf-lib"),
    ]);
    await renderAsync(blob, pages, styles, RENDER_OPTIONS);
    await document.fonts.ready;
    await Promise.all(Array.from(pages.querySelectorAll("img"), (image) => image.decode()));

    const renderedPages = Array.from(pages.querySelectorAll<HTMLElement>(".imara-docx"));
    if (!renderedPages.length) throw new Error("No Word pages could be rendered.");
    if (renderedPages.length > 60) throw new Error("This document has more than 60 pages. Split it into smaller files.");

    const pdf = await PDFDocument.create();
    let renderedPixels = 0;
    for (const [index, page] of renderedPages.entries()) {
      const { width, height } = page.getBoundingClientRect();
      if (!width || !height) throw new Error(`Word page ${index + 1} has no printable dimensions.`);
      const canvas = await html2canvas(page, { backgroundColor: "#ffffff", scale: 1.5, logging: false });
      renderedPixels += canvas.width * canvas.height;
      if (renderedPixels > 40_000_000) {
        canvas.width = 0;
        canvas.height = 0;
        throw new Error("The rendered document exceeds the safe page-image limit. Split it into smaller files.");
      }

      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => result
          ? resolve(result)
          : reject(new Error(`Word page ${index + 1} could not be exported.`)), "image/png");
      });
      const image = await pdf.embedPng(await imageBlob.arrayBuffer());
      const pdfPage = pdf.addPage([width * 0.75, height * 0.75]);
      pdfPage.drawImage(image, { x: 0, y: 0, width: pdfPage.getWidth(), height: pdfPage.getHeight() });
      canvas.width = 0;
      canvas.height = 0;
      onProgress(index + 1, renderedPages.length);
    }

    return new Blob([await pdf.save()], { type: "application/pdf" });
  } finally {
    host.remove();
  }
}
