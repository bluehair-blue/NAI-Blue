//! Runtime application identity guard for isolating QA builds from the installed app.
//! Allowed identifiers are explicitly allowlisted and fail closed if uninitialized.
use std::sync::OnceLock;

pub const PRODUCTION_IDENTIFIER: &str = "blue.bluehair.naiblue";
pub const QA_IDENTIFIER: &str = "blue.bluehair.naiblue.qa";

static ACTIVE_IDENTIFIER: OnceLock<&'static str> = OnceLock::new();

pub fn init(identifier: &str) -> Result<(), String> {
    let canonical = match identifier {
        PRODUCTION_IDENTIFIER => PRODUCTION_IDENTIFIER,
        QA_IDENTIFIER => QA_IDENTIFIER,
        _ => return Err("APP_IDENTITY_UNSUPPORTED".to_owned()),
    };
    if let Some(existing) = ACTIVE_IDENTIFIER.get() {
        if *existing != canonical {
            return Err("APP_IDENTITY_CONFLICT".to_owned());
        }
        return Ok(());
    }
    let _ = ACTIVE_IDENTIFIER.set(canonical);
    Ok(())
}

pub fn is_qa_build() -> Result<bool, String> {
    match ACTIVE_IDENTIFIER.get().copied() {
        Some(QA_IDENTIFIER) => Ok(true),
        Some(PRODUCTION_IDENTIFIER) => Ok(false),
        _ => Err("APP_IDENTITY_UNINITIALIZED".to_owned()),
    }
}

#[cfg(not(mobile))]
pub fn tagger_port() -> Result<u16, String> {
    Ok(if is_qa_build()? { 8012 } else { 8002 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_identifier() {
        assert_eq!(init("blue.bluehair.other"), Err("APP_IDENTITY_UNSUPPORTED".to_owned()));
    }
}
