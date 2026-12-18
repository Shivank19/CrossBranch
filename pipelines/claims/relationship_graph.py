"""Source-linked relationship graphs for question-specific comparison results."""
from copy import deepcopy
import hashlib
import json
import re
import unicodedata
from pipelines.claims.concept_aliases import abbreviation_definitions


KINDS = ("gene", "protein", "cell", "mechanism", "intervention", "model", "population", "outcome", "disease", "pathology", "other")

PREDICATES = ("reported_effect_on", "associated_with", "expressed_in", "interacts_with", "depends_on")

EFFECTS = ("improved", "worsened", "increased", "decreased", "no_change", "associated" , "unknown")

RELATIONSHIP_PROMPT = """
Return concepts and relationships in the same flat response, matching the supplied
schema exactly (no wrapper objects or invented enum values). Inspect ALL excerpts
for a small question-relevant neighborhood, not only central-claim members.
Usually 3-8 concepts and at most 6 source-specific relationships suffice; fewer
or [] is valid. Concepts need unique nonempty IDs and short canonical names.
Use disease for named disease, pathology for lesions/processes, outcome for a
measured outcome, other when no category fits. Keep perturbations in conditions;
do not merge a cell population with a narrower subtype without explicit support.

Each relationship refers to valid concept IDs and one supplied finding_id.
evidence_phrase must be ONE CONTINUOUS EXACT substring of that source_excerpt.
source_mention, target_mention and any condition_phrase must be EXACT substrings
of evidence_phrase, retaining case, spaces, punctuation and word forms. Canonical
names may differ, but mentions must actually identify those concepts.
reported_effect_on requires a nonempty explicit experimental condition; other
predicates use condition_phrase='' when unstated.

The excerpt must REPORT the relationship, not merely co-mention concepts.
Preserve negation, uncertainty, perturbation and the actual measured outcome.
expressed_in: source is gene/protein, target is cell/tissue; higher expression
does not establish an effect on that cell. depends_on: source depends on target;
sentence order does not reverse dependency. reported_effect_on: effect describes
the target outcome UNDER THE STATED CONDITION; deletion is not activation.
Gene-expression/pathology measurements do not prove phagocytosis or clinical
benefit. Apply outcome distinctions to the actual question; related mechanisms
can appear without inventing a direct link to an unmeasured requested outcome.

Use effect=unknown when direction is unestablished. Hypotheses are not observed
effects. Omit unsupported relationships rather than changing their predicate.
Keep separate records for different source findings. Different conditions/effects
do not establish contradiction or consensus. Infer no indirect links or causal
chains. Gaps and investigations remain hypothetical, separate from reported edges.
Check enum values, fields, endpoints and exact substrings before returning.
"""

def obj(fields):
    return {
        "type": "object",
        "properties": fields,
        "required": list(fields),
        "additionalProperties": False
    }

def relationship_fields(finding_ids):
    string = {"type": "string"}

    concept = obj({
        "id": string,
        "name": string,
        "kind": {"type": "string", "enum": list(KINDS)}
    })

    relationship = obj({
        "source": string,
        "target": string,
        "predicate": {"type": "string", "enum": list(PREDICATES)},
        "effect": {"type": "string", "enum": list(EFFECTS)},
        "finding_id": {"type": "string", "enum": list(finding_ids)},
        "source_mention": string,
        "target_mention": string,
        "evidence_phrase": string,
        "condition_phrase": string
    })

    return{
        "concepts": {
            "type": "array",
            "items": concept
        },
        "relationships": {
            "type": "array",
            "items": relationship
        }
    }

def normalized(text):
    """Return a normalized string for hashing and comparison."""
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _term_pattern(term, *, allow_inflection=True):
    if allow_inflection and len(term) >= 5 and term.lower().endswith("s") and not term.lower().endswith(("ss", "us", "is")):
        escaped = re.escape(term[:-1]) + r"s?"
    else:
        escaped = re.escape(term)
        if allow_inflection and len(term) >= 4 and not re.search(r"(?:['’]s|s)$", term, re.IGNORECASE):
            escaped += r"(?:e?s|['’]s)?"
        elif allow_inflection and len(term) >= 3 and term.isupper():
            escaped += r"s?"
    escaped = re.sub(r"\\-|[-–—\u2010\u2011\u2212]", r"[-–—\\u2010\\u2011\\u2212]", escaped)
    return r"(?<!\w)" + escaped + r"(?!\w)"


