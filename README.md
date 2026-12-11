# MtaaSignal

MtaaSignal connects neighborhood hazard reports to shared hazards, affected roads, and nearby community facilities. The sample reports and places are fictional.

## How it uses Relate

- **Mode:** Persistent directory store
- **Why this mode:** Relate runs inside the Node application and keeps the graph locally for inspection and reuse.
- **Graph:** Reports describe hazards; hazards are located at places and affect roads; roads connect to nearby facilities.
- **Agent use:** The local responder agent selects read-only Relate queries based on a question, then cites the graph records and relationship paths behind its response.

## Run locally

Requires Node.js 20+ and npm.

1. Install dependencies with `npm install`.
2. Optional, for photo/video evidence: copy `.env.example` to `.env.local`, then set `VITE_CLOUDINARY_CLOUD_NAME` and `VITE_CLOUDINARY_UPLOAD_PRESET`.
3. Start the app with `npm run dev`.
4. Open the Vite URL printed in the terminal.

The API runs on port 8787. On first start, it creates and seeds data/mtaasignal/.
The first semantic report search downloads the local embedding model and may take longer. Later searches use the cached model. If it is unavailable, matching still uses Relate full-text and location search.

## First result

See three fictional flood reports connected to one blocked drain, a road, a school, and a clinic. In the report form, tap **Use my current location** to fill the incident coordinates after granting browser permission, or choose **Adjust on map** and tap or drag the pin. The map opens on demand and uses OpenStreetMap tiles with visible attribution. **Enter coordinates manually** remains available. The demo starts near fictional Githurai, Nairobi. On supported phones, **Take a photo** opens the rear camera; otherwise choose a photo or video from the device. A local preview appears before the report is sent. After configuring Cloudinary, review possible matches and explicitly confirm a match or create a separate hazard.

## Persistent store

The Relate directory is data/mtaasignal/. Schema and seed logic are in server/index.ts.

## Report match review API

- `POST /api/matches/preview` accepts `description`, optional `hazardType`, and optional `latitude`/`longitude`. It generates a local embedding for the new description, then returns up to five candidates ranked from Relate vector search, full-text search, and the 500-meter location and hazard-type filter. Each candidate includes report and hazard IDs, description, reporter, timestamp, distance, vectorScore, textScore, rankingScore, and human-readable match reasons. The first request may take longer while the local embedding model downloads; the health endpoint reports semanticSearch as not_loaded, loading, ready, or unavailable.
- `POST /api/reports` accepts the same report fields plus `confirmedMatchReportId` to confirm and record a candidate link. The graph records a `CONFIRMED_DUPLICATE_OF` relationship. Set `forceNewHazard: true` when the responder chooses to keep it separate. Invalid or stale confirmations return HTTP 409.
- For compatibility with the starter form, requests with neither field still use the existing nearby same-type auto-link behavior. The new frontend should call preview and send either a confirmed report ID or `forceNewHazard: true`.

## Cloudinary evidence API

After the browser uploads an image or video to Cloudinary, attach the returned metadata with POST /api/reports/:reportId/evidence. Send publicId, secureUrl, resourceType (image or video), and optional format, width, height, duration, and caption. The API verifies the HTTPS Cloudinary delivery host, stores metadata in Relate, and links Report-[:SUPPORTED_BY]->Evidence. It does not store the media bytes in Relate.

The frontend uses Cloudinary's unsigned upload endpoint directly. Create an unsigned upload preset restricted to image/video formats and a suitable file-size limit, then add its cloud name and preset name to `.env.local`. These two client-side values are public configuration, not API secrets. The app requests responsive image delivery (`f_auto,q_auto,w_1200,c_limit`) and optimized video delivery (`q_auto:good,vc_auto,w_1200,c_limit`) and displays attached evidence with each report.

## Judge walkthrough

1. Run `npm install` and `npm run dev`; allow the first semantic model download to finish before presenting.
2. Open the seeded Githurai incident and follow the visible Relate chain: reports describe a hazard, the hazard affects a road, and that road is near a school and clinic.
3. In the report form, keep the demo coordinates, tap **Use my current location**, adjust the pin on the map, or enter coordinates manually. Describe a related flood report and select a candidate. Read its match signals and Relate path before confirming the relationship; alternatively choose **Create a separate incident**.
4. If Cloudinary is configured, attach a photo or video. Show the optimized media preview and the evidence relationship in the incident activity.
5. Change the incident status and point judges to the resulting history event.
6. Refresh the page to show that the incident, status, and evidence remain in the persistent Relate graph.
7. Use the responder agent's **Incident summary**, **Supporting reports**, **Roads + facilities**, **Evidence**, and **Response timeline** prompts. Expand the Cypher trace to inspect the selected intent, graph paths, and returned row counts.

