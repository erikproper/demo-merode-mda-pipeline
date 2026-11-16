# mda-agents

TypeScript agents for the MDA transformation pipeline described in the accompanying paper.

Implements two CIM languages and two PSM target platforms via a common,
schema-validated PIM intermediate layer (pimUML):

```
DEMO Fact Model (CIM)  --  demo-to-pim-agent.ts    (Rules A1-A12)  --+
                                                                       |
MERODE Domain Model (CIM) -- merode-to-pim-agent.ts (Rules M1-M9) --+--> pimUML (PIM)
                                                                       |
                                                                       +--> pim-to-mendix-agent.ts (Rules B1-B16) --> Mendix (PSM)
                                                                       +--> pim-to-sql-agent.ts    (Rules S1-S12) --> PostgreSQL DDL (PSM)
```

All agents communicate via the **BIG Modelling Bus** (MQTT, Eclipse Mosquitto 2).
Details on the mapping rules: `thesis-notes/MAPPING_NOTES.md` (DEMO->pimUML and pimUML->Mendix),
`thesis-notes/MerodeMappingRules.md` (MERODE->pimUML) and `thesis-notes/SqlMappingRules.md`
(pimUML->SQL). This README deliberately does not include its own copy of the rule tables in order to
avoid documentation drift.

---

## Project structure

```
mda-agents/
+-- bus-client.ts           # MQTT client (Layers 1-3, mirrors the Go Bus architecture)
+-- agent-utils.ts          # Shared helper functions: bus configuration, Ajv validation, meta-extraction
+-- demo-to-pim-agent.ts    # Subscribes to the DEMO model -> transforms (A1-A12) -> publishes PIM
+-- merode-to-pim-agent.ts  # Subscribes to MERODE model -> transforms (M1-M9) -> publishes to PIM
+-- pim-to-mendix-agent.ts  # Subscribes to PIM (DEMO+MERODE) -> generates Mendix app (B1-B16)
+-- pim-to-sql-agent.ts     # Subscribes to PIM (DEMO+MERODE) -> generates PostgreSQL DDL (S1-S12)
+-- api-server.ts           # HTTP request: POST /api/model (X-Input-Format: demo|merode)
|
+-- schemas/
|   +-- demo-schema.json    # JSON Schema (Draft-07) for the DEMO Fact Model (CIM)
|   +-- merode-schema.json  # JSON Schema (Draft-07) for the MERODE Domain Model (CIM)
|   +-- pimuml-schema.json  # JSON Schema (Draft-07) for the pimUML model (PIM)
|   +-- types.ts            # TypeScript interfaces, generated from the schemas
|
+-- tests/
|   +-- rent-a-car-demo.json         # Valid DEMO model (Rent-A-Car use case)
|   +-- rent-a-car-merode.json       # Valid MERODE model (Rent-A-Car use case)
|   +-- rent-a-car-case-demo.json    # Case-based DEMO model according to Bzowski (external validity)
|   +-- rent-a-car-case-merode.json  # MERODE counterpart to the case-based DEMO model
|   +-- rent-a-car-pim-full.json     # Complete pimUML fixture for test-sql-agent.ts
|   +-- test-transform.ts            # Offline smoke test: partial section A3/A5/A12, no broker required
|   +-- smoke-m9-m3.ts               # Offline smoke test for M3/M9 (EDG propagation), no broker required
|   +-- test-sql-agent.ts            # Offline test for pim-to-sql-agent.ts
|   +-- test-mendix-status.ts        # Offline test for the B15 status logic of the Mendix Agent
|   +-- test-mendix-workflows.ts     # Offline test for the B11/B12 workflow planning of the Mendix Agent
|   +-- dump-mendix-domain.ts        # Reads the Mendix app's domain model in read-only mode (Platform SDK)
|   +-- check-mendix-against-input.ts # Compares the Mendix dump with the CIM input model
|   +-- pim-subscriber.ts            # Bus subscriber: displays the received PIM model
|   +-- README.md                    # Details and caveats regarding the offline tests
|
+-- output/                 # Generated SQL DDL files (pim-to-sql-agent.ts), git-ignored
+-- mosquitto.conf          # Mosquitto configuration (anonymous, no persistence)
+-- Dockerfile              # Multi-stage build for all agents (one image, different CMDs)
+-- .env.example            # Template for the Mendix credentials (copy to .env, not versioned)
+-- package.json
+-- tsconfig.json
```

