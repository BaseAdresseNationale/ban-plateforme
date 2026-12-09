# FULL and DIFF v0.5 specification

<div class="notice">English documentation translation of the <a href="../fr/specification.html" lang="fr" hreflang="fr">authoritative French specification</a>. In case of a discrepancy, the French version prevails.</div>

## Scope and conventions

This specification defines FULL and DIFF exports in the `ban-standard` format. **MUST** expresses a requirement. A stream is UTF-8 NDJSON: one JSON object per line. `exportType: "full"` identifies a FULL export and `exportType: "diff"` a DIFF export.

- **FULL — complete export**: a snapshot of active objects at instant `at`, for the selected scope.
- **DIFF — differential export**: consolidated changes between inclusive `from` and exclusive `to`: creations, updates and deactivations. It updates a compatible starting state.

The “Recommended French equivalent for a CNIG-inspired standard” columns propose keys for a French representation inspired by the CNIG Address Standard. Each JSON Schema property includes that equivalent in its description, even when the names are identical. States, events and business values follow BAN rules.

Standard schema `title` and `description` annotations are in English; their French translations are stored in `x-i18n.fr`. This project-specific annotation changes no validation constraints, stream keys or values. The French specification remains normative; its English translation in the documentation POC is informative.

The [mappings to the CNIG Address Standard V1 of 28 October 2024](correspondances.html) explain the conceptual relationships and BAN representations: positions grouped in an array, boolean certification, statuses, business timestamps and stream extensions.

`uuid` is a canonical lowercase UUID. `datetime` is RFC 3339 UTC. An inapplicable field is absent; `null` means “applicable but unknown”; an existing array is never `null`.

## Stream

The first line is `{ "meta": { "note": "stream-start", ... } }` and the last is `{ "meta": { "note": "stream-end", ... } }`.

| Opening | Recommended French equivalent for a CNIG-inspired standard | Type | Rule |
| --- | --- | --- | --- |
| `meta.formatVersion` | `metadonnees.versionFormat` | string | `0.5` |
| `meta.exportType` | `metadonnees.typeExport` | string | `full` or `diff` |
| `meta.format` | `metadonnees.format` | string | `ban-standard` only |
| `meta.request.dataTypes` | `metadonnees.requete.typesDonnees` | string[] | Selected types |
| `meta.request.departments` | `metadonnees.requete.departements` | string[] | Selected departments |
| `meta.request.at` | `metadonnees.requete.a` | datetime | Required for FULL |
| `meta.request.from`, `meta.request.to` | `metadonnees.requete.de`, `metadonnees.requete.a` | datetime | Required for DIFF |
| `meta.request.addressIds`, `toponymIds`, `districtIds` | `metadonnees.requete.idsAdresses`, `idsOdonymes`, `idsCommunes` | uuid[] | Optional, internal calls only |

### Request, content and result

`request` is required and describes the **validated selection actually used**, including default values. It is neither a content inventory nor a raw copy of HTTP parameters. A requested identifier may have no result, particularly in DIFF. Business lines are the resulting content; closing counters describe that content, not the number of requested identifiers.

Current FULL/DIFF HTTP routes accept departments, types and dates, but **do not expose UUID filters**. These remain available for internal exporter calls. Their absence means no UUID filter applies; do not include secrets or connection parameters. Default dates are resolved before export and fractional seconds are preserved. Selection parameters are grouped in `meta.request`. `meta.format` identifies the file format and is `ban-standard`; the service fixes the format when producing the stream.

### Validation and selection limits

Each UUID list accepts at most **1,000 received entries**; the three lists accept **2,000 in total**, before deduplication. UUIDs are validated, normalized to lowercase and deduplicated. Exceeding a limit or supplying an invalid UUID results in explicit rejection, never truncation. An absent or `null` UUID list means no filter; an explicitly empty UUID list is rejected to avoid implicitly broadening the selection. Dates are validated with up to six fractional digits and normalized to UTC without losing microseconds; DIFF requires `from < to`.

Types belong to the three contract types (at most three received entries). Departments are two- or three-digit codes, or `2A` / `2B`, with at most 200 received entries; duplicates are removed. A valid code need not exist in the database. For internal calls, an empty department list means no department restriction; HTTP requires a department. Validation occurs before queueing and before exporter execution. These limits guarantee neither a small result set nor bounded SQL execution time. No new global byte limit is introduced.

A DIFF covers `[from, to)`: `from` is inclusive and `to` exclusive. The closing metadata contains only `generatedAt` (`datetime`) and `stats`. In DIFF, each type counter contains `count`, `created`, `updated`, `disabled`; `count` is their sum.

