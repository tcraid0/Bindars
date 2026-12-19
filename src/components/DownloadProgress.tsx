// The adjoining text already reports progress to assistive technology.
export function DownloadProgress({ percent }: { percent: number | null }) {
  return (
    <span className="download-progress" aria-hidden="true">
      <span style={percent === null ? undefined : { transform: `scaleX(${percent / 100})` }}
        data-indeterminate={percent === null} />
    </span>
  );
}
