import "dotenv/config";
import express from "express";
import cors from "cors";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Database, CypherPoint } from "@relate/relate";
import { pipeline } from "@huggingface/transformers";

const app = express();
const port = Number(process.env.PORT ?? 8787);
const storePath = resolve(process.env.RELATE_STORE_PATH ?? resolve(process.cwd(), "data", "mtaasignal"));
mkdirSync(storePath, { recursive: true });
const db = Database.open(storePath);
const graph = db.connect();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const schema = [
  "CREATE CONSTRAINT report_id IF NOT EXISTS FOR (n:Report) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT hazard_id IF NOT EXISTS FOR (n:Hazard) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT place_id IF NOT EXISTS FOR (n:Place) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT facility_id IF NOT EXISTS FOR (n:Facility) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT evidence_public_id IF NOT EXISTS FOR (n:Evidence) REQUIRE n.publicId IS UNIQUE",
  "CREATE CONSTRAINT action_id IF NOT EXISTS FOR (n:Action) REQUIRE n.id IS UNIQUE",
  "CREATE FULLTEXT INDEX report_description IF NOT EXISTS FOR (n:Report) ON EACH [n.description]",
  "CREATE VECTOR INDEX report_embedding IF NOT EXISTS FOR (n:Report) ON (n.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}}"
];
for (const statement of schema) graph.query(statement);

function seed() {
  if (Number(graph.query("MATCH (h:Hazard) RETURN count(h) AS n").single().n) > 0) return;

  const hazardPoint = new CypherPoint(4326, 36.8612, -1.2214);
  graph.query(
    "CREATE (:Hazard {id:'hazard-1', type:'flooding', title:'Blocked drain flooding Githurai Lane', status:'open', loc:$loc, createdAt:$now})",
    { loc: hazardPoint, now: new Date().toISOString() }
  );
  graph.query(
    "CREATE (:Place {id:'drain-1', name:'Githurai Lane drain', kind:'drain', loc:$loc}), (:Place {id:'road-1', name:'Githurai Lane', kind:'road', loc:$road})",
    { loc: hazardPoint, road: new CypherPoint(4326, 36.8621, -1.2207) }
  );
  graph.query(
    "CREATE (:Facility {id:'school-1', name:'Mwiki Primary School', kind:'school', loc:$school}), (:Facility {id:'clinic-1', name:'Githurai Community Clinic', kind:'clinic', loc:$clinic})",
    { school: new CypherPoint(4326, 36.8625, -1.2202), clinic: new CypherPoint(4326, 36.863, -1.221) }
  );
  graph.query(
    "MATCH (h:Hazard {id:'hazard-1'}),(d:Place {id:'drain-1'}),(r:Place {id:'road-1'}),(s:Facility {id:'school-1'}),(c:Facility {id:'clinic-1'}) CREATE (h)-[:LOCATED_AT]->(d),(h)-[:AFFECTS]->(r),(r)-[:NEAR {meters:85}]->(s),(r)-[:NEAR {meters:130}]->(c)"
  );

  const seeds = [
    ["report-1", "Floodwater is coming out of the blocked drain beside the school gate.", "Resident A", "2026-12-08T07:42:00Z"],
    ["report-2", "Water covering Githurai Lane after the drain overflowed.", "Resident B", "2026-12-08T08:05:00Z"],
    ["report-3", "The road is flooded near Mwiki Primary. Children are walking through water.", "Resident C", "2026-12-08T08:19:00Z"]
  ];
  for (const [id, description, reporter, createdAt] of seeds) {
    graph.query(
      "CREATE (r:Report {id:$id, description:$description, reporter:$reporter, createdAt:$createdAt, source:'demo'}) WITH r MATCH (h:Hazard {id:'hazard-1'}) CREATE (r)-[:DESCRIBES]->(h)",
      { id, description, reporter, createdAt }
    );
  }
}
seed();
db.checkpoint();