An installed structure without data, an absent department/UUID or a period without events is not an error: the stream contains opening and closing lines, no business lines, and zero counters for all selected types. The order of JSON statistics keys is insignificant. A missing or incompatible structure/function must instead make the export fail; a partial artifact without closing metadata is never a successful empty export. An invalid request remains an error even if it would have selected zero objects.

## Envelopes

A FULL data line is `{ "type": "address", "nodeKey": "ADDRESS:::uuid", "data": { ... } }`. `nodeKey` is optional and technical, not business data.

A DIFF line is `{ "event": "updated", "type": "address", "data": [{...}, {...}] }`.

| BAN key | Recommended French equivalent for a CNIG-inspired standard | Type | Rule |
| --- | --- | --- | --- |
| `event` | `evenement` | string | `created`, `updated`, `disabled` |
| `type` | `type` | string | `district`, `toponym`, `address`; recommended French equivalents: `commune`, `odonyme`, `adresse` |
| `data` | `donnees` | object[] | 1 state for created/disabled; 2 states `[after, before]` for updated |

An object appears at most once per DIFF. Intermediate changes are consolidated: `data[0]` is the latest state before `to`; `data[1]` is the state immediately before `from`. Creations/updates are ordered district, toponym, address; deactivations are ordered address, toponym, district.

### Creation and final status

`event` describes the consolidated change; `status` describes the final state. A `created` event MUST contain a single after state, whose status may be `active` **or `disabled`**. For example, an object absent at the start, created then disabled within the window is published once as `created` with `status: "disabled"`. It is neither omitted nor republished as `disabled` in the same DIFF. Counters classify it only under `created`.

A `disabled` event describes an active → disabled transition and contains a single disabled after state. An `updated` event contains two states of the same object, with the same UUID, after then before. References to a municipality or a toponym may change. Status is not inferred solely from the event name; a reactivation may be an update to an active state. An unchanged disabled object must not be emitted again in the next period; a new change may cause it to reappear.

#### Applying a DIFF and consistency with FULL

A FULL contains only active objects. For the same instant and scope, expected consistency concerns the **active view**: applying the DIFF to the starting state must recover the active objects in the final FULL. This rule does not guarantee equality of a registry that also retains disabled objects.

A consumer of an active view MUST examine the final status: a disabled `created` event adds no active object. A consumer retaining disabled records may store that UUID and its state; a FULL alone does not necessarily supply such records. Non-reuse of UUIDs is BAN’s responsibility, not merely a property of the consumer’s memory.

References are checked in the corresponding business registry: references of an active object must resolve in the active view; a disabled record may reference another disabled object absent from the active FULL. Acceptance of a disabled record must not depend on all its parents being present in the active view alone.

## Common fields

| Field in each business state | Type | Rule |
| --- | --- | --- |
| `id` | uuid | Stable object identifier |
| `label` | label/null | First populated label; null only for an address without its own label |
| `alternativeLabels` | label[] | Remaining labels in their original order; `[]` when none |
| `label.value`, `alternativeLabels[].value` | string | Non-empty value |
| `label.isoCode`, `alternativeLabels[].isoCode` | string | Lowercase ISO 639-3 |
| `status` | string | `active` or `disabled` |
| `updatedAt` | datetime/null | Supplied modification time; does not trigger a DIFF on its own |
| `integratedAt` | datetime/null | Explicit first integration time; null when unknown, never inferred from a BAL revision |
| `meta.insee.cog` | string | INSEE code associated with this business state |
| `meta.source` | string | Provenance associated with this state; existing source rules are unchanged |

A label contains `value` and `isoCode`. Entries with an absent, null or empty value
are omitted before separating the main label from alternatives. No translation,
reordering or deduplication is performed. No address label is generated from its
number or toponym. A municipality or toponym without a populated label is an
explicit error. These rules apply to FULL, both DIFF states and report projections.

## Current line metadata

Every object line carries one `meta` beside `data`, in FULL and DIFF. This block
has no before/after states. Only `source` and `insee` remain inside business states;
`interop` and the enrichments below belong to line metadata.

| Metadata | Objects | Type and rule |
| --- | --- | --- |
| `meta.labelAFNOR` | All | Normalized current main label; null when absent |
| `meta.interop.balProvidedKey` | All | Optional BAL-supplied key |
| `meta.interop.banComputedKey` | All | Optional BAN-computed key |
| `meta.interop.legacyCsvId` | All | Optional legacy CSV identifier |
| `meta.cadastreParcelIds` | Address | Supplied cadastral identifiers; empty when unknown |
| `meta.postalRouting` | Address | Array of `{ postalCode, routingLabel }` pairs; empty when unknown |

`routingLabel` is null when that postal code's routing label is unknown. A single
label must not be assigned to several codes without an explicit correspondence.
`postalCodes` remains part of each business state, so current routing pairs may
differ from historical postal codes.

