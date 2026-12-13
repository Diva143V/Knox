//! MCP JSON adapter for lineage traversal (delegates to `commands::lineage`).

use serde_json::Value;

use crate::commands::lineage::{GetLineageParams, cmd_get_lineage};
use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::db::KnoxDb;

pub fn handle_get_lineage(db: &KnoxDb, params: Value) -> KnoxResult<Value> {
    let input: GetLineageParams = serde_json::from_value(params)
        .map_err(|e| KnoxError::InvalidInput(format!("Invalid get_lineage params: {e}")))?;
    let result = cmd_get_lineage(db, input)?;
    Ok(serde_json::to_value(result).map_err(KnoxError::Json)?)
}