function overview() {
  const hazards = graph.query(
    "MATCH (h:Hazard) OPTIONAL MATCH (r:Report)-[:DESCRIBES]->(h) RETURN h.id AS id,h.title AS title,h.type AS type,h.status AS status,count(r) AS reportCount ORDER BY reportCount DESC"
  ).rows;
  const rawReports = graph.query(
    "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard) RETURN r.id AS id,r.description AS description,r.reporter AS reporter,r.createdAt AS createdAt,h.id AS hazardId ORDER BY r.createdAt DESC"
  ).rows;
  const evidenceRows = graph.query(
    "MATCH (r:Report)-[:SUPPORTED_BY]->(e:Evidence) RETURN r.id AS reportId,e.id AS id,e.publicId AS publicId,e.secureUrl AS secureUrl,e.resourceType AS resourceType,e.format AS format,e.width AS width,e.height AS height,e.duration AS duration,e.caption AS caption,e.uploadedAt AS uploadedAt ORDER BY e.uploadedAt"
  ).rows;
  const reports = rawReports.map((report: any) => ({
    ...report,
    evidence: evidenceRows.filter((evidence: any) => evidence.reportId === report.id).map((evidence: any) => ({
      id: evidence.id,
      publicId: evidence.publicId,
      secureUrl: evidence.secureUrl,
      resourceType: evidence.resourceType,
      format: evidence.format,
      width: evidence.width == null ? null : Number(evidence.width),
      height: evidence.height == null ? null : Number(evidence.height),
      duration: evidence.duration == null ? null : Number(evidence.duration),
      caption: evidence.caption,
      uploadedAt: evidence.uploadedAt
    }))
  }));
  const links = graph.query(
    "MATCH (h:Hazard)-[:AFFECTS]->(p:Place) OPTIONAL MATCH (p)-[n:NEAR]->(f:Facility) RETURN h.id AS hazardId,p.name AS place,f.name AS facility,f.kind AS kind,n.meters AS meters"
  ).rows;
  const items = hazards.map((h: any) => {
    const connected = links.filter((x: any) => x.hazardId === h.id);
    const facilities = [...new Map(connected.filter((x: any) => x.facility).map((x: any) => [
      x.facility,
      { name: x.facility, kind: x.kind, meters: Number(x.meters) }
    ])).values()];
    return {
      ...h,
      reportCount: Number(h.reportCount),
      affectedPlaces: [...new Set(connected.map((x: any) => x.place).filter(Boolean))],
      facilities,
      reason: Number(h.reportCount) + " resident reports connect this issue to " + facilities.map((x: any) => x.name).join(" and ") + "."
    };
  });
  return {
    stats: {
      openHazards: items.filter((x: any) => x.status === "open").length,
      reports: reports.length,
      connectedFacilities: new Set(links.filter((x: any) => x.facility).map((x: any) => x.facility)).size
    },
    hazards: items,
    reports
  };
}

const EMBEDDING_MODEL = "onnx-community/all-MiniLM-L6-v2-ONNX";
let embeddingStatus: "not_loaded" | "loading" | "ready" | "unavailable" = "not_loaded";
let extractorPromise: Promise<any> | undefined;

async function getExtractor() {
  if (!extractorPromise) {
    embeddingStatus = "loading";
    extractorPromise = pipeline("feature-extraction", EMBEDDING_MODEL)
      .then((extractor: any) => {
        embeddingStatus = "ready";
        return extractor;
      })
      .catch((error: unknown) => {
        embeddingStatus = "unavailable";
        throw error;
      });
  }
  return extractorPromise;
}

async function embedText(text: string): Promise<number[]> {
  const extractor = await getExtractor();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  const embedding = Array.from(output.data as Float32Array);
  if (embedding.length !== 384) throw new Error("The report embedding must contain 384 dimensions.");
  return embedding;
}

async function fillMissingEmbeddings() {
  const missing = graph.query(
    "MATCH (r:Report) WHERE r.embedding IS NULL RETURN r.id AS id,r.description AS description LIMIT 200"
  ).rows;
  for (const report of missing) {
    const embedding = await embedText(String(report.description));
    graph.query(
      "MATCH (r:Report {id:$id}) SET r.embedding=vector($embedding,384,FLOAT32)",
      { id: String(report.id), embedding }
    );
  }
  if (missing.length > 0) db.checkpoint();
}
function hazardHistory(hazardId: string) {
  const reportEvents = graph.query(
    "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard {id:$hazardId}) RETURN r.id AS id,r.description AS summary,r.reporter AS actor,r.createdAt AS at",
    { hazardId }
  ).rows.map((row: any) => ({ id: String(row.id), type: "report_received", summary: String(row.summary), actor: String(row.actor ?? "Community member"), at: String(row.at) }));
  const evidenceEvents = graph.query(
    "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard {id:$hazardId}),(r)-[:SUPPORTED_BY]->(e:Evidence) RETURN e.id AS id,e.caption AS caption,e.resourceType AS resourceType,e.uploadedAt AS at,r.reporter AS actor",
    { hazardId }
  ).rows.map((row: any) => ({ id: String(row.id), type: "evidence_added", summary: String(row.caption || (String(row.resourceType) + " evidence attached")), actor: String(row.actor ?? "Community member"), at: String(row.at) }));
  const confirmedMatches = graph.query(
    "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard {id:$hazardId}),(r)-[:CONFIRMED_DUPLICATE_OF]->(candidate:Report) RETURN r.id AS id,r.description AS summary,r.reporter AS actor,r.createdAt AS at,candidate.id AS candidateId",
    { hazardId }
  ).rows.map((row: any) => ({ id: "match-" + String(row.id), type: "match_confirmed", summary: "Report " + row.id + " was confirmed as related to " + row.candidateId + ".", actor: String(row.actor ?? "Responder"), at: String(row.at) }));
  const statusEvents = graph.query(
    "MATCH (a:Action)-[:UPDATES]->(h:Hazard {id:$hazardId}) RETURN a.id AS id,a.fromStatus AS fromStatus,a.toStatus AS toStatus,a.note AS note,a.actor AS actor,a.createdAt AS at",
    { hazardId }
  ).rows.map((row: any) => ({
    id: String(row.id),
    type: "status_changed",
    summary: "Status changed from " + String(row.fromStatus ?? "unknown") + " to " + String(row.toStatus) + (row.note ? ": " + String(row.note) : "."),
    actor: String(row.actor ?? "Responder"),
    at: String(row.at)
  }));
  return [...reportEvents, ...evidenceEvents, ...confirmedMatches, ...statusEvents].sort((a, b) => a.at.localeCompare(b.at));
}

