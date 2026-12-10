import { Disclosure } from "./Disclosure.js";
import type { ExtraBindingRow, ExtraDraft } from "./extra-binding-choices.js";

export interface V3ExtraBindingsPanelProps {
  rows: readonly ExtraBindingRow[];
  mode: "install" | "upgrade";
  loading: boolean;
  error: string | null;
  onChange: (kind: string, choices: ExtraDraft[]) => void;
}

export function V3ExtraBindingsPanel({ rows, mode, loading, error, onChange }: V3ExtraBindingsPanelProps) {
  if (rows.length === 0) return null;
  const count = rows.reduce((total, row) => total + row.selected.length, 0);
  const boundCount = rows.reduce((total, row) => total + row.bound.length, 0);
  return (
    <Disclosure testId="v3-extra-bindings" title="Additional resources (optional)" summary={count > 0 ? `${count} to add` : boundCount > 0 ? `${boundCount} bound today` : "none"} forceOpen={rows.some((row) => row.missing.length > 0)}>
      <p className="meta">{mode === "upgrade" ? "Existing bindings stay bound. Add another resource below." : "Select an existing resource or create a new one. Existing resources are not changed."}</p>
      {loading && <p className="meta" role="status">Reading your account…</p>}
      {error && <p className="meta" data-testid="v3-extra-bindings-error">Could not read your account ({error}).</p>}
      {rows.map((row) => (
        <fieldset key={row.kind} className="name-rows" data-testid={`v3-extra-${row.kind}`}>
          <legend>{row.label}</legend>
          {row.bound.map((name) => <p key={name} className="meta">{name} (bound today)</p>)}
          {row.selected.map((choice, index) => {
            const update = (patch: Partial<ExtraDraft>) => onChange(row.kind, row.selected.map((item, i) => i === index ? { ...item, ...patch } : item));
            const id = `extra-${row.kind}-${index}`;
            return <div key={id} className="name-row">
              <label htmlFor={`${id}-mode`}>Resource {index + 1}</label>
              <select id={`${id}-mode`} value={choice.mode} onChange={(event) => update({ mode: event.target.value as ExtraDraft["mode"], name: "" })}>
                <option value="existing">Select existing</option><option value="create">Create new</option>
              </select>
              {choice.mode === "existing" ? <label>Existing resource
                <select value={choice.name} onChange={(event) => update({ name: event.target.value })}>
                  <option value="">Choose a resource</option>
                  {row.options.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label> : <label>New resource name<input value={choice.name} onChange={(event) => update({ name: event.target.value })} /></label>}
              {row.kind === "vectorize" && choice.mode === "create" && <>
                <label>Dimensions<input type="number" min={1} max={1536} value={choice.dimensions} onChange={(event) => update({ dimensions: event.target.value })} /></label>
                <label>Metric<select value={choice.metric} onChange={(event) => update({ metric: event.target.value as ExtraDraft["metric"] })}><option value="cosine">Cosine</option><option value="euclidean">Euclidean</option><option value="dot-product">Dot product</option></select></label>
              </>}
              <button type="button" onClick={() => onChange(row.kind, row.selected.filter((_, i) => i !== index))} aria-label={`Remove ${row.label} resource ${index + 1}`}>Remove</button>
            </div>;
          })}
          {row.missing.map((message, index) => <p key={`${index}-${message}`} className="error name-note">{message}</p>)}
          <button type="button" onClick={() => onChange(row.kind, [...row.selected, { mode: "existing", name: "", dimensions: "", metric: "cosine" }])}>Add {row.label}</button>
        </fieldset>
      ))}
    </Disclosure>
  );
}