_GREEK_STEM = {
    "α": "alpha",
    "β": "beta",
    "γ": "gamma",
    "δ": "delta",
    "ε": "epsilon",
    "κ": "kappa",
    "μ": "mu",
    "ν": "nu",
    "τ": "tau",
}


def _canonical_stem(text):
    norm = normalized(
        text.replace("-", "")
        .replace("\u2010", "")
        .replace("\u2011", "")
        .replace("\u2212", "")
        .replace("–", "")
        .replace("—", "")
        .replace("’", "'")
        .replace(" ", "")
    )
    for greek, latin in _GREEK_STEM.items():
        norm = norm.replace(greek, latin)
    if len(norm) >= 5 and norm.endswith("s") and not norm.endswith(("ss", "us", "is")):
        return norm[:-1]
    return norm


def _merge_node_pair(graph, keeper, duplicate):
    """Merge duplicate concept node into keeper, remapping edges and mentions."""
    if keeper["id"] == duplicate["id"]:
        return
    aliases = keeper.setdefault("aliases", [])
    for alias in [duplicate["label"], *duplicate.get("aliases", [])]:
        if normalized(alias) != normalized(keeper["label"]) and len(aliases) < 12:
            if not any(normalized(a) == normalized(alias) for a in aliases):
                aliases.append(alias)
    mentions = keeper.setdefault("mentions", [])
    for m in duplicate.get("mentions", []):
        if len(mentions) < 12 and m not in mentions:
            mentions.append(m)
    if not mentions:
        keeper.pop("mentions", None)
    if not aliases:
        keeper.pop("aliases", None)
    dup_id, keep_id = duplicate["id"], keeper["id"]
    graph["nodes"] = [n for n in graph["nodes"] if n["id"] != dup_id]
    merged_edges = {}
    for edge in graph["edges"]:
        src = keep_id if edge["source"] == dup_id else edge["source"]
        tgt = keep_id if edge["target"] == dup_id else edge["target"]
        if src == tgt:
            continue
        for assessment in edge["assessments"]:
            if assessment["source_concept"] == dup_id:
                assessment["source_concept"] = keep_id
            if assessment["target_concept"] == dup_id:
                assessment["target_concept"] = keep_id
        pred = edge["predicate"]
        if pred in {"associated_with", "interacts_with"}:
            src, tgt = sorted((src, tgt))
        key = (src, tgt, pred)
        if key not in merged_edges:
            edge["source"], edge["target"] = src, tgt
            merged_edges[key] = edge
        else:
            existing = merged_edges[key]
            for a in edge["assessments"]:
                if a not in existing["assessments"]:
                    existing["assessments"].append(a)
            existing["finding_ids"] = list(dict.fromkeys(existing["finding_ids"] + edge["finding_ids"]))
            existing["reported_effects"] = sorted({a["effect"] for a in existing["assessments"]})
    graph["edges"] = list(merged_edges.values())