function hazardImpact(hazardId: string) {
  const rows = graph.query(
    "MATCH (h:Hazard {id:$hazardId}) OPTIONAL MATCH (r:Report)-[:DESCRIBES]->(h) WITH h,count(r) AS reportCount OPTIONAL MATCH (h)-[:LOCATED_AT]->(origin:Place) OPTIONAL MATCH (h)-[:AFFECTS]->(place:Place) OPTIONAL MATCH (place)-[near:NEAR]->(facility:Facility) RETURN h.id AS hazardId,h.title AS title,h.type AS type,h.status AS status,reportCount,origin.id AS originId,origin.name AS originName,origin.kind AS originKind,place.id AS placeId,place.name AS placeName,place.kind AS placeKind,facility.id AS facilityId,facility.name AS facilityName,facility.kind AS facilityKind,near.meters AS recordedDistanceMeters",
    { hazardId }
  ).rows;
  if (rows.length === 0) return null;

  const first = rows[0] as any;
  const nodes = new Map<string, any>();
  const edges = new Map<string, any>();
  const affectedPlaces = new Map<string, any>();
  const facilities = new Map<string, any>();
  const addNode = (id: unknown, label: string, name: unknown, kind?: unknown) => {
    if (!id) return null;
    const node = { id: String(id), label, name: String(name ?? id), ...(kind ? { kind: String(kind) } : {}) };
    nodes.set(node.id, node);
    return node;
  };
  const addEdge = (from: any, to: any, type: string, recordedDistanceMeters?: unknown) => {
    if (!from || !to) return;
    const id = `${from.id}:${type}:${to.id}`;
    edges.set(id, {
      id,
      from: from.id,
      to: to.id,
      type,
      ...(recordedDistanceMeters == null ? {} : { recordedDistanceMeters: Number(recordedDistanceMeters) })
    });
  };

  const hazardNode = addNode(first.hazardId, "Hazard", first.title);
  for (const row of rows as any[]) {
    const origin = addNode(row.originId, "Place", row.originName, row.originKind);
    const place = addNode(row.placeId, "Place", row.placeName, row.placeKind);
    const facility = addNode(row.facilityId, "Facility", row.facilityName, row.facilityKind);
    addEdge(hazardNode, origin, "LOCATED_AT");
    addEdge(hazardNode, place, "AFFECTS");
    addEdge(place, facility, "NEAR", row.recordedDistanceMeters);

    if (place) {
      if (!affectedPlaces.has(place.id)) affectedPlaces.set(place.id, { ...place, nearbyFacilities: [] as any[] });
      if (facility) {
        const nearby = {
          ...facility,
          recordedDistanceMeters: row.recordedDistanceMeters == null ? null : Number(row.recordedDistanceMeters)
        };
        const affected = affectedPlaces.get(place.id);
        if (!affected.nearbyFacilities.some((item: any) => item.id === facility.id)) affected.nearbyFacilities.push(nearby);
        facilities.set(facility.id, nearby);
      }
    }
  }

  const facilityList = [...facilities.values()].sort((a, b) =>
    (a.recordedDistanceMeters ?? Number.MAX_SAFE_INTEGER) - (b.recordedDistanceMeters ?? Number.MAX_SAFE_INTEGER)
  );
  const schoolsAndClinics = facilityList.filter((facility) => ["school", "clinic"].includes(String(facility.kind).toLowerCase()));
  const affectedPlaceList = [...affectedPlaces.values()];
  const summary = affectedPlaceList.length === 0
    ? "No affected places are linked to this hazard yet."
    : `${affectedPlaceList.length} affected place${affectedPlaceList.length === 1 ? "" : "s"} connect${affectedPlaceList.length === 1 ? "s" : ""} to ${facilityList.length} nearby facilit${facilityList.length === 1 ? "y" : "ies"}${schoolsAndClinics.length ? `, including ${schoolsAndClinics.map((facility) => facility.name).join(" and ")}` : ""}.`;

  return {
    hazard: {
      id: String(first.hazardId),
      title: String(first.title ?? "Neighborhood hazard"),
      type: String(first.type ?? "unknown"),
      status: String(first.status ?? "open")
    },
    reportCount: Number(first.reportCount),
    summary,
    indicators: {
      affectedPlaceCount: affectedPlaceList.length,
      affectedRoadCount: affectedPlaceList.filter((place) => String(place.kind).toLowerCase() === "road").length,
      nearbyFacilityCount: facilityList.length,
      nearbySchoolOrClinicCount: schoolsAndClinics.length,
      nearestFacilityMeters: facilityList[0]?.recordedDistanceMeters ?? null
    },
    graph: {
      nodes: [...nodes.values()],
      edges: [...edges.values()]
    },
    location: [...nodes.values()].find((node) => node.label === "Place" && edges.has(`${String(first.hazardId)}:LOCATED_AT:${node.id}`)) ?? null,
    affectedPlaces: affectedPlaceList,
    nearbyFacilities: facilityList
  };
}
function runResponderAgent(hazardId: string, question: string) {
  const liveSchema = graph.query("MATCH (source)-[r]->(target) RETURN DISTINCT labels(source)[0] AS source,type(r) AS relationship,labels(target)[0] AS target ORDER BY source,relationship,target").rows as any[];
  const agentRead = (cypher: string) => {
    const plan = graph.classify(cypher, { hazardId });
    if (plan.queryType !== "r") throw new Error("Responder agent refused a query Relate did not classify as read-only.");
    return graph.query(cypher, { hazardId }).rows;
  };
  const incidentCypher = "MATCH (h:Hazard {id:$hazardId}) RETURN h.id AS id,h.title AS title,h.type AS type,h.status AS status";
  const hazard = agentRead(incidentCypher)[0] as any;
  if (!hazard) return null;

  const normalized = question.toLowerCase().replace(/[’']/g, " ");
  const asksForSummary = /\b(summary|summarize|overview|big picture|what happened|situation brief|incident brief)\b/.test(normalized);
  const wantsImpact = /\b(impact|affect|affected|facility|facilities|school|schools|clinic|clinics|road|roads|near|risk|place|places|priority|access|route|blocked)\b/.test(normalized);
  const wantsReports = /\b(report|reports|support|source|sources|why|describe|confirm|resident|residents|community|corroborat\w*|witness|agree)\b/.test(normalized);
  const wantsEvidence = /\b(evidence|photo|photos|video|videos|media|proof|image|images|attachment|attachments|uploaded)\b/.test(normalized);
  const wantsHistory = /\b(history|timeline|chronology|when|status|resolved|acknowledged|action|actions|respond|response|changed|update|updates)\b/.test(normalized);
  const selectedTopics = [wantsImpact, wantsReports, wantsEvidence, wantsHistory].filter(Boolean).length;
  const runAll = asksForSummary || selectedTopics === 0;
  const intent = runAll ? "incident summary" : selectedTopics > 1 ? "combined context" : wantsImpact ? "roads and facilities" : wantsReports ? "supporting reports" : wantsEvidence ? "attached evidence" : "response timeline";
  const steps: Array<{ tool: string; purpose: string; cypher: string; rowsReturned: number }> = [
    { tool: "get_schema", purpose: "Inspect relationship types available in the live Relate graph", cypher: "MATCH (source)-[r]->(target) RETURN DISTINCT labels(source),type(r),labels(target)", rowsReturned: liveSchema.length },
    { tool: "load_incident", purpose: "Read the selected incident after Relate classified the query as read-only", cypher: incidentCypher, rowsReturned: 1 }
  ];
  const sources: Array<{ id: string; kind: string; label: string; relationshipPath: string; detail: string }> = [{
    id: String(hazard.id), kind: "Hazard", label: String(hazard.title),
    relationshipPath: `(Hazard ${String(hazard.id)})`,
    detail: `Current status: ${String(hazard.status)}; type: ${String(hazard.type)}.`
  }];
  const cite = (source: { id: string; kind: string; label: string; relationshipPath: string; detail: string }) => {
    sources.push(source);
    return `[${sources.length}]`;
  };
  const answerParts = [`The selected incident is ${String(hazard.title)} (${String(hazard.status)}) [1].`];

  if (wantsImpact || runAll) {
    const placesCypher = "MATCH (h:Hazard {id:$hazardId})-[:AFFECTS]->(p:Place) RETURN p.id AS placeId,p.name AS placeName,p.kind AS placeKind ORDER BY p.kind,p.name LIMIT 12";
    const placeRows = agentRead(placesCypher) as any[];
    steps.push({ tool: "trace_affected_places", purpose: "Follow AFFECTS relationships to roads and other places", cypher: placesCypher, rowsReturned: placeRows.length });
    if (placeRows.length) {
      const details = placeRows.map((row) => {
        const detail = `${String(row.placeName)} (${String(row.placeKind)}) is recorded as affected.`;
        const citation = cite({
          id: String(row.placeId), kind: "Affected place", label: String(row.placeName),
          relationshipPath: `(Hazard ${String(hazard.id)})-[:AFFECTS]->(Place ${String(row.placeId)})`,
          detail
        });
        return `${detail} ${citation}`;
      });
      answerParts.push(`Affected roads and places: ${details.join(" ")}`);
    } else {
      answerParts.push("No AFFECTS → Place relationship is recorded for this incident yet.");
    }

    const facilitiesCypher = "MATCH (h:Hazard {id:$hazardId})-[:AFFECTS]->(p:Place)-[n:NEAR]->(f:Facility) RETURN p.id AS placeId,p.name AS placeName,p.kind AS placeKind,f.id AS facilityId,f.name AS facilityName,f.kind AS facilityKind,n.meters AS meters ORDER BY n.meters LIMIT 12";
    const facilityRows = agentRead(facilitiesCypher) as any[];
    steps.push({ tool: "trace_nearby_facilities", purpose: "Follow NEAR relationships from affected places to facilities", cypher: facilitiesCypher, rowsReturned: facilityRows.length });
    if (facilityRows.length) {
      const unique = new Map<string, any>();
      for (const row of facilityRows) unique.set(`${row.placeId}:${row.facilityId}`, row);
      const details = [...unique.values()].map((row) => {
        const meters = row.meters == null ? "distance not recorded" : `${Number(row.meters)} m`;
        const detail = `${String(row.facilityName)} (${String(row.facilityKind)}) is near ${String(row.placeName)} (${String(row.placeKind)}, ${meters}). This is recorded proximity, not confirmed impact.`;
        const citation = cite({
          id: String(row.facilityId), kind: "Nearby facility", label: String(row.facilityName),
          relationshipPath: `(Hazard ${String(hazard.id)})-[:AFFECTS]->(Place ${String(row.placeId)})-[:NEAR]->(Facility ${String(row.facilityId)})`,
          detail
        });
        return `${detail} ${citation}`;
      });
      answerParts.push(`Nearby facilities: ${details.join(" ")}`);
    } else {
      answerParts.push("No NEAR relationship to a facility is recorded for the affected places yet.");
    }
  }

  if (wantsReports || runAll) {
    const cypher = "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard {id:$hazardId}) RETURN r.id AS reportId,r.description AS description,r.reporter AS reporter,r.createdAt AS createdAt ORDER BY r.createdAt DESC LIMIT 8";
    const rows = agentRead(cypher) as any[];
    steps.push({ tool: "read_linked_reports", purpose: "Retrieve reports that DESCRIBE the incident", cypher, rowsReturned: rows.length });
    if (rows.length) {
      const details = rows.map((row) => {
        const detail = `${String(row.reporter ?? "Community member")}: “${String(row.description)}”`;
        const citation = cite({
          id: String(row.reportId), kind: "Community report", label: String(row.reportId),
          relationshipPath: `(Report ${String(row.reportId)})-[:DESCRIBES]->(Hazard ${String(hazard.id)})`, detail
        });
        return `${detail} ${citation}`;
      });
      answerParts.push(`Reports linked to this incident: ${details.join(" ")}`);
    } else {
      answerParts.push("No community reports are linked to this incident yet.");
    }
  }

  if (wantsEvidence || runAll) {
    const cypher = "MATCH (r:Report)-[:DESCRIBES]->(h:Hazard {id:$hazardId}),(r)-[:SUPPORTED_BY]->(e:Evidence) RETURN r.id AS reportId,e.id AS evidenceId,e.resourceType AS resourceType,e.caption AS caption,e.publicId AS publicId ORDER BY e.uploadedAt DESC LIMIT 8";
    const rows = agentRead(cypher) as any[];
    steps.push({ tool: "inspect_supporting_evidence", purpose: "Follow SUPPORTED_BY relationships", cypher, rowsReturned: rows.length });
    if (rows.length) {
      const details = rows.map((row) => {
        const detail = `${String(row.resourceType)} evidence on report ${String(row.reportId)}: ${String(row.caption || "No caption provided")}.`;
        const citation = cite({
          id: String(row.evidenceId), kind: "Evidence", label: String(row.publicId),
          relationshipPath: `(Report ${String(row.reportId)})-[:SUPPORTED_BY]->(Evidence ${String(row.evidenceId)})`, detail
        });
        return `${detail} ${citation}`;
      });
      answerParts.push(`Supporting evidence: ${details.join(" ")}`);
    } else {
      answerParts.push("No image or video evidence is connected to reports for this incident yet.");
    }
  }

  if (wantsHistory || runAll) {
    const cypher = "MATCH (a:Action)-[:UPDATES]->(h:Hazard {id:$hazardId}) RETURN a.id AS actionId,a.fromStatus AS fromStatus,a.toStatus AS toStatus,a.note AS note,a.actor AS actor,a.createdAt AS createdAt ORDER BY a.createdAt DESC LIMIT 8";
    const rows = (agentRead(cypher) as any[]).sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    steps.push({ tool: "review_response_history", purpose: "Trace Action nodes that update the incident", cypher, rowsReturned: rows.length });
    if (rows.length) {
      const details = rows.map((row) => {
        const timestamp = new Date(String(row.createdAt ?? ""));
        const when = Number.isNaN(timestamp.getTime()) ? "Time not recorded" : `${timestamp.toISOString().replace("T", " ").slice(0, 16)} UTC`;
        const detail = `${when}: status changed from ${String(row.fromStatus ?? "unknown")} to ${String(row.toStatus)}${row.note ? `: ${String(row.note)}` : "."}`;
        const citation = cite({
          id: String(row.actionId), kind: "Responder action", label: String(row.actionId),
          relationshipPath: `(Action ${String(row.actionId)})-[:UPDATES]->(Hazard ${String(hazard.id)})`, detail
        });
        return `${detail} ${citation}`;
      });
      answerParts.push(`Recorded response history: ${details.join(" ")}`);
    } else {
      answerParts.push("There are no recorded responder status changes for this incident yet.");
    }
  }

  answerParts.push("This answer reflects recorded graph links. Nearby facilities are context for review, not confirmation that they are directly affected.");
  return {
    hazard: { id: String(hazard.id), title: String(hazard.title), status: String(hazard.status) },
    question,
    intent,
    answer: answerParts.join("\n\n"),
    sources,
    steps,
    agentMode: "local",
    grounding: "Local tool selection; the live Relate relationship schema was inspected, and each parameterized query was classified as read-only by Relate before execution."
  };
}

function parseLocation(body: any) {
  const latitude = Number(body?.latitude ?? -1.2214);
  const longitude = Number(body?.longitude ?? 36.8612);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return { error: "Enter valid latitude and longitude." };
  }
  return { point: new CypherPoint(4326, longitude, latitude) };
}

function normalizeSearchText(description: string) {
  return description
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 12)
    .join(" ");
}

