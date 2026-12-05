import { replaceOpenableDocumentExtension } from "../lib/openable-files";

export function SidebarDocumentName({ name, title }: { name: string; title?: string | null }) {
  const stem = title || replaceOpenableDocumentExtension(name, "") || name;
  const extension = title ? "" : name.slice(stem.length);
  return (
    <strong className="sidebar-document-name">
      <span>{stem}{extension && <span className="document-ext">{extension}</span>}</span>
      <span aria-hidden="true" data-stem={stem} data-extension={extension} />
    </strong>
  );
}
