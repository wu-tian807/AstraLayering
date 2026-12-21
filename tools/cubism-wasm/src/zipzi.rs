use crate::{codec::sidecars, convert};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use zipzi_cmo3::{Cmo3Diagnostic, DiagnosticSeverity};
use zipzi_core::state::DocumentState;

pub fn content_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

// Shared interface used by the SDK's motion and expression modules. The full
// export preflight also pulls in native model3 and filesystem exporters.
pub mod export_preflight {
    pub(crate) trait OpaqueExportProblemCode {
        fn code(self) -> &'static str;
    }
    impl OpaqueExportProblemCode for crate::OpaqueExportProblem {
        fn code(self) -> &'static str {
            match self {
                Self::NamespaceChanged => "OPAQUE_NAMESPACE_CHANGED",
                Self::ContentChanged => "OPAQUE_CONTENT_CHANGED",
                Self::ProvenanceMissing => "OPAQUE_PROVENANCE_MISSING",
            }
        }
    }
}

#[derive(Deserialize)]
struct Clip {
    name: String,
    text: String,
}

#[derive(Deserialize)]
pub struct Sidecars {
    motions: Vec<Clip>,
    expressions: Vec<Clip>,
}

impl Sidecars {
    pub fn attach(self, model: DocumentState, diagnostics: &mut Vec<Cmo3Diagnostic>) -> Result<DocumentState, String> {
        let mut builder = model.builder();
        let mut note = |name: &str, code: String, message: String| diagnostics.push(Cmo3Diagnostic {
            severity: if code == "MOTION_COUNT_MISMATCH" { DiagnosticSeverity::Info } else { DiagnosticSeverity::Loss },
            code, object_id: name.into(), message: format!("{name}: {message}"),
        });
        for clip in self.motions {
            let id = uuid::Uuid::new_v4().to_string();
            let (motion, issues) = sidecars::motion::decode_motion_clip(&model, &id, &clip.name, &clip.text)
                .map_err(|e| format!("{}: {e}", clip.name))?;
            for issue in issues { note(&clip.name, issue.code, issue.message); }
            builder.create_authored_motion(motion).map_err(convert::describe)?;
        }
        for clip in self.expressions {
            let id = uuid::Uuid::new_v4().to_string();
            let (expression, issues) = sidecars::expression::decode_expression_asset(&model, &id, &clip.name, &clip.text)
                .map_err(|e| format!("{}: {e}", clip.name))?;
            for issue in issues { note(&clip.name, issue.code, issue.message); }
            builder.create_expression(expression).map_err(convert::describe)?;
        }
        Ok(builder.freeze().map_err(convert::describe)?.state)
    }
}