def add_source_marker_nodes(graph, answer, findings, concepts=(), extra_texts=(), precomputed_pairs=()):
    """Supplement relationships with source-backed answer concepts and symbols.

    Symbol occurrence does not identify its biological type or establish an edge.
    Selected source excerpts remain unchanged; enrichment requires an answer mention.
    """
    graph = deepcopy(graph)
    evidence = {finding["finding_id"]: finding for finding in graph["evidence"]}
    nodes_by_name = {}
    for node in graph["nodes"]:
        nodes_by_name[normalized(node["label"])] = node
        nodes_by_name.setdefault(_canonical_stem(node["label"]), node)
        for alias in node.get("aliases", []):
            nodes_by_name.setdefault(normalized(alias), node)
            nodes_by_name.setdefault(_canonical_stem(alias), node)
    token_pattern = re.compile(r"(?<!\w)[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?!\w)")
    omitted = False
    definitions = {}
    raw_pairs = []
    for pair in precomputed_pairs:
        if isinstance(pair, (list, tuple)) and len(pair) == 2:
            long, short = str(pair[0]), str(pair[1])
            if long.strip() and short.strip():
                definitions.setdefault(_canonical_stem(short), set()).add(_canonical_stem(long))
                raw_pairs.append((long, short))
    alias_sources = [finding["quote"] for finding in findings]
    alias_sources.extend(
        text for finding in findings
        for text in (finding.get("source_abstract"), finding.get("title"))
        if isinstance(text, str) and text.strip()
    )
    alias_sources.extend(text for text in extra_texts if isinstance(text, str) and text.strip())
    for text in alias_sources:
        for long, short in abbreviation_definitions(text):
            definitions.setdefault(_canonical_stem(short), set()).add(_canonical_stem(long))
            raw_pairs.append((long, short))

    global_aliases = {}
    for long, short in raw_pairs:
        if len(definitions[_canonical_stem(short)]) != 1:
            continue
        lookup_keys = (
            normalized(long),
            _canonical_stem(long),
            normalized(short),
            _canonical_stem(short),
        )
        existing_map = {nodes_by_name[k]["id"]: nodes_by_name[k] for k in lookup_keys if k in nodes_by_name}
        existing = list(existing_map.values())
        if len(existing) > 1:
            # Collapse unambiguous alias duplicates (e.g. NSAID + non-steroidal anti-inflammatory drugs).
            edge_counts = {
                n["id"]: sum(1 for e in graph["edges"] if e["source"] == n["id"] or e["target"] == n["id"])
                for n in existing
            }
            existing.sort(key=lambda n: (-edge_counts[n["id"]], n["kind"] == "other", -len(n["label"])))
            keeper = existing[0]
            for dup in existing[1:]:
                _merge_node_pair(graph, keeper, dup)
                for k, v in list(nodes_by_name.items()):
                    if v["id"] == dup["id"]:
                        nodes_by_name[k] = keeper
            existing = [keeper]
        pair = (long, short)
        for k in lookup_keys:
            global_aliases[k] = pair
        if existing:
            node = existing[0]
            for k in lookup_keys:
                nodes_by_name[k] = node
            for alias in pair:
                if normalized(alias) != normalized(node["label"]):
                    aliases_list = node.setdefault("aliases", [])
                    if len(aliases_list) < 12 and not any(normalized(a) == normalized(alias) for a in aliases_list):
                        aliases_list.append(alias)

    _GENERIC_CONCEPT_TERMS = {
        "early", "late", "high", "low", "higher", "lower", "chronic", "acute",
        "mild", "severe", "moderate", "normal", "healthy", "control", "controls",
        "patient", "patients", "human", "humans", "study", "studies", "trial",
        "trials", "model", "models", "effect", "effects", "level", "levels",
        "risk", "data", "evidence", "result", "results", "group", "groups",
        "disease", "treatment", "therapy", "mechanism", "mechanisms", "pathway",
        "pathways", "in vivo", "in vitro", "ex vivo", "early diagnosis",
        "biomarker", "biomarkers", "clinical trials", "observational studies",
    }

    # Synthesis nominates concepts in its existing request, independently of
    # relationship extraction. They become mentions only after local anchoring;
    # co-occurrence never creates a relationship or assigns a biological type.
    terms = [term.strip() for term in concepts if isinstance(term, str)
             and 2 <= len(term.strip()) <= 80
             and len(term.split()) <= 8
             and normalized(term) not in _GENERIC_CONCEPT_TERMS][:24]
    alias_terms = list(dict.fromkeys(term for pair in global_aliases.values() for term in pair))

    for finding in findings:
        symbols = [match.group(0) for match in token_pattern.finditer(finding["quote"])
                   if any(character.isdigit() for character in match.group(0))]
        for term in dict.fromkeys([*terms, *symbols, *alias_terms]):
            is_symbol = term in symbols
            source_match = re.search(_term_pattern(term, allow_inflection=not is_symbol),
                                     finding["quote"], flags=re.IGNORECASE)
            if source_match is None:
                continue
            symbol = source_match.group(0)  # Retain the exact source spelling.
            answer_pattern = (r"(?<!\w)" + re.escape(symbol)
                              + r"(?=$|[^\w]|(?:high|low|hi|lo)\b)")
            pair = (
                global_aliases.get(normalized(symbol))
                or global_aliases.get(_canonical_stem(symbol))
                or global_aliases.get(normalized(term))
                or global_aliases.get(_canonical_stem(term))
                or (symbol,)
            )
            matched_in_answer = bool(re.search(answer_pattern, answer, flags=re.IGNORECASE)) or any(
                re.search(_term_pattern(alias), answer, re.IGNORECASE) for alias in pair
            )
            if not matched_in_answer and not is_symbol:
                matched_in_answer = bool(re.search(_term_pattern(symbol), answer, flags=re.IGNORECASE))
            if not matched_in_answer:
                continue
            key = normalized(pair[0])
            node = nodes_by_name.get(key) or nodes_by_name.get(_canonical_stem(pair[0]))
            if node is None:
                if len(graph["nodes"]) >= 24:
                    omitted = True
                    continue
                node = {"id": stable_id("source_mention", [key]), "name": symbol,
                        "label": symbol, "kind": "other", "mentions": []}
                graph["nodes"].append(node)
                nodes_by_name[key] = node
                nodes_by_name[_canonical_stem(pair[0])] = node
            for alias in (*pair, symbol):
                nodes_by_name[normalized(alias)] = node
                nodes_by_name[_canonical_stem(alias)] = node
                if normalized(alias) != normalized(node["label"]):
                    aliases_list = node.setdefault("aliases", [])
                    if len(aliases_list) < 12 and not any(normalized(a) == normalized(alias) for a in aliases_list):
                        aliases_list.append(alias)
            anchor = {"finding_id": finding["finding_id"], "text": symbol}
            mentions = node.setdefault("mentions", [])
            if len(mentions) < 12 and anchor not in mentions:
                mentions.append(anchor)
            evidence[finding["finding_id"]] = deepcopy(finding)

    graph["evidence"] = list(evidence.values())
    if omitted:
        graph["limitations"].append(
            "Some additional source mentions were omitted to keep the graph readable."
        )
    return graph