app.get("/api/health", (_req, res) => res.json({ ok: true, store: "Relate", mode: "persistent", agentMode: "local-schema-aware", semanticSearch: embeddingStatus, embeddingModel: EMBEDDING_MODEL }));
app.get("/api/overview", (_req, res) => res.json(overview()));

app.post("/api/agent/ask", (req, res) => {
  const hazardId = String(req.body?.hazardId ?? "").trim();
  const question = String(req.body?.question ?? "").trim().slice(0, 500);
  if (!hazardId) return res.status(400).json({ error: "Select an incident first." });
  if (question.length < 6) return res.status(400).json({ error: "Ask a question of at least six characters." });
  const result = runResponderAgent(hazardId, question);
  if (!result) return res.status(404).json({ error: "Hazard not found." });
  return res.json(result);
});

app.get("/api/hazards/:hazardId/impact", (req, res) => {
  const hazardId = String(req.params.hazardId ?? "");
  const impact = hazardImpact(hazardId);
  if (!impact) return res.status(404).json({ error: "Hazard not found." });
  return res.json(impact);
});

app.get("/api/hazards/:hazardId/history", (req, res) => {
  const hazardId = String(req.params.hazardId ?? "");
  const hazard = graph.query("MATCH (h:Hazard {id:$hazardId}) RETURN h.id AS id,h.title AS title,h.status AS status", { hazardId }).rows[0];
  if (!hazard) return res.status(404).json({ error: "Hazard not found." });
  return res.json({ hazard, events: hazardHistory(hazardId) });
});

