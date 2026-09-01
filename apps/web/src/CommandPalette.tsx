import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { runHighlighted, searchCommands, stepHighlight, type Command } from "./commandPalette.js";

// Issue #360: command palette (Ctrl/Cmd-K). A modal overlay that lets the
// operator type to filter the command registry and run a highlighted command
// with Enter — a single launcher to run quick actions and jump across the app
// without reaching for the mouse. Complementary to (not a replacement for)
// global search and the board's focused-card shortcuts.
//
// Accessible: ARIA listbox/option semantics, a focus trap that keeps Tab inside
// the dialog, and Esc to dismiss. Focus is returned to the trigger on close by
// the parent (App.tsx) — it passes an `onClose` that restores focus to the
// "⌘K Commands" button after the modal unmounts.
const DEBOUNCE_MS = 150;

// Focus trap: keep Tab/Shift+Tab cycling within the dialog's focusable elements.
const FOCUSABLE = 'button, input, [tabindex]:not([tabindex="-1"])';
function focusablesIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled"));
}

export function CommandPalette({
  open,
  commands,
  onClose,
  onRun,
}: {
  open: boolean;
  commands: Command[];
  onClose: () => void;
  onRun: (command: Command) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Command[]>([]);
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset state each time the palette opens, and focus the input.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlight(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  // Debounced searchCommands filtering against the command registry.
  useEffect(() => {
    if (!open) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setResults(searchCommands(query, commands));
      setHighlight(0);
    }, DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [query, commands, open]);

  const run = useCallback((command: Command) => {
    onRun(command);
    onClose();
  }, [onRun, onClose]);

  // Keyboard handling: up/down move the highlight, Enter runs it, Esc dismisses.
  // Tab is trapped inside the dialog (focus trap). Only active while open.
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => stepHighlight(h, 1, results.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => stepHighlight(h, -1, results.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const cmd = runHighlighted(results, highlight);
      if (cmd) run(cmd);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      // Focus trap: cycle within the dialog's focusable elements.
      const container = dialogRef.current;
      if (!container) return;
      const els = focusablesIn(container);
      if (els.length === 0) { e.preventDefault(); return; }
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !container.contains(active)) { e.preventDefault(); last.focus(); }
      } else {
        if (active === last || !container.contains(active)) { e.preventDefault(); first.focus(); }
      }
    }
  }, [results, highlight, run, onClose]);

  if (!open) return null;

  const empty = query.trim() && results.length === 0;

  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "flex-start", justifyContent: "center", zIndex: 1200, padding: "12vh 16px 16px" }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        style={{ width: "100%", maxWidth: 560, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 12, boxShadow: "0 20px 60px rgba(0,0,0,0.3)", overflow: "hidden" }}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Type a command…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-listbox"
          aria-activedescendant={results[highlight] ? "command-option-" + results[highlight].id : undefined}
          style={{ width: "100%", boxSizing: "border-box", padding: "14px 16px", border: "none", borderBottom: "1px solid var(--border)", outline: "none", background: "transparent", color: "var(--text)", fontSize: 15 }}
        />
        <div id="command-palette-listbox" role="listbox" aria-label="Commands" style={{ maxHeight: 320, overflowY: "auto", padding: 6 }}>
          {empty ? (
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 8 }}>No commands match “{query.trim()}”.</p>
          ) : results.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 8 }}>Type to filter commands…</p>
          ) : (
            results.map((cmd, i) => {
              const selected = i === highlight;
              return (
                <div
                  key={cmd.id}
                  id={"command-option-" + cmd.id}
                  role="option"
                  aria-selected={selected}
                  onClick={() => run(cmd)}
                  onMouseEnter={() => setHighlight(i)}
                  style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: "9px 10px", borderRadius: 8, cursor: "pointer",
                    background: selected ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: 14 }}>{cmd.title}</span>
                  <span style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5 }}>{cmd.group}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
