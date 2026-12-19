const SWEEP_MS = 190;

// wrapRange returns one mark per text node in reading order. Divide one
// stroke between them by text length, without forcing any layout reads.
export function sweepHighlight(marks: HTMLElement[]) {
  const last = marks[marks.length - 1];
  if (!last) return;
  const total = marks.reduce((sum, mark) => sum + (mark.textContent?.length ?? 0), 0);
  if (!total) return;

  // Let the browser identify the first strong character without changing
  // the direction or line wrapping of the actual highlighted text.
  const probe = document.createElement("span");
  probe.dir = "auto";
  const canDetectDirection = window.CSS?.supports?.("selector(:dir(rtl))");
  let offset = 0;
  for (const mark of marks) {
    const text = mark.textContent ?? "";
    if (canDetectDirection) {
      probe.textContent = text;
      if (probe.matches(":dir(rtl)")) mark.dataset.inkRtl = "";
    }
    mark.style.animationDelay = `${SWEEP_MS * offset / total}ms`;
    mark.style.animationDuration = `${SWEEP_MS * text.length / total}ms`;
    mark.classList.add("annotation-fresh");
    offset += text.length;
  }

  function finish() {
    window.clearTimeout(fallback);
    last.removeEventListener("animationend", finish);
    last.removeEventListener("animationcancel", finish);
    for (const mark of marks) {
      mark.classList.remove("annotation-fresh");
      mark.style.removeProperty("animation-delay");
      mark.style.removeProperty("animation-duration");
      delete mark.dataset.inkRtl;
    }
  }
  last.addEventListener("animationend", finish);
  last.addEventListener("animationcancel", finish);
  // Detached or hidden marks may never receive animation events.
  const fallback = window.setTimeout(finish, 1000);
}
