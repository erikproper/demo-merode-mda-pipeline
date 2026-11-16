# Modelling Bus

An agent-based MDA pipeline that transforms enterprise models from two different modelling languages into executable software artefacts: DEMO Fact Models and MERODE Domain Models are converted via a common Platform Independent Model into a Mendix application and into PostgreSQL DDL.

The pipeline consists of independent agents that communicate exclusively via a message bus. None of the agents is aware of the others. Support for a new source language is achieved by adding an agent, not by modifying existing agents.

## 1. Paper

This repository contains the artefact for:

> (Citation to follow)

## 2. Transformation Chain

The pipeline follows the MDA abstraction levels:

```
CIM                         PIM                PSM
DEMO Fact Model      -->                -->    Mendix App (Platform SDK)
MERODE Domain Model  -->    pimUML      -->    PostgreSQL DDL
```

The Platform Independent Model is pimUML, a subset of UML comprising classes, associations, generalizations, enumerations and state machines. Both source languages are mapped to the same pimUML. All downstream agents operate exclusively on pimUML and are therefore independent of the source language.

Each transformation is defined by a formal set of rules:

| Rule set | Transformation                | Number | Documented in                        |
| -------- | ----------------------------- | ------ | ------------------------------------ |
| A1-A12   | DEMO Fact Model to pimUML     | 12     | `thesis-notes/MAPPING_NOTES.md`      |
| M1-M9    | MERODE Domain Model to pimUML | 9      | `thesis-notes/MerodeMappingRules.md` |
| B1-B16   | pimUML to Mendix              | 16     | `thesis-notes/MAPPING_NOTES.md`      |
| S1-S12   | pimUML to PostgreSQL DDL      | 12     | `thesis-notes/SqlMappingRules.md`    |

Each agent writes a trace entry to its output for every rule that is applied. This means that every element generated can be traced back to a source element and the rule responsible for it. Source elements that are deliberately not mapped are marked as `NotMapped` rather than being silently discarded.

## 3. Architecture

All agents run as Docker containers and communicate via an MQTT message bus (Eclipse Mosquitto 2). There are no direct calls between agents and no shared database.

| Component                | Role                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-server.ts`          | HTTP inbound: checks only the `X-Input-Format` header and the `name` field, then publishes the CIM; schema validation takes place in the agents |
| `demo-to-pim-agent.ts`   | DEMO Fact Model to pimUML (rules A1-A12)                                                                                                        |
| `merode-to-pim-agent.ts` | MERODE domain model to pimUML (rules M1-M9)                                                                                                     |
| `pim-to-mendix-agent.ts` | pimUML to Mendix via the Mendix Platform SDK (B1-B16)                                                                                           |
| `pim-to-sql-agent.ts`    | pimUML to PostgreSQL DDL (Rules S1-S12)                                                                                                         |
| `bus-client.ts`          | shared bus access, topic structure, retained messages                                                                                           |

Models are published as retained messages. An agent that starts later thereby receives the current model without the need for a new trigger.

Two topics form the backbone of the pipeline:

- `model.cim.raw` - the incoming source model
- `model.pim.created` - the generated pimUML

Detailed description, including a deployment diagram:
`thesis-notes/ARCHITECTURE.md`.

## 4. Quick Start

### Running locally instead of on a public instance

In the paper, the pipeline runs as a Docker Compose deployment on a Raspberry Pi. This instance is deliberately not accessible publicly and is not shared with third parties. The repository therefore does not contain any hostnames, IP addresses or login details.

Instead, the entire pipeline can be reproduced locally using Docker Compose. The broker, `api-server` and all agents then run on your own computer; an external server is not required. The only exception is the `pim-to-mendix-agent`: it requires its own Mendix app and its own credentials (see Section 5). Without Mendix, the SQL output can be reproduced in full and compared with the raw data in `thesis-notes/EVAL/Eval_new/`.

Note: When running locally, in addition to the `api-server` (port 3001), the broker ports 1883 and 9001 are also open on the host. The broker accepts anonymous connections. The stack should therefore only be run on a trusted network.

### Start

Docker with Docker Compose is required. The Mendix agent has been deliberately omitted here as it requires login credentials (see Section 5).

```bash
docker compose up -d --build mqtt-broker api-server transformer-agent merode-agent sql-agent
curl -s http://localhost:3001/health
```

Expected response:

```
{"status":"ok","broker":"mqtt-broker:1883"}
```

Send a DEMO model through the pipeline:

```bash
curl -X POST http://localhost:3001/api/model \
  -H "Content-Type: application/json" \
  -H "X-Input-Format: demo" \
  -d @mda-agents/tests/rent-a-car-demo.json