app.post("/api/hazards/:hazardId/status", (req, res) => {
  const hazardId = String(req.params.hazardId ?? "");
  const status = String(req.body?.status ?? "").trim().toLowerCase();
  const actor = String(req.body?.actor ?? "Neighborhood responder").trim().slice(0, 100);
  const note = String(req.body?.note ?? "").trim().slice(0, 500);
  const allowed = ["open", "acknowledged", "in_progress", "resolved"];
  if (!allowed.includes(status)) return res.status(400).json({ error: "Status must be open, acknowledged, in_progress, or resolved." });

  const current = graph.query("MATCH (h:Hazard {id:$hazardId}) RETURN h.status AS status", { hazardId }).rows[0];
  if (!current) return res.status(404).json({ error: "Hazard not found." });
  if (String(current.status) === status) return res.json({ changed: false, hazardId, status, events: hazardHistory(hazardId) });

  const actionId = "action-" + crypto.randomUUID();
  const createdAt = new Date().toISOString();
  graph.query(
    "MATCH (h:Hazard {id:$hazardId}) WITH h,h.status AS previousStatus CREATE (a:Action {id:$actionId,kind:'status_change',fromStatus:previousStatus,toStatus:$status,note:$note,actor:$actor,createdAt:$createdAt}) SET h.status=$status CREATE (a)-[:UPDATES]->(h)",
    { hazardId, actionId, status, note, actor, createdAt }
  );
  db.checkpoint();
  return res.json({ changed: true, hazardId, status, events: hazardHistory(hazardId), overview: overview() });
});
app.post("/api/reports/:reportId/evidence", (req, res) => {
  const reportId = String(req.params.reportId ?? "").trim();
  const publicId = String(req.body?.publicId ?? "").trim();
  const secureUrl = String(req.body?.secureUrl ?? "").trim();
  const resourceType = String(req.body?.resourceType ?? "").trim().toLowerCase();
  const format = String(req.body?.format ?? "").trim().toLowerCase() || null;
  const caption = String(req.body?.caption ?? "").trim().slice(0, 240);
  const width = req.body?.width == null ? null : Number(req.body.width);
  const height = req.body?.height == null ? null : Number(req.body.height);
  const duration = req.body?.duration == null ? null : Number(req.body.duration);

  if (!publicId || !secureUrl) return res.status(400).json({ error: "Cloudinary publicId and secureUrl are required." });
  if (resourceType !== "image" && resourceType !== "video") return res.status(400).json({ error: "Evidence must be an image or video." });
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(secureUrl);
  } catch {
    return res.status(400).json({ error: "Enter a valid Cloudinary secure URL." });
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "res.cloudinary.com") {
    return res.status(400).json({ error: "Evidence URLs must use Cloudinary HTTPS delivery." });
  }
  for (const [name, value] of [["width", width], ["height", height], ["duration", duration]] as const) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      return res.status(400).json({ error: name + " must be a non-negative number." });
    }
  }

  const report = graph.query("MATCH (r:Report {id:$reportId}) RETURN r.id AS id", { reportId }).rows[0];
  if (!report) return res.status(404).json({ error: "Report not found." });

  const evidenceId = "evidence-" + crypto.randomUUID();
  const uploadedAt = new Date().toISOString();
  const result = graph.query(
    "MATCH (r:Report {id:$reportId}) MERGE (e:Evidence {publicId:$publicId}) ON CREATE SET e.id=$evidenceId,e.secureUrl=$secureUrl,e.resourceType=$resourceType,e.format=$format,e.width=$width,e.height=$height,e.duration=$duration,e.caption=$caption,e.uploadedAt=$uploadedAt MERGE (r)-[:SUPPORTED_BY]->(e) RETURN e.id AS id,e.publicId AS publicId,e.secureUrl AS secureUrl,e.resourceType AS resourceType,e.format AS format,e.width AS width,e.height AS height,e.duration AS duration,e.caption AS caption,e.uploadedAt AS uploadedAt",
    { reportId, publicId, evidenceId, secureUrl, resourceType, format, width, height, duration, caption, uploadedAt }
  ).single();

  db.checkpoint();
  return res.status(201).json({ evidence: result, overview: overview() });
});
app.post("/api/matches/preview", async (req, res) => {
  const description = String(req.body?.description ?? "").trim();
  const type = String(req.body?.hazardType ?? "flooding").trim().toLowerCase();
  const location = parseLocation(req.body);
  if (description.length < 12) return res.status(400).json({ error: "Please describe the issue in at least 12 characters." });
  if ("error" in location) return res.status(400).json({ error: location.error });

  const query = normalizeSearchText(description);
  const point = location.point;
  let queryEmbedding: number[] | null = null;
  try {
    queryEmbedding = await embedText(description);
    await fillMissingEmbeddings();
  } catch (error) {
    console.warn("Semantic search unavailable; using full-text and location matches.", error);
  }
  const params = { query, type, point, radius: 500 };
  const textMatches = query.length > 0
    ? graph.query(
      "MATCH (r:Report) SEARCH r IN (FULLTEXT INDEX report_description FOR $query LIMIT 10) SCORE AS textScore WITH r,textScore MATCH (r)-[:DESCRIBES]->(h:Hazard) WHERE h.type=$type AND h.status='open' AND h.loc IS NOT NULL AND point.distance(h.loc,$point)<$radius RETURN r.id AS reportId,r.description AS description,r.reporter AS reporter,r.createdAt AS createdAt,h.id AS hazardId,h.title AS hazardTitle,textScore,point.distance(h.loc,$point) AS distanceMeters ORDER BY textScore DESC LIMIT 5",
      params
    ).rows
    : [];
  const vectorMatches = queryEmbedding
    ? graph.query(
      "MATCH (r:Report) SEARCH r IN (VECTOR INDEX report_embedding FOR $embedding LIMIT 10) SCORE AS vectorScore WITH r,vectorScore MATCH (r)-[:DESCRIBES]->(h:Hazard) WHERE h.type=$type AND h.status='open' AND h.loc IS NOT NULL AND point.distance(h.loc,$point)<$radius RETURN r.id AS reportId,r.description AS description,r.reporter AS reporter,r.createdAt AS createdAt,h.id AS hazardId,h.title AS hazardTitle,vectorScore,point.distance(h.loc,$point) AS distanceMeters ORDER BY vectorScore DESC LIMIT 10",
      { ...params, embedding: queryEmbedding }
    ).rows
    : [];
  const nearbyMatches = graph.query(
    "MATCH (h:Hazard {type:$type,status:'open'}) WHERE point.distance(h.loc,$point)<$radius MATCH (r:Report)-[:DESCRIBES]->(h) RETURN r.id AS reportId,r.description AS description,r.reporter AS reporter,r.createdAt AS createdAt,h.id AS hazardId,h.title AS hazardTitle,0.0 AS textScore,point.distance(h.loc,$point) AS distanceMeters ORDER BY distanceMeters LIMIT 10",
    params
  ).rows;

  const rankedById = new Map<string, any>();
  const rankedSources = [
    ["nearby", nearbyMatches],
    ["text", textMatches],
    ["vector", vectorMatches]
  ] as const;
  for (const [signal, rows] of rankedSources) {
    rows.forEach((row: any, rank: number) => {
      const id = String(row.reportId);
      const entry = rankedById.get(id) ?? { row, textRank: null, vectorRank: null, nearbyRank: null, textScore: 0, vectorScore: 0 };
      entry.row = row;
      entry[signal + "Rank"] = rank;
      if (signal === "text") entry.textScore = Number(row.textScore);
      if (signal === "vector") entry.vectorScore = Number(row.vectorScore);
      rankedById.set(id, entry);
    });
  }
  const candidates = [...rankedById.values()]
    .map((entry: any) => {
      const row = entry.row;
      const distanceMeters = Math.round(Number(row.distanceMeters));
      const rankingScore =
        (entry.vectorRank === null ? 0 : 0.55 / (60 + entry.vectorRank + 1)) +
        (entry.textRank === null ? 0 : 0.25 / (60 + entry.textRank + 1)) +
        (entry.nearbyRank === null ? 0 : 0.20 / (60 + entry.nearbyRank + 1));
      const reasons = ["Same hazard type", distanceMeters + " m from reported location"];
      if (entry.vectorRank !== null) reasons.unshift("Similar meaning");
      if (entry.textRank !== null) reasons.unshift("Similar wording");
      return {
        reportId: String(row.reportId),
        description: String(row.description),
        reporter: String(row.reporter ?? "Community member"),
        createdAt: String(row.createdAt),
        hazardId: String(row.hazardId),
        hazardTitle: String(row.hazardTitle ?? "Open neighborhood hazard"),
        distanceMeters,
        textScore: entry.textScore,
        vectorScore: entry.vectorScore,
        rankingScore,
        reasons
      };
    })
    .sort((a, b) => b.rankingScore - a.rankingScore || a.distanceMeters - b.distanceMeters)
    .slice(0, 5);
  res.json({ candidates, canCreateNewHazard: true, matchRadiusMeters: 500, semanticSearch: embeddingStatus, embeddingModel: EMBEDDING_MODEL });
});

