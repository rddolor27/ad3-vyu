use thiserror::Error;

use super::{CaseResult, Outcome};

const MAX_MESSAGE: usize = 2000;

#[derive(Debug, Error)]
pub enum JunitError {
    #[error("report XML: {0}")]
    Xml(#[from] roxmltree::Error),
}

pub fn parse(xml: &str) -> Result<Vec<CaseResult>, JunitError> {
    let doc = roxmltree::Document::parse(xml.strip_prefix('\u{feff}').unwrap_or(xml))?;
    Ok(doc
        .descendants()
        .filter(|n| n.has_tag_name("testcase"))
        .map(case)
        .collect())
}

fn case(node: roxmltree::Node<'_, '_>) -> CaseResult {
    let failure = node
        .children()
        .find(|c| c.has_tag_name("failure") || c.has_tag_name("error"));
    let skipped = node.children().any(|c| c.has_tag_name("skipped"));
    let outcome = match (failure, skipped) {
        (Some(_), _) => Outcome::Failed,
        (None, true) => Outcome::Skipped,
        (None, false) => Outcome::Passed,
    };
    let message = failure
        .and_then(|f| {
            f.attribute("message")
                .map(str::to_owned)
                .or_else(|| f.text().map(|t| t.trim().to_owned()))
        })
        .map(|m| m.chars().take(MAX_MESSAGE).collect());
    CaseResult {
        suite: node
            .parent_element()
            .and_then(|s| s.attribute("name"))
            .or_else(|| node.attribute("classname"))
            .unwrap_or_default()
            .to_owned(),
        name: node.attribute("name").unwrap_or_default().to_owned(),
        outcome,
        duration_ms: seconds_to_ms(node.attribute("time")),
        message,
    }
}

fn seconds_to_ms(time: Option<&str>) -> u64 {
    let secs = time
        .and_then(|t| t.trim().parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s >= 0.0)
        .unwrap_or(0.0);
    (secs * 1000.0).round() as u64
}
