import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import "./App.css";
import LocationPicker from "./LocationPicker";

type Evidence = { id: string; secureUrl: string; resourceType: "image" | "video"; format?: string; width?: number | null; height?: number | null; duration?: number | null; caption?: string };
type Report = { id: string; description: string; reporter: string; createdAt: string; hazardId: string; evidence?: Evidence[] };
type Facility = { id?: string; name: string; kind: string; meters?: number; recordedDistanceMeters?: number | null };
type Hazard = { id: string; title: string; type: string; status: string; reportCount: number; affectedPlaces: string[]; facilities: Facility[]; reason: string };
type Overview = { stats: { openHazards: number; reports: number; connectedFacilities: number }; hazards: Hazard[]; reports: Report[] };
type Candidate = { reportId: string; description: string; reporter: string; createdAt: string; hazardId: string; hazardTitle: string; distanceMeters: number; reasons: string[] };
type ImpactNode = { id: string; label: string; name: string; kind?: string };
type ImpactEdge = { id: string; from: string; to: string; type: string; recordedDistanceMeters?: number };
type Impact = {
  hazard: { id: string; title: string; type: string; status: string };
  reportCount: number;
  summary: string;
  indicators: { affectedPlaceCount: number; affectedRoadCount: number; nearbyFacilityCount: number; nearbySchoolOrClinicCount: number; nearestFacilityMeters: number | null };
  graph: { nodes: ImpactNode[]; edges: ImpactEdge[] };
  location: ImpactNode | null;
  affectedPlaces: Array<ImpactNode & { nearbyFacilities: Facility[] }>;
  nearbyFacilities: Facility[];
};
type HistoryEvent = { id: string; type: string; summary: string; actor: string; at: string };
type PositionedNode = ImpactNode & { x: number; y: number };
type AgentResult = {
  hazard: { id: string; title: string; status: string };
  answer: string;
  intent: string;
  grounding: string;
  agentMode: "local";
  sources: Array<{ id: string; kind: string; label: string; relationshipPath: string; detail: string }>;
  steps: Array<{ tool: string; purpose: string; cypher: string; rowsReturned: number }>;
};

const API = "";
const statuses = ["open", "acknowledged", "in_progress", "resolved"];
const cloudinaryCloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME?.trim();
const cloudinaryUploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET?.trim();
const cloudinaryReady = Boolean(cloudinaryCloudName && cloudinaryUploadPreset);
type CloudinaryResult = { public_id: string; secure_url: string; resource_type: "image" | "video"; format?: string; width?: number; height?: number; duration?: number };

