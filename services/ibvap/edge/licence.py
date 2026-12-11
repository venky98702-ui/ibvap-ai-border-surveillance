"""Model licence gate (ADR 0006).

A model is loaded only with a manifest next to it (<model>.manifest.json):

    {"name": "yolox-nano", "version": "0.1.1rc0", "backend": "yolox",
     "sha256": "<hash of the model file>",
     "codeLicence": "Apache-2.0", "weightsLicence": "UNSTATED", "trainingData": "COCO 2017",
     "licenceApproved": false, "approvedBy": null, "approvalReference": null}

Rules:
  * The file hash must match the manifest (no silent model swaps).
  * In production (IBVAP_ENV=production) `licenceApproved` must be true with an approver and reference.
  * Elsewhere an unapproved model loads only with IBVAP_ALLOW_UNAPPROVED_MODEL=1, and the
    returned status says so, so it can be shown on the System Health page.
"""
from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path


class LicenceError(RuntimeError):
    pass


@dataclass(frozen=True)
class ModelManifest:
    name: str
    version: str
    backend: str
    sha256: str
    code_licence: str
    weights_licence: str
    training_data: str
    approved: bool
    approved_by: str | None
    approval_reference: str | None

    @property
    def status(self) -> str:
        return "APPROVED" if self.approved else f"UNAPPROVED (weights licence: {self.weights_licence})"


def file_sha256(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(model_path: str | Path, env: dict | None = None) -> ModelManifest:
    env = env if env is not None else os.environ
    model_path = Path(model_path)
    mpath = model_path.with_suffix(model_path.suffix + ".manifest.json")
    if not mpath.exists():
        raise LicenceError(f"no licence manifest for {model_path.name} (expected {mpath.name})")
    m = json.loads(mpath.read_text())
    manifest = ModelManifest(m["name"], m["version"], m["backend"], m["sha256"].lower(), m.get("codeLicence", "UNKNOWN"),
                             m.get("weightsLicence", "UNKNOWN"), m.get("trainingData", "UNKNOWN"), bool(m.get("licenceApproved")),
                             m.get("approvedBy"), m.get("approvalReference"))
    actual = file_sha256(model_path)
    if actual != manifest.sha256:
        raise LicenceError(f"{model_path.name}: hash {actual[:12]}... does not match manifest {manifest.sha256[:12]}...")
    if manifest.approved and not (manifest.approved_by and manifest.approval_reference):
        raise LicenceError("licenceApproved requires approvedBy and approvalReference")
    if not manifest.approved:
        if env.get("IBVAP_ENV") == "production":
            raise LicenceError(f"{manifest.name}: model licence not approved; refusing to load in production")
        if env.get("IBVAP_ALLOW_UNAPPROVED_MODEL") != "1":
            raise LicenceError(f"{manifest.name}: model licence not approved (set IBVAP_ALLOW_UNAPPROVED_MODEL=1 for evaluation only)")
    return manifest
