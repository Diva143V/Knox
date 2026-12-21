//! Normalization of Git remote URLs into canonical identifiers (no subprocess / git dependency).

/// Normalizes a Git remote URL into a canonical identifier: `host/owner/repo`.
pub fn normalize_remote_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.starts_with('/') || trimmed.starts_with('\\') || trimmed.starts_with('.') {
        return None;
    }
    if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
        let first = trimmed.as_bytes()[0];
        if first.is_ascii_alphabetic() {
            return None;
        }
    }

    let after_scheme = if let Some(idx) = trimmed.find("://") {
        &trimmed[idx + 3..]
    } else {
        trimmed
    };

    let after_user = if let Some(at_idx) = after_scheme.find('@') {
        let slash_idx = after_scheme.find('/');
        if slash_idx.is_none_or(|s| at_idx < s) {
            &after_scheme[at_idx + 1..]
        } else {
            after_scheme
        }
    } else {
        after_scheme
    };

    let with_slashes = if let Some(colon_idx) = after_user.find(':') {
        let slash_idx = after_user.find('/');
        if slash_idx.is_none_or(|s| colon_idx < s) {
            let host_part = &after_user[..colon_idx];
            let rest = &after_user[colon_idx + 1..];
            if let Some(port_slash) = rest.find('/') {
                let port_candidate = &rest[..port_slash];
                if !port_candidate.is_empty() && port_candidate.chars().all(|c| c.is_ascii_digit())
                {
                    format!(
                        "{host_part}/{}",
                        rest[port_slash + 1..].trim_start_matches('/')
                    )
                } else {
                    format!("{host_part}/{}", rest.trim_start_matches('/'))
                }
            } else {
                format!("{host_part}/{}", rest.trim_start_matches('/'))
            }
        } else {
            after_user.to_string()
        }
    } else {
        after_user.to_string()
    };

    let mut clean = with_slashes.replace('\\', "/");
    while clean.ends_with('/') {
        clean.pop();
    }

    if let Some(stripped) = clean.strip_suffix(".git") {
        clean = stripped.to_string();
    }
    while clean.ends_with('/') {
        clean.pop();
    }

    let lower = clean.to_ascii_lowercase();

    if !lower.contains('/') || lower.starts_with('/') || lower.ends_with('/') {
        return None;
    }

    Some(lower)
}
