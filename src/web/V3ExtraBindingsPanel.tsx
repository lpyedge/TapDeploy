import { Disclosure } from "./Disclosure.js";
import type { ExtraBindingRow } from "./extra-binding-choices.js";

export interface V3ExtraBindingsPanelProps {
  rows: readonly ExtraBindingRow[];
  mode: "install" | "upgrade";
  loading: boolean;
  error: string | null;
  onChange: (kind: string, names: string[]) => void;
}

/**
 * Configure step: existing resources of the account the operator may bind to the app's Worker in addition to
 * its own, in a collapsed section. Nothing is created or renamed, and the resources stay usable by every other
 * service. Upgrade: what the Worker is bound to today is listed as bound and stays bound (an upgrade carries those
 * over); only new picks are sent. To unbind one, remove the binding in the Cloudflare dashboard.
 */
export function V3ExtraBindingsPanel({ rows, mode, loading, error, onChange }: V3ExtraBindingsPanelProps) {
  if (rows.length === 0) return null;
  const count = rows.reduce((total, row) => total + row.selected.length, 0);
  const boundCount = rows.reduce((total, row) => total + row.bound.length, 0);
  const problem = rows.some((row) => row.missing.length > 0);
  return (
    <Disclosure testId="v3-extra-bindings" title="Additional resources (optional)" summary={count > 0 ? `${count} to add` : boundCount > 0 ? `${boundCount} bound today` : "none"} forceOpen={problem}>
      <p className="meta">
        {mode === "upgrade"
          ? "Resources already bound to the app stay bound (to unbind one, remove its binding in the Cloudflare dashboard). Tick others to add them."
          : "Existing resources of your account the app may use as well. They are only bound: nothing is created or changed, and other services keep using them."}
      </p>
      {loading && <p className="meta" role="status">Reading your account…</p>}
      {error && <p className="meta" data-testid="v3-extra-bindings-error">Could not read your account ({error}).</p>}
      {rows.map((row) => (
        <fieldset key={row.kind} className="name-rows" data-testid={`v3-extra-${row.kind}`}>
          <legend>{row.label} <span className="meta">(up to {row.max})</span></legend>
          {row.bound.map((name) => (
            <label key={`bound-${name}`} className="name-row">
              <input type="checkbox" checked disabled data-testid={`v3-extra-${row.kind}-bound-${name}`} /> {name} <span className="meta">(bound today)</span>
            </label>
          ))}
          {row.options.length === 0 && row.bound.length === 0 && !loading && <p className="meta">None in your account.</p>}
          {row.options.map((name) => {
            const checked = row.selected.includes(name);
            return (
              <label key={name} className="name-row">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && row.selected.length + row.bound.length >= row.max}
                  onChange={(event) => onChange(row.kind, event.target.checked ? [...row.selected, name] : row.selected.filter((item) => item !== name))}
                  data-testid={`v3-extra-${row.kind}-${name}`}
                />{" "}
                {name}
              </label>
            );
          })}
          {row.missing.map((name) => <p key={name} className="error name-note">{name} is not in your account any more: untick it.</p>)}
        </fieldset>
      ))}
    </Disclosure>
  );
}
