//! Tauri IPC commands for local multi-person profile management (`~/.knox/people.json`).

use knox::core::profile::{LocalPerson, PeopleRegistry, Role};

#[tauri::command]
pub fn list_people() -> Result<PeopleRegistry, String> {
    PeopleRegistry::load_default().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_person(
    handle: String,
    display_name: String,
    email: Option<String>,
    role: Option<String>,
    teams: Option<Vec<String>>,
    color: Option<String>,
) -> Result<PeopleRegistry, String> {
    let mut registry = PeopleRegistry::load_default().map_err(|e| e.to_string())?;
    let parsed_role = match role.as_deref() {
        Some(raw) => Role::parse_strict(raw).ok_or_else(|| format!("Invalid role: {raw}"))?,
        None => Role::Member,
    };
    registry.add_person(
        handle,
        display_name,
        email,
        parsed_role,
        teams.unwrap_or_default(),
        color,
    );
    registry.save_default().map_err(|e| e.to_string())?;
    Ok(registry)
}

#[tauri::command]
pub fn set_active_person(id: String) -> Result<PeopleRegistry, String> {
    let mut registry = PeopleRegistry::load_default().map_err(|e| e.to_string())?;
    if !registry.set_active(&id) {
        return Err(format!("Person not found: {id}"));
    }
    registry.save_default().map_err(|e| e.to_string())?;
    Ok(registry)
}

#[tauri::command]
pub fn remove_person(id: String) -> Result<PeopleRegistry, String> {
    let mut registry = PeopleRegistry::load_default().map_err(|e| e.to_string())?;
    if !registry.remove_person(&id) {
        return Err(format!("Person not found: {id}"));
    }
    registry.save_default().map_err(|e| e.to_string())?;
    Ok(registry)
}

#[tauri::command]
pub fn import_local_person_from_git() -> Result<(LocalPerson, PeopleRegistry), String> {
    let mut registry = PeopleRegistry::load_default().map_err(|e| e.to_string())?;
    let person = registry.import_from_env();
    registry.save_default().map_err(|e| e.to_string())?;
    Ok((person, registry))
}