The `docker-compose.yml` file is located one level up in the repository root and starts the MQTT broker
and all agents as services.

> Note on the offline tests: `test-transform.ts` and `smoke-m9-m3.ts` are standalone,
> hand-written partial reimplementations of the respective transformation logic (not the
> actual `transform()` functions from `demo-to-pim-agent.ts`/`merode-to-pim-agent.ts`). They
> are suitable as a quick smoke test without a broker, but are **not** a substitute for an
> end-to-end run via the bus (Option B below) or against the live pipeline. Details in
> `tests/README.md` and `thesis-notes/LIMITATIONS.md`.

---

## Prerequisites

| Tool           | Version | Check              |
| -------------- | ------- | ------------------ |
| Node.js        | ≥ 18    | `node --version`   |
| npm            | ≥ 9     | `npm --version`    |
| Docker Desktop | ≥ 24    | `docker --version` |

```bash
# One-off: Install dependencies
cd mda-agents
npm install
```

---

## Testing

### Option A - Offline (no broker required)

```bash
npm run test:transform              # DEMO: Sub-section A3/A5/A12
npx ts-node tests/smoke-m9-m3.ts    # MERODE: M3/M9 (EDG propagation)
npx ts-node tests/test-sql-agent.ts # pim-to-sql-agent (S1-S12)
```

These three scripts are standalone smoke tests without an MQTT broker. Important: `test-transform.ts`
and `smoke-m9-m3.ts` are **not** calls to the actual `transform()` functions from
`demo-to-pim-agent.ts`/`merode-to-pim-agent.ts`, but separately maintained partial reimplementations
for quickly checking individual rules. To test the actual production logic,
Option B (full bus run-through) or a run against a deployed instance is required.
Details, current fixture metrics and known limitations: `tests/README.md`.

---

### Option B – Full pipeline via the bus

There are two variants. Both are triggered via an HTTP request to the `api-server`.

**Variant 1 – everything in Docker** (from the repository root):

```bash
docker compose up -d --build
docker compose logs -f
```

`npm run broker:up` from `mda-agents/` does the same thing: Docker Compose finds the
`docker-compose.yml` file in the parent directory and starts **the entire stack**
(broker, API server and all agents), not just the broker. The `mendix-agent` reads its
credentials from `mda-agents/.env`; if this file is missing, it will start but every Mendix run will fail.

**Variant 2 – Agents locally with npm** (one terminal each, all in `mda-agents/`):

```bash
docker compose up -d mqtt-broker   # start only the broker, not the whole stack
npm run api-server                 # HTTP inbound on port 3001
npm run demo-to-pim-agent          # and/or: npm run merode-to-pim-agent
npm run pim-to-sql-agent           # writes DDL to mda-agents/output/
npm run pim-to-mendix-agent        # optional, requires mda-agents/.env
npm run pim-subscriber             # optional, writes the PIM to tests/rent-a-car-pim-from-bus.json
```

Important: Do not run variants 1 and 2 at the same time. Otherwise, Docker and local
agents will process the same model twice, and port 3001 is already in use.

**Trigger the pipeline** (from the repository root):

```bash
curl -X POST http://localhost:3001/api/model \
  -H "Content-Type: application/json" \
  -H "X-Input-Format: demo" \
  -d @mda-agents/tests/rent-a-car-demo.json
```

For MERODE, use `X-Input-Format: merode` and `rent-a-car-merode.json`.

