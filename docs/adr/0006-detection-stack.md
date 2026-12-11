# ADR 0006 — Interchangeable detector; YOLOX as the initial candidate

Status: **Accepted as architecture; model adoption pending the Phase 5D licence and benchmark gate.**
Phase 5A, 25 Nov 2026.

## Decision
1. **The detector sits behind one interface on the edge node.** The rest of the system never depends on a specific model:
   ```text
   Detector.load(model_path, device) -> None
   Detector.detect(frame: RGB uint8 HxWx3, timestamp) -> list[Detection]
   Detection = { object_class: person|car|motorcycle|bus|truck|bicycle|animal|unknown,
                 bbox: {x, y, w, h} normalised 0..1, confidence: 0..1 }
   Detector.name, Detector.version   # stamped on every track (tracks.model_name / model_version)
   ```
   Tracker (ByteTrack), zone engine and rules consume `Detection` only. Swapping models changes no schema,
   contract or downstream code. The database records `model_name` and `model_version` on every track, and the edge heartbeat reports them.
2. **Initial candidate: YOLOX** (Megvii). Its sizes cover the hardware range: `yolox-s` for Jetson-class nodes, `-m`/`-l` for GPU servers.
   Export: PyTorch → ONNX → TensorRT (FP16, then INT8 calibrated on site footage).
3. **Evaluated against it in Phase 5D:** RT-DETR and RTMDet (MMDetection), on the same labelled clip set and the same hardware.
4. **No detection is ever fabricated.** Until a model runs, the platform shows demo data marked `source = 'DEMO'`,
   with tracks labelled `model_name = 'demo-scenario'`.

## Licence verification

Checked 25 Nov 2026 against each project's declared licence on GitHub.

| Component | Role | Declared licence | Verified |
|---|---|---|---|
| YOLOX code (`Megvii-BaseDetection/YOLOX`) | Detector | Apache-2.0 | ✓ repository licence |
| YOLOX pretrained weights (GitHub releases `0.1.1rc0`) | Starting weights | **No separate licence stated** in the README or release table | ✗ needs legal confirmation |
| COCO 2017 (what the weights were trained on) | Training data | Annotations CC BY 4.0; images under their individual Flickr licences | ✗ terms of use need legal review |
| ByteTrack (`ifzhang/ByteTrack`) | Tracker | MIT | ✓ |
| RT-DETR (`lyuwenyu/RT-DETR`) | Alternative | Apache-2.0 | ✓ |
| MMDetection / RTMDet (`open-mmlab/mmdetection`) | Alternative | Apache-2.0 | ✓ |
| MediaMTX (`bluenviron/mediamtx`) | Video relay | MIT | ✓ |
| ONNX Runtime | Inference | Expected MIT | ✗ **could not be fetched this session** |
| NVIDIA TensorRT / DeepStream | Acceleration | NVIDIA proprietary licence agreements | ✗ needs review of redistribution terms |

**Adoption gate (Phase 5D):** a model is adopted only when the code, weights, training data terms and
every runtime dependency (including transitive Python packages, checked with a licence scanner) are
confirmed acceptable for the deployment.

**Preferred path for production:** fine-tune YOLOX on footage the operating authority owns. The weights then derive from owned data, which removes the uncertainty about third-party weights and COCO.

## Benchmark protocol (Phase 5D)
- **Dataset:** labelled clips from the target cameras, covering day RGB, night vision and thermal, plus long-range small objects. Kept separate from fine-tuning data.
- **Accuracy:**
  - person and vehicle precision/recall at IoU 0.5;
  - false alarms per camera-hour after tracking and zone rules (the operator-facing metric);
  - recall on restricted-zone entries.
- **Throughput:** sustained fps per stream at 1080p, number of streams per device, and latency from frame to alert, on each hardware tier.
- **Thermal:** measured separately. COCO-trained models are expected to degrade on thermal imagery and will need fine-tuning.

## Alternatives rejected
- **Ultralytics YOLO (AGPL-3.0)** without an enterprise licence: the copyleft obligations are unsuitable for this deployment.
- **Hard-wiring one model:** prevents the Phase 5D evaluation and future upgrades.