Published values are read from current tables in one coherent database snapshot
during generation, without historical selection at `at` or `to`. Detecting a
metadata-only change still uses the existing SQL before/after states until
storage is separated.
Regenerating a historical export may therefore change its enrichments.
`labelAFNOR` can describe a label newer than the one in `data`. Normalization uses
the locked rules, the default target length of 32 characters and no targeting-key
hyphens. When a current row is absent, enrichments remain unknown; historical
metadata is not silently reused.

This publication policy does not change database historization. Physically
separating current enrichments is a separate task; no historical purge is included.

### Triggering an `updated` event

SQL selection remains temporal: only changes within `[from,to)` are candidates.
Comparison ignores `updatedAt` and municipality configuration, but retains changes
to published enrichments, including a computed key alone. Such an event carries
current metadata once and may have two identical business states. Intermediate
changes returning to the same value are consolidated like other changes.

Coordinates are compared after publication rounding to avoid invisible updates.
`created` and `disabled` are not suppressed by this comparison. Counters describe
emitted lines only. A change after `to` does not create an event in that window,
but its current value can enrich a line selected for another change.

## Coordinates and references

A coordinate representation is `{ system, systemName, x, y }`: EPSG identifier,
human-readable name and numeric ordinates. Each array starts with WGS84
(`EPSG:4326`, longitude `x`, latitude `y`), followed by supplied projections.
A reference appears at most once in an array.

Degrees are rounded to seven decimals and metres to two. Numeric JSON values do
not require trailing zeroes. Stored precision is preserved. Projected coordinates
come from BAL `x` and `y`: no transformation from WGS84 or invented coordinates.
An incomplete pair or unidentified reference is an explicit error.

The mainland BAL convention is `EPSG:2154` / `Lambert-93`; New Caledonia uses
`EPSG:3163` / `RGNC91-93 / Lambert NC`. An explicit
`ban_enrich_coordinate_system` overrides these conventions, notably for
`EPSG:10314` / `RGNC15 / Lambert NC15`. Existing BAL-validator conventions are
retained for the Antilles (`EPSG:5490`), French Guiana (`EPSG:2972`), Réunion
(`EPSG:2975`), Saint-Pierre-et-Miquelon (`EPSG:4467`) and Mayotte (`EPSG:4471`).
WGS84 selects the known RGPF 5S, 6S, 7S or 8S zone in French Polynesia; the
known MOP78 area is recognized in Wallis. Other cases require an explicit reference.
These input conventions follow the [BAL validator's catalogue](https://github.com/etalab/project-legal/blob/master/projections.json);
they do not upgrade data to the latest legal datum realization. Accepted identifiers and names
are defined by the `coordinate` schema. A datum is never upgraded by relabeling.

Older rows without stored projected coordinates publish WGS84 only. The ingestion
fix retains projections for future imports; it does not recover lost values.

## District / municipality

Districts contain common fields and optional `historicalDistrictID` and
`historicalInseeCode`. `config` is not published.

## Toponym / odonym

Toponyms contain common fields, `districtID` and `coordinates`: an array of supplied
representations, or null when their historical location is unknown. The field
remains present even when null. Historical municipality references are optional.
The output `geometry` field is replaced by `coordinates`; projected coordinates
are not inserted into a GeoJSON object.

## Address

| Field | Rule |
| --- | --- |
| `districtID` | Municipality UUID |
| `mainToponymID` | Required main toponym UUID |
| `secondaryToponymIDs` | UUID array, empty when none |
| `number` | Optional integer greater than or equal to zero; omitted when absent |
| `suffix` | Optional non-empty suffix; omitted for absent, null or empty source values |
| `certified` | Municipal certification boolean |
| `positions` | Non-empty array; main position first |
| `positions[].type` | BAN position type, such as `entrance` |
| `positions[].coordinates` | Coordinate representations of this position; WGS84 required |
| `postalCodes` | String array, empty when unknown; retained in every state |
| `historicalDistrictID`, `historicalInseeCode` | Optional historical references |

Representations of the same point remain attached to its position; they do not
create additional physical positions. Address coordinates cannot be null. Zero
is a historical number tolerance, discouraged for new data; negative and
non-integer numbers are forbidden.

## Constraints and fixtures

The active-view and disabled-trace rules above still apply. FULL contains only
active objects. Mergers use existing events and dependency ordering. Targeting
keys and configuration are not published.

Fixtures cover a fictional FULL, all three events, consecutive DIFFs, a merger,
historical municipality, addresses without number/suffix, a secondary toponym and
a metadata-only update. The administrative scenario reconstructs the active view
and verifies references, states, ordering and counters. Dedicated PostgreSQL
qualification checks historical states and current enrichments for all three
types and their report projections.
