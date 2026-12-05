import { UPDATE_PRIVACY_NOTE } from "../lib/updates";

interface UpdateQuestionProps {
  visible: boolean;
  onAnswer: (turnOn: boolean) => void;
}

export function UpdateQuestion({ visible, onAnswer }: UpdateQuestionProps) {
  if (!visible) return null;
  return (
    <div role="region" aria-label="Updates" className="print-hide fixed bottom-4 right-4 z-40 max-w-sm rounded-surface surface-raised p-4">
      <p className="text-sm font-semibold text-text-primary mb-1">Download updates automatically?</p>
      <p className="text-sm text-text-secondary mb-3">Bindars checks about once a day and downloads new versions automatically. You choose when to restart and install. {UPDATE_PRIVACY_NOTE} You can change this later in the Bindars menu.</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => onAnswer(false)} className="px-3 py-1.5 rounded-control text-sm text-text-secondary hover:bg-bg-hover transition-colors duration-120">No Thanks</button>
        <button type="button" onClick={() => onAnswer(true)} className="px-3 py-1.5 rounded-control text-sm text-text-primary border border-border hover:bg-bg-hover transition-colors duration-120">Turn On</button>
      </div>
    </div>
  );
}
