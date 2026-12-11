import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { Workspace } from "./types";

type WorkspacePageHeadingProps = {
  workspace: Workspace | null;
  workspaces: Workspace[];
  selectWorkspace: (id: string) => void;
  eyebrow: string;
  title: string;
  subtitle: string;
  action?: ReactNode;
};

export function WorkspacePageHeading({
  workspace,
  workspaces,
  selectWorkspace,
  eyebrow,
  title,
  subtitle,
  action,
}: WorkspacePageHeadingProps) {
  return (
    <div className="page-heading workspace-page-heading">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}<span className="heading-period">.</span></h1>
        <p className="page-subtitle">{subtitle}</p>
        {workspace && workspaces.length > 1 && (
          <label className="workspace-select-label">
            <span>Workspace</span>
            <span className="workspace-select-wrap">
              <select value={workspace.id} onChange={(event) => selectWorkspace(event.target.value)} aria-label="Select business workspace">
                {workspaces.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          </label>
        )}
      </div>
      {action}
    </div>
  );
}
