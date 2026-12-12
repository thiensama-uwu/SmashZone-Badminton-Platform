import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
export default function Modal({ title, onClose, busy = false, children }) {
  const ref = useRef(null),
    titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-[min(95vw,640px)] max-h-[90vh] overflow-y-auto rounded-2xl p-0 bg-surface-lowest text-on-surface shadow-xl backdrop:bg-black/40"
    >
      <div className="p-5">
        <div className="flex justify-between items-center gap-4 mb-4">
          <h2 id={titleId} className="text-lg font-bold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Đóng hộp thoại"
            className="p-2 rounded-lg hover:bg-surface-low disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
