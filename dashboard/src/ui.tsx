import { type ReactNode, useState } from "react";

export const usd = (value: number) => `$${value.toFixed(value !== 0 && value < 0.1 ? 4 : 2)}`;
export const when = (iso: string) => {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString("en-GB", today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
export const words = (key: string) => {
  const text = key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};
export const isUrdu = (text: string) => /[\u0600-\u06ff]/.test(text);

export function Page({ title, intro, action, children }: { title: string; intro?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <main className="page">
      <div className="page-head">
        <div><h1>{title}</h1>{intro && <p className="intro">{intro}</p>}</div>
        {action}
      </div>
      {children}
    </main>
  );
}

export function Loading({ error }: { error: string }) {
  return error ? <p className="notice bad" role="alert">{error}</p> : <p className="muted">Loading</p>;
}

export function Tag({ tone = "", children }: { tone?: "" | "good" | "wait" | "bad"; children: ReactNode }) {
  return <span className={`tag ${tone}`}>{children}</span>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** A button that shows its own progress and failure, so every action gives an answer. */
export function Action({ run, children, className = "" }: { run: () => Promise<unknown>; children: ReactNode; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <span className="action">
      <button type="button" className={className} disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        try { await run(); } catch (e) { setError((e as Error).message); }
        setBusy(false);
      }}>{children}</button>
      {error && <span className="action-error" role="alert">{error}</span>}
    </span>
  );
}

/** Collects named inputs and submits them. */
export function Form({ submit, label, children, onCancel }: { submit: (values: Record<string, string>) => Promise<unknown>; label: string; children: ReactNode; onCancel?: () => void }) {
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  return (
    <form className="form" onChange={() => state.done && setState({})} onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      setState({ busy: true });
      try {
        await submit(Object.fromEntries(new FormData(form)) as Record<string, string>);
        setState({ done: true });
      } catch (e) { setState({ error: (e as Error).message }); }
    }}>
      {children}
      <div className="row">
        <button className="primary" disabled={state.busy}>{label}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        {state.done && <span className="saved" role="status">Saved</span>}
        {state.error && <span className="action-error" role="alert">{state.error}</span>}
      </div>
    </form>
  );
}