```

Sending a MERODE model through the pipeline:

```bash
curl -X POST http://localhost:3001/api/model \
  -H "Content-Type: application/json" \
  -H "X-Input-Format: merode" \
  -d @mda-agents/tests/rent-a-car-merode.json
```

The `X-Input-Format` header determines which agent processes the model. The generated DDL is then stored in `mda-agents/output/`.

Monitor logs and stop the pipeline:

```bash
docker compose logs -f sql-agent
docker compose down
```

## 5. Mendix Configuration

The `pim-to-mendix-agent` agent writes to a live Mendix app via the Mendix Platform SDK and requires access credentials to do so. The template is `mda-agents/.env.example`:

```bash
cp mda-agents/.env.example mda-agents/.env
```

A Personal Access Token with the scope `mx:modelrepository:repo:write` and the App ID of the target app are required. The target module must already exist within the app. Without this file, the Mendix agent will not start. All other agents are unaffected by this.

## 6. Evaluation

The evaluation is located in `thesis-notes/EVAL/`. The key file is `thesis-notes/EVAL/FRAMEWORK.md`: here, each individual rule is tested against four test units and documented for each statement.

The four test units consist of two car-hire models per language: one model that ensures rule coverage and a second, scenario-based model that was developed independently and is therefore not optimized for rule coverage.

The `thesis-notes/EVAL/Eval_new/` directory contains the raw data from a complete end-to-end run, with three files for each test unit:

| File            | Content                                            |
| --------------- | -------------------------------------------------- |
| `*-pim.json`    | the generated pimUML, read from the Retained Topic |
| `*.mendix.json` | dump of the generated Mendix model                 |
| `*_pim_uml.sql` | the generated PostgreSQL DDL                       |

Further documents:

| File                                     | Content                              |
| ---------------------------------------- | ------------------------------------ |
| `thesis-notes/REQUIREMENTS.md`           | Requirements and quality criteria    |
| `thesis-notes/DESIGN_DECISIONS.md`       | Design decisions with justifications |
| `thesis-notes/LIMITATIONS.md`            | Known limitations of the prototype   |
| `thesis-notes/EXTENSIBILITY_EVIDENCE.md` | Evidence of extensibility            |

## 7. Repository Structure

```
mda-agents/                 Prototype: agents, API server, bus client
  schemas/                  JSON schemas for DEMO, MERODE and pimUML
  tests/                    Input models and verification scripts
  output/                   Generated DDL (not versioned)
thesis-notes/               Rule sets, architecture, design decisions
  EVAL/                     Evaluation including raw data from the run
docker-compose.yml          Deployment of all agents
```

## 8. Tests

The verification scripts in `mda-agents/tests/` check the generated artefacts against the respective input model, not against a stored reference output. As a result, they fail if a rule is applied incorrectly and not merely if a format changes. Details and the current status of the fixtures: `mda-agents/tests/README.md`.

## 9. License and Attribution

This repository is licensed under the MIT License, see `LICENSE`.

The pimUML metamodel and the mapping specifications for the DEMO path build upon the work of Bzowski. The contribution of this repository is the extension to MERODE, the agent-based pipeline architecture and the SQL path. The precise scope is documented in `thesis-notes/DESIGN_DECISIONS.md`.

DEMO (Design and Engineering Methodology for Organizations) and MERODE (Model-driven, Existence-dependency Relation, Object-oriented DEvelopment) are established enterprise modelling methods. This repository implements transformations for both, but is not an official artefact of the respective methods.