async function uploadToCloudinary(file: File): Promise<CloudinaryResult> {
  if (!cloudinaryCloudName || !cloudinaryUploadPreset) throw new Error("Cloudinary is not configured.");
  const resourceType = file.type.startsWith("video/") ? "video" : "image";
  const form = new FormData();
  form.append("file", file);
  form.append("upload_preset", cloudinaryUploadPreset);
  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinaryCloudName)}/${resourceType}/upload`, { method: "POST", body: form });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? "Cloudinary rejected the upload.");
  return result as CloudinaryResult;
}

function optimizedCloudinaryUrl(url: string, resourceType: "image" | "video") {
  const transformation = resourceType === "video" ? "q_auto:good,vc_auto,w_1200,c_limit" : "f_auto,q_auto,w_1200,c_limit";
  return url.replace("/upload/", `/upload/${transformation}/`);
}

function App() {
  const [data, setData] = useState<Overview | null>(null);
  const [selectedHazardId, setSelectedHazardId] = useState("");
  const [impact, setImpact] = useState<Impact | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [description, setDescription] = useState("");
  const [reporter, setReporter] = useState("Demo resident");
  const [latitude, setLatitude] = useState("-1.2214");
  const [longitude, setLongitude] = useState("36.8612");
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const [locationMapOpen, setLocationMapOpen] = useState(false);
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [evidencePreviewUrl, setEvidencePreviewUrl] = useState("");
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [evidenceCaption, setEvidenceCaption] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [selectedMatch, setSelectedMatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [statusChoice, setStatusChoice] = useState("");
  const [agentQuestion, setAgentQuestion] = useState("Which facilities are near this incident, and what reports support the connection?");
  const [agentResult, setAgentResult] = useState<AgentResult | null>(null);
  const [agentError, setAgentError] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);

  useEffect(() => {
    if (!evidenceFile) {
      setEvidencePreviewUrl("");
      return;
    }
    const previewUrl = URL.createObjectURL(evidenceFile);
    setEvidencePreviewUrl(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [evidenceFile]);

  function useMyLocation() {
    if (!navigator.geolocation) {
      setLocationMessage("This browser cannot provide your location. Enter coordinates manually instead.");
      return;
    }
    if (!window.isSecureContext) {
      setLocationMessage("Location access needs a secure page (HTTPS or localhost). Enter coordinates manually instead.");
      return;
    }

    setLocationBusy(true);
    setLocationMessage("");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const nextLatitude = coords.latitude.toFixed(6);
        const nextLongitude = coords.longitude.toFixed(6);
        setLatitude(nextLatitude);
        setLongitude(nextLongitude);
        setCandidates(null);
        setSelectedMatch("");
        setLocationMapOpen(true);
        setLocationMessage(`Location added (${nextLatitude}, ${nextLongitude}). Review it before continuing.`);
        setLocationBusy(false);
      },
      (error) => {
        const message = error.code === error.PERMISSION_DENIED
          ? "Location access was denied. Allow it in your browser or enter coordinates manually."
          : error.code === error.POSITION_UNAVAILABLE
            ? "Your location is unavailable right now. Try again or enter coordinates manually."
            : "Finding your location timed out. Try again or enter coordinates manually.";
        setLocationMessage(message);
        setLocationBusy(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
  }

  const hazard = data?.hazards.find((item) => item.id === selectedHazardId) ?? data?.hazards[0] ?? null;
  const reports = useMemo(() => data?.reports.filter((report) => report.hazardId === hazard?.id) ?? [], [data, hazard?.id]);
  const selectedCandidate = candidates?.find((candidate) => candidate.reportId === selectedMatch) ?? null;

  async function refresh() {
    try {
      const response = await fetch(`${API}/api/overview`);
      if (!response.ok) throw new Error("Could not load the Relate graph.");
      const overview: Overview = await response.json();
      setData(overview);
      setSelectedHazardId((current) => current && overview.hazards.some((item) => item.id === current) ? current : overview.hazards[0]?.id ?? "");
      setError("");
    } catch {
      setError("Start the API to load the persistent Relate graph.");
    }
  }

  useEffect(() => { void refresh(); }, []);

  useEffect(() => {
    if (!hazard) {
      setImpact(null);
      setHistory([]);
      return;
    }
    setAgentResult(null);
    let active = true;
    setStatusChoice(hazard.status);
    Promise.all([
      fetch(`${API}/api/hazards/${encodeURIComponent(hazard.id)}/impact`).then((response) => response.ok ? response.json() : null),
      fetch(`${API}/api/hazards/${encodeURIComponent(hazard.id)}/history`).then((response) => response.ok ? response.json() : null)
    ]).then(([nextImpact, nextHistory]) => {
      if (!active) return;
      setImpact(nextImpact);
      setHistory(nextHistory?.events ?? []);
    }).catch(() => { if (active) { setImpact(null); setHistory([]); } });
    return () => { active = false; };
  }, [hazard?.id, hazard?.status]);

  const graphNodes = useMemo(() => {
    if (!impact) return [] as PositionedNode[];
    const nodes = impact.graph.nodes;
    const result: PositionedNode[] = [];
    const places = nodes.filter((node) => node.label === "Place");
    const facilities = nodes.filter((node) => node.label === "Facility");
    const hazardNode = nodes.find((node) => node.label === "Hazard");
    if (hazardNode) result.push({ ...hazardNode, x: 390, y: 166 });
    places.forEach((node, index) => {
      const located = impact.graph.edges.some((edge) => edge.type === "LOCATED_AT" && edge.to === node.id);
      result.push({ ...node, x: 585, y: located ? 56 : 166 + index * 76 });
    });
    facilities.forEach((node, index) => {
      const edge = impact.graph.edges.find((item) => item.type === "NEAR" && item.to === node.id);
      const parentPlace = result.find((item) => item.id === edge?.from);
      const sameGroup = edge ? facilities.filter((candidate) => impact.graph.edges.some((item) => item.type === "NEAR" && item.from === edge.from && item.to === candidate.id)) : [];
      const localIndex = sameGroup.findIndex((candidate) => candidate.id === node.id);
      const y = parentPlace ? parentPlace.y + (localIndex - (sameGroup.length - 1) / 2) * 62 : 166 + index * 70;
      result.push({ ...node, x: 735, y: Math.max(42, Math.min(288, y)) });
    });
    return result;
  }, [impact]);

  const graphLines = useMemo(() => {
    if (!impact) return [] as Array<{ key: string; x1: number; y1: number; x2: number; y2: number; type: string }>;
    const positioned = new Map(graphNodes.map((node) => [node.id, node]));
    return impact.graph.edges.flatMap((edge) => {
      const from = positioned.get(edge.from);
      const to = positioned.get(edge.to);
      return from && to ? [{ key: edge.id, x1: from.x, y1: from.y, x2: to.x, y2: to.y, type: edge.type }] : [];
    });
  }, [graphNodes, impact]);

  async function previewMatches(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API}/api/matches/preview`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description, hazardType: "flooding", latitude: Number(latitude), longitude: Number(longitude) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not find related reports.");
      setCandidates(result.candidates ?? []);
      setSelectedMatch("");
      setMessage(result.semanticSearch === "ready" ? "Semantic, text, and location signals are ready." : "Showing the strongest available text and location matches.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not find related reports.");
    } finally {
      setBusy(false);
    }
  }

  async function submitReport() {
    if (!candidates) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API}/api/reports`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description, reporter: reporter || "Community member", hazardType: "flooding", latitude: Number(latitude), longitude: Number(longitude), ...(selectedMatch ? { confirmedMatchReportId: selectedMatch } : { forceNewHazard: true }) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save report.");
      setData(result.overview);
      setSelectedHazardId(result.hazardId);
      let evidenceNote = "";
      if (evidenceFile && cloudinaryReady) {
        try {
          const uploaded = await uploadToCloudinary(evidenceFile);
          const evidenceResponse = await fetch(`${API}/api/reports/${encodeURIComponent(result.reportId)}/evidence`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ publicId: uploaded.public_id, secureUrl: optimizedCloudinaryUrl(uploaded.secure_url, uploaded.resource_type), resourceType: uploaded.resource_type, format: uploaded.format, width: uploaded.width, height: uploaded.height, duration: uploaded.duration, caption: evidenceCaption || evidenceFile.name })
          });
          const evidenceResult = await evidenceResponse.json();
          if (!evidenceResponse.ok) throw new Error(evidenceResult.error ?? "Could not link the evidence to the report.");
          if (evidenceResult.overview) setData(evidenceResult.overview);
          evidenceNote = " Photo/video evidence uploaded and linked.";
        } catch (e) {
          evidenceNote = ` The report was saved, but evidence could not be attached: ${e instanceof Error ? e.message : "upload failed"}`;
        }
      }
      setDescription("");
      setCandidates(null);
      setSelectedMatch("");
      setEvidenceFile(null);
      setEvidenceCaption("");
      setMessage((result.confirmedMatch ? "Report confirmed and connected to the selected incident." : "A separate incident was created in the Relate graph.") + evidenceNote);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not save report.");
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hazard) return;
    setBusy(true);
    try {
      const response = await fetch(`${API}/api/hazards/${encodeURIComponent(hazard.id)}/status`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: statusChoice, actor: "Neighborhood responder", note: "Updated from MtaaSignal response desk." })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not update incident status.");
      setHistory(result.events ?? []);
      setMessage(`Incident marked ${statusChoice.replace("_", " ")}.`);
      await refresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not update incident status.");
    } finally {
      setBusy(false);
    }
  }

  async function askResponderAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hazard) return;
    setAgentBusy(true);
    setAgentError("");
    setAgentResult(null);
    try {
      const response = await fetch(`${API}/api/agent/ask`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hazardId: hazard.id, question: agentQuestion })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The graph agent could not answer this question.");
      setAgentResult(result);
    } catch (e) {
      setAgentError(e instanceof Error ? e.message : "The graph agent could not answer this question.");
    } finally {
      setAgentBusy(false);
    }
  }

  return <div className="site-shell">
    <header className="topbar">
      <a className="brand" href="#top" aria-label="MtaaSignal home">mtaa<span>/</span></a>
      <nav aria-label="Main navigation"><a href="#incidents">incidents</a><a href="#graph">connected context</a><a href="#report">submit a report</a></nav>
      <div className="top-status"><i /> RELATE GRAPH <span>·</span> LOCAL DEMO</div>
    </header>

    <main id="top">
      <section className="hero-block">
        <div className="hero-copy">
          <p className="eyebrow">COMMUNITY SIGNALS, CONNECTED</p>
          <h1>One incident.<br />A clearer picture<span className="accent">.</span></h1>
          <p className="hero-intro">MtaaSignal connects neighborhood reports to hazards, affected roads, and nearby community facilities—so responders can see the context behind each alert.</p>
          <div className="hero-actions"><a className="button button-light" href="#incidents">Explore incidents <span>↘</span></a><a className="button button-outline" href="#report">Submit a report <span>↗</span></a></div>
        </div>
        <div className="hero-visual" aria-label="A connected incident graph preview">
          <div className="orbit orbit-one"/><div className="orbit orbit-two"/>
          <div className="orbit-node orbit-report">REPORT</div><div className="orbit-node orbit-hazard"><span>!</span> HAZARD</div><div className="orbit-node orbit-road">ROAD</div><div className="orbit-node orbit-school">SCHOOL</div><div className="orbit-node orbit-clinic">CLINIC</div>
          <div className="orbit-link link-a"/><div className="orbit-link link-b"/><div className="orbit-link link-c"/><div className="orbit-link link-d"/>
          <div className="visual-caption"><i/> REPORTS <b>→</b> HAZARDS <b>→</b> PLACES</div>
        </div>
      </section>

      {error && <div className="notice" role="alert">{error}</div>}

      <section className="metric-strip" aria-label="Neighborhood overview">
        <div><span>OPEN HAZARDS</span><strong>{String(data?.stats.openHazards ?? "—").padStart(2, "0")}</strong><small>needs a response</small></div>
        <div><span>COMMUNITY REPORTS</span><strong>{String(data?.stats.reports ?? "—").padStart(2, "0")}</strong><small>linked through Relate</small></div>
        <div><span>CONNECTED FACILITIES</span><strong>{String(data?.stats.connectedFacilities ?? "—").padStart(2, "0")}</strong><small>in the impact picture</small></div>
        <div className="metric-live"><span>GRAPH STORE</span><strong><i/> RELATE</strong><small>persistent local graph</small></div>
      </section>

      <section className="content-section" id="incidents">
        <div className="section-heading"><div><p className="eyebrow">LIVE INCIDENTS <span>/</span> {String(data?.hazards.length ?? 0).padStart(2, "0")}</p><h2>Signals with context.</h2></div><span className="section-index">01 — 03</span></div>
        {data?.hazards.length ? <div className="incident-tabs" role="list" aria-label="Choose an incident">
          {data.hazards.map((item, index) => <button className={`incident-tab ${item.id === hazard?.id ? "selected" : ""}`} key={item.id} onClick={() => setSelectedHazardId(item.id)} type="button"><span>0{index + 1}</span><b>{item.title}</b><small>{item.reportCount} REPORT{item.reportCount === 1 ? "" : "S"}</small></button>)}
        </div> : <div className="empty-state">No hazards yet. Submit a report to start connecting the neighborhood picture.</div>}

        {hazard && <div className="incident-panel" id="graph">
          <div className="impact-main">
            <div className="panel-meta"><span className="type-label"><i/> {hazard.type.toUpperCase()}</span><span className="status-label">{hazard.status.replace("_", " ").toUpperCase()}</span></div>
            <div className="panel-title-row"><div><p className="eyebrow">CONNECTED IMPACT</p><h3>{hazard.title}</h3></div><span className="report-count">{hazard.reportCount.toString().padStart(2, "0")}<small>reports</small></span></div>
            <p className="impact-summary">{impact?.summary ?? hazard.reason}</p>
            <div className="graph-canvas">
              <div className="graph-columns"><span>INCIDENT</span><span>CONNECTED PLACE</span><span>NEARBY FACILITY</span></div>
              <svg className="graph-lines" viewBox="0 0 900 330" preserveAspectRatio="none" aria-hidden="true">{graphLines.map((line) => <line key={line.key} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} className={`edge-${line.type.toLowerCase()}`} />)}{graphNodes.filter((node) => node.label === "Hazard").map((node) => reports.slice(0, 3).map((report, index) => <line key={`report-${report.id}`} x1="112" y1={92 + index * 74} x2={node.x - 56} y2={node.y} className="edge-report" />))}</svg>
              <div className="graph-node-stack reports-stack">{reports.slice(0, 3).map((report, index) => <div className="graph-node report-node" key={report.id} style={{ top: `${22 + index * 74}px` }}><i>R</i><span><b>REPORT 0{index + 1}</b><small>{report.reporter}</small></span></div>)}</div>
              {graphNodes.map((node) => <div className={`graph-node graph-entity ${node.label.toLowerCase()}-node`} key={node.id} style={{ left: `${node.x / 9}%`, top: `${node.y / 3.3}%` }} title={`${node.label}: ${node.name}`}><i>{node.label === "Hazard" ? "!" : node.label === "Facility" ? (node.kind === "clinic" ? "+" : "⌂") : "↗"}</i><span><b>{node.label.toUpperCase()}</b><small>{node.name}</small></span></div>)}
              {!impact && <div className="graph-loading">Loading connected graph…</div>}
              <div className="graph-legend"><span><i className="key-report"/> REPORT</span><span><i className="key-hazard"/> HAZARD</span><span><i className="key-place"/> PLACE</span><span><i className="key-facility"/> FACILITY</span></div>
            </div>
            <div className="impact-facts"><div><b>{impact?.indicators.affectedRoadCount ?? 0}</b><span>AFFECTED ROADS</span></div><div><b>{impact?.indicators.nearbyFacilityCount ?? hazard.facilities.length}</b><span>NEARBY FACILITIES</span></div><div><b>{impact?.indicators.nearbySchoolOrClinicCount ?? 0}</b><span>SCHOOLS / CLINICS</span></div></div>
          </div>

          <aside className="context-rail">
            <div className="rail-section"><p className="eyebrow">WHY IT MATTERS</p><h4>Follow the connections.</h4><p className="rail-copy">These are graph relationships recorded in Relate. They show potential proximity and impact for a responder to review.</p></div>
            <div className="rail-section"><p className="eyebrow">NEARBY FACILITIES <span>/ {String(impact?.nearbyFacilities.length ?? hazard.facilities.length).padStart(2, "0")}</span></p>
              {(impact?.nearbyFacilities ?? hazard.facilities).map((facility) => <div className="facility-item" key={facility.id ?? facility.name}><i className={facility.kind}>{facility.kind === "clinic" ? "+" : "⌂"}</i><span><b>{facility.name}</b><small>{facility.kind} · {facility.recordedDistanceMeters ?? facility.meters ?? "—"}m from connected place</small></span><em>↗</em></div>)}
              {!impact?.nearbyFacilities.length && !hazard.facilities.length && <p className="rail-copy">No facilities are connected yet.</p>}
            </div>
            <form className="status-form" onSubmit={updateStatus}><label htmlFor="hazard-status">INCIDENT STATUS</label><div><select id="hazard-status" value={statusChoice} onChange={(event) => setStatusChoice(event.target.value)}>{statuses.map((status) => <option key={status} value={status}>{status.replace("_", " ")}</option>)}</select><button type="submit" disabled={busy || statusChoice === hazard.status}>Update <span>↗</span></button></div></form>
            <div className="history-block"><p className="eyebrow">RECENT ACTIVITY <span>/ {String(history.length).padStart(2, "0")}</span></p>{history.slice(-3).reverse().map((event) => <div className="history-item" key={event.id}><i/><span><b>{event.summary}</b><small>{event.actor} · {new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></span></div>)}</div>
          </aside>
        </div>}

        {hazard && <section className="agent-panel" aria-labelledby="agent-title">
          <div className="agent-intro"><p className="eyebrow">RELATE TOOL AGENT <span>/</span> READ-ONLY</p><h3 id="agent-title">Ask the graph what it knows.</h3><p>The local responder agent inspects the live relationship types, chooses Relate graph tools for your question, and cites the records behind its answer.</p><div className="agent-capability"><i/> Runs locally. Relate classifies each query as read-only before execution.</div></div>
          <div className="agent-workspace">
            <form className="agent-question-form" onSubmit={askResponderAgent}>
              <label htmlFor="agent-question">ASK ABOUT {hazard.title.toUpperCase()}</label>
              <textarea id="agent-question" value={agentQuestion} onChange={(event) => setAgentQuestion(event.target.value)} minLength={6} maxLength={500} required placeholder="Ask about connected facilities, evidence, reports, or response history…"/>
              <div className="agent-suggestions"><span>TRY</span><button type="button" onClick={() => setAgentQuestion("Summarize this incident, including linked reports, connected roads and facilities, evidence, and response history.")}>Incident summary</button><button type="button" onClick={() => setAgentQuestion("Which resident reports support this incident?")}>Supporting reports</button><button type="button" onClick={() => setAgentQuestion("Which roads and facilities are connected to this incident?")}>Roads + facilities</button><button type="button" onClick={() => setAgentQuestion("What photo or video evidence is attached?")}>Evidence</button><button type="button" onClick={() => setAgentQuestion("Show the response timeline and status changes.")}>Response timeline</button></div>
              <button className="agent-ask" disabled={agentBusy}>{agentBusy ? "FOLLOWING GRAPH LINKS…" : "ASK RESPONDER AGENT"}<span>↗</span></button>
              {agentError && <p className="agent-error" role="alert">{agentError}</p>}
            </form>
            <div className="agent-answer" aria-live="polite">
              <div className="agent-answer-head"><span><i/> GRAPH-GROUNDED ANSWER</span>{agentResult && <small>{agentResult.intent.toUpperCase()} · {agentResult.steps.length} TOOLS · {agentResult.sources.length} SOURCES</small>}</div>
              {agentResult ? <>
                <p className="agent-answer-copy">{agentResult.answer}</p>
                <div className="agent-sources"><p className="eyebrow">SOURCES <span>/ {String(agentResult.sources.length).padStart(2, "0")}</span></p>{agentResult.sources.map((source, index) => <article className="agent-source" key={`${source.id}-${index}`}><span className="source-number">[{index + 1}]</span><div><b>{source.kind}: {source.label}</b><code>{source.relationshipPath}</code><small>{source.detail}</small></div></article>)}</div>
                <details className="agent-trace"><summary>INSPECT THE AGENT’S CYPHER TRACE</summary>{agentResult.steps.map((step, index) => <article key={`${step.tool}-${index}`}><div><b>{step.tool}</b><span>{step.rowsReturned} ROWS</span></div><small>{step.purpose}</small><pre>{step.cypher}</pre></article>)}</details>
                <p className="agent-grounding">{agentResult.grounding}</p>
              </> : <div className="agent-empty">{agentBusy ? "Selecting graph tools and reading connected context…" : "Ask a question to see the Relate queries, connected facts, and citations used to answer it."}</div>}
            </div>
          </div>
        </section>}
      </section>

      <section className="report-section" id="report">
        <div className="report-intro"><p className="eyebrow">ADD A FIELD REPORT <span>/</span> 02</p><h2>What are you seeing?</h2><p>Describe the situation. MtaaSignal will check the Relate graph for a possible match before creating another incident.</p><div className="report-flow"><span>01 DESCRIBE</span><b>→</b><span>02 REVIEW</span><b>→</b><span>03 CONNECT</span></div></div>
        <form className="report-form" onSubmit={candidates ? (event) => { event.preventDefault(); void submitReport(); } : previewMatches}>
          <label htmlFor="reporter-name">YOUR NAME OR ALIAS</label><input id="reporter-name" value={reporter} onChange={(event) => setReporter(event.target.value)} placeholder="Community member" maxLength={100}/>
          <div className="location-tools">
            <div className="location-action-row">
              <button className="use-location-button" type="button" onClick={useMyLocation} disabled={locationBusy}>{locationBusy ? "FINDING YOUR LOCATION…" : "◎ USE MY CURRENT LOCATION"}</button>
              <button className="map-location-toggle" type="button" onClick={() => setLocationMapOpen((open) => !open)} aria-expanded={locationMapOpen}>{locationMapOpen ? "HIDE MAP" : "ADJUST ON MAP"}</button>
            </div>
            <p>Use the point where you are reporting from to find nearby reports. It is included when you check matches or send the report.</p>
            {locationMessage && <p className="location-message" role="status">{locationMessage}</p>}
            {locationMapOpen && <LocationPicker
              latitude={Number.isFinite(Number(latitude)) ? Number(latitude) : -1.2214}
              longitude={Number.isFinite(Number(longitude)) ? Number(longitude) : 36.8612}
              onChange={(nextLatitude, nextLongitude) => {
                const latitudeText = nextLatitude.toFixed(6);
                const longitudeText = nextLongitude.toFixed(6);
                setLatitude(latitudeText);
                setLongitude(longitudeText);
                setCandidates(null);
                setSelectedMatch("");
                setLocationMessage(`Map pin set to ${latitudeText}, ${longitudeText}.`);
              }}
            />}
            <details className="manual-coordinates">
              <summary>Enter coordinates manually</summary>
              <div className="coordinate-grid">
                <div><label htmlFor="report-latitude">LATITUDE</label><input id="report-latitude" type="number" min="-90" max="90" step="any" required value={latitude} onChange={(event) => { setLatitude(event.target.value); setLocationMessage(""); setCandidates(null); setSelectedMatch(""); }}/></div>
                <div><label htmlFor="report-longitude">LONGITUDE</label><input id="report-longitude" type="number" min="-180" max="180" step="any" required value={longitude} onChange={(event) => { setLongitude(event.target.value); setLocationMessage(""); setCandidates(null); setSelectedMatch(""); }}/></div>
              </div>
              <p className="field-help">Demo coordinates start near Githurai, Nairobi. Change them if you’re reporting from somewhere else.</p>
            </details>
          </div>
          <label htmlFor="report-description">DESCRIBE THE ISSUE</label><textarea id="report-description" minLength={12} required value={description} onChange={(event) => { setDescription(event.target.value); setCandidates(null); setSelectedMatch(""); }} placeholder="e.g. Floodwater is covering the road near the school gate…"/>
          <div className="evidence-upload">
            <label htmlFor="evidence-file">PHOTO / VIDEO EVIDENCE <span>OPTIONAL</span></label>
            {cloudinaryReady ? <>
              <div className="camera-capture-row">
                <button className="camera-capture-button" type="button" onClick={() => cameraInputRef.current?.click()}>TAKE A PHOTO</button>
                <input ref={cameraInputRef} className="camera-capture-input" id="camera-evidence-file" type="file" accept="image/*" capture="environment" aria-label="Take a photo with your camera" onChange={(event) => setEvidenceFile(event.target.files?.[0] ?? null)}/>
                <span>On supported phones, this opens the rear camera.</span>
              </div>
              <p className="choose-existing-label">Or choose an existing photo or video</p>
              <input id="evidence-file" type="file" accept="image/*,video/*" onChange={(event) => setEvidenceFile(event.target.files?.[0] ?? null)}/>
            </> : <p className="cloudinary-note">Configure <code>VITE_CLOUDINARY_CLOUD_NAME</code> and <code>VITE_CLOUDINARY_UPLOAD_PRESET</code> to enable direct uploads.</p>}
            {evidenceFile && <>
              <p className="selected-file">Selected: {evidenceFile.name}</p>
              {evidencePreviewUrl && (evidenceFile.type.startsWith("video/") ? <video className="selected-evidence-preview" src={evidencePreviewUrl} controls aria-label="Preview of selected video evidence"/> : <img className="selected-evidence-preview" src={evidencePreviewUrl} alt="Preview of selected photo evidence"/>)}
              <label htmlFor="evidence-caption">CAPTION</label><input id="evidence-caption" value={evidenceCaption} onChange={(event) => setEvidenceCaption(event.target.value)} placeholder="What does this evidence show?" maxLength={240}/>
            </>}
          </div>
          {candidates && <div className="match-review">
            <div className="match-title"><b>POSSIBLE CONNECTIONS</b><small>{candidates.length ? `${candidates.length} suggestion${candidates.length === 1 ? "" : "s"}` : "No close match found"}</small></div>
            {candidates.map((candidate) => <button type="button" key={candidate.reportId} className={`candidate ${selectedMatch === candidate.reportId ? "active" : ""}`} aria-pressed={selectedMatch === candidate.reportId} onClick={() => setSelectedMatch(selectedMatch === candidate.reportId ? "" : candidate.reportId)}>
              <i>{selectedMatch === candidate.reportId ? "✓" : "↗"}</i>
              <span><b>{candidate.hazardTitle}</b><small>{candidate.description}</small><span className="candidate-signals" aria-label="Why this report was suggested">{candidate.reasons.map((reason) => <em key={reason}>{reason}</em>)}</span></span>
            </button>)}
            {selectedCandidate && <div className="match-explanation">
              <span className="match-explanation-label">WHY THIS SUGGESTION</span>
              <p>Signals: {selectedCandidate.reasons.join(" · ")}.</p>
              <code>(Report {selectedCandidate.reportId})-[:DESCRIBES]-&gt;(Hazard {selectedCandidate.hazardId})</code>
              <p>This is an existing graph link. Confirming adds <code>(New Report)-[:CONFIRMED_DUPLICATE_OF]-&gt;(Report {selectedCandidate.reportId})</code>; the suggestion itself does not create that link.</p>
            </div>}
            <button type="button" className={`separate-choice ${selectedMatch ? "" : "active"}`} onClick={() => setSelectedMatch("")}>Create a separate incident</button>
          </div>}
          {message && <p className="form-message" role="status">{message}</p>}
          <button className="submit-report" disabled={busy}>{busy ? "CONNECTING…" : candidates ? selectedMatch ? "CONFIRM CONNECTION" : "CREATE SEPARATE INCIDENT" : "FIND RELATED REPORTS"}<span>↗</span></button>
          <p className="form-footnote">Possible matches are suggestions. A responder confirms the connection before reports are linked.</p>
        </form>
      </section>

      <section className="recent-reports">
        <div className="section-heading"><div><p className="eyebrow">COMMUNITY ACTIVITY <span>/</span> {String(data?.reports.length ?? 0).padStart(2, "0")}</p><h2>Recent reports.</h2></div><a href="#incidents" className="text-link">VIEW INCIDENTS ↗</a></div>
        <div className="report-table">{(data?.reports ?? []).slice(0, 5).map((report, index) => <div className="report-row" key={report.id}><span className="row-number">0{index + 1}</span><div className="report-copy"><p>{report.description}</p>{report.evidence?.length ? <div className="evidence-previews">{report.evidence.map((item) => item.resourceType === "video" ? <video key={item.id} src={item.secureUrl} controls preload="metadata" aria-label={item.caption || "Report evidence video"}/> : <a key={item.id} href={item.secureUrl} target="_blank" rel="noreferrer" aria-label={`View evidence: ${item.caption || "report image"}`}><img src={item.secureUrl} alt={item.caption || "Evidence for this community report"} loading="lazy"/></a>)}</div> : null}</div><span className="row-reporter">{report.reporter}</span><span className="row-hazard">{report.hazardId === hazard?.id ? "SELECTED INCIDENT" : "CONNECTED REPORT"}</span><time>{new Date(report.createdAt).toLocaleDateString([], { day: "2-digit", month: "short" })}</time></div>)}</div>
      </section>

      <footer className="site-footer"><a className="brand" href="#top">mtaa<span>/</span></a><span>COMMUNITY RESPONSE, WITH CONTEXT.</span><span>FICTIONAL DEMO DATA · RELATE GRAPH</span></footer>
    </main>
  </div>;
}

export default App;
