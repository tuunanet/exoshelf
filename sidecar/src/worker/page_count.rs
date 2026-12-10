//! Worker-backed PDF page count: the section's "Your file: N pages" row asks
//! for a count through the same one-shot sandbox as every other parse entry
//! point (W-1), never by reaching into `pdf/` from the service layer.

use std::path::Path;

use crate::limits::ResourceLimits;
use crate::worker::client::{WorkerClient, WorkerError};
use crate::worker::proto::{PdfPageCount, WorkerJob, WorkerOp, WorkerResponse};

impl WorkerClient {
    /// The bounded page count of a PDF, counted in the worker under the same
    /// quotas a parse enforces (R-2).
    pub fn pdf_page_count(
        &self,
        document: &Path,
        limits: &ResourceLimits,
    ) -> Result<usize, WorkerError> {
        let job = WorkerJob {
            op: WorkerOp::PdfPageCount,
            limits: *limits,
            member: None,
            metadata: None,
            pdfium_dirs: Vec::new(),
        };
        match self.run(&job, document)? {
            WorkerResponse::Done {
                json: Some(value), ..
            } => serde_json::from_value::<PdfPageCount>(value)
                .map(|count| count.page_count)
                .map_err(|err| WorkerError::Protocol(err.to_string())),
            WorkerResponse::Done { json: None, .. } => Err(WorkerError::Protocol(
                "pdf_page_count returned no payload".to_string(),
            )),
            WorkerResponse::Failed { .. } => unreachable!("run() maps Failed to Err"),
        }
    }
}
