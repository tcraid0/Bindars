import { replaceOpenableDocumentExtension } from "../lib/openable-files";

/** A document's name in a Sidebar row, with its ending (".md", ".fountain") drawn
    quieter. The empty second span holds the same name in attributes: app.css
    draws it unseen at the other weight, so the row is already tall enough for
    the heavier name it gets when its document is open. The text itself stays
    whole and single, for copying and screen readers. */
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