**Expected sequence:**

```
api-server
  -> checks the X-Input-Format header and the "name" field (no schema validation), returns a 202 response
  -> publishes retained to:
     big/bus-version-1.0/dev/api-server/artefacts/json/model.cim.raw/cim-v1.0-v1.0/state

demo-to-pim-agent (or merode-to-pim-agent)
  -> filters using _source.format, ignores models in the other format
  -> validates against demo-schema.json, executes A1–A12, validates against pimuml-schema.json
  -> Log: "transformed: 1 enumerations, 12 classes, 11 associations, 108 trace entries"
  -> publishes retained to:
     big/bus-version-1.0/dev/demo-to-pim-agent/artefacts/json/model.pim.created/pimuml-v1.0-v1.0/state

pim-to-sql-agent
  -> writes mda-agents/output/<PIM-name in snake_case>.sql, e.g. rent_a_car_demo_pim_uml.sql

pim-to-mendix-agent
  -> clears the target module (B1), generates B2–B16 and commits to the configured branch
```

An invalid model will still receive a 202 response from the `api-server`. The error only appears in the log
of the CIM agent (`invalid input: ...`).

**Stopping:**

```bash
docker compose down        # or npm run broker:down
```

---

## Configuration

All agents read their connection parameters from environment variables:

| Variable                    | Default                                 | Meaning                                                                     |
| --------------------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `MQTT_BROKER`               | `localhost`                             | Broker hostname                                                             |
| `MQTT_PORT`                 | `1883`                                  | Broker port                                                                 |
| `MQTT_USER`                 | `admin`                                 | MQTT username                                                               |
| `MQTT_PASSWORD`             | `admin`                                 | MQTT password                                                               |
| `BUS_PREFIX`                | `big`                                   | Topic prefix                                                                |
| `BUS_ENVIRONMENT_ID`        | `dev`                                   | Environment ID                                                              |
| `BUS_AGENT_ID`              | _(agent-specific)_                      | Agent ID                                                                    |
| `API_PORT`                  | `3001`                                  | Port of the `api-server`                                                    |
| `DEMO_PUBLISHER_AGENT_ID`   | `api-server`                            | Agent ID whose CIM the `demo-to-pim-agent` subscribes to                    |
| `MERODE_PUBLISHER_AGENT_ID` | `api-server`                            | Agent ID whose CIM the `merode-to-pim-agent` subscribes to                  |
| `PIM_PUBLISHER_AGENT_IDS`   | `demo-to-pim-agent,merode-to-pim-agent` | Comma-separated agent IDs whose PIMs the SQL and Mendix agents subscribe to |
| `SQL_OUTPUT_DIR`            | `./output`                              | Destination directory for the generated DDL files                           |
| `FROM_AGENT`                | `demo-to-pim-agent`                     | `pim-subscriber` only: Agent ID whose PIM is displayed                      |

For `pim-to-mendix-agent.ts`, additionally (Mendix Platform SDK, see `.env.example`):
`MENDIX_TOKEN`, `MENDIX_APP_ID`, `MENDIX_MODULE_NAME`, `MENDIX_BRANCH`.
The target module must already exist in the app. If the PIM contains a `_target` object,
its values take precedence over the environment variables. The npm scripts load `.env` via
`dotenv`; shell variables that have already been set are not overwritten in the process.

Example using your own broker:

```bash
MQTT_BROKER=my-server.example.com MQTT_USER=user MQTT_PASSWORD=pw \
  npm run demo-to-pim-agent
```

---

## Mapping Rules

The complete, currently valid rule tables (A1-A12 for DEMO, M1-M9 for MERODE,
B1-B16 for Mendix, S1-S12 for PostgreSQL) are **not** duplicated here to avoid documentation drift,
but are maintained centrally in `thesis-notes/MAPPING_NOTES.md`
(see also `thesis-notes/MerodeMappingRules.md` for the MERODE-specific derivation).
