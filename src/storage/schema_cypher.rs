pub const CYPHER_CONSTRAINTS: &[&str] = &[
    "CREATE CONSTRAINT action_id_unique IF NOT EXISTS FOR (a:Action) REQUIRE a.id IS UNIQUE",
    "CREATE CONSTRAINT session_id_unique IF NOT EXISTS FOR (s:Session) REQUIRE s.id IS UNIQUE",
    "CREATE CONSTRAINT project_id_unique IF NOT EXISTS FOR (p:Project) REQUIRE p.id IS UNIQUE",
    "CREATE CONSTRAINT code_file_key_unique IF NOT EXISTS FOR (f:CodeFile) REQUIRE f.path IS UNIQUE",
    "CREATE CONSTRAINT code_symbol_key_unique IF NOT EXISTS FOR (s:CodeSymbol) REQUIRE s.key IS UNIQUE",
    "CREATE CONSTRAINT subsystem_key_unique IF NOT EXISTS FOR (sub:Subsystem) REQUIRE sub.key IS UNIQUE",
];

pub const CYPHER_INDEXES: &[&str] = &[
    "CREATE FULLTEXT INDEX action_summary_ft IF NOT EXISTS FOR (a:Action) ON EACH [a.summary, a.action_type]",
    "CREATE INDEX action_project_idx IF NOT EXISTS FOR (a:Action) ON (a.project_id, a.closed_at)",
    "CREATE INDEX code_symbol_file_idx IF NOT EXISTS FOR (s:CodeSymbol) ON (s.file_path, s.name)",
    "CREATE VECTOR INDEX action_embedding_vec IF NOT EXISTS FOR (a:Action) ON (a.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}}",
];

pub const DECISION_LAYER_LABELS: &[&str] = &[
    "Action",
    "Action:Decision",
    "Action:Doubt",
    "Action:Guardrail",
    "Session",
    "Project",
];

pub const CODE_LAYER_LABELS: &[&str] = &["CodeFile", "CodeSymbol", "Subsystem"];

pub const BRIDGE_EDGE_TYPES: &[&str] = &["DECIDED_ON", "AFFECTS_SYMBOL"];

pub const CODE_EDGE_TYPES: &[&str] = &["CALLS", "IMPORTS", "IN_SUBSYSTEM"];

pub const SHORTEST_PATH_CROSS_LAYER_CYPHER: &str = "MATCH (start), (target) WHERE (start.key = $from OR start.id = $from) AND (target.key = $to OR target.id = $to) MATCH p = shortestPath((start)-[:caused_by|supersedes|implements|depends_on|verifies|reverts|resolves|DECIDED_ON|AFFECTS_SYMBOL|CALLS|IMPORTS*1..$depth]-(target)) RETURN p LIMIT $limit";

pub fn action_labels(action_type: &str) -> &'static str {
    match action_type.to_ascii_lowercase().as_str() {
        "decision" | "adr" => ":Action:Decision",
        "doubt" => ":Action:Doubt",
        "guardrail" => ":Action:Guardrail",
        _ => ":Action",
    }
}
