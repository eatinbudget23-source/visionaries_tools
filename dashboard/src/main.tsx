import "@fontsource-variable/hanken-grotesk/wght.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, ApiError, getToken, type Overview, signIn, signOut, type Staff, useApi } from "./api.ts";
import { Account } from "./pages/Account.tsx";
import { Agent, NewAgent } from "./pages/Agent.tsx";
import { Clients } from "./pages/Clients.tsx";
import { Home } from "./pages/Home.tsx";
import { alertsSaved, useAlerts } from "./alerts.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Integrations } from "./pages/Integrations.tsx";
import { Knowledge } from "./pages/Knowledge.tsx";
import { Leads } from "./pages/Leads.tsx";
import { Setup, SetUpClient } from "./pages/Setup.tsx";
import { Share } from "./pages/Share.tsx";
import { System } from "./pages/System.tsx";
import { Team } from "./pages/Team.tsx";
import { Tickets } from "./pages/Tickets.tsx";
import { Usage } from "./pages/Usage.tsx";
import "./style.css";
import { Field, Form, Loading } from "./ui.tsx";

export interface PageProps {
  business: string;
  /** Runs the whole platform. */
  admin: boolean;
  /** May change this agent's own settings. Always true for an admin. */
  manager: boolean;
  refresh: () => void;
  /** The last part of the address, such as one chat. */
  item?: string;
}

const PAGES = {
  setup: ["Setup guide", Setup], inbox: ["Inbox", Inbox], tickets: ["Tickets", Tickets], leads: ["Leads", Leads], knowledge: ["Knowledge", Knowledge], share: ["Demo and website chat", Share],
  usage: ["Analytics and cost", Usage], agent: ["Agent settings", Agent], integrations: ["WhatsApp", Integrations], team: ["Team", Team],
} as const;
const MANAGERS_ONLY = ["integrations", "team"];

function useRoute(): string[] {
  const read = () => location.hash.slice(2).split("/").filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const update = () => setRoute(read());
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return route;
}

function App({ staff, leave }: { staff: Staff; leave: () => void }) {
  const [first, second, third] = useRoute();
  const [background, setBackground] = useState(alertsSaved);
  const { data, error, reload } = useApi<Overview>("/overview", 20_000, background);
  const alerts = useAlerts(data?.businesses.reduce((sum, b) => sum + b.open_requests, 0));
  const admin = staff.role === "admin";
  const businesses = data?.businesses ?? [];
  const business = businesses.find((b) => b.id === first);
  const page = business && second && second in PAGES ? (second as keyof typeof PAGES) : "inbox";
  const manager = admin || business?.level === "manager";
  const View = PAGES[page][1];
  const waiting = businesses.reduce((sum, b) => sum + b.waiting, 0);
  useEffect(() => { document.title = `${waiting ? `(${waiting}) ` : ""}Visionaries AI Studio`; }, [waiting]);

  return (
    <div className="app">
      <nav className="side" aria-label="Main">
        <div className="brand">Visionaries AI Studio</div>
        <a href="#/" aria-current={!first ? "page" : undefined}>Overview {waiting > 0 && <span className="count" title="Waiting for a person">{waiting}</span>}</a>
        {admin && <a href="#/clients" aria-current={first === "clients" ? "page" : undefined}>Clients and plans</a>}
        {admin && <a href="#/system" aria-current={first === "system" ? "page" : undefined}>System health</a>}
        <label>Agent
          <select value={business?.id ?? ""} onChange={(e) => { location.hash = e.target.value ? `/${e.target.value}/${page}` : "/"; }}>
            <option value="">Choose an agent</option>
            {businesses.map((b) => <option key={b.id} value={b.id}>{b.client === b.name ? b.name : `${b.name}, ${b.client}`}</option>)}
          </select>
        </label>
        {business && Object.entries(PAGES).filter(([key]) => manager || !MANAGERS_ONLY.includes(key)).map(([key, [label]]) => (
          <a key={key} href={`#/${business.id}/${key}`} aria-current={page === key ? "page" : undefined}>
            {label}{key === "tickets" && business.open_requests > 0 && <span className="count" title="Not resolved">{business.open_requests}</span>}
            {key === "integrations" && business.whatsapp_problems > 0 && <span className="count" title="Needs attention">!</span>}
          </a>
        ))}
        <div className="foot"><button aria-pressed={alerts.on} onClick={async () => { await alerts.toggle(); setBackground(alertsSaved()); }}>{alerts.on ? "Turn off alerts" : "Turn on sound and pop-up alerts"}</button><br />{staff.email}<br /><a href="#/account">Change password</a><button onClick={async () => { await signOut(); leave(); }}>Sign out</button></div>
      </nav>
      {!data ? <main className="page"><Loading error={error} /></main>
        : first === "new" && admin ? <NewAgent done={async (id) => { await reload(); location.hash = `/${id}/agent`; }} />
        : first === "new-client" && admin ? <SetUpClient refresh={reload} />
        : first === "clients" && admin ? <Clients refresh={reload} />
        : first === "system" && admin ? <System />
        : first === "account" ? <Account />
        : business ? <View key={`${business.id}-${page}`} business={business.id} admin={admin} manager={manager} refresh={reload} item={third} />
        : <Home overview={data} admin={admin} />}
    </div>
  );
}

function Login({ enter, problem }: { enter: () => Promise<void>; problem: string }) {
  return (
    <div className="login">
      <div className="sheet">
        <h1>Visionaries AI Studio</h1>
        {problem && <p className="notice bad" role="alert">{problem}</p>}
        <Form label="Sign in" submit={async ({ email, password }) => { await signIn(email, password); await enter(); }}>
          <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
          <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
        </Form>
      </div>
    </div>
  );
}

function Root() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [problem, setProblem] = useState("");
  const enter = async () => {
    setProblem("");
    if (!(await getToken())) return setStaff(null);
    try {
      setStaff(await api<Staff>("GET", "/me"));
    } catch (error) {
      if (error instanceof ApiError && [401, 403].includes(error.status)) await signOut();
      setProblem((error as Error).message);
      setStaff(null);
    }
  };
  useEffect(() => void enter(), []);
  if (staff === undefined) return null;
  return staff ? <App staff={staff} leave={() => setStaff(null)} /> : <Login enter={enter} problem={problem} />;
}

createRoot(document.getElementById("root")!).render(<Root />);