All seeded places and reports are fictional demo data. Connected facilities and distances represent graph records, not a live population or severity estimate.

## Relate responder agent

The app includes a local, schema-aware tool agent at `POST /api/agent/ask`. It inspects the relationship types in the live Relate graph, then selects read tools for connected impact, linked reports, attached evidence, and response history. Before each agent query runs, `connection.classify()` must report the query type as read-only (`r`); otherwise execution is refused. Each answer includes source IDs, relationship paths, exact Cypher, the schema and query tool steps, and returned row counts. The agent uses no external LLM or API key, so questions and graph rows stay in the local app. Its tool selection is intentionally bounded to the selected incident's facilities, roads, reports, evidence, and status history.

Example request:

```json
{
  "hazardId": "hazard-1",
  "question": "Which facilities are near this incident, and what reports support the connection?"
}
```

The answer distinguishes recorded proximity from confirmed damage and cites both facility paths (`Hazard-[:AFFECTS]->Place-[:NEAR]->Facility`) and report paths (`Report-[:DESCRIBES]->Hazard`).

### Why a report match was suggested

Each suggestion lists its ranking signals: similar wording from full-text search, similar meaning from the Relate vector index, matching hazard type, and distance from the reported point. Selecting a candidate shows the existing `Report-[:DESCRIBES]->Hazard` path and the `Report-[:CONFIRMED_DUPLICATE_OF]->Report` relationship that will be recorded if the responder confirms it. Suggestions do not create duplicate links on their own.

### Judge questions for the responder agent

Select an incident, then try these questions to see different graph paths:

- **Incident summary:** “Summarize this incident, including linked reports, connected roads and facilities, evidence, and response history.” This reads the selected hazard and follows all four context paths.
- **Corroborating reports:** “Which resident reports support this incident?” This follows `Report-[:DESCRIBES]->Hazard` and returns each report as a cited source.
- **Roads and facilities:** “Which roads and facilities are connected to this incident?” This separately follows `Hazard-[:AFFECTS]->Place` and `Hazard-[:AFFECTS]->Place-[:NEAR]->Facility`, so affected roads remain visible even when no nearby facility is recorded.
- **Evidence:** “What photo or video evidence is attached?” This follows `Report-[:SUPPORTED_BY]->Evidence` and cites the report and evidence records.
- **Response timeline:** “Show the response timeline and status changes.” This follows `Action-[:UPDATES]->Hazard`.

The agent labels the route it selected and shows its read-only Cypher trace, returned row counts, and source paths. It assembles answers from stored graph facts; it does not infer unrecorded damage, severity, or facility impact. Summary and unrecognized questions use the full incident context, while questions naming multiple topics combine those graph lookups.

## Hazard history and status API

- GET /api/hazards/:hazardId/history returns the hazard and a chronological event list covering submitted reports, confirmed report links, evidence attachments, and status changes.
- POST /api/hazards/:hazardId/status accepts status (open, acknowledged, in_progress, or resolved), and optional actor and note. Each real status change creates an Action node linked to the Hazard with an UPDATES relationship. Repeating the current status is idempotent and creates no extra history row.

## Connected impact API

- `GET /api/hazards/:hazardId/impact` follows the Relate graph from a hazard through `LOCATED_AT`, `AFFECTS`, and `NEAR` relationships. It returns the graph nodes and edges for visualization, affected places, connected facilities with their recorded distance, and counts such as affected roads and nearby schools or clinics.
- The response includes a short summary for display, but the counts describe graph connections in the stored data; they are not a live population estimate or a severity score.
- Example: `GET http://localhost:8787/api/hazards/hazard-1/impact`

## Semantic report matching

The API uses the local ONNX model onnx-community/all-MiniLM-L6-v2-ONNX to create normalized 384-dimensional report embeddings. It stores vectors on Report nodes and searches them with a Relate vector index. Candidate ranking combines semantic, full-text, and nearby-location ranks. The first semantic search downloads and caches the model; no external AI API key or frontend embedding code is required. If model loading fails, full-text and location matching remain available.