app.post("/api/reports", async (req, res) => {
  const description = String(req.body?.description ?? "").trim();
  const type = String(req.body?.hazardType ?? "flooding").trim().toLowerCase();
  const reporter = String(req.body?.reporter ?? "Community member").trim();
  const location = parseLocation(req);
  const confirmedMatchReportId = String(req.body?.confirmedMatchReportId ?? "").trim();
  const forceNewHazard = req.body?.forceNewHazard === true;

  if (description.length < 12) return res.status(400).json({ error: "Please describe the issue in at least 12 characters." });
  if ("error" in location) return res.status(400).json({ error: location.error });
  if (confirmedMatchReportId && forceNewHazard) return res.status(400).json({ error: "Choose a confirmed match or create a new hazard, not both." });

  const point = location.point;
  let match: any;
  let matchMode: "confirmed" | "nearby" | "new" = "new";

  if (confirmedMatchReportId) {
    match = graph.query(
      "MATCH (r:Report {id:$reportId})-[:DESCRIBES]->(h:Hazard {type:$type,status:'open'}) WHERE h.loc IS NOT NULL AND point.distance(h.loc,$point)<500 RETURN r.id AS reportId,h.id AS hazardId",
      { reportId: confirmedMatchReportId, type, point }
    ).rows[0];
    if (!match) return res.status(409).json({ error: "That report is no longer an eligible match. Refresh suggestions and choose again." });
    matchMode = "confirmed";
  } else if (!forceNewHazard) {
    match = graph.query(
      "MATCH (h:Hazard {type:$type,status:'open'}) WHERE point.distance(h.loc,$point)<500 RETURN h.id AS hazardId ORDER BY point.distance(h.loc,$point) LIMIT 1",
      { type, point }
    ).rows[0];
    if (match) matchMode = "nearby";
  }

  const hazardId = String(match?.hazardId ?? ("hazard-" + crypto.randomUUID()));
  const embedding = await embedText(description).catch((error: unknown) => {
    console.warn("Report embedding unavailable; storing report without a vector.", error);
    return null;
  });
  const reportId = "report-" + crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const reportParams = {
    hazardId,
    type,
    title: description.slice(0, 72),
    point,
    reportId,
    description,
    reporter,
    createdAt,
    confirmedMatchReportId,
    ...(embedding ? { embedding } : {})
  };
  const embeddingProperty = embedding ? ",embedding:vector($embedding,384,FLOAT32)" : "";

  if (confirmedMatchReportId && match) {
    graph.query(
      "MATCH (h:Hazard {id:$hazardId}),(candidate:Report {id:$confirmedMatchReportId}) CREATE (r:Report {id:$reportId,description:$description,reporter:$reporter,createdAt:$createdAt,loc:$point,source:'community'" + embeddingProperty + "}) CREATE (r)-[:DESCRIBES]->(h) CREATE (r)-[:CONFIRMED_DUPLICATE_OF {confirmedAt:$createdAt}]->(candidate)",
      reportParams
    );
  } else {
    graph.query(
      "MERGE (h:Hazard {id:$hazardId}) ON CREATE SET h.type=$type,h.title=$title,h.status='open',h.loc=$point,h.createdAt=$createdAt CREATE (r:Report {id:$reportId,description:$description,reporter:$reporter,createdAt:$createdAt,loc:$point,source:'community'" + embeddingProperty + "}) CREATE (r)-[:DESCRIBES]->(h)",
      reportParams
    );
  }

  db.checkpoint();
  res.status(201).json({
    reportId,
    hazardId,
    matchedExistingHazard: Boolean(match),
    confirmedMatch: matchMode === "confirmed",
    matchMode,
    overview: overview()
  });
});

app.listen(port, () => console.log("MtaaSignal API listening on " + port + "; Relate store: " + storePath));