def stable_id(prefix, values):
    """Return a stable hash-based ID for a list of values."""
    digest = hashlib.sha256(json.dumps(values, ensure_ascii=False).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def relationship_summary(graph, evidence, insufficient=False):
    """Describe validated reports without recycling a rejected synthesis."""
    aliases = {finding["finding_id"]: alias for alias, finding in evidence.items()}
    names = {node["id"]: node["label"] for node in graph["nodes"]}
    introduction = (
        "The selected excerpts do not establish the requested proposition. "
        "They do report related relationships, described below within their source conditions."
        if insufficient else
        "The selected excerpts describe the following relationships. "
        "Their conditions and measured outcomes must be considered separately."
    )
    paragraphs = [introduction]
    links = []
    effects = {
        "improved": "improvement", "worsened": "worsening",
        "increased": "an increase", "decreased": "a decrease",
        "no_change": "no change", "associated": "an association",
        "unknown": "an unspecified effect",
    }
    for edge in graph["edges"][:5]:
        reports = []
        for assessment in edge["assessments"][:2]:
            source = names[assessment["source_concept"]]
            target = names[assessment["target_concept"]]
            alias = aliases[assessment["finding_id"]]
            finding = evidence[alias]
            attribution = (
                "A review describes" if finding["evidence_type"] == "review_synthesis"
                else "A source proposes" if finding["evidence_type"] == "proposed_hypothesis"
                else "A source reports"
            )
            if edge["predicate"] == "reported_effect_on":
                sentence = (
                    f'{attribution} {effects[assessment["effect"]]} in {target} '
                    f'in relation to {source}, under the condition '
                    f'“{assessment["condition_phrase"]}”'
                )
            else:
                relation = {
                    "associated_with": "an association between",
                    "expressed_in": "expression of",
                    "interacts_with": "an interaction between",
                    "depends_on": "a dependence of",
                }[edge["predicate"]]
                connector = {"expressed_in": "in", "depends_on": "on"}.get(
                    edge["predicate"], "and"
                )
                sentence = f"{attribution} {relation} {source} {connector} {target}"
                if assessment["condition_phrase"]:
                    sentence += f', with the stated condition “{assessment["condition_phrase"]}”'
            reports.append(f"{sentence} [{alias}].")
            for name in (source, target):
                if name in sentence:
                    links.append({"text": name, "finding_ids": [alias]})
        if len(edge["reported_effects"]) > 1:
            reports.append(
                "The reports differ; their experimental contexts must be checked "
                "before interpreting this as disagreement."
            )
        paragraphs.append(" ".join(reports))
    paragraphs.append(
        "These statements are scoped to the selected excerpts, not a current or "
        "exhaustive review of the field. Open a relationship to inspect its exact evidence."
    )
    return "\n\n".join(paragraphs), links

def _snap_substring(candidate, text):
    """Return an exact substring of text matching candidate, normalizing minor punctuation/case/whitespace."""
    if not isinstance(candidate, str) or not candidate.strip():
        return None
    if candidate in text:
        return candidate
    stripped = candidate.strip()
    if stripped in text:
        return stripped
    # Normalize smart quotes/dashes and collapse whitespace for regex matching.
    norm = (
        unicodedata.normalize("NFKC", stripped)
        .replace("’", "'")
        .replace("‘", "'")
        .replace("“", '"')
        .replace("”", '"')
        .replace("–", "-")
        .replace("—", "-")
        .replace("\u2010", "-")
        .replace("\u2011", "-")
        .replace("\u2212", "-")
    )
    tokens = []
    for part in norm.split():
        escaped = re.escape(part)
        escaped = (
            escaped.replace("'", r"['’‘]")
            .replace('"', r'["“”]')
            .replace(re.escape("-"), r"[-–—\u2010\u2011\u2212]")
        )
        tokens.append(escaped)
    if not tokens:
        return None
    pattern = r"\s+".join(tokens)
    match = re.search(pattern, text, flags=re.IGNORECASE)
    if match is not None:
        return match.group(0)
    return None


def build_relationship_graph(concepts, relationships, evidence, canonical_source_key):
    """Validate references/exact anchors; this does not establish entailment."""
    if not isinstance(concepts, list) or not isinstance(relationships, list):
        raise ValueError("concepts and relationships must be arrays")
    if len(concepts)> 12 or len(relationships) > 12:
        raise ValueError("concepts and relationships must be <= 12 items each")

    by_alias, by_name, used_evidence = {}, {}, {}
    ambiguous_names = set()
    nodes, edges = {}, {}

    for concept in concepts:
        alias = concept["id"]
        name = concept["name"].strip()
        kind = concept["kind"]

        if not alias.strip() or alias in by_alias:
            raise ValueError(f"concept ID must be unique and nonempty: {alias}")
        if not name or len(name) > 100:
            raise ValueError(
                f"Concept {alias!r} needs a nonempty name of at most "
                f"100 characters; received {name!r}."
            )

        if kind not in KINDS:
            raise ValueError(
                f"Concept {alias!r} has invalid kind {kind!r}. "
                f"Allowed kinds: {', '.join(KINDS)}."
            )

        identifier = stable_id("concept", [kind, normalized(name)])

        by_alias[alias] = identifier
        norm_name = normalized(name)
        if norm_name in by_name and by_name[norm_name] != identifier:
            ambiguous_names.add(norm_name)
        else:
            by_name[norm_name] = identifier
        nodes[identifier] = {
            "id": identifier,
            "name": name,
            "label": name,
            "kind": kind,
        }

    for record in relationships:
        src_key = record["source"]
        tgt_key = record["target"]
        src_norm = normalized(str(src_key))
        tgt_norm = normalized(str(tgt_key))
        source = by_alias.get(src_key) or (None if src_norm in ambiguous_names else by_name.get(src_norm))
        target = by_alias.get(tgt_key) or (None if tgt_norm in ambiguous_names else by_name.get(tgt_norm))
        predicate = record["predicate"]
        effect = record["effect"]
        finding = evidence.get(record["finding_id"])
        phrase = record["evidence_phrase"]
        condition = record["condition_phrase"]

        if source is None or target is None or source == target:
            raise ValueError("A relationship needs two distinct known concepts.")

        if predicate not in PREDICATES or effect not in EFFECTS:
            raise ValueError("Invalid relationship predicate or effect")

        if finding is None:
            raise ValueError("Relationship references an unknown finding.")

        snapped_phrase = _snap_substring(phrase, finding["quote"])
        if snapped_phrase is None:
            raise ValueError("Relationship evidence must be an exact source excerpt.")
        phrase = snapped_phrase

        snapped_mentions = {}
        for field in ("source_mention", "target_mention"):
            snapped = _snap_substring(record[field], phrase)
            if snapped is None:
                raise ValueError("Concept mentions must occur in the evidence phrase.")
            snapped_mentions[field] = snapped

        if condition:
            snapped_condition = _snap_substring(condition, phrase)
            if snapped_condition is None:
                raise ValueError("Condition phrase must occur in the evidence phrase.")
            condition = snapped_condition

        if predicate == "reported_effect_on":
            if not condition.strip():
                raise ValueError("A reported effect requires an explicit condition phrase.")
            
            if finding["evidence_type"] == "proposed_hypothesis":
                raise ValueError(
                    "A hypothesis cannot establish an observed effect."
                )

        # Preserve the original endpoint-to-mention mapping.
        source_concept, target_concept = source, target

        # Group reverse descriptions of symmetric relationships.
        if predicate in {"associated_with", "interacts_with"}:
            source, target = sorted((source, target))

        edge_id = stable_id("relationship", [source, target, predicate])

        edge = edges.setdefault(edge_id, {
            "id": edge_id,
            "source": source,
            "target": target,
            "predicate": predicate,
            "label": predicate.replace("_", " "),
            "causal_arrow": False,
            "assessments": [],
        })

        identifier = finding["finding_id"]

        assessment = {
            "finding_id": identifier,
            "effect": effect,
            "source_concept": source_concept,
            "target_concept": target_concept,
            "condition_phrase": condition,
            "source_mention": snapped_mentions["source_mention"],
            "target_mention": snapped_mentions["target_mention"],
            "evidence_phrase": phrase,
        }

        if assessment not in edge["assessments"]:
            edge["assessments"].append(assessment)

        used_evidence[identifier] = deepcopy(finding)

    used_nodes = set()
    by_id = {finding["finding_id"]: finding for finding in evidence.values()}

    for edge in edges.values():
        used_nodes.update((edge["source"], edge["target"]))

        ids = list(dict.fromkeys(assessment["finding_id"] for assessment in edge["assessments"]))

        edge["finding_ids"] = ids
        edge["source_count"] = len({canonical_source_key(by_id[identifier]) for identifier in ids})

        edge["reported_effects"] = sorted({assessment["effect"] for assessment in edge["assessments"]})

        edge["assessment_note"] = (
            "Reports vary; inspect conditions before interpreting disagreement."
            if len(edge["reported_effects"]) > 1
            else "Scoped to the attached source evidence."
        )

    return {
        "schema_version": "relationship-graph-v1",
        "nodes": [node for identifier, node in nodes.items() if identifier in used_nodes],
        "edges": list(edges.values()),
        "evidence": list(used_evidence.values()),
        "limitations": [
            "Exact anchors and valid IDs do not prove scientific entailment.",
            "Canonicalization matches normalized names, not a biomedical ontology.",
            "Source counts are heuristic and do not establish independent studies.",
            "Proposed investigations are separate from reported relationships.",
        ],
    }
        
