// Reusable issue templates (architect feature — common work types).
//
// This module is intentionally PURE and dependency-free: it reads only the
// static template definitions in `issue_templates.json` and has no DB or I/O.
// That makes it trivially unit-testable and safe to import from both the
// issue-tracker backend and the web create-issue UI.

import templateDefs from "./issue_templates.json";

/** Issue severity, matching the board's priority column (contracts schema). */
export type IssuePriority = "low" | "medium" | "high" | "urgent";

/** A reusable shape for a recurring work type (feature / bug / chore / spec). */
export interface IssueTemplate {
  id: string;
  /** Human-readable name shown in the template picker. */
  label: string;
  /** Title skeleton; `{{title}}` is where the operator's one-liner goes. */
  titlePattern: string;
  /** Description skeleton with `{{placeholders}}` for the operator to fill. */
  body: string;
  /** Default priority pre-selected when the template is chosen. */
  priority: IssuePriority;
  /** Optional labels applied alongside the template. */
  labels?: string[];
}

/** The full registry of templates, keyed by id. */
export type IssueTemplates = Record<string, IssueTemplate>;

/** Fields an issue can be pre-filled with when a template is chosen. */
export interface PreFilledIssue {
  title: string;
  description: string;
  priority: IssuePriority;
  labels: string[];
}

const DEFAULT_PRIORITY: IssuePriority = "medium";

/**
 * Interpolate `{{key}}` tokens in `text` using values from `overrides`. A token
 * is substituted only when its key is present in `overrides`; any placeholder
 * that was NOT provided is left verbatim so the skeleton stays visible as a
 * fill-in hint for the operator. Whitespace inside the braces is tolerated.
 */
function interpolate(
  text: string,
  overrides: Record<string, string | undefined>,
): string {
  return text.replace(
    /\{\{\s*([\w.-]+)\s*\}\}/g,
    (match, key: string) =>
      Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] != null
        ? String(overrides[key])
        : match,
  );
}

/**
 * Resolve a template id into pre-filled issue fields, interpolating any provided
 * placeholder overrides. An unknown or empty id (or a template missing its body)
 * falls back to a blank issue so callers can always trust the shape.
 */
export function applyTemplate(
  id: string | null | undefined,
  overrides: Record<string, string | undefined> = {},
): PreFilledIssue {
  const blank: PreFilledIssue = {
    title: "",
    description: "",
    priority: DEFAULT_PRIORITY,
    labels: [],
  };
  if (!id) return blank;
  const tpl = (templateDefs as IssueTemplates)[id];
  if (!tpl) return blank;
  return {
    title: interpolate(tpl.titlePattern, overrides),
    description: interpolate(tpl.body ?? "", overrides),
    priority: (tpl.priority as IssuePriority) || DEFAULT_PRIORITY,
    labels: Array.isArray(tpl.labels) ? [...tpl.labels] : [],
  };
}

/** All registered template ids, in definition order (for the picker). */
export function templateIds(): string[] {
  return Object.keys(templateDefs as IssueTemplates);
}

/** The full list of templates for rendering a picker. */
export function listTemplates(): IssueTemplate[] {
  return Object.values(templateDefs as IssueTemplates);
}
