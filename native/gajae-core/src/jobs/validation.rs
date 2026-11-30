use super::AuthorityError;

pub(super) fn validate_id(value: &str) -> Result<(), AuthorityError> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
    {
        Err(AuthorityError::InvalidIdentifier)
    } else {
        Ok(())
    }
}
pub(super) fn validate_prompt(value: &str) -> Result<&str, AuthorityError> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 4096 {
        Err(AuthorityError::InvalidIdentifier)
    } else {
        Ok(value)
    }
}
pub(super) fn validate_worktree_id(value: &str) -> Result<(), AuthorityError> {
    if value.is_empty()
        || value.len() > 4096
        || !std::path::Path::new(value).is_absolute()
        || value
            .bytes()
            .any(|byte| byte == 0 || byte.is_ascii_control())
    {
        Err(AuthorityError::InvalidIdentifier)
    } else {
        Ok(())
    }
}

// A managed branch is exactly `job/<slug>`; the slug is lowercase ASCII
// alphanumerics and hyphens. The authority keeps it otherwise opaque — git.rs
// owns ref naming — but rejects path traversal, leading hyphens, and injection.
pub(super) fn validate_branch(value: &str) -> Result<(), AuthorityError> {
    let slug = match value.strip_prefix("job/") {
        Some(slug) => slug,
        None => return Err(AuthorityError::InvalidIdentifier),
    };
    let bytes = slug.as_bytes();
    if slug.is_empty()
        || slug.len() > 128
        || !bytes[0].is_ascii_alphanumeric()
        || !bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
    {
        return Err(AuthorityError::InvalidIdentifier);
    }
    Ok(())
}
