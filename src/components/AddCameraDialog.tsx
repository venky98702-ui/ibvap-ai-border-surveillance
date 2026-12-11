import { X } from "lucide-react";
import { Modal } from "./Modal";

const FIELDS: [label: string, type: string, placeholder: string][] = [
  ["Camera name", "text", "Alpha Gate South"],
  ["Camera ID", "text", "CAM-07"],
  ["Sector", "text", "G-01"],
  ["Location", "text", "South Gate"],
  ["Type", "text", "RGB CCTV"],
  ["RTSP URL", "text", "rtsp://..."],
  ["Latitude", "number", "23.41"],
  ["Longitude", "number", "71.27"],
];

/**
 * Camera registration form.
 *
 * PROTOTYPE LIMIT: there is no camera registry or stream-ingest service, so a camera
 * cannot actually be added. The form shows what registration needs, but submission is
 * disabled and says why, rather than closing as if it had succeeded.
 */
export default function AddCameraDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} labelledBy="add-camera-title" className="w-full max-w-lg max-h-[90vh] overflow-y-auto">
      <div className="panel-header">
        <h2 id="add-camera-title" className="panel-title">Add camera</h2>
        <button type="button" onClick={onClose} aria-label="Close add camera" className="icon-btn -mr-2"><X size={16} aria-hidden /></button>
      </div>
      <div className="p-5">
      <p id="add-camera-unavailable" className="mb-5 rounded-lg border border-dashed border-slate-600 px-3.5 py-2.5 text-ui text-slate-200" style={{ background: "var(--rail)" }}>
        Camera registration needs the camera registry and stream-ingest backend, which is not connected in this prototype.
        You can review the required fields, but nothing can be saved.
      </p>
      <form className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3" onSubmit={e => e.preventDefault()} aria-describedby="add-camera-unavailable">
        {FIELDS.map(([label, type, placeholder], i) => (
          <div key={label} className={i < 2 || i === 5 ? "sm:col-span-2" : ""}>
            <label htmlFor={`add-cam-${i}`} className="field-label">{label}</label>
            <input id={`add-cam-${i}`} type={type} placeholder={placeholder} className="field" {...(i === 0 ? { "data-autofocus": true } : {})} />
          </div>
        ))}
        <div className="sm:col-span-2 flex gap-2 pt-3">
          <button type="submit" disabled aria-describedby="add-camera-unavailable" className="btn btn-primary flex-1">
            Add camera (backend required)
          </button>
          <button type="button" onClick={onClose} className="btn btn-neutral">Close</button>
        </div>
      </form>
      </div>
    </Modal>
  );
}
