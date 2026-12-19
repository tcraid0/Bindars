import { Fragment, memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { UpdatePhase, UpdateReport } from "../hooks/useUpdates";
import { DownloadProgress } from "./DownloadProgress";
import { UPDATE_PRIVACY_NOTE } from "../lib/updates";

export interface UpdateLineUpdates {
  supported: boolean;
  phase: UpdatePhase;
  problem: string | null;
  justUpdated: string | null;
  checkNow: (report: UpdateReport) => void;
  restart: () => void;
  retryDownload: () => void;
  openDownloadPage: () => void;
  /** Ask once, from a later launch on, whether to download updates automatically. */
  askAutomatic?: boolean;
  answerAutomatic?: (turnOn: boolean) => void;
}

interface UpdateLineProps {
  /** The running version, shown before any check has answered. */
  version: string;
  /** Left out where Bindars cannot update itself. */
  updates?: UpdateLineUpdates;
  firstRun: boolean;
}

const UPDATE_ICON = "M20 12a8 8 0 1 1-2.34-5.66L20 8.5M20 4v4.5h-4.5";
const LINK = "text-accent-text hover:underline rounded-control px-1";

function checkButton(onClick: () => void) {
  return (
    <button type="button" onClick={onClick} aria-label="Check for Updates" title="Check for Updates"
      className="update-check inline-flex items-center gap-1 min-h-6 px-1.5 rounded-control text-accent-text hover:bg-bg-hover transition-colors duration-120">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={UPDATE_ICON} />
      </svg>
      Check for Updates
    </button>
  );
}

function linkButton(label: string, onClick: () => void) {
  return <button type="button" onClick={onClick} className={LINK}>{label}</button>;
}

const dot = <span aria-hidden="true">·</span>;

function lineText(updates: UpdateLineUpdates, version: string): ReactNode {
  const { phase } = updates;
  switch (phase.kind) {
    case "idle":
      return updates.problem
        ? `Bindars ${version} · Couldn't check for updates.`
        : `Bindars ${version}`;
    case "checking":
      return `Bindars ${version} · Checking…`;
    case "up-to-date":
      return (
        <>
          {`Bindars ${phase.current} · `}
          <span aria-hidden="true">✓</span>
          {" Up to date"}
        </>
      );
    case "downloading":
      return (
        <>
          {`Bindars ${phase.current} · `}
          <span className="relative inline-block">
            {`Downloading ${phase.version}…`}{phase.percent === null ? "" : ` ${phase.percent}%`}
            <DownloadProgress percent={phase.percent} />
          </span>
        </>
      );
    case "ready":
      return `Bindars ${phase.version} is ready`;
    case "available":
      return phase.installable
        ? `Bindars ${phase.version} is available`
        : `Bindars ${phase.version} is available · Move Bindars to Applications to update.`;
  }
}

// The one-time choice sits under the version it is about, in Home's own flow,
// so it never covers a document and is reached with Tab like any other control.
function AutomaticQuestion({ firstRun, onAnswer }: { firstRun: boolean; onAnswer: (turnOn: boolean) => void }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <div role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-detail`}
      className={`update-question max-w-md text-xs text-text-muted mt-2 ${firstRun ? "mx-auto text-center" : "px-3"}`}>
      <p id={`${id}-title`} className="text-text-secondary font-medium">Download updates automatically?</p>
      <p id={`${id}-detail`} className="mt-0.5">
        Bindars checks GitHub about once a day. You choose when to restart.
      </p>
      <div className={`flex gap-1 mt-1 ${firstRun ? "justify-center" : "-ml-1"}`}>
        <button type="button" onClick={() => onAnswer(true)} className={LINK}>Turn On</button>
        {dot}
        <button type="button" onClick={() => onAnswer(false)} className={LINK}>No Thanks</button>
        {dot}
        <button type="button" aria-expanded={expanded} aria-controls={`${id}-more`}
          onClick={() => setExpanded(value => !value)} className={LINK}>
          {expanded ? "Show less" : "Learn more"}
        </button>
      </div>
      <p id={`${id}-more`} hidden={!expanded} className="mt-1">
        {UPDATE_PRIVACY_NOTE} You can change this later in the Bindars menu.
      </p>
    </div>
  );
}

function UpdateLineComponent({ version, updates, firstRun }: UpdateLineProps) {
  const lineRef = useRef<HTMLDivElement>(null);
  const answered = useRef(false);
  const asking = !!updates?.supported && !!updates.askAutomatic && !!updates.answerAutomatic;
  // Answering removes the question's buttons; keep focus on the version line.
  useEffect(() => {
    if (asking || !answered.current) return;
    answered.current = false;
    if (document.activeElement === document.body || !document.activeElement?.isConnected) {
      lineRef.current?.querySelector<HTMLElement>("button")?.focus();
    }
  }, [asking]);
  const lineClass = `flex flex-wrap items-center gap-1 min-h-6 text-xs text-text-muted ${firstRun ? "justify-center mt-2" : "mt-8 px-3"}`;
  if (!updates || !updates.supported) {
    return <div className={lineClass}><span>Bindars {version}</span></div>;
  }
  const { justUpdated, checkNow, restart, retryDownload, openDownloadPage } = updates;
  const check = () => checkNow("inline");
  // A finished update leads with its greeting until the next check begins.
  const greeted = !updates.problem && (updates.phase.kind === "idle" || updates.phase.kind === "up-to-date") && justUpdated !== null;
  const text = greeted ? `Updated to Bindars ${justUpdated}` : lineText(updates, version);
  const actions: ReactNode[] = [];
  if (greeted) {
    actions.push(dot, linkButton("What’s New", openDownloadPage), dot, checkButton(check));
  } else {
    switch (updates.phase.kind) {
      case "idle":
        actions.push(
          updates.problem ? linkButton("Try Again", check) : checkButton(check),
        );
        break;
      case "ready":
        actions.push(dot, linkButton("Restart to Update", restart), dot, linkButton("What’s New", openDownloadPage));
        break;
      case "available":
        if (updates.phase.installable) {
          actions.push(dot, linkButton("Download Again", retryDownload), dot, linkButton("What’s New", openDownloadPage));
        } else {
          actions.push(linkButton("What’s New", openDownloadPage));
        }
        break;
    }
  }
  const answer = (turnOn: boolean) => {
    answered.current = true;
    updates.answerAutomatic?.(turnOn);
  };
  const line = (
    <div ref={lineRef} className={lineClass}>
      <span role="status">{text}</span>
      {actions.map((action, index) => <Fragment key={index}>{action}</Fragment>)}
    </div>
  );
  if (!asking) return line;
  return (
    <>
      {line}
      <AutomaticQuestion firstRun={firstRun} onAnswer={answer} />
    </>
  );
}

export const UpdateLine = memo(UpdateLineComponent);
